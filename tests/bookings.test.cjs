// v6.5 (change 2): two bookers at once. Checks for the booking saves in public/js/jobs.js, the member's own day saves in
// public/js/availability.js, and the read-inside-the-save path in public/js/store.js (no browser, no Firebase).
// The real app files run in a fake page; the real Firestore store (store.js) talks to a fake Firestore kept in memory.
// Each two-people check uses TWO "devices" (two fake pages, each with its own screen copy) saving to the same records.
// Run: node tests/bookings.test.cjs
// STORE_SRC / CORE_SRC / BUNDLES_SRC / JOBS_SRC / AVAIL_SRC=<path> run the same checks against another copy of a file
// (e.g. the v6.3 one, to see which checks fail there).
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..", "public", "js");
const src = (name, env) => fs.readFileSync(process.env[env] || path.join(root, name), "utf8");
const SRC = {
    bundles: src("bundles.js", "BUNDLES_SRC"), people: src("people.js"), store: src("store.js", "STORE_SRC"), backup: src("backup.js"),
    core: src("core.js", "CORE_SRC"), avail: src("availability.js", "AVAIL_SRC"), jobs: src("jobs.js", "JOBS_SRC"), shows: src("shows.js")
};
// core.js: only the save path (log filter, Fv, commitOps), from the log list up to makeLog.
const coreSave = SRC.core.slice(SRC.core.indexOf("const LOG_SKIP_BOOKINGS"), SRC.core.indexOf("function makeLog("));
// One top-level function of a file, as written.
const grab = (s, name) => {
    const i = s.indexOf("function " + name + "(");
    if (i < 0) return "";
    let d = 0;
    for (let k = s.indexOf("{", i); k < s.length; k++) {
        if (s[k] === "{") d++;
        if (s[k] === "}" && !--d) return s.slice(s.lastIndexOf("\n", i) + 1, k + 1);
    }
    return "";
};

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const clone = o => JSON.parse(JSON.stringify(o));
const tick = () => new Promise(r => setTimeout(r, 0));
// A block of checks that crashes (e.g. on an older copy of a file) counts as one failed check, and the rest still run.
const section = async fn => { try { await fn(); } catch (e) { check("(a block of checks crashed: " + String((e && e.message) || e).split("\n")[0] + ")", false); } };
const hasRawMarker = v => !!v && typeof v === "object" && (typeof v.__fv === "string" || Object.values(v).some(hasRawMarker));

// ---------------------------------------------------------------- a fake Firestore (compat API, as store.js uses it)
// docs: "col/id" -> data. Sentinels are tagged objects; a raw Fv marker in a write is refused (it would be stored as is).
function fakeFirestore(docs) {
    const FieldValue = { arrayUnion: (...v) => ({ __au: v }), arrayRemove: (...v) => ({ __ar: v }), increment: n => ({ __inc: n }), delete: () => ({ __del: 1 }) };
    const isSentinel = v => !!v && typeof v === "object" && ("__au" in v || "__ar" in v || "__inc" in v || "__del" in v);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const put = (o, k, v) => {
        if (v && v.__au) o[k] = [...(Array.isArray(o[k]) ? o[k] : []), ...v.__au.filter(e => !(o[k] || []).some(y => same(y, e)))];
        else if (v && v.__ar) o[k] = (Array.isArray(o[k]) ? o[k] : []).filter(y => !v.__ar.some(e => same(y, e)));
        else if (v && typeof v === "object" && "__inc" in v) o[k] = (+o[k] || 0) + v.__inc;
        else if (v && v.__del) delete o[k];
        else if (v && typeof v === "object" && !Array.isArray(v) && !isSentinel(v)) { const base = {}; Object.entries(v).forEach(([kk, vv]) => put(base, kk, vv)); o[k] = base; }
        else o[k] = clone(v);
    };
    const merge = (o, d) => Object.entries(d).forEach(([k, v]) => {
        if (v && typeof v === "object" && !Array.isArray(v) && !isSentinel(v)) { if (!o[k] || typeof o[k] !== "object" || Array.isArray(o[k])) o[k] = {}; merge(o[k], v); }
        else put(o, k, v);
    });
    const db = {
        docs, reads: 0, gets: [], writes: [], txRuns: 0, retryNext: false, failNext: null,
        collection: c => { const q = f => ({ where: (k, o, v) => q([...f, [k, o, v]]), get: async () => { const ds = Object.entries(docs).filter(([p, d]) => d && p.startsWith(c + "/") && f.every(([k, o, v]) => o === "==" ? d[k] === v : (d[k] || []).includes(v))).map(([p, d]) => ({ id: p.slice(c.length + 1), data: () => JSON.parse(JSON.stringify(d)) })); return { docs: ds, size: ds.length, forEach: g => ds.forEach(g) }; } }); return { doc: id => ({ path: c + "/" + id, id, get: async () => { const d = docs[c + "/" + id] || (c === "users" ? { status: "active" } : null); return { id, exists: !!d, data: () => d && JSON.parse(JSON.stringify(d)) }; } }), ...q([]) }; },
        apply(w) {
            if (db.failNext) { const e = db.failNext; db.failNext = null; throw e; }
            w.forEach(([op, p, d]) => { if (hasRawMarker(d)) throw new Error("RAW MARKER WRITTEN " + p); });
            w.forEach(([op, p]) => { if (op === "update" && !(p in docs)) throw Object.assign(new Error("No document to update: " + p), { code: "not-found" }); });
            w.forEach(([op, p, d]) => {
                db.writes.push([op, p, d]);
                if (op === "delete") { delete docs[p]; return; }
                if (op === "set") docs[p] = {};
                if (op === "update") { Object.entries(d).forEach(([k, v]) => { const parts = k.split("."); let o = docs[p]; parts.slice(0, -1).forEach(x => { if (!o[x] || typeof o[x] !== "object") o[x] = {}; o = o[x]; }); put(o, parts[parts.length - 1], v); }); return; }
                if (!docs[p]) docs[p] = {};
                merge(docs[p], d);
            });
        },
        batch() { const w = []; return { set: (r, d, o) => w.push([o && o.merge ? "merge" : "set", r.path, d]), update: (r, d) => w.push(["update", r.path, d]), delete: r => w.push(["delete", r.path]), commit: async () => db.apply(w) }; },
        async runTransaction(fn) {
            // retryNext: the first attempt's writes are thrown away and it runs again (as Firestore does on contention)
            for (let attempt = 0; ; attempt++) {
                db.txRuns++;
                const w = [];
                const t = { get: async r => { db.reads++; db.gets.push(r.path); if (w.length) throw new Error("read after write"); return { id: r.id, exists: r.path in docs, data: () => clone(docs[r.path]) }; },
                    set: (r, d, o) => w.push([o && o.merge ? "merge" : "set", r.path, d]), update: (r, d) => w.push(["update", r.path, d]), delete: r => w.push(["delete", r.path]) };
                const out = await fn(t);
                if (db.retryNext && attempt === 0) { db.retryNext = false; continue; }
                db.apply(w);
                return out;
            }
        }
    };
    const firestore = () => db;
    firestore.FieldValue = FieldValue;
    return { db, firebase: { initializeApp() {}, auth: () => ({ onAuthStateChanged() {}, currentUser: null }), firestore } };
}

