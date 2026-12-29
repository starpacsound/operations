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
    const NEEDS = { rules: ["rules-7-3-4"], scripts: { shows: ["7.3.4"], backup: ["7.3.4", "7.3.5"], guides: ["7.3.2"], sheetimport: ["7.3.2", "7.3.5"] } };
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
    let lists = null;                     // Prepare gear lists: how many got their month
    let busy = "", report = null;         // Prepare months: what it is doing, and what it found

    function askRules(again) {
        if (!cloud()) { state.rules = "ok"; return Promise.resolve("ok"); }
        if (asked.rules && !again) return asked.rules;
        const g = gen;
        const knows = name => store.getDoc("release", name).then(() => "ok", err => (err && err.code === "permission-denied" ? "old" : "away"));
        return asked.rules = knows(NEEDS.rules[0]).then(async v => {
            const before = v === "old" ? await knows(STAMPED[0]) : v;       // the version before knows the time too, only not on bookings
            if (g === gen) { state.rules = v; if (v === "away") asked.rules = null; remember(v, before === "ok"); }
            return v;
        });
    }
    // Once this device has seen the new rules it remembers since when (no more asking for saves): the database's own time then goes on
    // records people keep a copy of (bundles.js watchKept), and a week later, when no older app can be about, copies are used.
    const STAMPED = ["rules-7-3-2", ...NEEDS.rules];      // every version of the rules that knows that time
    const SEEN = "sb_rules_seen", WEEK = 7 * 24 * 3600 * 1000;
    function seenSince() { try { const v = JSON.parse(localStorage.getItem(SEEN) || "null"); return v && STAMPED.includes(v.r) ? +v.at || 0 : 0; } catch (e) { return 0; } }
    const booksSeen = () => { try { const v = JSON.parse(localStorage.getItem(SEEN) || "null"); return !!v && NEEDS.rules.includes(v.r); } catch (e) { return false; } };
    function remember(v, stamped) {
        if (v === "away") return;
        try {
            if (v === "ok" && !(seenSince() && booksSeen())) localStorage.setItem(SEEN, JSON.stringify({ r: NEEDS.rules[0], at: seenSince() || Date.now() }));
            if (v === "old" && !stamped) localStorage.removeItem(SEEN);
        } catch (e) { /* storage blocked: asked again next time */ }
        Bundles.setStamp(stamped, v === "ok");
    }
    // Before a save to one of those records: is the stamp allowed? 1 read, once per device.
    async function stampReady(ops) {
        const on = test => ops.some(o => test(o.col) || (o.reads || []).some(([c]) => test(c))), books = on(c => c === "bookings");
        if (!cloud() || !(books || on(c => Bundles.KEPT_COLS.has(c))) || Bundles.stamping(books)) return;
        if (seenSince()) Bundles.setStamp(true, booksSeen());
        if (!Bundles.stamping(books)) await askRules();
    }
    // A save was refused: do the published rules know another stamp than this device thought? Then once more.
    async function stampRefused(err) {
        if (!cloud() || !err || err.code !== "permission-denied") return false;
        const was = [Bundles.stamping(), Bundles.stamping(true)].join();
        return await askRules(true) !== "away" && [Bundles.stamping(), Bundles.stamping(true)].join() !== was;
    }
    const booksStamped = () => cloud() && (state.rules === "ok" || booksSeen());
    const copiesOn = () => { const t = seenSince(); if (cloud() && t && !Bundles.stamping()) Bundles.setStamp(true, booksSeen()); return cloud() && !!t && Date.now() - t > WEEK; };
    async function askScript(s, again) {
        if (!cloud()) return state[s.key] = "none";
        const url = s.url();
        if (!url) return state[s.key] = "none";
        if (asked[s.key] && !again) return asked[s.key];
        const g = gen;
        return asked[s.key] = (async () => {
            const ctl = typeof AbortController === "function" ? new AbortController() : null, timer = ctl ? setTimeout(() => ctl.abort(), 15000) : null;
            let v = "away";
            try { const out = await (await fetch(url, { signal: ctl ? ctl.signal : undefined })).json(); if (out && out.ok) v = NEEDS.scripts[s.key].includes(out.release) ? "ok" : "old"; }
            catch (e) { /* no answer: that is not a wrong version */ }
            finally { clearTimeout(timer); }
            if (g === gen) { state[s.key] = v; if (v === "away") asked[s.key] = null; else if (s.stops) checked(v === "ok"); }
            return v;
        })();
    }
    const matters = () => canBook() || isAdmin();
    // At sign-in, in the background, so the first booking doesn't have to wait for it.
    function start() {
        if (!cloud()) return;
        if (seenSince()) Bundles.setStamp(true, booksSeen());
        if (!matters()) return;
        askRules(); SCRIPTS.filter(s => s.stops).forEach(s => { askScript(s); });
    }
    // v7.3.4: "no answer" is not "matches". Without an answer a booking only goes ahead when this device saw the right script within the last day.
    const CHECKED = "sb_script_ok", DAY = 24 * 3600 * 1000, need = () => NEEDS.scripts.shows.join();
    function checked(ok) { try { if (ok) localStorage.setItem(CHECKED, JSON.stringify({ v: need(), at: Date.now() })); else localStorage.removeItem(CHECKED); } catch (e) { /* storage blocked: asked each time */ } }
    function checkedToday() { try { const c = JSON.parse(localStorage.getItem(CHECKED) || "null"), age = c ? Date.now() - c.at : -1; return !!c && c.v === need() && age >= 0 && age < DAY; } catch (e) { return false; } }
    const NOT_CHECKED = "The Shows Sheet script did not answer, so it could not be checked and nothing was saved. Try again in a minute. What you typed is still here.";
    const paused = () => !!settings.app && settings.app.bookingPaused === true;
    const PAUSED = "Booking is paused by an Admin. You can still look everything up.";
    const RULES_OLD = "Booking is paused: the database rules of this version are not published yet. Nothing was saved. An Admin can check Settings › Release check.";
    const SHOWS_OLD = "Booking is paused: the Shows Sheet script is still an older version. Nothing was saved. An Admin can check Settings › Release check.";
    // Called before every save of a show or booking, Publish and Hide. The pause itself is also kept by the database rules.
    async function guard() {
        if (paused()) throw new Error(PAUSED);
        if (!cloud()) return;
        let r = await askRules();
        if (r !== "ok") r = await askRules(true);           // published a moment ago, or the signal was gone
        if (r === "old") throw new Error(RULES_OLD);
        if (r !== "ok") throw Object.assign(new Error(NO_CONNECTION), { code: "unavailable" });
        const s = SCRIPTS.find(x => x.stops), within = (p, ms, v) => Promise.race([p, new Promise(res => setTimeout(() => res(v), ms))]);
        // the script's answer is waited for at most 4 seconds when it was right earlier today, otherwise as long as it takes to start (15 seconds, twice)
        let v = checkedToday() ? await within(askScript(s), 4000, "today") : await askScript(s);
        if (v === "away" && !checkedToday()) v = await askScript(s, true);
        if (v === "old") v = await within(askScript(s, true), 15000, "old");
        if (v === "old") throw new Error(SHOWS_OLD);
        if (v === "away" && !checkedToday()) throw new Error(NOT_CHECKED);
        if (paused()) throw new Error(PAUSED);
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
        if (lists) return `<div class="rc-report"><p><b>✓ ${lists.n ? `${plural(lists.n, "gear list")} got ${lists.n === 1 ? "its" : "their"} month.` : "Every gear list already had its month."}</b> Nothing else on them was changed.</p></div>`;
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
                <button type="button" class="btn btn-sm ${gearMonthsOn() ? "" : "btn-primary"}" id="rc-lists" ${busy ? "disabled" : ""}>Prepare gear lists</button>
                <button type="button" class="btn btn-sm" id="rc-prepare" ${busy ? "disabled" : ""}>Prepare months</button></div>
            ${gearMonthsOn() ? "" : `<p class="warn-tag" id="rc-lists-due">One step is left: press <b>Prepare gear lists</b>. Until then Members can't open their gear lists.</p>`}
            <p class="muted small">Press <b>Prepare months</b> once after an upload that says so. It counts the bookings from January 2027 on, gives every booked show its place so nobody can be put on two shows on one day, and lists anyone who already is. It changes no booking.</p>
            <div id="rc-report">${reportHtml()}</div>
            <label class="switch-row"><input type="checkbox" id="rc-pause" ${paused ? "checked" : ""}><span><b>Pause booking</b><span class="u-sub">Nobody, Admins included, can add or change shows, calls and bookings, publish or hide until this is unticked. The database keeps to it too. People can still look things up, mark their free days, withdraw and sign gear in and out.</span></span></label>
        </div>`;
    }
    const repaint = () => { const l = $("rc-lines"), r = $("rc-report"), b = $("rc-prepare"), g = $("rc-lists"), due = $("rc-lists-due"); if (g) g.disabled = !!busy; if (due && gearMonthsOn()) due.remove(); if (l) l.innerHTML = linesHtml(); if (r) r.innerHTML = reportHtml(); if (b) b.disabled = !!busy; };
    async function checkAll(again) {
        await Promise.all([askRules(again), ...SCRIPTS.map(s => askScript(s, again))].map(p => p.then(repaint, repaint)));
    }
    function bindPanel() {
        if (!$("rc-panel")) return;
        checkAll(false);
        $("rc-again").addEventListener("click", () => { state = {}; repaint(); checkAll(true); });
        $("rc-prepare").addEventListener("click", () => { lists = null; prepare(); });
        $("rc-lists").addEventListener("click", prepareLists);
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
        if (paused()) return toast("Booking is paused, and this button writes to the bookings. Untick Pause booking first.", "err");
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
    // v7.3.4: gives every gear list its month (the show's own; "" for an ordinary sign-out), so the database can keep the lists of hidden months from
    // Members. Changes nothing else on a list. Safe to press again: lists that have their month are left alone. Works while booking is paused.
    async function prepareLists() {
        if (busy || !isAdmin()) return;
        if (await askRules(true) !== "ok") return toast("Publish the new database rules first (Release check shows a red line).", "err");
        busy = "Reading the gear lists…"; lists = null; repaint();
        try {
            const todo = (await store.getAll("shows")).filter(s => typeof s.month !== "string"), days = new Map();
            const odd = [], refused = er => /permission-denied/.test(String((er && er.code) || ""));
            const ids = uniq(todo.filter(s => s.jobId).map(s => s.jobId));
            (await Bundles.inGroups(ids, id => store.getDoc("jobs", id))).forEach((j, i) => { if (j && j.date) days.set(ids[i], j.month || j.date.slice(0, 7)); });
            for (let i = 0; i < todo.length; i += 10) {
                const give = part => commitOps(part.map(s => ({ op: "read", reads: [["shows", s.id]], build: ([d]) => !d || typeof d.month === "string" ? []
                    : [{ op: "update", col: "shows", id: s.id, data: { month: d.jobId ? days.get(d.jobId) || String(d.showDate || d.signedOutAt || "2026-01").slice(0, 7) : "" } }] })));
                const part = todo.slice(i, i + 10);
                // a list the database refuses (damaged, from long ago) never holds up the others: they go one by one, and it is named
                try { await give(part); } catch (er) { if (!refused(er)) throw er; for (const s of part) { try { await give([s]); } catch (e) { if (!refused(e)) throw e; odd.push(`${s.title || "No name"}${s.showDate ? ` (${fmtDate(s.showDate)})` : ""}`); } } }
                busy = `Gear lists: ${Math.min(i + 10, todo.length)} of ${todo.length}`; repaint();
            }
            await commitOps([{ op: "merge", col: "settings", id: "app", data: { gearMonths: true, updatedBy: myEmail(), updatedAt: nowIso() } }]);
            settings.app = { ...(settings.app || {}), gearMonths: true };
            lists = { n: todo.length - odd.length };
            if (odd.length) toast(`Gear lists prepared, except ${plural(odd.length, "damaged list")} that only Admins and bookers still see: ${odd.slice(0, 5).join(", ")}`, "err", 15000);
            else toast("Gear lists prepared");
        } catch (er) { toast(`Stopped part-way, nothing is lost: ${friendlyError(er)} Press Prepare gear lists again to finish.`, "err", 10000); }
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
    return { start, guard, stampReady, stampRefused, copiesOn, booksStamped, panelHtml, bindPanel, checkAll, prepare, prepareLists, rulesOk: () => state.rules === "ok", states: () => ({ ...state }),
        reset() { gen++; state = {}; asked = {}; busy = ""; report = null; lists = null; } };
})();
