// v6.8 (change 8) small checks: permissions on older profiles, saved list copies, pick-list stamps and the rest.
// Run: node tests/small_fixes.test.cjs   (no browser, no Firebase: the app files are loaded into a sandbox)
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// SF_JS_DIR lets a mutation check load an older copy of the app files.
const JS_DIR = process.env.SF_JS_DIR || path.join(__dirname, "..", "public", "js");
const read = f => fs.readFileSync(path.join(JS_DIR, f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// ---------------------------------------------------------------- B1: on-screen ticks follow the rules
{
    const ctx = { console, JSON, Object, Array };
    vm.createContext(ctx);
    vm.runInContext(read("perms.js") + "\nthis.effectivePerm = effectivePerm; this.PERM_MODULES = PERM_MODULES;", ctx);
    const { effectivePerm, PERM_MODULES } = ctx;
    // What firestore.rules decides, written out from the rules file: can(m, f) is `perm.m.f == true` (missing = off),
    // isRackArrange reads rack.arrange with a default of true for Co-Admins, and a show list is readable with
    // avail viewAll / book as well as events viewAll.
    // v7.3: the ticks for things everybody could already do read as on when nothing is stored, and the ones that used to be blocked for
    // Members count for a Member only in a profile saved since (permV 2).
    const g = (u, m, f) => (((u.perm || {})[m] || {})[f]);
    const ON = ["check.roundStart", "check.roundFinish", "maintenance.send", "maintenance.fix", "loans.approve", "loans.receive", "loans.cancel", "loans.ownCancel", "loans.ownMove", "loans.ownDate",
        "shows.shared", "shows.sharedIn", "shows.venue", "avail.confirm", "avail.jobs", "avail.jobsDelete", "avail.roles", "avail.remind", "avail.withdraw", "avail.push"];
    const OPENED = ["shows.viewAll", "shows.others", "rack.arrange", "net.manage", "admin.conditions", "avail.softAlert"];
    const rulesCan = (u, m, f) => {
        if (u.role === "Admin") return true;
        if (u.role === "Member" && OPENED.includes(m + "." + f) && u.permV !== 2) return false;
        if (ON.includes(m + "." + f) && g(u, m, f) === undefined) return true;
        if (m === "catalogue" && f === "history") return u.role === "Co-Admin" && g(u, m, f) === undefined ? true : g(u, m, f) === true;   // v7.3, the same default
        if (m === "rack" && f === "arrange") return u.role === "Co-Admin" && g(u, m, f) === undefined ? true : g(u, m, f) === true;
        if (u.role === "Member" && ((m === "admin" && f !== "conditions") || (m === "avail" && f === "publish"))) return false;
        if (m === "events" && f === "viewAll") return g(u, m, f) === true || g(u, "avail", "viewAll") === true || g(u, "avail", "book") === true;
        return g(u, m, f) === true;
    };
    const srv = [];
    // Every tick the rules read: the srv ones, plus "See Confirmed & Repairing lists", which opens the ticket list.
    PERM_MODULES.forEach(m => m.features.forEach(f => { if (f.srv || (m.key === "maintenance" && f.key === "viewWork")) srv.push([m.key, f.key]); }));
    const screen = (u, p, m, f) => !!p[m][f];
    const profiles = {
        "Co-Admin approved before v5.18 (no arrange, no Calendar / Networks / Guides rows)": { role: "Co-Admin", perm: {
            catalogue: { view: true, addDetailed: true, addGeneral: true, delete: false }, rack: { view: true },
            check: { view: true, report: true }, maintenance: { view: true, submit: true }, loans: { view: true, request: true },
            shows: { view: true, signOut: true }, avail: { view: true, edit: true, viewAll: true }, logs: { view: true } } },
        "Co-Admin with arrange unticked": { role: "Co-Admin", perm: { rack: { view: true, arrange: false }, avail: { view: true } } },
        "Member with an older profile": { role: "Member", perm: { rack: { view: true }, avail: { view: true, edit: true } } },
        "v3 profile (tabs / can, no perm map)": { role: "Co-Admin", tabs: { catalogue: true, rack: true, check: true, loans: true },
            can: { addAssets: true, deleteAssets: true, manageChecks: true, approveLoans: true, manageMaintenance: true } },
        "v3 Member": { role: "Member", tabs: { shows: true }, can: { viewAllShows: true } },
        "pending sign-up (empty perm)": { role: "Member", perm: {} },
        "Co-Admin with a junk value": { role: "Co-Admin", perm: { catalogue: { delete: "yes" }, rack: { arrange: 1 } } },
        "Member with forgotten old values": { role: "Member", perm: { rack: { view: true, arrange: true }, shows: { viewAll: true }, net: { manage: true }, admin: { conditions: true, approve: true } } },
        "Member given them on purpose since v7.3": { role: "Member", permV: 2, perm: { rack: { view: true, arrange: true }, shows: { viewAll: true, others: true }, net: { view: true, manage: true }, avail: { softAlert: true, publish: true }, admin: { conditions: true, approve: true } } },
        "Co-Admin with pieces unticked": { role: "Co-Admin", permV: 2, perm: { loans: { view: true, manage: true, receive: false, ownCancel: false }, avail: { book: true, confirm: false } } },
        "Co-Admin with a full v6.7 profile": { role: "Co-Admin", perm: JSON.parse(JSON.stringify(vm.runInContext("BUILTIN_TEMPLATES['Co-Admin'].perm", ctx))) }
    };
    Object.entries(profiles).forEach(([name, u]) => {
        const p = effectivePerm(u);
        const wrong = srv.filter(([m, f]) => screen(u, p, m, f) !== rulesCan(u, m, f)).map(x => x.join("."));
        check(`B1: ${name}: every rules-enforced tick reads the way the rules do` + (wrong.length ? ` (differs: ${wrong.join(", ")})` : ""), !wrong.length);
    });
    const old = effectivePerm(profiles["Co-Admin approved before v5.18 (no arrange, no Calendar / Networks / Guides rows)"]);
    check("B1: an older Co-Admin may arrange racks on screen", old.rack.arrange === true);
    check("B1: ...and keeps the filled-in screen-only ticks (Calendar tab, Guides)", old.events.view === true && old.guides.view === true && old.net.view === true);
    check("B1: ...and sees every show, as the rules allow through availability", old.events.viewAll === true);
    check("B1: ...but never the Networks list editor", old.net.manage === false);
    const v3 = effectivePerm(profiles["v3 profile (tabs / can, no perm map)"]);
    check("B1: a v3 profile keeps its screen-only tabs, and the Check tab follows the rules (off)", v3.catalogue.view === true && v3.check.view === false);
    check("B1: a v3 profile is not offered Delete the rules refuse", v3.catalogue.delete === false && v3.loans.manage === false);
    check("B1: ...nor the Confirmed & Repairing lists the rules will not let it read", v3.maintenance.viewWork === false);
    const full = profiles["Co-Admin with a full v6.7 profile"], fp = effectivePerm(full);
    check("B1: a full, current profile reads exactly as stored (nothing changes for it)",
        PERM_MODULES.every(m => m.features.every(f => fp[m.key][f.key] === !!full.perm[m.key][f.key])));
    const oldFull = JSON.parse(JSON.stringify(full)); PERM_MODULES.forEach(m => m.features.forEach(f => { if (ON.includes(m.key + "." + f.key) || f.part) delete oldFull.perm[m.key][f.key]; }));
    check("B1: a Co-Admin saved before the v7.3 pieces existed keeps every one of them",
        PERM_MODULES.every(m => m.features.every(f => effectivePerm(oldFull)[m.key][f.key] === fp[m.key][f.key])));
}

// ---------------------------------------------------------------- K3: a people copy stamped in the future is not trusted
// The real Bundles.watchCopy (bundles.js) and People.watch (people.js) against a fake store that records what is read.
{
    const ctx = { console, Date, JSON, Object, Math, Promise, setTimeout, clearTimeout };
    vm.createContext(ctx);
    vm.runInContext(read("bundles.js") + "\n" + read("people.js") + "\nthis.People = People;", ctx);
    const run = copy => {
        const seen = { cols: [], writes: [], rows: null, error: null };
        const store = {
            watchDoc: (col, id, cb) => { try { cb(copy); } catch (e) { seen.error = e; } return () => {}; },
            watchCol: (col, opts, cb) => { seen.cols.push(JSON.stringify(opts.where || [])); cb([{ id: "u9", status: "active", updatedAt: new Date().toISOString() }], false); return () => {}; },
            commitPlain: ops => { seen.writes.push(...ops); return Promise.resolve(); }
        };
        ctx.People.watch(store, { all: true }, rows => { seen.rows = rows; }, () => {});
        return seen;
    };
    const iso = ms => new Date(Date.now() + ms).toISOString();
    const rows = { u1: { status: "active", updatedAt: iso(-7200e3) } };
    const live = seen => seen.cols.length === 1 && !seen.cols[0].includes("updatedAt");
    let s = run({ rows, builtAt: iso(-3600e3), mark: iso(-3600e3), n: 1 });
    check("K3: a copy saved an hour ago is used, with only the changes since read on top (as before)",
        !s.error && s.cols.length === 1 && s.cols[0].includes("updatedAt") && !s.writes.length && s.rows.length === 2);
    s = run({ rows, builtAt: iso(5 * 60e3), mark: iso(5 * 60e3), n: 1 });
    check("K3: a copy a few minutes ahead (a clock a little off) is still used", !s.error && s.cols.length === 1 && s.cols[0].includes("updatedAt"));
    s = run({ rows, builtAt: iso(3 * 3600e3), mark: iso(3 * 3600e3), n: 1 });
    check("K3: a copy stamped 3 hours in the future is not trusted: the live list is read", !s.error && live(s));
    check("K3: ...and a copy with a sane stamp is saved in its place (1 write)", s.writes.length === 1 && Date.parse(s.writes[0].data.builtAt) <= Date.now());
    s = run({ rows, builtAt: iso(-3600e3), mark: iso(3 * 3600e3), n: 1 });
    check("K3: a sane copy whose mark is in the future is not trusted either", !s.error && live(s));
    s = run({ rows, builtAt: iso(-3600e3), mark: "not a date", n: 1 });
    check("K3: a mark that isn't a date reads the live list instead of failing", !s.error && live(s));
    s = run(null);
    check("K3: no copy at all reads the live list (as before)", !s.error && live(s) && s.writes.length === 1);
}

// ---------------------------------------------------------------- H10: Log History "Load older" skips nothing
{
    const ctx = { console, Date, JSON, Object, Math, Promise, Map, Set, String, document: { addEventListener() {} } };
    vm.createContext(ctx);
    vm.runInContext("var logs = [];\n" + read("logs.js") + "\nrenderLogs = () => {}; this.api = { onLiveLogs, loadOlderLogs, get: () => ({ logs, logNoMore }) };", ctx);
    // 30 newer entries, then 130 written together by one big save (one time), then 40 older ones.
    const all = [];
    for (let i = 0; i < 30; i++) all.push({ id: "n" + String(i).padStart(3, "0"), at: `2026-12-10T10:${String(59 - i).padStart(2, "0")}:00.000Z` });
    for (let i = 0; i < 130; i++) all.push({ id: "t" + String(i).padStart(3, "0"), at: "2026-12-10T09:00:00.000Z" });
    for (let i = 0; i < 40; i++) all.push({ id: "o" + String(i).padStart(3, "0"), at: `2026-12-09T08:${String(59 - i).padStart(2, "0")}:00.000Z` });
    const order = (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id);   // Firestore: ties by document name, same direction
    let reads = 0;
    ctx.store = { getAll: async (col, q) => {
        const [f, op, v] = q.where[0];
        const out = all.filter(l => op === "<" ? l[f] < v : op === "<=" ? l[f] <= v : true).sort(order).slice(0, q.limit);
        reads += out.length; return out;
    } };
    ctx.toast = () => {}; ctx.friendlyError = e => String(e);
    (async () => {
        ctx.api.onLiveLogs(all.slice().sort(order).slice(0, 50));
        let presses = 0;
        while (!ctx.api.get().logNoMore && presses++ < 20) await ctx.api.loadOlderLogs();
        const ids = ctx.api.get().logs.map(l => l.id);
        check("H10: paging to the end shows every entry once, also the 130 that share one time", ids.length === all.length && new Set(ids).size === all.length);
        check("H10: ...it stops by itself (no endless Load older)", ctx.api.get().logNoMore && presses <= 6);
        // The price: the entries at the boundary time are read again on each press (here a 130-entry tie, so many; usually 1).
        check(`H10: ...re-reading only the entries at the boundary time (${reads} reads for ${all.length - 50} older entries)`, reads <= all.length - 50 + 4 * 130);
        finish();
    })();
}

// ---------------------------------------------------------------- M6: leftovers
{
    const ctx = { console, JSON, Object, Array };
    vm.createContext(ctx);
    vm.runInContext(read("perms.js") + "\nthis.PERM_MODULES = PERM_MODULES; this.ROW_KEYS = ROW_KEYS; this.ALL_FIELD_KEYS = ALL_FIELD_KEYS;", ctx);
    const hints = ctx.PERM_MODULES.flatMap(m => m.features.map(f => `${f.label} ${f.hint || ""}`));
    check("M6: no permission hint mentions the removed roster Sheet", !hints.some(h => /roster sheet/i.test(h)));
    // Only hostUpsert_ is taken from Code.gs (never its CFG block), and run against fakes.
    const gs = fs.readFileSync(path.join(__dirname, "..", "apps-script", "Code.gs"), "utf8");
    const at = gs.indexOf("function hostUpsert_("), end = gs.indexOf("\n}\n", at);
    let sent = null;
    const g = { console: { log() {} }, JSON, Object, Date, CFG: { HOST_USERNAME: "host", FIREBASE_PROJECT_ID: "p" },
        idt_: () => ({ users: [{ localId: "h1" }] }), ownerAuth_: () => ({}), primaryNow_: () => ({ id: "", name: "" }),
        UrlFetchApp: { fetch: (u, o) => { sent = JSON.parse(o.payload).fields; return { getResponseCode: () => 200 }; } } };
    vm.createContext(g);
    vm.runInContext(gs.slice(at, end + 2) + "\nthis.hostUpsert_ = hostUpsert_;", g);
    g.hostUpsert_("host@example.invalid", "password123");
    const strs = f => ((f && f.arrayValue && f.arrayValue.values) || []).map(v => v.stringValue);
    check("M6: the host account sees every column the app has (perms.js ROW_COLUMNS), Designation and Drawer included",
        JSON.stringify(strs(sent.viewCols)) === JSON.stringify([...ctx.ROW_KEYS]) && strs(sent.viewCols).includes("designation") && strs(sent.viewCols).includes("drawer"));
    check("M6: ...and may edit every field (perms.js ALL_FIELDS)", JSON.stringify(strs(sent.editCols)) === JSON.stringify([...ctx.ALL_FIELD_KEYS]));
}

function finish() {
    console.log(`\n${pass}/${pass + fail} small-fix checks passed`);
    process.exit(fail ? 1 : 0);
}
