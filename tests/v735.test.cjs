// v7.3.5: stock repairs. Rebuild by one person at a time, returns without an asset, a check-in that stopped half-way, long gear lines, ticks along a
// shelf, the last ticks of a round, dates that can't be right, and lists kept on the device without a count.
// Run: node tests/v735.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = f => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
const any = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : any(), apply: () => any(), construct: () => any(), set: () => true });
const clone = o => JSON.parse(JSON.stringify(o));
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

const mem = new Map();
const localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
const els = {};
const el = id => els[id] || (els[id] = { id, value: "", innerHTML: "", textContent: "", dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] });
const store = { mode: "cloud", newId: () => "n" + Math.random().toString(36).slice(2), getAll: async () => [] };
const ctx = { console: { log: console.log, warn() {}, error() {} }, setTimeout, clearTimeout, setInterval, Promise, Map, Set, WeakMap, JSON, Date, Math, Object, Array, String, Number, RegExp, Error, Symbol, Intl, TextEncoder,
    document: { getElementById: el, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, createElement: () => el("x"), documentElement: any(), body: any() },
    window: any(), navigator: any(), localStorage, Combo: any(), Backup: any(), Bundles: any(), firebase: any(), APP_CONFIG: {}, createStore: () => store, Blob: class {} };
vm.createContext(ctx);
for (const f of ["perms.js", "core.js", "inventory.js", "maintenance.js", "loans.js", "shows.js", "logs.js", "rack.js"]) vm.runInContext(read(f), ctx, { filename: f });
vm.runInContext("globalThis.__set = (n, v) => eval(n + ' = v'); globalThis.__get = n => eval(n);", ctx);
const set = (n, v) => ctx.__set(n, v), run = js => vm.runInContext(js, ctx);

let stored = {}, toasts = [], dialogs = [], answers = [], logged = [];
ctx.toast = m => toasts.push(m);
ctx.uiConfirm = async o => { dialogs.push(o); return answers.length ? answers.shift() : true; };
["requestRender", "renderShows", "renderLoans", "closeDynModal"].forEach(k => { ctx[k] = () => {}; });
// the save: everything is checked and worked out on what is stored, then written together
ctx.commitOps = async ops => {
    const next = clone(stored), logs = [];
    ops.forEach(o => {
        if (o.col === "logs") return void logs.push(o.data);
        const key = o.col + "/" + o.id, cur = next[key];
        if (o.must) Object.entries(o.must).forEach(([k, v]) => { if (!cur || !(Array.isArray(v) ? v : [v]).some(x => String(x) === String(cur[k] === undefined ? "" : cur[k]))) throw new Error(`${o.mustSay} was changed by someone else a moment ago.`); });
        if (o.op === "set") next[key] = clone(o.data);
        else if (o.op === "delete") delete next[key];
        else { const d = o.make ? o.make({ id: o.id, ...clone(cur) }) : o.data; if (d) next[key] = { ...cur, ...clone(d) }; }
    });
    stored = next; logged.push(...logs);
};
const screen = () => {        // the lists as this person sees them
    const of = col => Object.entries(stored).filter(([k]) => k.startsWith(col + "/")).map(([k, d]) => ({ id: k.slice(col.length + 1), ...clone(d) }));
    set("inventory", of("inventory")); set("tickets", of("maintenance")); set("loans", of("loans")); set("discrepancies", of("discrepancies")); set("shows", of("shows"));
};
const start = docs => { stored = clone(docs); toasts = []; dialogs = []; answers = []; logged = []; screen(); };
const asset = id => stored["inventory/" + id];
set("invLoaded", true); set("authUser", { uid: "u1", email: "ad@x.com" });
set("profile", { role: "Admin", status: "active", email: "ad@x.com", displayName: "Ad", perm: {} });
const bulk = more => ({ kind: "general", category: "Cables", brand: "Generic", model: "XLR", condition: "Available", qty: 10, itemSpace: "Store", itemLocation: "Bay 1", ...more });
const mic = more => ({ kind: "detailed", category: "Mics", brand: "Shure", model: "SM58", internalAssetNo: "SM58 #1", condition: "Available", itemSpace: "Store", itemLocation: "Bay 2", ...more });


