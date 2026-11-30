// Unit tests for public/js/bundles.js (no browser, no Firebase).
// Run: node tests/bundles.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// BUNDLES_SRC=<path> runs the same checks against another copy (e.g. the baseline, to see which checks fail there).
const src = fs.readFileSync(process.env.BUNDLES_SRC || path.join(__dirname, "..", "public", "js", "bundles.js"), "utf8");
// A stand-in for the page (tab visibility) and for IndexedDB (the browser copy), both driven by the checks below.
const visListeners = [];
const fakeDocument = { visibilityState: "visible", addEventListener: (type, fn) => { if (type === "visibilitychange") visListeners.push(fn); } };
const idb = new Map(), idbLog = [];
const fakeIDB = {
    open: () => {
        const r = {};
        const db = {
            createObjectStore() {},
            transaction() {
                const pending = [], tx = {};
                const os = {
                    get(k) { const q = {}; setTimeout(() => { q.result = idb.has(k) ? structuredClone(idb.get(k)) : undefined; q.onsuccess && q.onsuccess(); }, 0); return q; },
                    put(v, k) { const c = structuredClone(v); pending.push(() => { idb.set(k, c); idbLog.push("put " + k); }); },
                    delete(k) { pending.push(() => { idb.delete(k); idbLog.push("del " + k); }); }
                };
                tx.objectStore = () => os;
                setTimeout(() => { pending.forEach(f => f()); tx.oncomplete && tx.oncomplete(); }, 0);
                return tx;
            }
        };
        setTimeout(() => { r.result = db; r.onsuccess && r.onsuccess(); }, 0);
        return r;
    }
};
const ctx = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, document: fakeDocument, indexedDB: fakeIDB };
vm.createContext(ctx);
vm.runInContext(src + "\nthis.Bundles = Bundles;", ctx);
const B = ctx.Bundles;
if (B.tune) B.tune({ waitMs: 40 });                 // catch-up waits 2 s in the app; the tests below wait for `tick` instead
const entries = m => m.recent.filter(e => e.b !== "");    // the change list without its "complete from" marker

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const tick = () => new Promise(r => setTimeout(r, 80));
const asset = (id, cat, extra) => ({ id, category: cat, brand: "Shure", model: "SM58", remarks: "-", ...(extra || {}) });

// ---------------------------------------------------------------- build
{
    const assets = [];
    for (let i = 0; i < 1700; i++) assets.push(asset("a" + i, "Cables"));
    assets.push(asset("m1", "Wired Mics"));
    const { bundles, meta } = B.build(assets, 0);
    check("build: a category over 800 assets is split into parts", Object.keys(bundles).filter(b => b.startsWith("cables-")).length === 3
        && Object.keys(bundles["cables-1"].items).length === 800 && Object.keys(bundles["cables-3"].items).length === 100);
    check("build: meta lists every bundle with its count", meta.seq === 1 && meta.bundles["wired-mics-1"].n === 1 && meta.bundles["cables-2"].n === 800);
    const big = []; for (let i = 0; i < 1500; i++) big.push(asset("b" + i, "Notes", { remarks: "x".repeat(800) }));
    const sized = B.build(big, 4);
    check("build: bundles also split before they reach the 1 MB record limit", Object.keys(sized.bundles).length >= 2
        && Object.values(sized.meta.bundles).every(b => b.sz <= 900000) && sized.meta.seq === 5);
}

// ---------------------------------------------------------------- expand (save path)
{
    const { meta } = B.build([asset("x1", "Cables"), asset("m1", "Wired Mics")], 0);
    B.index.clear(); B.index.set("x1", "cables-1"); B.index.set("m1", "wired-mics-1");
    const cur = new Map([["x1", { category: "Cables", brand: "Generic", model: "XLR", remarks: "-" }]]);
    let r = B.expand([{ op: "update", col: "inventory", id: "x1", data: { remarks: "frayed" } }, { op: "set", col: "logs", id: "l1", data: {} }], meta, cur);
    check("expand: an edit writes one bundle entry with the full merged asset",
        r.bundleOps.length === 1 && r.bundleOps[0].bid === "cables-1" && r.bundleOps[0].sets.x1.remarks === "frayed" && r.bundleOps[0].sets.x1.model === "XLR");
    check("expand: ...and bumps seq and the bundle version, with one recent entry", r.meta.seq === 2 && r.meta.bundles["cables-1"].v === 2
        && entries(r.meta).length === 1 && entries(r.meta)[0].id === "x1" && r.bundleOps[0].last.join() === "x1");
    r = B.expand([{ op: "update", col: "inventory", id: "x1", data: { category: "Wired Mics" } }], meta, cur);
    const ops = Object.fromEntries(r.bundleOps.map(b => [b.bid, b]));
    check("expand: a category change removes from the old bundle and adds to the new one",
        ops["cables-1"].dels.join() === "x1" && ops["wired-mics-1"].sets.x1.category === "Wired Mics" && r.meta.bundles["cables-1"].n === 0 && r.meta.bundles["wired-mics-1"].n === 2);
    r = B.expand([{ op: "set", col: "inventory", id: "n1", data: { category: "Speakers", model: "K12" } }], meta, new Map());
    check("expand: a new category gets a new bundle", r.bundleOps[0].isNew && r.bundleOps[0].bid === "speakers-1" && r.meta.bundles["speakers-1"].n === 1);
    const full = JSON.parse(JSON.stringify(meta)); full.bundles["cables-1"].n = 800;
    r = B.expand([{ op: "set", col: "inventory", id: "n2", data: { category: "Cables", model: "XLR" } }], full, new Map());
    check("expand: a full bundle overflows into part 2", r.bundleOps[0].bid === "cables-2" && r.bundleOps[0].isNew);
    r = B.expand([{ op: "delete", col: "inventory", id: "m1" }], meta, new Map([["m1", { category: "Wired Mics" }]]));
    check("expand: a delete removes the bundle entry", r.bundleOps[0].dels.join() === "m1" && Object.keys(r.bundleOps[0].sets).length === 0);
    const many = Array.from({ length: 50 }, (_, i) => ({ op: "set", col: "inventory", id: "k" + i, data: { category: "Cables" } }));
    r = B.expand(many, meta, new Map());
    check("expand: a bulk save adds one 're-download' marker instead of 50 entries", entries(r.meta).length === 1 && entries(r.meta)[0].id === "*");
    const long = JSON.parse(JSON.stringify(meta)); long.recent = Array.from({ length: 300 }, (_, i) => ({ s: 1, b: "cables-1", id: "z" + i }));
    r = B.expand([{ op: "update", col: "inventory", id: "x1", data: { remarks: "a" } }], long, cur);
    // Stage 4a (B11): trimmed by whole saves, so the 300 entries of save 1 go together and the marker says "complete from save 2".
    check("expand: the recent list is capped at 300", r.meta.recent.length <= 300 && entries(r.meta).length === 1 && entries(r.meta)[0].id === "x1"
        && r.meta.recent[0].b === "" && r.meta.recent[0].s === 2);
}

// ---------------------------------------------------------------- chunk (rules check 5 assets per bundle for non-Admins)
{
    const ops = Array.from({ length: 23 }, (_, i) => ({ op: "set", col: "inventory", id: "c" + i, data: {} })).concat([{ op: "set", col: "logs", id: "l", data: {} }]);
    B.setTrusted(() => false);
    const parts = B.chunk(ops, 400);
    check("chunk: a non-Admin bulk save is split into saves of 8 assets", parts.length === 3 && parts[0].length === 8 && parts[2].length === 8 && parts[2].some(o => o.col === "logs"));
    B.setTrusted(() => true);
    check("chunk: an Admin save stays in one piece", B.chunk(ops, 400).length === 1);
}

