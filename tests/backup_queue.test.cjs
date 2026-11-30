// Offline test of the browser's backup queue (public/js/backup.js, B12) with a fake Apps Script, plus a check that the
// CURRENT backup script (apps-script/Code.gs) ignores any rows sent with a Full backup.  Run: node tests/backup_queue.test.cjs
// No npm install needed.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// ---------------------------------------------------------------- the browser side
const mem = new Map();
const localStorage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: k => { mem.delete(k); }
};
const posts = [];
let script = body => ({ ok: true });            // the fake Apps Script: body -> reply
const fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    posts.push(body);
    const out = script(body);
    return { json: async () => out };
};
let lastStatus = null;
const ctx = {
    console: { warn() {}, log: console.log, error: console.error }, JSON, Date, Object, Array, String, Math, Promise, Error,
    localStorage, fetch, setTimeout: () => 0, clearTimeout: () => {},
    window: { APP_CONFIG: { sheetsWebAppUrl: "https://script.example/exec" } },
    ReadStats: { est: {}, script(w, n) { this.est[w] = (this.est[w] || 0) + n; } },
    authUser: null, profile: null
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/backup.js"), "utf8") + "\nthis.Backup = Backup;", ctx);
const B = ctx.Backup;
const store = { mode: "cloud", getIdToken: async () => (ctx.authUser ? "tok-" + ctx.authUser.uid : null) };
const signIn = (uid, status = "active") => { ctx.authUser = { uid }; ctx.profile = { status }; };
const item = (id, kind = "asset") => ({ kind, op: kind === "log" ? "append" : "upsert", id, data: { id } });
// Lets a send started by push() finish (flush is async and ignores calls while busy).
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const stored = uid => JSON.parse(mem.get("sb_backup_outbox_v2_" + uid) || "null");

(async () => {
    // An old shared queue from v5.19, including an old Full backup request that carried every row.
    mem.set("sb_backup_outbox_v1", JSON.stringify([
        { kind: "asset", op: "upsert", id: "old1", data: { id: "old1" }, queuedAt: "2026-11-01T00:00:00Z" },
        { kind: "asset", op: "snapshot", rows: [{ id: "r1" }, { id: "r2" }], queuedAt: "2026-11-01T00:00:00Z" }
    ]));
    B.init(store, () => null, s => { lastStatus = s; });
    check("before sign-in nothing is loaded and the old queue is left alone", lastStatus.pending === 0 && mem.has("sb_backup_outbox_v1"));

    // A pending (not approved) person signing in doesn't take the old queue.
    signIn("uP", "pending");
    await B.flush();
    check("a person who isn't approved yet doesn't take the old shared queue", mem.has("sb_backup_outbox_v1") && posts.length === 0);

    // Approved person A signs in: the old queue becomes A's, once, and is sent.
    signIn("uA");
    await B.flush();
    check("the old shared key is removed once it has been carried over", !mem.has("sb_backup_outbox_v1"));
    check("the carried-over items are sent with A's sign-in", posts.length === 1 && posts[0].idToken === "tok-uA" && posts[0].items.map(i => i.id || i.op).join() === "old1,snapshot");
    check("the old Full backup request is sent without its rows", posts[0].items[1].op === "snapshot" && !("rows" in posts[0].items[1]));
    check("A's queue is empty after the send", stored("uA").items.length === 0 && lastStatus.pending === 0 && !lastStatus.error);

    // One queue per person: B's waiting items are not sent with A's, and come back when B signs in again.
    script = () => { throw new Error("offline"); };
    signIn("uB");
    B.push([item("b1")]);
    await settle();
    check("B's change waits in B's own queue while the script can't be reached", stored("uB").items.length === 1 && lastStatus.pending === 1 && !!lastStatus.error);
    script = () => ({ ok: true });
    signIn("uA");
    await B.flush();
    check("signing in as A shows A's queue, not B's", lastStatus.pending === 0 && !posts.some(p => p.idToken === "tok-uA" && p.items.some(i => i.id === "b1")));
    signIn("uB");
    await B.flush();
    check("B's change is sent once B is back", posts.some(p => p.idToken === "tok-uB" && p.items.some(i => i.id === "b1")) && stored("uB").items.length === 0);

    // A jam: the script keeps refusing one item. It is set aside after MAX_TRIES and the rest flows.
    posts.length = 0;
    script = body => body.items.some(i => i.id === "bad") ? { ok: false, error: "Your input contains more than the maximum of 50000 characters in a single cell." } : { ok: true };
    B.push([item("g1"), item("bad"), item("g2")]);
    for (let i = 0; i < 6; i++) { await B.flush(); await settle(); }
    const sentIds = posts.filter(p => !p.items.some(i => i.id === "bad")).flatMap(p => p.items.map(i => i.id));
    check("the refused item is set aside after a few tries", lastStatus.parked === 1 && stored("uB").parked.length === 1 && stored("uB").parked[0].id === "bad");
    check("the items around it still reach the Sheet", sentIds.includes("g1") && sentIds.includes("g2") && lastStatus.pending === 0);
    check("it took no more than MAX_TRIES refusals of that item alone", posts.filter(p => p.items.length === 1 && p.items[0].id === "bad").length === B.MAX_TRIES);
    check("the try counter is not sent to the script", posts.every(p => p.items.every(i => !("tries" in i))));
    check("a refused batch is sent whole only once, then item by item", posts.filter(p => p.items.length > 1 && p.items.some(i => i.id === "bad")).length === 1);
    B.push([item("g3")]);
    await settle();
    check("later changes are no longer blocked", posts.some(p => p.items.some(i => i.id === "g3")) && lastStatus.pending === 0 && lastStatus.parked === 1);

    // Set-aside items get one more try at the next opening (here: when the person signs in again).
    posts.length = 0;
    script = () => ({ ok: true });
    signIn("uA"); await B.flush();
    signIn("uB"); await B.flush();
    check("a set-aside item is tried again next time and goes once accepted", posts.some(p => p.items.some(i => i.id === "bad")) && lastStatus.parked === 0 && lastStatus.pending === 0);

    // Refusals about the person (or the whole script) never set items aside.
    posts.length = 0;
    script = () => ({ ok: false, error: "Account is not approved" });
    B.push([item("p1")]);
    for (let i = 0; i < 6; i++) { await B.flush(); await settle(); }
    check("a refusal about the person keeps the item queued, not set aside", lastStatus.parked === 0 && lastStatus.pending === 1 && /not approved/.test(lastStatus.error));
    script = () => ({ ok: true });
    await B.flush(); await settle();

    // Full backup sends only the request.
    posts.length = 0;
    B.snapshot(12);
    await settle();
    const snap = posts[0] && posts[0].items[0];
    check("Full backup sends only the request, no rows", !!snap && snap.op === "snapshot" && snap.kind === "asset" && !("rows" in snap));
    check("reads the script makes are counted as an estimate", ctx.ReadStats.est.backup > 12);

    // ---------------------------------------------------------------- the CURRENT backup script ignores sent rows
    const gs = fs.readFileSync(path.join(__dirname, "../apps-script/Code.gs"), "utf8");
    const g = { console, JSON, Date, Object, Array, String, Math };
    vm.createContext(g);
    vm.runInContext(gs + "\nthis.trustedItems_ = trustedItems_;", g);
    vm.runInContext("listInventory_ = function () { return [{ id: 'fromDb' }]; };", g);
    const out = g.trustedItems_([{ kind: "asset", op: "snapshot" }], { role: "Admin" });
    check("Code.gs builds a Full backup from Firestore even when no rows are sent", out.length === 1 && out[0].op === "snapshot" && out[0].rows.length === 1 && out[0].rows[0].id === "fromDb");
    const out2 = g.trustedItems_([{ kind: "asset", op: "snapshot", rows: [{ id: "madeUp" }] }], { role: "Admin" });
    check("Code.gs ignores rows a browser sends with a Full backup", out2[0].rows.length === 1 && out2[0].rows[0].id === "fromDb");

    console.log(`\n${pass}/${pass + fail} checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
