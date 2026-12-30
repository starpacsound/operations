// v7.3.5: a save whose answer gets lost is recognised, never done twice. The real bundles.js, people.js, store.js and the save path of core.js
// run against a small fake Firestore that can save and then lose the answer, once or while the connection stays away.
// Run: node tests/lost_reply.test.cjs
const fs = require("fs"), path = require("path"), vm = require("vm");
const js = n => fs.readFileSync(path.join(__dirname, "..", "public", "js", n), "utf8");
const core = js("core.js"), shows = js("shows.js");
const cut = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b));
let pass = 0, fail = 0;
const check = (n, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + n); };
const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const gone = () => Object.assign(new Error("client is offline"), { code: "unavailable" });

function world(docs) {
    const DEL = { __del: 1 }, FieldPath = function (...p) { this.p = p; };
    const put = (o, p, v) => { let x = o; p.slice(0, -1).forEach(k => { x = x[k] = x[k] && typeof x[k] === "object" ? x[k] : {}; }); const k = p[p.length - 1]; if (v === DEL) delete x[k]; else x[k] = clone(v); };
    const w = { docs, lose: 0, retry: false, down: 0, saves: 0, dead: 0 };
    const apply = l => { w.saves++; l.forEach(([op, p, a]) => {
        if (op === "delete") { delete docs[p]; return; }
        if (op === "set") docs[p] = {};
        const d = docs[p] = docs[p] || {};
        if (a[0] instanceof FieldPath) for (let i = 0; i < a.length; i += 2) put(d, a[i].p, a[i + 1]); else Object.entries(a[0]).forEach(([k, v]) => put(d, k.split("."), v));
    }); };
    // the answer to a save that went through is lost; w.down: that many of the next questions get no answer either
    const lost = () => { if (w.lose) { w.lose--; w.down = w.dead; throw gone(); } };
    const get = async p => { if (w.down) { w.down--; throw gone(); } return { exists: p in docs, id: p.split("/")[1], data: () => clone(docs[p]) }; };
    const writer = l => ({ set: (r, d) => l.push(["set", r.path, [d]]), update: (r, ...a) => l.push(["update", r.path, a]), delete: r => l.push(["delete", r.path]) });
    let n = 0;
    const db = {
        collection: c => ({ doc: id => { const p = c + "/" + (id || (id = "new" + ++n)); return { id, path: p, get: () => get(p) }; } }),
        batch() { const l = []; return { ...writer(l), commit: async () => { apply(l); lost(); } }; },
        // as Firestore's own: a save without an answer is run again by itself (w.retry), otherwise the error comes out
        async runTransaction(fn) {
            for (;;) {
                const l = []; await fn({ get: r => get(r.path), ...writer(l) });
                if (!l.length) return;
                apply(l);
                try { lost(); return; } catch (e) { if (!w.retry) throw e; }
            }
        }
    };
    const FieldValue = { delete: () => DEL, serverTimestamp: () => "chg", arrayUnion: (...v) => v, arrayRemove: () => [], increment: x => x };
    const firestore = Object.assign(() => db, { FieldPath, FieldValue, Timestamp: { fromMillis: x => x } });
    const w2 = { backup: [], pushed: [], notes: [] };
    const ctx = vm.createContext({ console, Promise, Map, Set, JSON, Date, setTimeout: f => setTimeout(f, 0), clearTimeout, TextEncoder, URLSearchParams,
        location: { origin: "", pathname: "", search: "" }, window: { APP_CONFIG: { firebase: {} } }, navigator: { onLine: true },
        firebase: { initializeApp() {}, auth: () => ({}), firestore }, nowIso: () => new Date(clock += 1000).toISOString(), myEmail: () => "me@x", toast() {}, uniq: a => [...new Set(a)],
        Backup: { fromOps: o => o.filter(x => x.col && x.col !== "invBundles"), push: i => w2.backup.push(...i), snapshotDue() {}, snapshot() {} }, booksChecked: async () => {},
        Roster: { push: m => w2.pushed.push(m), note: x => w2.notes.push(x) }, Release: { guard: async () => {}, stampReady: async () => {}, stampRefused: async () => false }, Hidden: { split: async o => o },
        showSaving: () => () => {}, busyForm: null, clone: x => x === undefined ? undefined : JSON.parse(JSON.stringify(x)) });
    let clock = Date.parse("2026-12-28T10:00:00Z");
    ctx.window = Object.assign(ctx, { APP_CONFIG: { firebase: {} } });
    vm.runInContext(js("bundles.js") + "\n" + js("people.js") + "\n" + js("store.js").replace(/\nconst store = createStore\(\);/, "") + "\nconst quiet = () => {};\n" + cut(core, "const LOG_SKIP_BOOKINGS", "function makeLog(") + "\n" + cut(core, "function friendlyError", "// Save a generated file")
        + "\nconst isQuotaError = () => false; var MAX_QTY = 999, MAX_LINES = 200, lineQty = n => n, lc = s => String(s).toLowerCase();\n" + cut(shows, "function addLines(", "async function addGear(")
        + "\nif (typeof store === 'undefined') var store = createFirebaseStore();\nthis.api = { store, commitOps, friendlyError, addLines, Bundles };", ctx);
    return { ...w2, w, ctx, ...ctx.api, form: v => ({ dataset: {}, querySelectorAll: () => [{ type: "text", value: v }] }) };
}
const press = async (a, ops, opts) => { try { return { ok: (await a.commitOps(ops, opts)) || {} }; } catch (e) { return { e, say: a.friendlyError(e) }; } };
const asset = i => ["inventory/a" + i, { category: "Mics", model: "SM58", qty: 5, faultyQty: 0, condition: "Available" }];
const stocked = n => { const docs = Object.fromEntries(Array.from({ length: n }, (_, i) => asset(i))); return docs; };

