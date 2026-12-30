// v7.2 / v7.3 pieces that can be checked without a browser.  Run: node tests/v73.test.cjs   (no npm install needed)
//   1. The backup script writes only the rows that changed.
//   2. The service worker trusts its saved files only when it may.
//   3. A save refused because of a clash in the same instant is tried again; a real refusal is not repeated for ever.
//   4. Bookings of a hidden month: joining the two records, and what a save means for each.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok, more) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || more === undefined ? "" : " - " + JSON.stringify(more)}`); };
const cut = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); if (a < 0 || b < 0) throw new Error("not found: " + (a < 0 ? from : to)); return src.slice(a, b); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function backup() {
    const src = read("apps-script/Code.gs");
    const run = (before, change) => {
        const cells = before.map(r => r.slice()), writes = [];
        const t = { def: { cols: ["id", "v"] }, rows: before.map(r => r.slice()), appends: [], dirty: true, origCount: before.length, was: before.map(r => JSON.stringify(r)),
            sheet: { getRange: (r, c, n) => { const px = { setNumberFormat: () => px, setValues: v => { writes.push(n); v.forEach((x, i) => { cells[r - 2 + i] = x.slice(); }); return px; },
                clearContent: () => { for (let i = 0; i < n; i++) cells[r - 2 + i] = ["", ""]; } }; return px; } } };
        change(t.rows);
        const ctx = vm.createContext({ t });
        vm.runInContext(cut(src, "function cell_(v)", "\n}\n") + "\n}\n" + cut(src, "const RUN_GAP_", "function saveTable_") + cut(src, "function saveTable_", "\n}\n") + "\n}\nsaveTable_(t);", ctx);
        const left = cells.filter(r => r[0] !== "");
        return { writes, right: same(left, t.rows) };
    };
    const rows = n => Array.from({ length: n }, (_, i) => ["a" + i, "x"]);
    let r = run(rows(5000), x => { x[1234][1] = "new"; });
    check("backup: one edited asset out of 5,000 writes one row", same(r.writes, [1]) && r.right, r.writes);
    r = run(rows(100), x => { x[3][1] = "n"; x[6][1] = "n"; x[80][1] = "n"; });
    check("backup: rows close together are written as one stretch, far ones apart", same(r.writes, [4, 1]) && r.right, r.writes);
    r = run(rows(100), x => { x.push(["new", "y"]); });
    check("backup: a new asset writes only its own row", same(r.writes, [1]) && r.right, r.writes);
    r = run(rows(100), x => { x.splice(40, 1); });
    check("backup: a row taken out: the ones after it move up and the last is cleared", r.right, r.writes);
    r = run(rows(2000), x => { for (let i = 0; i < 2000; i += 40) x[i][1] = "n"; });
    check("backup: very many scattered changes go in one write", r.writes.length === 1 && r.right, r.writes);
    r = run(rows(10), () => {});
    check("backup: nothing changed, nothing written", !r.writes.length && r.right, r.writes);
}

