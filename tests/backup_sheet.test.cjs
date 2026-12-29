// Offline test of the backup Sheet writer in apps-script/Code.gs (mock Sheet, no Google).  Run: node tests/backup_sheet.test.cjs
// The second half runs the web app (doPost) and the nightly snapshot against fakes of Firestore, the script lock and
// the Sheet that record the order things happen in (v6.7: one lock, taken first; a snapshot is one moment or nothing).
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "../apps-script/Code.gs"), "utf8");

const events = [];                  // what happened, in order: "auth", "lock", "unlock", "fs:get:<path>", "fs:list:<col>", "fs:batchGet", "write:<tab>", "sleep"
class Sheet {
    constructor(name) { this.name = name; this.v = []; this.notes = {}; this.failWrites = 0; this.cellsRead = 0; }
    getLastRow() { let m = 0; this.v.forEach((r, i) => { if (r && r.some(x => x !== "")) m = i + 1; }); return m; }
    getRange(r, c, nr, nc) {
        nr = nr || 1; nc = nc || 1;
        const sh = this, px = {
            setNumberFormat: () => px, setFontWeight: () => px,
            getValues: () => { if (r > 1) sh.cellsRead += nr * nc; return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => ((sh.v[r - 1 + i] || [])[c - 1 + j] ?? ""))); },
            setValues: vs => {
                if (r > 1 && sh.failWrites > 0) { sh.failWrites--; throw new Error("Service Spreadsheets failed while accessing document"); }
                if (r > 1) events.push("write:" + sh.name);
                vs.forEach((row, i) => { const R = sh.v[r - 1 + i] || (sh.v[r - 1 + i] = []); row.forEach((x, j) => { R[c - 1 + j] = x; }); }); return px;
            },
            // As in Sheets: clearing content and setting values leave notes alone.
            clearContent: () => { for (let i = 0; i < nr; i++) { const R = sh.v[r - 1 + i]; if (R) for (let j = 0; j < nc; j++) R[c - 1 + j] = ""; } return px; },
            setNote: n => { sh.notes[r + "," + c] = String(n); return px; },
            getNote: () => sh.notes[r + "," + c] || ""
        };
        return px;
    }
    setFrozenRows() {}
    rows() { return this.v.slice(1).filter(r => r && r.some(x => x !== "")); }
}
const sheets = {};
const SS = { getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n)) };
const Utilities = {
    formatDate: (d, tz) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map(x => [x.type, x.value]));
        return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
    },
    DigestAlgorithm: { SHA_256: "sha256" },
    computeDigest: (alg, s) => [...require("crypto").createHash("sha256").update(String(s)).digest()],
    base64EncodeWebSafe: b => Buffer.from(b).toString("base64url"),
    sleep: () => { events.push("sleep"); }
};

// ---------------------------------------------------------------- fake Firestore (REST shapes) + identity lookup
const db = new Map();               // "col/id" -> plain data
const enc = v => v === null || v === undefined ? { nullValue: null }
    : typeof v === "string" ? { stringValue: v }
    : typeof v === "boolean" ? { booleanValue: v }
    : typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
    : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } }
    : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const docOut = (p, data, name) => ({ name: name || "projects/p/databases/(default)/documents/" + p, fields: enc(data).mapValue.fields });
