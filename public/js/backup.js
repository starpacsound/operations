// =====================================================================
// One-way backup to Google Sheets.
// After every successful Firestore write, the changed documents are queued here and POSTed to the
// Apps Script web app (apps-script/Code.gs). The queue is kept in localStorage, so if the network
// or Apps Script is down, nothing is lost: it retries every 30 s and on the next page load.
// The request carries the user's Firebase ID token; Apps Script verifies it before writing.
// Data never flows back from the Sheet into the app.
//
// v6.7 (from v5.26 B12): one waiting list per signed-in person on this device (key sb_backup_outbox_v2_<uid>),
// not one per browser. The old shared list (sb_backup_outbox_v1) is handed once to the first approved person who
// signs in, then removed (an old Full backup request in it goes without its rows, and only to an Admin: nobody
// else could send it). An item the script refuses on its own MAX_TRIES times is set aside (kept, not sent) so the
// rest can flow; set-aside items get one more try each time the app opens. Refusals that are not about the item
// (sign-in, busy lock, time-outs, Firestore or Sheets failing, network) are only retried. The script re-reads
// every document from Firestore, so any signed-in person can send any queued item.
// =====================================================================
const Backup = (() => {
    const OLD_KEY = "sb_backup_outbox_v1";
    const keyOf = uid => "sb_backup_outbox_v2_" + uid;
    const KEEP = 5000;
    const MAX_TRIES = 3;
    // A full backup the script skips (stock was changing, or the stock bundles are out of step) is asked for again with
    // the queue, at most this many times. Then it is dropped and the Admin is told: every real try makes the script
    // read every bundle, and the changes waiting behind it should not wait all day.
    const SNAP_TRIES = 6;
    // Refusals about the person or the script as a whole (Code.gs verifyUser_, the lock, a full backup that found
    // stock changing, Firestore / Sheets / Apps Script failing or out of time): never a reason to set an item aside.
    const NOT_ITEM_ERR = /sign-in token|Unknown user|Email not verified|No app profile|not approved|Firestore read failed|lock|quota|too many times|being changed|try again|time-?out|timed out|Exceeded maximum execution|Service invoked|Service \w+ failed|unavailable|internal error|Backup rejected/i;
    const KIND = { inventory: "asset", maintenance: "ticket", loans: "loan", shows: "show", discrepancies: "discrepancy", audits: "audit", logs: "log" };
    const url = () => String((window.APP_CONFIG && window.APP_CONFIG.sheetsWebAppUrl) || "").trim();

    let store = null;
    let lookup = () => null;              // (col, id) => cached doc, supplied by app.js
    let listener = () => {};
    let onSnapshot = () => {};            // ({ ok, count?, at?, sent?, error? }) => void: what "Backup now" came to
    let owner = null;                     // uid whose list is loaded below
    let outbox = [];
    let parked = [];                      // items set aside after MAX_TRIES refusals
    let single = 0;                       // a batch was refused: this many items are sent one at a time, to find the bad one
    let busy = false;
    let timer = null;
    let lastError = null;
    let lastOk = null;

    const who = () => (typeof authUser !== "undefined" && authUser && authUser.uid) || null;
    const approved = () => typeof profile !== "undefined" && !!profile && profile.status === "active";
    const admin = () => typeof profile !== "undefined" && !!profile && profile.role === "Admin";
    const read = key => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; } };
    const save = () => {
        if (!owner) return;
        try { localStorage.setItem(keyOf(owner), JSON.stringify({ items: outbox.slice(-KEEP), parked: parked.slice(-KEEP) })); } catch (e) { /* storage full or blocked */ }
    };
    const enabled = () => !!store && store.mode === "cloud" && !!url();
    const emit = () => listener({ enabled: enabled(), demo: !!store && store.mode !== "cloud", pending: outbox.length, parked: parked.length, busy, error: lastError, lastOk });

    // Make sure the list in memory is the signed-in person's.
    function sync() {
        const uid = who();
        if (uid === owner) return;
        owner = uid; outbox = []; parked = []; single = 0; lastError = null;
        if (uid) {
            const v = read(keyOf(uid)) || {};
            outbox = Array.isArray(v.items) ? v.items : [];
            // Set-aside items get one more try per opening (one more refusal sets them aside again).
            const back = Array.isArray(v.parked) ? v.parked : [];
            back.forEach(i => outbox.push({ ...i, tries: MAX_TRIES - 1 }));
            if (back.length) save();
        }
        emit();
    }
    // The old shared list goes, once, to the first approved person who signs in.
    function adoptOld() {
        if (!owner || !approved()) return;
        let raw = null;
        try { raw = localStorage.getItem(OLD_KEY); } catch (e) { return; }
        if (raw === null) return;
        const old = read(OLD_KEY);
        if (Array.isArray(old)) old.forEach(i => {
            if (!i || !i.kind) return;
            if (i.op !== "snapshot") outbox.push(i);
            else if (admin()) outbox.push({ kind: i.kind, op: "snapshot", queuedAt: i.queuedAt });   // the script never used the rows
        });
        save();
        try { localStorage.removeItem(OLD_KEY); } catch (e) { /* blocked */ }
        emit();
    }

    function init(s, lookupFn, onStatus, onSnapshotFn) {
        store = s;
        lookup = lookupFn || lookup;
        listener = onStatus || listener;
        onSnapshot = onSnapshotFn || onSnapshot;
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
            const flat = Object.fromEntries(Object.entries(o.data).filter(([k]) => !k.includes("."))); // nested paths aren't backed up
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

    function retryLater(ms) { clearTimeout(timer); timer = setTimeout(flush, ms); }

    // "Backup now": tell the Admin what the script answered. A new script (v6.7) sends snapshot details; an old one
    // only says ok, so then the app says the request was sent, never a made-up count. A full backup that found
    // stock changing is told once and retried by itself.
    function report(batch, out) {
        const snap = batch.find(i => i.op === "snapshot");
        if (!snap) return;
        if (out.ok) {
            const s = out.snapshot;
            try { onSnapshot(s ? { ok: true, count: s.count, at: s.at, twice: s.twice || 0 } : { ok: true, sent: true }); } catch (e) { /* the message is extra */ }
        } else if (out.snapshotSkipped && !snap.told) {
            snap.told = true;
            try { onSnapshot({ ok: false, error: out.error || "" }); } catch (e) { /* the message is extra */ }
        }
    }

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
                // text/plain body = "simple" CORS request, so Apps Script needs no preflight handling.
                const res = await fetch(url(), { method: "POST", body: JSON.stringify({ idToken, items: batch.map(({ tries, lastError: _e, told, skips, ...i }) => i) }) });
                const out = await res.json();
                if (owner !== uid) break;          // someone else signed in meanwhile: leave both lists as they are
                report(batch, out || {});
                if (!out || !out.ok) {
                    const msg = (out && out.error) || "Backup rejected";
                    // A skipped full backup is never the item's fault: ask again later, SNAP_TRIES times at most.
                    const snap = out && out.snapshotSkipped ? batch.find(i => i.op === "snapshot") : null;
                    if (snap) {
                        snap.skips = (snap.skips || 0) + 1;
                        if (snap.skips >= SNAP_TRIES) {
                            outbox.splice(outbox.indexOf(snap), 1);
                            save();
                            try { onSnapshot({ ok: false, error: msg, gaveUp: true }); } catch (e) { /* the message is extra */ }
                            continue;       // the rest of the list goes on
                        }
                        save(); throw new Error(msg);
                    }
                    if (NOT_ITEM_ERR.test(msg)) { save(); throw new Error(msg); }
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

    // Full rewrite of the Inventory tab (Admin "Full backup" button). Only the request is sent: the script reads the
    // whole inventory from Firestore itself (Code.gs trustedItems_ ignores any rows sent, in every version).
    // One request waits at a time: pressing the button again while one is waiting starts that one's tries afresh.
    function snapshot() {
        if (!enabled()) return false;
        sync(); adoptOld();
        const waiting = outbox.find(i => i.op === "snapshot");
        if (!waiting) push([{ kind: "asset", op: "snapshot" }]);
        else { delete waiting.skips; delete waiting.told; save(); flush(); }
        return true;
    }

    return { init, fromOps, push, flush, snapshot, enabled, MAX_TRIES, SNAP_TRIES };
})();
