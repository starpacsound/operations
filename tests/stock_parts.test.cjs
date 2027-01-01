// v6.8 change 5 (big saves and stock sync): checks for public/js/bundles.js with fakes (no browser, no Firebase).
// Run: node tests/stock_parts.test.cjs
// STOCK_SRC=<folder> runs the same checks against another copy of public/js (e.g. v6.7's, to see which checks fail there).
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const dir = process.env.STOCK_SRC || path.join(__dirname, "..", "public", "js");
const src = fs.readFileSync(path.join(dir, "bundles.js"), "utf8");
const ctx = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date };
vm.createContext(ctx);
vm.runInContext(src + "\nthis.Bundles = Bundles; this.ReadStats = ReadStats;", ctx);
const B = ctx.Bundles;
B.timing.gather = 0;      // these checks save many times within a second: each notice is fetched at once

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const clone = o => JSON.parse(JSON.stringify(o));
const wait = ms => new Promise(r => setTimeout(r, ms));
const tick = () => wait(30);
const asset = (id, cat, extra) => ({ id, category: cat, brand: "Shure", model: "SM58", remarks: "-", ...(extra || {}) });

// ---- ops the way the app builds them
const inv = (id, data) => ({ op: "update", col: "inventory", id, data });
const lg = (aid, n) => ({ op: "set", col: "logs", id: "lg" + n, data: { assetId: aid } });
// a fault report over n assets, built the way maintenance.js newTicketOps does (ticket, asset, log per asset)
const fault = (n, pre) => Array.from({ length: n }, (_, i) => [
    { op: "set", col: "maintenance", id: (B.fresh || (x => x))(`${pre}t${i}`), data: { assetId: `${pre}${i}`, stage: "request" } },
    inv(`${pre}${i}`, { condition: "Faulty", faultStatus: "pending", wfCol: "maintenance", wfRef: `${pre}t${i}`, wfStep: "request:1" }),
    lg(`${pre}${i}`, `${pre}${i}`)]).flat();
const refsOf = p => new Set(p.filter(o => o.col === "inventory" && o.data.wfRef).map(o => o.data.wfRef));
const assetsOf = p => new Set(p.filter(o => o.col === "inventory").map(o => o.id));
// Does each part pass the rules on its own? Every asset that points at a NEW record (set) must have it in the same part
// or an earlier one (the rules check existsAfter / getAfter of it), and every part stays under the look-up limits.
const selfContained = parts => {
    const made = new Set();
    return parts.every(p => {
        p.filter(o => o.op === "set" && o.col !== "inventory").forEach(o => made.add(o.col + "/" + o.id));
        return p.filter(o => o.col === "inventory" && o.data.wfRef).every(o => {
            const key = o.data.wfCol + "/" + o.data.wfRef;
            const isNew = parts.flat().some(x => x.op === "set" && x.col + "/" + x.id === key);
            return !isNew || made.has(key);
        });
    });
};

// A small fake Firestore for commitTx: transactions (all or nothing), FieldPath updates; every get inside a save is counted.
function fakeDb(store) {
    const FieldPath = function (...p) { this.p = p; };
    const DEL = { __del: 1 };
    const put = (o, path, v) => { let x = o; path.slice(0, -1).forEach(k => { x = x[k] = x[k] && typeof x[k] === "object" ? x[k] : {}; }); const k = path[path.length - 1];
        if (v === DEL) delete x[k]; else x[k] = clone(v); };
    const db = { tx: 0, failAt: 0, store, gets: [], ns: { FieldPath, FieldValue: { delete: () => DEL } },
        collection: c => ({ doc: id => ({ path: c + "/" + id, get: async () => ({ exists: c + "/" + id in store, data: () => clone(store[c + "/" + id]) }) }) }),
        async runTransaction(fn) {
            db.tx++;
            const w = [];
            const t = { get: async r => { db.gets.push(r.path); return { exists: r.path in store, data: () => clone(store[r.path]) }; },
                set: (r, d, o) => w.push(["set", r.path, d, o]), update: (r, ...a) => w.push(["update", r.path, a]), delete: r => w.push(["delete", r.path]) };
            await fn(t);
            if (db.failAt === db.tx) throw Object.assign(new Error("Connection lost"), { code: "unavailable" });
            w.forEach(([op, p, a, o]) => {
                if (op === "delete") return void delete store[p];
                if (op === "set" && !(o && o.merge)) store[p] = {};
                if (op === "update" && !(p in store)) throw new Error("no doc " + p);
                const doc = store[p] = store[p] || {};
                if (op === "update" && a[0] instanceof FieldPath) { for (let i = 0; i < a.length; i += 2) put(doc, a[i].p, a[i + 1]); return; }
                Object.entries(op === "update" ? a[0] : a).forEach(([k, v]) => put(doc, k.split("."), v));
            });
        } };
    return db;
}
const seed = (n, cat, pre) => {
    const assets = Array.from({ length: n }, (_, i) => asset((pre || "f") + i, cat || "Mics", { condition: "Available" }));
    const { bundles, meta } = B.build(assets, 0);
    const st = {};
    assets.forEach(({ id, ...d }) => { st["inventory/" + id] = d; });
    Object.entries(bundles).forEach(([bid, b]) => { st["invBundles/" + bid] = b; });
    st["invMeta/changes"] = meta;
    return st;
};
// every asset record equals its copy in the bundles, and sits in exactly one bundle
const inStep = st => {
    const holders = new Map();
    Object.keys(st).filter(k => k.startsWith("invBundles/")).forEach(k => Object.entries(st[k].items).forEach(([id, d]) => holders.set(id, [...(holders.get(id) || []), d])));
    const norm = d => JSON.stringify(d, Object.keys(d).sort());
    return Object.keys(st).filter(k => k.startsWith("inventory/")).every(k => { const h = holders.get(k.slice(10)) || []; return h.length === 1 && norm(h[0]) === norm(st[k]); });
};