const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => typeof body === "string" ? body : JSON.stringify(body) });
let hook = () => {};                // (event) => void, runs after each Firestore answer is made: a "stock save" in the middle of a read
let failList = null;                // a collection whose listing fails on its second page
const UrlFetchApp = { fetch(url, opts) {
    opts = opts || {};
    if (/identitytoolkit/.test(url)) {
        events.push("auth");
        const uid = String(JSON.parse(opts.payload).idToken).replace(/^tok-/, "");
        return reply(200, { users: [{ localId: uid, email: uid + "@showbase.local", emailVerified: true }] });
    }
    const m = url.match(/\/documents(.*)$/);
    const rest = m ? m[1] : "";
    let ev, out;
    if (rest === ":batchGet") {
        ev = "fs:batchGet";
        out = reply(200, JSON.parse(opts.payload).documents.map(n => {
            const p = n.split("/documents/")[1];
            return db.has(p) ? { found: docOut(p, db.get(p), n) } : { missing: n };
        }));
    } else {
        const [p, q] = rest.slice(1).split("?");
        if (opts.headers && /^Bearer tok-/.test(opts.headers.Authorization || "")) {           // verifyUser_: own profile, as the caller
            events.push("auth");
            return db.has(p) ? reply(200, docOut(p, db.get(p))) : reply(404, "{}");
        }
        if (p.includes("/")) {
            ev = "fs:get:" + p;
            out = db.has(p) ? reply(200, docOut(p, db.get(p))) : reply(404, { error: { code: 404 } });
        } else {
            ev = "fs:list:" + p;
            const params = new URLSearchParams(q || "");
            const size = +(params.get("pageSize") || 300), from = +(params.get("pageToken") || 0);
            const all = [...db.keys()].filter(k => k.split("/")[0] === p).sort();
            if (failList === p && from > 0) out = reply(503, "unavailable");
            else {
                const page = all.slice(from, from + size).map(k => docOut(k, db.get(k)));
                out = reply(200, from + size < all.length ? { documents: page, nextPageToken: String(from + size) } : { documents: page });
            }
        }
    }
    events.push(ev);
    hook(ev);
    return out;
} };
let lockBusy = false;
const LockService = { getScriptLock: () => ({
    waitLock: () => { events.push("lock"); if (lockBusy) throw new Error("Lock timeout: another process was holding the lock for too long."); },
    releaseLock: () => { events.push("unlock"); }
}) };
const props = {};
const PropertiesService = { getScriptProperties: () => ({ setProperty: (k, v) => { props[k] = String(v); }, getProperty: k => props[k] ?? null, deleteProperty: k => { delete props[k]; } }) };
const ContentService = { MimeType: { JSON: "json" }, createTextOutput: s => ({ setMimeType: () => ({ body: JSON.parse(s) }) }) };
const cacheStore = new Map();        // the script cache: key -> { v, secs }
const ctx = {
    Utilities, console: { log() {}, error() {}, warn() {} }, JSON, Date, Object, Array, String, Number, Math, Error, encodeURIComponent,
    UrlFetchApp, LockService, PropertiesService, ContentService,
    CacheService: { getScriptCache: () => ({ get: k => cacheStore.has(k) ? cacheStore.get(k).v : null, put: (k, v, secs) => { cacheStore.set(k, { v: String(v), secs }); }, remove: k => { cacheStore.delete(k); } }) },
    ScriptApp: { getOAuthToken: () => "owner-token" },
    SpreadsheetApp: { getActiveSpreadsheet: () => SS, flush: () => { events.push("flush"); }, getUi: () => ({ alert() {} }) }
};
vm.createContext(ctx);
vm.runInContext(src + "\nthis.applyItems_ = applyItems_; this.TABS = TABS; this.doPost = doPost; this.nightlySnapshot = nightlySnapshot;", ctx);

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const col = (tab, name) => ctx.TABS[tab].cols.indexOf(name);
const asset = (id, extra) => ({ id, category: "Cables", brand: "Generic", model: "XLR", condition: "Available", updatedAt: "2026-10-21T09:42:10.000Z", ...(extra || {}) });

ctx.applyItems_(SS, [{ kind: "asset", op: "upsert", data: asset("a1") }, { kind: "asset", op: "upsert", data: asset("a2") }, { kind: "asset", op: "upsert", data: asset("a3") }]);
const inv = sheets["Inventory"];
check("times are written in SGT", inv.rows()[0][col("asset", "updatedAt")] === "2026-10-21 17:42:10");
check("time column headers say SGT", inv.v[0][col("asset", "updatedAt")] === "updatedAt (SGT)" && inv.v[0][col("asset", "category")] === "category");

ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "a2" } }]);
const del = sheets["Deleted Inventory"];
check("a deleted asset leaves the Inventory tab", inv.rows().length === 2 && !inv.rows().some(r => r[0] === "a2"));
check("...and moves to Deleted Inventory with its details and a deletedAt time (SGT)", del && del.rows().length === 1 && del.rows()[0][0] === "a2"
    && del.rows()[0][col("asset", "model")] === "XLR" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(del.rows()[0][col("asset", "deletedAt")]));

// an older version left a deleted row (with deletedAt) in Inventory; and a3 vanished without a delete reaching the Sheet
inv.v.push(["old1", "", "Cables", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "2026-10-01T00:00:00Z"]);
ctx.applyItems_(SS, [{ kind: "asset", op: "snapshot", rows: [asset("a1"), asset("a4")] }]);
check("Backup now / nightly: Inventory holds exactly the live assets", inv.rows().map(r => r[0]).sort().join() === "a1,a4");
check("...assets no longer in the database move to Deleted Inventory", del.rows().map(r => r[0]).sort().join() === "a2,a3,old1");

