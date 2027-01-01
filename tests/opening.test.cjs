// Checks for v6.8 change 6 (opening the app, lists and redraw): R2, R4, H9, H13, F1, R5, H12.
// The live-data part of public/js/shell.js is run with a fake store that records every listener, so the lists started at
// opening, the fallback when an index is missing, and what a page waits for can be counted without Firebase.
// Run: node tests/opening.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const read = f => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const tick = () => new Promise(r => setTimeout(r, 5));

// The live-data part of shell.js: from startData to the tick listener (whatever helpers sit between them).
const SHELL = process.env.OPENING_SHELL ? fs.readFileSync(process.env.OPENING_SHELL, "utf8") : read("shell.js");   // OPENING_SHELL: run against another copy (mutation checks)
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < 0) throw new Error("marker not found: " + a); return s.slice(i, j); };
const LIVE = cut(SHELL, "let bundleTipShown = false;", "// Ticks load only while Inventory Check is open");
const STOP = cut(SHELL, "function stopData() {", "\n}\n") + "\n}\n";
const PERMS = read("perms.js");
const DATA_CHANGED = (() => { const i = SHELL.indexOf("function dataChanged("), line = SHELL.slice(i, SHELL.indexOf("\n", i)); return line.endsWith("}") ? line + "\n" : SHELL.slice(i, SHELL.indexOf("\n}\n", i)) + "\n}\n"; })();
const KEEP_CLOSED = cut(read("loans.js"), "function keepJustClosed(rows) {", "\n}\n") + "\n}\n";

