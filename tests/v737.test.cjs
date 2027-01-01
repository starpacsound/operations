// v7.3.7: the maintenance button's saves, a lent item that is reported faulty, and the release numbers that must go together.
// Run: node tests/v737.test.cjs
const fs = require("fs"), path = require("path"), vm = require("vm");
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
let pass = 0, all = 0;
const check = (n, ok) => { all++; if (ok) pass++; console.log((ok ? "PASS " : "FAIL ") + n); };

function world(app, o = {}) {
    const els = {}, w = { toasts: [], db: { ...app }, asked: [] };
    const el = id => els[id] = els[id] || { id, value: "", dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, on: {}, addEventListener(t, f) { this.on[t] = f; }, remove() { delete els[id]; }, setAttribute() {}, focus() {}, querySelectorAll: () => [], insertBefore() {}, parentNode: { insertBefore(x) { els[x.id] = x; } } };
    ["app-screen", "quota-banner", "upkeep-back", "upkeep-note", "upkeep-panel", "upkeep-off"].forEach(el);
    const buttons = ["wait", "now"].map(k => ({ dataset: { upkeep: k }, on: {}, addEventListener(t, f) { this.on[t] = f; } }));
    els["upkeep-panel"].querySelectorAll = () => buttons;
    const ctx = vm.createContext({ console, Date, Promise, JSON, Math, setTimeout: () => 0, clearTimeout() {}, SG: "Asia/Singapore", profile: { role: "Admin" }, appRunning: true, store: { mode: "demo" }, location: { reload() {} },
        document: { activeElement: null, body: { appendChild(x) { els[x.id] = x; } }, createElement: () => ({ ...el("new"), dataset: {}, style: {} }) },
        settings: { app: w.db }, $: id => els[id] || null, esc: s => String(s), nowMs: () => o.now || Date.now(), nowIso: () => new Date(o.now || Date.now()).toISOString(), isAdmin: () => ctx.profile.role === "Admin", formTyped: () => false,
        fmtDateTime: s => s, myEmail: () => "a@x", toast: (t, k) => w.toasts.push([t, k]), friendlyError: e => e.message, makeLog: a => ({ op: "set", col: "logs", id: "l", data: { action: a } }), uiConfirm: async q => { w.asked.push(q); return o.answer === undefined ? true : o.answer; }, checkNewVersion: async () => false,
        commitOps: async ops => { const [r] = ops[0].build([JSON.parse(JSON.stringify(w.db))]); w.db = { ...w.db, ...r.data }; ctx.settings.app = w.db; } });
    vm.runInContext(read("public/js/upkeep.js") + "\nthis.U = Upkeep;", ctx);
    return { w, ctx, els, U: ctx.U, async start(k) { ctx.U.bindPanel(); await buttons[k === "now" ? 1 : 0].on.click(); await new Promise(r => setImmediate(r)); }, async finish() { ctx.U.bindPanel(); await els["upkeep-off"].on.click(); await new Promise(r => setImmediate(r)); } };
}