ctx.applyItems_(SS, [{ kind: "log", op: "append", data: { at: "2026-10-21T16:30:00Z", action: "Asset deleted", id: "l1" } },
    { kind: "show", op: "upsert", data: { id: "s1", showDate: "2026-10-25", signedOutAt: "2026-10-21T01:00:00Z" } }]);
check("Log times are SGT (past midnight rolls to the next day)", sheets["Log"].rows()[0][col("log", "at")] === "2026-10-22 00:30:00");
check("plain dates like the show date stay as they are", sheets["Shows"].rows()[0][col("show", "showDate")] === "2026-10-25"
    && sheets["Shows"].rows()[0][col("show", "signedOutAt")] === "2026-10-21 09:00:00");

// ================================================================ v6.7: P1, a deleted asset's details are never wiped
// The delete reaches the script a second time (reply lost, the app sends it again). The asset is gone from the database,
// so the script only has its id: the kept row in Deleted Inventory must stay as it was.
ctx.applyItems_(SS, [{ kind: "asset", op: "upsert", data: asset("p1", { model: "SM58", serialNo: "SN-p1" }) }]);
ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "p1" } }]);
const p1Row = () => del.rows().find(r => r[0] === "p1") || [];
const p1Before = p1Row().slice();
ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "p1" } }]);
check("P1: a delete sent a second time keeps the deleted asset's details", p1Row()[col("asset", "model")] === "SM58" && p1Row()[col("asset", "serialNo")] === "SN-p1"
    && p1Row().join("|") === p1Before.join("|") && del.rows().filter(r => r[0] === "p1").length === 1);
// A batch that stops after one tab was written: the deleted asset must never end up in neither tab.
ctx.applyItems_(SS, [{ kind: "asset", op: "upsert", data: asset("p2", { model: "Beta 58" }) }]);
del.failWrites = 1;
let threw = false;
try { ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "p2" } }]); } catch (e) { threw = true; }
const p2Somewhere = inv.rows().some(r => r[0] === "p2" && r[col("asset", "model")] === "Beta 58") || del.rows().some(r => r[0] === "p2" && r[col("asset", "model")] === "Beta 58");
ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "p2" } }]);            // the app sends it again
const p2Row = del.rows().find(r => r[0] === "p2") || [];
check("P1: a batch that fails part way never loses the deleted asset (Deleted Inventory is saved first)", threw && p2Somewhere);
check("P1: ...and the batch sent again keeps its details", p2Row[col("asset", "model")] === "Beta 58" && !inv.rows().some(r => r[0] === "p2"));
ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "p3" } }]);
check("a delete for an asset the Sheet never had adds no row anywhere", !del.rows().some(r => r[0] === "p3"));

// ================================================================ v6.7: Software and IPs (multi-line) through update, snapshot, delete
const sw = "V2.14.1 Show control\nV1.0 Backup", ip = "10.0.0.5 Main\n10.0.0.6 Spare";
ctx.applyItems_(SS, [{ kind: "asset", op: "upsert", data: asset("sw1", { software: sw, ips: ip, softwareAt: "2026-11-01T02:00:00Z", ipsAt: "2026-11-02T02:00:00Z" }) }]);
const swRow = () => inv.rows().find(r => r[0] === "sw1") || [];
check("Software / IPs: an ordinary update keeps both multi-line values", swRow()[col("asset", "software")] === sw && swRow()[col("asset", "ips")] === ip);
ctx.applyItems_(SS, [{ kind: "asset", op: "snapshot", rows: inv.rows().map(r => r[0] === "sw1" ? asset("sw1", { software: sw, ips: ip }) : { id: r[0] }) }]);
check("Software / IPs: a full snapshot keeps both multi-line values", swRow()[col("asset", "software")] === sw && swRow()[col("asset", "ips")] === ip);
ctx.applyItems_(SS, [{ kind: "asset", op: "delete", data: { id: "sw1" } }]);
const swDel = del.rows().find(r => r[0] === "sw1") || [];
check("Software / IPs: a deleted asset keeps both in Deleted Inventory", swDel[col("asset", "software")] === sw && swDel[col("asset", "ips")] === ip);