// One app session: a person (role + optional ticks), a fake store and the globals shell.js reads.
function session(role, opts = {}) {
    const calls = [];         // every listener started: { kind, col, id, q, cb, err, stopped }
    const store = {
        mode: opts.mode || "cloud",
        watchCol(col, q, cb, err) { const c = { kind: "col", col, q: JSON.parse(JSON.stringify(q || {})), cb, err, stopped: false }; calls.push(c); return () => { c.stopped = true; }; },
        watchDoc(col, id, cb, err) { const c = { kind: "doc", col, id, cb, err, stopped: false }; calls.push(c); return () => { c.stopped = true; }; },
        getAll: async (col, q) => { const c = { kind: "get", col, q: JSON.parse(JSON.stringify(q || {})) }; calls.push(c); if (opts.getAll) return opts.getAll(c); return []; },
        getDoc: async (col, id) => { calls.push({ kind: "getDoc", col, id }); return null; }
    };
    const ctx = {
        console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Object, Array, String, Math,
        window: { APP_CONFIG: { firebase: { projectId: "p" } } }, APP_CONFIG: { firebase: { projectId: "p" } },
        store, toasts: [], renders: 0, badges: 0, currentView: opts.view || "today",
    };
    vm.createContext(ctx);
    vm.runInContext(PERMS + "\nthis.resolveTemplate = resolveTemplate;", ctx);
    const tpl = ctx.resolveTemplate(role, null);
    const perm = JSON.parse(JSON.stringify(tpl.perm));
    Object.entries(opts.ticks || {}).forEach(([m, fs]) => { perm[m] = perm[m] || {}; fs.forEach(f => { perm[m][f] = true; }); });
    Object.entries(opts.unticks || {}).forEach(([m, fs]) => { fs.forEach(f => { if (perm[m]) perm[m][f] = false; }); });
    ctx.profile = { role, status: "active", viewCats: opts.cats || [] };
    ctx.perm = perm;
    const prelude = `
        var inventory = [], tickets = [], loans = [], liveLoans = [], oldLoans = [], shows = [], showsOld = [], discrepancies = [], audits = [],
            users = [], availMine = [], availMineSeen = null, reminders = [], myJobs = [], crewRoleMap = {}, settings = {}, checks = {};
        var invLoaded = false, invError = false, bundlesLegacy = false, dataUnsubs = [], mergeShows = () => {}, logWatch = null, pendingRender = false, appRunning = true;
        var authUser = { uid: "me" }; const document = { querySelector: () => null, addEventListener() {} }, Hidden = { COL: "bookings", join: (a, b) => b ? { ...(a || {}), ...b } : a, reset() {} };
        const PUBLISH_FROM = "2027-01", today = () => "2026-12-20";
        const $ = () => null;
        const LOAN_OPEN_STATUSES = ["requested", "approved", "collected", "returnRequested"];
        const SHOWS_LIVE_DAYS = 60, LOG_PAGE = 50;
        const isAdmin = () => profile.role === "Admin";
        const can = (m, f) => isAdmin() || !!(perm[m] || {})[f];
        const tabOn = k => can(k, "view");
        const coTool = f => isAdmin() || (profile.role === "Co-Admin" && can("admin", f));
        const peopleEditor = () => isAdmin() || ["approve", "names", "disable", "ticks"].some(coTool);
        const pList = k => Array.isArray(profile[k]) ? profile[k] : [];
        const canBook = () => can("avail", "book");
        const canSeeAll = () => can("avail", "viewAll") || canBook();
        const seesHidden = () => canSeeAll();
        const ListCrew = { again() {} };
        const uniq = a => [...new Set(a)];
        const addDays = n => { const d = new Date(Date.UTC(2026, 11, 15) + n * 86400000); return d.toISOString().slice(0, 10); };
        const thisMonth = () => "2026-12";
        const addMonths = (m, k) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + k, 1)).toISOString().slice(0, 7);
        const backLimit = () => -1, firstMonthSeen = () => "", tooOld = () => false;                  // no limit on how far back
        const friendlyError = e => String((e && e.message) || e);
        const toast = (m, k) => toasts.push(m);
        const setSync = () => {};
        const refreshDynamicDropdowns = () => {};
        const applyConditions = () => {}, fillConditionSelects = () => {};
        let prevLiveLoanIds = new Set();
        ${KEEP_CLOSED}
        const mergeLoans = () => { const live = new Set(liveLoans.map(l => l.id)); loans = [...liveLoans, ...oldLoans.filter(l => !live.has(l.id))]; dataChanged(); };
        const netReset = () => {}, gdPeopleReset = () => {}; const maybeAskToast = () => {}; const maybeBookingBanner = () => {}; var availGridUnsub = null; const syncToday = () => {}; const monthPublished = m => m < "2027-01" || ((settings.app && settings.app.publishedMonths) || []).includes(m); const memberBlind = m => m >= "2027-01" && !((settings.app && settings.app.publishedMonths) || []).includes(m) && !seesHidden(); let softAlerts = [], myPrefs = {};
        const resetLogPages = () => {}, onLiveLogs = () => {}, renderLogs = () => {};
        var auditsLive = []; const keepJustFinished = () => {}, mergeAudits = () => {};
        const syncTicks = () => {}, followClosing = () => {}, stopTicks = () => {}, stopToday = () => {}, publishArrived = () => {}, stopAvailGrid = () => {}, stopMonthJobs = () => {};
        const renderNavBadges = () => { badges++; };
        const resetSearchCache = () => {};
        const requestRender = () => { renders++; };
        const VIEWS = { today: { render() {} }, catalogue: { render() {} }, rack: { render() {} }, check: { render() {} }, ip: { render() {} }, sw: { render() {} },
            guides: { render() {} }, guidesmanage: { render() {} }, maintenance: { render() {} }, loans: { render() {} }, shows: { render() {} },
            availability: { render() {} }, events: { render() {} }, logs: { render() {} }, users: { render() {} }, branding: { render() {} } };
        const Release = { copiesOn: () => false }; var oldFrom = "", showsOldFrom = ""; const pendingRoles = new Map();
        const Bundles = { inv: { cb() {}, err() {} }, watchKept: (st, o, cb, err) => st.watchCol(o.col, o.q, cb, err), inGroups: (l, f) => Promise.all(l.map(f)), setTrusted() {}, watchInventory(st, o, cb, err) { Bundles.inv = { cb, err }; return () => {}; },
            setInterest(on) { Bundles.interest = on; return Bundles.catchUpResult || null; }, interest: true };
        const People = { setCanFix() {}, watch(st, o, cb, err) { const c = { kind: "people", opts: o, cb, err, stopped: false }; store._people.push(c); return () => { c.stopped = true; }; } };
        ${DATA_CHANGED}
    `;
    store._people = [];
    vm.runInContext(prelude + LIVE + STOP + `
        this.startData = startData; this.stopData = stopData; this.publishedChanged = typeof publishedChanged === "function" ? publishedChanged : null;
        this.needLists = typeof needLists === "function" ? needLists : () => {}; this.viewWaiting = typeof viewWaiting === "function" ? viewWaiting : () => false;
        this.viewUses = typeof viewUses === "function" ? viewUses : () => true;
        this.followStock = typeof followStock === "function" ? followStock : () => {};
        this.VIEWS = VIEWS; this.Bundles = Bundles; this.get = n => eval(n); this.set = (n, v) => eval(n + " = v");
        this.watchBounded = typeof watchBounded === "function" ? watchBounded : null; this.getBounded = typeof getBounded === "function" ? getBounded : null;
    `, ctx);
    ctx.calls = calls;
    ctx.live = () => calls.filter(c => (c.kind === "col" || c.kind === "doc") && !c.stopped);
    ctx.open = (view) => { ctx.set("currentView", view || ctx.currentView); ctx.startData(); ctx.needLists(view || ctx.currentView); };
    ctx.go = view => { ctx.set("currentView", view); ctx.needLists(view); };
    ctx.colQ = (col, pred) => calls.filter(c => c.kind === "col" && c.col === col && !c.stopped && (!pred || pred(c.q)));
    return ctx;
}
const listeners = s => s.live().length + s.store._people.filter(p => !p.stopped).length;
const names = s => s.live().map(c => c.kind === "doc" ? `${c.col}/${c.id}` : `${c.col}${JSON.stringify(c.q.where || c.q.orderBy || [])}`).sort();