const slice = (f, a, b) => { const t = read(f), i = t.indexOf(a); return t.slice(i, t.indexOf(b, i)); };
(async () => {
    // ------------------------------------------------ gear lines (Codex 12)
    const add = (st, l) => run("(a, b) => addLines(a, b)")(st, l), sum = l => l.reduce((n, x) => n + x.qty, 0);
    const big = add([{ name: "Clip", qty: 997, accounted: false }], [{ name: "clip", qty: 8 }]);
    check("12: 997 + 8 keeps all 1,005 pieces, on two lines", sum(big) === 1005 && big.length === 2 && big.every(x => x.qty <= 999));
    check("12: ...the next few go onto the line with room", add(big, [{ name: "Clip", qty: 5 }]).length === 2);
    let e = ""; try { add(Array.from({ length: 200 }, (_, i) => ({ name: "n" + i, qty: 1, accounted: false })), [{ name: "one more", qty: 1 }]); } catch (x) { e = x.message; }
    check("12: a list that would get too long is refused, nothing saved", /up to 200 lines/.test(e));

    // ------------------------------------------------ returns (Codex 10, large part returns)
    const page = v => ({ querySelector: q => ({ value: String(v[q] === undefined ? "" : v[q]) }) }), rc = (v, gone) => run("(l, r, g) => receiveOps(r, l, 0, 'rc', 'ok', g)")(run("loans[0]"), page(v), gone);
    const loan = (assigned, more) => ({ status: "returnRequested", requestedByName: "Choir", requestedBy: "m@x.com", items: [{ name: "XLR", qty: 10 }], assigned, history: [], ...more });
    const xlr = more => ({ category: "Cables", brand: "N", model: "XLR", kind: "general", qty: 20, condition: "Available", loanQty: 5, loanOut: { L1: 5 }, ...more });
    set("invLoaded", true); set("invError", false);
    const begin = docs => { stored = docs; toasts = []; dialogs = []; answers = []; set("inventory", Object.entries(docs).filter(([k]) => k.startsWith("inventory/")).map(([k, d]) => ({ id: k.slice(10), ...clone(d) })));
        set("loans", Object.entries(docs).filter(([k]) => k.startsWith("loans/")).map(([k, d]) => ({ id: k.slice(6), ...clone(d) }))); };
    // the asset says 5 are still out (2 were lost, 3 came back: saved), the loan still says 10
    begin({ "inventory/x": xlr({ qty: 18 }), "loans/L1": loan([{ assetId: "x", label: "XLR", qty: 10, lent: 10 }]) });
    const row = run("receiveRow(loans[0], loans[0].assigned[0], 0, 'rc')");
    check("a check-in that stopped before the loan was saved: the window counts from what is really out", /earlier check-in was saved/.test(row) && /max="5"/.test(row));
    const r1 = rc({ "#rc-back-0": 3, "#rc-lost-0": 0 }); await ctx.commitOps(r1.ops);
    check("...and nothing is lost twice", stored["inventory/x"].qty === 18 && stored["inventory/x"].loanOut.L1 === 2 && stored["loans/L1"].assigned[0].qty === 2 && r1.out === 2);
    begin({ "inventory/x": xlr({ qty: 18, loanQty: 0, loanOut: {} }), "loans/L1": loan([{ assetId: "x", label: "XLR", qty: 10, lent: 10 }]) });
    const r0 = rc({ "#rc-back-0": 0, "#rc-lost-0": 0 }); await ctx.commitOps(r0.ops);
    check("...all of it back already: the loan can be closed", stored["loans/L1"].status === "returned" && stored["inventory/x"].qty === 18);
    // the asset isn't there
    const miss = async (admin, there) => { let said = ""; ctx.isAdmin = () => admin; const was = run("isAdmin"); set("profile", { uid: "u", role: admin ? "Admin" : "Co-Admin", email: "m@x.com", status: "active", perm: {}, viewCats: [], viewCols: [], editCols: [], editCats: [] });
        store.getDoc = async () => { if (there === "no") throw Object.assign(new Error("x"), { code: "permission-denied" }); if (there === "down") throw Object.assign(new Error("x"), { code: "unavailable" }); return there ? { id: "gone" } : null; };
        const out = await run("(l, f) => missingUnits([l], f)")(run("loans[0]"), m => { said = m; }); void was; return { out, said }; };
    begin({ "loans/L1": loan([{ assetId: "gone", label: "SM58 #3" }]) });
    let m = await miss(false, false);
    check("10: a Co-Admin can't close a loan whose asset is gone: an Admin has to", !m.out && /not in the inventory you can see/.test(m.said) && /Admin/.test(m.said));
    m = await miss(true, true); check("10: it is in the database but not on this screen: reload first", !m.out && /Reload the page/.test(m.said));
    m = await miss(true, "down"); check("10: no answer: nothing is closed", !m.out && !!m.said);
    answers = [false]; m = await miss(true, false); check("10: an Admin who goes back closes nothing", !m.out && dialogs.length === 1);
    answers = ["Sold in October"]; m = await miss(true, false); const g = rc({}, m.out);
    await ctx.commitOps(g.ops); check("10: an Admin closes it with a reason, which goes in the log", stored["loans/L1"].status === "returned" && g.ops.some(o => o.col === "logs" && /Sold in October/.test(o.data.note)));

    // ------------------------------------------------ dates (round 4, 10)
    set("settings", { app: {} });
    const bad = d => run("d => jobDateProblem([d])")(d), doubt = (d, a, b) => run("(d, a, b) => jobDoubts([d], a, b)")(d, a, b).length;
    vm.runInContext("var monthsAhead = () => 6, monthTitle = m => m; var addMonths = (m, k) => { const [y, n] = m.split(\"-\").map(Number), t = y * 12 + n - 1 + k; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, \"0\")}`; };", ctx); try { run("thisMonth()"); } catch (x) { vm.runInContext("var thisMonth = () => today().slice(0, 7);", ctx); }
    vm.runInContext(slice("jobs.js", "const JOB_YEARS", "// true = go on") + "\n" + slice("jobs.js", "function fmtTime(", "// Minutes from the start"), ctx);
    const soon = run("today()");
    check("dates: the year 0203, 2062 and 31 February are refused", !!bad("0203-01-05") && !!bad("2062-01-05") && !!bad("2027-02-31") && !bad("2028-02-29") && !bad(soon));
    check("dates: a past date, a far one, 24 hours and 16 hours are asked about", doubt("2024-01-05", "14:00", "17:00") === 1 && doubt("2035-01-05", "14:00", "17:00") === 1 && doubt(soon, "14:00", "14:00") === 1 && doubt(soon, "18:00", "10:00") === 1);
    check("dates: an evening that ends after midnight is just fine", doubt(soon, "18:00", "02:00") === 0 && doubt(soon, "19:00", "23:59") === 0 && doubt(soon, "14:00", "17:00") === 0);

    // ------------------------------------------------ ticks (Codex 8)
    set("inventory", Array.from({ length: 4000 }, (_, i) => ({ id: "a" + i, category: "Mics", model: "M" + Math.floor(i / 40), internalAssetNo: `M #${i % 40 + 1}`, itemSpace: "WH", itemLocation: "Bay " + Math.floor(i / 160), condition: "Available" })));
    const shard = i => run(`tickShard("a${i}", 20)`), load = {};
    let saves = 0; for (let i = 0; i < 4000; i += 6) saves += new Set([0, 1, 2, 3, 4, 5].map(k => shard(Math.min(3999, i + k)))).size;
    for (let i = 0; i < 4000; i++) load[shard(i)] = (load[shard(i)] || 0) + 1;
    check(`8: ticking 4,000 assets in order, six at a time, takes ${saves} saves (before: about 3,500)`, saves < 900);
    check("8: ...and no record holds more than a few times its share", Math.max(...Object.values(load)) < 900);
    check("8: an asset that isn't in the list still has a place", run(`tickShard("unknown", 20)`) >= 0);
    // the last ticks
    set("audits", []); const late = run("lateTicks")(Object.assign(new Error("x"), { code: "permission-denied" }), [["k", { r: { id: "R" }, id: "a1" }]]);
    check("11: a tick after the finish is named, not just refused", /finished before 1 tick of yours arrived: M #2/.test(late));
    const closing = (at, now) => run("(c, n) => { const w = nowMs; globalThis.__n = n; return roundClosing({ closing: c }); }")(at, now);
    check("11: a closing mark counts for two minutes", closing(new Date().toISOString()) === true && closing(new Date(Date.now() - 130000).toISOString()) === false && closing("") === false);

    // ------------------------------------------------ rebuild (Codex 9, round 4 no. 8)
    const world = n => { const docs = {}; const B0 = vm.createContext({ console, Map, Set, JSON, Date, Promise, setTimeout, clearTimeout, TextEncoder }); vm.runInContext(read("bundles.js") + "\nthis.Bundles = Bundles;", B0);
        for (let i = 0; i < n; i++) docs["inventory/a" + i] = { category: i % 2 ? "Mics" : "Cables", model: "m" + i };
        return { docs, B: B0.Bundles }; };
    const deskFor = (w, name, hooks = {}) => {
        const d = { toasts: [], dialogs: [], reads: 0, full: 0 }, get = (c, id) => { const x = w.docs[c + "/" + id]; return x ? { id, ...clone(x) } : null; };
        const st = { mode: "cloud", getDoc: async (c, id) => { d.reads++; return get(c, id); },
            getAll: async () => { d.full++; const r = Object.keys(w.docs).filter(k => k.startsWith("inventory/")).map(k => get("inventory", k.slice(10))); if (hooks.afterRead) await hooks.afterRead(); return r; },
            commitPlain: async ops => { if (hooks.before) await hooks.before(ops); const out = ops.flatMap(o => o.op === "read" ? o.build(o.reads.map(([c, id]) => get(c, id))) : [o]);
                out.forEach(o => { if (o.op === "delete") delete w.docs[o.col + "/" + o.id]; else w.docs[o.col + "/" + o.id] = clone(o.data); }); if (hooks.after) await hooks.after(out); return { built: [] }; } };
        const c = vm.createContext({ console: { log() {}, warn() {}, error(x) { d.err = x; } }, JSON, Map, Set, Math, Object, Date, Promise, isAdmin: () => true, bundlesLegacy: !w.docs["invMeta/changes"], inventory: Object.keys(w.docs).filter(k => k.startsWith("inventory/")), Bundles: w.B, store: st,
            quotaResetText: () => "Wed, 4:00 pm SGT", quotaResetTime: () => new Date("2026-12-29T08:00:00Z"), uiConfirm: async o => { d.dialogs.push(o); return true; }, $: () => null, nowMs: () => Date.now(), nowIso: () => new Date().toISOString(), myName: () => name, myEmail: () => name + "@x", plural: (k, x) => `${k} ${x}s`,
            toast: t => d.toasts.push(t), friendlyError: x => x.message, renderBranding() {}, currentView: "" });
        vm.runInContext(slice("admin.js", "const REBUILD_KEEP", "function initials(name)") + "\nthis.go = buildBundles;", c);
        return { ...d, d, go: () => c.go() };
    };
    const inStep = w => { const meta = w.docs["invMeta/changes"], got = {}; Object.keys(meta.bundles).forEach(b => { const x = w.docs["invBundles/" + b]; if (x) Object.assign(got, x.items); else got["missing " + b] = 1; });
        const want = Object.fromEntries(Object.entries(w.docs).filter(([k]) => k.startsWith("inventory/")).map(([k, v]) => [k.slice(10), v]));
        return JSON.stringify(Object.entries(got).sort()) === JSON.stringify(Object.entries(want).sort()); };
    const groups = w => Object.keys(w.docs).filter(k => k.startsWith("invBundles/")).length;
    const w1 = world(50), a = deskFor(w1, "Ann"); await a.go(); await tick();
    check("rebuild: the first build", inStep(w1) && groups(w1) === 2 && w1.docs["work/rebuild"].done === true);
    const again = deskFor(w1, "Ann"); await again.go(); await tick();
    check("rebuild: a second one the same day says so and what it costs, and leaves only its own groups", /second time today/.test(again.d.dialogs[0].title) && /50 of today's 50,000 reads/.test(again.d.dialogs[0].message) && inStep(w1) && groups(w1) === 2);
    // stock changes while it reads
    const change = (w, id, data) => { const { bundleOps, meta } = w.B.expand([{ op: data ? "update" : "delete", col: "inventory", id, data }], clone(w.docs["invMeta/changes"]), new Map([[id, clone(w.docs["inventory/" + id])]]), new Map([[id, Object.keys(w.docs["invMeta/changes"].bundles).find(b => w.docs["invBundles/" + b].items[id])]]));
        if (data) Object.assign(w.docs["inventory/" + id], data); else delete w.docs["inventory/" + id];
        bundleOps.forEach(b => { const x = w.docs["invBundles/" + b.bid]; Object.assign(x.items, clone(b.sets)); b.dels.forEach(i => delete x.items[i]); x.v = b.v; }); w.docs["invMeta/changes"] = clone(meta); };
    let once = 0; const busy = deskFor(w1, "Ann", { afterRead: async () => { if (!once++) { change(w1, "a3", { model: "changed" }); change(w1, "a4", null); } } }); await busy.go(); await tick();
    check("rebuild: stock changed meanwhile: only those assets are read again, and all is in step", busy.d.full === 1 && busy.d.reads <= 5 && inStep(w1) && groups(w1) === 2 && w1.docs["inventory/a3"].model === "changed");
    // a change after every try
    let k = 5; const never = deskFor(w1, "Ann", { after: async out => { if (out.some(o => o.col === "invBundles" && o.op === "set")) change(w1, "a" + ++k, { model: "again" }); } }); await never.go(); await tick();
    check("rebuild: stock never stands still: it gives up, the list in use stays whole, the stock was read once", /list in use was kept/.test(never.d.toasts.join()) && never.d.full === 1 && inStep(w1) && groups(w1) === 2);
    // a restore from the backup used most of today's reads already: said before anything is read
    { const w = world(1000); const d1 = deskFor(w, "Ann"); await d1.go(); w.docs["work/restore"] = { until: new Date(Date.now() + 3600000).toISOString(), reads: 19500 }; const r = deskFor(w, "Ann"); await r.go();
      w.docs["work/restore"].until = new Date(Date.now() - 1000).toISOString(); const s = deskFor(w, "Ann"); await s.go();
      check("rebuild: on the day of a large restore it says to wait, the day after it doesn't", !/restore/.test(d1.d.dialogs[0].message) && /already used about 19,500 reads/.test(r.d.dialogs[0].message) && r.d.dialogs[0].confirmText === "Rebuild today anyway" && !/restore/.test(s.d.dialogs[0].message)); }
    // two Admins at once
    let bob; const ann = deskFor(w1, "Ann", { afterRead: async () => { if (!bob) { bob = deskFor(w1, "Bob"); await bob.go(); } } }); await ann.go(); await tick();
    check("rebuild: a second Admin is told someone is at it", /Ann is rebuilding/.test(bob.d.toasts.join()) && bob.d.full === 0 && inStep(w1));
    // ...with older rules, which don't know the lock: both run, still nobody deletes groups in use
    const refuse = { before: async ops => { if (ops.some(o => (o.reads || []).some(r => r[0] === "work"))) throw Object.assign(new Error("no"), { code: "permission-denied" }); } };
    let bob2; const ann2 = deskFor(w1, "Ann", { ...refuse, afterRead: async () => { if (!bob2) { bob2 = deskFor(w1, "Bob", refuse); await bob2.go(); } } }); await ann2.go(); await tick();
    change(w1, "a10", { model: "after" });
    check("rebuild: two at once without the lock: every group in use is still there", inStep(w1) && Object.keys(w1.docs["invMeta/changes"].bundles).every(b => w1.docs["invBundles/" + b]));

    // ------------------------------------------------ lists kept on the device without a count (round 4, 12)
    const kept = async (days, count) => {
        const w = world(0), B = w.B; let whole = 0; const T = Date.now();
        const rows = [{ id: "l1", chg: T - 5000, status: "x" }], st = { mode: "demo", timeOf: x => x, count: async () => count, watchCol: (c, q, cb) => { if (!(q.where || []).some(x => x[0] === "chg")) { whole++; setTimeout(() => cb(rows, false), 0); } else setTimeout(() => cb([], false), 0); return () => {}; } };
        const o = { col: "loans", key: "k", q: { where: [["status", "==", "x"]] }, keep: r => r.status === "x", on: () => true };
        let got = []; const stop = B.watchKept(st, o, r => { got = r; }, () => {}); await tick(1600); stop();
        const c = await B.keptPeek("k"); if (!c) return { whole: -1 };
        c.fullAt = Date.now() - days * 86400000; c.rows = [...c.rows, { id: "deleted", chg: T - 9000, status: "x" }, { id: "gone2", chg: T - 9000, status: "x" }]; await B.keptPoke("k", c);
        whole = 0; const stop2 = B.watchKept(st, o, r => { got = r; }, () => {}); await tick(60); stop2();
        return { whole, n: got.length };
    };
    const [k1, k2, k3] = await Promise.all([kept(0.5, null), kept(2, null), kept(1, 1)]);
    check("12: no count to be had: after a day the whole list is loaded again and the deleted record is gone", k2.whole === 1 && k2.n === 1);
    check("12: ...within the day the copy is used", k1.whole === 0);
    check("12: with a count, a deleted record is noticed at once", k3.whole === 1 && k3.n === 1);
    const cq = vm.createContext({}); vm.runInContext(slice("store.js", "const REST_OP", "async function countByRest"), cq);
    const q = vm.runInContext(`countQuery("loans", { where: [["status", "in", ["a", "b"]], ["uid", "==", "u"]] })`, cq).structuredAggregationQuery;
    check("12: the count asks the same question as the list", q.structuredQuery.from[0].collectionId === "loans" && q.structuredQuery.where.compositeFilter.filters.length === 2 && q.structuredQuery.where.compositeFilter.filters[0].fieldFilter.value.arrayValue.values.length === 2);

    console.log(`\n${pass}/${pass + fail} v7.3.5 stock checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.log("FAIL", e); process.exit(1); });