// ================================================================ v6.7: the web app and the nightly, against fakes
// A clean Sheet and database for this half.
Object.keys(sheets).forEach(k => delete sheets[k]);
const post = body => ctx.doPost({ postData: { contents: JSON.stringify(body) } }).body;
db.set("users/uAdmin", { status: "active", role: "Admin" });
db.set("users/uCrew", { status: "active", role: "Crew" });
// Six bundles: the listing reads 5 per page, so "zz-1" comes on a second page.
const bundle = (bid, cat, v, items) => db.set("invBundles/" + bid, { cat, v, items, last: [] });
const meta = (seq, vs) => db.set("invMeta/changes", { seq, bundles: Object.fromEntries(Object.entries(vs).map(([b, v]) => [b, { cat: b, v, n: 1, sz: 10 }])), recent: [] });
const BIDS = ["aa-1", "bb-1", "cc-1", "dd-1", "ee-1", "zz-1"];
function seedBundles() {
    cacheStore.clear();              // a fresh case: any hold left by an earlier skipped full backup has run out
    [...db.keys()].filter(k => k.startsWith("invBundles/") || k.startsWith("invMeta/")).forEach(k => db.delete(k));
    BIDS.forEach(b => bundle(b, b, 1, { ["x-" + b]: { category: b, model: "M-" + b } }));
    db.get("invBundles/zz-1").items.mover = { category: "zz-1", model: "Mover" };
    meta(1, Object.fromEntries(BIDS.map(b => [b, 1])));
}
seedBundles();
const invIds = () => (sheets["Inventory"] ? sheets["Inventory"].rows().map(r => r[0]).sort().join() : "");
const delIds = () => (sheets["Deleted Inventory"] ? sheets["Deleted Inventory"].rows().map(r => r[0]).sort().join() : "");
const firstFs = () => events.findIndex(e => /^fs:/.test(e));
const all7 = ["mover", ...BIDS.map(b => "x-" + b)].sort().join();

// 1. Ordinary batch: the lock comes before the first Firestore read; the sign-in check stays outside it.
db.set("inventory/o1", { category: "Cables", model: "XLR" });
events.length = 0;
let out = post({ idToken: "tok-uCrew", items: [{ kind: "asset", op: "upsert", id: "o1" }] });
check("lock first: an ordinary request takes the lock before it reads Firestore", out.ok && events.indexOf("lock") >= 0 && events.indexOf("lock") < firstFs());
check("lock first: the sign-in check is made before waiting for the lock", events.indexOf("auth") >= 0 && events.lastIndexOf("auth") < events.indexOf("lock"));
check("lock first: the lock is let go after the Sheet is written", events.lastIndexOf("write:Inventory") > 0 && events.lastIndexOf("unlock") > events.lastIndexOf("write:Inventory"));
check("old app's reply fields are still there (ok, count, by)", out.ok === true && out.count === 1 && out.by === "uCrew@showbase.local");

// 2. A busy lock: nothing is read and nothing is written; the app is told why.
events.length = 0; lockBusy = true;
out = post({ idToken: "tok-uCrew", items: [{ kind: "asset", op: "upsert", id: "o1" }] });
lockBusy = false;
check("a busy lock: no Firestore read is wasted and the reply says so", !out.ok && /lock/i.test(out.error) && firstFs() === -1);

// 3. Backup now: lock first, one moment, the A1 note and the reply.
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("lock first: a Backup now request takes the lock before it reads Firestore", out.ok && events.indexOf("lock") >= 0 && events.indexOf("lock") < firstFs());
check("Backup now: Inventory holds every asset in the bundles", invIds() === all7);
check("Backup now: the reply carries the asset count and the time", !!out.snapshot && out.snapshot.count === 7 && !isNaN(Date.parse(out.snapshot.at)) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(out.snapshot.atSgt || ""));
const note = () => (sheets["Inventory"] ? sheets["Inventory"].getRange(1, 1).getNote() : "");
check("Backup now: a note on Inventory A1 says when (SGT) and how many assets", /SGT/.test(note()) && /\b7 assets\b/.test(note()) && !!out.snapshot && note().includes(out.snapshot.atSgt));
check("Backup now: the lastSnapshot property says the same", /SGT/.test(props.lastSnapshot || "") && /\b7 assets\b/.test(props.lastSnapshot || ""));
check("the A1 note is a note, not a value: the header cell is unchanged", sheets["Inventory"].v[0][0] === "id");
post({ idToken: "tok-uCrew", items: [{ kind: "asset", op: "upsert", id: "o1" }] });
check("the A1 note stays after a later ordinary request rewrites the tab", /\b7 assets\b/.test(note()) && invIds().includes("o1"));