async function worker() {
    let now = Date.parse("2027-02-01T00:00:00Z"), asked = [], server = "7.3.0", online = true;
    const stores = {}, on = {};
    const store = n => stores[n] || (stores[n] = new Map());
    const keyOf = q => new URL(typeof q === "string" ? q : q.url, "https://x.test/app/").href;
    class Res { constructor(body, date) { this.body = body; this.ok = true; this.type = "basic"; this.headers = { get: () => date || null }; } text() { return Promise.resolve(this.body); } clone() { return this; } }
    const caches = { open: n => Promise.resolve({ match: q => Promise.resolve(store(n).get(keyOf(q))), put: (q, r) => { store(n).set(keyOf(q), r); return Promise.resolve(); }, addAll: () => Promise.resolve() }),
        match: q => { for (const m of Object.values(stores)) if (m.has(keyOf(q))) return Promise.resolve(m.get(keyOf(q))); return Promise.resolve(undefined); }, keys: () => Promise.resolve(Object.keys(stores)), delete: () => Promise.resolve() };
    class D extends Date { static now() { return now; } }
    const ctx = vm.createContext({ self: { addEventListener: (k, f) => { on[k] = f; }, skipWaiting() {}, location: { origin: "https://x.test" }, clients: { claim() {} } }, caches, Response: Res, URL, Date: D, Promise, console,
        importScripts: () => vm.runInContext('var APP_VERSION = "7.3.0";', ctx),
        fetch: q => { const u = keyOf(q); if (!online) return Promise.reject(new Error("offline")); asked.push(u.split("/app/")[1]); return Promise.resolve(new Res(/version\.js/.test(u) ? `const APP_VERSION = "${server}";` : "file", new Date(now).toUTCString())); } });
    vm.runInContext(read("public/sw.js"), ctx);
    const get = (f, mode) => new Promise((ok, no) => on.fetch({ request: { method: "GET", url: "https://x.test/app/" + f, mode: mode || "no-cors" }, respondWith: p => p.then(ok, no) }));
    const open = async () => { asked = []; await get("", "navigate"); for (const f of ["js/version.js", "js/config.js", "js/core.js", "css/base.css"]) await get(f); await new Promise(r => setTimeout(r)); return asked; };
    const own = a => a.includes("js/core.js") || a.includes("css/base.css");
    check("opening: the first time, every file is asked for", own(await open()));
    now += 10 * 60000; check("opening: in the first 30 minutes of a version, files are still asked for", own(await open()));
    now += 40 * 60000; await open();
    now += 60000; let a = await open();
    check("opening: after that, the app's files come from the saved copy", !own(a), a);
    check("opening: the page, version.js and config.js are asked for every time", a.includes("") && a.includes("js/version.js") && a.includes("js/config.js"), a);
    server = "7.3.1"; check("opening: a newer version on the server: every file is asked for", own(await open())); server = "7.3.0";
    now += 25 * 3600000; check("opening: a copy older than a day is asked for again", own(await open()));
    online = false; let ok = true; try { await get("", "navigate"); await get("js/core.js"); } catch (e) { ok = false; }
    check("opening: without a connection the saved copy is used", ok);
}

async function clash() {
    const src = read("public/js/store.js");
    const make = refusals => {
        const log = { tries: 0, stored: { n: 0 } };
        const db = { collection: () => ({ doc: id => ({ id }) }), runTransaction: async f => {
            log.tries++;
            const writes = [];
            await f({ get: async ref => ({ exists: true, id: ref.id, data: () => ({ ...log.stored }) }), update: (r, d) => writes.push(d), set() {}, delete() {} });
            if (refusals-- > 0) { log.stored.n += 10; throw Object.assign(new Error("no"), { code: "permission-denied" }); }
            writes.forEach(d => Object.assign(log.stored, d));
        } };
        const ctx = vm.createContext({ Bundles: { mend: (c, i, d) => d, lost: () => false, probesOf: () => [], ranBefore: async () => false }, stampChg: (o, d) => d, ReadStats: { add() {} }, clone: x => JSON.parse(JSON.stringify(x)), fvToFs: d => d, checkBuilt: b => b, PLAIN_TX_MAX: 450, db, console });
        vm.runInContext(cut(src, "async function commitReadTx", "// ---------------------------------------------------------------------"), ctx);
        return { log, save: build => ctx.commitReadTx(db, null, [{ op: "read", reads: [["shows", "s"]], build }]) };
    };
    const add = ([d]) => [{ op: "update", col: "shows", id: "s", data: { n: d.n + 1 } }];
    let x = make(1); await x.save(add);
    check("clash: refused once because someone saved in the same instant: tried again on the newer record", x.log.tries === 2 && x.log.stored.n === 11, x.log);
    x = make(99); let err = null; try { await x.save(add); } catch (e) { err = e; }
    check("clash: a real refusal stops after three tries and is reported", x.log.tries === 3 && err && err.code === "permission-denied", x.log);
    x = make(0); err = null; try { await x.save(() => { throw new Error("Already lent"); }); } catch (e) { err = e; }
    check("clash: a save the app itself refuses is not repeated", x.log.tries === 1 && err.message === "Already lent", x.log);
}

