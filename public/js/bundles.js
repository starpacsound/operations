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
//     - anything else (new device, long gap, bulk import) downloads that bundle (1 read each)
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
// est (R9): reads Firebase also bills that never reach this browser, as rough estimates:
//   rules  - the security rules look up the caller's profile (me() in firestore.rules) about once per listener
//            started, per one-off read and per save
//   guides / sheetImport - what the Guides and Sheet import scripts read to check who is asking (about 1 per call)
//   backup / shows - what the backup and Shows Sheet scripts read for the changes this device sends them (counted
//            where those calls are made, when they count; otherwise not shown)
const ReadStats = {
    by: {},
    est: { rules: 0, guides: 0, sheetImport: 0, backup: 0, shows: 0 },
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
    const PATCH_LIMIT = 40;           // patching more assets than this costs more than re-downloading
    // B6: for non-Admins the bundle rule looks up every asset it is given, plus the profile look-up every rule makes.
    // Firestore allows 10 look-ups per write and 20 per transaction. H15: keep one look-up of margin per write and two per
    // transaction (in case Firestore counts exists() and get() of the profile apart), so 8 assets per save: 9 and 18 at most.
    // v7.3.4: the rules now also look at every group a save changes (at most 5), so a save holds 4 assets, or fewer when some change category.
    const CALLS_PER_SAVE = 18;
    // The rules may also work out 1,000 things per save at most. Each asset, each change of category and each further group costs a share, and the
    // first save after a rebuild a little more: together at most 4 (tried on the emulator: 5 assets in 2 groups are too many then).
    const weight = (assets, moves, groups) => assets + moves + Math.max(0, groups - 1), WEIGHT_PER_SAVE = 4;
    const ASK_ASSETS = 10;            // B11: an Admin save reads at most this many assets to find their bundles (see locate)

    const clone = o => JSON.parse(JSON.stringify(o));
    // as stored: Chinese or accented text takes 2 to 4 bytes a letter, so letters can't be counted instead (Codex 28)
    const utf8 = typeof TextEncoder === "function" ? new TextEncoder() : { encode: s => ({ length: unescape(encodeURIComponent(s)).length }) };
    const bytes = o => { try { return utf8.encode(JSON.stringify(o)).length; } catch (e) { return 0; } };
    const slug = s => String(s || "General").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "general";
    const partOf = bid => parseInt(String(bid).split("-").pop(), 10) || 1;

    // ---------------------------------------------------------------- index (which bundle holds which asset)
    // Filled by the inventory watcher; the save path uses it to find an asset's current bundle.
    const index = new Map();
    // v7.3: a phone or laptop with a wrong clock. off = how far it is from the site's own clock (shell.js asks once at opening, no database read);
    // the times saved with bookings, copies and the log are put right by it.
    const clock = { off: 0, sure: false, ms: () => Date.now() + clock.off, iso: () => new Date(clock.ms()).toISOString() };
    const timing = { away: 60 * 1000, resume: 4000, retry: 30 * 1000, gather: 5000, busy: 20 * 1000 };   // v7.2: see watchInventory (the checks shorten them)
    let interest = true, resume = null;   // R5 (change 6): see watchInventory / setInterest
    let trusted = () => false;        // the app sets this to isAdmin()
    // What the index above stands for: the change number it is up to date with, the bundles it holds, and whether those
    // are all the bundles this person can see. The save path uses it to know when the index can be trusted (B11).
    const synced = { seq: -1, bids: new Set(), complete: false };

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
    // tag (v7.3.2): a rebuild writes its groups under other names than the ones in use ("mics-b-1" beside "mics-1"), see buildBundles.
    function build(assets, prevSeq, tag) {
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
                    const bid = `${base}${tag ? "-" + tag : ""}-${part}`;
                    cur = bundles[bid] = { cat, v: seq, items: {}, last: [], n: 0, sz: 0, bid };
                }
                cur.items[id] = data; cur.n++; cur.sz += sz;
            });
        });
        Object.values(bundles).forEach(b => { info[b.bid] = { cat: b.cat, v: seq, n: b.n, sz: b.sz }; delete b.n; delete b.sz; delete b.bid; });
        return { bundles, meta: { seq, bundles: info, recent: [], updatedAt: new Date().toISOString() } };
    }

    // v7.3.5: stock changed while a rebuild was reading. Which assets? The change record lists every save since `seq`: => their ids, or null when it
    // can't tell (one save changed very many at once, or the list doesn't reach back that far).
    function changedSince(meta, seq) {
        if (!meta || meta.seq === seq) return [];
        if (meta.seq < seq || sinceOf(meta) > seq) return null;
        const list = (meta.recent || []).filter(e => e && e.s > seq && e.b !== "");
        return list.some(e => e.id === "*") ? null : [...new Set(list.map(e => e.id))];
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

        const added = [];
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
        return { bundleOps, meta: { seq, bundles: info, recent: trimRecent(meta, added, seq), updatedAt: new Date().toISOString(), touched: bundleOps.map(b => b.bid) } };
    }
    // v7.3.4: a damaged line in the change record (nothing, or no category or version) must not stop the stock for everyone. sound = the record
    // without such lines; bad = their names, so what is on screen of them stays and nothing is thrown away.
    function readMeta(meta) {
        if (!meta) return { sound: meta, bad: [], broken: false };
        const isObj = x => !!x && typeof x === "object" && !Array.isArray(x), all = isObj(meta.bundles) ? meta.bundles : {}, list = Array.isArray(meta.recent) ? meta.recent : [];
        const ok = b => isObj(b) && typeof b.cat === "string" && typeof b.v === "number", okE = e => isObj(e) && typeof e.s === "number" && typeof e.b === "string" && typeof e.id === "string";
        const bad = Object.keys(all).filter(k => !ok(all[k])), recent = list.filter(okE), broken = bad.length > 0 || recent.length !== list.length || !isObj(meta.bundles) || !Array.isArray(meta.recent);
        return broken ? { sound: { ...meta, seq: +meta.seq || 0, bundles: Object.fromEntries(Object.entries(all).filter(([, b]) => ok(b))), recent }, bad, broken } : { sound: meta, bad, broken };
    }
    const DAMAGED = "The stock list on the server is damaged, so nothing was saved. An Admin can repair it: Settings › Inventory bundles › Rebuild. No asset is lost.";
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

    // B6: split a save into transactions that each pass the rules on their own.
    // Every asset travels with its own paperwork: a new ticket that only it points at (wfRef), and its log lines.
    // A new record that several assets point at goes in the FIRST part, so the later parts can point at it.
    // Everything else that is shared (the loan's new status, a settings list, a summary log line) goes in the LAST part:
    // until that is saved the job still looks unfinished, so pressing the same button again finishes it.
    // Each part stays under Firestore's look-up limits (see CALLS_PER_SAVE); Admin saves skip the per-asset look-ups.
    // (A save with assets never holds a read step in this version, see store.js; one would go in the last part.)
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
        // Look-ups the rules make for one transaction holding a group of assets: 1 (profile) + one per record pointed at,
        // + for non-Admins one per asset and one more per category move. Counted as the group grows (an import of 20,000
        // assets must not be re-counted for every asset added).
        const refsOf = new Map(), movesOf = new Map();
        inv.forEach(o => {
            const r = refOf(o);
            if (!refsOf.has(o.id)) { refsOf.set(o.id, new Set()); movesOf.set(o.id, 0); }
            if (r) refsOf.get(o.id).add(r);
            if (o.op !== "set" && o.data && "category" in o.data) movesOf.set(o.id, movesOf.get(o.id) + 1);
        });
        // the groups an asset's save touches: the one it is in, and the one it goes to
        const touches = new Map();
        if (!trust) inv.forEach(o => {
            if (!touches.has(o.id)) touches.set(o.id, new Set(index.has(o.id) ? [index.get(o.id)] : index.size && o.op !== "set" ? ["?" + o.id] : []));
            if (o.data && "category" in o.data) touches.get(o.id).add("to " + (o.data.category || "General"));
        });
        const groupsWith = (g, id) => { const x = new Set(g.groups); (touches.get(id) || []).forEach(b => x.add(b)); return x.size; };
        const group = () => ({ ids: new Set(), refs: new Set(), groups: new Set(), moves: 0, n: 0 });
        const costWith = (g, id) => {
            let refs = g.refs.size;
            refsOf.get(id).forEach(r => { if (!g.refs.has(r)) refs++; });
            return 1 + refs + (trust ? 0 : 2 * (g.ids.size + 1 + g.moves + movesOf.get(id)));
        };
        const fitsWith = (g, id, k) => costWith(g, id) <= CALLS_PER_SAVE && (trust || weight(g.ids.size + 1, g.moves + movesOf.get(id), groupsWith(g, id)) <= WEIGHT_PER_SAVE) && g.n + k <= size;
        const addTo = (g, id, k) => { g.ids.add(id); refsOf.get(id).forEach(r => g.refs.add(r)); (touches.get(id) || []).forEach(b => g.groups.add(b)); g.moves += movesOf.get(id); g.n += k; };
        const whole = group();
        units.forEach((k, id) => addTo(whole, id, k));
        if (1 + whole.refs.size + (trust ? 0 : 2 * (whole.ids.size + whole.moves)) <= CALLS_PER_SAVE && (trust || weight(whole.ids.size, whole.moves, whole.groups.size) <= WEIGHT_PER_SAVE) && ops.length <= size) return [ops];
        const groups = [];
        let cur = group();
        cur.n = ops.filter(o => unitOf.get(o) === "head").length;
        units.forEach((k, id) => {
            if (cur.ids.size && !fitsWith(cur, id, k)) { groups.push(cur.ids); cur = group(); }
            addTo(cur, id, k);
        });
        if (cur.ids.size) groups.push(cur.ids);
        const at = new Map();
        groups.forEach((g, i) => g.forEach(id => at.set(id, i)));
        const parts = groups.map(() => []);
        ops.forEach(o => { const u = unitOf.get(o); parts[u === "head" ? 0 : u === "tail" ? groups.length - 1 : at.get(u)].push(o); });
        return parts;
    }

    // Kept for callers that split by size first (the demo store); chunk() already caps each part at `size` ops.
    function chunkOps(ops, size) { return chunk(ops, size); }

    // B6: a save stopped part-way: the error says how far it got, and carries the ops still to save (pressing again sends those).
    const asError = e => e && typeof e === "object" && "message" in e ? e : new Error(String(e));
    function partialError(err, saved, rest, done, total) {
        const e = asError(err);
        e.partial = { saved, rest, done, total };
        return e;
    }

    // This browser's own saved changes (seq + the full assets written). When invMeta/changes reports them, the app applies
    // them from here instead of reading the same assets back from the database.
    const ownTx = [];
    let hurry = null;                 // the notice of an own save can come in before the save's own answer: then it is not held back any longer
    // Y2: which assets each of those saves put in which bundle (ids only, no data), kept for as long as the change list can
    // still mention the save (it holds at most RECENT_KEEP entries), so a long import's later parts still know its first
    // parts as this browser's own and don't read every new asset back.
    const ownIds = new Map();
    function noteOwn(applied) {
        ownTx.push(applied);
        if (ownTx.length > 30) ownTx.shift();
        if (hurry) hurry();
        ownIds.set(applied.seq, applied.ops.map(b => ({ bid: b.bid, sets: Object.fromEntries(Object.keys(b.sets).map(id => [id, 1])), dels: b.dels })));
        if (ownIds.size > RECENT_KEEP) ownIds.delete(ownIds.keys().next().value);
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
        // Admins read the stored asset when only a few are in doubt (exact, 1 read each). Others may not read a record that
        // doesn't exist yet (the rules can't see its category), and a big save (an import while this browser's stock is
        // not caught up) must not cost a read per asset, so then a new or overwritten asset is looked for in the bundles it
        // could be in instead (one read per bundle).
        const readAssets = trusted() && ask.filter(id => !current.has(id)).length <= ASK_ASSETS;
        for (const id of ask) {
            if (!current.has(id) && readAssets) {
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

    // ---------------------------------------------------------------- did it arrive? (v7.3.5)
    // A save can reach the database while its answer gets lost. Then nobody knows, and doing it again may do it twice. So a save leaves
    // something it can be recognised by (probes): a new record it made, its own line in a list's history (once), or its time stamp.
    // seen(probe, record) => true (it is there), false (it is not), null (can't tell).
    const lost = e => !!e && /^(firestore\/)?(unavailable|deadline-exceeded|internal|unknown|cancelled)$/.test(String(e.code || ""));
    const newIds = new Set();
    const fresh = id => { newIds.add(id); if (newIds.size > 60000) newIds.delete(newIds.values().next().value); return id; };
    const isFresh = id => newIds.has(id);
    const PROBE_OFF = ["logs", "alerts", "invBundles", "invMeta"];       // not everyone may read these
    function probesOf(ops) {
        const out = [];
        ops.forEach(o => { if (o.once) out.push(o.once); });
        const made = ops.find(o => o.op === "set" && newIds.has(o.id) && !PROBE_OFF.includes(o.col));
        if (made) out.push({ col: made.col, id: made.id, made: 1 });
        const gone = ops.find(o => o.op === "delete" && !PROBE_OFF.includes(o.col) && !["checkTicks", "venueCards", "auditLines"].includes(o.col));     // (those may never have existed)
        if (gone) out.push({ col: gone.col, id: gone.id, gone: 1 });
        const timed = ops.filter(o => o.op !== "delete" && o.op !== "read" && !PROBE_OFF.includes(o.col) && o.data && typeof o.data.updatedAt === "string" && o.data.updatedBy);
        timed.slice(0, 2).forEach(o => out.push({ col: o.col, id: o.id, at: o.data.updatedAt, by: o.data.updatedBy }));
        return out;
    }
    function seen(p, d) {
        if (p.made) return !!d;
        if (p.gone) return !d;
        if (!d) return p.first ? false : null;      // (first: a list this save would have made)
        if (p.hist) return (Array.isArray(d.history) ? d.history : []).some(h => h && h.at === p.hist && h.by === p.by);
        return d.updatedAt === p.at && d.updatedBy === p.by ? true : String(d.updatedAt || "") < p.at ? false : null;
    }
    // get(col, id) must be the database's own answer, never this browser's memory
    // => true, false, null (looked, but can't tell) or "offline" (no answer to the question either)
    async function arrived(probes, get, pause) {
        for (let i = 0; i < 2; i++) {
            if (i) await new Promise(r => setTimeout(r, pause === undefined ? 1500 : pause));
            let off = false;
            for (const p of probes) {
                try { const r = seen(p, await get(p.col, p.id)); if (r !== null) return r; }
                catch (e) { if (lost(e)) { off = true; break; } if (denied(e) && p.made) return false; }
            }
            if (!off) return null;
        }
        return "offline";
    }
    // A record this person just made is one they may read; the database refuses to show it only while it isn't there.
    const denied = e => !!e && /^(firestore\/)?permission-denied$/.test(String(e.code || ""));
    // After a failed save: true = it is there after all; otherwise the error is thrown, marked .unsure when nobody can tell.
    // (of = how many parts the whole save has, n = how many ops this part has)
    async function orThrow(err, probes, get, n, of, built) {
        if (!lost(err) || !probes) throw err;
        const r = await arrived(probes, get);
        if (r === true) return true;
        if (r !== false) { try { err.unsure = { probes, n: n || 0, of: of || 1, built: built || [] }; } catch (e) { /* a frozen error: the plain message */ } }
        throw err;
    }
    const serverGet = db => async (col, id) => { const s = await db.collection(col).doc(id).get({ source: "server" }); ReadStats.add(col, 1); return s.exists ? s.data() : null; };
    // inside a transaction that runs again: was the first run saved after all?
    async function ranBefore(t, db, probes) {
        for (const p of probes || []) {
            try { const s = await t.get(db.collection(p.col).doc(p.id)); ReadStats.add(p.col, 1); const r = seen(p, s.exists ? s.data() : null); if (r !== null) return r; }
            catch (e) { if (!denied(e)) throw e; if (p.made) return false; }
        }
        return false;
    }

    // Firestore save of ops that touch inventory: the ops + bundle entries + invMeta/changes in one
    // transaction per part (chunk). ns = firebase.firestore (for FieldPath / FieldValue).
    // onProgress(doneAssets, totalAssets, part, parts) runs after each transaction (imports show it).
    // B6: if a later transaction fails, the error carries .partial (see partialError): the earlier ones stay saved, whole.
    // v7.3: an op may say what its record must still hold ({ must: { condition: "Available" }, mustSay: "SM58 #3" }): checked on
    // the stored record inside the save, so nothing is saved when someone else was a moment faster (two people lending the
    // same unit). A save in several parts checks them all in its first part.
    function checkMust(ops, storedOf) {
        // a list of values = any of them; a field that isn't there counts as empty
        const txt = v => v === undefined || v === null ? "" : String(v);
        const gone = ops.filter(o => o.must).filter(o => { const d = storedOf(o); return !d || Object.entries(o.must).some(([k, v]) => !(Array.isArray(v) ? v : [v]).some(x => txt(x) === txt(d[k]))); });
        if (gone.length) throw Object.assign(new Error(`${[...new Set(gone.map(o => o.mustSay || "It"))].join(", ")} ${gone.length === 1 ? "was" : "were"} changed by someone else a moment ago, so nothing was saved. Close this and check again.`), { code: "changed-meanwhile" });
    }
    // v7.3.2 (R3): stock counts and conditions are worked out on the asset as stored when the save lands: "2 fewer faulty", "back from
    // this loan". Such an op carries make(stored) => the fields to write, or null to leave the asset alone; its data is only what the
    // screen expected. made() returns the ops as they will be written.
    // Two steps for the same asset in one save (two loans of the same item received together) each start from what the one before left.
    const made = (part, storedOf) => {
        const soFar = new Map();
        return part.flatMap(o => {
            if (!o.make) return [o];
            const cur = soFar.get(o.id) || storedOf(o.id), { make, ...rest } = o;
            if (!cur && o.op === "delete") return [];
            if (!cur) throw new Error("This asset is not in the inventory any more. Nothing was saved.");
            const data = make({ id: o.id, ...clone(cur) });
            if (o.op === "delete") return data ? [rest] : [];
            if (data) soFar.set(o.id, { ...cur, ...clone(data) });
            return data ? [{ ...rest, data }] : [];
        });
    };
    // Returns { made } (the ops worked out inside the save, as written) for the Sheets backup.
    async function commitTx(db, ns, ops, onProgress) {
        const FP = (...p) => new ns.FieldPath(...p);
        const metaRef = db.collection("invMeta").doc("changes");
        const total = ops.filter(o => o.col === "inventory").length;
        const parts = chunk(ops, 400);
        let done = 0, all = [];
        for (let p = 0; p < parts.length; p++) {
            let applied = null, built = [], sent = null;
            // v7.3.7: when somebody else saves stock in the same instant, the database judges a non-Admin's save against their newer list of
            // changes before it notices the clash, and answers "not allowed". The save is then worked out again from the newer records, a few
            // times with a short pause; a real refusal is refused each time and reported as before. (As commitReadTx in store.js does.)
            const attempt = async () => {
                for (let tries = 1; ; tries++) {
                    try { return await run(); }
                    catch (err) {
                        if (tries > 3 || !sent || !denied(err)) throw err;
                        sent = null;
                        await new Promise(r => setTimeout(r, tries * (150 + Math.random() * 300)));
                    }
                }
            };
            const run = async () => db.runTransaction(async t => {
                    // The connection to the database runs a save again by itself when no answer came: not when the first one is there (v7.3.5)
                    if (sent && await ranBefore(t, db, sent.probes)) { applied = sent.applied; built = sent.built; return; }
                    applied = null; sent = null;
                    let part = parts[p];
                    const metaSnap = await t.get(metaRef), metaNow = readMeta(metaSnap.exists ? metaSnap.data() : null);
                    if (metaNow.broken && part.some(o => o.col === "inventory")) throw new Error(DAMAGED);
                    ReadStats.add("invMeta", 1); ReadStats.rule(2);      // R9: this read, and the save at the end
                    const current = new Map();
                    const must = (p === 0 ? ops : part).filter(o => o.must), held = new Map();
                    for (const o of must) {
                        const s = await t.get(db.collection(o.col).doc(o.id));
                        ReadStats.add(o.col, 1); ReadStats.rule();
                        held.set(o, s.exists ? s.data() : null);
                        if (o.col === "inventory") current.set(o.id, held.get(o));
                    }
                    checkMust(must, o => held.get(o));
                    {
                        // Updates need the stored asset; deletes only when we don't already know its bundle.
                        const ids = [...new Set(part.filter(o => o.col === "inventory" && (o.make || metaSnap.exists) && (o.op === "update" || o.op === "merge" || (o.op === "delete" && (o.make || !index.has(o.id))))).map(o => o.id))];
                        for (const id of ids) {
                            if (current.has(id)) continue;
                            const s = await t.get(db.collection("inventory").doc(id));
                            ReadStats.add("inventory", 1); ReadStats.rule();
                            current.set(id, s.exists ? s.data() : null);
                        }
                    }
                    built = part.filter(o => o.make);
                    if (built.length) { const ids = new Set(built.map(o => o.id)); part = made(part, id => current.get(id)); built = part.filter(o => o.col === "inventory" && ids.has(o.id)); }
                    // B11 (reads only, so before any write below): each asset's bundle as the database has it.
                    const where = metaSnap.exists ? await locate(t, db, part, metaSnap.data(), current) : null;
                    part.forEach(o => {
                        const ref = db.collection(o.col).doc(o.id);
                        const data = withChg(o, o.data, ns);
                        if (o.op === "set") t.set(ref, data);
                        else if (o.op === "merge") t.set(ref, data, { merge: true });
                        else if (o.op === "update") t.update(ref, data);
                        else if (o.op === "delete") t.delete(ref);
                    });
                    if (!metaSnap.exists || !part.some(o => o.col === "inventory")) { sent = { probes: probesOf(part), applied, built }; return; }   // bundles not built yet (or no asset left to change): plain save
                    const { bundleOps, meta } = expand(part, metaSnap.data(), current, where);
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
                    sent = { probes: probesOf(part), applied, built };
            });
            try {
                await attempt();
            } catch (e) {
                let err = e;
                try { await orThrow(err, sent && sent.probes, serverGet(db), parts[p].length, parts.length, sent && sent.built); err = null; applied = sent.applied; built = sent.built; } catch (x) { err = x; }
                if (err && p === 0 && !(err.unsure && parts.length > 1)) throw err;                          // nothing saved: the plain error, as before
                if (err) { err = asError(err); err.made = all; }
                if (err) throw partialError(err, parts.slice(0, p).flat(), parts.slice(p).flat(), done, total);
            }
            if (applied) noteOwn(applied);                       // per saved part, so a save that stops half way still shows what was saved
            all = all.concat(built);
            done += parts[p].filter(o => o.col === "inventory").length;
            if (onProgress) onProgress(done, total, p + 1, parts.length);
        }
        return { made: all };
    }

    // ---------------------------------------------------------------- field changes (v6.5, from v5.26 B7)
    // A value the database works out from what is stored at the moment of saving, so two people saving at once
    // don't undo each other: union(...) / remove(...) list entries, add(n) a count. store.js turns them into Firestore
    // field transforms (arrayUnion / arrayRemove / increment) for saves that don't touch inventory; the demo works
    // them out against its own records (resolve). The inventory save path (commitTx) does not take them in this version.
    // H11b: in a page, a change is only made when this load's store.js and core.js say they understand it (each sets a
    // flag). A mix of new and old files right after an upload would otherwise write the raw change object into the record.
    const UPDATING_MSG = "The app is updating on this device. Reload the page and try again.";
    const fvReady = () => typeof window === "undefined" || (window.STORE_KNOWS_FV === true && window.CORE_KNOWS_FV === true);
    const fvOk = () => { if (!fvReady()) throw new Error(UPDATING_MSG); };
    const Fv = {
        add: (n, min) => (fvOk(), min === undefined ? { __fv: "add", n: +n || 0 } : { __fv: "add", n: +n || 0, min }),
        union: (...v) => (fvOk(), { __fv: "union", v }),
        remove: (...v) => (fvOk(), { __fv: "remove", v }),
        drop: () => (fvOk(), { __fv: "drop" }),       // v7.3.2: takes the field itself away (one day's hours), whatever else is saved beside it
        ready: fvReady,
        is: x => !!x && typeof x === "object" && !Array.isArray(x) && typeof x.__fv === "string",
        UPDATING_MSG
    };
    const canon = v => JSON.stringify(v, (k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
    const getPath = (o, path) => path.split(".").reduce((x, p) => (x && typeof x === "object" ? x[p] : undefined), o);
    function fvValue(cur, x) {
        if (x.__fv === "add") { const v = (parseInt(cur, 10) || 0) + x.n; return x.min === undefined ? v : Math.max(x.min, v); }
        if (x.__fv === "drop") return undefined;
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
    // The same for a Firestore write: field changes become FieldValue transforms (add's min is not applied there).
    function toFs(data, ns) {
        if (!hasFv(data)) return data;
        const F = ns.FieldValue;
        return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Fv.is(v)
            ? (v.__fv === "drop" ? F.delete() : v.__fv === "add" ? F.increment(v.n) : v.__fv === "union" ? F.arrayUnion(...v.v) : F.arrayRemove(...v.v))
            : hasFv(v) ? toFs(v, ns) : v]));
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
            // Everything kept on this device (sign-out on a shared one, v7.3).
            // keep(key): which records stay. The app hands over the stock copy: gear only, nothing about people, and big to download again.
            async clear(keep) {
                [...mem.keys()].forEach(k => { if (!(keep && keep(k))) mem.delete(k); });
                if (!persist) return;
                try {
                    const db = await open();
                    await new Promise((res, rej) => { const tx = db.transaction(OS, "readwrite"), box = tx.objectStore(OS); tx.oncomplete = res; tx.onerror = () => rej(tx.error);
                        if (!keep) box.clear(); else { const q = box.getAllKeys(); q.onsuccess = () => q.result.forEach(k => { if (!keep(k)) box.delete(k); }); } });
                } catch (e) { /* storage blocked: nothing was kept */ }
            }
        };
    }
    // ---------------------------------------------------------------- lists kept on the device (v7.3, P7)
    // Reopening the app used to download a full-timer's lists again (open loans, faults, gear lists, reminders). Now the last copy on this
    // device is shown and only what changed since is asked for: every save to these records carries the database's own time (chg, store.js).
    //   - No copy, or one not opened for a month: the ordinary list, as before, and a copy is kept from it.
    //   - A copy: shown at once; the records with a newer chg come in (1 read when nothing changed), and then the database counts the list
    //     (1 read). If the numbers differ (a record was deleted), the ordinary list is loaded.
    // keep(row) must say for one record what q says to the database. Only for people whose rules let them ask for the whole collection.
    const WHOLE_MS = 24 * 3600 * 1000, KEPT_MS = 31 * 24 * 3600 * 1000, KEPT_MARGIN = 60 * 1000;
    const chgOf = r => typeof r.chg === "number" ? r.chg : r.chg && r.chg.toMillis ? r.chg.toMillis() : 0;
    // o.on() says whether copies may be used: the new rules are in, for a week by now (release.js), so nobody's app is still the version
    // before, whose saves carry no chg.
    const KEPT_COLS = new Set(["maintenance", "loans", "shows", "reminders", "discrepancies"]);
    let stampOn = false;
    // v7.3.4: bookings carry it too; the rules before this version do not know it there (stampBooks).
    let stampBooks = false;
    const stamps = col => col === "bookings" ? stampBooks : stampOn && KEPT_COLS.has(col);
    const withChg = (o, data, ns) => !data || o.op === "delete" ? data : o.col === "logs" ? packLog(data) : stamps(o.col) ? { ...data, chg: ns.FieldValue.serverTimestamp() } : data;
    // A log line in the database: what changed is one text (changesText) of a limited size, because the rules can't measure a list. In the app it is
    // always the list (changes), whichever way a line was saved.
    const LOG_MAX = { text: 20000, note: 4000, label: 1000, value: 1500 };
    const cut = (s, n) => { const t = String(s === undefined || s === null ? "" : s); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
    function packLog(d) {
        const out = { ...d, note: cut(d.note, LOG_MAX.note), assetLabel: cut(d.assetLabel, LOG_MAX.label), changes: [] }, list = (d.changes || []).filter(Boolean);
        delete out.changesText;
        if (!list.length) return out;
        let rows = list.slice(0, 60).map(c => ({ ...c, from: cut(c.from, LOG_MAX.value), to: cut(c.to, LOG_MAX.value) }));
        while (rows.length && JSON.stringify(rows).length > LOG_MAX.text) rows = rows.length > 1 ? rows.slice(0, -1) : [{ ...rows[0], from: cut(rows[0].from, 500), to: cut(rows[0].to, 500) }];
        if (rows.length < list.length) out.note = cut(`${out.note ? out.note + " · " : ""}${list.length - rows.length} more changes not listed`, LOG_MAX.note);
        out.changesText = JSON.stringify(rows);
        return out;
    }
    // v7.3.4: a record as the pages use it. A damaged line of a gear list or a loan (nothing in it, or no name) keeps its place and is shown as damaged:
    // left out, every tick below it would move to other gear. (core.js damagedLines: totals are marked and it can't be signed in until it is put right.)
    const DAMAGED_LINE = "⚠ Damaged line", lineOk = x => !!x && typeof x === "object" && !Array.isArray(x);
    function mend(col, id, d) {
        if (!d) return d;
        if (col === "logs") return readLog(d);
        if (col === "settings" && id === "venues") return Array.isArray(d.list) && d.list.some(v => typeof v !== "string" || !v) ? { ...d, list: d.list.filter(v => typeof v === "string" && v) } : d;
        if (col !== "shows" && col !== "loans") return d;
        let out = d;
        const each = (k, ok, make) => { if (k in d && !Array.isArray(d[k])) out = { ...out, [k]: [make()] }; else if (Array.isArray(d[k]) && !d[k].every(ok)) out = { ...out, [k]: d[k].map(x => ok(x) ? x : { ...(lineOk(x) ? x : {}), ...make() }) }; };
        each("items", x => lineOk(x) && typeof x.name === "string" && x.name !== "", () => ({ name: DAMAGED_LINE, qty: 0, damaged: true }));
        if (col === "loans") each("assigned", x => lineOk(x) && typeof x.assetId === "string", () => ({ assetId: "", label: DAMAGED_LINE, damaged: true }));
        if (Array.isArray(d.history) && !d.history.every(lineOk)) out = { ...out, history: d.history.filter(lineOk) };
        return out;
    }
    function readLog(d) {
        if (!d || typeof d.changesText !== "string") return d;
        const { changesText, ...rest } = d;
        let list = null;
        try { list = JSON.parse(changesText); } catch (e) { /* damaged: shown without the changes */ }
        return { ...rest, changes: Array.isArray(list) ? list.filter(c => c && typeof c === "object") : [] };
    }
    function watchKept(store, o, cb, onErr) {
        if (!cache) cache = makeCache(store.mode === "cloud");
        let stopped = false, unsub = null, map = null, mark = 0, keeping = false, timer = null, fullAt = 0;
        const KEEP_MARGIN_MS = 15 * 60 * 1000, WORTH = 3;
        const plain = r => { const c = chgOf(r), x = { ...r }; if (c) x.chg = c; else delete x.chg; return x; };
        const rowsNow = () => [...map.values()].filter(o.keep);
        const save = () => { clearTimeout(timer); timer = setTimeout(() => { if (!stopped && keeping && mark) cache.put(o.key, { rows: rowsNow(), mark, at: Date.now(), fullAt }); }, 1500); };
        const whole = () => {
            stop();
            const shown = !!map && map.size > 0;
            let sure = false;
            unsub = store.watchCol(o.col, o.q, (rows, fromCache) => {
                if (stopped) return;
                if (!fromCache) sure = true; else if (shown && !sure) return;      // the kept list stays on the screen until the server answers
                map = new Map(rows.map(r => [r.id, plain(r)]));
                if (!fromCache) {
                    fullAt = Date.now(); rows.forEach(r => { mark = Math.max(mark, chgOf(r)); });
                    // v7.3.6: a list of older records only, none with the database's time on it: the starting point is this answer, 15 minutes back,
                    // and only when this device's clock was compared with the site's.
                    if (!mark && clock.sure) mark = clock.ms() - KEEP_MARGIN_MS;
                    save();
                }
                cb(rowsNow(), fromCache);
            }, onErr, true);
        };
        const stop = () => { if (unsub) try { unsub(); } catch (e) { /* ended */ } unsub = null; };
        const start = async () => {
            keeping = !!o.on();
            const hit = keeping ? await cache.get(o.key) : null, now = Date.now();
            if (stopped) return;
            // (one or two records cost no more than asking what changed and counting them)
            if (!(hit && hit.rows && hit.rows.length >= WORTH && hit.mark && now - hit.at >= 0 && now - hit.at < KEPT_MS)) return whole();
            fullAt = +hit.fullAt || 0;
            map = new Map(hit.rows.map(r => [r.id, r])); mark = hit.mark;
            cb(rowsNow(), true);
            let checked = false;
            unsub = store.watchCol(o.col, { where: [["chg", ">", store.timeOf(mark - KEPT_MARGIN)]] }, (rows, fromCache) => {
                if (stopped) return;
                rows.forEach(r => { map.set(r.id, plain(r)); mark = Math.max(mark, chgOf(r)); });
                if (fromCache && !checked) return cb(rowsNow(), true);
                if (checked) { save(); return cb(rowsNow(), fromCache); }
                checked = true;
                Promise.resolve(store.count(o.col, o.q)).then(n => {
                    if (stopped) return;
                    // v7.3.5: no count to be had: the whole list is loaded again when the last time is more than a day ago
                    if (n === null ? !(Date.now() - fullAt < WHOLE_MS) : n !== rowsNow().length) return whole();
                    // The answer is complete up to now, so the next opening asks only from here: many records saved in the same minute
                    // (a bulk step) are otherwise read again at every opening until something newer is saved.
                    if (n !== null && clock.sure) mark = Math.max(mark, clock.ms() - KEEP_MARGIN_MS);
                    save(); cb(rowsNow(), false);
                }, () => { if (!stopped) whole(); });
            }, err => { if (!stopped) { console.warn("Kept list:", err && err.code); whole(); } }, true);
        };
        start();
        return () => { stopped = true; clearTimeout(timer); stop(); };
    }
    let cache = null;
    const keptPeek = key => cache ? cache.get(key) : null, keptPoke = (key, v) => cache.put(key, v);      // (checks only)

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
    // H8 (change 6): put back a list kept by cachedList after this browser changed one of its rows, keeping its time.
    async function putCachedList(store, key, at, rows) {
        if (!cache) cache = makeCache(store.mode === "cloud");
        await cache.put(key, { at, rows });
    }
    const stats = { reads: 0, bundleDownloads: 0, assetReads: 0, fromCache: 0, legacy: false, built: false, seq: 0, bundles: 0 };
    // F7: runs fn over list in groups of GROUP at once (results in list order): side by side, but never a flood on a slow phone.
    const GROUP = 6;
    async function inGroups(list, fn) {
        const out = [];
        for (let i = 0; i < list.length; i += GROUP) out.push(...await Promise.all(list.slice(i, i + GROUP).map(fn)));
        return out;
    }

    // ---------------------------------------------------------------- read path
    // Which fields of an asset differ between a row handed out earlier and the stored data.
    const same = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));
    const differs = (row, d) => Object.keys(d).some(k => !same(row[k], d[k])) || Object.keys(row).some(k => k !== "id" && !(k in d));

    // opts: { uid, cats ([] = all), projectKey }. cb(rows, info). Returns an unsubscribe function.
    // If the bundles haven't been built yet, falls back to listening to the whole inventory collection.
    // F2: cb gets a new array each time, but only the rows of changed assets are new objects (the others are the same ones
    // as before), and a notice that changes nothing this person can see is not passed on (unless an error came between).
    function watchInventory(store, opts, cb, onErr) {
        if (!cache) cache = makeCache(store.mode === "cloud");
        const cats = opts.cats || [];
        const visible = cat => !cats.length || cats.includes(cat || "General");
        const key = `inv:${opts.projectKey || "demo"}:${opts.uid}:${cats.slice().sort().join("|")}`;
        let st = null;                    // { seq, bundles: { bid: { v, cat, items } } }
        let legacyUnsub = null, stopped = false, queue = Promise.resolve(), saveTimer = null, isLegacy = false, complete = false;
        let rows = null, posOf = new Map(), all = true, failed = false;   // rows handed out last, and where each id sits in them
        // v7.3.2 (B1, Codex 12): something couldn't be fetched (the signal dropped). The last good copy stays on screen, whole-stock jobs
        // wait (info.short), and the missing part is asked for again after 30 seconds and with the next change.
        let short = "", told = "", lastMeta = null, retryTimer = null;
        const touched = new Set();        // ids whose row may need redrawing
        const fail = err => { failed = true; if (onErr) onErr(err); };

        const emit = () => {
            const holder = id => { for (const bid in st.bundles) { const d = st.bundles[bid].items[id]; if (d && visible(d.category)) return [bid, d]; } return null; };
            let changed = false;
            if (all || !rows) {
                index.clear(); rows = []; posOf = new Map();
                Object.entries(st.bundles).forEach(([bid, b]) => Object.entries(b.items).forEach(([id, d]) => {
                    if (posOf.has(id) || !visible(d.category)) return;
                    posOf.set(id, rows.length); index.set(id, bid); rows.push({ id, ...d });
                }));
                changed = true;
            } else if (touched.size) {
                const next = rows.slice();
                let cut = false;
                touched.forEach(id => {
                    const hit = holder(id), p = posOf.get(id);
                    if (!hit) {
                        index.delete(id);
                        if (p !== undefined) { next[p] = null; posOf.delete(id); cut = true; changed = true; }
                        return;
                    }
                    const [bid, d] = hit;
                    index.set(id, bid);
                    if (p === undefined) { posOf.set(id, next.length); next.push({ id, ...d }); changed = true; return; }
                    if (differs(next[p], d)) { next[p] = { id, ...d }; changed = true; }
                });
                if (cut) { rows = next.filter(Boolean); posOf = new Map(rows.map((r, i) => [r.id, i])); }
                else if (changed) rows = next;
            }
            touched.clear(); all = false;
            synced.seq = st.seq; synced.bids = new Set(Object.keys(st.bundles)); synced.complete = complete;
            stats.bundles = Object.keys(st.bundles).length;
            if (changed || failed || short !== told) { failed = false; told = short; cb(rows, { legacy: false, short }); }
        };
        const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => cache.put(key, st), 800); };
        const stopLegacy = () => { if (legacyUnsub) { try { legacyUnsub(); } catch (e) { /* ignore */ } legacyUnsub = null; } };
        const touchBundle = bid => { if (st.bundles[bid]) Object.keys(st.bundles[bid].items).forEach(id => touched.add(id)); };

        async function apply(given) {
            if (stopped) return;
            const { sound: meta, bad, broken } = readMeta(given), damaged = new Set(bad);
            if (!meta) {                      // not built yet: old behaviour
                stats.legacy = true; stats.built = false; isLegacy = true;
                synced.seq = -1;
                if (!legacyUnsub) legacyUnsub = store.watchCol("inventory", cats.length ? { where: [["category", "in", cats.slice(0, 30)]] } : {},
                    (rows, fromCache) => { index.clear(); cb(rows, { legacy: true, fromCache: !!fromCache }); }, fail);   // fromCache: change 6 (H13)
                return;
            }
            stopLegacy();
            if (isLegacy) { isLegacy = false; all = true; }
            stats.legacy = false; stats.built = true; stats.seq = meta.seq;
            stats.reads++;                    // the invMeta/changes read itself
            if (!st) { st = (await cache.get(key)) || { seq: -1, bundles: {} }; all = true; }
            if (stopped) return;
            if (st.seq > meta.seq) { st = { seq: -1, bundles: {} }; all = true; }          // database was reset
            const recent = (meta.recent || []).filter(e => e.b !== "");   // (without the B11 marker)
            const covered = !broken && st.seq >= 0 && (meta.seq === st.seq || st.seq >= sinceOf(meta));
            const want = Object.entries(meta.bundles || {}).filter(([, b]) => visible(b.cat));
            const wanted = new Set(want.map(([bid]) => bid));
            const newer = covered ? recent.filter(e => e.s > st.seq) : [];
            // Changes this browser saved itself are applied from memory (bulk ones, and a bundle one of them created, too: Y2);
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
            }));

            const download = [], patchable = [];
            want.forEach(([bid, b]) => {
                const have = st.bundles[bid];
                if (have && have.v === b.v) { stats.fromCache++; return; }
                const here = newer.filter(e => e.b === bid), mine = foreign.filter(e => e.b === bid);
                if (!have || !covered || !here.length || mine.some(e => e.id === "*") || mine.length > PATCH_LIMIT) download.push(bid);
                else patchable.push(bid);
            });
            // Assets to re-read, each with the bundle of its latest entry (an asset can move between bundles).
            const patchIds = new Map();
            foreign.forEach(e => { if (e.id !== "*" && (patchable.includes(e.b) || download.includes(e.b))) patchIds.set(e.id, e.b); });
            const toRead = [...patchIds].filter(([, bid]) => !download.includes(bid));
            if (toRead.length > PATCH_LIMIT) { patchable.forEach(bid => download.push(bid)); patchable.length = 0; }
            patchable.forEach(bid => { st.bundles[bid].v = meta.bundles[bid].v; });
            download.push(...bad.filter(bid => !st.bundles[bid]));      // a damaged line, and nothing here yet: the group itself may well be there
            const LOST = {};                  // no answer from the database: not the same as "it doesn't exist"
            let lost = 0;

            download.forEach(touchBundle);
            // F7: downloads and catch-up reads go out a few at a time side by side, not one after another.
            const bundleDocs = await inGroups(download, bid => store.getDoc("invBundles", bid).catch(err => refused(err) ? null : LOST));
            download.forEach((bid, i) => {
                const doc = bundleDocs[i];
                if (doc === LOST) { lost++; return; }        // its old version number stays, so it is downloaded next time
                stats.reads++; stats.bundleDownloads++;
                // W2: keep the version the change record lists, not the record's own v (anyone signed in can write junk
                // there; a record one save newer than the change record is simply patched again on the next notice).
                const mv = meta.bundles[bid] && meta.bundles[bid].v;
                if (doc) st.bundles[bid] = { v: mv !== undefined ? mv : doc.v, cat: doc.cat, items: doc.items || {} };
                else delete st.bundles[bid];
                touchBundle(bid);
            });
            const reread = [];
            for (const [id, bid] of patchIds) {
                touched.add(id);
                if (!download.includes(bid)) { reread.push([id, bid]); continue; }
                // a downloaded bundle is already fresh; the asset leaves every other bundle
                if (st.bundles[bid] && st.bundles[bid].v === meta.bundles[bid].v) dropElsewhere(id, bid);
            }
            const assetDocs = await inGroups(reread, ([id]) => store.getDoc("inventory", id).catch(err => refused(err) ? null : LOST));
            reread.forEach(([id, bid], i) => {
                const doc = assetDocs[i];
                if (doc === LOST) { lost++; if (st.bundles[bid]) st.bundles[bid].v = -1; return; }      // keep the old copy; the bundle is fetched whole next time
                stats.reads++; stats.assetReads++;
                dropElsewhere(id, bid);       // the bundle it now lives in gets the fresh copy
                if (st.bundles[bid]) delete st.bundles[bid].items[id];
                if (doc && visible(doc.category) && st.bundles[bid]) { const { id: _, ...data } = doc; st.bundles[bid].items[id] = data; }
            });
            if (stopped) return;
            Object.keys(st.bundles).forEach(bid => { if (!wanted.has(bid) && !damaged.has(bid)) { touchBundle(bid); delete st.bundles[bid]; } });
            st.seq = meta.seq;
            complete = !broken && want.every(([bid, b]) => st.bundles[bid] && st.bundles[bid].v === b.v);
            const have = want.reduce((n, [bid]) => n + (st.bundles[bid] ? Object.keys(st.bundles[bid].items).length : 0), 0), listed = want.reduce((n, [, b]) => n + (b.n || 0), 0);
            short = broken ? "damaged" : !complete ? "part" : have < listed - Math.max(5, listed * 0.02) ? "count" : "";
            clearTimeout(retryTimer);
            if (lost) retryTimer = setTimeout(() => { if (!stopped && lastMeta) run(lastMeta); }, timing.retry);
            emit(); save();
        }

        const dropElsewhere = (id, bid) => Object.entries(st.bundles).forEach(([b, x]) => { if (b !== bid && id in x.items) { delete x.items[id]; touched.add(id); } });
        const refused = err => !!err && err.code === "permission-denied";      // the rules don't show it to this person: a real answer
        const run = meta => { if (meta) lastMeta = meta; queue = queue.then(() => apply(meta)).catch(err => { console.error("bundles", err); fail(err); }); return queue; };
        // R5 (change 6): while no page that shows stock is open, a change notice is only kept (the latest one): the edits it
        // lists are fetched in one go when such a page opens (setInterest), which waits for that before drawing. The first
        // notice is always applied, and the old way of reading stock (bundles not built) is never held.
        let held = null;
        interest = true;
        // Y1: "doesn't exist" from this browser's memory only (offline) says nothing about the database: keep what is shown
        // and wait for the server, never start the whole-inventory listener on it. (An older store.js passes no fromCache:
        // then this is v6.7's behaviour.)
        // v7.2: a minute after the last page that shows stock was left, the listener itself stops too (each stock change
        // used to cost every open app one read). Opening such a page starts it again: one read, and the page waits for it
        // (at most timing.resume: without a connection the stock already here is shown).
        let unsub = null, awayTimer = null, waiting = [];
        const answered = () => { const w = waiting; waiting = []; w.forEach(f => f()); };
        // A long run of other people's saves (a Co-Admin's import, a shelf numbered in order): the first three are fetched at once as
        // always, those that follow a few seconds' worth together, so many edits of one group become one download of it instead of a read each.
        // This person's own saves are never held up (they come from memory).
        let runs = [], soon = null, soonMeta = null;
        const ran = () => { runs.push(Date.now()); };
        const gather = meta => {
            runs = runs.filter(t => Date.now() - t < timing.busy);
            const wait = runs.length < 3 || store.mode === "demo" ? 0 : timing.gather - (Date.now() - runs[runs.length - 1]);
            if (wait > 0 && st && meta && !legacyUnsub && !waiting.length && meta.seq > st.seq && !ownTx.some(x => x.seq > st.seq && x.seq <= meta.seq)) {
                soonMeta = meta;
                if (!soon) soon = setTimeout(() => { soon = null; if (stopped) return; if (interest) { ran(); run(soonMeta); } else held = soonMeta; }, wait);
                return null;
            }
            clearTimeout(soon); soon = null; ran();
            return run(meta);
        };
        hurry = () => { if (soon && interest) gather(soonMeta); };
        const listen = () => {
            unsub = store.watchDoc("invMeta", "changes", (meta, fromCache) => {
                if (!meta && fromCache === true) return;
                if (!interest && meta && st && !legacyUnsub) { clearTimeout(soon); soon = null; held = meta; return; }      // (one still waiting is older: it must not come after this one)
                held = null; const now = gather(meta); if (now) now.then(answered);
            }, err => { fail(err); answered(); }, { cacheFlag: true });
        };
        const stopListening = () => { const u = unsub; unsub = null; if (u) try { u(); } catch (e) { /* ignore */ } };
        listen();
        const mine = () => {
            clearTimeout(awayTimer); awayTimer = null;
            if (stopped) return null;
            if (!interest) {
                awayTimer = setTimeout(() => { awayTimer = null; if (!stopped && !interest && st && !legacyUnsub) { held = null; stopListening(); } }, timing.away);
                return null;
            }
            if (!unsub) {
                const p = new Promise(ok => { const t = setTimeout(ok, timing.resume); waiting.push(() => { clearTimeout(t); ok(); }); });
                listen();
                return p;
            }
            if (!held) return null;
            const m = held; held = null; return run(m);
        };
        resume = mine;
        return () => {
            stopped = true; held = null; clearTimeout(soon); clearTimeout(awayTimer); clearTimeout(retryTimer); answered(); if (resume === mine) resume = null; hurry = null; stopLegacy(); stopListening(); clearTimeout(saveTimer); if (st) cache.put(key, st);
            // The next person to sign in on this tab starts from the browser copy, not from this session's memory.
            synced.seq = -1; synced.bids = new Set(); synced.complete = false; ownTx.length = 0; ownIds.clear();
        };
    }

    // ---------------------------------------------------------------- availability month bundles
    const SKEW_MS = 10 * 60 * 1000;     // allow for clocks that are a few minutes off
    // spec.byChg (bookings, v7.3.4): what is newer is asked for by the database's own time of each save, so only the copy's own mark can be off, and
    // the rules take a mark at most 11 minutes ahead.
    const CHG_SKEW_MS = 12 * 60 * 1000;
    const REFRESH_AFTER = 10;           // changed docs since the copy was saved -> save a fresh copy (30 before v7.3.6)
    // A copy is good for a day after the whole list was last read; one saved again from its changes keeps that day. Bookings, whose changes carry
    // the database's own time (byChg), up to a week, but after the first day only while the database counts as many records as the copy and its
    // changes make together (1 read). Free days and people carry the device's time, which can be wrong, so they are read in full once a day.
    // Who may not save a copy (canWrite) uses it for up to a week, counted in the same way: they would read the whole list again at every opening.
    const WEEK_MS = 7 * 24 * 3600 * 1000, SURE_MS = 24 * 3600 * 1000;

    // One saved copy of a whole list + only the docs changed since it was saved (availability months, people).
    // spec: { copyCol, copyId, liveCol, where: [...], canWrite, extra: {...fields stored with the copy} }
    // The copy record is watched, so when someone saves a fresh copy (or an Admin removes a deleted person
    // from it) every open app picks that up for 1 read. cb(rows, checked). Returns an unsubscribe function.
    // checked: the database itself confirmed these rows, and counted them when the copy is more than a day old. Until then they are only good to look at.
    function watchCopy(store, spec, cb, onErr) {
        const where = spec.where || [];
        let stopped = false, inner = null, innerSince = null, checked = false, base = {}, changed = [], wrote = false, fullMode = false;
        const stopInner = () => { if (inner) { try { inner(); } catch (e) { /* ignore */ } inner = null; } };
        const merged = () => {
            const all = { ...base };
            changed.forEach(r => { const { id, ...d } = r; all[id] = d; });
            return Object.entries(all).map(([id, d]) => ({ id, ...d }));
        };
        const saveCopy = (rows, since) => {
            if (!spec.canWrite || wrote || stopped) return;
            const map = Object.fromEntries(rows.map(r => { const { id, chg, ...d } = r; return [id, d]; }));
            // mark = when the copy was taken. Docs saved since then (less a 10-minute allowance for clocks
            // that are a little off) are read on top of it.
            const now = clock.iso();
            const data = { ...(spec.extra || {}), ...(spec.byChg ? { by: "chg" } : {}), rows: map, mark: now, builtAt: since || now, n: rows.length };      // builtAt = when the whole list was last read
            if (bytes(data) > MAX_BYTES) return;      // too big for one record: keep reading the live list
            wrote = true;
            store.commitPlain([{ op: "set", col: spec.copyCol, id: spec.copyId, data }])
                .catch(err => console.warn(`Couldn't save the ${spec.copyCol} copy:`, err));
        };
        const full = () => {
            if (fullMode || stopped) return;
            fullMode = true; stopInner();
            // Save only what the server confirmed: a first answer from this browser's own memory can hold just a few profiles.
            // And with a list on the screen already, that memory doesn't take its place (the signal dropped just now): the server's answer does.
            const shown = Object.keys(base).length > 0;
            let sure = false;
            inner = store.watchCol(spec.liveCol, where.length ? { where } : {}, (rows, fromCache) => { if (!fromCache) sure = true; else if (shown && !sure) return; checked = sure; cb(rows, checked); if (!fromCache) saveCopy(rows); }, onErr, true);
        };
        const outer = store.watchDoc(spec.copyCol, spec.copyId, (copy, fromCache) => {
            if (!copy && fromCache === true) return;       // Y1: not held in memory (offline) is not "no copy": wait for the server
            if (stopped || fullMode) return;
            const age = copy && copy.builtAt ? clock.ms() - Date.parse(copy.builtAt) : NaN;      // one dated in the future is not believed (S12)
            // (byChg: a copy from before that time was kept is made again in full, once)
            const fresh = copy && copy.rows && (!spec.byChg || copy.by === "chg") && age > -SKEW_MS && age < (spec.byChg || !spec.canWrite ? WEEK_MS : SURE_MS) && !(Date.parse(copy.mark) > clock.ms() + SKEW_MS) && (!spec.validFrom || copy.builtAt >= spec.validFrom);
            if (!fresh) return full();
            base = copy.rows || {};
            const since = copy.mark ? new Date(Date.parse(copy.mark) - (spec.byChg ? CHG_SKEW_MS : SKEW_MS)).toISOString() : "";
            if (since === innerSince && inner) return cb(merged(), checked);
            stopInner(); innerSince = since; changed = [];
            let first = true, answered = false;         // (a newer copy from a colleague: what was confirmed stays on the screen until the database has answered again)
            inner = store.watchCol(spec.liveCol, { where: [...where, spec.byChg ? ["chg", ">", store.timeOf(Date.parse(since))] : ["updatedAt", ">", since]] }, (rows, fromCache) => {
                if (fromCache && checked && !answered) return;
                if (!fromCache) answered = true;
                changed = rows;
                const all = merged();
                if (!fromCache && age <= SURE_MS) checked = true;
                cb(all, checked);
                if (fromCache) return;            // Y1: save a fresh copy only from what the server confirmed
                if (first && age > SURE_MS) {
                    first = false;
                    const gone = () => stopped || fullMode || since !== innerSince;
                    return void Promise.resolve(store.count ? store.count(spec.liveCol, where.length ? { where } : {}) : null).catch(() => null).then(n => {
                        if (gone()) return;
                        if (n !== merged().length) return full();
                        checked = true; cb(merged(), true);
                        if (changed.length > REFRESH_AFTER) saveCopy(merged(), copy.builtAt);
                    });
                }
                if (first && rows.length > REFRESH_AFTER) saveCopy(all, copy.builtAt);
                first = false;
            }, onErr, true);
        }, () => { if (!stopped) full(); }, { cacheFlag: true });
        return () => { stopped = true; stopInner(); try { outer(); } catch (e) { /* ignore */ } };
    }

    // Team availability grid for one month. opts: { canWrite }.
    function watchAvailMonth(store, month, opts, cb, onErr) {
        return watchCopy(store, { copyCol: "availMonths", copyId: month, liveCol: "avail", where: [["month", "==", month]],
            canWrite: opts.canWrite, extra: { month } }, cb, onErr);
    }

    return {
        MAX_ASSETS, OLD_KEEP_MS, ownTx, keptPeek, keptPoke, changedSince, lost, fresh, isFresh, probesOf, seen, arrived, orThrow, serverGet, ranBefore, cachedList, putCachedList, build, expand, chunk, chunkOps, commitTx, checkMust, made, partialError, inGroups, noteOwn, sinceOf, synced, index, stats, watchInventory, watchAvailMonth, watchCopy,
        Fv, hasFv, resolve, toFs,
        setTrusted(fn) { trusted = fn; },
        // R5 (change 6): is a page that shows stock open? Turning it on returns a promise of the held edits being applied
        // (null when nothing was held), so the page can wait for it.
        setInterest(on) { interest = !!on; return resume ? resume() : null; },
        timing,
        clock, watchKept, chgOf, withChg, KEPT_COLS, packLog, readLog, mend, readMeta, setStamp(on, books) { stampOn = !!on; stampBooks = !!books; }, stamping: books => books ? stampBooks : stampOn,
        // Takes everything kept in this browser away (stock, people, lists). The next sign-in downloads it again.
        async wipe(persist, keepStock) { if (!cache) cache = makeCache(persist); await cache.clear(keepStock ? k => String(k).startsWith("inv:") : null); },
        resetCache() { cache = null; }
    };
})();