// 4. A stock save in the middle of the read (seq moves once): read again, written on the second try.
// The save moves "mover" from zz-1 (page 2, not read yet) to aa-1 (page 1, already read): a one-try read misses it.
seedBundles();
let moved = false;
hook = ev => {
    if (moved || ev !== "fs:list:invBundles") return;
    moved = true;
    const zz = db.get("invBundles/zz-1"), aa = db.get("invBundles/aa-1");
    aa.items.mover = zz.items.mover; delete zz.items.mover; aa.v = 2; zz.v = 2;
    meta(2, Object.fromEntries(BIDS.map(b => [b, b === "aa-1" || b === "zz-1" ? 2 : 1])));
};
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
hook = () => {};
check("seq moved once: read again and written on the second try", out.ok && events.filter(e => e === "fs:get:invMeta/changes").length === 4 && events.includes("sleep"));
check("seq moved once: an asset that moved category is in Inventory, once", invIds() === all7);
check("seq moved once: ...and nothing live was moved to Deleted Inventory", !delIds().split(",").includes("mover") && !delIds().split(",").some(x => /^x-/.test(x)));

// 5. Stock keeps changing: nothing is written, the reason is kept, the app is told.
seedBundles();
let seq = 1;
hook = ev => { if (ev === "fs:list:invBundles") meta(++seq, Object.fromEntries(BIDS.map(b => [b, 1]))); };
const before = () => JSON.stringify([sheets["Inventory"] ? sheets["Inventory"].v : null, sheets["Deleted Inventory"] ? sheets["Deleted Inventory"].v : null, note()]);
db.delete("inventory/o1");
let snapBefore = before();
delete props.lastSnapshotSkipped;
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
hook = () => {};
check("seq keeps moving: nothing is written to Inventory or Deleted Inventory", before() === snapBefore && !events.some(e => /^write:/.test(e)));
check("seq keeps moving: the app gets ok: false with a plain reason", out.ok === false && /being changed/.test(out.error || "") && out.snapshotSkipped === true);
check("seq keeps moving: tried 3 times, then gave up", events.filter(e => e === "fs:get:invMeta/changes").length === 6 && events.filter(e => e === "sleep").length === 2);
check("seq keeps moving: why it was skipped is kept (lastSnapshotSkipped)", /SGT/.test(props.lastSnapshotSkipped || "") && /seq/.test(props.lastSnapshotSkipped || ""));
check("seq keeps moving: the lock is let go", events[events.length - 1] === "unlock");
// 5b. Asked again within the minute (apps before v6.7 ask every 30 s for as long as they are open): the same answer,
// without reading the bundles again, so a stuck request cannot spend the day's free reads.
const held = cacheStore.get("snapHold");
check("seq keeps moving: the next minute's requests are held (60 s)", !!held && held.secs === 60);
const skippedAt = props.lastSnapshotSkipped;
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("asked again within the minute: the same answer and not one Firestore read", out.ok === false && out.snapshotSkipped === true && /being changed/.test(out.error || "")
    && !events.some(e => /^fs:/.test(e)) && before() === snapBefore && props.lastSnapshotSkipped === skippedAt && events[events.length - 1] === "unlock");
events.length = 0;
out = post({ idToken: "tok-uCrew", items: [{ kind: "asset", op: "upsert", id: "x-aa-1" }] });
check("...while ordinary changes still go through", out.ok === true && events.includes("fs:batchGet"));
ctx.nightlySnapshot();
check("...and the nightly snapshot does not wait for it", /nightly/.test(note()) && cacheStore.has("snapHold"));

// 6. The nightly: takes the lock first, and also writes nothing when stock keeps changing.
seedBundles();
events.length = 0;
ctx.nightlySnapshot();
check("lock first: the nightly snapshot takes the lock before it reads Firestore", events.indexOf("lock") >= 0 && events.indexOf("lock") < firstFs() && events.lastIndexOf("unlock") > events.lastIndexOf("write:Inventory"));
check("nightly: the A1 note and lastSnapshot are updated", /nightly/.test(note()) && /nightly/.test(props.lastSnapshot || "") && /\b7 assets\b/.test(note()));
hook = ev => { if (ev === "fs:list:invBundles") meta(++seq, Object.fromEntries(BIDS.map(b => [b, 1]))); };
snapBefore = before(); delete props.lastSnapshotSkipped;
let nightlyThrew = false;
try { ctx.nightlySnapshot(); } catch (e) { nightlyThrew = true; }
hook = () => {};
check("nightly: stock keeps changing, nothing written, reason kept", before() === snapBefore && /nightly/.test(props.lastSnapshotSkipped || "") && !nightlyThrew);

