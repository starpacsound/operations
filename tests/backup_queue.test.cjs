// Offline test of the browser's backup queue (public/js/backup.js, v6.7 / B12) with a fake Apps Script.
// Run: node tests/backup_queue.test.cjs   (no npm install needed)
// Adapted from v5.26's tests/backup_queue.test.cjs: no Bundles.resolve / ReadStats on this branch (none are defined
// here, so a call to either fails the run), and "Backup now" reports the script's answer.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

const mem = new Map();
const localStorage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: k => { mem.delete(k); }
};
const posts = [];
let script = body => ({ ok: true });            // the fake Apps Script: body -> reply (or throw = network error)
const fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    posts.push(body);
    const out = script(body);
    if (out === "html") return { json: async () => { throw new SyntaxError("Unexpected token '<'"); } };
    return { json: async () => out };
};
let lastStatus = null;
const told = [];                                // what "Backup now" reported to the Admin
const ctx = {
    console: { warn() {}, log: console.log, error: console.error }, JSON, Date, Object, Array, String, Number, Math, Promise, Error, SyntaxError,
    localStorage, fetch, setTimeout: () => 0, clearTimeout: () => {},
    window: { APP_CONFIG: { sheetsWebAppUrl: "https://script.example/exec" } },
    authUser: null, profile: null
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/backup.js"), "utf8") + "\nthis.Backup = Backup;", ctx);
const B = ctx.Backup;
const store = { mode: "cloud", getIdToken: async () => (ctx.authUser ? "tok-" + ctx.authUser.uid : null) };
const signIn = (uid, status = "active", role = "Crew") => { ctx.authUser = { uid }; ctx.profile = { status, role }; };
const item = (id, kind = "asset") => ({ kind, op: kind === "log" ? "append" : "upsert", id, data: { id } });
// Lets a send started by push() finish (flush is async and ignores calls while busy).
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const stored = uid => JSON.parse(mem.get("sb_backup_outbox_v2_" + uid) || "null");
const many = async n => { for (let i = 0; i < n; i++) { await B.flush(); await settle(); } };

(async () => {
    // fromOps is unchanged (core.js commitOps calls it): updates are merged with the cached copy, nested paths dropped.
    const cached = { inventory: { a1: { id: "a1", model: "SM58", category: "Mics" } } };
    B.init(store, (c, id) => (cached[c] || {})[id] || null, s => { lastStatus = s; }, r => told.push(r));
    const fo = B.fromOps([{ op: "update", col: "inventory", id: "a1", data: { condition: "Faulty", "perm.x": 1 } },
        { op: "delete", col: "inventory", id: "a1" }, { op: "set", col: "logs", id: "l1", data: { action: "x" } }, { op: "set", col: "settings", id: "s", data: {} }]);
    check("fromOps: an update carries the whole cached record, nested paths left out", fo.length === 3 && fo[0].op === "upsert" && fo[0].data.model === "SM58" && fo[0].data.condition === "Faulty" && !("perm.x" in fo[0].data));
    check("fromOps: deletes and Log lines as before; other collections are not backed up", fo[1].op === "delete" && fo[1].data.model === "SM58" && fo[2].kind === "log" && fo[2].op === "append");

    // An old shared queue from v6.2, including an old Full backup request that carried every row.
    mem.set("sb_backup_outbox_v1", JSON.stringify([
        { kind: "asset", op: "upsert", id: "old1", data: { id: "old1" }, queuedAt: "2026-11-01T00:00:00Z" },
        { kind: "asset", op: "snapshot", rows: [{ id: "r1" }, { id: "r2" }], queuedAt: "2026-11-01T00:00:00Z" }
    ]));
    await B.flush();
    check("before sign-in nothing is sent and the old shared list is left alone", lastStatus.pending === 0 && posts.length === 0 && mem.has("sb_backup_outbox_v1"));

    // A pending (not approved) person signing in doesn't take the old list.
    signIn("uP", "pending");
    await B.flush();
    check("a person who isn't approved yet doesn't take the old shared list", mem.has("sb_backup_outbox_v1") && posts.length === 0);

    // Approved Admin A signs in: the old list becomes A's, once, and is sent.
    signIn("uA", "active", "Admin");
    await B.flush();
    check("the old shared list is removed once it has been carried over", !mem.has("sb_backup_outbox_v1"));
    check("the carried-over items are sent with A's sign-in", posts.length === 1 && posts[0].idToken === "tok-uA" && posts[0].items.map(i => i.id || i.op).join() === "old1,snapshot");
    check("the old Full backup request is sent without its rows", posts[0].items[1].op === "snapshot" && !("rows" in posts[0].items[1]));
    check("A's list is empty after the send", stored("uA").items.length === 0 && lastStatus.pending === 0 && !lastStatus.error);

    // The old list taken by someone who is not an Admin: their Full backup request could never go, so it is dropped.
    mem.set("sb_backup_outbox_v1", JSON.stringify([{ kind: "asset", op: "upsert", id: "old2", data: { id: "old2" } }, { kind: "asset", op: "snapshot", rows: [] }]));
    posts.length = 0;
    signIn("uC");
    await B.flush();
    check("an old Full backup request is dropped when the person who takes the old list is not an Admin", posts.length === 1 && posts[0].items.map(i => i.id || i.op).join() === "old2" && !mem.has("sb_backup_outbox_v1"));

    // One list per person: B's waiting items are not sent with A's, and come back when B signs in again.
    script = () => { throw new Error("offline"); };
    signIn("uB");
    B.push([item("b1")]);
    await settle();
    check("one list per person: B's change waits in sb_backup_outbox_v2_uB while the script can't be reached", stored("uB").items.length === 1 && lastStatus.pending === 1 && !!lastStatus.error);
    script = () => ({ ok: true });
    signIn("uA", "active", "Admin");
    await B.flush();
    check("signing in as A shows A's list, not B's", lastStatus.pending === 0 && !posts.some(p => p.idToken === "tok-uA" && p.items.some(i => i.id === "b1")));
    // Signed out: nothing is sent and nobody's list is shown.
    ctx.authUser = null; ctx.profile = null;
    posts.length = 0;
    await B.flush();
    check("signed out: nothing is sent, no list is shown", posts.length === 0 && lastStatus.pending === 0 && stored("uB").items.length === 1);
    signIn("uB");
    await B.flush();
    check("B's change is sent once B is back", posts.some(p => p.idToken === "tok-uB" && p.items.some(i => i.id === "b1")) && stored("uB").items.length === 0);

    // A jam: the script keeps refusing one item. It is set aside after MAX_TRIES and the rest flows.
    posts.length = 0;
    script = body => body.items.some(i => i.id === "bad") ? { ok: false, error: "Your input contains more than the maximum of 50000 characters in a single cell." } : { ok: true };
    B.push([item("g1"), item("bad"), item("g2")]);
    await many(6);
    const sentIds = posts.filter(p => !p.items.some(i => i.id === "bad")).flatMap(p => p.items.map(i => i.id));
    check("a refused item is set aside after 3 tries", B.MAX_TRIES === 3 && lastStatus.parked === 1 && stored("uB").parked.length === 1 && stored("uB").parked[0].id === "bad");
    check("the items around it still reach the Sheet", sentIds.includes("g1") && sentIds.includes("g2") && lastStatus.pending === 0);
    check("it took no more than 3 refusals of that item alone", posts.filter(p => p.items.length === 1 && p.items[0].id === "bad").length === 3);
    check("the try counter is not sent to the script", posts.every(p => p.items.every(i => !("tries" in i) && !("lastError" in i))));
    check("a refused batch is sent whole only once, then item by item", posts.filter(p => p.items.length > 1 && p.items.some(i => i.id === "bad")).length === 1);
    B.push([item("g3")]);
    await settle();
    check("later changes are no longer blocked", posts.some(p => p.items.some(i => i.id === "g3")) && lastStatus.pending === 0 && lastStatus.parked === 1);

    // Set-aside items get one more try at the next opening (here: when the person signs in again).
    posts.length = 0;
    script = () => ({ ok: true });
    signIn("uA", "active", "Admin"); await B.flush();
    signIn("uB"); await B.flush();
    check("a set-aside item is tried again next time and goes once accepted", posts.some(p => p.items.some(i => i.id === "bad")) && lastStatus.parked === 0 && lastStatus.pending === 0);

    // Not the item's fault: the person, a busy lock, a time-out, a network error, a script error. Only retried.
    const notItem = [
        ["the person is not approved", () => ({ ok: false, error: "Account is not approved" })],
        ["a busy lock", () => ({ ok: false, error: "Lock timeout: another process was holding the lock for too long." })],
        ["stock being changed during a full backup", () => ({ ok: false, error: "Stock was being changed while the backup ran, so nothing was written. It will try again in a minute.", snapshotSkipped: true })],
        ["Firestore not answering", () => ({ ok: false, error: "Firestore read failed: unavailable" })],
        ["the script running out of time", () => ({ ok: false, error: "Exceeded maximum execution time" })],
        ["Sheets failing", () => ({ ok: false, error: "Service Spreadsheets failed while accessing document with id x." })],
        ["a network error", () => { throw new Error("Failed to fetch"); }],
        ["a script error page instead of an answer", () => "html"],
        ["a refusal with no reason", () => ({ ok: false })]
    ];
    for (const [what, fn] of notItem) {
        script = fn;
        B.push([item("n1"), item("n2")]);
        await many(8);
        const ok = lastStatus.parked === 0 && lastStatus.pending === 2 && !!lastStatus.error;
        check(`not the item's fault (${what}): nothing is set aside, it is only retried`, ok);
        script = () => ({ ok: true });
        await many(2);
    }
    check("...and once the script answers again they all go", lastStatus.pending === 0 && lastStatus.parked === 0 && !lastStatus.error);

    // Backup now sends only the request and reports what the script answered.
    signIn("uA", "active", "Admin");
    posts.length = 0; told.length = 0;
    script = body => ({ ok: true, count: body.items.length, by: "uA@x", logSkipped: 0, snapshot: { count: 4041, at: "2026-12-09T07:02:11.000Z", atSgt: "2026-12-09 15:02:11" } });
    check("Backup now is accepted for sending", B.snapshot() === true);
    await settle();
    const snap = posts[0] && posts[0].items[0];
    check("Backup now sends only the request, no rows", !!snap && snap.op === "snapshot" && snap.kind === "asset" && !("rows" in snap) && posts[0].items.length === 1);
    check("Backup now reports the asset count and time from the reply", told.length === 1 && told[0].ok === true && told[0].count === 4041 && told[0].at === "2026-12-09T07:02:11.000Z");
    // The new script found stock changing: told once, request kept and retried (not set aside), then done.
    told.length = 0; posts.length = 0;
    script = () => ({ ok: false, error: "Stock was being changed while the backup ran, so nothing was written. It will try again in a minute.", snapshotSkipped: true });
    B.snapshot();
    await many(4);
    check("stock being changed: the Admin is told why, once, and the request waits to be retried", told.length === 1 && told[0].ok === false && /being changed/.test(told[0].error) && lastStatus.pending === 1 && lastStatus.parked === 0);
    script = () => ({ ok: true, count: 1, by: "uA@x", snapshot: { count: 12, at: "2026-12-09T07:05:00.000Z", atSgt: "2026-12-09 15:05:00" } });
    await many(1);
    check("...and the retry reports the backup done", told.length === 2 && told[1].ok === true && told[1].count === 12 && lastStatus.pending === 0);
    // The script keeps skipping (a stopped rebuild, say): after SNAP_TRIES the request is dropped, the Admin is told
    // once at the first skip and once at the end, nothing is set aside, and the changes behind it go on.
    told.length = 0; posts.length = 0;
    const stepMsg = "The stock bundles are out of step, so nothing was written. If Rebuild bundles is running in Settings, wait for it to finish. If not, run it, then press Full backup again.";
    script = body => body.items.some(i => i.op === "snapshot") ? { ok: false, error: stepMsg, snapshotSkipped: true } : { ok: true, count: body.items.length };
    B.snapshot();
    B.push([item("w1"), item("w2")]);
    await many(4);
    check("a skipped Full backup keeps the changes behind it waiting, at first", B.SNAP_TRIES === 6 && lastStatus.pending === 3 && lastStatus.parked === 0 && told.length === 1 && told[0].ok === false && !told[0].gaveUp);
    check("the skip counter is not sent to the script", posts.every(p => p.items.every(i => !("skips" in i) && !("told" in i))));
    await many(4);
    const snapAsks = posts.filter(p => p.items.some(i => i.op === "snapshot")).length;
    check("after 6 skips the Full backup request is dropped, not asked for a 7th time", snapAsks === 6 && !stored("uA").items.some(i => i.op === "snapshot"));
    check("...the Admin is told it stopped, with the script's reason", told.length === 2 && told[1].ok === false && told[1].gaveUp === true && told[1].error === stepMsg);
    check("...nothing was set aside and the changes behind it went through", lastStatus.parked === 0 && lastStatus.pending === 0 && !lastStatus.error
        && posts.some(p => !p.items.some(i => i.op === "snapshot") && p.items.map(i => i.id).join() === "w1,w2"));
    check("v7.3.5: ...and it isn't forgotten: asked for again at that Admin's next opening", localStorage.getItem("sb_backup_full_due_uA") === "1"); B.snapshotDue(false);
    // Pressing the button again while a request waits does not add a second one: the waiting one starts afresh.
    told.length = 0; posts.length = 0;
    B.snapshot();
    await many(3);
    B.snapshot();
    await settle();
    check("pressing Full backup again while one waits keeps one request and starts its tries afresh",
        stored("uA").items.filter(i => i.op === "snapshot").length === 1 && (stored("uA").items[0].skips || 0) <= 1 && told.length === 2 && !told[1].gaveUp);
    // Assets stored twice in the bundles: the count from the script reaches the Admin's message.
    told.length = 0;
    script = body => ({ ok: true, count: body.items.length, by: "uA@x", snapshot: { count: 30, at: "2026-12-09T07:09:00.000Z", atSgt: "2026-12-09 15:09:00", twice: 2 } });
    await many(1);
    check("assets stored twice: the count is passed on with the result", told.length === 1 && told[0].ok === true && told[0].twice === 2 && lastStatus.pending === 0);
    told.length = 0;
    script = body => ({ ok: true, count: body.items.length, by: "uA@x", snapshot: { count: 30, at: "2026-12-09T07:10:00.000Z", atSgt: "2026-12-09 15:10:00" } });
    B.snapshot();
    await settle();
    check("a clean Full backup reports none stored twice", told.length === 1 && told[0].twice === 0);
    // An old script (v6.2) answers without snapshot details: the app says it was sent, with no made-up count.
    told.length = 0;
    script = body => ({ ok: true, count: body.items.length, by: "uA@x" });
    B.snapshot();
    await settle();
    check("old script: the reply has no snapshot details, so no count is reported", told.length === 1 && told[0].ok === true && told[0].count === undefined && told[0].sent === true);
    // An ordinary batch reports nothing to the Admin.
    told.length = 0;
    B.push([item("q1")]);
    await settle();
    check("an ordinary batch reports nothing", told.length === 0);

    // Undo: the old app (v6.2) reads only sb_backup_outbox_v1; the per-person lists are separate keys it never reads.
    check("per-person lists use their own keys (the old app's key is not reused)", [...mem.keys()].filter(k => k.startsWith("sb_backup_outbox_v2_")).length >= 3 && !mem.has("sb_backup_outbox_v1"));

    // v7.1.1: big imports
    signIn("uBig", "active", "Admin"); script = () => ({ ok: true }); await many(1); posts.length = 0;
    check("v7.1.1: an Admin's import of over 500 assets asks for one Full backup; 500 or fewer go row by row", B.bigImport(501) === "full" && B.bigImport(500) === "");
    signIn("uCo", "active", "Co-Admin");
    check("v7.1.1: a Co-Admin's goes row by row and asks for an Admin", B.bigImport(501) === "ask");
    signIn("uBig", "active", "Admin");
    B.snapshotDue(true); B.snapshot(); await settle();
    check("v7.1.1: one Full backup request is sent, not a row per asset", posts.flatMap(p => p.items).filter(x => x.op === "snapshot").length === 1 && posts.flatMap(p => p.items).length === 1);
    B.snapshotDue(true); posts.length = 0;
    // the app is closed during the import, and opened again
    const ctx2 = { ...ctx, authUser: { uid: "uBig" }, profile: { status: "active", role: "Admin" } }; vm.createContext(ctx2);
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/backup.js"), "utf8") + "\nthis.Backup = Backup;", ctx2);
    ctx2.Backup.init(store, () => null, () => {}, () => {}); await ctx2.Backup.flush(); await settle(); await ctx2.Backup.flush(); await settle();
    check("v7.1.1: closed part-way through a big import: the next opening asks for the Full backup, once", posts.flatMap(p => p.items).filter(x => x.op === "snapshot").length === 1);

    // v7.3.5: more waiting than the device keeps: assets go first (a Full backup brings them), it is counted and said, never dropped in silence
    script = () => { throw new Error("Failed to fetch"); }; signIn("uFull", "active", "Admin");
    B.push([item("k1", "loan"), item("k2", "log")]); B.push(Array.from({ length: 12100 }, (_, i) => item("z" + i))); await settle();
    const kept = stored("uFull").items;
    check("v7.3.5: the oldest assets make room, a loan and a log line from before them stay, and the number left out is told", kept.length === 12000 && kept.some(i => i.id === "k1") && kept.some(i => i.id === "k2") && !kept.some(i => i.id === "z0") && kept.some(i => i.id === "z12099") && lastStatus.left === 102);
    script = () => ({ ok: true, snapshot: { count: 1, at: "2026-12-09T07:05:00.000Z" } }); await many(3); check("v7.3.5: ...and is still told when the rest has gone", lastStatus.pending === 0 && lastStatus.left === 102);
    B.snapshot(); await settle(); check("v7.3.5: ...until a Full backup has run", lastStatus.left === 0);

    console.log(`\n${pass}/${pass + fail} backup queue checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); console.log("\n0/1 backup queue checks passed (the run stopped: " + (e && e.message) + ")"); process.exit(1); });