// ===================================================================== R2: lists start when a page needs them
{
    const m = session("Member");
    m.open("today");
    const n = listeners(m);
    check(`R2: a Member opening on Today starts at most 9 live lists (v6.7: 13), got ${n}`, n <= 9);
    const has = (col, id) => m.live().some(c => c.col === col && (!id || c.id === id));
    check("R2: ...not the role templates, the availability settings, discrepancy reports or crew role ticks", !has("settings", "roles") && !has("settings", "availability") && !has("discrepancies") && !has("crewRoles"));
    check("R2: ...but the menu badges' and Today's lists (loans, shows, own availability, jobs), and since v7.3.6 not the asset conditions and check rounds", has("loans") && has("shows") && has("avail") && has("jobs") && !has("settings", "conditions") && !has("audits") && has("settings", "venues"));
    m.go("catalogue");
    check("R2: opening the Asset Catalogue starts the reports and own tickets it marks rows with", has("discrepancies") && has("maintenance"));
    const before = listeners(m);
    m.go("today"); m.go("catalogue");
    check("R2: going back to a page starts nothing twice", listeners(m) === before);
    m.go("availability");
    check("R2: My Availability starts its settings record", has("settings", "availability"));
}
{
    const a = session("Admin");
    a.open("today");
    const peopleAtOpen = a.store._people.length;
    check("R2: an Admin's people list starts at opening (the pending sign-ups badge)", peopleAtOpen === 1 && a.store._people[0].opts.all === true);
    check("R2: ...the role templates wait for Users & Permissions", !a.live().some(c => c.col === "settings" && c.id === "roles"));
    a.go("users");
    check("R2: ...and start when it opens", a.live().some(c => c.col === "settings" && c.id === "roles") && a.store._people.length === 1);
}
{
    // A Co-Admin given only the password tool: people start on Users, never on pages that don't show them.
    const c = session("Co-Admin", { ticks: { admin: ["resetPw"] }, unticks: { avail: ["book", "viewAll", "edit", "view"] } });
    c.open("today");
    check("R2: a Co-Admin (password tool, no booking) opening on Today starts no people list", c.store._people.length === 0);
    c.go("users");
    check("R2: ...Users & Permissions starts the active people list once", c.store._people.length === 1 && c.store._people[0].opts.all === false);
    c.go("catalogue"); c.go("users");
    check("R2: ...and only once", c.store._people.length === 1);
}
{
    // Never a list for someone the rules refuse: a Member never starts the people list or the crew role ticks, whatever page.
    const m = session("Member");
    m.open("today");
    Object.keys(m.VIEWS).forEach(v => m.go(v));
    check("R2: a Member visiting every page never starts the people list, role ticks or roster lists", m.store._people.length === 0
        && !m.live().some(c => c.col === "crewRoles" || (c.col === "settings" && c.id === "rosterLists")));
    const v67 = ["maintenance", "audits", "discrepancies", "loans", "shows", "avail", "reminders", "jobs"];
    check("R2: ...and every list it starts is one v6.7 started for a Member", m.live().filter(c => c.kind === "col").every(c => v67.includes(c.col)));
}
{
    // A page opened before its list arrives waits ("Loading…"), and an answer ends the wait.
    const m = session("Member");
    m.open("today");
    check("R2: Today waits while its lists have not answered", m.viewWaiting("today") === true);
    const answered = new Set();
    for (let k = 0; k < 3; k++) m.live().forEach(c => { if (answered.has(c)) return; answered.add(c); if (c.kind === "doc") c.cb(null); else c.cb([], false); });
    m.Bundles.inv.cb([], {});
    check("R2: ...and stops waiting once each has answered", m.viewWaiting("today") === false);
    m.go("catalogue");
    check("R2: the catalogue then waits only for what it adds", m.viewWaiting("catalogue") === true);
    m.Bundles.inv.cb([], {});
    m.live().filter(c => c.col === "maintenance" || c.col === "discrepancies" || c.id === "conditions").forEach(c => c.err(Object.assign(new Error("x"), { code: "unavailable" })));
    check("R2: ...and an error ends the wait too (never stuck on Loading)", m.viewWaiting("catalogue") === false);
}
{
    // Sign-out: nothing of the last person's lists carries over.
    const m = session("Member");
    m.open("today");
    const first = m.live();
    m.stopData();
    check("R2: sign-out stops every list", first.every(c => c.stopped));
    const late = first.find(c => c.col === "jobs");
    m.set("currentView", "today");
    m.startData();
    const w = m.viewWaiting("today");
    late.cb([{ id: "old" }], false);   // a late answer from the last session
    check("R2: a late answer of the last session's list does not end the next session's wait", w === true && m.viewWaiting("today") === true);
}