// 7. An asset stored in two bundles, with seq and the versions in step: no save landed mid-read, so this is how the
// stock is stored (an old bookkeeping slip). The backup is written with the copy saved last, and the Admin is told.
seedBundles();
db.get("invBundles/aa-1").items["x-aa-1"].updatedAt = "2026-11-01T00:00:00.000Z";
db.get("invBundles/bb-1").items["x-aa-1"] = { category: "bb-1", model: "Saved last", updatedAt: "2026-12-01T00:00:00.000Z" };
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
const twiceRow = sheets["Inventory"].rows().filter(r => r[0] === "x-aa-1");
check("an asset stored in two bundles: the backup is written, with it once, as the copy saved last", out.ok === true && invIds() === all7 && twiceRow.length === 1 && twiceRow[0][col("asset", "model")] === "Saved last");
check("...and the reply and the A1 note say how many are stored twice, and what to do", !!out.snapshot && out.snapshot.twice === 1 && out.snapshot.count === 7 && /1 asset is stored twice/.test(note()) && /Rebuild bundles/.test(note()));
seedBundles();
db.get("invBundles/aa-1").items["x-aa-1"].updatedAt = "2026-12-05T00:00:00.000Z";
db.get("invBundles/bb-1").items["x-aa-1"] = { category: "bb-1", model: "Older copy", updatedAt: "2026-12-01T00:00:00.000Z" };
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("...whichever bundle holds the newer copy", out.ok === true && (sheets["Inventory"].rows().find(r => r[0] === "x-aa-1") || [])[col("asset", "model")] !== "Older copy");
seedBundles();
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("...and a clean set of bundles says nothing about it", out.ok === true && out.snapshot.twice === undefined && !/stored twice/.test(note()));

// 8. A bundle being rebuilt, or left by a stopped rebuild (its version is not the one invMeta/changes lists): nothing is
// written, the Admin is told what to do, and waiting a few seconds would not mend it, so it is read once, not three times.
seedBundles();
db.get("invBundles/cc-1").v = 2;
snapBefore = before();
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("a bundle out of step with invMeta/changes: nothing written", out.ok === false && before() === snapBefore && /out of step/.test(props.lastSnapshotSkipped || ""));
check("...the Admin is told to wait for, or run, Rebuild bundles", out.snapshotSkipped === true && /out of step/.test(out.error || "") && /Rebuild bundles/.test(out.error || "") && !/being changed/.test(out.error || ""));
check("...read once, with no waiting", events.filter(e => e === "fs:get:invMeta/changes").length === 2 && !events.includes("sleep"));
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("...asked again while nothing has changed: one small read, the bundles are not read again", out.ok === false && out.snapshotSkipped === true && /out of step/.test(out.error || "")
    && events.filter(e => /^fs:/.test(e)).join() === "fs:get:invMeta/changes" && before() === snapBefore && (cacheStore.get("snapHold") || {}).secs === 600);
db.get("invBundles/cc-1").v = 5; meta(5, Object.fromEntries(BIDS.map(b => [b, b === "cc-1" ? 5 : 1])));     // Rebuild bundles finished (invMeta/changes moved)
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("...and once the bundles are rebuilt, the next Full backup runs at once", out.ok === true && invIds() === all7 && events.includes("fs:list:invBundles") && !cacheStore.has("snapHold"));

// 9. A bundle left over from a stopped rebuild (not listed in invMeta/changes) is not read into the backup, as in the app.
seedBundles();
bundle("old-9", "old", 1, { ghost: { category: "old", model: "Ghost" } });
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
db.delete("invBundles/old-9");
check("a bundle invMeta/changes does not list is left out, as the app does", out.ok && !invIds().split(",").includes("ghost") && !!out.snapshot && out.snapshot.count === 7);

// 10. A failed page read never reaches "move to Deleted Inventory".
seedBundles();
failList = "invBundles";
snapBefore = before();
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
failList = null;
check("a failed page read writes nothing and moves nothing to Deleted Inventory", out.ok === false && /Firestore read failed/.test(out.error || "") && before() === snapBefore);

// 11. Before the bundles are built: every asset record is read (cannot be one moment), still under the lock.
[...db.keys()].filter(k => k.startsWith("invBundles/") || k.startsWith("invMeta/")).forEach(k => db.delete(k));
db.set("inventory/r1", { category: "Cables", model: "XLR" }); db.set("inventory/r2", { category: "Mics", model: "SM58", software: sw, ips: ip });
events.length = 0;
out = post({ idToken: "tok-uAdmin", items: [{ kind: "asset", op: "snapshot" }] });
check("no bundles yet: Backup now reads every asset record, under the lock", out.ok && invIds() === "r1,r2" && events.indexOf("lock") >= 0 && events.indexOf("lock") < events.indexOf("fs:list:inventory"));
const r2 = (sheets["Inventory"].rows().find(r => r[0] === "r2") || []);
check("Software / IPs: a full snapshot from the database keeps both multi-line values", r2[col("asset", "software")] === sw && r2[col("asset", "ips")] === ip);
db.delete("inventory/r1"); db.delete("inventory/r2");