// ---------------------------------------------------------------- watchInventory against a fake store
function fakeStore(docs) {
    const watchers = [];
    const s = {
        mode: "demo", reads: 0,
        docs,
        getDoc: async (col, id) => { s.reads++; const d = (docs[col] || {})[id]; if (d && d.__deny) throw new Error("permission-denied"); return d ? { id, ...JSON.parse(JSON.stringify(d)) } : null; },
        watchDoc: (col, id, cb) => { const w = { col, id, cb }; watchers.push(w); s.listens = (s.listens || 0) + 1; setTimeout(() => cb((docs[col] || {})[id] || null), 0);
            return () => { const i = watchers.indexOf(w); if (i >= 0) watchers.splice(i, 1); }; },
        watchCol: (col, q, cb) => { s.legacyWatched = col; setTimeout(() => cb(Object.entries(docs[col] || {}).map(([id, d]) => ({ id, ...d }))), 0); return () => {}; },
        fire: () => watchers.forEach(w => w.cb((docs[w.col] || {})[w.id] || null))
    };
    return s;
}
(async () => {
    // legacy: no invMeta yet
    {
        const st = fakeStore({ inventory: { a: { category: "Cables" } } });
        let got = null;
        B.resetCache();
        B.watchInventory(st, { uid: "u1", cats: [] }, (rows, info) => { got = { rows, info }; });
        await tick();
        check("watch: without bundles it falls back to the whole inventory", got && got.info.legacy && st.legacyWatched === "inventory" && got.rows.length === 1);
    }
    // full flow
    const assets = [asset("a1", "Cables"), asset("a2", "Cables"), asset("m1", "Wired Mics")];
    const built = B.build(assets, 0);
    const docs = { inventory: Object.fromEntries(assets.map(({ id, ...d }) => [id, d])), invBundles: built.bundles, invMeta: { changes: built.meta } };
    const st = fakeStore(docs);
    B.resetCache();
    let rows = [];
    const stop = B.watchInventory(st, { uid: "u1", cats: ["Cables"] }, r => { rows = r; });
    await tick();
    check("watch: first open downloads only the visible bundles", rows.length === 2 && st.reads === 1);
    // apply a save the way store.commit would
    const save = (ops, own) => {
        const meta = docs.invMeta.changes, cur = new Map();
        ops.filter(o => o.op !== "set").forEach(o => cur.set(o.id, docs.inventory[o.id] ? JSON.parse(JSON.stringify(docs.inventory[o.id])) : null));
        const r = B.expand(ops, meta, cur);
        ops.forEach(o => { if (o.op === "delete") delete docs.inventory[o.id]; else docs.inventory[o.id] = { ...(o.op === "set" ? {} : docs.inventory[o.id]), ...o.data }; });
        r.bundleOps.forEach(b => {
            const d = docs.invBundles[b.bid] || (docs.invBundles[b.bid] = { cat: b.cat, items: {} });
            Object.assign(d.items, b.sets); b.dels.forEach(id => delete d.items[id]); d.v = b.v;
        });
        docs.invMeta.changes = r.meta;
        if (own) B.ownTx.push({ seq: r.meta.seq, ops: r.bundleOps.map(b => ({ bid: b.bid, sets: b.sets, dels: b.dels })) });
        st.fire();
    };
    st.reads = 0;
    save([{ op: "update", col: "inventory", id: "a1", data: { remarks: "live" } }]);
    await tick();
    check("watch: a live edit costs one asset read, no bundle download", rows.find(r => r.id === "a1").remarks === "live" && st.reads === 1);
    st.reads = 0;
    save([{ op: "update", col: "inventory", id: "m1", data: { remarks: "hidden" } }]);
    await tick();
    check("watch: an edit in a category you can't see costs nothing", st.reads === 0 && !rows.some(r => r.id === "m1"));
    st.reads = 0;
    save([{ op: "update", col: "inventory", id: "m1", data: { category: "Cables" } }]);
    await tick();
    check("watch: an asset moved into your category appears", rows.some(r => r.id === "m1") && st.reads === 1);
    st.reads = 0;
    save([{ op: "update", col: "inventory", id: "a1", data: { remarks: "mine" } }], true);
    await tick();
    check("watch: an edit this browser saved itself is applied from memory, no read at all", rows.find(r => r.id === "a1").remarks === "mine" && st.reads === 0);
    st.reads = 0;
    save([{ op: "update", col: "inventory", id: "a1", data: { remarks: "mine2" } }], true);
    save([{ op: "update", col: "inventory", id: "m1", data: { remarks: "theirs" } }]);
    await tick();
    check("watch: other people's edits are still read back, even right after one of mine", rows.find(r => r.id === "a1").remarks === "mine2" && rows.find(r => r.id === "m1").remarks === "theirs" && st.reads === 1);
    save([{ op: "delete", col: "inventory", id: "a2" }]);
    await tick();
    check("watch: a deleted asset disappears", !rows.some(r => r.id === "a2") && rows.length === 2);
    stop();
    await tick(); await new Promise(r => setTimeout(r, 900));

    // same browser, later: many edits happened and the recent list no longer reaches back -> download
    for (let i = 0; i < 5; i++) save([{ op: "update", col: "inventory", id: "a1", data: { remarks: "r" + i } }]);
    docs.invMeta.changes.recent = docs.invMeta.changes.recent.slice(-1);    // simulate trimming
    st.reads = 0;
    const stop2 = B.watchInventory(st, { uid: "u1", cats: ["Cables"] }, r => { rows = r; });
    await tick();
    check("watch: when the change list doesn't reach back far enough, the bundle is downloaded", st.reads === 1 && rows.find(r => r.id === "a1").remarks === "r4");
    stop2(); await new Promise(r => setTimeout(r, 50));

    // same browser, nothing changed -> 0 reads
    st.reads = 0;
    const stop3 = B.watchInventory(st, { uid: "u1", cats: ["Cables"] }, r => { rows = r; });
    await tick();
    check("watch: reopening with nothing changed reads nothing beyond the change record", st.reads === 0 && rows.length === 2);
    stop3(); await new Promise(r => setTimeout(r, 50));

    // database rebuilt from scratch (seq went backwards) -> start over
    docs.invMeta.changes.seq = 1;
    st.reads = 0;
    B.watchInventory(st, { uid: "u1", cats: ["Cables"] }, r => { rows = r; });
    await tick();
    check("watch: a reset database (lower seq) throws the browser copy away", st.reads >= 1 && rows.length === 2);

    // ===== Stage 2 (F7) =====
    // A new device downloads many bundles, then catches up on many single edits: both go out side by side in small groups.
    {
        const many = [];
        for (let c = 0; c < 14; c++) for (let i = 0; i < 3; i++) many.push(asset(`c${c}a${i}`, "Cat " + c));
        const b2 = B.build(many, 0);
        const docs2 = { inventory: Object.fromEntries(many.map(({ id, ...d }) => [id, d])), invBundles: b2.bundles, invMeta: { changes: b2.meta } };
        const st2 = fakeStore(docs2);
        let inFlight = 0, maxInFlight = 0;
        const plain = st2.getDoc;
        st2.getDoc = async (col, id) => {
            inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(r => setTimeout(r, 5));
            try { return await plain(col, id); } finally { inFlight--; }
        };
        B.resetCache();
        let rows2 = [];
        const stopA = B.watchInventory(st2, { uid: "u9", cats: [] }, r => { rows2 = r; });
        await new Promise(r => setTimeout(r, 150));
        check("parallel: a first-time download fetches bundles side by side, a few at a time",
            rows2.length === 42 && st2.reads === 14 && maxInFlight > 1 && maxInFlight <= 6);
        // nine other people's edits, one in each of nine bundles: nine catch-up reads, also side by side, all applied
        // (stage 4a: one edit per bundle, as several edits in one small bundle now download that bundle instead, for fewer reads)
        const meta = docs2.invMeta.changes, cur = new Map();
        const ops = Array.from({ length: 9 }, (_, c) => ({ op: "update", col: "inventory", id: `c${c}a0`, data: { remarks: "new" + c } }));
        ops.forEach(o => cur.set(o.id, JSON.parse(JSON.stringify(docs2.inventory[o.id]))));
        const r = B.expand(ops, meta, cur);
        ops.forEach(o => { docs2.inventory[o.id] = { ...docs2.inventory[o.id], ...o.data }; });
        r.bundleOps.forEach(b => { const d = docs2.invBundles[b.bid]; Object.assign(d.items, b.sets); d.v = b.v; });
        docs2.invMeta.changes = r.meta;
        st2.reads = 0; maxInFlight = 0;
        st2.fire();
        await new Promise(r2 => setTimeout(r2, 150));
        check("parallel: catch-up reads of single edits also go side by side, and every edit lands",
            st2.reads === 9 && maxInFlight > 1 && maxInFlight <= 6 && ops.every((o, i) => rows2.find(x => x.id === o.id).remarks === o.data.remarks));
        stopA();
    }

    // ===== Stage 3 (B6, B7) =====
    {
        const inv = (id, data) => ({ op: "update", col: "inventory", id, data });
        const lg = (aid, n) => ({ op: "set", col: "logs", id: "lg" + n, data: { assetId: aid } });
        // a fault report over 12 assets, built the way maintenance.js newTicketOps does (ticket, asset, log per asset)
        const fault = (n, pre) => Array.from({ length: n }, (_, i) => [
            { op: "set", col: "maintenance", id: `${pre}t${i}`, data: { assetId: `${pre}${i}`, stage: "request" } },
            inv(`${pre}${i}`, { condition: "Faulty", faultStatus: "pending", wfCol: "maintenance", wfRef: `${pre}t${i}`, wfStep: "request:1" }),
            lg(`${pre}${i}`, `${pre}${i}`)]).flat();
        const refsOf = p => new Set(p.filter(o => o.col === "inventory" && o.data.wfRef).map(o => o.data.wfRef));
        const assetsOf = p => new Set(p.filter(o => o.col === "inventory").map(o => o.id));
        B.setTrusted(() => false);
        let parts = B.chunk(fault(12, "f"), 400);
        check("B6 chunk: a Member's 12-asset fault report goes in parts of 8 + 4", parts.length === 2 && assetsOf(parts[0]).size === 8 && assetsOf(parts[1]).size === 4);
        check("B6 chunk: each part carries its own assets' tickets and log lines", parts.every(p => p.filter(o => o.col === "maintenance").every(o => refsOf(p).has(o.id))
            && p.filter(o => o.col === "logs").every(o => assetsOf(p).has(o.data.assetId)) && p.filter(o => o.col === "maintenance").length === assetsOf(p).size));
        check("B6 chunk: no part needs more than 20 look-ups (1 profile + 1 per asset + 1 per ticket)", parts.every(p => 1 + assetsOf(p).size + refsOf(p).size <= 20));
        const approve = [{ op: "update", col: "loans", id: "L", data: { status: "approved" } }, ...Array.from({ length: 12 }, (_, i) => [inv("u" + i, { condition: "On Loan", wfCol: "loans", wfRef: "L", wfStep: "approved:1" }), lg("u" + i, "a" + i)]).flat()];
        parts = B.chunk(approve, 400);
        check("B6 chunk: a loan approval sends the loan's own change last, after all its units", parts.length === 2 && !parts[0].some(o => o.col === "loans") && parts[1].some(o => o.col === "loans")
            && parts.every(p => p.filter(o => o.col === "logs").every(o => assetsOf(p).has(o.data.assetId))));
        const lend = [{ op: "set", col: "loans", id: "N", data: { status: "collected" } }, ...Array.from({ length: 12 }, (_, i) => inv("n" + i, { condition: "On Loan", wfCol: "loans", wfRef: "N", wfStep: "lent:1" }))];
        parts = B.chunk(lend, 400);
        check("B6 chunk: a NEW record several assets point at goes in the first part", parts.length === 2 && parts[0].some(o => o.col === "loans") && !parts[1].some(o => o.col === "loans"));
        B.setTrusted(() => true);
        parts = B.chunk(fault(30, "A"), 400);
        check("B6 chunk: an Admin fault report over 30 assets stays under 20 look-ups per save", parts.length === 2 && parts.every(p => 1 + refsOf(p).size <= 20));
        check("B6 chunk: an Admin's plain 30-asset edit is still one save", B.chunk(Array.from({ length: 30 }, (_, i) => inv("p" + i, { remarks: "x" })), 400).length === 1);
        B.setTrusted(() => false);

        const F = B.Fv;
        check("B7 resolve: add / union / remove work on what is stored", JSON.stringify(B.resolve({ n: F.add(-5, 0), m: F.add(2), l: F.union({ b: 1, a: 2 }, { c: 3 }), r: F.remove("x"), k: "plain" },
            { n: 3, m: "4", l: [{ a: 2, b: 1 }], r: ["x", "y"] })) === JSON.stringify({ n: 0, m: 6, l: [{ a: 2, b: 1 }, { c: 3 }], r: ["y"], k: "plain" }));
        check("B7 resolve: nested maps (crew role ticks)", JSON.stringify(B.resolve({ roles: { u1: F.union("ST") } }, { roles: { u1: ["SE"], u2: ["X"] } })) === JSON.stringify({ roles: { u1: ["SE", "ST"] } }));

        // commitTx against a small fake Firestore: transactions, FieldPath updates, field transforms.
        const clone = o => JSON.parse(JSON.stringify(o));
        function fakeDb(store) {
            const FieldPath = function (...p) { this.p = p; };
            const DEL = { __del: 1 };
            const ns = { FieldPath, FieldValue: { delete: () => DEL, increment: n => ({ __inc: n }), arrayUnion: (...v) => ({ __au: v }), arrayRemove: (...v) => ({ __ar: v }) } };
            const put = (o, path, v) => { let x = o; path.slice(0, -1).forEach(k => { x = x[k] = x[k] && typeof x[k] === "object" ? x[k] : {}; }); const k = path[path.length - 1];
                if (v === DEL) delete x[k]; else if (v && v.__inc !== undefined) x[k] = (x[k] || 0) + v.__inc;
                else if (v && v.__au) x[k] = [...(x[k] || []), ...v.__au.filter(e => !(x[k] || []).some(y => JSON.stringify(y) === JSON.stringify(e)))];
                else if (v && v.__ar) x[k] = (x[k] || []).filter(y => !v.__ar.some(e => JSON.stringify(y) === JSON.stringify(e)));
                else x[k] = clone(v); };
            const db = { tx: 0, failAt: 0, store, ns,
                collection: c => ({ doc: id => ({ path: c + "/" + id }) }),
                async runTransaction(fn) {
                    db.tx++;
                    const w = [];
                    const t = { get: async r => ({ exists: r.path in store, data: () => clone(store[r.path]) }),
                        set: (r, d, o) => w.push(["set", r.path, d, o]), update: (r, ...a) => w.push(["update", r.path, a]), delete: r => w.push(["delete", r.path]) };
                    await fn(t);
                    if (db.failAt === db.tx) throw Object.assign(new Error("Connection lost"), { code: "unavailable" });
                    w.forEach(([op, path, a, o]) => {
                        if (op === "delete") return void delete store[path];
                        if (op === "set" && !(o && o.merge)) store[path] = {};
                        if (op === "update" && !(path in store)) throw new Error("no doc " + path);
                        const doc = store[path] = store[path] || {};
                        if (op === "update" && a[0] instanceof FieldPath) { for (let i = 0; i < a.length; i += 2) put(doc, a[i].p, a[i + 1]); return; }
                        Object.entries(op === "update" ? a[0] : a).forEach(([k, v]) => put(doc, k.split("."), v));
                    });
                } };
            return db;
        }
        const seed = n => {
            const assets = Array.from({ length: n }, (_, i) => asset("f" + i, "Mics", { condition: "Available" }));
            const { bundles, meta } = B.build(assets, 0);
            const st = {};
            assets.forEach(({ id, ...d }) => { st["inventory/" + id] = d; });
            Object.entries(bundles).forEach(([bid, b]) => { st["invBundles/" + bid] = b; });
            st["invMeta/changes"] = meta;
            return st;
        };
        const inStep = st => Object.keys(st).filter(k => k.startsWith("inventory/")).every(k => JSON.stringify(st["invBundles/mics-1"].items[k.slice(10)], Object.keys(st[k]).sort()) === JSON.stringify(st[k], Object.keys(st[k]).sort()));
        {
            const db = fakeDb(seed(12)); db.failAt = 2;
            B.index.clear();
            const ops = fault(12, "f");
            let err = null;
            try { await B.commitTx(db, db.ns, ops); } catch (e) { err = e; }
            const faulty = Object.keys(db.store).filter(k => k.startsWith("inventory/") && db.store[k].condition === "Faulty").length;
            const tix = Object.keys(db.store).filter(k => k.startsWith("maintenance/")).length;
            check("B6 commitTx: a save stopped after part 1 says how far it got", !!(err && err.partial && err.partial.done === 8 && err.partial.total === 12 && err.partial.rest.length === 12));
            check("B6 commitTx: ...and what is saved is whole: 8 assets with their 8 tickets, bundle copy in step", faulty === 8 && tix === 8 && inStep(db.store));
            db.failAt = 0;
            await B.commitTx(db, db.ns, err.partial.rest);
            const logs = Object.keys(db.store).filter(k => k.startsWith("logs/")).length;
            check("B6 commitTx: sending the rest finishes it with nothing doubled", Object.keys(db.store).filter(k => k.startsWith("inventory/") && db.store[k].condition === "Faulty").length === 12
                && Object.keys(db.store).filter(k => k.startsWith("maintenance/")).length === 12 && logs === 12 && inStep(db.store));
        }
        {
            // B7: two people report faulty units of one general asset from the same screen copy (faultyQty 1)
            const st = seed(1); st["inventory/f0"].faultyQty = 1; st["invBundles/mics-1"].items.f0.faultyQty = 1;
            const db = fakeDb(st);
            B.index.clear(); B.setTrusted(() => false);
            const rep = (n, tid) => [{ op: "set", col: "maintenance", id: tid, data: { stage: "request", faultQty: n } },
                inv("f0", { faultyQty: F.add(n), faultPendingQty: F.add(n), wfCol: "maintenance", wfRef: tid, wfStep: "request:" + tid })];
            const a = rep(2, "ta"), b = rep(3, "tb");          // both built before either is saved
            const out = await B.commitTx(db, db.ns, b);
            await B.commitTx(db, db.ns, a);
            check("B7 faulty units: two reports saved at once both count (1 + 3 + 2)", db.store["inventory/f0"].faultyQty === 6 && db.store["inventory/f0"].faultPendingQty === 5
                && db.store["invBundles/mics-1"].items.f0.faultyQty === 6 && out.resolved.f0.faultyQty === 4);
            // a plain record: the history entry is added with arrayUnion
            db.store["loans/L"] = { status: "approved", history: [{ s: 1 }] };
            await B.commitTx(db, db.ns, [{ op: "update", col: "loans", id: "L", data: { history: F.union({ s: 2 }) } }]);
            await B.commitTx(db, db.ns, [{ op: "update", col: "loans", id: "L", data: { status: "collected", history: F.union({ s: 3 }) } }]);
            check("B7 history: two steps saved from the same screen copy both stay", db.store["loans/L"].history.length === 3);
            // a "read" op builds its write from the stored record
            db.store["jobs/J"] = { crew: [{ uid: "a" }], crewUids: ["a"] };
            const readOp = uid => ({ op: "read", reads: [["jobs", "J"]], build: ([d]) => [{ op: "update", col: "jobs", id: "J", data: { crew: [...d.crew, { uid }], crewUids: [...d.crewUids, uid] } }] });
            const r1 = readOp("b"), r2 = readOp("c");
            const res = await B.commitTx(db, db.ns, [r1]);
            await B.commitTx(db, db.ns, [r2]);
            check("B7 read-inside-the-save: two bookers adding crew at once both stay", db.store["jobs/J"].crewUids.join() === "a,b,c" && res.built.length === 1 && db.tx > 0);
        }
    }

    // ===== Stage 4a (B11, R5, F2, F3, F4) =====
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const clone = o => JSON.parse(JSON.stringify(o));
    // A save the way store.commit makes one (expand + write), against any docs; own = this browser made it.
    const saveTo = (docs, store, ops, own) => {
        const cur = new Map();
        ops.filter(o => o.op !== "set").forEach(o => cur.set(o.id, docs.inventory[o.id] ? clone(docs.inventory[o.id]) : null));
        const r = B.expand(ops, docs.invMeta.changes, cur);
        ops.forEach(o => { if (o.op === "delete") delete docs.inventory[o.id]; else docs.inventory[o.id] = { ...(o.op === "set" ? {} : docs.inventory[o.id]), ...o.data }; });
        r.bundleOps.forEach(b => {
            const d = docs.invBundles[b.bid] || (docs.invBundles[b.bid] = { cat: b.cat, items: {} });
            Object.assign(d.items, clone(b.sets)); b.dels.forEach(id => delete d.items[id]); d.v = b.v;
        });
        docs.invMeta.changes = r.meta;
        if (own) B.noteOwn({ seq: r.meta.seq, ops: r.bundleOps.map(b => ({ bid: b.bid, cat: b.cat, isNew: b.isNew, sets: b.sets, dels: b.dels })) });
        if (store) store.fire();
        return r;
    };
    const world = assets => {
        const built = B.build(assets, 0);
        return { inventory: Object.fromEntries(assets.map(({ id, ...d }) => [id, d])), invBundles: built.bundles, invMeta: { changes: built.meta } };
    };
    const upd = (id, data) => ({ op: "update", col: "inventory", id, data });
    if (B.tune) B.tune({ waitMs: 150 });

    // ---- B11 (1): trimming the change list must never leave a reader thinking it can patch when it can't
    {
        // A restricted reader (category A only), and eight other categories it can't see.
        const assets = [];
        for (let i = 0; i < 5; i++) assets.push(asset("a" + i, "A"));
        "BCDEFGHI".split("").forEach(c => { for (let i = 0; i < 37; i++) assets.push(asset(c + i, c)); });
        const docs = world(assets), st = fakeStore(docs);
        B.resetCache();
        let rows = [];
        let stop = B.watchInventory(st, { uid: "r1", cats: ["A"] }, r => { rows = r; });
        await tick(); stop(); await tick();
        saveTo(docs, null, assets.filter(a => a.category === "A").map(a => upd(a.id, { remarks: "new" })));       // save 2: the 5 A assets
        saveTo(docs, null, assets.filter(a => a.category !== "A").map(a => upd(a.id, { remarks: "x" })));         // save 3: 296 entries
        stop = B.watchInventory(st, { uid: "r1", cats: ["A"] }, r => { rows = r; });
        await tick(); await wait(200);
        check("B11: a browser that was closed during a big save by someone else still gets every change of the save before it",
            rows.length === 5 && rows.every(r => r.remarks === "new"));
        check("B11: the change list stays within the rules' 300 entries and starts with its 'complete from' marker",
            docs.invMeta.changes.recent.length <= 300 && docs.invMeta.changes.recent[0].b === "");
        stop(); await tick();

        // The same list as an older app (cut at exactly 300 entries, mid-save) would leave it: detect the gap and download.
        const d2 = world(assets), st2 = fakeStore(d2);
        B.resetCache();
        stop = B.watchInventory(st2, { uid: "r2", cats: ["A"] }, r => { rows = r; });
        await tick(); stop(); await tick();
        const m = d2.invMeta.changes;
        assets.filter(a => a.category === "A").forEach(a => { d2.inventory[a.id].remarks = "old-app"; d2.invBundles["a-1"].items[a.id].remarks = "old-app"; });
        d2.invBundles["a-1"].v = 2; m.bundles["a-1"].v = 2;
        const fake = [];
        assets.filter(a => a.category === "A").forEach(a => fake.push({ s: 2, b: "a-1", id: a.id }));
        for (let i = 0; i < 296; i++) fake.push({ s: 3, b: "b-1", id: "B" + (i % 37) });
        m.seq = 3; m.recent = fake.slice(-300);                      // the first A entry was cut off
        st2.reads = 0;
        stop = B.watchInventory(st2, { uid: "r2", cats: ["A"] }, r => { rows = r; });
        await tick(); await wait(200);
        check("B11: a change list an older app cut in the middle of a save is detected, and the bundle downloaded instead",
            rows.length === 5 && rows.every(r => r.remarks === "old-app") && st2.reads === 1);
        stop(); await tick();

        // One save with more entries than the list holds: listed as one re-download per bundle.
        const many = [];
        "BCDEFGHI".split("").forEach(c => { for (let i = 0; i < 37; i++) many.push(upd(c + i, { remarks: "y" })); });
        many.push(...assets.filter(a => a.category === "A").map(a => upd(a.id, { remarks: "y" })));
        for (let i = 0; i < 37; i++) many.push(upd("B" + i, { model: "z" }));
        const d3 = world(assets);
        const cur = new Map(Object.entries(d3.inventory).map(([id, d]) => [id, clone(d)]));
        const r3 = B.expand(many, d3.invMeta.changes, cur);
        check("B11: a single save too big for the list is listed as one re-download per bundle", r3.meta.recent.length <= 300
            && r3.meta.recent.filter(e => e.b).every(e => e.id === "*") && new Set(r3.meta.recent.filter(e => e.b).map(e => e.b)).size === 9);
    }

    // ---- B11 (2): the save path finds an asset's bundle from the database, not from this browser's index
    function txDb(docs) {
        const DEL = { del: true };
        const setP = (o, p, v) => { p.slice(0, -1).forEach(k => { if (typeof o[k] !== "object" || o[k] === null) o[k] = {}; o = o[k]; }); if (v === DEL) delete o[p[p.length - 1]]; else o[p[p.length - 1]] = clone(v); };
        const db = {
            gets: [],
            collection: col => ({ doc: id => ({ col, id }) }),
            async runTransaction(fn) {
                const writes = [];
                const t = {
                    get: async ref => { db.gets.push(ref.col + "/" + ref.id); const d = (docs[ref.col] || {})[ref.id]; return { exists: !!d, data: () => clone(d) }; },
                    set: (ref, data, o) => writes.push(() => { const c = docs[ref.col] || (docs[ref.col] = {}); c[ref.id] = o && o.merge ? { ...(c[ref.id] || {}), ...clone(data) } : clone(data); }),
                    update: (ref, ...a) => writes.push(() => {
                        const d = docs[ref.col][ref.id];
                        if (a.length === 1) Object.entries(a[0]).forEach(([k, v]) => setP(d, k.split("."), v));
                        else for (let i = 0; i < a.length; i += 2) setP(d, a[i].p, a[i + 1]);
                    }),
                    delete: ref => writes.push(() => { delete docs[ref.col][ref.id]; })
                };
                const out = await fn(t);
                writes.forEach(w => w());
                return out;
            }
        };
        const ns = { FieldPath: function (...p) { this.p = p; }, FieldValue: { delete: () => DEL } };
        return { db, ns };
    }
    {
        const assets = [];
        for (let i = 0; i < 801; i++) assets.push(asset("c" + i, "Cables"));
        const docs = world(assets);
        docs.invMeta.changes.bundles["cables-1"].n = 790;           // part 1 has room again (some assets were deleted)
        const { db, ns } = txDb(docs);
        B.setTrusted(() => true);
        B.index.clear();                                            // this browser has no index entry for c800 (nothing watched yet)
        await B.commitTx(db, ns, [upd("c800", { remarks: "fixed" })]);
        const holders = Object.entries(docs.invBundles).filter(([, b]) => b.items.c800).map(([bid]) => bid);
        check("B11: an asset missing from this browser's index is saved into the bundle that holds it, not a second one",
            holders.join() === "cables-2" && docs.invBundles["cables-2"].items.c800.remarks === "fixed");

        // Someone who isn't an Admin overwriting it ("set", as an import does): found by looking in the parts, not by
        // reading the asset record (the rules refuse a restricted person a read of a record that may not exist).
        B.setTrusted(() => false); B.index.clear(); db.gets.length = 0;
        await B.commitTx(db, ns, [{ op: "set", col: "inventory", id: "c800", data: { category: "Cables", model: "SM58", remarks: "overwritten" } }]);
        const holders2 = Object.entries(docs.invBundles).filter(([, b]) => b.items.c800).map(([bid]) => bid);
        check("B11: ...also when someone else overwrites it, without reading the asset record", holders2.join() === "cables-2"
            && docs.invBundles["cables-2"].items.c800.remarks === "overwritten" && !db.gets.includes("inventory/c800"));
        B.setTrusted(() => true);
        // With a browser copy that is up to date, the save reads nothing extra (just the change record and the asset).
        const st = fakeStore(docs);
        B.resetCache();
        let rows = [];
        const stop = B.watchInventory(st, { uid: "w1", cats: [] }, r => { rows = r; });
        await tick();
        db.gets.length = 0;
        await B.commitTx(db, ns, [upd("c5", { remarks: "again" })]);
        check("B11: ...and with this browser's copy up to date it reads nothing extra", db.gets.join() === "invMeta/changes,inventory/c5"
            && Object.entries(docs.invBundles).filter(([, b]) => b.items.c5).map(([bid]) => bid).join() === "cables-1");
        // A brand-new asset with an up-to-date copy: no extra read either.
        db.gets.length = 0;
        await B.commitTx(db, ns, [{ op: "set", col: "inventory", id: "new1", data: { category: "Cables", model: "XLR" } }]);
        check("B11: ...nor for a brand-new asset", db.gets.join() === "invMeta/changes" && docs.invBundles["cables-1"].items.new1);
        // An import in parts: the next part is saved before this browser has seen the notice of the last one.
        const part = k => Array.from({ length: 45 }, (_, i) => ({ op: "set", col: "inventory", id: `imp${k}-${i}`, data: { category: "Cables", model: "Imp" } }));
        db.gets.length = 0;
        await B.commitTx(db, ns, part(1)); await B.commitTx(db, ns, part(2));
        await B.commitTx(db, ns, [upd("imp1-3", { remarks: "re" })]);
        const where3 = Object.entries(docs.invBundles).filter(([, b]) => b.items["imp1-3"]).map(([bid]) => bid);
        check("B11: ...nor for an import's next parts, or a re-save of what this browser just imported",
            db.gets.join() === "invMeta/changes,invMeta/changes,invMeta/changes,inventory/imp1-3" && where3.length === 1 && docs.invBundles[where3[0]].items["imp1-3"].remarks === "re");
        st.reads = 0; st.fire(); await tick();
        check("B11: the saving browser applies its own save from memory", st.reads === 0 && rows.find(r => r.id === "c5").remarks === "again" && rows.some(r => r.id === "new1"));
        stop(); await tick();
    }

    // ---- R5: catch-up waits, batches, and pauses when no stock is on screen
    {
        const assets = [];
        for (let i = 0; i < 6; i++) assets.push(asset("s" + i, "Small"));
        for (let i = 0; i < 200; i++) assets.push(asset("g" + i, "Big", { remarks: "r".repeat(2000) }));   // ~400 KB bundle
        const docs = world(assets), st = fakeStore(docs);
        B.resetCache(); B.ownTx.length = 0;                         // (own saves of the worlds above have other seq numbers)
        let rows = [], calls = 0;
        const stop = B.watchInventory(st, { uid: "p1", cats: [] }, r => { rows = r; calls++; });
        await tick();
        st.reads = 0;
        for (let i = 0; i < 5; i++) saveTo(docs, st, [upd("s" + i, { remarks: "burst" })]);
        await tick();
        check("R5: other people's edits are not fetched at once", st.reads === 0);
        await wait(200);
        check("R5: a burst of 5 edits to a small bundle is fetched together, as one bundle download (5 reads before)",
            st.reads === 1 && rows.filter(r => r.remarks === "burst").length === 5);
        st.reads = 0;
        saveTo(docs, st, [upd("g1", { remarks: "a" })]); saveTo(docs, st, [upd("g2", { remarks: "b" })]);
        await tick(); await wait(200);
        check("R5: two edits to a big bundle are read as two assets, not a 400 KB download", st.reads === 2
            && rows.find(r => r.id === "g1").remarks === "a" && rows.find(r => r.id === "g2").remarks === "b");

        // Page without stock: nothing is fetched until a stock page is opened, then at once.
        B.setInterest(false);
        st.reads = 0;
        saveTo(docs, st, [upd("s1", { remarks: "away" })]);
        await tick(); await wait(250);
        check("R5: on a page without stock, other people's edits wait", st.reads === 0 && rows.find(r => r.id === "s1").remarks === "burst");
        saveTo(docs, st, [upd("s2", { remarks: "mine-away" })], true);
        await tick();
        check("R5: ...but this browser's own saves show at once", rows.find(r => r.id === "s2").remarks === "mine-away" && st.reads === 0);
        B.setInterest(true);
        await tick();
        check("R5: opening a stock page catches up straight away", st.reads === 1 && rows.find(r => r.id === "s1").remarks === "away");

        // Hidden tab: same, and after a while it stops listening to the change record at all.
        if (B.tune) B.tune({ idleMs: 100 });
        fakeDocument.visibilityState = "hidden"; visListeners.forEach(f => f());
        st.reads = 0;
        saveTo(docs, st, [upd("s3", { remarks: "hidden" })]);
        await wait(300);
        const listens = st.listens;
        saveTo(docs, st, [upd("s4", { remarks: "hidden2" })]);
        await wait(100);
        check("R5: a hidden tab fetches nothing, and after a while stops listening to changes (no read per edit)",
            st.reads === 0 && rows.find(r => r.id === "s3").remarks === "burst");
        fakeDocument.visibilityState = "visible"; visListeners.forEach(f => f());
        await tick(); await wait(50);
        check("R5: showing the tab again listens again and catches up on everything", st.listens === listens + 1 && st.reads === 1
            && rows.find(r => r.id === "s3").remarks === "hidden" && rows.find(r => r.id === "s4").remarks === "hidden2");

        // A pop-up showing stock on a page that doesn't (Today's gear list, say): catchUp() fetches and settles once applied,
        // even after the change record stopped being listened to; hold() keeps edits coming while it is open.
        B.setInterest(false);
        saveTo(docs, st, [upd("s3", { remarks: "pop" })]);
        await wait(300);                                            // idle: listening stopped
        const listens2 = st.listens;
        st.reads = 0;
        saveTo(docs, st, [upd("s4", { remarks: "pop2" })]);
        await wait(50);
        const okUp = B.catchUp ? await B.catchUp() : false;
        check("R5: Bundles.catchUp() on a page without stock listens again and has every edit in before it settles", okUp === true
            && st.listens === listens2 + 1 && rows.find(r => r.id === "s3").remarks === "pop" && rows.find(r => r.id === "s4").remarks === "pop2");
        const release = B.hold ? B.hold() : () => {};
        st.reads = 0;
        saveTo(docs, st, [upd("s3", { remarks: "held" })]);
        await tick(); await wait(100);
        const heldOk = rows.find(r => r.id === "s3").remarks === "held";
        release();
        saveTo(docs, st, [upd("s4", { remarks: "released" })]);
        await tick(); await wait(100);
        check("R5: hold() follows other people's edits while a pop-up is open, and stops when it closes",
            heldOk && rows.find(r => r.id === "s4").remarks === "pop2" && st.reads === 1);
        B.setInterest(true);
        await tick(); await wait(50);
        if (B.tune) B.tune({ idleMs: 120000 });

        // Own bulk save into a new category: applied from memory, no download.
        st.reads = 0;
        saveTo(docs, st, Array.from({ length: 45 }, (_, i) => ({ op: "set", col: "inventory", id: "nb" + i, data: { category: "Brand New", model: "M" + i } })), true);
        await tick();
        check("R5: this browser's own bulk save into a new category costs no read", st.reads === 0 && rows.filter(r => r.category === "Brand New").length === 45);

        // The change notice can come before the save call has returned: no read once it does.
        st.reads = 0;
        const r = saveTo(docs, st, [upd("s5", { remarks: "race" })]);
        B.noteOwn({ seq: r.meta.seq, ops: r.bundleOps.map(b => ({ bid: b.bid, cat: b.cat, isNew: b.isNew, sets: b.sets, dels: b.dels })) });
        await tick(); await wait(200);
        check("R5: an own save whose notice arrived first is still applied from memory", st.reads === 0 && rows.find(x => x.id === "s5").remarks === "race");

        // ---- F2: only the changed rows are new; nothing to redraw = no call
        const before = rows.slice(), n0 = calls;
        saveTo(docs, st, [upd("s0", { remarks: "patched" })], true);
        await tick();
        const after = rows;
        check("F2: after an edit only that asset's row is a new object", after !== before && after.length === before.length
            && after.filter((x, i) => x !== before[i]).map(x => x.id).join() === "s0" && calls === n0 + 1);
        const sSpace = B.stamp(["itemSpace"]), sRem = B.stamp(["remarks"]);
        saveTo(docs, st, [upd("s0", { remarks: "again" })], true);
        await tick();
        check("F4: a remarks edit moves the remarks stamp only", B.stamp(["itemSpace"]) === sSpace && B.stamp(["remarks"]) !== sRem);
        saveTo(docs, st, [{ op: "delete", col: "inventory", id: "s0" }], true);
        await tick();
        check("F2: a deleted asset leaves the list (and moves every stamp)", !rows.some(x => x.id === "s0") && rows.length === before.length - 1 && B.stamp(["itemSpace"]) !== sSpace);
        const n1 = calls;
        st.fire(); await tick(); await wait(200);
        check("F2: a notice with nothing new for this browser redraws nothing", calls === n1);
        // After an error the next notice reaches the app even with nothing new, so it can clear its "Sync error".
        const realGet = st.getDoc;
        st.getDoc = () => { throw new Error("offline"); };   // (a fault inside the catch-up, reported through onErr)
        saveTo(docs, st, [upd("s1", { remarks: "err" })]);
        await tick(); await wait(200);
        st.getDoc = realGet;
        const n2 = calls; st.fire(); await tick(); await wait(200);
        check("F2: after an error the next notice is passed on, even with nothing to redraw", calls > n2);
        stop(); await tick();
    }

    // ---- F2: the browser copy is kept per bundle; the old single-record copy is converted without reading the database
    {
        const assets = [];
        for (let i = 0; i < 4; i++) assets.push(asset("x" + i, "X"));
        for (let i = 0; i < 4; i++) assets.push(asset("y" + i, "Y"));
        const docs = world(assets), st = fakeStore(docs);
        st.mode = "cloud";
        B.resetCache(); idb.clear();
        let rows = [];
        let stop = B.watchInventory(st, { uid: "i1", cats: [], projectKey: "p" }, r => { rows = r; });
        await tick(); await wait(900);
        const key = "inv:p:i1:";
        check("F2: the browser copy is one small record plus one per bundle", idb.has(key + "|m") && idb.has(key + "|b|x-1") && idb.has(key + "|b|y-1") && !idb.has(key));
        idbLog.length = 0;
        saveTo(docs, st, [upd("x1", { remarks: "one" })], true);
        await tick(); await wait(900);
        check("F2: an edit rewrites only its own bundle in the browser copy", idbLog.join() === `put ${key}|m,put ${key}|b|x-1`);
        stop(); await tick();
        // An older app's copy: one record with everything.
        const oldCopy = { seq: docs.invMeta.changes.seq, bundles: Object.fromEntries(Object.entries(docs.invBundles).map(([bid, b]) => [bid, { v: b.v, cat: b.cat, items: clone(b.items) }])) };
        idb.clear(); idb.set(key, oldCopy);
        st.reads = 0;
        stop = B.watchInventory(st, { uid: "i1", cats: [], projectKey: "p" }, r => { rows = r; });
        await tick(); await wait(900);
        check("F2: an older app's single-record copy is converted in place, with no database read", st.reads === 0 && rows.length === 8
            && rows.find(r => r.id === "x1").remarks === "one" && idb.has(key + "|b|x-1") && !idb.has(key));
        stop(); await tick();
        idb.clear(); idb.set(key, { seq: 3, bundles: "garbage" });
        st.reads = 0;
        stop = B.watchInventory(st, { uid: "i1", cats: [], projectKey: "p" }, r => { rows = r; });
        await tick();
        check("F2: a copy that can't be converted falls back to a normal download", st.reads === 2 && rows.length === 8);
        stop(); await tick();
    }

    // ===== Fix round D (Y1, Y2, Y3, Y5, W2, H15) =====
    // A store like the Firestore one: while offline, a record this browser no longer holds is answered "doesn't exist"
    // from memory (second argument true); when the connection is back the server's answer follows (second argument false).
    const offStore = docs => {
        const watchers = [];
        const s = { mode: "demo", reads: 0, listens: 0, colWatches: [], offline: false, docs,
            getDoc: async (col, id) => { if (s.offline) throw new Error("offline"); s.reads++; const d = (docs[col] || {})[id]; return d ? { id, ...clone(d) } : null; },
            watchDoc: (col, id, cb) => {
                const w = { col, id, cb, wasOffline: s.offline }; watchers.push(w); s.listens++;
                setTimeout(() => w.wasOffline ? cb(null, true) : cb((docs[col] || {})[id] ? clone(docs[col][id]) : null, false), 0);
                return () => { const i = watchers.indexOf(w); if (i >= 0) watchers.splice(i, 1); };
            },
            watchCol: (col, q, cb) => { s.colWatches.push({ col, q }); setTimeout(() => cb(s.offline ? [] : Object.entries(docs[col] || {}).map(([id, d]) => ({ id, ...d })), s.offline), 0); return () => {}; },
            fire: () => { if (!s.offline) watchers.forEach(w => w.cb((docs[w.col] || {})[w.id] ? clone(docs[w.col][w.id]) : null, false)); },
            online: () => { s.offline = false; s.fire(); }
        };
        return s;
    };

    // ---- Y1: listening again while offline must not take "not held here" for "bundles not built"
    {
        const assets = []; for (let i = 0; i < 120; i++) assets.push(asset("y" + i, "Mics"));
        const docs = world(assets), st = offStore(docs);
        B.resetCache();
        if (B.tune) B.tune({ idleMs: 50 });
        let rows = [], calls = 0;
        const stop = B.watchInventory(st, { uid: "y1", cats: [] }, r => { rows = r; calls++; });
        await tick();
        B.setInterest(false); await wait(150);                     // Today page past the idle stop: not listening any more
        const stopped = !B.following();
        st.offline = true;
        B.setInterest(true); await tick();                        // a stock page again, still offline
        check("Y1: re-listening offline keeps the stock shown and starts no whole-inventory listener",
            stopped && rows.length === 120 && !B.stats.legacy && st.colWatches.length === 0);
        saveTo(docs, null, [upd("y3", { remarks: "while away" })]);
        st.online(); await tick(); await wait(200);
        check("Y1: ...and when the connection is back it catches up from the change record as usual",
            rows.length === 120 && rows.find(r => r.id === "y3").remarks === "while away" && !B.stats.legacy && st.colWatches.length === 0);
        stop(); await tick();
        if (B.tune) B.tune({ idleMs: 120000 });

        // First opening on this device while offline: nothing to show, so it stays loading (no answer), and catchUp() settles.
        const st2 = offStore(docs); st2.offline = true;
        B.resetCache();
        let rows2 = null;
        const stop2 = B.watchInventory(st2, { uid: "y2", cats: [] }, r => { rows2 = r; });
        await tick();
        const settled = await Promise.race([B.catchUp(), wait(1000).then(() => "hung")]);
        check("Y1: a first opening offline stays loading (no empty stock) and catchUp() does not hang", rows2 === null && st2.colWatches.length === 0 && settled !== "hung");
        st2.online(); await tick();
        check("Y1: ...and shows the stock once the server answers", rows2 && rows2.length === 120 && !B.stats.legacy);
        stop2(); await tick();

        // The server itself saying "no change record" still means "bundles not built yet".
        const st3 = offStore({ inventory: { z: { category: "Cables" } } });
        B.resetCache();
        let got = null;
        const stop3 = B.watchInventory(st3, { uid: "y3", cats: [] }, (r, info) => { got = { r, info }; });
        await tick();
        check("Y1: a missing change record confirmed by the server still falls back to the whole inventory", got && got.info.legacy && st3.colWatches.length === 1);
        stop3(); await tick();

        // Saved copies (team grid, people): "not held here" must not start the full list, and a copy is saved only from server rows.
        const adocs = { availMonths: {}, avail: {} };
        for (let i = 0; i < 40; i++) adocs.avail["p" + i + "_2026-12"] = { uid: "p" + i, month: "2026-12", updatedAt: new Date().toISOString() };
        const now = new Date().toISOString();
        adocs.availMonths["2026-12"] = { month: "2026-12", rows: {}, mark: now, builtAt: now, n: 0 };
        const st4 = offStore(adocs); st4.offline = true;
        let saved = 0; st4.commitPlain = async () => { saved++; };
        let grid = null;
        const stop4 = B.watchAvailMonth(st4, "2026-12", { canWrite: true }, r => { grid = r; });
        await tick();
        check("Y1: an offline 'no copy' from memory does not start the whole month's list", st4.colWatches.length === 0 && grid === null);
        st4.online(); await tick();
        check("Y1: ...the server's copy is then used as usual (copy + changes since)", st4.colWatches.length === 1 && st4.colWatches[0].q.where.some(w => w[0] === "updatedAt") && grid && grid.length === 40);
        stop4();
        const st5 = offStore(adocs);
        let saved5 = 0; st5.commitPlain = async () => { saved5++; };
        st5.watchCol = (col, q, cb) => { st5.colWatches.push({ col, q }); setTimeout(() => cb(Object.entries(adocs.avail).map(([id, d]) => ({ id, ...d })), true), 0); return () => {}; };
        const stop5 = B.watchAvailMonth(st5, "2026-12", { canWrite: true }, () => {});
        await tick();
        check("Y1: a saved copy is not rewritten from rows that came only from this browser's memory", saved5 === 0);
        stop5();
    }

    // ---- H15: a look-up of margin under Firestore's limits (10 per write, 20 per transaction) in every non-Admin part
    {
        B.setTrusted(() => false);
        const inv = (id, data) => ({ op: "update", col: "inventory", id, data });
        const report = Array.from({ length: 30 }, (_, i) => [{ op: "set", col: "maintenance", id: "ht" + i, data: { assetId: "h" + i } },
            inv("h" + i, { condition: "Faulty", wfCol: "maintenance", wfRef: "ht" + i }), { op: "set", col: "logs", id: "hl" + i, data: { assetId: "h" + i } }]).flat();
        const moves = Array.from({ length: 30 }, (_, i) => inv("m" + i, { category: "Other", wfCol: "loans", wfRef: "L" + i }));
        const lookups = p => { const a = p.filter(o => o.col === "inventory"); return 1 + new Set(a.map(o => o.data.wfCol + "/" + o.data.wfRef)).size + a.length + a.filter(o => "category" in o.data).length; };
        const parts = [...B.chunk(report, 400), ...B.chunk(moves, 400)];
        const most = Math.max(...parts.map(p => p.filter(o => o.col === "inventory").length));
        check("H15: a non-Admin part holds at most 8 assets (profile + 8 = 9 look-ups per bundle write, one under the limit)", most === 8);
        check("H15: ...and at most 18 look-ups per transaction (two under the limit)", parts.every(p => lookups(p) <= 18) && Math.max(...parts.map(lookups)) >= 17);
        B.setTrusted(() => true);
    }

    // ---- Y2: an Admin's import of more than 30 parts in a hidden tab must not read every new asset in its later parts
    {
        // A small fake Firestore for commitTx (transactions with FieldPath updates); every get inside a save is counted.
        const txDb = store => {
            const FieldPath = function (...p) { this.p = p; };
            const DEL = { __del: 1 };
            const put = (o, path, v) => { let x = o; path.slice(0, -1).forEach(k => { x = x[k] = x[k] && typeof x[k] === "object" ? x[k] : {}; }); const k = path[path.length - 1]; if (v === DEL) delete x[k]; else x[k] = clone(v); };
            const db = { store, gets: [], ns: { FieldPath, FieldValue: { delete: () => DEL } },
                collection: c => ({ doc: id => ({ path: c + "/" + id }) }),
                async runTransaction(fn) {
                    await wait(1);
                    const w = [];
                    const t = { get: async r => { db.gets.push(r.path); return { exists: r.path in store, data: () => clone(store[r.path]) }; },
                        set: (r, d, o) => w.push(["set", r.path, d, o]), update: (r, ...a) => w.push(["update", r.path, a]), delete: r => w.push(["delete", r.path]) };
                    await fn(t);
                    w.forEach(([op, path, a, o]) => {
                        if (op === "delete") return void delete store[path];
                        if (op === "set" && !(o && o.merge)) store[path] = {};
                        const d = store[path] = store[path] || {};
                        if (op === "update" && a[0] instanceof FieldPath) { for (let i = 0; i < a.length; i += 2) put(d, a[i].p, a[i + 1]); return; }
                        Object.entries(op === "update" ? a[0] : a).forEach(([k, v]) => put(d, k.split("."), v));
                    });
                } };
            return db;
        };
        const assets = []; for (let i = 0; i < 50; i++) assets.push(asset("w" + i, "Mics"));
        const docs = world(assets), flat = {};
        Object.entries(docs).forEach(([c, m]) => Object.entries(m).forEach(([id, d]) => { flat[c + "/" + id] = d; }));
        const db = txDb(flat);
        const st = offStore(new Proxy({}, { get: (_, c) => new Proxy({}, { get: (__, id) => flat[c + "/" + id], has: (__, id) => (c + "/" + id) in flat,
            ownKeys: () => Object.keys(flat).filter(k => k.startsWith(c + "/")).map(k => k.slice(c.length + 1)), getOwnPropertyDescriptor: (__, id) => (c + "/" + id) in flat ? { value: flat[c + "/" + id], enumerable: true, configurable: true } : undefined }) }));
        B.resetCache(); B.index.clear();
        B.setTrusted(() => true);
        if (B.tune) B.tune({ idleMs: 50 });
        const stop = B.watchInventory(st, { uid: "imp", cats: [] }, () => {});
        await tick();
        fakeDocument.visibilityState = "hidden"; visListeners.forEach(f => f());
        await wait(150);                                   // hidden past the idle stop: the change record is not listened to
        const hiddenStopped = !B.following();
        const ops = Array.from({ length: 33 * 400 }, (_, i) => ({ op: "set", col: "inventory", id: "imp" + i, data: { category: "Mics", brand: "Shure", model: "SM58", condition: "Available" } }));
        db.gets.length = 0;
        await B.commitTx(db, db.ns, ops);
        const assetReads = db.gets.filter(p => p.startsWith("inventory/")).length, bundleReads = db.gets.filter(p => p.startsWith("invBundles/")).length;
        check("Y2: a 33-part Admin import in a hidden tab reads no asset or bundle inside its saves (was 400 per part from part 32)",
            hiddenStopped && assetReads === 0 && bundleReads === 0);
        const holders = new Map();
        Object.keys(flat).filter(k => k.startsWith("invBundles/")).forEach(k => Object.keys(flat[k].items).forEach(id => holders.set(id, (holders.get(id) || 0) + 1)));
        check("Y2: ...and every imported asset is in exactly one bundle", ops.every(o => holders.get(o.id) === 1) && holders.size === 50 + ops.length);
        fakeDocument.visibilityState = "visible"; visListeners.forEach(f => f());
        stop(); await tick();
        if (B.tune) B.tune({ idleMs: 120000 });
    }

    // ---- W2: a bundle record whose own v is junk is downloaded once, not again after every save by anyone
    {
        const assets = []; for (let i = 0; i < 30; i++) assets.push(asset("c" + i, "Cables")); for (let i = 0; i < 30; i++) assets.push(asset("k" + i, "Speakers"));
        const docs = world(assets), st = offStore(docs);
        let bundleReads = 0;
        const realGet = st.getDoc;
        st.getDoc = (col, id) => { if (col === "invBundles") bundleReads++; return realGet(col, id); };
        B.resetCache();
        let rows = [];
        const stop = B.watchInventory(st, { uid: "w2", cats: [] }, r => { rows = r; });
        await tick();
        // what the rules let any signed-in person write: junk v on every bundle, then a change record that moves them all
        Object.values(docs.invBundles).forEach(b => { b.v = -7; });
        const m = clone(docs.invMeta.changes); m.seq += 1; Object.values(m.bundles).forEach(b => { b.v = m.seq; }); m.recent = [];
        docs.invMeta.changes = m;
        bundleReads = 0; st.fire(); await tick(); await wait(200);
        const once = bundleReads;
        bundleReads = 0;
        for (let k = 0; k < 3; k++) { saveTo(docs, st, [upd("c" + (k + 1), { remarks: "w2-" + k })]); await tick(); await wait(200); }
        check("W2: a bundle with a junk version is downloaded once, and not again after ordinary saves", once === 2 && bundleReads === 0
            && rows.length === 60 && rows.find(r => r.id === "c3").remarks === "w2-2");
        stop(); await tick();

        // The ordinary race: the bundle downloaded is already one save newer than the change record this browser saw.
        const docs2 = world(assets), st2 = offStore(docs2);
        const get2 = st2.getDoc;
        let raced = false;
        st2.getDoc = async (col, id) => {
            if (col === "invBundles" && id === "cables-1" && !raced) { raced = true; saveTo(docs2, null, [upd("c5", { remarks: "raced" }), upd("c6", { remarks: "raced too" })]); }
            return get2(col, id);
        };
        B.resetCache();
        let rows2 = [];
        const stop2 = B.watchInventory(st2, { uid: "w2b", cats: [] }, r => { rows2 = r; });
        await tick();
        const early = rows2.find(r => r.id === "c5").remarks;
        st2.fire(); await tick(); await wait(200);              // the notice of that save arrives
        saveTo(docs2, st2, [upd("c7", { remarks: "later" })]); await tick(); await wait(200);
        check("W2: a bundle one save newer than the change record still ends with the right rows",
            early === "raced" && rows2.find(r => r.id === "c5").remarks === "raced" && rows2.find(r => r.id === "c6").remarks === "raced too"
            && rows2.find(r => r.id === "c7").remarks === "later" && rows2.length === 60);
        stop2(); await tick();
    }

    // ---- Y3: pick lists built from one person's stock are not shown to the next person on the same tab
    {
        const assets = []; for (let i = 0; i < 10; i++) assets.push(asset("p" + i, "Mics")); for (let i = 0; i < 5; i++) assets.push(asset("r" + i, "Racks", { brand: "Secret" }));
        const docs = world(assets);
        B.resetCache();
        const stA = offStore(docs);
        const stopA = B.watchInventory(stA, { uid: "adminA", cats: [] }, () => {});
        await tick();
        const sA = B.stamp(["category"]);
        stopA();                                            // sign-out
        const afterOut = B.stamp(["category"]);
        const stB = offStore(docs);
        stB.watchDoc = (col, id, cb) => { setTimeout(() => cb(clone(docs[col][id]), false), 300); return () => {}; };   // B's stock is slow to come
        let rowsB = null;
        const stopB = B.watchInventory(stB, { uid: "crewB", cats: ["Mics"] }, r => { rowsB = r; });
        await wait(50);
        check("Y3: after a sign-out the pick-list stamp moves, so the next person's lists are not the last person's", afterOut !== sA && B.stamp(["category"]) !== sA && rowsB === null);
        await wait(400);
        stopB(); await tick();
    }

    console.log(`\n${pass}/${pass + fail} bundle checks passed`);
    process.exit(fail ? 1 : 0);
})();
