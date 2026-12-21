// =====================================================================
// People list with few reads.
//
//   peopleCopy/all      every user profile in one record (Admins)            { rows, mark, builtAt, n }
//   peopleCopy/active   only active people (Co-Admins who book crew)          { rows, mark, builtAt, n }
//
//   Opening Users & Permissions (or the booking screens) reads the copy (1 read) plus only the
//   profiles changed since it was saved, so a new sign-up still shows straight away.
//   Every save to users/{uid} stamps updatedAt (stamp() below), except the "last seen" touch on
//   app open, so "last seen" in the list can be up to a day old.
//   When more than 30 people changed, or the copy is a day old, the viewer's app saves a fresh copy.
//   Deleting someone (or moving them out of "active") also takes them out of the copies (afterCommit),
//   because "changed since" can't see a profile that no longer matches.
// =====================================================================
const People = (() => {
    // Copies saved before this were taken by an older app that could save a partial list; they are rebuilt once.
    const VALID_FROM = "2026-10-27T06:00:00.000Z";
    let canFix = () => false;       // the app sets this to isAdmin()

    // Add updatedAt to every users write except a lone lastSeen touch.
    function stamp(ops) {
        const at = new Date().toISOString();
        return ops.map(o => {
            if (o.col !== "users" || o.op === "delete" || !o.data) return o;
            const keys = Object.keys(o.data);
            if (keys.length && keys.every(k => k === "lastSeen")) return o;
            return { ...o, data: { ...o.data, updatedAt: at } };
        });
    }

    // After a save: remove deleted people from both copies, and people who are no longer active from the active copy.
    async function afterCommit(store, ops) {
        if (!canFix()) return;
        const gone = new Set(), inactive = new Set();
        ops.forEach(o => {
            if (o.col !== "users") return;
            if (o.op === "delete") { gone.add(o.id); inactive.add(o.id); } else if (o.data && o.data.status !== undefined && o.data.status !== "active") inactive.add(o.id);
        });
        const fix = async (id, drop) => {
            if (!drop.size) return;
            const copy = await store.getDoc("peopleCopy", id);
            if (!copy || !copy.rows || ![...drop].some(uid => copy.rows[uid])) return;
            const { id: _, ...data } = copy;
            data.rows = { ...copy.rows };
            drop.forEach(uid => { delete data.rows[uid]; });
            data.n = Object.keys(data.rows).length;
            await store.commitPlain([{ op: "set", col: "peopleCopy", id, data }]);
        };
        try { await fix("all", gone); await fix("active", inactive); } catch (err) { console.warn("Couldn't update the people copy:", err); }
    }

    // v6.8 (K3): a copy stamped in the future (saved by a device whose clock runs fast) is not trusted: its mark would
    // hide every change made until that time from everyone. It is read as no copy, so the live list is read and a copy
    // with a sane stamp is saved (1 write, once). A stamp that isn't a date counts the same. 10 minutes allowed for clocks.
    const ahead = t => !(Date.parse(t) <= Date.now() + 10 * 60 * 1000);
    const trusted = c => c && ((c.builtAt && ahead(c.builtAt)) || (c.mark && ahead(c.mark))) ? null : c;
    function saneCopies(store) {
        const s = Object.create(store);      // every other store call goes to the real store
        s.watchDoc = (col, id, cb, onErr) => store.watchDoc(col, id, c => cb(col === "peopleCopy" ? trusted(c) : c), onErr);
        return s;
    }

    // Admins: everyone. Bookers: active people only (the rules only let them read those).
    // opts.pending (Admins only, who approve sign-ups; H12): also follow the pending sign-ups live, so one stamped by a phone
    // whose clock is slow (older than the copy's "changed since" allowance) still shows. One more listener: 1 read per
    // waiting sign-up (1 when there are none) and 1 per change. Its rows win over the copy's for the same person; nothing
    // is drawn before the copy's first answer. If it fails, the copy alone is used, as before.
    function watch(store, opts, cb, onErr) {
        if (opts.all && opts.pending) {
            let copyRows = null, pending = [];
            const emit = () => {
                if (!copyRows) return;
                const m = new Map(copyRows.map(r => [r.id, r]));
                pending.forEach(r => { if (r.status === "pending") m.set(r.id, r); });
                cb([...m.values()]);
            };
            const stopCopy = watch(store, { all: true }, rows => { copyRows = rows; emit(); }, onErr);
            const stopPending = store.watchCol("users", { where: [["status", "==", "pending"]] }, rows => { pending = rows; emit(); },
                err => { console.warn("Couldn't follow new sign-ups:", err); if (pending.length) { pending = []; emit(); } });
            return () => { stopCopy(); try { stopPending(); } catch (e) { /* ignore */ } };
        }
        return Bundles.watchCopy(saneCopies(store), opts.all
            ? { copyCol: "peopleCopy", copyId: "all", liveCol: "users", canWrite: true, validFrom: VALID_FROM }
            : { copyCol: "peopleCopy", copyId: "active", liveCol: "users", where: [["status", "==", "active"]], canWrite: true, validFrom: VALID_FROM }, cb, onErr);
    }

    return { stamp, afterCommit, watch, setCanFix(fn) { canFix = fn; } };
})();