// 12. The old app (v6.2): a batch of 100 with a Backup now item that still carries every row.
seedBundles();
const oldItems = [{ kind: "asset", op: "snapshot", rows: [{ id: "madeUp", model: "Fake" }] }];
for (let i = 0; i < 99; i++) oldItems.push({ kind: "log", op: "append", id: "lg" + i, data: { id: "lg" + i } });
for (let i = 0; i < 99; i++) db.set("logs/lg" + i, { at: "2026-12-01T01:00:00Z", action: "Asset edited", by: "x" });
out = post({ idToken: "tok-uAdmin", items: oldItems });
check("old app: rows sent with Backup now are ignored; the snapshot is built from the database", out.ok && !invIds().includes("madeUp") && invIds() === all7);
check("old app: reply still has ok, count and by", out.ok === true && out.count === 100 && out.by === "uAdmin@showbase.local");
check("old app: the 99 Log lines are written", !!sheets["Log"] && sheets["Log"].rows().length === 99);

// 13. A batch sent again after a lost reply does not log its lines twice.
out = post({ idToken: "tok-uAdmin", items: oldItems.slice(1, 51) });
check("Log lines once: a batch sent again adds no Log line", out.ok && sheets["Log"].rows().length === 99 && out.logSkipped === 50);
db.set("logs/dup1", { at: "2026-12-01T02:00:00Z", action: "Asset edited" });
post({ idToken: "tok-uAdmin", items: [{ kind: "log", op: "append", id: "dup1" }, { kind: "log", op: "append", id: "dup1" }] });
check("Log lines once: the same line twice in one batch is written once", sheets["Log"].rows().filter(r => r[col("log", "id")] === "dup1").length === 1);
db.set("logs/new1", { at: "2026-12-01T02:00:00Z", action: "Asset edited" });
post({ idToken: "tok-uAdmin", items: [{ kind: "log", op: "append", id: "new1" }] });
check("Log lines once: a new line is still added", sheets["Log"].rows().length === 101);
// Bound: on a long Log only the last lines are looked at.
const lg = sheets["Log"];
for (let i = 0; i < 4000; i++) lg.v.push(["2026-01-01 00:00:00", "", "", "", "", "", "", "", "", "filler" + i, ""]);
lg.cellsRead = 0;
db.set("logs/new2", { at: "2026-12-01T03:00:00Z", action: "Asset edited" });
post({ idToken: "tok-uAdmin", items: [{ kind: "log", op: "append", id: "new2" }] });
check("Log lines once: on a long Log only the last 2,000 ids are read", lg.cellsRead > 0 && lg.cellsRead <= 2000 && lg.rows().some(r => r[col("log", "id")] === "new2"));

// 14. Only Admins can ask for a full backup (unchanged), and nothing is written then.
snapBefore = before();
out = post({ idToken: "tok-uCrew", items: [{ kind: "asset", op: "snapshot" }] });
check("a full backup from someone who isn't an Admin is refused and writes nothing", out.ok === false && /Only Admins/.test(out.error || "") && before() === snapBefore);

// ================================================================ v6.8 (change 7, B5): a big round's lines in part records beside it
// The Audits tab's not-found column reads them; a very long list is cut to fit one Sheet cell (50,000 characters).
const aLine = (i, checked) => ({ id: "x" + i, label: "SM58 #" + i, location: "Rack " + i, checked, model: "SM58", category: "Mics", condition: "Available", qty: 1 });
db.set("audits/A1", { name: "Nov", venue: "Warehouse", status: "closed", closedAt: "2026-11-20T02:00:00Z", summary: { total: 4, checked: 2, discrepancies: 0, parts: 2 } });
db.set("auditLines/A1_0", { roundId: "A1", part: 0, items: [aLine(1, true), aLine(2, false)] });
db.set("auditLines/A1_1", { roundId: "A1", part: 1, items: [aLine(3, true), aLine(4, false)] });
db.set("audits/A0", { name: "Oct", venue: "Store", status: "closed", summary: { total: 2, checked: 1, items: [aLine(5, true), aLine(6, false)] } });
db.set("audits/A3", { name: "Dec", venue: "Store", status: "open" });
events.length = 0;
out = post({ idToken: "tok-uCrew", items: [{ kind: "audit", op: "upsert", id: "A1" }, { kind: "audit", op: "upsert", id: "A0" }, { kind: "audit", op: "upsert", id: "A1" }, { kind: "audit", op: "upsert", id: "A3" }] });
const aud = id => sheets["Audits"].rows().find(r => r[0] === id);
check("v6.8 B5: a round with its lines in parts gets its not-found list from both parts", out.ok && aud("A1")[col("audit", "notFound")] === "2"
    && aud("A1")[col("audit", "notFoundItems")] === "SM58 #2 @ Rack 2; SM58 #4 @ Rack 4");
