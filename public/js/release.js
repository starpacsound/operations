// =====================================================================
// Release check (v7.3.2): do the published database rules and the Google scripts belong to this app?
// The app, the rules and the scripts are put in place by hand, one after the other, so for a while they can be from different
// versions. Looking things up always works; booking, Publish and Hide pause until the parts that keep bookings right match.
//   rules     one record name per version (release/rules-7-3-2): the rules let an approved person ask for the names they know.
//             1 read per sign-in, for bookers and Admins only.
//   scripts   each script's own address answers with its version. No database read.
// NEEDS says which versions work with this app, so a later upload that needs no new rules or script won't pause anything.
// Settings shows the result, "Prepare months" (once, after the rules are in) and "Pause booking".
// =====================================================================
const Release = (() => {
    const NEEDS = { rules: ["rules-7-3-2"], scripts: ["7.3.2"] };
    const cfg = k => String((window.APP_CONFIG && window.APP_CONFIG[k]) || "").trim();
    const app = k => String((settings.app && settings.app[k]) || "").trim();
    const SCRIPTS = [
        { key: "backup", name: "Backup Sheet script", url: () => cfg("sheetsWebAppUrl") },
        { key: "shows", name: "Shows Sheet script", url: () => cfg("showsWebAppUrl") || cfg("rosterWebAppUrl"), stops: true },
        { key: "guides", name: "Guides script", url: () => app("guidesUrl") },
        { key: "sheetimport", name: "Sheet import script", url: () => app("sheetImportUrl") }
    ];
    const cloud = () => !!store && store.mode === "cloud";
    // "ok" | "old" | "away" (no answer) | "none" (not set up) | undefined (not asked yet)
    let state = {}, asked = {}, gen = 0;
    let busy = "", report = null;         // Prepare months: what it is doing, and what it found

    function askRules(again) {
        if (!cloud()) { state.rules = "ok"; return Promise.resolve("ok"); }
        if (asked.rules && !again) return asked.rules;
        const g = gen;
        return asked.rules = store.getDoc("release", NEEDS.rules[0]).then(() => "ok", err => (err && err.code === "permission-denied" ? "old" : "away"))
            .then(v => { if (g === gen) { state.rules = v; if (v === "away") asked.rules = null; remember(v); } return v; });
    }
    // Once this device has seen the new rules it remembers since when (no more asking for saves): the database's own time then goes on
    // records people keep a copy of (bundles.js watchKept), and a week later, when no older app can be about, copies are used.
    const SEEN = "sb_rules_seen", WEEK = 7 * 24 * 3600 * 1000;
    function seenSince() { try { const v = JSON.parse(localStorage.getItem(SEEN) || "null"); return v && v.r === NEEDS.rules[0] ? +v.at || 0 : 0; } catch (e) { return 0; } }
    function remember(v) {
        if (v === "ok" && !seenSince()) try { localStorage.setItem(SEEN, JSON.stringify({ r: NEEDS.rules[0], at: Date.now() })); } catch (e) { /* storage blocked: asked again next time */ }
        if (v === "old") try { localStorage.removeItem(SEEN); } catch (e) { /* ignore */ }
        if (v !== "away") Bundles.setStamp(v === "ok");
    }
    // Before a save to one of those records: is the stamp allowed? 1 read, once per device.
    async function stampReady(ops) {
        if (!cloud() || Bundles.stamping() || !ops.some(o => Bundles.KEPT_COLS.has(o.col) || (o.reads || []).some(([c]) => Bundles.KEPT_COLS.has(c)))) return;
        if (seenSince()) return Bundles.setStamp(true);
        await askRules();
    }
    // A stamped save was refused: were the older rules put back? Then once more without the stamp.
    async function stampRefused(err) { return cloud() && Bundles.stamping() && !!err && err.code === "permission-denied" && await askRules(true) === "old"; }
    const copiesOn = () => { const t = seenSince(); if (cloud() && t) Bundles.setStamp(true); return cloud() && !!t && Date.now() - t > WEEK; };
    async function askScript(s, again) {
        if (!cloud()) return state[s.key] = "none";
        const url = s.url();
        if (!url) return state[s.key] = "none";
        if (asked[s.key] && !again) return asked[s.key];
        const g = gen;
        return asked[s.key] = (async () => {
            const ctl = typeof AbortController === "function" ? new AbortController() : null, timer = ctl ? setTimeout(() => ctl.abort(), 15000) : null;
            let v = "away";
            try { const out = await (await fetch(url, { signal: ctl ? ctl.signal : undefined })).json(); if (out && out.ok) v = NEEDS.scripts.includes(out.release) ? "ok" : "old"; }
            catch (e) { /* no answer: that is not a wrong version */ }
            finally { clearTimeout(timer); }
            if (g === gen) { state[s.key] = v; if (v === "away") asked[s.key] = null; }
            return v;
        })();
    }
    const matters = () => canBook() || isAdmin();
    // At sign-in, in the background, so the first booking doesn't have to wait for it.
    function start() {
        if (!cloud()) return;
        if (seenSince()) Bundles.setStamp(true);
        if (!matters()) return;
        askRules(); SCRIPTS.filter(s => s.stops).forEach(s => { askScript(s); });
    }
    const PAUSED = "Booking is paused by an Admin. You can still look everything up.";
    const RULES_OLD = "Booking is paused: the database rules of this version are not published yet. Nothing was saved. An Admin can check Settings › Release check.";
    const SHOWS_OLD = "Booking is paused: the Shows Sheet script is still an older version. Nothing was saved. An Admin can check Settings › Release check.";
    // Called before every booking save, Publish and Hide. No answer (a slow script, no signal) doesn't pause: the save itself says so.
    async function guard() {
        if (settings.app && settings.app.bookingPaused === true) throw new Error(PAUSED);
        if (!cloud()) return;
        let r = await askRules();
        if (r === "old") r = await askRules(true);           // published a moment ago?
        if (r === "old") throw new Error(RULES_OLD);
        const s = SCRIPTS.find(x => x.stops);
        // the script's answer is waited for at most 4 seconds
        let v = await Promise.race([askScript(s), new Promise(res => setTimeout(() => res("away"), 4000))]);
        if (v === "old") v = await Promise.race([askScript(s, true), new Promise(res => setTimeout(() => res("old"), 8000))]);
        if (v === "old") throw new Error(SHOWS_OLD);
    }

    // ---------- Settings panel (Admins) ----------
    const LINE = { ok: ["ok", "✓", "matches this app"], old: ["bad", "✗", "is an older version"], away: ["warn", "!", "did not answer"], none: ["muted", "–", "not set up"] };
    const line = (name, v, more) => { const [c, i, t] = LINE[v] || ["muted", "…", "checking"]; return `<li class="rc-${c}"><span class="rc-i">${i}</span> <b>${esc(name)}</b> ${t}${more && v === "old" ? `<span class="u-sub">${more}</span>` : ""}</li>`; };
    function linesHtml() {
        return `<ul class="rc-list"><li class="rc-ok"><span class="rc-i">✓</span> <b>App</b> version ${esc(typeof APP_VERSION === "string" ? APP_VERSION : "?")}</li>
            ${line("Database rules", state.rules, "Booking, Publish and Hide wait until the new rules are published in Firebase.")}
            ${SCRIPTS.map(s => line(s.name, state[s.key], s.stops ? "Booking, Publish and Hide wait until the new script is deployed." : "Paste the new script and deploy it as a new version. The app keeps working meanwhile.")).join("")}</ul>`;
    }
    const monthsAheadFrom = () => { const out = [], last = addMonths(thisMonth(), monthsAhead() - 1); for (let m = thisMonth() > PUBLISH_FROM ? thisMonth() : PUBLISH_FROM; m <= last; m = addMonths(m, 1)) out.push(m); return out; };
    function reportHtml() {
        if (busy) return `<p class="muted small" id="rc-busy">${esc(busy)}</p>`;
        if (!report) return "";
        const r = report, sum = k => r.months.reduce((n, x) => n + x[k], 0), before = sum("before"), after = sum("after"), twice = r.months.flatMap(x => x.twice);
        return `<div class="rc-report"><p><b>${before === after ? "✓" : "✗"} ${plural(before, "booked day")} before, ${after} after.</b> ${before === after ? "Nothing was changed or lost." : "These should be the same unless someone booked meanwhile. Press Prepare months once more, and if they still differ, press Pause booking and ask for help."}</p>
            <p class="small">${plural(sum("filled"), "record")} brought up to date${r.loans ? `, ${plural(r.loans, "open loan")} updated` : ""}.</p>
            ${twice.length ? `<p class="warn-tag">On two shows on one day (please take them off one):</p><ul class="small">${twice.map(t => `<li><b>${esc(t.name)}</b> · ${esc(fmtDay(t.month, t.day))}: ${esc(t.titles.join(" and "))}</li>`).join("")}</ul>` : `<p class="small">Nobody is on two shows on one day.</p>`}</div>`;
    }
    function panelHtml() {
        const paused = !!(settings.app && settings.app.bookingPaused);
        return `<div class="panel form-stack" id="rc-panel"><h3>Release check</h3>
            <p class="muted small">The app, the database rules and the Google scripts are put in place one after the other. While something that keeps bookings right doesn't match, booking, Publish and Hide wait. Everything else works.</p>
            <div id="rc-lines">${linesHtml()}</div>
            <div class="form-actions" style="justify-content:flex-start"><button type="button" class="btn btn-sm" id="rc-again">Check again</button>
                <button type="button" class="btn btn-sm" id="rc-prepare" ${busy ? "disabled" : ""}>Prepare months</button></div>
            <p class="muted small">Press <b>Prepare months</b> once after an upload that says so. It counts the bookings from January 2027 on, gives every booked show its place so nobody can be put on two shows on one day, and lists anyone who already is. It changes no booking.</p>
            <div id="rc-report">${reportHtml()}</div>
            <label class="switch-row"><input type="checkbox" id="rc-pause" ${paused ? "checked" : ""}><span><b>Pause booking</b><span class="u-sub">Nobody can book, publish or hide until this is unticked. People can still look things up and mark their free days.</span></span></label>
        </div>`;
    }
    const repaint = () => { const l = $("rc-lines"), r = $("rc-report"), b = $("rc-prepare"); if (l) l.innerHTML = linesHtml(); if (r) r.innerHTML = reportHtml(); if (b) b.disabled = !!busy; };
    async function checkAll(again) {
        await Promise.all([askRules(again), ...SCRIPTS.map(s => askScript(s, again))].map(p => p.then(repaint, repaint)));
    }
    function bindPanel() {
        if (!$("rc-panel")) return;
        checkAll(false);
        $("rc-again").addEventListener("click", () => { state = {}; repaint(); checkAll(true); });
        $("rc-prepare").addEventListener("click", prepare);
        $("rc-pause").addEventListener("change", async e => {
            const on = e.target.checked;
            try {
                await commitOps([{ op: "merge", col: "settings", id: "app", data: { bookingPaused: on, updatedBy: myEmail(), updatedAt: nowIso() } }, makeLog(on ? "Booking paused" : "Booking resumed", null, [], "Settings › Release check")]);
                toast(on ? "Booking is paused for everyone" : "Booking is on again");
            } catch (er) { e.target.checked = !on; toast(friendlyError(er), "err"); }
        });
    }
    async function prepare() {
        if (busy || !isAdmin()) return;
        if (await askRules(true) === "old") return toast("Publish the new database rules first (Release check shows a red line).", "err");
        busy = "Counting…"; report = null; repaint();
        try {
            const months = [];
            for (const m of monthsAheadFrom()) { busy = `${monthTitle(m)}…`; repaint(); months.push(await Hidden.prepare(m, t => { busy = `${monthTitle(m)}: ${t}`; repaint(); })); }
            busy = "Open loans…"; repaint();
            const loansDone = await fillLoanUnits();
            report = { months, loans: loansDone };
            toast("Months prepared");
        } catch (er) { toast(`Stopped part-way, nothing is lost: ${friendlyError(er)} Press Prepare months again to finish.`, "err", 10000); }
        busy = ""; repaint();
    }
    // Loans that are out since before version 7.3.1 don't list their units' numbers yet; the database rules want them.
    async function fillLoanUnits() {
        const open = (await store.getAll("loans", { where: [["status", "in", ["approved", "collected", "returnRequested"]]] })).filter(l => !Array.isArray(l.assetIds) && (l.assigned || []).length);
        for (let i = 0; i < open.length; i += 20) {
            await commitOps(open.slice(i, i + 20).map(l => ({ op: "read", reads: [["loans", l.id]], build: ([d]) => !d || Array.isArray(d.assetIds) ? [] : [{ op: "update", col: "loans", id: l.id, data: { assetIds: uniq((d.assigned || []).map(u => u.assetId).filter(Boolean)) } }] })));
        }
        return open.length;
    }
    return { start, guard, stampReady, stampRefused, copiesOn, panelHtml, bindPanel, checkAll, prepare, rulesOk: () => state.rules === "ok", states: () => ({ ...state }),
        reset() { gen++; state = {}; asked = {}; busy = ""; report = null; } };
})();
