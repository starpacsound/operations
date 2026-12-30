// =====================================================================
// One-way backup to Google Sheets.
// After every successful Firestore write, the changed documents are queued here and POSTed to the
// Apps Script web app (apps-script/Code.gs). The queue is kept in localStorage, so if the network
// or Apps Script is down, nothing is lost: it retries (30 s, then longer each time, up to 15 minutes) and on the next page load.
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
    // v7.3.5: room for a whole day's work of a phone without signal. Past that nothing is dropped in silence: assets go first (one Full backup
    // brings all of them), and how many were left out stays on the backup line until a Full backup has run here, or for
    // three days (someone else's device may have run it).
    const KEEP = 12000;
    let left = 0, leftAt = 0;
    const fit = () => {
        if (outbox.length <= KEEP) return;
        const over = outbox.length - KEEP, out = new Set([...outbox.filter(i => i.kind === "asset" && i.op !== "snapshot"), ...outbox.filter(i => i.kind !== "asset")].slice(0, over));
        outbox = outbox.filter(i => !out.has(i));
        left += out.size; leftAt = Date.now();
    };
    // v7.3.2 (G14): only record numbers wait here, never what is in the record: the script reads that from the database itself. All
    // tabs of this browser share the one list (it is read again before every change), and only one tab sends at a time. After a
    // failure the next try waits longer each time instead of every 30 seconds without end.
    const WAITS = [30, 60, 120, 300, 600, 900].map(s => s * 1000);
    const slim = i => ({ kind: i.kind, op: i.op, ...(i.op === "snapshot" ? {} : { id: i.id, data: { id: i.id } }), ...(i.queuedAt ? { queuedAt: i.queuedAt } : {}),
        ...["tries", "told", "skips", "lastError"].reduce((o, k) => i[k] ? { ...o, [k]: i[k] } : o, {}) });
    const same = (a, b) => a.kind === b.kind && (a.op === "snapshot") === (b.op === "snapshot") && a.id === b.id;
    const MAX_TRIES = 3;
    // A full backup the script skips (stock was changing, or the stock bundles are out of step) is asked for again with
    // the queue, at most this many times. Then it is dropped and the Admin is told: every real try makes the script
    // read every bundle, and the changes waiting behind it should not wait all day.
    const SNAP_TRIES = 6;
    // v7.1.1: an import of more assets than this asks for one Full backup instead of queueing a row per asset (KEEP would drop
    // the oldest rows of a very big one). Only an Admin can run a Full backup, so a Co-Admin's import still goes row by row.
    const BIG_IMPORT = 500;
    const bigImport = n => n > BIG_IMPORT && enabled() ? (admin() ? "full" : "ask") : "";
    const dueKey = () => "sb_backup_full_due_" + who();
    function snapshotDue(on) { try { on ? localStorage.setItem(dueKey(), "1") : localStorage.removeItem(dueKey()); } catch (e) { /* storage blocked: only the safety net is lost */ } }
    // Refusals about the person or the script as a whole (Code.gs verifyUser_, the lock, a full backup that found
    // stock changing, Firestore / Sheets / Apps Script failing or out of time): never a reason to set an item aside.
    const NOT_ITEM_ERR = /sign-in token|Unknown user|Email not verified|No app profile|not approved|Firestore read failed|lock|quota|too many times|being changed|try again|time-?out|timed out|Exceeded maximum execution|Service invoked|Service \w+ failed|unavailable|internal error|Backup rejected/i;
    const KIND = { inventory: "asset", maintenance: "ticket", loans: "loan", shows: "show", discrepancies: "discrepancy", audits: "audit", logs: "log" };
    const url = () => String((window.APP_CONFIG && window.APP_CONFIG.sheetsWebAppUrl) || "").trim();

    const leftOf = v => { leftAt = +v.leftAt || 0; left = Date.now() - leftAt < 3 * 86400000 ? +v.left || 0 : 0; };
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
    let failures = 0, stored = false;     // stored: the last save reached this browser's storage, so the list there is the one to go by

    const who = () => (typeof authUser !== "undefined" && authUser && authUser.uid) || null;
    const approved = () => typeof profile !== "undefined" && !!profile && profile.status === "active";
    const admin = () => typeof profile !== "undefined" && !!profile && profile.role === "Admin";
    const read = key => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; } };
    const save = () => {
        if (!owner) return;
        fit();
        try { localStorage.setItem(keyOf(owner), JSON.stringify({ items: outbox.map(slim), parked: parked.slice(-KEEP).map(slim), ...(left ? { left, leftAt } : {}) })); stored = true; }
        catch (e) { stored = false; /* storage full or blocked: this tab's own copy is used */ }
    };
    // what another tab added or sent meanwhile
    const pull = () => {
        if (!owner || !stored) return;
        const v = read(keyOf(owner));
        if (v && Array.isArray(v.items)) { outbox = v.items; parked = Array.isArray(v.parked) ? v.parked : []; leftOf(v); }
    };
    const add = i => { const at = outbox.findIndex(x => same(x, i)); if (at >= 0) outbox.splice(at, 1); outbox.push(slim(i)); };   // one entry per record: its newest
    const enabled = () => !!store && store.mode === "cloud" && !!url();
    const emit = () => listener({ enabled: enabled(), demo: !!store && store.mode !== "cloud", pending: outbox.length, parked: parked.length, left, busy, error: lastError, lastOk });

    // Make sure the list in memory is the signed-in person's.
    function sync() {
        const uid = who();
        if (uid === owner) return;
        owner = uid; outbox = []; parked = []; single = 0; left = 0; lastError = null; failures = 0; stored = false;
        if (uid) {
            const v = read(keyOf(uid)) || {};
            outbox = Array.isArray(v.items) ? v.items : []; leftOf(v);
            // Set-aside items get one more try per opening (one more refusal sets them aside again).
            const back = Array.isArray(v.parked) ? v.parked : [];
            back.forEach(i => outbox.push({ ...i, tries: MAX_TRIES - 1 }));
            if (outbox.length) save();        // (an older list held whole records: only their numbers are kept from now on)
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

    // A big import was cut off by closing the app: ask for its Full backup at the next opening. Not while an import runs here.
    let dueSeen = null;
    function resumeDue() {
        if (!owner || dueSeen === owner || !admin()) return;
        dueSeen = owner;
        try { if (!localStorage.getItem(dueKey())) return; } catch (e) { return; }
        snapshotDue(false);
        if (!outbox.some(i => i.op === "snapshot")) { outbox.push({ kind: "asset", op: "snapshot", queuedAt: new Date().toISOString() }); save(); }
    }

    function init(s, lookupFn, onStatus, onSnapshotFn) {
        store = s;
        lookup = lookupFn || lookup;
        listener = onStatus || listener;
        onSnapshot = onSnapshotFn || onSnapshot;
        sync();
        if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("storage", e => { if (owner && e.key === keyOf(owner) && !busy) { pull(); emit(); } });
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
        pull();
        const at = new Date().toISOString();
        items.forEach(i => add({ ...i, queuedAt: at }));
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

    // One tab sends at a time (browsers without locks: each tab sends, which is only double work, never a loss).
    async function flush() {
        if (busy || !enabled()) return;
        sync(); adoptOld(); resumeDue(); pull();
        if (!owner || !outbox.length) return;
        const locks = typeof navigator !== "undefined" && navigator.locks;
        if (!locks || !locks.request) return send();
        busy = true;
        try { await locks.request("sb-backup-" + owner, { ifAvailable: true }, lock => { busy = false; return lock ? send() : retryLater(WAITS[0]); }); }
        catch (e) { busy = false; return send(); }
    }

    async function send() {
        if (busy) return;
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
                pull();                            // from here on the list as all tabs know it
                const now = i => outbox.find(x => same(x, i));
                const snapNow = now({ kind: "asset", op: "snapshot" });
                report(snapNow && batch.some(i => i.op === "snapshot") ? [snapNow] : batch, out || {});
                if (!out || !out.ok) {
                    const msg = (out && out.error) || "Backup rejected";
                    // A skipped full backup is never the item's fault: ask again later, SNAP_TRIES times at most.
                    const snap = out && out.snapshotSkipped && batch.some(i => i.op === "snapshot") ? snapNow : null;
                    if (snap) {
                        snap.skips = (snap.skips || 0) + 1;
                        if (snap.skips >= SNAP_TRIES) {
                            outbox.splice(outbox.indexOf(snap), 1);
                            save();
                            snapshotDue(true);      // v7.3.5: not forgotten: it is asked for again the next time this Admin opens the app
                            try { onSnapshot({ ok: false, error: msg, gaveUp: true }); } catch (e) { /* the message is extra */ }
                            continue;       // the rest of the list goes on
                        }
                        save(); failures = 0; throw new Error(msg);
                    }
                    if (NOT_ITEM_ERR.test(msg)) { save(); throw new Error(msg); }
                    // Find the item it doesn't like: send that batch's items one at a time (the whole batch is not sent
                    // again, since each refused batch costs the script a read per item).
                    if (batch.length > 1) { single = batch.length; continue; }
                    const item = now(batch[0]);
                    if (!item) continue;
                    item.tries = (item.tries || 0) + 1;
                    if (item.tries < MAX_TRIES) { save(); throw new Error(msg); }
                    console.warn("Sheets backup: set aside an item the script keeps refusing:", item.kind, item.id, msg);
                    outbox.splice(outbox.indexOf(item), 1);
                    parked.push({ ...item, lastError: msg });
                    single = Math.max(0, single - 1);
                    save();
                    continue;
                }
                // a record saved again while this was on its way has a newer time: it goes once more
                outbox = outbox.filter(x => !batch.some(i => same(x, i) && x.queuedAt === i.queuedAt));
                if (single) single--;
                failures = 0;
                if (batch.some(i => i.op === "snapshot")) left = 0;
                save();
            }
            if (!outbox.length && owner === uid) { lastError = null; lastOk = new Date().toISOString(); }
        } catch (err) {
            lastError = (err && err.message) || String(err);
            console.warn("Sheets backup failed, will retry:", lastError);
            retryLater(WAITS[Math.min(failures++, WAITS.length - 1)]);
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
        snapshotDue(false);
        sync(); adoptOld(); pull();
        const waiting = outbox.find(i => i.op === "snapshot");
        if (!waiting) push([{ kind: "asset", op: "snapshot" }]);
        else { delete waiting.skips; delete waiting.told; save(); flush(); }
        return true;
    }

    return { init, fromOps, push, flush, snapshot, snapshotDue, bigImport, enabled, BIG_IMPORT, MAX_TRIES, SNAP_TRIES };
})();
