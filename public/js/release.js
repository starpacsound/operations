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
    // rules: the version this app needs. RULES_BEFORE: earlier ones, newest first: only to say in the panel which one is published now.
    const RULES_BEFORE = ["rules-7-3-6", "rules-7-3-5", "rules-7-3-4", "rules-7-3-2"];
    const NEEDS = { rules: ["rules-7-3-7"], scripts: { shows: ["7.3.4"], backup: ["7.3.7"], guides: ["7.3.7"], sheetimport: ["7.3.5"] } };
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
    let state = {}, asked = {}, gen = 0, found = {};      // found: the version that answered (Release check shows it beside the one needed)
    let lists = null;                     // Prepare gear lists: the totals before and after
    let unclear = null;                   // gear lists an Admin has to look at: [{ id, title, date, why }]
    let busy = "", report = null;         // Prepare months: what it is doing, and what it found

    function askRules(again) {
        if (!cloud()) { state.rules = "ok"; return Promise.resolve("ok"); }
        if (asked.rules && !again) return asked.rules;
        const g = gen;
        const knows = name => store.getDoc("release", name).then(() => "ok", err => (err && err.code === "permission-denied" ? "old" : "away"));
        return asked.rules = knows(NEEDS.rules[0]).then(async v => {
            let was = v === "ok" ? NEEDS.rules[0] : "";
            if (v === "old") for (const name of RULES_BEFORE) if (await knows(name) === "ok") { was = name; break; }
            const before = v === "old" ? (was ? "ok" : "old") : v;           // earlier versions know the time too, the oldest only not on bookings
            if (g === gen) { state.rules = v; found.rules = v === "away" ? "" : was || "?"; if (v === "away") asked.rules = null; remember(v, before === "ok", was); }
            return v;
        });
    }
    // Once this device has seen the new rules it remembers since when (no more asking for saves): the database's own time then goes on
    // records people keep a copy of (bundles.js watchKept), and a week later, when no older app can be about, copies are used.
    const BOOKS = ["rules-7-3-4", "rules-7-3-5", "rules-7-3-6", ...NEEDS.rules], STAMPED = ["rules-7-3-2", ...BOOKS];      // every version of the rules that knows that time (BOOKS: on bookings too)
    const SEEN = "sb_rules_seen", WEEK = 7 * 24 * 3600 * 1000;
    function seenSince() { try { const v = JSON.parse(localStorage.getItem(SEEN) || "null"); return v && STAMPED.includes(v.r) ? +v.at || 0 : 0; } catch (e) { return 0; } }
    const booksSeen = () => { try { const v = JSON.parse(localStorage.getItem(SEEN) || "null"); return !!v && BOOKS.includes(v.r); } catch (e) { return false; } };
    function remember(v, stamped, was) {       // was = the rules that answered
        if (v === "away") return;
        const books = BOOKS.includes(was);
        try {
            if (books && !(seenSince() && booksSeen())) localStorage.setItem(SEEN, JSON.stringify({ r: was, at: seenSince() || Date.now() }));
            if (v === "old" && !stamped) localStorage.removeItem(SEEN);
        } catch (e) { /* storage blocked: asked again next time */ }
        Bundles.setStamp(stamped, books);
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
            try { const out = await (await fetch(url, { signal: ctl ? ctl.signal : undefined })).json(); if (out && out.ok && "full" in out) { state.full = out.full || "never"; state.fullFailed = !!out.fullFailed; } if (out && out.ok) { v = NEEDS.scripts[s.key].includes(out.release) ? "ok" : "old"; if (g === gen) found[s.key] = String(out.release || "?").slice(0, 20); } }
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
    const ver = v => v === "?" ? "an older version" : String(v).replace(/^rules-/, "").replace(/-/g, ".");
    const versions = (need, got) => `<span class="u-sub">needs ${esc(need.map(ver).join(" or "))}${got ? ` · found ${esc(ver(got))}` : ""}</span>`;
    const line = (name, v, more, vers) => { const [c, i, t] = LINE[v] || ["muted", "…", "checking"]; return `<li class="rc-${c}"><span class="rc-i">${i}</span> <b>${esc(name)}</b> ${t}${v === "none" ? "" : vers}${more && v === "old" ? `<span class="u-sub">${more}</span>` : ""}</li>`; };
    // v7.3.5: the nightly backup of everything (backup script). Two nights without one is a warning.
    function fullLine() {
        if (!state.full) return "";
        const at = Date.parse(state.full), old = !(Date.now() - at < 50 * 3600000), failed = !!state.fullFailed, bad = old || failed;
        return `<li class="rc-${bad ? "bad" : "ok"}"><span class="rc-i">${bad ? "✗" : "✓"}</span> <b>Backup of everything</b> ${failed ? "the last try was not complete." : ""} ${at ? `last made ${esc(fmtDateTime(state.full))}` : "has not been set up"}${bad ? `<span class="u-sub">${failed && at ? "That good copy was kept. " : ""}Open the backup Sheet › Showbase admin › “Backup of everything: ${at ? "how is it?" : "set up"}”.</span>` : ""}</li>`;
    }
    function linesHtml() {
        return `<ul class="rc-list"><li class="rc-ok"><span class="rc-i">✓</span> <b>App</b> version ${esc(typeof APP_VERSION === "string" ? APP_VERSION : "?")}</li>
            ${line("Database rules", state.rules, "Booking, Publish and Hide wait until the new rules are published in Firebase.", versions(NEEDS.rules, found.rules))}
            ${SCRIPTS.map(s => line(s.name, state[s.key], s.stops ? "Booking, Publish and Hide wait until the new script is deployed." : "Paste the new script and deploy it as a new version. The app keeps working meanwhile.", versions(NEEDS.scripts[s.key], found[s.key]))).join("")}${fullLine()}</ul>`;
    }
    const monthsAheadFrom = () => { const out = [], last = addMonths(thisMonth(), monthsAhead() - 1); for (let m = thisMonth() > PUBLISH_FROM ? thisMonth() : PUBLISH_FROM; m <= last; m = addMonths(m, 1)) out.push(m); return out; };
    function reportHtml() {
        if (busy) return `<p class="muted small" id="rc-busy">${esc(busy)}</p>`;
        if (lists) return `<div class="rc-report"><p><b>${lists.odd ? "!" : "✓"} ${plural(lists.all, "gear list")}: ${lists.before} had a month or need none before, ${lists.after} have now${lists.odd ? `, ${lists.odd} to look at` : ""}.</b> Nothing else on them was changed.</p></div>`;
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
            <div id="rc-unclear">${unclearHtml()}</div>
            <p class="muted small">Press <b>Prepare months</b> once after an upload that says so. It counts the bookings from January 2027 on, gives every booked show its place so nobody can be put on two shows on one day, and lists anyone who already is. It changes no booking.</p>
            <div id="rc-report">${reportHtml()}</div>
            <label class="switch-row"><input type="checkbox" id="rc-pause" ${paused ? "checked" : ""}><span><b>Pause booking</b><span class="u-sub">Nobody, Admins included, can add or change shows, calls and bookings, publish or hide until this is unticked. The database keeps to it too. People can still look things up, mark their free days, withdraw and sign gear in and out.</span></span></label>
        </div>`;
    }
    const repaint = () => { const u = $("rc-unclear"); if (u) u.innerHTML = unclearHtml(); const l = $("rc-lines"), r = $("rc-report"), b = $("rc-prepare"), g = $("rc-lists"), due = $("rc-lists-due"); if (g) g.disabled = !!busy; if (due && gearMonthsOn()) due.remove(); if (l) l.innerHTML = linesHtml(); if (r) r.innerHTML = reportHtml(); if (b) b.disabled = !!busy; };
    async function checkAll(again) {
        await Promise.all([askRules(again), ...SCRIPTS.map(s => askScript(s, again))].map(p => p.then(repaint, repaint)));
    }
    function bindPanel() {
        if (!$("rc-panel")) return;
        checkAll(false); loadUnclear();
        $("rc-unclear").addEventListener("click", e => {
            const b = e.target.closest("[data-rc-use],[data-rc-keep]"); if (!b) return;
            const id = b.dataset.rcUse || b.dataset.rcKeep, box = b.closest("[data-rc-list]").querySelector("[data-rc-month]");
            decideList(id, b.dataset.rcUse ? box.value || "-" : "");
        });
        $("rc-again").addEventListener("click", () => { state = {}; found = {}; repaint(); checkAll(true); });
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
        // v7.3.5: while booking is paused only the Primary Admin may, so a restored roster can be looked at before anybody books
        if (paused() && !isPrimary()) return toast("Booking is paused, and this button writes to the bookings. The Primary Admin can press it now; anybody else after Pause booking is unticked.", "err");
        busy = "Counting…"; report = null; repaint();
        try {
            const months = [];
            for (const m of monthsAheadFrom()) { busy = `${monthTitle(m)}…`; repaint(); months.push(await Hidden.prepare(m, t => { busy = `${monthTitle(m)}: ${t}`; repaint(); }, paused())); }
            busy = "Open loans…"; repaint();
            const loansDone = await fillLoanUnits();
            report = { months, loans: loansDone };
            toast("Months prepared");
        } catch (er) { toast(`Stopped part-way, nothing is lost: ${friendlyError(er)} Press Prepare months again to finish.`, "err", 10000); }
        busy = ""; repaint();
    }
    // v7.3.4: gives every gear list its month (the show's own; "" for an ordinary sign-out), so the database can keep the lists of hidden months from
    // Members. Changes nothing else on a list. Safe to press again. Works while booking is paused.
    // A month is never guessed: a list whose show is gone or has no date, and with no usable date of its own, is left exactly as it is. Its number goes on a
    // list in settings/app (gearUnclear; numbers only, because everybody reads that record), and an Admin gives it a month or keeps it for Admins and
    // bookers (gearKept). Only when every list is decided does the app call it finished (gearMonths).
    const okMonth = m => typeof m === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(m);
    const okDay = d => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d) && !isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
    const listDone = s => s.jobId ? okMonth(s.month) : typeof s.month === "string";
    // The list's month, or null when it can't be known. job: the show it belongs to (null = gone).
    const monthOf = (s, job) => !s.jobId ? "" : job && okDay(job.date) ? job.date.slice(0, 7) : job && okMonth(job.month) ? job.month : !job && okDay(s.showDate) ? s.showDate.slice(0, 7) : null;
    const known = k => { const l = settings.app && settings.app[k]; return Array.isArray(l) ? l : []; };
    const MANY = 300;                      // numbers kept in the record; more than that are found again by pressing the button once more
    // change(app) => { odd, kept, more }: worked out from the record as it is at that moment, so two Admins at once don't undo each other
    async function saveLists(change) {
        let data = null;
        await commitOps([{ op: "read", reads: [["settings", "app"]], build: ([d]) => {
            const c = change(d || {});
            data = { gearUnclear: c.odd.slice(0, MANY), gearMore: c.more || c.odd.length > MANY, gearKept: c.kept.slice(0, 1000), gearMonths: !c.odd.length && !c.more, updatedBy: myEmail(), updatedAt: nowIso() };
            return [{ op: "merge", col: "settings", id: "app", data }];
        } }]);
        settings.app = { ...(settings.app || {}), ...data };
    }
    const whyOdd = (s, job) => job ? "its show has no usable date" : "its show was deleted, and the list has no usable date";
    async function describe(id) {
        const s = await store.getDoc("shows", id);
        if (!s || listDone(s)) return null;           // put right or deleted meanwhile
        const job = s.jobId ? await store.getDoc("jobs", s.jobId) : null, m = monthOf(s, job);
        return { id, title: s.title || "No name", date: okDay(s.showDate) ? fmtDate(s.showDate) : "", month: m || "", why: m === null ? whyOdd(s, job) : "the database refused to save it: something else on it is damaged" };
    }
    async function loadUnclear() {
        const ids = known("gearUnclear");
        if (!isAdmin() || !ids.length) { unclear = null; return; }
        try { unclear = (await Bundles.inGroups(ids.slice(0, 50), describe)).filter(Boolean); } catch (er) { unclear = null; }
        repaint();
    }
    function unclearHtml() {
        const n = known("gearUnclear").length;
        if (!n) return "";
        return `<div class="rc-report"><p class="warn-tag">${plural(n, "gear list")} to look at. Members can't open their gear lists until each one is decided.</p>${!unclear ? `<p class="muted small">Loading them…</p>` : `<ul class="small">${unclear.map(u => `<li data-rc-list="${esc(u.id)}"><b>${esc(u.title)}</b>${u.date ? ` · ${esc(u.date)}` : ""}: ${esc(u.why)}.
                <span class="toolbar"><input type="month" class="filter-input" data-rc-month aria-label="Month of ${esc(u.title)}" value="${esc(u.month)}"><button type="button" class="btn btn-sm" data-rc-use="${esc(u.id)}">Use this month</button>
                <button type="button" class="btn btn-sm" data-rc-keep="${esc(u.id)}">Keep it for Admins and bookers only</button></span></li>`).join("")}</ul>${n > unclear.length ? `<p class="muted small">Press Prepare gear lists again after these to see the others.</p>` : ""}`}</div>`;
    }
    // month "" = it stays as it is, seen by Admins and bookers only
    async function decideList(id, month) {
        if (busy || !isAdmin()) return;
        if (month && !okMonth(month)) return toast("Choose the month first.", "err");
        try {
            if (month) await commitOps([{ op: "read", reads: [["shows", id]], build: ([d]) => !d || listDone(d) ? [] : [{ op: "update", col: "shows", id, data: { month } }] }]);
            const arr = l => Array.isArray(l) ? l : [];
            await saveLists(d => ({ odd: arr(d.gearUnclear).filter(x => x !== id), kept: month ? arr(d.gearKept) : uniq([...arr(d.gearKept), id]), more: !!d.gearMore }));
            const left = known("gearUnclear");
            unclear = (unclear || []).filter(u => u.id !== id);
            toast(left.length ? `Saved. ${plural(left.length, "gear list")} left.` : settings.app.gearMore ? "Saved. There were more than fit here: press Prepare gear lists again." : "Saved. All gear lists are prepared.");
        } catch (er) { toast(friendlyError(er) + (/permission-denied/.test(String((er && er.code) || "")) ? " This list is damaged: keep it for Admins and bookers only." : ""), "err", 10000); }
        repaint();
    }
    async function prepareLists() {
        if (busy || !isAdmin()) return;
        if (await askRules(true) !== "ok") return toast("Publish the new database rules first (Release check shows a red line).", "err");
        busy = "Reading the gear lists…"; lists = null; repaint();
        try {
            const every = await store.getAll("shows"), kept = known("gearKept").filter(id => every.some(s => s.id === id && !listDone(s)));
            const todo = every.filter(s => !listDone(s) && !kept.includes(s.id)), jobs = new Map();
            const refused = er => /permission-denied/.test(String((er && er.code) || "")), odd = [];
            const ids = uniq(todo.filter(s => s.jobId).map(s => s.jobId));
            (await Bundles.inGroups(ids, id => store.getDoc("jobs", id))).forEach((j, i) => jobs.set(ids[i], j));
            const sure = todo.filter(s => { const m = monthOf(s, jobs.get(s.jobId)); if (m === null) odd.push(s.id); return m !== null; });
            for (let i = 0; i < sure.length; i += 10) {
                const give = part => commitOps(part.map(s => ({ op: "read", reads: [["shows", s.id]], build: ([d]) => { const m = d && !listDone(d) ? monthOf(d, jobs.get(d.jobId)) : null; return m === null ? [] : [{ op: "update", col: "shows", id: s.id, data: { month: m } }]; } })));
                const part = sure.slice(i, i + 10);
                // a list the database refuses (damaged, from long ago) never holds up the others: they go one by one
                try { await give(part); } catch (er) { if (!refused(er)) throw er; for (const s of part) { try { await give([s]); } catch (e) { if (!refused(e)) throw e; odd.push(s.id); } } }
                busy = `Gear lists: ${Math.min(i + 10, sure.length)} of ${sure.length}`; repaint();
            }
            await saveLists(() => ({ odd, kept, more: false }));
            lists = { all: every.length, before: every.length - todo.length, after: every.length - odd.length, odd: odd.length };
            if (odd.length) toast(`${plural(odd.length, "gear list")} could not be given a month for certain. They are named in Release check: decide each one there.`, "err", 15000);
            else toast("Gear lists prepared");
            busy = ""; await loadUnclear();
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
    return { start, guard, stampReady, stampRefused, copiesOn, booksStamped, panelHtml, bindPanel, checkAll, prepare, prepareLists, loadUnclear, decideList, rulesOk: () => state.rules === "ok", states: () => ({ ...state }),
        reset() { gen++; state = {}; asked = {}; found = {}; busy = ""; report = null; lists = null; unclear = null; } };
})();
