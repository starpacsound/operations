// =====================================================================
// Bundles: keep Firestore reads (and downloaded data) inside the free plan.
//
// INVENTORY
//   inventory/{id}        each asset on its own (unchanged; the Sheets backup and rules use it)
//   invBundles/{bid}      copies of the assets, grouped by category, up to ~2,000 per record
//                         { cat, v, items: { <assetId>: {...asset} }, last: [assetIds changed by the latest write] }
//   invMeta/changes       the "recent changes" record everyone listens to
//                         { seq, bundles: { <bid>: { cat, v, n, sz } }, recent: [{ s, b, id }], updatedAt }
//
//   Each browser keeps its own copy of the bundles (IndexedDB). On open, and on every change, the app
//   reads only invMeta/changes (1 read), then:
//     - bundles whose version hasn't moved are used from the browser copy (0 reads)
//     - bundles with a few listed edits are patched by reading just those assets (1 read each)
//     - anything else (new device, long gap, bulk import, or so many edits that a download is cheaper) downloads
//       that bundle (1 read each)
//   While the app is open, other people's edits are fetched a couple of seconds after the notice, all together, and
//   only while a page that shows stock is on screen (watchInventory).
//   Every save that touches inventory also updates the asset's bundle entry and invMeta/changes in
//   the same transaction (3 writes for a one-asset edit), so they can't get out of step.
//
// AVAILABILITY (Admin / Co-Admin team grid)
//   availMonths/{YYYY-MM}  every person's avail doc for that month in one record { month, rows, mark, builtAt }
//   Opening the grid reads that record (1 read) plus only the avail docs changed since it was saved.
//   When enough changes pile up, the viewer's app saves a fresh copy (1 write).
//
// PEOPLE (Admin people list, bookers' active list) works the same way: see people.js.
// =====================================================================
// Rough count of the documents this browser has read from the database since the app was opened, by collection
// (Settings shows it). Estimate: the first answer from the server counts every document, later ones the changed ones.
// est: reads Firebase also bills that never reach this browser, as rough estimates (R9):
//   rules  - the security rules look up the caller's profile (me() in firestore.rules) about once per listener
//            started, per one-off read and per save
//   backup / shows - what the two Sheets scripts read for the changes this device sends them
const ReadStats = {
    by: {},
    est: { rules: 0, backup: 0, shows: 0 },
    add(col, n) { if (n > 0) this.by[col] = (this.by[col] || 0) + n; },
    rule(n = 1) { if (n > 0) this.est.rules += n; },
    script(which, n) { if (n > 0) this.est[which] = (this.est[which] || 0) + n; },
    total() { return Object.values(this.by).reduce((a, b) => a + b, 0); },
    estTotal() { return Object.values(this.est).reduce((a, b) => a + b, 0); }
};