async function hidden() {
    const src = read("public/js/availability.js");
    const ctx = vm.createContext({ store: { mode: "demo" }, uniq: a => [...new Set(a)], nowIso: () => "now", myEmail: () => "b@x", PUBLISH_FROM: "2027-01", monthPublished: m => m < "2027-02", Bundles: { resolve: d => d }, console });
    vm.runInContext(cut(src, "const Hidden = (() => {", "// Everyone's records of one month") + "\nglobalThis.H = Hidden;", ctx);
    const H = ctx.H, id = "u1_2027-02";
    const own = { id, uid: "u1", month: "2027-02", name: "A", avail: ["01"], soft: [], conf: ["09"], withdrawn: [], updatedAt: "1" }, apart = { soft: ["03"], conf: ["04"], withdrawn: [], updatedAt: "2" };
    const j = H.join(own, apart, id);
    check("hidden month: bookers see both records as one", same(j.soft, ["03"]) && same(j.conf, ["04", "09"]) && same(j.avail, ["01", "03", "04", "09"]) && same(j.own, ["01"]), j);
    const [plain] = await H.split([{ op: "update", col: "avail", id: "u1_2026-12", data: {}, book: "2026-12" }]);
    check("a month before 2027: a booking is saved as before", plain.op === "update");
    const [op] = await H.split([{ op: "update", col: "avail", id, data: { conf: ["04", "05", "09"] }, book: "2027-02" }]);
    const out = op.build([own, apart]);
    const d = out.find(o => o.col === "bookings").data, a = out.find(o => o.col === "avail").data;
    check("hidden month: the save goes to the kept-apart record, whole", same(d.conf, ["04", "05", "09"]) && same(d.soft, ["03"]) && d.uid === "u1" && d.month === "2027-02", d);
    check("hidden month: ...and the member's own record loses its bookings, not its free days", same(a.conf, []) && same(a.soft, []) && !("avail" in a), a);

    // v7.3.2: one show per person per day (shows{} on the booking record)
    const place = async (p, shows) => { const [o] = await H.split([{ op: "update", col: "avail", id, data: { soft: ["04"] }, book: "2027-02", place: p }]); return o.build([own, { ...apart, shows }]).find(x => x.col === "bookings").data.shows; };
    const refused = async (p, shows) => { try { await place(p, shows); return null; } catch (e) { return e.placeHeld || String(e); } };
    check("one show a day: booking takes the day", same(await place({ day: "04", take: "A" }, {}), { "04": "A" }));
    check("one show a day: the same show again is fine", same(await place({ day: "04", take: "A" }, { "04": "A" }), { "04": "A" }));
    check("one show a day: a second show is refused, and says which one holds the day", same(await refused({ day: "04", take: "B" }, { "04": "A" }), { id, day: "04", job: "A" }));
    check("one show a day: a status change fills an empty place, never takes one", same(await place({ day: "04", fill: "B" }, {}), { "04": "B" }) && same(await place({ day: "04", fill: "B" }, { "04": "A" }), { "04": "A" }));
    check("one show a day: taking someone off gives back that show's place only", same(await place({ day: "04", free: "A" }, { "04": "A", "09": "C" }), { "09": "C" }) && same(await place({ day: "04", free: "B" }, { "04": "A" }), { "04": "A" }) && same(await place({ day: "04", free: "*" }, { "04": "A" }), {}));
    check("one show a day: a save that says nothing about the place keeps it", same(await place(undefined, { "04": "A" }), { "04": "A" }));
}

(async () => {
    backup(); await worker(); await clash(); await hidden();
    console.log(`\n${pass}/${pass + fail} v7.2 / v7.3 checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.log("FAIL", e); process.exit(1); });