// ---------------------------------------------------------------- one device: the real app files in a fake page
// who: { uid, email, name, role }. Each device has its own screen copy (availGrid, monthJobs, availMine ...).
function device(db, who, opts) {
    opts = opts || {};
    const w = { notes: [], pushed: [], toasts: [], backup: [] };
    const ctx = {
        console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Math, Object, Array, String, Number, Error, URLSearchParams,
        location: { search: "", origin: "https://x", pathname: "/" }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        document: { addEventListener() {}, querySelectorAll: () => [] }, firebase: db.__firebase,
        APP: { who, w }
    };
    ctx.window = ctx;           // classic scripts: top-level var lands on window (STORE_KNOWS_FV / CORE_KNOWS_FV)
    ctx.window.APP_CONFIG = { firebase: {}, crewRoles: ["SE", "ST", "CRS"] };
    vm.createContext(ctx);
    const stripFlag = (s, flag) => opts.noFlag === flag ? s.replace(new RegExp("var " + flag + " = true;"), "") : s;
    const prelude = `
        let authUser = { uid: APP.who.uid, email: APP.who.email }, profile = { role: APP.who.role, casualId: APP.who.casualId || "" };
        let availMine = [], availGrid = [], users = [], reminders = [], shows = [], settings = { rosterLists: null }, currentView = "availability";
        const esc = s => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const lc = v => String(v === undefined || v === null ? "" : v).toLowerCase();
        const uniq = arr => Array.from(new Set(arr.filter(Boolean)));
        const memberBlind = () => false, monthPublished = () => true;
        const Release = { guard: async () => {}, stampReady: async () => {}, stampRefused: async () => false, copiesOn: () => false, rulesOk: () => true };
        let busyForm = null; const jobShowId = j => "job_" + j.id, showSaving = () => () => {}, alreadySaved = async () => false, formId = col => store.newId(col), onSubmit = () => {}, debounce = f => f, submitOnce = () => {};
        const PUBLISH_FROM = "2027-01", num0 = v => Number(v) || 0, listCrew = (m, u) => (u || []).slice();
        const crewRoles = () => window.APP_CONFIG.crewRoles, crewRoleChoices = () => crewRoles();
        const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
        const nowIso = () => new Date().toISOString(), today = () => "2026-12-01";
        const myEmail = () => APP.who.email, myName = () => APP.who.name;
        const meta = () => ({ updatedAt: nowIso(), updatedBy: myEmail() });
        const can = (m, f) => APP.who.role !== "Member" || (m === "avail" && (f === "edit" || f === "view" || f === "withdraw"));
        const isAdmin = () => false, effectivePerm = u => ({ avail: { edit: u.role !== "Admin" } });
        const fmtVenues = l => (l || []).join(" + "), jobVenueList = j => j && j.venues && j.venues.length ? j.venues : (j && j.venue ? [j.venue] : []);
        const venueTag = v => esc(v), venueStyle = () => "", findCrewHtml = () => "", fmtDateTime = v => v;
        const Combo = { register() {} };
        const $ = () => null, showModal = () => {}, closeDynModal = () => {}, focusSoon = () => {}, requestRender = () => {}, renderNavBadges = () => {};
        const toast = (msg, kind) => APP.w.toasts.push([msg, kind || ""]);
        const friendlyError = e => String((e && e.message) || e);
        let uiConfirm = async () => true;
        const makeLog = (action, a, ch, note) => ({ op: "set", col: "logs", id: "L" + Math.random().toString(36).slice(2, 9), data: { action, label: (a && a.label) || "", note: note || "" } });
    `;
    const harness = `
        Roster.note = n => APP.w.notes.push(n); Roster.push = m => APP.w.pushed.push(m);
        const __origFromOps = Backup.fromOps;
        Backup.fromOps = ops => { const out = __origFromOps(ops); APP.w.backup.push(...out); return out; };
        var store = createFirebaseStore();
        People.setCanFix(() => false);
        this.api = {
            set: (k, v) => eval(k + " = v"), get: k => eval(k),
            // the member's own live list answers (shell.js hands availMine the rows and remembers them in availMineSeen)
            mineArrives: rows => { availMine = rows; try { availMineSeen = rows; } catch (e) { /* older availability.js: no such flag */ } },
            saveDay, removeFromJob, deleteJob, addPersonToJob, setShowStatus, jobEditOp, freshly, sendNotes, toggleMyDay, bulkMine, setNoAvail, commitOps, jobsHtml, api_toggleCrewRole: toggleCrewRole,
            setPicker: fn => { openHoursPicker = fn; }, setConfirm: fn => { uiConfirm = fn; },
            row: (uid) => rosterPeople().find(r => r.uid === uid),
            Bundles, Backup: { fromOps: __origFromOps }, store
        };
    `;
    vm.runInContext([prelude, SRC.bundles, SRC.people, stripFlag(SRC.store, "STORE_KNOWS_FV"), SRC.backup, stripFlag(coreSave, "CORE_KNOWS_FV"),
        grab(SRC.shows, "jobShowCrewOps"), SRC.avail, SRC.jobs, harness].join("\n;\n"), ctx);
    const api = ctx.api;
    api.w = w;
    // Screen copy: what this device's listeners last delivered.
    api.load = (state) => Object.entries(state).forEach(([k, v]) => api.set(k, clone(v)));
    return api;
}

const M = "2026-12";
const BOOKER = { uid: "co", email: "co@x.com", name: "Farah", role: "Co-Admin" };
const BOOKER2 = { uid: "co2", email: "co2@x.com", name: "Wei", role: "Co-Admin" };
const MEMBER = { uid: "mem", email: "mem@x.com", name: "Marcus", role: "Member", casualId: "C1" };
const rec = (uid, extra) => ({ uid, month: M, name: uid === "mem" ? "Marcus" : uid, casualId: "C" + uid.length, avail: [], soft: [], conf: [], withdrawn: [], ...(extra || {}) });
const job = (title, day, crew, kind) => ({ kind: kind || "show", date: `${M}-${day}`, month: M, title, start: "14:00", end: "17:00", venue: "LT1", manpower: [],
    crew: (crew || []).map(u => ({ uid: u, name: u, casualId: "", role: "ST" })), crewUids: crew || [] });
const world = docs => { const f = fakeFirestore(docs); f.db.__firebase = f.firebase; return f.db; };
// What a device's listeners would hand it now: every avail record of the month, the month's jobs, my own records.
const grid = db => Object.entries(db.docs).filter(([p]) => p.startsWith("avail/")).map(([p, d]) => ({ id: p.slice(6), ...clone(d) }));
const jobsOf = db => Object.entries(db.docs).filter(([p]) => p.startsWith("jobs/")).map(([p, d]) => ({ id: p.slice(5), ...clone(d) }));
const screen = (db, extra) => ({ availMonth: M, availGrid: grid(db), monthJobs: jobsOf(db), ...(extra || {}) });
const mine = (db, uid) => grid(db).filter(d => d.uid === uid);
const people = [{ id: "mem", role: "Member", status: "active", displayName: "Marcus", casualId: "C1" }, { id: "mem2", role: "Member", status: "active", displayName: "Nina", casualId: "C2" }];

