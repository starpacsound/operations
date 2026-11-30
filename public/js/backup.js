// =====================================================================
// One-way backup to Google Sheets.
// After every successful Firestore write, the changed documents are queued here and POSTed to the
// Apps Script web app (apps-script/Code.gs). The queue is kept in localStorage, so if the network
// or Apps Script is down, nothing is lost: it retries every 30 s and on the next page load.
// The request carries the user's Firebase ID token; Apps Script verifies it before writing.
// Data never flows back from the Sheet into the app.
//
// v5.20 (B12): one queue per signed-in person (key sb_backup_outbox_v2_<uid>), not one per browser. The old
// shared queue (sb_backup_outbox_v1) is handed once to whoever signs in next, then removed. An item the script
// refuses on its own MAX_TRIES times is set aside (kept, not sent) so the rest can flow; set-aside items get one
// more try each time the app opens. The script re-reads every document from Firestore, so any signed-in person
// can send any queued item.
// =====================================================================
const Backup = (() => {
    const OLD_KEY = "sb_backup_outbox_v1";
    const keyOf = uid => "sb_backup_outbox_v2_" + uid;
    const KEEP = 5000;
    const MAX_TRIES = 3;
    // Refusals about the person or the script as a whole (Code.gs verifyUser_, the lock, Firestore being
    // unavailable): never a reason to set an item aside, just wait and retry.
    const NOT_ITEM_ERR = /sign-in token|Unknown user|Email not verified|No app profile|not approved|Firestore read failed|lock|quota|too many times/i;
    const KIND = { inventory: "asset", maintenance: "ticket", loans: "loan", shows: "show", discrepancies: "discrepancy", audits: "audit", logs: "log" };
    const url = () => String((window.APP_CONFIG && window.APP_CONFIG.sheetsWebAppUrl) || "").trim();

    let store = null;
    let lookup = () => null;              // (col, id) => cached doc, supplied by app.js
    let listener = () => {};
    let owner = null;                     // uid whose queue is loaded below
    let outbox = [];
    let parked = [];                      // items set aside after MAX_TRIES refusals
    let single = 0;                       // a batch was refused: this many items are sent one at a time, to find the bad one
    let busy = false;
    let timer = null;
    let lastError = null;
    let lastOk = null;

    const who = () => (typeof authUser !== "undefined" && authUser && authUser.uid) || null;
    const approved = () => typeof profile !== "undefined" && !!profile && profile.status === "active";
    const read = key => { try { const v = JSON.parse(localStorage.getItem(key) || "null"); return v; } catch (e) { return null; } };
    const save = () => {
        if (!owner) return;
        try { localStorage.setItem(keyOf(owner), JSON.stringify({ items: outbox.slice(-KEEP), parked: parked.slice(-KEEP) })); } catch (e) { /* storage full or blocked */ }
    };
    const enabled = () => !!store && store.mode === "cloud" && !!url();
    const emit = () => listener({ enabled: enabled(), demo: !!store && store.mode !== "cloud", pending: outbox.length, parked: parked.length, busy, error: lastError, lastOk });

    // Make sure the queue in memory is the signed-in person's.
    function sync() {
        const uid = who();
        if (uid === owner) return;
        owner = uid; outbox = []; parked = []; single = 0; lastError = null;
        if (uid) {
            const v = read(keyOf(uid)) || {};
            outbox = Array.isArray(v.items) ? v.items : [];
            // Set-aside items get one more try per opening (one more refusal sets them aside again).
            (Array.isArray(v.parked) ? v.parked : []).forEach(i => outbox.push({ ...i, tries: MAX_TRIES - 1 }));
            save();
        }
        emit();
    }
    // The old shared queue goes, once, to the first approved person who signs in (rows of an old Full backup
    // request are dropped: the script never used them).
    function adoptOld() {
        if (!owner || !approved()) return;
        let raw = null;
        try { raw = localStorage.getItem(OLD_KEY); } catch (e) { return; }
        if (raw === null) return;
        const old = read(OLD_KEY);
        if (Array.isArray(old)) old.forEach(i => { if (i && i.kind) outbox.push(i.op === "snapshot" ? { kind: i.kind, op: "snapshot", queuedAt: i.queuedAt } : i); });
        save();
        try { localStorage.removeItem(OLD_KEY); } catch (e) { /* blocked */ }
        emit();
    }

    function init(s, lookupFn, onStatus) {
        store = s;
        lookup = lookupFn || lookup;
        listener = onStatus || listener;
        sync();
        emit();
    }

    // Turn committed store ops into backup items. Updates are merged with the cached doc so
    // the Sheet always receives the full record, not just the changed fields.
    function fromOps(ops) {
        return ops.map(o => {
            const kind = KIND[o.col];
            if (!kind) return null;
            if (o.op === "delete") return { kind, op: "delete", id: o.id, data: { ...(lookup(o.col, o.id) || {}), id: o.id } };
            const base = o.op === "set" ? {} : (lookup(o.col, o.id) || {});
            // nested paths aren't backed up; field changes (add / union / remove) are worked out against the cached copy
            const flat = Bundles.resolve(Object.fromEntries(Object.entries(o.data).filter(([k]) => !k.includes("."))), base);
            return { kind, op: kind === "log" ? "append" : "upsert", id: o.id, data: { ...base, ...flat, id: o.id } };
        }).filter(Boolean);
    }

    function push(items) {
        if (!enabled() || !items.length) return;
        sync(); adoptOld();
        if (!owner) return;
        const at = new Date().toISOString();
        items.forEach(i => outbox.push({ ...i, queuedAt: at }));
        save();
        emit();
        flush();
    }

    // What the backup script reads for one request (R9 estimate): its own profile check plus one read per
    // document named; a full backup reads the bundles (or every asset before they are built).
    const scriptReads = batch => 1 + batch.reduce((n, i) => n + (i.op === "snapshot" ? (i.est || 1) : 1), 0);

    function retryLater(ms) { clearTimeout(timer); timer = setTimeout(flush, ms); }

    async function flush() {
        if (busy || !enabled()) return;
        sync(); adoptOld();
        if (!owner || !outbox.length) return;
        const uid = owner;
        busy = true;
        emit();
        try {
            while (outbox.length && owner === uid) {
                const batch = outbox.slice(0, single ? 1 : 100);
                const idToken = await store.getIdToken();
                if (!idToken) break; // not signed in yet - the queue waits for the next sign-in
                ReadStats.script("backup", scriptReads(batch));
                // text/plain body = "simple" CORS request, so Apps Script needs no preflight handling.
                const res = await fetch(url(), { method: "POST", body: JSON.stringify({ idToken, items: batch.map(({ tries, lastError: _e, ...i }) => i) }) });
                const out = await res.json();
                if (owner !== uid) break;          // someone else signed in meanwhile: leave both queues as they are
                if (!out.ok) {
                    const msg = out.error || "Backup rejected";
                    if (NOT_ITEM_ERR.test(msg)) throw new Error(msg);
                    // Find the item it doesn't like: send that batch's items one at a time (the whole batch is not sent
                    // again, since each refused batch costs the script a read per item).
                    if (batch.length > 1) { single = batch.length; continue; }
                    const item = outbox[0];
                    item.tries = (item.tries || 0) + 1;
                    if (item.tries < MAX_TRIES) { save(); throw new Error(msg); }
                    console.warn("Sheets backup: set aside an item the script keeps refusing:", item.kind, item.id, msg);
                    parked.push({ ...outbox.shift(), lastError: msg });
                    single = Math.max(0, single - 1);
                    save();
                    continue;
                }
                outbox.splice(0, batch.length);
                if (single) single--;
                save();
            }
            if (!outbox.length && owner === uid) { lastError = null; lastOk = new Date().toISOString(); }
        } catch (err) {
            lastError = (err && err.message) || String(err);
            console.warn("Sheets backup failed, will retry:", lastError);
            retryLater(30000);
        } finally {
            busy = false;
            emit();
        }
    }

    // Full rewrite of the Inventory tab (Admin "Full backup" button). Only the request is sent: the script
    // reads the whole inventory from Firestore itself (Code.gs trustedItems_ ignores any rows sent).
    // est = how many records the script will read for it (for the Settings reads table).
    function snapshot(est) {
        if (!enabled()) return false;
        push([{ kind: "asset", op: "snapshot", est: Math.max(1, +est || 1) }]);
        return true;
    }

    return { init, fromOps, push, flush, snapshot, enabled, MAX_TRIES };
})();