(async () => {
    const a = world({ appName: "S" }); await a.start("wait");
    const left = Date.parse(a.w.db.maint.from) - Date.now();
    check("Start in 5 minutes: booking is paused at once, the message comes in 5 minutes", a.w.db.bookingPaused === true && a.w.db.maint.on === true && left > 280000 && left <= 300000 && a.w.db.maint.wasPaused === false);
    await a.finish(); check("Finish: the app is open and booking too", a.w.db.maint.on === false && a.w.db.bookingPaused === false);
    const b = world({ bookingPaused: true }); await b.start("now"); await b.finish();
    check("booking that was paused before stays paused, and it says so", b.w.db.bookingPaused === true && /stays paused/.test(b.w.toasts[b.w.toasts.length - 1][0]));
    const c = world({}, { answer: "other" }); c.w.db = {}; c.ctx.settings.app = c.w.db; await c.start("now"); await c.finish();
    check("Finish, keep booking paused", c.w.db.maint.on === false && c.w.db.bookingPaused === true);
    const d = world({ bookingPaused: true, maint: { on: true, from: new Date().toISOString(), by: "b@x", wasPaused: false } }), was = JSON.stringify(d.w.db); await d.start("now");
    check("a second Admin can't start it again over the first", JSON.stringify(d.w.db) === was && d.w.toasts[0][1] === "err" && /b@x/.test(d.w.toasts[0][0]));
    const now = Date.now(), at = h => new Date(now - h * 3600000).toISOString();
    check("on for an hour: it closes the app; forgotten for 12 hours, or a damaged record: it doesn't", !!world({ maint: { on: true, from: at(1) } }).U.on() && !world({ maint: { on: true, from: at(12.1) } }).U.on() && !world({ maint: { on: true, from: 5 } }).U.on() && !world({ maint: "x" }).U.on() && !world({}).U.on());
    const no = world({}, { answer: false }); await no.start("now"); check("nothing is saved when the question is answered with Cancel", no.w.db.maint === undefined);

    // a lent item that is reported faulty
    const src = read("public/js/maintenance.js"), part = src.slice(src.indexOf("const stillLent = "), src.indexOf("function unitOps("));
    const m = vm.createContext({ RETIRED: ["Decommissioned", "Disposed"], isGeneral: () => false, openLoanFor: id => id === "out" ? {} : null }); vm.runInContext(part + "\nthis.k = keepLoan;", m);
    const j = JSON.stringify;
    check("faulty while lent: it remembers the loan", j(m.k({ id: "x", condition: "On Loan" }, { condition: "Faulty" })) === j({ condition: "Faulty", condBefore: "On Loan" }));
    check("repaired while lent: On Loan again, never Available", m.k({ id: "x", condition: "Faulty", condBefore: "On Loan" }, { condition: "Available" }).condition === "On Loan" && m.k({ id: "out", condition: "Faulty" }, { condition: "Available" }).condition === "On Loan");
    check("not lent: as asked; written off: as asked", m.k({ id: "x", condition: "Faulty", condBefore: "Available" }, { condition: "Available" }).condition === "Available" && m.k({ id: "x", condition: "On Loan" }, { condition: "Disposed" }).condition === "Disposed");

    // Publish with "Email each person one summary": it went through, this page already shows it, but the answer got lost
    {
        const av = read("public/js/availability.js"), cut = (x, y) => av.slice(av.indexOf(x), av.indexOf(y));
        const runs = [], p = vm.createContext({ Release: { guard: async () => {} }, toast() {}, friendlyError: e => String(e), mayPublish: () => true, renderAvailability() {}, monthPublished: () => true, settings: { app: { updatedBy: "a@x" } }, myEmail: () => "a@x", nowMs: () => Date.now(),
            Summary: { take: () => true, send: async m => { runs.push(m); } }, monthMoved: async () => { await new Promise(r => setTimeout(r, 5)); } });
        vm.runInContext("let monthMoving = false;\n" + cut("async function setMonthPublished(", "// Gear lists already started") + cut("let publishUnsure = null", "async function monthMoved(") + "\nvar setMonthPublishedNow = async (m, on) => { publishUnsure = { m, on }; };", p);
        await vm.runInContext("setMonthPublished('2027-02', true)", p); await new Promise(r => setTimeout(r, 30));
        check("Publish whose answer got lost sends the summary emails once, not twice", runs.length === 1);
    }

    // the numbers of this release and the one before it go together
    const rel = read("public/js/release.js"), rules = read("firestore.rules"), num = f => (/const RELEASE = '([\d.]+)'/.exec(read(f)) || [])[1], need = k => JSON.parse(new RegExp(k + ": (\\[[^\\]]*\\])").exec(rel)[1]);
    const r = need("rules")[0], before = JSON.parse(/RULES_BEFORE = (\[[^\]]*\])/.exec(rel)[1])[0], known = /release\/\{which\}[^\n]*which in \[([^\]]*)\]/.exec(rules)[1];
    check("the rules answer to this app and to the one before it, so nobody's booking stops between the two uploads", known.includes(`'${r}'`) && known.includes(`'${before}'`));
    check("devices keep what they know about the rules of the version before", new RegExp(`const BOOKS = \\[[^\\]]*"${before}"`).test(rel));
    check("the scripts in this folder are the ones the app asks for", need("backup").includes(num("apps-script/Code.gs")) && need("shows").includes(num("apps-script/shows/Code.gs")) && need("guides").includes(num("apps-script/guides/Code.gs")) && need("sheetimport").includes(num("apps-script/sheet-import/Code.gs")));

    console.log(`\n${pass}/${all} v7.3.7 checks passed`);
    process.exit(pass === all ? 0 : 1);
})();