(async () => {
    // ============================================================ two people saving at once
    // (a) two bookers book different days for the same person, both from the same (old) screen copy
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10", "12"] }), "jobs/J1": job("First", "10"), "jobs/J2": job("Second", "12") });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        const okA = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs").find(j => j.id === "J1"), role: "ST" }, []);
        const okB = await B.saveDay(B.row("mem"), "12", "C", { job: B.get("monthJobs").find(j => j.id === "J2"), role: "ST" }, []);
        const d = db.docs["avail/mem_2026-12"];
        check("two people (a): two bookers book different days for one person: both bookings stay", okA && okB && d.soft.includes("10") && d.conf.includes("12") && d.avail.includes("10") && d.avail.includes("12"));
    });
    // (a, no read step) the same onto maintenance calls: the day is decided on the stored record (1 read)
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10", "12"], soft: ["12"] }), "jobs/K1": job("Call 1", "10", [], "maint"), "jobs/K2": job("Call 2", "12", [], "maint") });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        const reads0 = db.reads;
        await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs").find(j => j.id === "K1"), role: "ST" }, []);
        await B.saveDay(B.row("mem"), "12", "C", { job: B.get("monthJobs").find(j => j.id === "K2"), role: "ST" }, []);
        const d = db.docs["avail/mem_2026-12"];
        check("two people (a): two bookers book different days onto calls (the stored month is read): both stay", d.soft.join() === "10" && d.conf.join() === "12" && d.avail.length === 2
            && db.reads - reads0 === 4);
    });
    // (b) a booker books a day while the member (same old copy) saves a free day
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("First", "10") });
        const A = device(db, BOOKER), Mm = device(db, MEMBER);
        A.load(screen(db, { users: people })); Mm.load({ availMonth: M }); Mm.mineArrives(mine(db, "mem"));
        Mm.setPicker(o => o.onSave(""));
        await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        await Mm.toggleMyDay("15");                       // the member's screen still shows the 10th as free
        const d = db.docs["avail/mem_2026-12"];
        check("two people (b): a booker's booking and the member's free day saved at once: both stay", d.soft.includes("10") && d.avail.includes("10") && d.avail.includes("15"));
    });
    // (c) two bookers add different people to the same show
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "avail/mem2_2026-12": rec("mem2", { avail: ["10"] }), "jobs/J1": job("Gig", "10", ["co"]) });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        await A.addPersonToJob(A.get("monthJobs")[0], "mem", "st");
        await B.addPersonToJob(B.get("monthJobs")[0], "mem2", "se");
        const j = db.docs["jobs/J1"];
        check("two people (c): two bookers add different people to one show: everyone stays on it",
            ["co", "mem", "mem2"].every(u => j.crewUids.includes(u) && j.crew.some(c => c.uid === u)) && j.crew.length === 3);
    });
    // (d) one booker puts a person on show A while another puts them on show B the same day: the second is refused
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("Show A", "10"), "jobs/J2": job("Show B", "10"), "jobs/K1": job("Call", "10", [], "maint") });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        const okA = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs").find(j => j.id === "J1"), role: "ST" }, []);
        const okB = await B.saveDay(B.row("mem"), "10", "S", { job: B.get("monthJobs").find(j => j.id === "J2"), role: "ST" }, []);
        check("two people (d): the first booking onto show A is saved", okA === true && db.docs["jobs/J1"].crewUids.includes("mem"));
        check("two people (d): the second booker (screen still shows the day free) is refused with a plain message", okB === false && !db.docs["jobs/J2"].crewUids.includes("mem")
            && B.w.toasts.some(([t, k]) => k === "err" && /booked on that day a moment ago/.test(t)) && B.w.notes.length === 0);
        const B2 = device(db, BOOKER2); B2.load(screen(db, { users: people }));
        const okC = await B2.saveDay(B2.row("mem"), "10", "S", { job: B2.get("monthJobs").find(j => j.id === "K1"), role: "ST" }, B2.get("monthJobs").filter(j => j.id === "J1"));
        check("two people (d): a maintenance call on top of the show is still allowed", okC === true && db.docs["jobs/K1"].crewUids.includes("mem"));
    });
    // (e) booking onto a show deleted meanwhile is refused, and no booking notice is handed to Roster
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("Gone", "10") });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        await A.deleteJob(A.get("monthJobs")[0]);
        const logsBefore = Object.keys(db.docs).filter(k => k.startsWith("logs/")).length;
        const ok = await B.addPersonToJob(B.get("monthJobs")[0], "mem", "st");
        check("two people (e): booking onto a show deleted meanwhile is refused", ok === false && !db.docs["avail/mem_2026-12"].soft.includes("10") && !("jobs/J1" in db.docs));
        check("two people (e): ...with a plain message, no log line, and no booking notice handed to Roster",
            B.w.toasts.some(([t, k]) => k === "err" && /deleted a moment ago/.test(t)) && B.w.notes.length === 0 && B.w.pushed.length === 0
            && Object.keys(db.docs).filter(k => k.startsWith("logs/")).length === logsBefore);
    });
    // (f) deleting a show whose crew changed since the editor opened is refused
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"], soft: ["10"] }), "avail/mem2_2026-12": rec("mem2", { avail: ["10"] }), "jobs/J1": job("Gig", "10", ["mem"]) });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        const opened = B.get("monthJobs")[0];             // B opens the editor (crew: mem)
        await A.addPersonToJob(A.get("monthJobs")[0], "mem2", "st");
        const ok = await B.deleteJob(opened);
        check("two people (f): deleting a show whose crew changed since the editor opened is refused", ok === false && "jobs/J1" in db.docs
            && db.docs["avail/mem2_2026-12"].soft.includes("10") && B.w.toasts.some(([t, k]) => k === "err" && /open it again/.test(t)) && B.w.notes.length === 0);
        const B2 = device(db, BOOKER2); B2.load(screen(db, { users: people }));
        const ok2 = await B2.deleteJob(B2.get("monthJobs")[0]);
        check("two people (f): with the crew as stored, the show is deleted and both people's days cleared", ok2 === true && !("jobs/J1" in db.docs)
            && !db.docs["avail/mem_2026-12"].soft.includes("10") && !db.docs["avail/mem2_2026-12"].soft.includes("10") && B2.w.notes.length === 2);
    });
    // (g) K1: the member's day pop-up opened before a booker's save does not undo it (the new record has reached the member's screen)
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["05", "10"], times: { "05": "10:00-12:00" } }), "jobs/J1": job("Gig", "10") });
        const A = device(db, BOOKER), Mm = device(db, MEMBER);
        A.load(screen(db, { users: people })); Mm.load({ availMonth: M }); Mm.mineArrives(mine(db, "mem"));
        let onSave = null;
        Mm.setPicker(o => { onSave = o.onSave; });
        await Mm.toggleMyDay("12");                       // the pop-up is open
        await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        Mm.mineArrives(mine(db, "mem"));                 // the member's listener delivers the booked record
        await onSave("14:00-23:00");
        const d = db.docs["avail/mem_2026-12"];
        check("two people (g): a member's pop-up opened before a booking does not undo it (K1)", d.soft.includes("10") && d.avail.includes("10") && d.avail.includes("12"));
        check("two people (g): ...the hours of the day picked are saved and the others kept", d.times["12"] === "14:00-23:00" && d.times["05"] === "10:00-12:00");
        // Withdraw question open on the soft-booked 10th while a booker books the 20th (a day the member had marked free)
        db.docs["avail/mem_2026-12"].avail.push("20");
        db.docs["jobs/J2"] = job("Gig 2", "20");
        Mm.mineArrives(mine(db, "mem")); A.load(screen(db, { users: people }));
        let release = null;
        Mm.setConfirm(() => new Promise(r => { release = r; }));
        const p = Mm.toggleMyDay("10");
        await tick();
        await A.saveDay(A.row("mem"), "20", "S", { job: A.get("monthJobs").find(j => j.id === "J2"), role: "ST" }, []);
        Mm.mineArrives(mine(db, "mem"));
        release(true); await p;
        const d2 = db.docs["avail/mem_2026-12"];
        check("two people (g): withdrawing from one day keeps a booking made while the question was open", !d2.soft.includes("10") && d2.withdrawn.includes("10") && d2.soft.includes("20") && d2.avail.includes("20"));
    });
    // (h) B8: removing someone from a show clears their STORED day, also when this device hasn't loaded their month
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"], soft: ["10"] }), "jobs/J1": job("Gig", "10", ["mem"]) });
        const A = device(db, BOOKER);
        A.load({ availMonth: M, availGrid: [], monthJobs: jobsOf(db), users: people });   // the grid hasn't loaded (or shows another month)
        const ok = await A.removeFromJob(A.get("monthJobs")[0], "mem", "Marcus");
        const d = db.docs["avail/mem_2026-12"];
        check("two people (h): removing someone clears their stored day even when their month isn't loaded here (B8)", ok === true && !d.soft.includes("10") && !db.docs["jobs/J1"].crewUids.includes("mem"));
        check("two people (h): ...and the cancellation notice is handed over after the save", A.w.notes.length === 1 && A.w.notes[0].now === "-" && A.w.notes[0].day === 10);
        // and a booker's removal does not touch a day booked by someone else meanwhile on another month record
        const db2 = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("Gig", "10", ["mem"]) });
        const A2 = device(db2, BOOKER); A2.load({ availMonth: M, availGrid: [], monthJobs: jobsOf(db2), users: people });
        await A2.removeFromJob(A2.get("monthJobs")[0], "mem", "Marcus");
        check("two people (h): removing someone whose stored day isn't booked writes no day change and no notice", A2.w.notes.length === 0
            && !db2.writes.some(([op, p]) => p === "avail/mem_2026-12"));
    });
    // Rule 3: a confirmed day stays confirmed, whatever the screen of the person adding something still shows
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"], soft: ["10"] }), "jobs/J1": job("Gala", "10", ["mem"]), "jobs/K1": job("Call", "10", [], "maint") });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        await B.saveDay(B.row("mem"), "10", "C", null, B.get("monthJobs").filter(j => j.id === "J1"));
        let release = null; A.setConfirm(() => new Promise(r => { release = r; }));       // "These times overlap" stays open on A
        const p = A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs").find(j => j.id === "K1"), role: "ST" }, A.get("monthJobs").filter(j => j.id === "J1"));
        for (let i = 0; i < 20 && !release; i++) await tick();
        if (release) release(true);
        const ok = await p, d = db.docs["avail/mem_2026-12"], last = Object.values(db.docs).filter(x => x.action && x.label && /Marcus/.test(x.label)).map(x => x.action);
        check("confirmed stays confirmed: a call added from an older screen leaves the day confirmed", ok === true && d.conf.join() === "10" && !d.soft.length && db.docs["jobs/K1"].crewUids.includes("mem") && db.docs["jobs/J1"].crew[0].st === "C");
        check("...the log and the message say so, and no 'soft booked' notice goes out", !last.includes("Soft booked") && last.filter(a => a === "Booking confirmed").length === 2 && A.w.toasts.some(([t]) => /Confirmed/.test(t)) && A.w.notes.length === 0);
        const C = device(db, BOOKER2); C.load({ ...screen(db, { users: people }), availGrid: [rec("mem", { id: "mem_2026-12", avail: ["10"], soft: ["10"] })] });
        const ok2 = await C.saveDay(C.row("mem"), "10", "", null, []);
        check("...and a day that was confirmed a moment ago can't be cleared from a screen that doesn't show it", ok2 === false && db.docs["avail/mem_2026-12"].conf.join() === "10" && C.w.toasts.some(([t]) => /changed a moment ago|was confirmed for that day/.test(t)));
    });
    // Taken off a show while someone else puts them on a call the same day
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"], soft: ["10"] }), "jobs/J1": job("Gala", "10", ["mem"]), "jobs/K1": job("Call", "10", [], "maint"), "jobs/J9": job("Other", "11", ["mem"]) });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        A.load(screen(db, { users: people })); B.load(screen(db, { users: people }));
        A.setConfirm(async () => { await B.saveDay(B.row("mem"), "10", "S", { job: B.get("monthJobs").find(j => j.id === "K1"), role: "ST" }, B.get("monthJobs").filter(j => j.id === "J1")); return true; });
        const ok = await A.removeFromJob(A.get("monthJobs").find(j => j.id === "J1"), "mem", "Marcus"), d = db.docs["avail/mem_2026-12"];
        check("taken off a show: the day stays booked when they were put on a call meanwhile", ok === true && d.soft.join() === "10" && !db.docs["jobs/J1"].crewUids.length && db.docs["jobs/K1"].crewUids.includes("mem"));
        const A2 = device(db, BOOKER); A2.load({ ...screen(db, { users: people }), monthJobs: jobsOf(db).filter(j => j.id === "K1") });
        db.docs["jobs/J2"] = job("New", "10", ["mem"]); db.docs["jobs/J2"].crew[0].st = "C";
        await A2.deleteJob(A2.get("monthJobs")[0]);
        check("a call deleted: the day takes the status of the show the database still has", db.docs["avail/mem_2026-12"].conf.join() === "10" && !db.docs["avail/mem_2026-12"].soft.length && !("jobs/K1" in db.docs));
    });
    // ---------- v7.3.4: what an older screen may not do any more ----------
    const booked = (uid, kind, day) => rec(uid, { avail: [day || "10"], [kind === "C" ? "conf" : "soft"]: [day || "10"] });
    const st = (db, id) => Object.fromEntries((db.docs["jobs/" + id].crew || []).map(c => [c.uid, c.st || ""]));
    const withSt = (j, sts) => { j.crew.forEach(c => { c.st = sts[c.uid]; }); return j; };
    const trio = [...people, { id: "mem3", role: "Member", status: "active", displayName: "Omar", casualId: "C3" }];
    await section(async () => {       // Confirm all from a screen that shows two of the three
        const make = () => world({ "avail/mem_2026-12": booked("mem", "S"), "avail/mem2_2026-12": booked("mem2", "S"), "avail/mem3_2026-12": booked("mem3", "S"), "jobs/J1": withSt(job("Gala", "10", ["mem", "mem2"]), { mem: "S", mem2: "S" }) });
        const add = db => { const j = db.docs["jobs/J1"]; j.crew.push({ uid: "mem3", name: "Omar", casualId: "", role: "ST", st: "S" }); j.crewUids.push("mem3"); j.updatedAt = "later"; };
        let db = make(), A = device(db, BOOKER), asked = [];
        A.load(screen(db, { users: trio })); add(db);
        A.setConfirm(async o => { asked.push(o.message); return false; });
        await A.setShowStatus(A.get("monthJobs")[0], "C");
        check("Confirm all: someone added since is shown first, and nothing is saved when the answer is no", asked.length === 1 && /Omar was added/.test(asked[0]) && Object.values(st(db, "J1")).every(x => x === "S") && !db.docs["avail/mem_2026-12"].conf.length && !A.w.toasts.length);
        A.setConfirm(async () => true);
        await A.setShowStatus(A.get("monthJobs")[0], "C");
        check("Confirm all: ...and with yes all three are Confirmed, on the show and on their day, and the message says three", Object.values(st(db, "J1")).join() === "C,C,C" && ["mem", "mem2", "mem3"].every(u => db.docs[`avail/${u}_2026-12`].conf.join() === "10") && A.w.toasts.some(([t]) => /all 3 are Confirmed/.test(t)) && A.w.notes.length === 3);
        db = make(); A = device(db, BOOKER); A.load(screen(db, { users: trio }));
        db.docs["avail/mem2_2026-12"] = rec("mem2", { avail: [], withdrawn: ["10"] });
        await A.setShowStatus(A.get("monthJobs")[0], "C");
        check("Confirm all: someone who withdrew is left alone and named; the message gives the true count", db.docs["avail/mem2_2026-12"].withdrawn.join() === "10" && st(db, "J1").mem2 === "S" && A.w.toasts.some(([t]) => /1 of 2 is Confirmed/.test(t) && /mem2 withdrew/.test(t)));
        db = make(); db.docs["avail/mem_2026-12"] = booked("mem", "C"); db.docs["jobs/K1"] = withSt(job("Call", "10", ["mem"], "maint"), { mem: "C" });
        A = device(db, BOOKER); A.load(screen(db, { users: trio }));
        await A.setShowStatus(A.get("monthJobs").find(j => j.id === "J1"), "C");
        check("Confirm all: someone whose day was already Confirmed by a call is told about the show too", A.w.notes.some(n => n.uid === "mem" && n.now === "C"));
    });
    await section(async () => {       // Set to not confirmed, with a call confirmed on another device meanwhile
        const db = world({ "avail/mem_2026-12": booked("mem", "C"), "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: "C" }), "jobs/K1": job("Call", "10", [], "maint") });
        const A = device(db, BOOKER); A.load(screen(db, { users: people }));
        const k = db.docs["jobs/K1"]; k.crew = [{ uid: "mem", name: "Marcus", role: "ST", st: "C" }]; k.crewUids = ["mem"];
        await A.setShowStatus(A.get("monthJobs").find(j => j.id === "J1"), "S");
        check("Set to not confirmed: the day stays Confirmed for the call this screen did not know about", st(db, "J1").mem === "S" && db.docs["avail/mem_2026-12"].conf.join() === "10" && !db.docs["avail/mem_2026-12"].soft.length);
    });
    await section(async () => {       // removal from an old screen
        const db = world({ "avail/mem_2026-12": booked("mem", "C"), "jobs/J1": job("Old", "10", []), "jobs/J2": withSt(job("New", "10", ["mem"]), { mem: "C" }) });
        const A = device(db, BOOKER); A.load({ ...screen(db, { users: people }), monthJobs: [{ ...job("Old", "10", ["mem"]), id: "J1" }] });
        const ok = await A.removeFromJob(A.get("monthJobs")[0], "mem", "Marcus"), d = db.docs["avail/mem_2026-12"];
        check("Remove, from an old screen: a day Confirmed for another show by now stays Confirmed", ok === true && d.conf.join() === "10" && db.docs["jobs/J2"].crewUids.join() === "mem" && A.w.toasts.some(([t]) => /already taken off/.test(t)) && !A.w.notes.length);
        // the record changes between the look and the save: looked at again
        const db2 = world({ "avail/mem_2026-12": { ...booked("mem", "S"), updatedAt: "t1" }, "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: "S" }), "jobs/K1": job("Call", "10", [], "maint") });
        const B = device(db2, BOOKER); B.load(screen(db2, { users: people }));
        const real = B.store.getAll; let n = 0;
        B.store.getAll = async (...a) => { const r = await real(...a); if (a[0] === "jobs" && !n++) { const k = db2.docs["jobs/K1"]; k.crew = [{ uid: "mem", name: "Marcus", role: "ST", st: "C" }]; k.crewUids = ["mem"]; k.updatedAt = "t2"; Object.assign(db2.docs["avail/mem_2026-12"], { soft: [], conf: ["10"], updatedAt: "t2" }); } return r; };
        const ok2 = await B.removeFromJob(B.get("monthJobs").find(j => j.id === "J1"), "mem", "Marcus"), d2 = db2.docs["avail/mem_2026-12"];
        check("Remove: a call confirmed in the same instant keeps the day Confirmed (looked at again)", ok2 === true && n >= 2 && d2.conf.join() === "10" && !d2.soft.length && !db2.docs["jobs/J1"].crewUids.length);
    });
    await section(async () => {       // a status change keeps the rest of the crew line
        const db = world({ "avail/mem_2026-12": booked("mem", "S"), "jobs/J1": withSt(job("Gala", "10", ["mem", "mem2"]), { mem: "S", mem2: "S" }) });
        const A = device(db, BOOKER); A.load(screen(db, { users: people }));
        Object.assign(db.docs["jobs/J1"].crew[0], { role: "SE", gear: "x2 HH", ct: [{ from: "03:30", to: "12:00" }], intern: true });
        const ok = await A.saveDay(A.row("mem"), "10", "C", null, A.get("monthJobs")), e = db.docs["jobs/J1"].crew[0];
        check("Soft to Confirmed: the role, call times, gear note and Intern tick someone else just saved stay, and so does the order", ok === true && e.uid === "mem" && e.st === "C" && e.role === "SE" && e.gear === "x2 HH" && e.intern === true && e.ct.length === 1 && db.docs["jobs/J1"].crew[1].st === "S");
        const db2 = world({ "avail/mem_2026-12": booked("mem", "S"), "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: "S" }), "jobs/K1": withSt(job("Call", "10", ["mem"], "maint"), { mem: "S" }) });
        const B = device(db2, BOOKER); B.load(screen(db2, { users: people })); let q = "";
        B.setConfirm(async o => { q = o.message; return false; });
        const no = await B.saveDay(B.row("mem"), "10", "C", null, B.get("monthJobs"));
        check("Soft to Confirmed on a day with a show and a call: asks first and names both; no = nothing saved", no === false && /Gala/.test(q) && /Call/.test(q) && st(db2, "J1").mem === "S" && db2.docs["avail/mem_2026-12"].soft.join() === "10");
        // the show was swapped on another device
        const C = device(db2, BOOKER2); C.load(screen(db2, { users: people }));
        db2.docs["jobs/J3"] = withSt(job("Swapped", "10", ["mem"]), { mem: "C" }); db2.docs["jobs/J1"].crew = []; db2.docs["jobs/J1"].crewUids = [];
        const no2 = await C.saveDay(C.row("mem"), "10", "", null, C.get("monthJobs"));
        check("Clear booking from an old screen is refused once their shows changed", no2 === false && db2.docs["avail/mem_2026-12"].soft.join() === "10" && db2.docs["jobs/J3"].crewUids.join() === "mem");
    });
    await section(async () => {       // Edit window: Soft, with a call confirmed meanwhile
        const db = world({ "avail/mem_2026-12": booked("mem", "C"), "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: "C" }), "jobs/K1": job("Call", "10", [], "maint") });
        const A = device(db, BOOKER); A.load(screen(db, { users: people }));
        const op = A.jobEditOp(A.get("monthJobs").find(j => j.id === "J1"), {}, { mem: { st: "S" } }, []);
        const k = db.docs["jobs/K1"]; k.crew = [{ uid: "mem", name: "Marcus", role: "ST", st: "C" }]; k.crewUids = ["mem"];
        await A.freshly(async () => { await op.ready(); await A.commitOps([op]); });
        check("Edit window, Confirmed to Soft: the day stays Confirmed for a call confirmed meanwhile", st(db, "J1").mem === "S" && db.docs["avail/mem_2026-12"].conf.join() === "10");
        op.settle({ uid: "mem", f: "st", stored: db.docs["jobs/J1"] }, false);
        let bad = null; try { await op.ready(); await A.commitOps([op]); } catch (e) { bad = e; }
        check("Edit window: keeping theirs for the only change does not break the save", bad === null && op.empty());
    });
    // Crew role ticks (Availability > Team): two bookers tick different roles for one person from the same old copy
    await section(async () => {
        const db = world({ "crewRoles/all": { roles: { mem: ["SE"] }, updatedAt: "t0", updatedBy: "x" } });
        const A = device(db, BOOKER), B = device(db, BOOKER2);
        [A, B].forEach(X => X.load({ availMonth: M, crewRoleMap: clone(db.docs["crewRoles/all"].roles), users: people }));
        await A.api_toggleCrewRole("mem", "ST");
        await B.api_toggleCrewRole("mem", "CRS");
        const r = db.docs["crewRoles/all"].roles.mem;
        check("crew roles: two bookers ticking different roles for one person at once: both ticks stay", r.includes("SE") && r.includes("ST") && r.includes("CRS") && r.length === 3);
        const C = device(db, BOOKER); C.load({ availMonth: M, crewRoleMap: clone(db.docs["crewRoles/all"].roles), users: people });
        await C.api_toggleCrewRole("mem", "SE");
        check("crew roles: unticking takes only that role off", db.docs["crewRoles/all"].roles.mem.sort().join() === "CRS,ST");
    });
    // Month not loaded: the member's own list hasn't answered yet (first paint, slow network, or it failed to load)
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10", "11"], soft: ["10"], times: { "11": "09:00-12:00" } }) });
        const Mm = device(db, MEMBER);
        Mm.load({ availMonth: M });                      // nothing has arrived: the calendar shows an empty month
        let asked = 0;
        Mm.setPicker(o => { asked++; o.onSave(""); });
        await Mm.toggleMyDay("15");
        await Mm.bulkMine("all");
        await Mm.setNoAvail(M, true);
        const d = db.docs["avail/mem_2026-12"];
        check("month not loaded: a member's day saves before their own records have arrived write nothing over the stored month",
            d.soft.join() === "10" && d.avail.join() === "10,11" && d.times["11"] === "09:00-12:00" && !d.noAvail && db.writes.length === 0 && asked === 0
            && Mm.w.toasts.some(([t, k]) => k === "err" && /Still loading your availability/.test(t)));
        Mm.mineArrives([]);                              // the list answers: no record for a month that truly has none
        Mm.set("availMonth", "2027-01");
        await Mm.toggleMyDay("15");
        await new Promise(r => setTimeout(r, 20));   // the picker's save is not waited for (v7.3: it reads the record first)
        const n = db.docs["avail/mem_2027-01"];
        check("month not loaded: once the list has answered, a month with no record is created as before", n && n.avail.join() === "15" && n.uid === "mem" && n.soft.length === 0);
    });
    // A free day booked for someone whose month record does not exist yet (B8 read path creates it)
    await section(async () => {
        const db = world({ "jobs/J1": job("Gig", "10") });
        const A = device(db, BOOKER);
        A.load(screen(db, { users: people }));
        const ok = await A.addPersonToJob(A.get("monthJobs")[0], "mem2", "st");
        const d = db.docs["avail/mem2_2026-12"];
        check("booking someone with no month record yet creates it with that day", ok !== false && d && d.soft.join() === "10" && d.avail.join() === "10" && d.uid === "mem2" && d.month === M);
    });

    // ============================================================ v7.3.4: someone withdrew, or their day changed, while a booker's window was open
    await section(async () => {
        const withdrew = async (go, kind = "S") => {
            const db = world({ "avail/mem_2026-12": booked("mem", kind), "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: kind }), "jobs/J2": job("Empty", "10"), "jobs/K1": job("Call", "10", [], "maint") });
            const A = device(db, BOOKER); A.load(screen(db, { users: people }));
            Object.assign(db.docs["avail/mem_2026-12"], { soft: [], withdrawn: ["10"], updatedAt: "t9" });
            const ok = await go(A), d = db.docs["avail/mem_2026-12"];
            return ok === false && d.withdrawn.join() === "10" && !d.soft.length && !d.conf.length && A.w.notes.length === 0;
        };
        const J = (A, id) => A.get("monthJobs").find(j => j.id === id), on = A => A.get("monthJobs").filter(j => j.id === "J1");
        check("withdrew while the day window was open: Confirmed + Save is refused", await withdrew(A => A.saveDay(A.row("mem"), "10", "C", null, on(A))));
        check("...adding a call too", await withdrew(A => A.saveDay(A.row("mem"), "10", "S", { job: J(A, "K1"), role: "ST" }, on(A))));
        check("...and adding a show, when the soft day had none", await withdrew(A => A.saveDay(A.row("mem"), "10", "S", { job: J(A, "J2"), role: "ST" }, [])));
        // set to Soft elsewhere; the old screen still says Confirmed and adds a Soft call
        const db = world({ "avail/mem_2026-12": booked("mem", "C"), "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: "C" }), "jobs/K1": job("Call", "10", [], "maint") });
        const A = device(db, BOOKER); A.load(screen(db, { users: people }));
        db.docs["jobs/J1"].crew[0].st = "S"; db.docs["jobs/J1"].updatedAt = "t9"; Object.assign(db.docs["avail/mem_2026-12"], { conf: [], soft: ["10"], updatedAt: "t9" });
        const ok = await A.saveDay(A.row("mem"), "10", "S", { job: J(A, "K1"), role: "ST" }, on(A)), d = db.docs["avail/mem_2026-12"];
        check("set to Soft elsewhere: an old screen that adds a Soft call doesn't make the day Confirmed again", ok === true && d.soft.join() === "10" && !d.conf.length && st(db, "J1").mem === "S" && st(db, "K1").mem === "S");
        // the call itself was confirmed elsewhere; the old screen adds the same person to it as Soft
        const db2 = world({ "avail/mem_2026-12": booked("mem", "S"), "jobs/J1": withSt(job("Gala", "10", ["mem"]), { mem: "S" }), "jobs/K1": job("Call", "10", [], "maint") });
        const B = device(db2, BOOKER); B.load(screen(db2, { users: people }));
        db2.docs["jobs/K1"] = { ...withSt(job("Call", "10", ["mem"], "maint"), { mem: "C" }), updatedAt: "t9" }; Object.assign(db2.docs["avail/mem_2026-12"], { soft: [], conf: ["10"], updatedAt: "t9" });
        await B.saveDay(B.row("mem"), "10", "S", { job: J(B, "K1"), role: "ST" }, on(B)); const d2 = db2.docs["avail/mem_2026-12"];
        check("a call confirmed elsewhere stays Confirmed when an old screen adds the same person to it as Soft", st(db2, "K1").mem === "C" && d2.conf.join() === "10" && !d2.soft.length && db2.docs["jobs/K1"].crew.length === 1);
    });

    // ============================================================ K2: notices only after a save went through
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10", "11"] }), "jobs/J1": job("Gig", "10") });
        const A = device(db, BOOKER);
        A.load(screen(db, { users: people }));
        db.failNext = Object.assign(new Error("Connection lost"), { code: "unavailable" });
        const ok = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        check("K2: a save that fails hands no booking notice to Roster", ok === false && A.w.notes.length === 0 && A.w.pushed.length === 0);
        const ok2 = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        check("K2: the same save that goes through hands over exactly one notice", ok2 === true && A.w.notes.length === 1 && A.w.notes[0].now === "S" && A.w.notes[0].uid === "mem" && A.w.pushed.join() === M);
    });

    // ============================================================ K6: the Shows list looks people up on the whole roster
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "avail/mem2_2026-12": rec("mem2", { avail: ["10"] }), "jobs/J1": job("Jazz Night", "10") });
        const A = device(db, BOOKER);
        A.load(screen(db, { users: people, availQuery: "jazz" }));      // searching the Shows list for the show
        const html = A.jobsHtml();
        check("K6: searching the Shows list for a show keeps everyone free that day in its add-person list", /data-jb-person[\s\S]*value="mem"[\s\S]*value="mem2"/.test(html));
    });

    // ============================================================ Backup: a booking save sends nothing odd to the backup Sheet
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("Gig", "10"), "shows/job_J1": { jobId: "J1", status: "out", crewUids: [], title: "Gig" } });
        const A = device(db, BOOKER);
        A.load(screen(db, { users: people, shows: [{ id: "job_J1", status: "out", jobId: "J1", crewUids: [] }] }));
        await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        const items = A.w.backup;
        check("Backup: a booking save sends only ordinary records (no read step, no change marker, no booking record)",
            items.every(i => ["log", "show"].includes(i.kind) && i.id && !hasRawMarker(i.data)) && !items.some(i => i.kind === "avail" || i.kind === "job"));
        check("Backup: the show's sign-out list built inside the save is still mirrored, with the crew as written",
            items.some(i => i.kind === "show" && i.id === "job_J1" && (i.data.crewUids || []).join() === "mem") && db.docs["shows/job_J1"].crewUids.join() === "mem");
        const raw = A.Backup.fromOps([{ op: "read", reads: [["jobs", "J1"]], build: () => [] }, { op: "update", col: "avail", id: "x", data: { soft: A.Bundles.Fv.union("01") } }]);
        check("Backup: fromOps ignores a read step and a booking record with a change marker", Array.isArray(raw) && raw.length === 0);
    });

    // ============================================================ store.js: the read-inside-the-save path (fake Firestore)
    await section(async () => {
        const db = world({ "avail/a_2026-12": rec("a", { avail: ["01"] }), "jobs/J1": job("Gig", "01", ["x"]) });
        const A = device(db, BOOKER);
        const F = A.Bundles.Fv;
        const built = [];
        const op = { op: "read", reads: [["jobs", "J1"], ["avail", "a_2026-12"], ["avail", "nobody_2026-12"]], build: docs => { built.push(docs); return [
            { op: "update", col: "jobs", id: "J1", data: { crewUids: F.union("a"), n: (docs[0].crewUids || []).length } },
            { op: "update", col: "avail", id: "a_2026-12", data: { soft: F.union("01"), withdrawn: F.remove("01") } }]; } };
        const reads0 = db.reads;
        const res = await A.store.commit([op, { op: "set", col: "logs", id: "L1", data: { action: "x" } }]);
        check("store: each listed record is read once with tx.get inside the save", db.reads - reads0 === 3 && db.gets.slice(-3).join() === "jobs/J1,avail/a_2026-12,avail/nobody_2026-12");
        check("store: build gets each record as { id, ...data } (or null when there is none)", built[0][0].id === "J1" && built[0][0].title === "Gig" && built[0][1].id === "a_2026-12" && built[0][2] === null);
        const txw = db.writes.slice(-3);
        check("store: the writes carry array-union / array-remove sentinels, never a raw change marker",
            txw.some(([op, p, d]) => p === "jobs/J1" && d.crewUids && d.crewUids.__au) && txw.some(([op, p, d]) => p === "avail/a_2026-12" && d.soft.__au && d.withdrawn.__ar)
            && !txw.some(([op, p, d]) => hasRawMarker(d)) && db.docs["jobs/J1"].crewUids.join() === "x,a" && db.docs["avail/a_2026-12"].soft.join() === "01");
        check("store: the plain ops are written in the same transaction, and the built ops come back for the backup", "logs/L1" in db.docs && res && res.built.length === 2);
        const w0 = db.writes.length, txr = db.txRuns;
        let err = null;
        try { await A.store.commit([{ op: "set", col: "logs", id: "L2", data: { action: "x" } }, { op: "read", reads: [["jobs", "J1"]], build: () => { throw new Error("Refused: changed meanwhile"); } }]); } catch (e) { err = e; }
        check("store: a build that throws writes nothing, and its error reaches the caller unchanged", err && err.message === "Refused: changed meanwhile" && db.writes.length === w0 && !("logs/L2" in db.docs) && db.txRuns === txr + 1);
        // a transaction that Firestore runs again builds again from what is stored then, with the same result for the same records
        db.retryNext = true;
        let runs = 0;
        const res2 = await A.store.commit([{ op: "read", reads: [["avail", "a_2026-12"]], build: ([d]) => { runs++; return [{ op: "update", col: "avail", id: "a_2026-12", data: { avail: F.union("02"), seen: d.avail.length } }]; } }]);
        check("store: a retried build gives the same result, written once", runs === 2 && db.docs["avail/a_2026-12"].avail.join() === "01,02" && db.docs["avail/a_2026-12"].seen === 1 && res2.built.length === 1);
        // a plain save with markers but no read step uses the batch path, with sentinels
        const txr2 = db.txRuns;
        await A.store.commit([{ op: "merge", col: "crewRoles", id: "all", data: { roles: { mem: F.union("SE") } } }]);
        check("store: a list change with no read step is a plain batch write with sentinels", db.txRuns === txr2 && db.docs["crewRoles/all"].roles.mem.join() === "SE");
        // inventory + read step / marker: refused before anything is written (Firestore and demo stores)
        const w1 = db.writes.length;
        const inv = { op: "update", col: "inventory", id: "a1", data: { remarks: "x" } };
        let e1 = null, e2 = null;
        try { await A.store.commit([inv, { op: "read", reads: [["jobs", "J1"]], build: () => [] }]); } catch (e) { e1 = e; }
        try { await A.store.commit([inv, { op: "update", col: "avail", id: "a_2026-12", data: { soft: F.union("03") } }]); } catch (e) { e2 = e; }
        check("store: an inventory op mixed with a read step or a list change is refused with a developer error, nothing written",
            e1 && /Developer error/.test(e1.message) && e2 && /Developer error/.test(e2.message) && db.writes.length === w1);
        // a read step may not build inventory ops or further read steps
        let e3 = null;
        try { await A.store.commit([{ op: "read", reads: [["jobs", "J1"]], build: () => [inv] }]); } catch (e) { e3 = e; }
        check("store: a read step that builds an inventory op is refused, nothing written", e3 && /Developer error/.test(e3.message) && db.writes.length === w1);
        // more than 450 writes in one read save
        let e4 = null;
        try { await A.store.commit([{ op: "read", reads: [["jobs", "J1"]], build: () => Array.from({ length: 451 }, (_, i) => ({ op: "set", col: "logs", id: "B" + i, data: {} })) }]); } catch (e) { e4 = e; }
        check("store: a read save of more than 450 writes is refused with a clear error", e4 && /Too many changes/.test(e4.message) && db.writes.length === w1);
    });
    // the demo store does the same against its own records, all-or-nothing
    await section(async () => {
        const ctx = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Math, Object, Array, String, URLSearchParams,
            location: { search: "?demo", origin: "x", pathname: "/" } };
        ctx.window = ctx; ctx.window.APP_CONFIG = { appName: "T" };
        vm.createContext(ctx);
        vm.runInContext(`const resolveTemplate = () => ({ perm: {} }), BUILTIN_TEMPLATES = {}, newPendingProfile = e => ({ email: e }), permWith = p => p;\n`
            + SRC.bundles + "\n" + SRC.people + "\n" + SRC.store + "\n;var CORE_KNOWS_FV = true; this.S = createDemoStore(); this.B = Bundles;", ctx);
        const S = ctx.S, F = ctx.B.Fv;
        const jid = (await S.getAll("jobs"))[0].id;
        const before = await S.getDoc("jobs", jid);
        let seen = null;
        const res = await S.commit([{ op: "read", reads: [["jobs", jid]], build: ([d]) => { seen = d; return [{ op: "update", col: "jobs", id: jid, data: { crewUids: F.union("zz"), tag: "t" } }]; } }]);
        const after = await S.getDoc("jobs", jid);
        check("demo store: a read step builds from the record as it is now and its list change is worked out", seen && seen.id === jid && after.crewUids.join() === [...before.crewUids, "zz"].join() && after.tag === "t" && res.built.length === 1);
        let err = null;
        try { await S.commit([{ op: "update", col: "jobs", id: jid, data: { tag: "half" } }, { op: "read", reads: [["jobs", jid]], build: () => { throw new Error("no"); } }]); } catch (e) { err = e; }
        check("demo store: a build that throws leaves everything as it was", err && (await S.getDoc("jobs", jid)).tag === "t");
        let e2 = null;
        try { await S.commit([{ op: "update", col: "inventory", id: "demo-1", data: { remarks: F.union("x") } }]); } catch (e) { e2 = e; }
        check("demo store: an inventory op with a list change is refused", e2 && /Developer error/.test(e2.message));
    });

    // ============================================================ H11b: a mix of new and old files never writes a raw marker
    await section(async () => {
        for (const flag of ["STORE_KNOWS_FV", "CORE_KNOWS_FV"]) {
            const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("Gig", "10") });
            const A = device(db, BOOKER, { noFlag: flag });
            A.load(screen(db, { users: people }));
            const w0 = db.writes.length;
            let e1 = null;
            try { A.Bundles.Fv.union("01"); } catch (e) { e1 = e; }
            const ok = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
            check(`H11b: without ${flag} no list change can be made, and a booking save is refused with "Reload the page"`,
                e1 && /Reload the page and try again/.test(e1.message) && ok === false && db.writes.length === w0
                && A.w.toasts.some(([t, k]) => k === "err" && /The app is updating on this device/.test(t)));
        }
        const db = world({ "jobs/J1": job("Gig", "10") });
        const A = device(db, BOOKER, { noFlag: "STORE_KNOWS_FV" });
        let e = null;
        try { await A.commitOps([{ op: "read", reads: [["jobs", "J1"]], build: () => [] }, { op: "set", col: "logs", id: "L", data: { action: "x" } }]); } catch (x) { e = x; }
        check("H11b: a read step with an older store.js is refused before anything is written", e && /The app is updating on this device/.test(e.message) && db.writes.length === 0);
    });

    // ---------------------------------------------------------------- no connection
    await section(async () => {
        const db = world({ "avail/mem_2026-12": rec("mem", { avail: ["10"] }), "jobs/J1": job("Gig", "10") });
        const A = device(db, BOOKER);
        A.load(screen(db, { users: people }));
        A.set("globalThis.navigator", { onLine: false });
        const r0 = db.reads, w0 = db.writes.length, t0 = db.txRuns;
        const ok = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        check("offline: a booking that must read the stored record is refused at once, in plain words, with nothing read or written",
            ok === false && db.reads === r0 && db.writes.length === w0 && db.txRuns === t0 && A.w.toasts.some(([t, k]) => k === "err" && /No connection, so nothing was saved/.test(t))
            && A.w.notes.length === 0 && A.w.pushed.length === 0);
        // v7.3 (B24): every other save is refused as well, so nobody closes the app thinking it was saved
        A.load(screen(db, { users: people }));
        const ok2 = await A.saveDay(A.row("mem"), "10", "S", null, []);
        check("offline: a save that needs no read is refused as well, and nothing waits unseen", ok2 === false && db.writes.length === w0);
        A.set("globalThis.navigator", { onLine: true });
        A.load(screen(db, { users: people }));
        const ok3 = await A.saveDay(A.row("mem"), "10", "S", { job: A.get("monthJobs")[0], role: "ST" }, []);
        check("online again: the same booking goes through", ok3 === true);
    });

    console.log(`\n${pass}/${pass + fail} booking checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); console.log(`\n${pass}/${pass + fail + 1} booking checks passed (crashed)`); process.exit(1); });