check("v6.8 B5: a round with its lines inside (every round before v6.8, and small ones) is unchanged", aud("A0")[col("audit", "notFoundItems")] === "SM58 #6 @ Rack 6");
check("v6.8 B5: an open round reads no parts", aud("A3") && aud("A3")[col("audit", "notFoundItems")] === "");
check("v6.8 B5: the parts cost one extra request (one read per part), only for a round that has them", events.filter(e => e === "fs:batchGet").length === 2);
events.length = 0;
post({ idToken: "tok-uCrew", items: [{ kind: "audit", op: "upsert", id: "A0" }] });
check("v6.8 B5: a request with no part-round makes no extra request", events.filter(e => e === "fs:batchGet").length === 1);
db.set("audits/A2", { name: "Big", venue: "Warehouse", status: "closed", summary: { total: 6000, checked: 0, parts: 1 } });
db.set("auditLines/A2_0", { roundId: "A2", part: 0, items: Array.from({ length: 6000 }, (_, i) => aLine(i, false)) });
out = post({ idToken: "tok-uCrew", items: [{ kind: "audit", op: "upsert", id: "A2" }] });
const nf = out.ok && aud("A2")[col("audit", "notFoundItems")];
check("v6.8 B5: a very long not-found list is cut to fit one Sheet cell (50,000 characters) and says how many more", out.ok && typeof nf === "string" && nf.length <= 50000
    && / and \d+ more \(see the PDF\)$/.test(nf) && nf.startsWith("SM58 #0 @ Rack 0; SM58 #1 @ Rack 1"));
db.set("audits/A4", { name: "Gone", venue: "Warehouse", status: "closed", summary: { total: 2, checked: 1, parts: 2 } });
db.set("auditLines/A4_0", { roundId: "A4", part: 0, items: [aLine(7, false)] });
out = post({ idToken: "tok-uCrew", items: [{ kind: "audit", op: "upsert", id: "A4" }] });
check("v6.8 B5: a missing part leaves the rest of the list and the row is still written", out.ok && aud("A4")[col("audit", "notFoundItems")] === "SM58 #7 @ Rack 7");

// v7.3: a Full backup by a Co-Admin only with that tick, and nobody after their last day of access
seedBundles();
const snapBy = (id, p) => { db.set("users/" + id, { status: "active", ...p }); cacheStore.clear(); return post({ idToken: "tok-" + id, items: [{ kind: "asset", op: "snapshot" }] }); };
check("v7.3: a Co-Admin without the Full backup tick is refused", snapBy("uCo", { role: "Co-Admin", perm: { admin: { fullBackup: false } } }).ok === false);
check("v7.3: ...with it, it runs", snapBy("uCo", { role: "Co-Admin", perm: { admin: { fullBackup: true } } }).ok === true);
check("v7.3: ...a Member never, even with the value stored", snapBy("uMem", { role: "Member", perm: { admin: { fullBackup: true } } }).ok === false);
check("v7.3: someone whose last day of access has passed is refused", /ended/.test(snapBy("uCo", { role: "Co-Admin", accessUntil: "2026-01-01", perm: { admin: { fullBackup: true } } }).error));
check("v7.3: ...an Admin has no last day", snapBy("uAdmin", { role: "Admin", accessUntil: "2026-01-01" }).ok === true);

// v7.3.4: the app keeps what changed as one text
ctx.applyItems_(SS, [{ kind: "log", op: "append", data: { at: "2026-12-28T16:30:00Z", action: "Edited", id: "t1", changes: [], changesText: JSON.stringify([{ field: "condition", from: "", to: "Faulty" }, { field: "qty", from: "2", to: "3" }]) } },
    { kind: "log", op: "append", data: { at: "2026-12-28T16:31:00Z", action: "Edited", id: "t2", changes: [{ field: "qty", from: "1", to: "2" }] } }]);
const logged = id => sheets["Log"].rows().find(r => r[col("log", "id")] === id)[col("log", "changes")];
check("v7.3.4: what changed is written in the Log tab, from the new text and from the older list", logged("t1") === "condition: (blank) -> Faulty; qty: 2 -> 3" && logged("t2") === "qty: 1 -> 2");

console.log(`\n${pass}/${pass + fail} backup Sheet checks passed`);
process.exit(fail ? 1 : 0);