// ===================================================================== v7.3.4: gear lists of hidden months are never asked for
{
    const w = c => JSON.stringify(c.q.where || []), months = c => ((c.q.where || []).find(x => x[0] === "month" && x[1] === "in") || [])[2] || [];
    const run = (role, opts, app) => { const s = session(role, opts); s.set("settings", { app }); s.open("shows"); return s; };
    const app = { gearMonths: true, publishedMonths: ["2027-01"] };
    const m = run("Member", {}, app), mine = m.colQ("shows");
    check("gear lists: every question of a Member names its months", mine.length >= 2 && mine.every(c => /"month"/.test(w(c))));
    check("gear lists: ...open ones only, the published month among them", mine.every(c => !months(c).some(x => x > "2027-01")) && mine.some(c => months(c).includes("2027-01") && months(c).includes("2026-12")));
    m.set("settings", { app: { ...app, publishedMonths: ["2027-01", "2027-02"] } }); m.publishedChanged();
    const now = m.colQ("shows");
    check("gear lists: Publish asks again with the new month, and the old questions stop", mine.every(c => c.stopped) && now.some(c => months(c).includes("2027-02")));
    m.set("settings", { app: { ...app, publishedMonths: [] } }); m.publishedChanged();
    check("gear lists: ...Hide too, without the hidden months", m.colQ("shows").length >= 2 && !m.colQ("shows").some(c => months(c).some(x => x > "2026-12")));
    m.stopData(); check("gear lists: all stop with the session", m.colQ("shows").length === 0);
    const all = run("Member", { ticks: { shows: ["viewAll"] } }, app), aq = [...all.colQ("shows")];
    check("gear lists: a Member who sees everyone's sign-outs: open months only too", aq.length >= 2 && aq.every(c => /"month"/.test(w(c)) && !months(c).some(x => x > "2027-01")));
    const bk = run("Member", { ticks: { shows: ["viewAll"], avail: ["book"] } }, app);
    check("gear lists: someone who books asks as before", bk.colQ("shows").length >= 1 && bk.colQ("shows").every(c => !/"month"/.test(w(c))));
    const old = run("Member", {}, {}), q0 = old.colQ("shows");
    check("gear lists: until Prepare gear lists they are asked for as before", q0.length >= 1 && q0.every(c => !/"month"/.test(w(c))));
    q0.forEach(c => c.err(Object.assign(new Error("no"), { code: "permission-denied" })));
    check("gear lists: ...and a refusal then is one calm message", old.toasts.length === 1 && /being updated/.test(old.toasts[0]));
    old.set("settings", { app }); old.publishedChanged();
    check("gear lists: ...and they come by themselves once it was pressed", old.colQ("shows").length >= 1 && old.colQ("shows").every(c => /"month"/.test(w(c))));
}

// ===================================================================== v7.3.6: a member's own bookings of several published months in one question
{
    const denied = () => Object.assign(new Error("no"), { code: "permission-denied" }), docs = s => s.live().filter(c => c.kind === "doc" && c.col === "bookings").map(c => c.id).sort();
    const app = ms => ({ gearMonths: true, publishedMonths: ms }), run = (ms, opts) => { const s = session("Member", opts || {}); s.set("settings", { app: app(ms) }); s.open("today"); s.colQ("avail").forEach(c => c.cb([], false)); return s; };
    const m = run(["2027-01", "2027-02", "2027-03"]), q = m.colQ("bookings");
    check("own bookings: three published months are one question, for exactly those months and this person", q.length === 1 && !docs(m).length && JSON.stringify(q[0].q.where) === JSON.stringify([["uid", "==", "me"], ["month", "in", ["2027-01", "2027-02", "2027-03"]]]));
    q[0].cb([{ id: "me_2027-02", uid: "me", month: "2027-02", soft: ["05"], conf: [] }], false);
    check("own bookings: what comes back is shown", m.get("availMine").some(d => d.soft && d.soft.includes("05")));
    m.set("settings", { app: app(["2027-01", "2027-03"]) }); m.publishedChanged();
    check("own bookings: a Hide stops the question at once, takes the month off the screen and asks without it", q[0].stopped && !m.get("availMine").some(d => (d.soft || []).includes("05")) && JSON.stringify(m.colQ("bookings")[0].q.where[1][2]) === JSON.stringify(["2027-01", "2027-03"]));
    q[0].cb([{ id: "me_2027-02", uid: "me", month: "2027-02", soft: ["05"], conf: [] }], false);
    check("own bookings: a late answer of the old question changes nothing", !m.get("availMine").some(d => (d.soft || []).includes("05")));
    m.colQ("bookings")[0].err(denied());
    check("own bookings: refused, each month is asked for on its own as before", docs(m).join() === "me_2027-01,me_2027-03");
    const one = run(["2027-01"]); check("own bookings: one published month is asked for by name, as before", !one.colQ("bookings").length && docs(one).join() === "me_2027-01");
    const none = run([]); check("own bookings: nothing published, nothing asked", !none.colQ("bookings").length && !docs(none).length);
}