(async () => {
    // ===================================================================== B6 + H15: self-contained parts
    {
        B.setTrusted(() => false);
        let parts = B.chunk(fault(12, "f"), 400);
        check("B6 chunk: a Member's 12-asset fault report goes in parts that each carry their own assets' tickets", parts.length >= 2 && selfContained(parts));
        check("B6 chunk: ...and each asset's log line goes with it", parts.every(p => p.filter(o => o.col === "logs").every(o => assetsOf(p).has(o.data.assetId))));
        check("B6 chunk: ...in parts of 4 + 4 + 4", parts.map(p => assetsOf(p).size).join() === "4,4,4");
        const approve = [{ op: "update", col: "loans", id: "L", data: { status: "approved" } }, ...Array.from({ length: 12 }, (_, i) => [inv("u" + i, { condition: "On Loan", wfCol: "loans", wfRef: "L", wfStep: "approved:1" }), lg("u" + i, "a" + i)]).flat()];
        parts = B.chunk(approve, 400);
        check("B6 chunk: a loan approval sends the loan's own change last, after all its units", parts.length === 3 && !parts[0].some(o => o.col === "loans") && !parts[1].some(o => o.col === "loans") && parts[2].some(o => o.col === "loans")
            && parts.every(p => p.filter(o => o.col === "logs").every(o => assetsOf(p).has(o.data.assetId))));
        const lend = [{ op: "set", col: "loans", id: "N", data: { status: "collected" } }, ...Array.from({ length: 12 }, (_, i) => inv("n" + i, { condition: "On Loan", wfCol: "loans", wfRef: "N", wfStep: "lent:1" }))];
        parts = B.chunk(lend, 400);
        check("B6 chunk: a NEW record several assets point at goes in the first part", parts.length === 3 && parts[0].some(o => o.col === "loans") && !parts[1].some(o => o.col === "loans") && !parts[2].some(o => o.col === "loans"));
        check("B6 chunk: nothing is lost or doubled by the split", parts.flat().length === lend.length && new Set(parts.flat()).size === lend.length);
        // Software and IPs are asset fields: they travel inside the asset's own op, never split off.
        const sw = Array.from({ length: 20 }, (_, i) => inv("s" + i, { software: "V2.14.1 What for", softwareAt: "t", ips: "10.0.0." + i, ipsAt: "t" }));
        parts = B.chunk(sw, 400);
        check("B6 chunk: Software and IP fields stay in their asset's op in every part", parts.flat().length === 20 && parts.flat().every(o => o.data.software && o.data.ips && o.data.softwareAt && o.data.ipsAt));
        B.setTrusted(() => true);
        parts = B.chunk(fault(30, "A"), 400);
        check("B6 chunk: an Admin fault report over 30 assets stays under 18 look-ups per save", parts.length === 2 && parts.every(p => 1 + refsOf(p).size <= 18) && selfContained(parts));
        check("B6 chunk: an Admin's plain 30-asset edit is still one save", B.chunk(Array.from({ length: 30 }, (_, i) => inv("p" + i, { remarks: "x" })), 400).length === 1);
        const imp = Array.from({ length: 1000 }, (_, i) => ({ op: "set", col: "inventory", id: "i" + i, data: { category: "Mics" } })).concat([lg("", "imp")]);
        parts = B.chunk(imp, 400);
        check("B6 chunk: an Admin import goes in parts of at most 400 assets, its summary log line in the last", parts.length === 3 && parts.every(p => p.length <= 401)
            && parts[2].some(o => o.col === "logs") && !parts[0].some(o => o.col === "logs"));
        // the split itself must stay quick for the planned 20,000 assets (the page waits for it)
        const big = Array.from({ length: 20000 }, (_, i) => ({ op: "set", col: "inventory", id: "z" + i, data: { category: "C" } })).concat([lg("", "big")]);
        let t0 = Date.now(); const pa = B.chunk(big, 400); const ta = Date.now() - t0;
        B.setTrusted(() => false);
        t0 = Date.now(); const pm = B.chunk(big, 400); const tm = Date.now() - t0;
        check("B6 chunk: 20,000 assets are split in well under a second, Admin or not, nothing lost", ta < 1000 && tm < 1000 && pa.length === 50 && pm.length === 5000
            && pm.flat().length === big.length && pm[pm.length - 1].some(o => o.col === "logs"));
    }
    {
        B.setTrusted(() => false);
        const report = Array.from({ length: 30 }, (_, i) => [{ op: "set", col: "maintenance", id: "ht" + i, data: { assetId: "h" + i } },
            inv("h" + i, { condition: "Faulty", wfCol: "maintenance", wfRef: "ht" + i }), { op: "set", col: "logs", id: "hl" + i, data: { assetId: "h" + i } }]).flat();
        const moves = Array.from({ length: 30 }, (_, i) => inv("m" + i, { category: "Other", wfCol: "loans", wfRef: "L" + i }));
        const plain = Array.from({ length: 30 }, (_, i) => inv("q" + i, { remarks: "x" }));
        const lookups = p => { const a = p.filter(o => o.col === "inventory"); return 1 + new Set(a.filter(o => o.data.wfRef).map(o => o.data.wfCol + "/" + o.data.wfRef)).size + 2 * (a.length + a.filter(o => "category" in o.data).length); };
        const parts = [...B.chunk(report, 400), ...B.chunk(moves, 400), ...B.chunk(plain, 400)];
        const most = Math.max(...parts.map(p => p.filter(o => o.col === "inventory").length));
        check("H15: a non-Admin part holds at most 4 assets, fewer when some change category", most === 4 && parts.every(p => { const a = p.filter(o => o.col === "inventory"); return a.length + a.filter(o => "category" in o.data).length <= 4; }));
        // stock in several categories: the database can work out only so much per save
        B.index.clear(); for (let i = 0; i < 12; i++) B.index.set("k" + i, "group" + i % 6);
        const wide = B.chunk(Array.from({ length: 12 }, (_, i) => inv("k" + i, { remarks: "x" })), 400), cost = p => p.length + new Set(p.map(o => B.index.get(o.id))).size - 1;
        check("H15: assets of 6 categories in one save: few enough groups in each part, nothing lost", wide.flat().length === 12 && wide.every(p => cost(p) <= 4)); B.index.clear();
        check("H15: ...and at most 18 look-ups per transaction (two under the limit of 20)", parts.every(p => lookups(p) <= 18) && Math.max(...parts.map(lookups)) >= 12);
    }
    // commitTx: a save that stops part-way
    {
        B.setTrusted(() => false);
        const db = fakeDb(seed(12)); db.failAt = 2;
        B.index.clear();
        const ops = fault(12, "f");
        let err = null;
        try { await B.commitTx(db, db.ns, ops); } catch (e) { err = e; }
        const faulty = () => Object.keys(db.store).filter(k => k.startsWith("inventory/") && db.store[k].condition === "Faulty").length;
        const tix = () => Object.keys(db.store).filter(k => k.startsWith("maintenance/")).length;
        check("B6 commitTx: a save stopped after part 1 says how far it got", !!(err && err.partial && err.partial.done === 4 && err.partial.total === 12 && err.partial.rest.length === 24));
        check("B6 commitTx: ...and what is saved is whole: 4 assets with their 4 tickets and log lines, bundle copy in step",
            faulty() === 4 && tix() === 4 && Object.keys(db.store).filter(k => k.startsWith("logs/")).length === 4 && inStep(db.store));
        db.failAt = 0;
        if (err && err.partial) await B.commitTx(db, db.ns, err.partial.rest);
        check("B6 commitTx: sending the rest finishes it with nothing doubled", faulty() === 12 && tix() === 12 && Object.keys(db.store).filter(k => k.startsWith("logs/")).length === 12 && inStep(db.store));
        const db2 = fakeDb(seed(12)); db2.failAt = 1;
        let err2 = null;
        try { await B.commitTx(db2, db2.ns, fault(12, "f")); } catch (e) { err2 = e; }
        check("B6 commitTx: a save that fails at its first part saved nothing and says so plainly (no part-way note)", !!err2 && !err2.partial
            && !Object.keys(db2.store).some(k => k.startsWith("maintenance/") || k.startsWith("logs/")));
    }

    // ===================================================================== B11, Y2, F2: keeping stock in step
    function fakeStore(docs) {
        const watchers = [];
        const s = {
            mode: "demo", reads: 0, docs, colWatches: [],
            getDoc: async (col, id) => { s.reads++; const d = (docs[col] || {})[id]; return d ? { id, ...clone(d) } : null; },
            watchDoc: (col, id, cb) => { const w = { col, id, cb }; watchers.push(w); setTimeout(() => cb((docs[col] || {})[id] || null), 0);
                return () => { const i = watchers.indexOf(w); if (i >= 0) watchers.splice(i, 1); }; },
            watchCol: (col, q, cb) => { s.colWatches.push({ col, q }); setTimeout(() => cb(Object.entries(docs[col] || {}).map(([id, d]) => ({ id, ...d }))), 0); return () => {}; },
            fire: () => watchers.forEach(w => w.cb((docs[w.col] || {})[w.id] || null))
        };
        return s;
    }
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
        if (own) (B.noteOwn ? B.noteOwn : x => B.ownTx.push(x))({ seq: r.meta.seq, ops: r.bundleOps.map(b => ({ bid: b.bid, cat: b.cat, isNew: b.isNew, sets: b.sets, dels: b.dels })) });
        if (store) store.fire();
        return r;
    };
    const world = assets => {
        const built = B.build(assets, 0);
        return { inventory: Object.fromEntries(assets.map(({ id, ...d }) => [id, d])), invBundles: built.bundles, invMeta: { changes: built.meta } };
    };
    const upd = (id, data) => ({ op: "update", col: "inventory", id, data });
    // the same fake Firestore, over a { col: { id: data } } world (so the watcher and the save path share it)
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

    // ---- B11 (1): trimming the change list must never leave a reader thinking it can patch when it can't
    {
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
        await tick();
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
        await tick();
        check("B11: a change list an older app cut in the middle of a save is detected, and the bundle downloaded instead",
            rows.length === 5 && rows.every(r => r.remarks === "old-app") && st2.reads === 1);
        stop(); await tick();

        const many = [];
        "BCDEFGHI".split("").forEach(c => { for (let i = 0; i < 37; i++) many.push(upd(c + i, { remarks: "y" })); });
        many.push(...assets.filter(a => a.category === "A").map(a => upd(a.id, { remarks: "y" })));
        for (let i = 0; i < 37; i++) many.push(upd("B" + i, { model: "z" }));
        const d3 = world(assets);
        const r3 = B.expand(many, d3.invMeta.changes, new Map(Object.entries(d3.inventory).map(([id, d]) => [id, clone(d)])));
        check("B11: a single save too big for the list is listed as one re-download per bundle", r3.meta.recent.length <= 300
            && r3.meta.recent.filter(e => e.b).every(e => e.id === "*") && new Set(r3.meta.recent.filter(e => e.b).map(e => e.b)).size === 9);
        // An older app (v6.7) reading a list with the marker: the marker names no bundle, so it is never read as an edit.
        const old = r3.meta.recent[0];
        check("B11: the 'complete from' marker is an entry an older app passes over (no bundle, no asset)", old.b === "" && old.id === "" && typeof old.s === "number");
    }

    // ---- B11 (2): the save path finds an asset's bundle from the database, not from this browser's index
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
        B.setTrusted(() => false); B.index.clear(); db.gets.length = 0;
        await B.commitTx(db, ns, [{ op: "set", col: "inventory", id: "c800", data: { category: "Cables", model: "SM58", remarks: "overwritten" } }]);
        const holders2 = Object.entries(docs.invBundles).filter(([, b]) => b.items.c800).map(([bid]) => bid);
        check("B11: ...also when someone else overwrites it, without reading the asset record", holders2.join() === "cables-2"
            && docs.invBundles["cables-2"].items.c800.remarks === "overwritten" && !db.gets.includes("inventory/c800"));
        B.setTrusted(() => true);
        const st = fakeStore(docs);
        B.resetCache();
        let rows = [], calls = 0;
        const stop = B.watchInventory(st, { uid: "w1", cats: [] }, r => { rows = r; calls++; });
        await tick();
        db.gets.length = 0;
        await B.commitTx(db, ns, [upd("c5", { remarks: "again" })]);
        check("B11: ...and with this browser's copy up to date it reads nothing extra", db.gets.join() === "invMeta/changes,inventory/c5"
            && Object.entries(docs.invBundles).filter(([, b]) => b.items.c5).map(([bid]) => bid).join() === "cables-1");
        db.gets.length = 0;
        await B.commitTx(db, ns, [{ op: "set", col: "inventory", id: "new1", data: { category: "Cables", model: "XLR" } }]);
        check("B11: ...nor for a brand-new asset", db.gets.join() === "invMeta/changes" && docs.invBundles["cables-1"].items.new1);
        const part = k => Array.from({ length: 45 }, (_, i) => ({ op: "set", col: "inventory", id: `imp${k}-${i}`, data: { category: "Cables", model: "Imp" } }));
        db.gets.length = 0;
        await B.commitTx(db, ns, part(1)); await B.commitTx(db, ns, part(2));
        await B.commitTx(db, ns, [upd("imp1-3", { remarks: "re" })]);
        const where3 = Object.entries(docs.invBundles).filter(([, b]) => b.items["imp1-3"]).map(([bid]) => bid);
        check("B11: ...nor for an import's next parts, or a re-save of what this browser just imported",
            db.gets.join() === "invMeta/changes,invMeta/changes,invMeta/changes,inventory/imp1-3" && where3.length === 1 && docs.invBundles[where3[0]].items["imp1-3"].remarks === "re");
        st.reads = 0; st.fire(); await tick();
        check("Y2: the saving browser applies its own saves from memory, bulk ones included (no read, no bundle download)",
            st.reads === 0 && rows.find(r => r.id === "c5").remarks === "again" && rows.some(r => r.id === "new1") && rows.filter(r => /^imp/.test(r.id)).length === 90
            && rows.find(r => r.id === "imp1-3").remarks === "re");
        // F2: only the changed asset's row is a new object, and a notice with nothing new for this browser passes nothing on
        const before = rows, n0 = calls;
        saveTo(docs, st, [upd("c7", { remarks: "f2" })]); await tick();
        check("F2: after someone's edit only that asset's row is a new object", rows !== before && rows.length === before.length
            && rows.find(r => r.id === "c7").remarks === "f2" && rows.filter((r, i) => r !== before[i]).length === 1 && calls === n0 + 1);
        const n1 = calls;
        saveTo(docs, st, [upd("c7", { remarks: "f2" })]); await tick();
        check("F2: a notice that changes nothing visible is not passed on", calls === n1);
        saveTo(docs, st, [{ op: "delete", col: "inventory", id: "c9" }]); await tick();
        check("F2: a deleted asset leaves the list", !rows.some(r => r.id === "c9") && rows.length === before.length - 1);
        stop(); await tick();
        check("B11: a stopped watcher (sign-out) forgets this session's own saves and its sync point", B.ownTx.length === 0 && (!B.synced || B.synced.seq === -1));
    }

    // ---- B11 (3): two browsers; one saves an asset the other's index has in an old place
    {
        const assets = [asset("k1", "Keys"), asset("k2", "Keys")];
        const docs = world(assets), st = fakeStore(docs);
        B.resetCache();
        let rows = [];
        const stop = B.watchInventory(st, { uid: "k", cats: [] }, r => { rows = r; });
        await tick();
        // Someone else moved k1 to another category; this browser hasn't had the notice yet (st not fired).
        saveTo(docs, null, [upd("k1", { category: "Locks" })]);
        const { db, ns } = txDb(docs);
        B.setTrusted(() => false);
        await B.commitTx(db, ns, [upd("k1", { remarks: "late" })]);
        const holders = Object.entries(docs.invBundles).filter(([, b]) => b.items.k1).map(([bid]) => bid);
        check("B11: an edit saved before the notice of someone's category move still keeps the asset in one bundle (no double)",
            holders.length === 1 && docs.invBundles[holders[0]].cat === "Locks" && docs.invBundles[holders[0]].items.k1.remarks === "late");
        st.fire(); await tick();
        check("B11: ...and the list then shows it once", rows.filter(r => r.id === "k1").length === 1);
        stop(); await tick();
    }

    // ---- B11 (4): an Admin's big save while this browser's stock is not caught up (stock not loaded yet, or paused) must
    // not read every new asset back: it looks in the category's bundles instead (a few reads, not one per asset)
    {
        const assets = []; for (let i = 0; i < 20; i++) assets.push(asset("q" + i, "Cases"));
        const docs = world(assets);
        const { db, ns } = txDb(docs);
        B.resetCache(); B.index.clear();
        B.setTrusted(() => true);
        const ops = Array.from({ length: 300 }, (_, i) => ({ op: "set", col: "inventory", id: "qn" + i, data: { category: "Cases", model: "Q" } }));
        await B.commitTx(db, ns, ops);
        const assetReads = db.gets.filter(g => g.startsWith("inventory/")).length, bundleReads = db.gets.filter(g => g.startsWith("invBundles/")).length;
        const held = ops.every(o => Object.values(docs.invBundles).filter(b => b.items[o.id]).length === 1);
        check("B11: an Admin's 300-asset save with stock not caught up reads the category's bundle, not each asset",
            assetReads === 0 && bundleReads <= 2 && held);
        B.index.clear(); db.gets.length = 0;
        await B.commitTx(db, ns, [{ op: "set", col: "inventory", id: "q3", data: { category: "Cases", model: "Q", remarks: "one" } }]);
        check("B11: ...while a small one still reads the asset itself (exact, 1 read)", db.gets.join() === "invMeta/changes,inventory/q3"
            && Object.values(docs.invBundles).filter(b => b.items.q3).length === 1);
    }

    // ---- Y2: an Admin import of more than 30 parts must not read its own new assets back inside its later parts
    {
        const assets = []; for (let i = 0; i < 50; i++) assets.push(asset("w" + i, "Mics"));
        const docs = world(assets);
        const st = fakeStore(docs);
        B.resetCache(); B.index.clear();
        B.setTrusted(() => true);
        const stop = B.watchInventory(st, { uid: "imp", cats: [] }, () => {});
        await tick();
        st.fire = () => {};                                  // the notices of the import's parts don't come in meanwhile
        const { db, ns } = txDb(docs);
        const ops = Array.from({ length: 33 * 400 }, (_, i) => ({ op: "set", col: "inventory", id: "imp" + i, data: { category: "Mics", brand: "Shure", model: "SM58", condition: "Available" } }));
        db.gets.length = 0;
        await B.commitTx(db, ns, ops);
        const assetReads = db.gets.filter(p => p.startsWith("inventory/")).length, bundleReads = db.gets.filter(p => p.startsWith("invBundles/")).length;
        check("Y2: a 33-part Admin import reads no asset or bundle inside its saves (was 400 per part from part 31)", assetReads === 0 && bundleReads === 0);
        const holders = new Map();
        Object.values(docs.invBundles).forEach(b => Object.keys(b.items).forEach(id => holders.set(id, (holders.get(id) || 0) + 1)));
        check("Y2: ...and every imported asset is in exactly one bundle", ops.every(o => holders.get(o.id) === 1) && holders.size === 50 + ops.length);
        stop(); await tick();
    }

    // ===================================================================== F7, Y1, W2
    // A store like the Firestore one: while offline, a record this browser doesn't hold is answered "doesn't exist" from
    // memory (second argument true); when the connection is back the server's answer follows (second argument false).
    const offStore = docs => {
        const watchers = [];
        const s = { mode: "demo", reads: 0, colWatches: [], offline: false, docs, inFlight: 0, maxInFlight: 0, flagAsked: [],
            getDoc: async (col, id) => {
                if (s.offline) throw new Error("offline");
                s.inFlight++; s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
                await wait(3);
                s.inFlight--; s.reads++; const d = (docs[col] || {})[id]; return d ? { id, ...clone(d) } : null;
            },
            watchDoc: (col, id, cb, onErr, opts) => {
                s.flagAsked.push(!!(opts && opts.cacheFlag));
                const w = { col, id, cb, wasOffline: s.offline }; watchers.push(w);
                setTimeout(() => w.wasOffline ? cb(null, true) : cb((docs[col] || {})[id] ? clone(docs[col][id]) : null, false), 0);
                return () => { const i = watchers.indexOf(w); if (i >= 0) watchers.splice(i, 1); };
            },
            watchCol: (col, q, cb) => { s.colWatches.push({ col, q }); setTimeout(() => cb(s.offline ? [] : Object.entries(docs[col] || {}).map(([id, d]) => ({ id, ...d })), s.offline), 0); return () => {}; },
            fire: () => { if (!s.offline) watchers.forEach(w => w.cb((docs[w.col] || {})[w.id] ? clone(docs[w.col][w.id]) : null, false)); },
            online: () => { s.offline = false; s.fire(); }
        };
        return s;
    };
    // ---- F7: first-time downloads and catch-up reads go out side by side, a few at a time
    {
        const many = [];
        for (let c = 0; c < 14; c++) for (let i = 0; i < 3; i++) many.push(asset(`c${c}a${i}`, "Cat " + c));
        const docs = world(many), st = offStore(docs);
        B.resetCache();
        let rows = [];
        const stop = B.watchInventory(st, { uid: "f7", cats: [] }, r => { rows = r; });
        await wait(150);
        check("F7: a first-time download fetches bundles side by side, at most 6 at once, same reads", rows.length === 42 && st.reads === 14 && st.maxInFlight > 1 && st.maxInFlight <= 6);
        const ops = Array.from({ length: 9 }, (_, c) => upd(`c${c}a0`, { remarks: "new" + c }));
        st.reads = 0; st.maxInFlight = 0;
        saveTo(docs, st, ops); await wait(150);
        check("F7: catch-up reads of other people's edits also go side by side, and every edit lands",
            st.reads === 9 && st.maxInFlight > 1 && st.maxInFlight <= 6 && ops.every(o => rows.find(x => x.id === o.id).remarks === o.data.remarks));
        stop(); await tick();
    }
    // ---- Y1: offline, "not held here" must not be taken for "bundles not built"
    {
        const assets = []; for (let i = 0; i < 120; i++) assets.push(asset("y" + i, "Mics"));
        const docs = world(assets);
        const st2 = offStore(docs); st2.offline = true;
        B.resetCache();
        let rows2 = null, legacy = false;
        const stop2 = B.watchInventory(st2, { uid: "y2", cats: [] }, (r, info) => { rows2 = r; legacy = !!(info && info.legacy); });
        await tick();
        check("Y1: opening offline with nothing held stays loading (no empty stock) and starts no whole-inventory listener",
            rows2 === null && st2.colWatches.length === 0 && st2.flagAsked[0] === true);
        st2.online(); await wait(100);
        check("Y1: ...and shows the stock from the bundles once the server answers", rows2 && rows2.length === 120 && !legacy && st2.colWatches.length === 0);
        stop2(); await tick();
        const st3 = offStore({ inventory: { z: { category: "Cables" } } });
        B.resetCache();
        let got = null;
        const stop3 = B.watchInventory(st3, { uid: "y3", cats: [] }, (r, info) => { got = { r, info }; });
        await tick();
        check("Y1: a missing change record confirmed by the server still falls back to the whole inventory (v6.7's way)", got && got.info.legacy && st3.colWatches.length === 1);
        stop3(); await tick();
        // An older store.js passes no second argument: a null then means what it always meant.
        const st6 = offStore({ inventory: { z: { category: "Cables" } } });
        const w6 = st6.watchDoc; st6.watchDoc = (col, id, cb, onErr) => w6(col, id, d => cb(d), onErr);
        B.resetCache();
        let got6 = null;
        const stop6 = B.watchInventory(st6, { uid: "y6", cats: [] }, (r, info) => { got6 = info; });
        await tick();
        check("Y1: with an older store.js (no 'from memory' flag) a missing change record falls back as before", got6 && got6.legacy);
        stop6(); await tick();
        // Saved copies (team grid, people): "not held here" must not start the full list, and a copy is saved only from server rows.
        const adocs = { availMonths: {}, avail: {} };
        for (let i = 0; i < 40; i++) adocs.avail["p" + i + "_2026-12"] = { uid: "p" + i, month: "2026-12", updatedAt: new Date().toISOString() };
        const now = new Date().toISOString();
        adocs.availMonths["2026-12"] = { month: "2026-12", rows: {}, mark: now, builtAt: now, n: 0 };
        const st4 = offStore(adocs); st4.offline = true;
        st4.commitPlain = async () => {};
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
        await wait(80);
        Object.values(docs.invBundles).forEach(b => { b.v = -7; });
        const m = clone(docs.invMeta.changes); m.seq += 1; Object.values(m.bundles).forEach(b => { b.v = m.seq; }); m.recent = [];
        docs.invMeta.changes = m;
        bundleReads = 0; st.fire(); await wait(80);
        const once = bundleReads;
        bundleReads = 0;
        for (let k = 0; k < 3; k++) { saveTo(docs, st, [upd("c" + (k + 1), { remarks: "w2-" + k })]); await wait(80); }
        check("W2: a bundle with a junk version is downloaded once, and not again after ordinary saves", once === 2 && bundleReads === 0
            && rows.length === 60 && rows.find(r => r.id === "c3").remarks === "w2-2");
        stop(); await tick();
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
        await wait(80);
        const early = rows2.find(r => r.id === "c5").remarks;
        st2.fire(); await wait(80);
        saveTo(docs2, st2, [upd("c7", { remarks: "later" })]); await wait(80);
        check("W2: a bundle one save newer than the change record still ends with the right rows",
            early === "raced" && rows2.find(r => r.id === "c5").remarks === "raced" && rows2.find(r => r.id === "c6").remarks === "raced too"
            && rows2.find(r => r.id === "c7").remarks === "later" && rows2.length === 60);
        stop2(); await tick();
    }

    // ===================================================================== F3: ready-made look-ups (core.js)
    {
        const core = fs.readFileSync(path.join(dir, "core.js"), "utf8");
        const pick = re => (core.match(re) || [""])[0];
        const code = ["const OPEN_LOAN = [\"approved\", \"collected\", \"returnRequested\"];", pick(/^const lookupOn = .*$/m), pick(/^const firstBy = .*$/m),
            pick(/^const invById = .*$/m), pick(/^const ticketByAsset = .*$/m), pick(/^const loanByAsset = .*$/m), pick(/^const discByAsset = .*$/m)].join("\n");
        const L = {};
        try { vm.runInNewContext(code + "\nthis.L = { invById, ticketByAsset, loanByAsset, discByAsset };", L); } catch (e) { /* older core.js: no maps */ }
        const M = L.L;
        const inventory = Array.from({ length: 300 }, (_, i) => ({ id: "a" + (i % 290), n: i }));       // ten ids twice (an asset shown twice)
        const tickets = Array.from({ length: 80 }, (_, i) => ({ id: "t" + i, assetId: "a" + (i * 7 % 120) }));
        const loans = Array.from({ length: 60 }, (_, i) => ({ id: "l" + i, status: ["requested", "approved", "collected", "returned", "returnRequested"][i % 5], assigned: [{ assetId: "a" + (i * 3 % 100) }, { assetId: "a" + (i * 11 % 100) }] }));
        const discs = Array.from({ length: 40 }, (_, i) => ({ id: "d" + i, assetId: "a" + (i * 5 % 60), status: i % 3 ? "pending" : "approved" }));
        const OPEN = ["approved", "collected", "returnRequested"];
        const ids = Array.from({ length: 300 }, (_, i) => "a" + i);
        const same = (f, g) => ids.every(id => (f(id) || null) === (g(id) || null));
        check("F3: asset, open ticket, open loan and pending report by asset give exactly what the old searches gave", !!M
            && same(id => M.invById(inventory).get(id), id => inventory.find(a => a.id === id))
            && same(id => M.ticketByAsset(tickets).get(id), id => tickets.find(t => t.assetId === id))
            && same(id => M.loanByAsset(loans).get(id), id => loans.find(l => OPEN.includes(l.status) && (l.assigned || []).some(a => a.assetId === id)))
            && same(id => M.discByAsset(discs).get(id), id => discs.find(d => d.assetId === id && d.status === "pending")));
        const m1 = M && M.invById(inventory), m2 = M && M.invById(inventory), next = inventory.slice(1), m3 = M && M.invById(next);
        check("F3: a map is built once per list, and again when the list is replaced", !!M && m1 === m2 && m3 !== m1 && m3.has("a0") && m3.get("a0").n === 290);
    }

    // ===================================================================== R9: the Settings reads table
    {
        const RS = ctx.ReadStats;
        const ok = typeof RS.rule === "function" && typeof RS.script === "function" && typeof RS.estTotal === "function";
        if (ok) { RS.by = {}; Object.keys(RS.est).forEach(k => { RS.est[k] = 0; }); }
        const db = fakeDb(seed(3, "Mics", "r")); B.index.clear(); B.setTrusted(() => true);
        await B.commitTx(db, db.ns, [inv("r0", { remarks: "x" }), inv("r1", { remarks: "y" })]);
        check("R9: reads made inside a save are counted (the change record and the stored assets), with the rules' look-ups as an estimate",
            ok && RS.by.invMeta === 1 && RS.by.inventory === 2 && RS.est.rules === 4);
        const admin = fs.readFileSync(path.join(dir, "admin.js"), "utf8");
        const grab = re => (admin.match(re) || [""])[0];
        const code = grab(/^const READ_EST_LABEL = \{[\s\S]*?^\};$/m) + "\n" + grab(/^function readsTableHtml\(\) \{[\s\S]*?^\}$/m);
        const T = { ReadStats: { by: { inventory: 10, users: 2 }, est: { rules: 5, guides: 2, sheetImport: 1, backup: 0, shows: 0 },
            total() { return 12; }, estTotal() { return 8; } }, esc: x => String(x).replace(/</g, "&lt;") };
        let html = "";
        try { vm.runInNewContext(code + "\nthis.html = readsTableHtml();", T); html = T.html || ""; } catch (e) { html = ""; }
        check("R9: the table lists the estimates under the total, the Guides and Sheet import scripts included, and a total with them",
            /Security rules checking who you are \(estimate\)<\/td><td class="num">5</.test(html) && /Guides script[^<]*<\/td><td class="num">2</.test(html)
            && /Sheet import script[^<]*<\/td><td class="num">1</.test(html) && !/Backup Sheet script/.test(html) && /Total with estimates[\s\S]*20/.test(html) && /rough estimates/.test(html));
    }

    console.log(`\n${pass}/${pass + fail} stock parts checks passed`);
    process.exit(fail ? 1 : 0);
})();