const Bundles = (() => {
    // Per bundle. Firestore caps one record at 1 MiB and at 40,000 index entries; every field of every asset
    // counts about 2 entries unless `items` is exempt from indexing (firestore.indexes.json), so stay well under.
    const MAX_ASSETS = 800;
    const MAX_BYTES = 900000;         // leave headroom under the 1 MiB limit
    const RECENT_KEEP = 300;          // edits kept in invMeta/changes (the rules allow at most 300 entries)
    const BULK_PER_BUNDLE = 40;       // more edits than this to one bundle in one save = "re-download it"
    // B6: for non-Admins the bundle rule looks up every asset it is given, plus the profile look-up every rule makes.
    // Firestore allows 10 look-ups per write and 20 per transaction. H15: keep one look-up of margin per write and two per
    // transaction (in case Firestore counts exists() and get() of the profile apart), so 8 assets per save: 9 and 18 at most.
    const UNTRUSTED_PER_BUNDLE = 8;
    const CALLS_PER_SAVE = 18;
    // Patch a bundle asset by asset, or download it whole? Each read costs 1 read plus the rules' look-up of the reader's
    // profile (2), but a bundle also brings its whole size down. On the free plan 50,000 reads and ~10 GiB of downloads a
    // month (~340 MB a day) run out at about the same pace, so ~7 KB downloaded counts like one read:
    //   download when  n assets x 2  >=  2 + bundle size / 7 KB   (a full 900 KB bundle: from ~65 changed assets; 50 KB: from 5)
    const READ_COST = 2, BYTES_PER_READ = 7000;
    const downloadCheaper = (n, b) => n > 1 && n * READ_COST >= READ_COST + ((b && (b.sz || (b.n || 0) * 500)) || 0) / BYTES_PER_READ;
    // R5: other people's edits are fetched together this long after the first one arrives, so a burst costs one round.
    let CATCHUP_WAIT_MS = 2000;
    // ...and only while the tab is visible and its page shows stock. After this long without, stop listening altogether.
    let IDLE_STOP_MS = 2 * 60 * 1000;

    const clone = o => JSON.parse(JSON.stringify(o));
    const bytes = o => { try { return JSON.stringify(o).length; } catch (e) { return 0; } };
    const slug = s => String(s || "General").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "general";
    const partOf = bid => parseInt(String(bid).split("-").pop(), 10) || 1;

    // ---------------------------------------------------------------- index (which bundle holds which asset)
    // Filled by the inventory watcher; the save path uses it to find an asset's current bundle.
    const index = new Map();
    // What the index above stands for: the change number it is up to date with, the bundles it holds, and whether those
    // are all the bundles this person can see. The save path uses it to know when the index can be trusted (B11).
    const synced = { seq: -1, bids: new Set(), complete: false };
    let trusted = () => false;        // the app sets this to isAdmin()

    // F4: a counter per asset field, moved on whenever some asset's value of that field changes (stampAll: assets came or
    // went, or the whole list was replaced). Pick lists built from the inventory are rebuilt only when their fields moved.
    const stamps = new Map();
    let stampAll = 0;
    const bump = f => stamps.set(f, (stamps.get(f) || 0) + 1);
    const stamp = fields => stampAll + ":" + fields.map(f => stamps.get(f) || 0).join(".");

    // B11: every change after save number `since` is listed in invMeta/changes.recent. This app trims the list by whole
    // saves only and puts a marker first, { s: since + 1, b: "", id: "" } ("complete from save s on"; an older app reading
    // it sees an ordinary first entry and draws the same, now true, conclusion). A list without the marker was written by
    // an older app, which cut it at exactly 300 entries and so could cut a save in half: then only the saves after its
    // first entry's are known complete. A shorter list without the marker has never been cut since the bundles were built.
    function sinceOf(m) {
        const r = (m && m.recent) || [];
        if (!r.length) return (m && m.seq) || 0;
        if (r[0].b === "") return r[0].s - 1;
        return r.length < RECENT_KEEP ? r[0].s - 1 : r[0].s;
    }


    function setPath(obj, path, value) {
        const parts = path.split(".");
        let o = obj;
        parts.slice(0, -1).forEach(p => { if (typeof o[p] !== "object" || o[p] === null) o[p] = {}; o = o[p]; });
        o[parts[parts.length - 1]] = value;
    }

    // ---------------------------------------------------------------- build (Admin button + demo seed)
    // assets: [{ id, ...data }]. Returns { bundles: { bid: {cat, v, items, last} }, meta }.
    function build(assets, prevSeq) {
        const seq = (prevSeq || 0) + 1;
        const byCat = {};
        assets.forEach(a => { const c = a.category || "General"; (byCat[c] = byCat[c] || []).push(a); });
        const bundles = {}, info = {};
        const used = new Set();
        Object.keys(byCat).sort().forEach(cat => {
            let base = slug(cat);
            while (used.has(base)) base += "-x";          // two categories with the same slug
            used.add(base);
            let part = 0, cur = null;
            byCat[cat].forEach(a => {
                const { id, ...data } = a;
                const sz = bytes(data) + id.length + 8;
                if (!cur || cur.n >= MAX_ASSETS || cur.sz + sz > MAX_BYTES) {
                    part++;
                    const bid = `${base}-${part}`;
                    cur = bundles[bid] = { cat, v: seq, items: {}, last: [], n: 0, sz: 0, bid };
                }
                cur.items[id] = data; cur.n++; cur.sz += sz;
            });
        });
        Object.values(bundles).forEach(b => { info[b.bid] = { cat: b.cat, v: seq, n: b.n, sz: b.sz }; delete b.n; delete b.sz; delete b.bid; });
        return { bundles, meta: { seq, bundles: info, recent: [], updatedAt: new Date().toISOString() } };
    }

    // ---------------------------------------------------------------- save path
    // Turns the inventory ops of one commit into bundle writes + the new invMeta/changes.
    //   ops      the commit's ops (only col "inventory" ones are looked at)
    //   meta     current invMeta/changes data
    //   current  Map assetId -> current stored asset data (for update / delete ops), or null if missing
    //   where    optional Map assetId -> bundle that holds it now (null = none), from locate(); else this browser's index
    // Returns { bundleOps: [{ bid, isNew, cat, v, sets: {id: data}, dels: [ids], last }], meta }
    function expand(ops, meta, current, where) {
        const seq = (meta.seq || 0) + 1;
        const info = clone(meta.bundles || {});
        const state = new Map();                 // id -> final data (null = deleted)
        ops.filter(o => o.col === "inventory").forEach(o => {
            const before = state.has(o.id) ? state.get(o.id) : (current.get(o.id) || null);
            if (o.op === "delete") state.set(o.id, null);
            else if (o.op === "set") state.set(o.id, clone(o.data));
            else {
                const next = clone(before || {});
                Object.entries(o.data).forEach(([k, v]) => setPath(next, k, v));
                state.set(o.id, next);
            }
        });

        const touched = {};                      // bid -> { sets, dels }
        const t = bid => touched[bid] || (touched[bid] = { sets: {}, dels: [] });
        const pick = (cat, sz) => {
            const mine = Object.entries(info).filter(([, b]) => b.cat === cat).sort((a, b) => partOf(a[0]) - partOf(b[0]));
            const fit = mine.find(([, b]) => (b.n || 0) < MAX_ASSETS && (b.sz || 0) + sz <= MAX_BYTES);
            if (fit) return fit[0];
            // new part: reuse the category's slug, or find a free one
            let base = mine.length ? mine[0][0].replace(/-\d+$/, "") : slug(cat);
            if (!mine.length) while (Object.keys(info).some(b => b.replace(/-\d+$/, "") === base)) base += "-x";
            const next = mine.reduce((m, [b]) => Math.max(m, partOf(b)), 0) + 1;
            const bid = `${base}-${next}`;
            info[bid] = { cat, v: seq, n: 0, sz: 0, isNew: true };
            return bid;
        };

        state.forEach((data, id) => {
            const old = current.get(id) || null;
            const oldBid = where && where.has(id) ? where.get(id) : (index.get(id) || (old ? findBundle(info, old.category) : null));
            const oldSz = old ? bytes(old) + id.length + 8 : 0;
            if (data === null) {
                if (oldBid && info[oldBid]) { t(oldBid).dels.push(id); info[oldBid].n = Math.max(0, (info[oldBid].n || 1) - 1); info[oldBid].sz = Math.max(0, (info[oldBid].sz || 0) - oldSz); }
                return;
            }
            const cat = data.category || "General";
            const sz = bytes(data) + id.length + 8;
            if (oldBid && info[oldBid] && info[oldBid].cat === cat) {
                t(oldBid).sets[id] = data;
                info[oldBid].sz = Math.max(0, (info[oldBid].sz || 0) + sz - oldSz);
                return;
            }
            if (oldBid && info[oldBid]) { t(oldBid).dels.push(id); info[oldBid].n = Math.max(0, (info[oldBid].n || 1) - 1); info[oldBid].sz = Math.max(0, (info[oldBid].sz || 0) - oldSz); }
            const bid = pick(cat, sz);
            t(bid).sets[id] = data;
            info[bid].n = (info[bid].n || 0) + 1;
            info[bid].sz = (info[bid].sz || 0) + sz;
        });

        let added = [];
        const bundleOps = Object.entries(touched).map(([bid, ch]) => {
            const ids = [...Object.keys(ch.sets), ...ch.dels];
            const isNew = !!info[bid].isNew;
            delete info[bid].isNew;
            info[bid].v = seq;
            if (ids.length > BULK_PER_BUNDLE) added.push({ s: seq, b: bid, id: "*" });
            else ids.forEach(id => added.push({ s: seq, b: bid, id }));
            return { bid, isNew, cat: info[bid].cat, v: seq, sets: ch.sets, dels: ch.dels, last: ids };
        });
        // Empty bundles stay (keeping their id avoids clashes); they cost one tiny read on a new device.
        return { bundleOps, meta: { seq, bundles: info, recent: trimRecent(meta, added, seq), updatedAt: new Date().toISOString() } };
    }
    // B11: drop whole saves from the front, never part of one, so a reader can tell exactly which saves it can catch up
    // on from the list; see sinceOf(). One save too big for the list on its own is listed as "re-download" per bundle.
    function trimRecent(meta, added, seq) {
        let since = sinceOf(meta);
        if (added.length > RECENT_KEEP - 1) added = [...new Set(added.map(e => e.b))].map(b => ({ s: seq, b, id: "*" }));
        let list = (meta.recent || []).filter(e => e.b !== "").concat(added);
        while (list.length > RECENT_KEEP - 1) {
            const s0 = list[0].s;
            let i = 0;
            while (i < list.length && list[i].s === s0) i++;
            since = Math.max(since, s0);
            list = list.slice(i);
        }
        return [{ s: since + 1, b: "", id: "" }, ...list];
    }
    function findBundle(info, cat) {
        const hits = Object.keys(info).filter(b => info[b].cat === (cat || "General"));
        return hits.length === 1 ? hits[0] : null;
    }

    // ---------------------------------------------------------------- field changes (B7)
    // A value the database works out from what is stored at the moment of saving, so two people saving at once
    // don't undo each other: add(n, min) a count, union(...) / remove(...) list entries. On inventory the transaction
    // reads the stored asset anyway (the bundle copy needs the real number), so it is worked out there; on other
    // records it becomes a Firestore field transform (increment / arrayUnion / arrayRemove; add's min is not applied there).
    // H11b: in a page, a change is only made when this load's store.js and core.js say they understand it (each sets a
    // flag). A mix of new and old files right after an upload would otherwise write the raw change object into the record.
    const fvReady = () => typeof window === "undefined" || (window.STORE_KNOWS_FV === true && window.CORE_KNOWS_FV === true);
    const fvOk = () => { if (!fvReady()) throw new Error(UPDATING_MSG); };
    const Fv = {
        add: (n, min) => (fvOk(), min === undefined ? { __fv: "add", n: +n || 0 } : { __fv: "add", n: +n || 0, min }),
        union: (...v) => (fvOk(), { __fv: "union", v }),
        remove: (...v) => (fvOk(), { __fv: "remove", v }),
        ready: fvReady,
        is: x => !!x && typeof x === "object" && !Array.isArray(x) && typeof x.__fv === "string"
    };
    const UPDATING_MSG = "The app is updating on this device. Reload the page and try again.";
    const canon = v => JSON.stringify(v, (k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
    const getPath = (o, path) => path.split(".").reduce((x, p) => (x && typeof x === "object" ? x[p] : undefined), o);
    function fvValue(cur, x) {
        if (x.__fv === "add") { const v = (parseInt(cur, 10) || 0) + x.n; return x.min === undefined ? v : Math.max(x.min, v); }
        const arr = Array.isArray(cur) ? cur.slice() : [];
        if (x.__fv === "union") { x.v.forEach(e => { if (!arr.some(y => canon(y) === canon(e))) arr.push(e); }); return arr; }
        return arr.filter(y => !x.v.some(e => canon(y) === canon(e)));
    }
    // plain maps only (not a Firestore value or any other class instance)
    const isMap = v => { if (!v || typeof v !== "object" || Array.isArray(v) || Fv.is(v)) return false; const p = Object.getPrototypeOf(v); return !p || !p.constructor || p.constructor.name === "Object"; };
    const hasFv = data => isMap(data) && Object.values(data).some(v => Fv.is(v) || hasFv(v));
    // data with every field change worked out against the stored record cur (keys may be dotted paths; maps may nest).
    function resolve(data, cur) {
        if (!hasFv(data)) return data;
        return Object.fromEntries(Object.entries(data).map(([k, v]) => {
            const c = getPath(cur || {}, k);
            return [k, Fv.is(v) ? fvValue(c, v) : hasFv(v) ? resolve(v, isMap(c) ? c : {}) : v];
        }));
    }
    // The same for a Firestore write: field changes become FieldValue transforms.
    function toFs(data, ns) {
        if (!hasFv(data)) return data;
        const F = ns.FieldValue;
        return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Fv.is(v)
            ? (v.__fv === "add" ? F.increment(v.n) : v.__fv === "union" ? F.arrayUnion(...v.v) : F.arrayRemove(...v.v))
            : hasFv(v) ? toFs(v, ns) : v]));
    }

    // B6: split a save into transactions that each pass the rules on their own.
    // Every asset travels with its own paperwork: a new ticket that only it points at (wfRef), and its log lines.
    // A new record that several assets point at goes in the FIRST part, so the later parts can point at it.
    // Everything else that is shared (the loan's new status, a settings list, a summary log line) goes in the LAST part:
    // until that is saved the job still looks unfinished, so pressing the same button again finishes it.
    // Each part stays under Firestore's look-up limits (see CALLS_PER_SAVE); Admin saves skip the per-asset look-ups.
    // "read" ops (records read inside the save, see commitTx) always go in the last part.
    function chunk(ops, size) {
        size = size || 400;
        const trust = trusted();
        const inv = ops.filter(o => o.col === "inventory");
        if (!inv.length) return [ops];
        const refOf = o => { const d = o.data || {}; return d.wfCol && d.wfRef ? d.wfCol + "/" + d.wfRef : ""; };
        const refBy = new Map();                  // "col/id" -> asset ids that point at it
        inv.forEach(o => { const r = refOf(o); if (r) { if (!refBy.has(r)) refBy.set(r, new Set()); refBy.get(r).add(o.id); } });
        const unitOf = new Map(), units = new Map();   // op -> asset id | "head" | "tail"; asset id -> op count
        inv.forEach(o => units.set(o.id, 0));
        ops.forEach(o => {
            let u = "tail";
            const by = o.op === "read" ? null : refBy.get(o.col + "/" + o.id);
            if (o.col === "inventory") u = o.id;
            else if (by && by.size === 1) u = [...by][0];
            else if (by && (o.op === "set" || o.op === "merge")) u = "head";
            else if (o.col === "logs" && o.data && units.has(o.data.assetId) && !by) u = o.data.assetId;
            unitOf.set(o, u);
            if (units.has(u)) units.set(u, units.get(u) + 1);
        });
        // look-ups the rules make for one transaction holding these assets
        const cost = ids => {
            const refs = new Set(); let moves = 0;
            inv.forEach(o => { if (!ids.has(o.id)) return; const r = refOf(o); if (r) refs.add(r); if (o.op !== "set" && o.data && "category" in o.data) moves++; });
            return 1 + refs.size + (trust ? 0 : ids.size + moves);
        };
        const fits = (ids, n) => cost(ids) <= CALLS_PER_SAVE && (trust || ids.size <= UNTRUSTED_PER_BUNDLE) && n <= size;
        if (fits(new Set(units.keys()), ops.length)) return [ops];
        const groups = [];
        let cur = new Set(), n = ops.filter(o => unitOf.get(o) === "head").length;
        units.forEach((k, id) => {
            const next = new Set(cur); next.add(id);
            if (cur.size && !fits(next, n + k)) { groups.push(cur); cur = new Set(); n = 0; next.clear(); next.add(id); }
            cur = next; n += k;
        });
        if (cur.size) groups.push(cur);
        return groups.map((g, i) => ops.filter(o => { const u = unitOf.get(o); return g.has(u) || (u === "head" && i === 0) || (u === "tail" && i === groups.length - 1); }));
    }

    // Kept for callers that split by size first (the demo store); chunk() already caps each part at `size` ops.
    function chunkOps(ops, size) { return chunk(ops, size); }

    // A save stopped part-way: the error says how far it got, and carries the ops still to save (pressing again sends those).
    function partialError(err, saved, rest, done, total) {
        const e = err instanceof Error ? err : new Error(String(err));
        e.partial = { saved, rest, done, total };
        return e;
    }

    // This browser's own saved changes (seq + the full assets written). When invMeta/changes reports them, the app applies
    // them from here instead of reading the same assets back from the database.
    const ownTx = [];
    // Y2: which assets each of those saves put in which bundle (ids only, no data), kept for as long as the change list can
    // still mention the save (it holds at most RECENT_KEEP entries), so a long import's later parts still know its first
    // parts as this browser's own and don't read every new asset back.
    const ownIds = new Map();
    function noteOwn(applied) {
        ownTx.push(applied);
        if (ownTx.length > 30) ownTx.shift();
        ownIds.set(applied.seq, applied.ops.map(b => ({ bid: b.bid, sets: Object.fromEntries(Object.keys(b.sets).map(id => [id, 1])), dels: b.dels })));
        if (ownIds.size > RECENT_KEEP) ownIds.delete(ownIds.keys().next().value);
        wakers.forEach(w => w("own"));       // the change notice can arrive before the save call returns
        return () => { const i = ownTx.indexOf(applied); if (i >= 0) ownTx.splice(i, 1); ownIds.delete(applied.seq); };
    }

    // B11: which bundle holds each asset a save touches, worked out inside the transaction from what the database says
    // now (invMeta/changes, the stored asset and, only if that still leaves a doubt, that category's bundles) rather than
    // from this browser's index alone, which can be behind or simply not have the asset (it then landed in a second
    // bundle and showed twice). Returns Map assetId -> bundle id (null = in no bundle yet). Costs no extra read when
    // the change list shows this browser's copy is current for the asset, which is the usual case.
    // `current` is the commit's Map of stored assets; assets read here are added to it.
    async function locate(t, db, part, m, current) {
        const info = m.bundles || {}, where = new Map();
        const recent = (m.recent || []).filter(e => e.b !== "");
        const upToDate = synced.seq >= 0 && synced.seq <= m.seq && (synced.seq === m.seq || synced.seq >= sinceOf(m));
        const later = upToDate ? recent.filter(e => e.s > synced.seq) : null;
        // This browser's own saves are known asset by asset, bulk ones ("*") included (an import's next part, say).
        const own = new Map([...[...ownIds].map(([s, ops]) => [s, { ops }]), ...ownTx.map(x => [x.seq, x])]);
        const ownOp = (s, id) => own.has(s) ? own.get(s).ops.find(b => id in b.sets) || own.get(s).ops.find(b => b.dels.includes(id)) : null;
        const otherBulk = later ? later.filter(e => e.id === "*" && !own.has(e.s)) : [];
        const sameCat = (stored, bid) => !stored || (stored.category || "General") === info[bid].cat;
        const ask = [];
        [...new Set(part.filter(o => o.col === "inventory").map(o => o.id))].forEach(id => {
            const stored = current.get(id), local = index.get(id);
            if (later) {
                const hits = later.filter(e => e.id === id || (e.id === "*" && ownOp(e.s, id)));
                const last = hits[hits.length - 1];
                if (!last) {
                    // Nothing listed for this asset since this browser's copy, so the copy is right about it (unless someone
                    // else's bulk save, listed as "*", touched the bundle).
                    if (local && info[local] && !otherBulk.some(e => e.b === local) && sameCat(stored, local)) { where.set(id, local); return; }
                    if (!local && !stored && synced.complete && !otherBulk.length) { where.set(id, null); return; }
                } else if (own.has(last.s) && !otherBulk.some(e => e.s > last.s)) {
                    // This browser's own save was the last to touch it: that save says where it put it.
                    const op = ownOp(last.s, id), bid = op && id in op.sets ? op.bid : null;
                    if (!bid || (info[bid] && sameCat(stored, bid))) { where.set(id, bid); return; }
                }
            }
            ask.push(id);
        });
        const bundleDocs = new Map();
        const partsOf = cat => Object.keys(info).filter(b => info[b].cat === (cat || "General"));
        for (const id of ask) {
            // Admins read the stored asset. Others may not read a record that doesn't exist yet (the rules can't see its
            // category), so for them a new or overwritten asset is looked for in the bundles it could be in instead.
            if (!current.has(id) && trusted()) {
                const s = await t.get(db.collection("inventory").doc(id));
                ReadStats.add("inventory", 1); ReadStats.rule();
                current.set(id, s.exists ? s.data() : null);
            }
            let cands;
            if (current.has(id)) {
                const stored = current.get(id);
                if (!stored) { where.set(id, index.get(id) || null); continue; }
                cands = partsOf(stored.category);
                if (cands.length <= 1) { where.set(id, cands[0] || null); continue; }
            } else {
                const op = part.filter(o => o.col === "inventory" && o.id === id).pop();
                cands = [...new Set([index.get(id), ...partsOf(op.data && op.data.category)])].filter(b => b && info[b]);
            }
            // A category split in parts: assets only change part at a rebuild (which empties the list), so the latest
            // listed entry for the asset names its part, unless a bulk save to one of the parts came after it.
            const mine = recent.filter(e => e.id === id && cands.includes(e.b));
            const last = mine[mine.length - 1];
            if (last && !recent.some(e => e.id === "*" && e.s > last.s && cands.includes(e.b))) { where.set(id, last.b); continue; }
            // Still unsure (rare): look in the parts themselves, one read each.
            let found = null;
            for (const b of cands) {
                if (!bundleDocs.has(b)) {
                    const s = await t.get(db.collection("invBundles").doc(b));
                    ReadStats.add("invBundles", 1); ReadStats.rule();
                    bundleDocs.set(b, s.exists ? (s.data().items || {}) : {});
                }
                if (bundleDocs.get(b)[id]) { found = b; break; }
            }
            where.set(id, found);
        }
        return where;
    }

    // Firestore save of ops that touch inventory: the ops + bundle entries + invMeta/changes in one
    // transaction per chunk. ns = firebase.firestore (for FieldPath / FieldValue).
    // onProgress(doneAssets, totalAssets) runs after each transaction (imports show it).
    // Returns { resolved: { assetId: data as written }, built: [ops written by "read" ops] } for the Sheets backup.
    // If a later transaction fails, the error carries .partial (see partialError): the earlier ones stay saved.
    async function commitTx(db, ns, ops, onProgress) {
        const FP = (...p) => new ns.FieldPath(...p);
        const metaRef = db.collection("invMeta").doc("changes");
        const total = ops.filter(o => o.col === "inventory").length;
        const parts = chunk(ops, 400);
        const out = { resolved: {}, built: [] };
        let done = 0;
        for (let p = 0; p < parts.length; p++) {
            const part = parts[p];
            let applied = null, wrote = null;
            try {
                await db.runTransaction(async t => {
                    applied = null; wrote = null;
                    const metaSnap = part.some(o => o.col === "inventory") ? await t.get(metaRef) : null;
                    if (metaSnap) ReadStats.add("invMeta", 1);
                    ReadStats.rule(metaSnap ? 2 : 1);                // the look-up for that read, and for the save at the end
                    const current = new Map();
                    // Updates need the stored asset; deletes only when we don't already know its bundle; field changes (B7) always.
                    const ids = [...new Set(part.filter(o => o.col === "inventory" && (hasFv(o.data)
                        || (metaSnap && metaSnap.exists && (o.op === "update" || o.op === "merge" || (o.op === "delete" && !index.has(o.id)))))).map(o => o.id))];
                    for (const id of ids) {
                        const s = await t.get(db.collection("inventory").doc(id));
                        ReadStats.add("inventory", 1); ReadStats.rule();
                        current.set(id, s.exists ? s.data() : null);
                    }
                    // Records read inside the save: their writes are built from what is stored now.
                    const built = [];
                    for (const o of part.filter(x => x.op === "read")) {
                        const docs = [];
                        for (const [c, id] of o.reads) { const s = await t.get(db.collection(c).doc(id)); ReadStats.add(c, 1); ReadStats.rule(); docs.push(s.exists ? s.data() : null); }
                        built.push(...(o.build(docs) || []));
                    }
                    if (built.some(o => o.col === "inventory" || o.op === "read")) throw new Error("A read-inside-the-save op can't write assets");
                    const writes = [...part.filter(o => o.op !== "read"), ...built]
                        .map(o => o.col === "inventory" && hasFv(o.data) ? { ...o, data: resolve(o.data, current.get(o.id)) } : o);
                    // B11 (reads only, so before any write below): each asset's bundle as the database has it.
                    const where = metaSnap && metaSnap.exists ? await locate(t, db, writes, metaSnap.data(), current) : null;
                    writes.forEach(o => {
                        const ref = db.collection(o.col).doc(o.id);
                        const data = o.col === "inventory" ? o.data : toFs(o.data, ns);
                        if (o.op === "set") t.set(ref, data);
                        else if (o.op === "merge") t.set(ref, data, { merge: true });
                        else if (o.op === "update") t.update(ref, data);
                        else if (o.op === "delete") t.delete(ref);
                    });
                    wrote = { built, inv: writes.filter(o => o.col === "inventory" && o.op !== "delete") };
                    if (!metaSnap || !metaSnap.exists) return;       // no assets, or bundles not built yet: plain save
                    const { bundleOps, meta } = expand(writes, metaSnap.data(), current, where);
                    // (sets hold the resolved values written, never Fv markers)
                    applied = { seq: meta.seq, ops: bundleOps.map(b => ({ bid: b.bid, cat: b.cat, isNew: b.isNew, sets: b.sets, dels: b.dels })) };
                    bundleOps.forEach(b => {
                        const ref = db.collection("invBundles").doc(b.bid);
                        if (b.isNew) { t.set(ref, { cat: b.cat, v: b.v, items: b.sets, last: b.last }); return; }
                        const args = [FP("v"), b.v, FP("last"), b.last];
                        Object.entries(b.sets).forEach(([id, d]) => args.push(FP("items", id), d));
                        b.dels.forEach(id => args.push(FP("items", id), ns.FieldValue.delete()));
                        t.update(ref, ...args);
                    });
                    t.set(metaRef, meta);
                });
            } catch (err) {
                if (p === 0) throw err;
                throw partialError(err, parts.slice(0, p).flat(), parts.slice(p).flat(), done, total);
            }
            if (applied) noteOwn(applied);                       // per saved part, so a save that stops half way still shows what was saved
            if (wrote) { wrote.inv.forEach(o => { if (part.some(x => x.col === "inventory" && x.id === o.id && hasFv(x.data))) out.resolved[o.id] = o.data; }); out.built.push(...wrote.built); }
            done += part.filter(o => o.col === "inventory").length;
            if (onProgress) onProgress(done, total, p + 1, parts.length);
        }
        return out;
    }

    // ---------------------------------------------------------------- browser copy
    // IndexedDB in the real app; memory in demo (demo data resets on reload anyway).
    function makeCache(persist) {
        const mem = new Map();
        const DB = "showbase-bundles", OS = "kv";
        let dbp = null;
        const open = () => dbp || (dbp = new Promise((res, rej) => {
            try {
                const r = indexedDB.open(DB, 1);
                r.onupgradeneeded = () => r.result.createObjectStore(OS);
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error);
            } catch (e) { rej(e); }
        }));
        return {
            async get(key) {
                if (!persist) return mem.has(key) ? clone(mem.get(key)) : null;
                try {
                    const db = await open();
                    return await new Promise((res, rej) => { const q = db.transaction(OS).objectStore(OS).get(key); q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error); });
                } catch (e) { return null; }      // private window / storage blocked: just download
            },
            async put(key, val) {
                if (!persist) { mem.set(key, clone(val)); return; }
                try {
                    const db = await open();
                    await new Promise((res, rej) => { const tx = db.transaction(OS, "readwrite"); tx.objectStore(OS).put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
                } catch (e) { /* ignore */ }
            },
            // Several records in one go (one IndexedDB transaction, so all or nothing).
            async getMany(keys) {
                if (!persist) return keys.map(k => mem.has(k) ? clone(mem.get(k)) : null);
                try {
                    const db = await open();
                    return await new Promise((res, rej) => {
                        const os = db.transaction(OS).objectStore(OS), out = new Array(keys.length).fill(null);
                        let left = keys.length;
                        if (!left) return res(out);
                        keys.forEach((k, i) => { const q = os.get(k); q.onsuccess = () => { out[i] = q.result || null; if (!--left) res(out); }; q.onerror = () => rej(q.error); });
                    });
                } catch (e) { return keys.map(() => null); }
            },
            async putMany(puts, dels) {
                if (!persist) { puts.forEach(([k, v]) => mem.set(k, clone(v))); (dels || []).forEach(k => mem.delete(k)); return; }
                try {
                    const db = await open();
                    await new Promise((res, rej) => {
                        const tx = db.transaction(OS, "readwrite"), os = tx.objectStore(OS);
                        puts.forEach(([k, v]) => os.put(v, k)); (dels || []).forEach(k => os.delete(k));
                        tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
                    });
                } catch (e) { /* ignore: the next open downloads what's missing */ }
            }
        };
    }
    let cache = null;

    // Older, finished records (closed loans, past shows) are fetched when someone asks for them and kept in this browser's
    // copy for 3 hours, so opening them again, or refreshing the page, costs no reads. fetcher() returns the rows.
    const OLD_KEEP_MS = 3 * 3600 * 1000;
    async function cachedList(store, key, fetcher, force) {
        if (!cache) cache = makeCache(store.mode === "cloud");
        const hit = force ? null : await cache.get(key);
        if (hit && hit.rows && Date.now() - hit.at < OLD_KEEP_MS) return { rows: hit.rows, at: hit.at, fromCopy: true };
        const rows = await fetcher();
        const at = Date.now();
        cache.put(key, { at, rows });
        return { rows, at, fromCopy: false };
    }
    // H8: keep a saved list in step after this device changed one of its rows (same time stamp, so it still expires on time).
    async function putCachedList(store, key, at, rows) {
        if (!cache) cache = makeCache(store.mode === "cloud");
        await cache.put(key, { at, rows });
    }
    const stats = { reads: 0, bundleDownloads: 0, assetReads: 0, fromCache: 0, legacy: false, built: false, seq: 0, bundles: 0 };
    // Runs fn over list in groups of GROUP at once (results in list order): side by side, but never a flood on a slow phone.
    const GROUP = 6;
    async function inGroups(list, fn) {
        const out = [];
        for (let i = 0; i < list.length; i += GROUP) out.push(...await Promise.all(list.slice(i, i + GROUP).map(fn)));
        return out;
    }

    // ---------------------------------------------------------------- read path
    // When does this browser catch up on other people's edits (R5)? The shell says whether the page on screen shows stock
    // (setInterest); hidden tabs count as not. Edits this browser saved itself are always applied at once (no reads).
    let interest = true, holds = 0;
    const wakers = new Set();                // one per running watcher: w(reason)
    const nowers = new Set();                // one per running watcher: () => Promise, resolved once it has caught up
    const tabVisible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
    const awake = () => (interest || holds > 0) && tabVisible();
    if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", () => wakers.forEach(w => w("wake")));
    function setInterest(on) {
        on = !!on;
        if (on === interest) return;
        interest = on;
        wakers.forEach(w => w("wake"));
    }
    // A pop-up that shows stock on a page that doesn't (the gear list from Today, say) keeps edits coming while it is
    // open: hold() returns the function that lets go.
    function hold() {
        holds++; wakers.forEach(w => w("wake"));
        let done = false;
        return () => { if (done) return; done = true; holds--; wakers.forEach(w => w("wake")); };
    }
    // Catch up now, whatever page is shown; resolves true once every watcher has (false after `ms`, or with none running).
    // Used before a figure from stock is shown or saved from a page that doesn't list it.
    function catchUp(ms = 8000) {
        if (!nowers.size) return Promise.resolve(false);
        const all = Promise.all([...nowers].map(f => f().catch(() => null))).then(() => true);
        return Promise.race([all, new Promise(r => setTimeout(() => r(false), ms))]);
    }

    // Which fields of an asset differ between a row handed out earlier and the stored data.
    const same = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));
    function changedFields(row, d) {
        const out = [];
        Object.keys(d).forEach(k => { if (!same(row[k], d[k])) out.push(k); });
        Object.keys(row).forEach(k => { if (k !== "id" && !(k in d)) out.push(k); });
        return out;
    }

    // opts: { uid, cats ([] = all), projectKey }. cb(rows, info). Returns an unsubscribe function.
    // If the bundles haven't been built yet, falls back to listening to the whole inventory collection.
    //   On open: the change record (1 read), then what changed since this browser's copy (see the top of this file).
    //   Afterwards: own saves are applied from memory at once. Other people's are fetched CATCHUP_WAIT_MS after the first
    //   notice, all together, while awake(); otherwise when the tab or a stock page is shown again. After IDLE_STOP_MS
    //   not awake, the change record is not listened to at all (no reads per edit) until it is.
    // F2: cb gets a new array each time, but only the rows of changed assets are new objects (others are the same ones as
    // before), and the browser copy is kept per bundle, so a change rewrites only the bundles it touched.
    function watchInventory(store, opts, cb, onErr) {
        if (!cache) cache = makeCache(store.mode === "cloud");
        const cats = opts.cats || [];
        const visible = cat => !cats.length || cats.includes(cat || "General");
        const key = `inv:${opts.projectKey || "demo"}:${opts.uid}:${cats.slice().sort().join("|")}`;
        const metaKey = key + "|m", bundleKey = bid => `${key}|b|${bid}`;
        let st = null;                    // { seq, bundles: { bid: { v, cat, items } } }
        let legacyUnsub = null, stopped = false, queue = Promise.resolve(), saveTimer = null;
        let unsub = null, latest = null, first = true, behind = false, waitTimer = null, idleTimer = null, isLegacy = false, complete = false;
        let rows = null, posOf = new Map(), all = true;                 // rows handed out last, and where each id sits in them
        const touched = new Set(), dirty = new Set(), gone = new Set(); // ids to redraw; bundles to save / to drop from the copy
        let dropOld = false, failed = false;            // failed: an error was reported, so the next emit must reach cb
        let firstReady = null, firstDone = null;          // settles once the first change record after attach is applied
        const fail = err => { failed = true; if (firstDone) { firstDone(); firstDone = null; } if (onErr) onErr(err); };

        const emit = () => {
            const holder = id => { for (const bid in st.bundles) { const d = st.bundles[bid].items[id]; if (d && visible(d.category)) return [bid, d]; } return null; };
            let changed = false;
            if (all || !rows) {
                index.clear(); rows = []; posOf = new Map();
                Object.entries(st.bundles).forEach(([bid, b]) => Object.entries(b.items).forEach(([id, d]) => {
                    if (posOf.has(id) || !visible(d.category)) return;
                    posOf.set(id, rows.length); index.set(id, bid); rows.push({ id, ...d });
                }));
                stampAll++; changed = true;
            } else if (touched.size) {
                const next = rows.slice();
                let cut = false;
                touched.forEach(id => {
                    const hit = holder(id), p = posOf.get(id);
                    if (!hit) {
                        index.delete(id);
                        if (p !== undefined) { next[p] = null; posOf.delete(id); cut = true; stampAll++; changed = true; }
                        return;
                    }
                    const [bid, d] = hit;
                    index.set(id, bid);
                    if (p === undefined) { posOf.set(id, next.length); next.push({ id, ...d }); stampAll++; changed = true; return; }
                    const f = changedFields(next[p], d);
                    if (f.length) { next[p] = { id, ...d }; f.forEach(bump); changed = true; }
                });
                if (cut) { rows = next.filter(Boolean); posOf = new Map(rows.map((r, i) => [r.id, i])); }
                else if (changed) rows = next;
            }
            touched.clear(); all = false;
            synced.seq = st.seq; synced.bids = new Set(Object.keys(st.bundles)); synced.complete = complete;
            stats.bundles = Object.keys(st.bundles).length;
            if (changed || failed) { failed = false; cb(rows, { legacy: false }); }
        };
        // The browser copy: a small record (change number + each bundle's version) and one record per bundle.
        const flush = () => {
            clearTimeout(saveTimer); saveTimer = null;
            if (!st || (!dirty.size && !gone.size && !dropOld)) return;
            const puts = [[metaKey, { fmt: 2, seq: st.seq, bids: Object.fromEntries(Object.entries(st.bundles).map(([b, x]) => [b, x.v])) }]];
            dirty.forEach(bid => { const b = st.bundles[bid]; if (b) puts.push([bundleKey(bid), { v: b.v, cat: b.cat, items: { ...b.items } }]); });
            const dels = [...gone].filter(bid => !st.bundles[bid]).map(bundleKey);
            if (dropOld) dels.push(key);
            dirty.clear(); gone.clear(); dropOld = false;
            cache.putMany(puts, dels);
        };
        const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 800); };
        async function load() {
            try {
                const m = await cache.get(metaKey);
                if (m && m.fmt === 2 && m.bids) {
                    const bids = Object.keys(m.bids), recs = await cache.getMany(bids.map(bundleKey)), bundles = {};
                    bids.forEach((bid, i) => { const r = recs[i]; if (r && r.items && r.v === m.bids[bid]) bundles[bid] = r; });
                    return { seq: m.seq, bundles };       // a bundle missing here is simply downloaded
                }
                // v5.19 and before kept the whole copy in one record: convert it once, here (no database reads), then drop it.
                const old = await cache.get(key);
                if (old && typeof old.seq === "number" && old.bundles && typeof old.bundles === "object") {
                    const bundles = {};
                    Object.entries(old.bundles).forEach(([bid, b]) => { if (b && b.items && typeof b.items === "object") { bundles[bid] = { v: b.v, cat: b.cat, items: b.items }; dirty.add(bid); } });
                    dropOld = true;
                    return { seq: old.seq, bundles };
                }
            } catch (e) { console.warn("bundles: this browser's copy couldn't be read, downloading instead", e); }
            dirty.clear(); dropOld = false;
            return { seq: -1, bundles: {} };
        }
        const restart = () => { Object.keys(st.bundles).forEach(bid => gone.add(bid)); st = { seq: -1, bundles: {} }; all = true; };
        const stopLegacy = () => { if (legacyUnsub) { try { legacyUnsub(); } catch (e) { /* ignore */ } legacyUnsub = null; } };

        // mode "now": fetch whatever is needed. "quick": only what costs nothing (own saves); the rest waits (catchUp).
        async function apply(meta, mode) {
            if (stopped) return;
            if (!meta) {                      // not built yet: old behaviour
                stats.legacy = true; stats.built = false; isLegacy = true;
                if (!legacyUnsub) legacyUnsub = store.watchCol("inventory", cats.length ? { where: [["category", "in", cats.slice(0, 30)]] } : {},
                    rows => { index.clear(); stampAll++; cb(rows, { legacy: true }); }, fail);
                return;
            }
            stopLegacy();
            if (isLegacy) { isLegacy = false; all = true; }
            stats.legacy = false; stats.built = true; stats.seq = meta.seq;
            if (!st) st = await load();
            if (stopped) return;
            if (st.seq > meta.seq) restart();                              // database was reset
            const recent = (meta.recent || []).filter(e => e.b !== "");   // (without the marker)
            const covered = st.seq >= 0 && (meta.seq === st.seq || st.seq >= sinceOf(meta));
            const want = Object.entries(meta.bundles || {}).filter(([, b]) => visible(b.cat));
            const wanted = new Set(want.map(([bid]) => bid));
            const newer = covered ? recent.filter(e => e.s > st.seq) : [];
            // Changes this browser saved itself are applied from memory (bulk ones and a bundle one of them created too);
            // only other people's changes are read back.
            const own = new Map(ownTx.map(x => [x.seq, x]));
            const isOwn = e => own.has(e.s);
            const foreign = newer.filter(e => !isOwn(e));
            [...new Set(newer.filter(isOwn).map(e => e.s))].sort((a, b) => a - b).forEach(s => own.get(s).ops.forEach(b => {
                let tgt = st.bundles[b.bid];
                if (!tgt && b.isNew && wanted.has(b.bid)) tgt = st.bundles[b.bid] = { v: -1, cat: b.cat, items: {} };
                if (!tgt) return;
                Object.entries(b.sets).forEach(([id, d]) => { tgt.items[id] = d; touched.add(id); });
                b.dels.forEach(id => { delete tgt.items[id]; touched.add(id); });
                dirty.add(b.bid);
            }));

            const download = [], patchable = [];
            let fromCache = 0;
            want.forEach(([bid, b]) => {
                const have = st.bundles[bid];
                if (have && have.v === b.v) { fromCache++; return; }
                const here = newer.filter(e => e.b === bid), mine = foreign.filter(e => e.b === bid);
                if (!have || !covered || !here.length || mine.some(e => e.id === "*") || downloadCheaper(new Set(mine.map(e => e.id)).size, b)) download.push(bid);
                else patchable.push(bid);
            });
            // Assets to re-read, each with the bundle of its latest entry (an asset can move between bundles).
            const patchIds = new Map();
            foreign.forEach(e => { if (e.id !== "*" && (patchable.includes(e.b) || download.includes(e.b))) patchIds.set(e.id, e.b); });
            const toRead = [...patchIds].filter(([, bid]) => !download.includes(bid));
            if (mode === "quick" && (download.length || toRead.length)) {
                // Someone else's change: show own saves now, fetch the rest together in a moment.
                behind = true;
                if (touched.size) { emit(); save(); }
                if (!waitTimer) waitTimer = setTimeout(() => { waitTimer = null; catchUp(); }, CATCHUP_WAIT_MS);
                return;
            }
            stats.fromCache += fromCache;
            patchable.forEach(bid => { st.bundles[bid].v = meta.bundles[bid].v; dirty.add(bid); });
            download.forEach(bid => { if (st.bundles[bid]) Object.keys(st.bundles[bid].items).forEach(id => touched.add(id)); });
            patchIds.forEach((bid, id) => { touched.add(id); dirty.add(bid); Object.entries(st.bundles).forEach(([b, x]) => { if (x.items[id]) dirty.add(b); }); });

            // Downloads and catch-up reads go out a few at a time side by side (F7), not one after another.
            const bundleDocs = await inGroups(download, bid => store.getDoc("invBundles", bid).catch(() => null));
            download.forEach((bid, i) => {
                const doc = bundleDocs[i];
                stats.reads++; stats.bundleDownloads++;
                // W2: keep the version the change record lists, not the record's own v (anyone can write junk there, and
                // a record one save newer is then simply patched again on the next notice).
                const mv = meta.bundles[bid] && meta.bundles[bid].v;
                if (doc) st.bundles[bid] = { v: mv !== undefined ? mv : doc.v, cat: doc.cat, items: doc.items || {} };
                else delete st.bundles[bid];
            });
            const reread = [];
            for (const [id, bid] of patchIds) {
                // Drop the asset from every other bundle; the bundle it now lives in gets the fresh copy.
                Object.entries(st.bundles).forEach(([b, x]) => { if (b !== bid) delete x.items[id]; });
                if (!download.includes(bid)) reread.push([id, bid]);   // a downloaded bundle is already fresh
            }
            const assetDocs = await inGroups(reread, ([id]) => store.getDoc("inventory", id).catch(() => null));
            reread.forEach(([id, bid], i) => {
                const doc = assetDocs[i];
                stats.reads++; stats.assetReads++;
                if (st.bundles[bid]) delete st.bundles[bid].items[id];
                if (doc && visible(doc.category) && st.bundles[bid]) { const { id: _, ...data } = doc; st.bundles[bid].items[id] = data; }
            });
            if (stopped) return;
            download.forEach(bid => { if (st.bundles[bid]) { dirty.add(bid); Object.keys(st.bundles[bid].items).forEach(id => touched.add(id)); } else gone.add(bid); });
            Object.keys(st.bundles).forEach(bid => {
                if (wanted.has(bid)) return;
                Object.keys(st.bundles[bid].items).forEach(id => touched.add(id));
                delete st.bundles[bid]; gone.add(bid);
            });
            st.seq = meta.seq; behind = false;
            complete = want.every(([bid]) => st.bundles[bid]);
            emit(); save();
        }

        const run = (meta, mode) => { queue = queue.then(() => apply(meta, mode)).catch(err => { console.error("bundles", err); fail(err); }); };
        const catchUp = () => { if (!stopped && behind && awake()) { clearTimeout(waitTimer); waitTimer = null; run(latest, "now"); } };
        const attach = () => {
            first = true;
            firstReady = new Promise(r => { firstDone = r; });
            unsub = store.watchDoc("invMeta", "changes", (meta, fromCache) => {
                if (stopped) return;
                // Y1: "doesn't exist" from this browser's memory only (offline, re-listening after the idle stop) says
                // nothing about the database: keep what is shown and wait for the server, never start the whole-list listener.
                if (!meta && fromCache) { if (firstDone) { const r = firstDone; firstDone = null; queue.then(r, r); } return; }
                if (meta) stats.reads++;      // the invMeta/changes read itself
                latest = meta;
                run(meta, first ? "now" : "quick");
                if (first && firstDone) { const r = firstDone; firstDone = null; queue.then(r, r); }
                first = false;
            }, fail);
        };
        const detach = () => { if (unsub) { try { unsub(); } catch (e) { /* ignore */ } unsub = null; } };
        const wake = reason => {
            if (stopped) return;
            if (reason === "own") { if (behind && latest) run(latest, "quick"); return; }
            if (awake()) {
                clearTimeout(idleTimer); idleTimer = null;
                if (!unsub) attach(); else catchUp();
            } else if (!idleTimer && unsub) {
                idleTimer = setTimeout(() => { idleTimer = null; if (!stopped && !awake() && !isLegacy) detach(); }, IDLE_STOP_MS);
            }
        };
        // Bundles.catchUp(): listen again if stopped, fetch what is pending, and settle once applied.
        const now = () => {
            if (stopped) return Promise.resolve();
            if (!unsub) { attach(); wake("check"); return firstReady; }
            if (first) return firstReady;
            if (behind && latest) { clearTimeout(waitTimer); waitTimer = null; run(latest, "now"); }
            return queue;
        };
        wakers.add(wake); nowers.add(now);
        attach();
        wake("start");
        return () => {
            stopped = true; wakers.delete(wake); nowers.delete(now); stopLegacy(); detach();
            if (firstDone) { firstDone(); firstDone = null; }
            clearTimeout(waitTimer); clearTimeout(idleTimer); flush();
            // The next person to sign in on this tab starts from the browser copy, not from this session's memory.
            synced.seq = -1; ownTx.length = 0; ownIds.clear();
            stampAll++;                       // Y3: pick lists built from this person's stock are not reused for the next one
        };
    }

    // ---------------------------------------------------------------- availability month bundles
    const SKEW_MS = 10 * 60 * 1000;     // allow for clocks that are a few minutes off
    const REFRESH_AFTER = 30;           // changed docs since the copy was saved -> save a fresh copy
    const MAX_AGE_MS = 24 * 3600 * 1000;

    // One saved copy of a whole list + only the docs changed since it was saved (availability months, people).
    // spec: { copyCol, copyId, liveCol, where: [...], canWrite, extra: {...fields stored with the copy} }
    // The copy record is watched, so when someone saves a fresh copy (or an Admin removes a deleted person
    // from it) every open app picks that up for 1 read. cb(rows). Returns an unsubscribe function.
    function watchCopy(store, spec, cb, onErr) {
        const where = spec.where || [];
        let stopped = false, inner = null, innerSince = null, base = {}, changed = [], wrote = false, fullMode = false;
        const stopInner = () => { if (inner) { try { inner(); } catch (e) { /* ignore */ } inner = null; } };
        const merged = () => {
            const all = { ...base };
            changed.forEach(r => { const { id, ...d } = r; all[id] = d; });
            return Object.entries(all).map(([id, d]) => ({ id, ...d }));
        };
        const saveCopy = rows => {
            if (!spec.canWrite || wrote || stopped) return;
            const map = Object.fromEntries(rows.map(r => { const { id, ...d } = r; return [id, d]; }));
            // mark = when the copy was taken. Docs saved since then (less a 10-minute allowance for clocks
            // that are a little off) are read on top of it.
            const now = new Date().toISOString();
            const data = { ...(spec.extra || {}), rows: map, mark: now, builtAt: now, n: rows.length };
            if (bytes(data) > MAX_BYTES) return;      // too big for one record: keep reading the live list
            wrote = true;
            store.commitPlain([{ op: "set", col: spec.copyCol, id: spec.copyId, data }])
                .catch(err => console.warn(`Couldn't save the ${spec.copyCol} copy:`, err));
        };
        const full = () => {
            if (fullMode || stopped) return;
            fullMode = true; stopInner();
            // Save only what the server confirmed: a first answer from this browser's own memory can hold just a few profiles.
            inner = store.watchCol(spec.liveCol, where.length ? { where } : {}, (rows, fromCache) => { cb(rows); if (!fromCache) saveCopy(rows); }, onErr);
        };
        const outer = store.watchDoc(spec.copyCol, spec.copyId, (copy, fromCache) => {
            if (!copy && fromCache) return;       // Y1: not held in memory (offline) is not "no copy": wait for the server
            if (stopped || fullMode) return;
            // K3: a copy stamped in the future (saved by a device whose clock runs fast) is not fresh: its mark would hide
            // every change made until that time, so the live list is read (and a copy with a sane stamp saved).
            const ahead = t => !(Date.parse(t) <= Date.now() + SKEW_MS);
            const fresh = copy && copy.builtAt && (Date.now() - Date.parse(copy.builtAt) < MAX_AGE_MS) && (!spec.validFrom || copy.builtAt >= spec.validFrom)
                && !ahead(copy.builtAt) && !(copy.mark && ahead(copy.mark));
            if (!fresh) return full();
            base = copy.rows || {};
            const since = copy.mark ? new Date(Date.parse(copy.mark) - SKEW_MS).toISOString() : "";
            if (since === innerSince && inner) return cb(merged());
            stopInner(); innerSince = since; changed = [];
            let first = true;
            inner = store.watchCol(spec.liveCol, { where: [...where, ["updatedAt", ">", since]] }, (rows, fromCache) => {
                changed = rows;
                const all = merged();
                cb(all);
                if (fromCache) return;            // save a fresh copy only from what the server confirmed
                if (first && rows.length > REFRESH_AFTER) saveCopy(all);
                first = false;
            }, onErr);
        }, () => { if (!stopped) full(); });
        return () => { stopped = true; stopInner(); try { outer(); } catch (e) { /* ignore */ } };
    }

    // Team availability grid for one month. opts: { canWrite }.
    function watchAvailMonth(store, month, opts, cb, onErr) {
        return watchCopy(store, { copyCol: "availMonths", copyId: month, liveCol: "avail", where: [["month", "==", month]],
            canWrite: opts.canWrite, extra: { month } }, cb, onErr);
    }

    return {
        MAX_ASSETS, OLD_KEEP_MS, ownTx, cachedList, putCachedList, build, expand, chunk, chunkOps, commitTx, Fv, resolve, hasFv, toFs, partialError, index, stats, watchInventory, watchAvailMonth, watchCopy,
        noteOwn, setInterest, hold, catchUp, stamp, sinceOf, interested: () => interest, following: () => awake(),
        setTrusted(fn) { trusted = fn; },
        // Tests only: shorter waits.
        tune(o) { if (o.waitMs !== undefined) CATCHUP_WAIT_MS = o.waitMs; if (o.idleMs !== undefined) IDLE_STOP_MS = o.idleMs; },
        resetCache() { cache = null; }
    };
})();