// ===================================================================== R4: own lists are bounded; a missing index falls back once
const FP = () => Object.assign(new Error("The query requires an index."), { code: "failed-precondition" });
{
    const m = session("Member");
    m.open("catalogue");
    const w = c => JSON.stringify(c.q.where || []);
    check("R4: a Member's own tickets are only the open ones", m.colQ("maintenance").length === 1 && /"stage","in"/.test(w(m.colQ("maintenance")[0])) && /requestedByUid/.test(w(m.colQ("maintenance")[0])));
    check("R4: ...own loans only the open ones", m.colQ("loans").length === 1 && /"status","in"/.test(w(m.colQ("loans")[0])));
    check("R4: ...own reports of the last 90 days", m.colQ("discrepancies").length === 1 && /"at",">="/.test(w(m.colQ("discrepancies")[0])));
    check("R4: ...reminders from this month on", m.colQ("reminders").length === 1 && /"month",">=","2026-12"/.test(w(m.colQ("reminders")[0])));
    const own = m.colQ("shows", q => /createdByUid/.test(JSON.stringify(q)));
    check("R4: ...own sign-outs of the last 60 days, the still-out ones waiting for its first answer", own.length === 1 && /"showDate",">="/.test(w(own[0])));
    own[0].cb([], false);
    check("R4: ...then the still-out ones start", m.colQ("shows", q => /"status","==","out"/.test(JSON.stringify(q))).length === 1);
}
{
    // Index missing: each bounded list falls back to its old query once, quietly, and the page stops waiting.
    const m = session("Member");
    m.open("catalogue");
    const bounded = m.colQ("discrepancies")[0];
    bounded.err(FP());
    const now = m.colQ("discrepancies");
    check("R4: a missing index starts the old query instead", now.length === 1 && JSON.stringify(now[0].q.where) === JSON.stringify([["byUid", "==", "me"]]));
    check("R4: ...with no message to staff", m.toasts.length === 0);
    now[0].err(FP());
    check("R4: ...and if the old one fails too, it does not loop (one message, no third query)", m.calls.filter(c => c.col === "discrepancies").length === 2 && m.toasts.length === 1);
    for (let k = 0; k < 3; k++) m.live().filter(c => c.col !== "discrepancies").forEach(c => { if (c.kind === "doc") c.cb(null); else c.cb([], false); });
    m.Bundles.inv.cb([], {});
    check("R4: ...and the page is not left on Loading", m.viewWaiting("catalogue") === false);
    // (v7.3.4 gear lists by month: see further down)
    // Same page session, next person (or a restart after a role change): straight to the old query, no failing attempt first.
    m.stopData(); m.open("catalogue");
    const again = m.calls.filter(c => c.col === "discrepancies");
    check("R4: once an index is known missing, the old query is used straight away for the rest of the session", again.length === 3 && JSON.stringify(again[2].q.where) === JSON.stringify([["byUid", "==", "me"]]));
}
{
    // Own sign-outs while the index is missing: the old query alone (what v6.7 cost), never the extra still-out listener.
    const m = session("Member");
    m.open("shows");
    const own = m.colQ("shows", q => /createdByUid/.test(JSON.stringify(q)))[0];
    own.err(FP());
    const old = m.colQ("shows", q => /createdByUid/.test(JSON.stringify(q)));
    check("R4: own sign-outs fall back to all own sign-outs", old.length === 1 && JSON.stringify(old[0].q.where) === JSON.stringify([["createdByUid", "==", "me"]]));
    old[0].cb([{ id: "s1", status: "out" }], false);
    check("R4: ...and the still-out listener never starts then", m.colQ("shows", q => /"status","==","out"/.test(JSON.stringify(q))).length === 0);
    check("R4: ...and the shows arrive", m.get("shows").some(s => s.id === "s1"));
}
{
    // Any other error is shown as before and starts nothing else.
    const m = session("Member");
    m.open("catalogue");
    m.colQ("discrepancies")[0].err(Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" }));
    check("R4: a refused query is not retried with the old one", m.calls.filter(c => c.col === "discrepancies").length === 1 && m.toasts.length === 1);
}
{
    // Sign-out then a different borrower on the same device: the last person's open loans are not read as "just closed".
    const m = session("Member");
    m.open("loans");
    m.colQ("loans")[0].cb([{ id: "L-prev", status: "approved", requestedByUid: "me" }], false);
    m.stopData(); m.open("loans");
    m.colQ("loans")[0].cb([], false);
    check("R4: after sign-out the next person's first loans answer reads none of the last person's loans", !m.calls.some(c => c.kind === "getDoc" && c.id === "L-prev"));
}
// ===================================================================== H9 + H13: pages that show stock wait for it
const answerAll = m => { for (let k = 0; k < 3; k++) m.live().forEach(c => { if (c.kind === "doc") c.cb(null); else c.cb([{ id: "r" }], false); }); m.store._people.forEach(p => p.cb([])); };
["catalogue", "ip", "sw", "rack", "check", "maintenance", "loans", "shows"].forEach(v => {
    const m = session("Admin");
    m.open(v);
    answerAll(m);
    const before = m.viewWaiting(v);
    m.Bundles.inv.cb([{ id: "a1" }], {});
    check(`H9: ${v} says Loading… until stock has arrived, then draws`, before === true && m.viewWaiting(v) === false);
});
{
    const m = session("Member");
    m.open("catalogue");
    answerAll(m);
    m.Bundles.inv.err(Object.assign(new Error("offline"), { code: "unavailable" }));
    check("H9: a stock error ends the wait too (never stuck on Loading)", m.viewWaiting("catalogue") === false);
    const a = session("Member");
    a.open("availability");
    answerAll(a);
    check("H9: a page that shows no stock does not wait for it", a.viewWaiting("availability") === false);
}
{
    // H13: no signal at opening, nothing saved on the device yet: an empty answer from memory keeps Loading…
    const m = session("Member");
    m.open("catalogue");
    m.Bundles.inv.cb([{ id: "a1" }], {});
    m.live().forEach(c => { if (c.kind === "doc") c.cb(null); else c.cb([], true); });
    check("H13: an empty answer from the device's own memory keeps Loading…", m.viewWaiting("catalogue") === true);
    m.live().forEach(c => { if (c.kind === "col") c.cb([], false); });
    check("H13: ...the server's answer (even empty) ends it", m.viewWaiting("catalogue") === false);
    const r = session("Member");
    r.open("catalogue");
    r.Bundles.inv.cb([{ id: "a1" }], {});
    r.live().forEach(c => { if (c.kind === "doc") c.cb(null); else c.cb([{ id: "kept" }], true); });
    check("H13: ...and an answer from memory that has rows ends it (as v6.7 drew it)", r.viewWaiting("catalogue") === false);
    const s2 = session("Member");
    s2.open("catalogue");
    s2.live().forEach(c => { if (c.kind === "doc") c.cb(null); else c.cb([{ id: "x" }], false); });
    s2.Bundles.inv.cb([], { legacy: true, fromCache: true });
    check("H13: stock read the old way (bundles not built) waits on an empty answer from memory", s2.viewWaiting("catalogue") === true);
    s2.Bundles.inv.cb([], { legacy: true, fromCache: false });
    check("H13: ...and draws on the server's answer", s2.viewWaiting("catalogue") === false);
}
// ===================================================================== R5: a page that shows no stock pauses stock catch-up
{
    // v7.3 (P5): opening on Today reads no stock at all; the first page that shows it starts it.
    const s = session("Member"); s.Bundles.inv = null; s.open("today");
    const none = s.Bundles.inv === null; s.go("events"); const still = s.Bundles.inv === null; s.go("loans");
    check("P5: Today and the calendar read no stock; the first page that shows stock starts it", none && still && !!s.Bundles.inv);
    const m = session("Member");
    m.open("catalogue"); m.followStock("catalogue");
    check("R5: a page that shows stock follows other people's edits", m.Bundles.interest === true);
    ["today", "events", "availability", "logs", "guides"].forEach(v => { m.go(v); m.followStock(v); check(`R5: ${v} (no stock) pauses them`, m.Bundles.interest === false); });
    ["catalogue", "rack", "check", "ip", "sw", "maintenance", "loans", "shows"].forEach(v => {
        m.followStock("availability"); m.go(v); m.followStock(v);
        check(`R5: ${v} counts as a page that shows stock`, m.Bundles.interest === true);
    });
}
const later = [];
later.push((async () => {
    // Coming back to a stock page with held edits: Loading… until they are fetched.
    const m = session("Member");
    m.open("catalogue"); m.followStock("catalogue"); m.go("availability"); m.followStock("availability");
    answerAll(m); m.Bundles.inv.cb([{ id: "a1" }], {});
    let release;
    m.Bundles.catchUpResult = new Promise(r => { release = r; });
    m.go("catalogue"); m.followStock("catalogue"); answerAll(m);
    const waiting = m.viewWaiting("catalogue");
    release(); await tick();
    check("R5: opening a stock page with held edits says Loading… until they are applied", waiting === true && m.viewWaiting("catalogue") === false);
    const r2 = session("Member");
    r2.open("catalogue"); answerAll(r2); r2.Bundles.inv.cb([{ id: "a1" }], {});
    r2.Bundles.catchUpResult = Promise.reject(new Error("offline")); r2.Bundles.catchUpResult.catch(() => {});
    r2.followStock("catalogue"); await tick();
    check("R5: ...a failed catch-up ends the wait too", r2.viewWaiting("catalogue") === false);
})());
later.push((async () => {
    // The real bundles.js: held notices are applied in one go when a stock page opens; nothing is read meanwhile.
    const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date };
    vm.createContext(ctx);
    vm.runInContext(read("bundles.js") + "\nthis.Bundles = Bundles;", ctx);
    const B = ctx.Bundles;
    const reads = [];
    let metaCb = null, legacyCb = null;
    const items = { a1: { category: "Cables", model: "XLR", remarks: "-" }, a2: { category: "Cables", model: "XLR", remarks: "-" } };
    const st = { mode: "demo",
        watchDoc(c, id, cb) { metaCb = cb; return () => { metaCb = null; }; },
        watchCol(c, q, cb) { legacyCb = cb; return () => {}; },
        async getDoc(c, id) { reads.push(c + "/" + id); return c === "invBundles" ? { v: 1, cat: "Cables", items: JSON.parse(JSON.stringify(items)) } : { id, ...items[id] }; } };
    let rows = null, emits = 0;
    const stop = B.watchInventory(st, { uid: "u", projectKey: "t" }, r => { rows = r; emits++; }, () => {});
    metaCb({ seq: 1, bundles: { "cables-1": { v: 1, cat: "Cables", n: 2 } }, recent: [] });
    await tick();
    const first = reads.length;
    B.setInterest(false);
    items.a1 = { category: "Cables", model: "XLR", remarks: "frayed" };
    metaCb({ seq: 2, bundles: { "cables-1": { v: 2, cat: "Cables", n: 2 } }, recent: [{ s: 2, b: "cables-1", id: "a1" }] });
    items.a2 = { category: "Cables", model: "XLR", remarks: "bent" };
    metaCb({ seq: 3, bundles: { "cables-1": { v: 3, cat: "Cables", n: 2 } }, recent: [{ s: 2, b: "cables-1", id: "a1" }, { s: 3, b: "cables-1", id: "a2" }] });
    await tick();
    check("R5 (bundles): while paused, change notices read nothing and redraw nothing", reads.length === first && emits === 1);
    const p = B.setInterest(true);
    check("R5 (bundles): opening a stock page returns the catch-up to wait for", !!p && typeof p.then === "function");
    await p;
    const a1 = rows.find(r => r.id === "a1"), a2 = rows.find(r => r.id === "a2");
    check("R5 (bundles): ...which brings every held edit in, once", a1.remarks === "frayed" && a2.remarks === "bent" && reads.length === first + 2 && emits === 2);
    check("R5 (bundles): nothing held = nothing to wait for", B.setInterest(true) === null);
    items.a1 = { category: "Cables", model: "XLR", remarks: "worn" };   // (an edit that changes nothing is no longer redrawn: change 5, F2)
    metaCb({ seq: 4, bundles: { "cables-1": { v: 4, cat: "Cables", n: 2 } }, recent: [{ s: 4, b: "cables-1", id: "a1" }] });
    await tick();
    check("R5 (bundles): while following, a notice is applied at once (as v6.7)", reads.length === first + 3 && emits === 3);
    B.setInterest(false);
    metaCb({ seq: 5, bundles: { "cables-1": { v: 5, cat: "Cables", n: 2 } }, recent: [{ s: 5, b: "cables-1", id: "a2" }] });
    stop();
    check("R5 (bundles): after sign-out nothing is held over", B.setInterest(true) === null);
    // The next session follows again from the start, whatever page the last person left open.
    B.setInterest(false);
    let rows2 = null;
    const stop2 = B.watchInventory(st, { uid: "u2", projectKey: "t" }, r => { rows2 = r; }, () => {});
    metaCb({ seq: 5, bundles: { "cables-1": { v: 5, cat: "Cables", n: 2 } }, recent: [] });
    await tick();
    const r0 = reads.length;
    metaCb({ seq: 6, bundles: { "cables-1": { v: 6, cat: "Cables", n: 2 } }, recent: [{ s: 6, b: "cables-1", id: "a1" }] });
    await tick();
    check("R5 (bundles): a new session follows edits until a page says otherwise", !!rows2 && reads.length === r0 + 1);
    stop2();
    // Bundles not built yet: the old way of reading stock starts even while paused.
    legacyCb = null;
    const stop3 = B.watchInventory(st, { uid: "u3", projectKey: "t" }, () => {}, () => {});
    B.setInterest(false);
    metaCb(null);
    await tick();
    check("R5 (bundles): stock read the old way (bundles not built) is never held", typeof legacyCb === "function");
    stop3();
})());
// ===================================================================== F1: a list change redraws only the pages that show it
{
    const m = session("Member", { view: "availability" });
    m.open("availability"); answerAll(m); m.Bundles.inv.cb([{ id: "a1" }], {});
    const r0 = m.renders, b0 = m.badges;
    m.go("catalogue"); m.go("availability");
    const r1 = m.renders;
    m.live().filter(c => c.col === "maintenance" || c.col === "discrepancies").forEach(c => c.cb([{ id: "t" + Math.random(), stage: "request" }], false));
    check("F1: on My Availability, a change to tickets or reports does not redraw the page", m.renders === r1);
    m.Bundles.inv.cb([{ id: "a2" }], {});
    check("F1: ...nor does a stock change", m.renders === r1);
    m.live().filter(c => c.col === "reminders").forEach(c => c.cb([{ id: "rm" }], false));
    check("F1: ...a change to its own reminders does", m.renders === r1 + 1);
    const b1 = m.badges;
    m.live().filter(c => c.col === "loans").forEach(c => c.cb([{ id: "L9", status: "approved" }], false));
    check("F1: a loans change still refreshes the menu badges", m.badges > b1);
    m.go("catalogue");
    const r2 = m.renders;
    m.live().filter(c => c.col === "maintenance").forEach(c => c.cb([{ id: "t2", stage: "request" }], false));
    m.Bundles.inv.cb([{ id: "a3" }], {});
    check("F1: on the Asset Catalogue, tickets and stock changes redraw it", m.renders === r2 + 2);
    m.go("branding");
    const r3 = m.renders;
    m.live().filter(c => c.col === "shows").forEach(c => c.cb([{ id: "s1" }], false));
    check("F1: Settings redraws on a shows change (its idle and reads panels count shows)", m.renders > r3);
    const r4 = m.renders, b4 = m.badges;
    m.get("dataChanged")();
    check("F1: a change with no list named redraws the page and the badges (as before)", m.renders === r4 + 1 && m.badges === b4 + 1);
}
// ===================================================================== H12: Admins follow pending sign-ups live
{
    const a = session("Admin");
    a.open("today");
    check("H12: an Admin's people list also follows pending sign-ups", a.store._people.length === 1 && a.String(a.store._people[0].opts.extra) === "pending");
    const c = session("Co-Admin", { ticks: { admin: ["resetPw"] } });
    c.open("users");
    check("H12: ...a Co-Admin's never does (the rules refuse it)", c.store._people.length === 1 && !(c.store._people[0].opts.extra || []).length);
    const d = session("Co-Admin", { ticks: { admin: ["approve", "disable"] } });
    d.open("users");
    check("v7.3: ...unless an Admin ticked Approve sign-ups or Disable a Member for them", d.store._people.length === 1 && String(d.store._people[0].opts.extra) === "pending,disabled");
}
{
    const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Object, Array };
    vm.createContext(ctx);
    let copyCb = null, copySpec = null, copyStopped = false;
    ctx.Bundles = { watchCopy(st, spec, cb) { copySpec = spec; copyCb = cb; return () => { copyStopped = true; }; } };
    vm.runInContext(read("people.js") + "\nthis.People = People;", ctx);
    const cols = [];
    const st = { watchCol(col, q, cb, err) { const c = { col, q, cb, err, stopped: false }; cols.push(c); return () => { c.stopped = true; }; } };
    let got = null, n = 0;
    const stop = ctx.People.watch(st, { all: true, extra: ["pending"] }, rows => { got = rows; n++; }, () => {});
    const pend = cols.find(c => c.col === "users" && JSON.stringify(c.q.where) === JSON.stringify([["status", "==", "pending"]]));
    check("H12: one listener on pending sign-ups next to the people copy", !!pend && cols.length === 1 && copySpec.copyId === "all");
    pend.cb([{ id: "slow", status: "pending", email: "s@x.com" }]);
    check("H12: ...nothing is drawn before the copy's first answer", n === 0);
    copyCb([{ id: "a", status: "active" }, { id: "p1", status: "pending" }]);
    check("H12: a sign-up stamped by a slow clock (missing from the copy) still shows", got.some(r => r.id === "slow") && got.length === 3);
    pend.cb([]);
    check("H12: ...and goes once it is no longer pending (the copy has the approval)", !got.some(r => r.id === "slow"));
    pend.cb([{ id: "p1", status: "pending", displayName: "newer" }]);
    check("H12: the live sign-up wins over the copy's row for the same person", got.find(r => r.id === "p1").displayName === "newer" && got.length === 2);
    pend.err(Object.assign(new Error("x"), { code: "permission-denied" }));
    check("H12: if following fails, the copy alone is used (as v6.7)", got.length === 2 && got.find(r => r.id === "p1").displayName === undefined);
    stop();
    check("H12: sign-out stops both", copyStopped && pend.stopped);
    cols.length = 0;
    ctx.People.watch(st, { all: false }, () => {}, () => {});
    ctx.People.watch(st, { all: true }, () => {}, () => {});
    check("H12: without the flag (bookers, Co-Admins) no extra listener", cols.length === 0);
}
// ===================================================================== H8: live show lists win over the older-shows copy
{
    const m = session("Admin");
    m.open("shows");
    m.set("showsOld", [{ id: "s9", status: "out", title: "old copy" }, { id: "s8", status: "in", title: "only old" }]);
    m.colQ("shows", q => /"status","==","out"/.test(JSON.stringify(q)))[0].cb([{ id: "s9", status: "in", title: "signed in since" }], false);
    const s9 = m.get("shows").find(s => s.id === "s9");
    check("H8: a show in both the older copy and a live list is shown as the live list has it", s9 && s9.status === "in" && s9.title === "signed in since");
    check("H8: ...and shows only in the older copy are still listed", m.get("shows").some(s => s.id === "s8"));
}

(async () => {
    await Promise.all(later);
    // Load older (getBounded): the same fallback for a one-off read.
    let n = 0;
    const m = session("Member", { getAll: c => { n++; if (/"showDate","<"/.test(JSON.stringify(c.q)) && /createdByUid/.test(JSON.stringify(c.q))) throw FP(); return [{ id: "x" + n }]; } });
    m.open("shows");
    const rows = await m.getBounded("shows", { where: [["createdByUid", "==", "me"], ["showDate", "<", "2026-10-16"]] }, { where: [["createdByUid", "==", "me"]] });
    const gets = m.calls.filter(c => c.kind === "get");
    check("R4: a one-off bounded read falls back to the old query once", rows.length === 1 && gets.length === 2 && JSON.stringify(gets[1].q.where) === JSON.stringify([["createdByUid", "==", "me"]]));
    await m.getBounded("shows", { where: [["createdByUid", "==", "me"], ["showDate", "<", "2026-10-16"]] }, { where: [["createdByUid", "==", "me"]] });
    check("R4: ...and goes straight to it next time", m.calls.filter(c => c.kind === "get").length === 3);
    finish();
})();
function finish() {
    console.log(`${pass}/${pass + fail}`);
    process.exit(fail ? 1 : 0);
}