(async () => {
    // a general fault report: "+2 faulty", worked out inside the save, is the kind that doubles
    const report = (a, i, id = a.store.newId("maintenance"), wf = { wfCol: "maintenance", wfRef: id, wfStep: "request:1" }) => [{ op: "set", col: "maintenance", id, data: { assetId: "a" + i, faultQty: 2 } },
        { op: "update", col: "inventory", id: "a" + i, data: { faultyQty: 2, ...wf }, make: cur => ({ faultyQty: (cur.faultyQty || 0) + 2, ...wf }) },
        { op: "set", col: "logs", id: a.store.newId("logs"), data: { action: "Fault reported", assetId: "a" + i, assetLabel: "SM58", note: "hum", changes: [] } }];
    const boot = n => { const a = world(stocked(n)); const { bundles, meta } = a.Bundles.build(Object.entries(a.w.docs).map(([p, d]) => ({ id: p.split("/")[1], ...d })), 0);
        Object.entries(bundles).forEach(([b, d]) => { a.w.docs["invBundles/" + b] = clone(d); }); a.w.docs["invMeta/changes"] = clone(meta); return a; };
    const tickets = a => Object.keys(a.w.docs).filter(k => k.startsWith("maintenance/")).length;
    let a = boot(1); a.w.lose = 1; a.w.retry = true;
    let r = await press(a, report(a, 0));
    check("the database connection runs an unanswered save again by itself: the fault is counted once", !!r.ok && a.w.docs["inventory/a0"].faultyQty === 2 && tickets(a) === 1 && a.w.saves === 1);
    a = boot(1); a.w.lose = 1; r = await press(a, report(a, 0));
    check("no answer, but the record is found: it is simply done", !!r.ok && a.w.docs["inventory/a0"].faultyQty === 2 && tickets(a) === 1);
    check("...and the backup hears of the asset as written", a.backup.some(o => o.col === "inventory" && o.data.faultyQty === 2));
    a = boot(1); a.w.lose = 1; a.w.dead = 2; r = await press(a, report(a, 0));
    check("no answer and nothing to ask: the person is told it is not known, not that nothing was saved", !!r.e && /not known yet if this was saved/.test(r.say) && !/nothing was saved/.test(r.say));
    r = await press(a, report(a, 0));
    check("...the same press again finds the first one: still one report, 2 faulty", !!r.ok && r.ok.arrived && tickets(a) === 1 && a.w.docs["inventory/a0"].faultyQty === 2);
    r = await press(a, report(a, 0));
    check("...and a third one, on purpose, is a new report", !!r.ok && tickets(a) === 2 && a.w.docs["inventory/a0"].faultyQty === 4);
    // offline at both: stays unknown
    a = boot(1); a.w.lose = 1; a.w.dead = 4; await press(a, report(a, 0)); r = await press(a, report(a, 0));
    check("still no signal at the second press: nothing is sent, still not known", !!r.e && /not known/.test(r.say) && a.w.saves === 1);
    r = await press(a, report(a, 0)); check("...the third press finds it", !!r.ok && r.ok.arrived && tickets(a) === 1);
    // never arrived
    a = boot(1); a.w.down = 3; r = await press(a, report(a, 0));
    check("a save that never got as far as writing says nothing was saved", !!r.e && /nothing was saved/.test(r.say) && !tickets(a));
    // changed form
    a = boot(1); a.ctx.busyForm = { form: a.form("two broken") }; a.w.lose = 1; a.w.dead = 2; await press(a, report(a, 0));
    a.ctx.busyForm.form.querySelectorAll = () => [{ type: "text", value: "three broken" }]; r = await press(a, report(a, 0));
    check("the form was changed before the second press and the first try is there: the person is told, nothing is added", !!r.e && /first try was saved after all/.test(r.say) && tickets(a) === 1);
    // many assets: the part without an answer
    a = boot(12); const many = Array.from({ length: 12 }, (_, i) => report(a, i)).flat(); a.w.dead = 2;
    let saves = 0; Object.defineProperty(a.w, "saves", { get: () => saves, set: v => { saves = v; if (v === 2) a.w.lose = 1; } });
    r = await press(a, many, { resume: "report" });
    check("a big save whose second part gets no answer says what is certain", !!r.e && /Saved 4 of 12 assets for certain/.test(r.say) && /checks first/.test(r.say));
    r = await press(a, many, { resume: "report" });
    check("...the same button again sends only what is missing: every asset once", !!r.ok && tickets(a) === 12 && Array.from({ length: 12 }, (_, i) => a.w.docs["inventory/a" + i].faultyQty).every(x => x === 2));
    a = boot(12); a.w.lose = 1; a.w.dead = 2; const m2 = Array.from({ length: 12 }, (_, i) => report(a, i)).flat();
    r = await press(a, m2, { resume: "report" }); const r2 = await press(a, m2, { resume: "report" });
    check("...also when it was the first part", !!r.e && /Saved 0 of 12/.test(r.say) && !!r2.ok && tickets(a) === 12 && a.w.docs["inventory/a0"].faultyQty === 2 && a.w.docs["inventory/a11"].faultyQty === 2);

    // gear added to a list: "+3" on a line that is there
    const gear = (a, at) => [{ op: "read", key: [["SM58", 3]], reads: [["shows", "S1"]], build: ([d]) => { const items = a.addLines(d.items, [{ name: "SM58", qty: 3 }]);
        return [{ op: "update", col: "shows", id: "S1", once: { col: "shows", id: "S1", hist: at, by: "me@x" }, data: { items, history: [...(d.history || []), { status: "add", at, by: "me@x" }], updatedAt: at, updatedBy: "me@x" } }]; } }];
    const list = () => ({ "shows/S1": { status: "out", items: [{ name: "SM58", qty: 2, accounted: false }], history: [], updatedAt: "2026-12-28T09:00:00.000Z", updatedBy: "x@x" } });
    const qty = a => a.w.docs["shows/S1"].items[0].qty;
    // the first gear list of a calendar show has a fixed name, so it can only be known by its first history line. The step itself is the app's own.
    const body = shows.slice(shows.indexOf("build: ([d]) => {\n                            joined = !!d;") + 7), step = body.slice(0, body.indexOf("\n                        } } :")) + "\n}";
    const start = a => { const lines = [{ name: "SM58", qty: 2 }], at = a.ctx.nowIso(), id = "job1", data = { status: "out", items: lines.map(l => ({ ...l, accounted: false })), history: [{ status: "out", at, by: "me@x" }] };
        const build = new Function("id", "data", "lines", "addLines", "meta", "SIGNED_IN_MSG", "let items, joined; return " + step)(id, data, lines, a.addLines, () => ({}), "");
        return [{ op: "read", reads: [["shows", id]], build }]; };
    const first = a => a.w.docs["shows/job1"].items.map(x => x.qty).join();
    a = world({}); a.w.lose = 1; a.w.retry = true; r = await press(a, start(a)); check("a show's first gear list, the connection retries by itself: 2, not 4", !!r.ok && first(a) === "2");
    a = world({}); a.w.lose = 1; r = await press(a, start(a)); check("...no answer, found, done: 2", !!r.ok && first(a) === "2");
    a = world({}); a.w.lose = 1; a.w.dead = 2; { const ops = start(a), f = a.form("x"); a.ctx.busyForm = { form: f }; await press(a, ops); r = await press(a, start(a)); a.ctx.busyForm = null; } check("...not known at first, the second press on the same form finds it: 2", !!r.ok && r.ok.arrived && first(a) === "2");
    // the same thing typed again in a window opened later
    a = world(list()); a.w.lose = 1; a.w.dead = 2; { const f1 = a.form("3"), f2 = a.form("3"); a.ctx.busyForm = { form: f1 }; await press(a, gear(a, "2026-12-28T10:00:00.000Z")); a.ctx.busyForm = { form: f2 };
        r = await press(a, gear(a, "2026-12-28T10:05:00.000Z")); check("the same gear typed again in a new window after a lost answer: the person is told, nothing is dropped or doubled", !!r.e && /already saved/.test(r.say) && qty(a) === 5);
        check("...and the backup hears of the list although the answer never came", a.backup.some(o => o.col === "shows"));
        r = await press(a, gear(a, "2026-12-28T10:06:00.000Z")); a.ctx.busyForm = null; check("...pressed again it is one more", !!r.ok && qty(a) === 8); }
    a = world(list()); a.w.lose = 1; a.w.retry = true; r = await press(a, gear(a, "2026-12-28T10:00:00.000Z"));
    check("gear added once when the connection retries by itself (2 + 3 = 5)", !!r.ok && qty(a) === 5);
    a = world(list()); a.w.lose = 1; r = await press(a, gear(a, "2026-12-28T10:00:00.000Z")); check("gear: no answer, found, done", !!r.ok && qty(a) === 5);
    a = world(list()); a.w.lose = 1; a.w.dead = 2; await press(a, gear(a, "2026-12-28T10:00:00.000Z"));
    Object.assign(a.w.docs["shows/S1"], { updatedAt: "2026-12-28T10:05:00.000Z", updatedBy: "b@x" }); a.w.docs["shows/S1"].items.push({ name: "Stand", qty: 1 });
    r = await press(a, gear(a, "2026-12-28T10:06:00.000Z"));
    check("gear: someone else added a line in between, the second press still knows the first arrived", !!r.ok && r.ok.arrived && qty(a) === 5);
    // two different ticks on one list: the first one's answer is lost, the second one is not taken for it
    const tick = (n, at) => [{ op: "read", reads: [["shows", "S1"]], build: ([d]) => [{ op: "update", col: "shows", id: "S1", data: { items: d.items.map((x, k) => k === n ? { ...x, accounted: true } : x), updatedAt: at, updatedBy: "me@x" } }] }];
    a = world({ "shows/S1": { status: "out", items: [{ name: "A", qty: 1, accounted: false }, { name: "B", qty: 1, accounted: false }], updatedAt: "2026-12-28T09:00:00.000Z", updatedBy: "x@x" } }); a.w.lose = 1; a.w.dead = 2;
    await press(a, tick(0, "2026-12-28T10:00:00.000Z")); await press(a, tick(1, "2026-12-28T10:01:00.000Z"));
    check("a second, different tick after a lost answer is really saved", a.w.docs["shows/S1"].items.every(x => x.accounted === true));
    // a plain change someone changed again: can't be told
    a = world({ "jobs/J": { title: "A", updatedAt: "2026-12-28T09:00:00.000Z", updatedBy: "x@x" } });
    const edit = () => [{ op: "update", col: "jobs", id: "J", data: { title: "B", updatedAt: a.ctx.nowIso(), updatedBy: "me@x" }, book: "2027-01", notes: [{ uid: "u1" }] }];
    a.w.lose = 1; a.w.dead = 2; r = await press(a, edit());
    check("a booking without an answer: the Shows script is asked to look at the month anyway", !!r.e && a.pushed.join() === "2027-01" && a.notes.length === 1);
    Object.assign(a.w.docs["jobs/J"], { title: "C", updatedAt: "2027-01-01T00:00:00.000Z", updatedBy: "b@x" });
    r = await press(a, edit()); check("someone else changed the same record since: the person looks first, nothing is overwritten", !!r.e && /can't be told/.test(r.say) && a.w.docs["jobs/J"].title === "C");
    r = await press(a, edit()); check("...and may then save it", !!r.ok && a.w.docs["jobs/J"].title === "B");
    // new record in a plain save
    a = world({}); a.w.lose = 1; a.w.dead = 2; const disc = () => [{ op: "set", col: "discrepancies", id: a.store.newId("discrepancies"), data: { note: "x" } }];
    await press(a, disc()); r = await press(a, disc()); check("a check report pressed twice after a lost answer is one report", !!r.ok && Object.keys(a.w.docs).length === 1);
    // a deleted record
    a = world({ "jobs/J": { title: "A" } }); a.w.lose = 1; r = await press(a, [{ op: "delete", col: "jobs", id: "J" }]); check("a delete without an answer is recognised", !!r.ok && !a.w.docs["jobs/J"]);

    { const { Bundles: B } = world({}), h = { col: "shows", id: "j", hist: "t", by: "me" };
      check("a first gear list that never reached the database is not there (and may be sent again); a list someone else removed can't be told", B.seen({ ...h, first: 1 }, null) === false && B.seen(h, null) === null);
      check("a withdrawal is recognised only against the bookings it was made on", js("availability.js").includes('key: ["withdraw", doc.bkAt || "", ...gone]') && js("availability.js").includes("bkAt: (d && d.updatedAt)")); }
    console.log(`\n${pass}/${pass + fail} lost answer checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.log("FAIL", e); process.exit(1); });
