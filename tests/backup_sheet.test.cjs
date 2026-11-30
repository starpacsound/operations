// Offline test of the backup Sheet writer in apps-script/Code.gs (mock Sheet, no Google).  Run: node tests/backup_sheet.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "../apps-script/Code.gs"), "utf8");

// ---------- a mock Sheet that behaves like the real one where it matters ----------
// Rejects a setValues whose size differs from the range or a range of 0 rows, refuses to delete every non-frozen row, shifts rows
// on delete / insert, and counts every call and every cell read or written (Apps Script quota is time).
const calls = { n: 0, by: {}, read: 0, written: 0 };
const resetCalls = () => { calls.n = 0; calls.by = {}; calls.read = 0; calls.written = 0; };
// faultIn = k: the k-th call that changes a Sheet fails (Sheets errors, time limits), to test a request that stops part way.
let faultIn = 0;
const CHANGES = ["setValues", "deleteRows", "insertRowsAfter", "clearContent", "setNumberFormat"];
const tally = name => {
    calls.n++; calls.by[name] = (calls.by[name] || 0) + 1;
    if (faultIn && CHANGES.includes(name) && --faultIn === 0) throw new Error("Service Spreadsheets failed while accessing document");
};
class Sheet {
    constructor(name) { this.name = name; this.v = []; this.f = []; this.rows0 = 1000; this.frozen = 0; }
    get maxRows() { return Math.max(this.rows0, this.v.length); }
    set maxRows(n) { this.rows0 = n; }
    getName() { return this.name; }
    getLastRow() { tally("getLastRow"); let m = 0; this.v.forEach((r, i) => { if (r && r.some(x => x !== "" && x !== undefined)) m = i + 1; }); return m; }
    getMaxRows() { tally("getMaxRows"); return this.maxRows; }
    setFrozenRows(k) { tally("setFrozenRows"); this.frozen = k; }
    insertRowsAfter(after, n) {
        tally("insertRowsAfter");
        if (after < 1 || after > this.maxRows) throw new Error("Those rows are out of bounds.");
        const max = this.maxRows;
        while (this.v.length < after) { this.v.push([]); this.f.push(undefined); }
        this.v.splice(after, 0, ...Array.from({ length: n }, () => []));
        this.f.splice(after, 0, ...Array(n).fill(this.f[after - 1]));   // like Sheets: new rows take the format above
        this.maxRows = max + n;
    }
    deleteRows(start, n) {
        tally("deleteRows");
        const max = this.maxRows;
        if (start < 1 || n < 1 || start + n - 1 > max) throw new Error("Those rows are out of bounds.");
        if (max - n <= this.frozen) throw new Error("Sorry, it is not possible to delete all non-frozen rows.");
        this.v.splice(start - 1, n); this.f.splice(start - 1, n);
        this.maxRows = max - n;
    }
    getRange(r, c, nr, nc) {
        tally("getRange");
        nr = nr === undefined ? 1 : nr; nc = nc === undefined ? 1 : nc;
        [r, c, nr, nc].forEach(x => { if (!Number.isInteger(x)) throw new Error("Cannot find method getRange(" + [r, c, nr, nc] + ")"); });
        if (r < 1 || c < 1) throw new Error("The coordinates of the range are outside the dimensions of the sheet.");
        if (nr < 1) throw new Error("The number of rows in the range must be at least 1.");
        if (nc < 1) throw new Error("The number of columns in the range must be at least 1.");
        // Past the last row / column is allowed: the live tabs (36 Maintenance columns, 4,000+ assets) grew that way.
        const sh = this, row = i => sh.v[r - 1 + i] || (sh.v[r - 1 + i] = []);
        const px = {
            setNumberFormat: fmt => { tally("setNumberFormat"); for (let i = 0; i < nr; i++) sh.f[r - 1 + i] = fmt; return px; },
            setFontWeight: () => { tally("setFontWeight"); return px; },
            getValues: () => { tally("getValues"); calls.read += nr * nc;
                return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const x = (sh.v[r - 1 + i] || [])[c - 1 + j]; return x === undefined ? "" : x; })); },
            setValues: vs => {
                tally("setValues");
                if (!Array.isArray(vs) || vs.length !== nr) throw new Error(`The number of rows in the data does not match the number of rows in the range. The data has ${vs && vs.length} but the range has ${nr}.`);
                vs.forEach(x => { if (!Array.isArray(x) || x.length !== nc) throw new Error(`The number of columns in the data does not match the number of columns in the range. The data has ${x && x.length} but the range has ${nc}.`); });
                vs.forEach(x => x.forEach(y => { if (typeof y === "string" && y.length > 50000) throw new Error("Your input contains more than the maximum of 50000 characters in a single cell."); }));
                calls.written += nr * nc;
                vs.forEach((x, i) => { const R = row(i); x.forEach((y, j) => { R[c - 1 + j] = y; }); });
                return px;
            },
            clearContent: () => { tally("clearContent"); for (let i = 0; i < nr; i++) { const R = sh.v[r - 1 + i]; if (R) for (let j = 0; j < nc; j++) R[c - 1 + j] = ""; } return px; }
        };
        return px;
    }
    rows() { return this.v.slice(1).filter(r => r && r.some(x => x !== "" && x !== undefined)); }
}
const book = () => { const sheets = {}; return { sheets, getSheetByName: n => sheets[n] || null, insertSheet: n => { tally("insertSheet"); return (sheets[n] = new Sheet(n)); } }; };
const SSbook = book(), sheets = SSbook.sheets, SS = SSbook;

// ---------- the rest of Apps Script, enough for doPost and the host-account set-up ----------
const enc = v => v === null || v === undefined ? { nullValue: null } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : typeof v === "boolean" ? { booleanValue: v }
    : typeof v === "number" ? { integerValue: String(v) } : typeof v === "object" ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } } : { stringValue: String(v) };
const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
const fsDocs = {};                 // "logs/l1" -> fields, what Firestore holds for trustedItems_
const patches = [], lockLog = [], batchGets = [];
let activeBook = SS;
const UrlFetchApp = { fetch(url, opt = {}) {
    if (url.endsWith("documents:batchGet")) {
        batchGets.push(JSON.parse(opt.payload).documents.length);
        return resp(200, JSON.parse(opt.payload).documents.map(name => {
            const key = name.split("/documents/")[1], d = fsDocs[key];
            return d ? { found: { name, fields: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, enc(v)])) } } : { missing: name };
        }));
    }
    if (/\/documents\/(invBundles|inventory)\?/.test(url)) return resp(200, url.includes("/inventory?") ? { documents: [{ name: "x/inventory/n1", fields: { model: enc("SM58") } }] } : {});
    if (url.includes("/accounts:lookup")) return resp(200, { users: [{ localId: "host1" }] });
    if (url.includes("/accounts:update")) return resp(200, {});
    if (url.includes("/documents/users/") && opt.method === "patch") { patches.push(JSON.parse(opt.payload)); return resp(200, {}); }
    throw new Error("unexpected fetch " + url.split("?")[0]);
} };
const Utilities = {
    formatDate: (d, tz) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map(x => [x.type, x.value]));
        return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
    },
    computeDigest: (alg, s) => Array.from(Buffer.from(String(s))), DigestAlgorithm: { SHA_256: "sha" },
    base64EncodeWebSafe: b => Buffer.from(b).toString("base64")
};
const ctx = {
    Utilities, console, JSON, Date, Object, Array, String, UrlFetchApp,
    CacheService: { getScriptCache: () => ({ get: () => JSON.stringify({ uid: "u1", email: "u1@x.com", role: "Member" }), put() {} }) },
    LockService: { getScriptLock: () => ({ waitLock() { lockLog.push("wait"); }, releaseLock() { lockLog.push("release"); } }) },
    PropertiesService: { getScriptProperties: () => ({ setProperty() {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => activeBook },
    ContentService: { createTextOutput: t => ({ setMimeType: () => JSON.parse(t) }), MimeType: {} },
    ScriptApp: { getOAuthToken: () => "t" }
};
vm.createContext(ctx);
vm.runInContext(src + "\nthis.applyItems_ = applyItems_; this.TABS = TABS; this.doPost = doPost; this.hostUpsert_ = hostUpsert_; this.nightlySnapshot = nightlySnapshot;", ctx);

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

ctx.applyItems_(SS, [{ kind: "loan", op: "upsert", data: { id: "ln1", status: "collected", collectDate: "2026-10-26", returnDate: "", returnTbc: true } },
    { kind: "loan", op: "upsert", data: { id: "ln2", status: "collected", collectDate: "2026-10-26", returnDate: "2026-10-30" } }]);
check("a loan with no return date shows TBC", sheets["Loans"].rows()[0][col("loan", "returnDate")] === "TBC"
    && sheets["Loans"].rows()[1][col("loan", "returnDate")] === "2026-10-30");

// ===== Stage 5 (R7, B12, M6, B5) =====
// --- the mock itself is strict, like the real Sheet ---
let threw = false; try { new Sheet("x").getRange(1, 1, 2, 2).setValues([["a", "b"]]); } catch (e) { threw = /number of rows/.test(e.message); }
check("mock Sheet: a setValues of the wrong size is refused, as in Sheets", threw);
threw = false; try { const s = new Sheet("x"); s.maxRows = 3; s.setFrozenRows(1); s.deleteRows(2, 2); } catch (e) { threw = /non-frozen/.test(e.message); }
check("mock Sheet: deleting every non-frozen row is refused, as in Sheets", threw);

// --- R7: only the rows that change are read and written ---
const W = ctx.TABS.asset.cols.length;
const fresh = () => { const b = book(); activeBook = b; return b; };
const ids = b => b.sheets["Inventory"].rows().map(r => r[0]).join();
let B = fresh();
ctx.applyItems_(B, ["b1", "b2", "b3", "b4", "b5", "b6"].map(id => ({ kind: "asset", op: "upsert", data: asset(id, { remarks: "r-" + id, serialNo: "00" + id.slice(1) }) })));
const Inv = B.sheets["Inventory"];
check("new assets are appended in one write", ids(B) === "b1,b2,b3,b4,b5,b6");
Inv.v[3][W] = "owner note b3";              // the owner's own column to the right of ours, on b3's row
Inv.v[4][W] = "owner note b4";
resetCalls();
ctx.applyItems_(B, [{ kind: "asset", op: "upsert", data: { id: "b4", condition: "Faulty", updatedAt: "2026-10-22T01:00:00Z" } }]);
const b4 = Inv.rows()[3];
check("an update rewrites just that row: the header and one row written, the ID column, one row and its ID cell again (P2) read",
    calls.written === 2 * W && calls.by.setValues === 2 && calls.read === 7 + W);
check("...and keeps the values the update didn't carry", b4[0] === "b4" && b4[col("asset", "condition")] === "Faulty" && b4[col("asset", "remarks")] === "r-b4"
    && b4[col("asset", "model")] === "XLR" && b4[col("asset", "updatedAt")] === "2026-10-22 09:00:00");
check("...as text (serials like 004 keep their zeros)", Inv.f[4] === "@" && b4[col("asset", "serialNo")] === "004");
check("...and other rows are untouched", Inv.rows()[2][col("asset", "remarks")] === "r-b3" && Inv.rows()[4][col("asset", "condition")] === "Available");

resetCalls();
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "b3" } }, { kind: "asset", op: "delete", data: { id: "b5" } }, { kind: "asset", op: "delete", data: { id: "b2" } },
    { kind: "asset", op: "upsert", data: asset("b6", { remarks: "moved up" }) }, { kind: "asset", op: "upsert", data: asset("b7") }]);
check("deletes in the middle, an update below them and a new asset, in one batch", ids(B) === "b1,b4,b6,b7" && Inv.rows()[2][col("asset", "remarks")] === "moved up");
check("...the owner's own column stays on the right row when rows above are deleted", Inv.rows()[1][W] === "owner note b4" && !Inv.v.some(r => r && r[W] === "owner note b3"));
check("...deleted rows moved to Deleted Inventory with their details", B.sheets["Deleted Inventory"].rows().map(r => r[0]).sort().join() === "b2,b3,b5"
    && B.sheets["Deleted Inventory"].rows().find(r => r[0] === "b3")[col("asset", "remarks")] === "r-b3");
check("...the two neighbouring deletes are one call", calls.by.deleteRows === 2);

ctx.applyItems_(B, [{ kind: "asset", op: "upsert", data: asset("b8") }, { kind: "asset", op: "delete", data: { id: "b8" } }]);
check("an asset added and deleted in the same batch is not left in Inventory", ids(B) === "b1,b4,b6,b7" && B.sheets["Deleted Inventory"].rows().some(r => r[0] === "b8"));
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "b2" } }]);
check("deleting it again keeps one row for it in Deleted Inventory", B.sheets["Deleted Inventory"].rows().filter(r => r[0] === "b2").length === 1);

ctx.applyItems_(B, [{ kind: "asset", op: "upsert", data: asset("b9", { model: "=HYPERLINK(\"http://x\")", brand: "-" }) }]);
check("the formula guard still applies", Inv.rows().find(r => r[0] === "b9")[col("asset", "model")] === "'=HYPERLINK(\"http://x\")"
    && Inv.rows().find(r => r[0] === "b9")[col("asset", "brand")] === "-");

// a duplicate id left in the tab by hand: the last copy is the one updated / deleted, as before
Inv.v.splice(2, 0, ["b6", "", "Cables", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""]);
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "b6" } }]);
check("a duplicate id: the last copy is removed and the older one stays", ids(B) === "b1,b6,b4,b7,b9" && Inv.rows()[1][col("asset", "remarks")] === "");

// a tab with no spare rows: deleting every asset must not trip "can't delete all non-frozen rows"
B = fresh();
ctx.applyItems_(B, [{ kind: "asset", op: "upsert", data: asset("c1") }, { kind: "asset", op: "upsert", data: asset("c2") }]);
B.sheets["Inventory"].maxRows = 3;
let err = null;
try { ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "c1" } }, { kind: "asset", op: "delete", data: { id: "c2" } }]); } catch (e) { err = e; }
check("deleting the last rows of a full tab works", !err && ids(B) === "" && B.sheets["Deleted Inventory"].rows().length === 2);
ctx.applyItems_(B, [{ kind: "asset", op: "upsert", data: asset("c3") }]);
check("...and the next asset goes in right under the header", B.sheets["Inventory"].v[1][0] === "c3");

// other tabs: a deleted ticket keeps its row and gets deletedAt, as before
ctx.applyItems_(B, [{ kind: "ticket", op: "upsert", data: { id: "t1", stage: "requested", faultDescription: "hum" } }]);
ctx.applyItems_(B, [{ kind: "ticket", op: "delete", data: { id: "t1" } }]);
const t1 = B.sheets["Maintenance"].rows()[0];
check("a deleted ticket keeps its row, with its details and a deletedAt time", B.sheets["Maintenance"].rows().length === 1 && t1[col("ticket", "faultDescription")] === "hum");

// --- R7 at 20,000 assets: Sheet work per batch ---
B = fresh();
const N = 20000;
ctx.applyItems_(B, [{ kind: "asset", op: "snapshot", rows: Array.from({ length: N }, (_, i) => asset("z" + i, { remarks: "r" + i })) }]);
check("a 20,000-asset snapshot fills the tab", B.sheets["Inventory"].rows().length === N);
resetCalls();
ctx.applyItems_(B, [{ kind: "asset", op: "upsert", data: { id: "z12345", condition: "Faulty" } }]);
const one = { ...calls, by: { ...calls.by } };
check("one asset changed in a 20,000-row tab: about 20,000 cells read (the ID column), one row written",
    one.read <= N + W + 1 && one.written <= 2 * W && B.sheets["Inventory"].rows()[12345][col("asset", "condition")] === "Faulty");
resetCalls();
ctx.applyItems_(B, Array.from({ length: 10 }, (_, i) => ({ kind: "asset", op: "upsert", data: { id: "z" + (i * 1999 + 7), condition: "In Use" } })));
const ten = { ...calls, by: { ...calls.by } };
check("10 changes far apart: ten rows written, not the tab", ten.written === 11 * W && ten.read === N + 10 * W + 10
    && B.sheets["Inventory"].rows()[7 + 1999 * 9][col("asset", "condition")] === "In Use");
resetCalls();
const scattered = Array.from({ length: 100 }, (_, i) => ({ kind: "asset", op: "upsert", data: { id: "z" + (i * 197 + 3), remarks: "batch" } }));
ctx.applyItems_(B, scattered);
const hundred = { ...calls, by: { ...calls.by } };
check("100 changes spread over the tab: a bounded number of Sheet calls", hundred.n <= 4 * 30 + 12 && B.sheets["Inventory"].rows()[3 + 197 * 99][col("asset", "remarks")] === "batch"
    && B.sheets["Inventory"].rows()[3 + 197 * 99][col("asset", "model")] === "XLR" && B.sheets["Inventory"].rows()[4][col("asset", "remarks")] === "r4");
resetCalls();
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "z5" } }, { kind: "asset", op: "upsert", data: asset("znew") }]);
const delNew = { ...calls, by: { ...calls.by } };
check("a delete and a new asset in a 20,000-row tab: row deleted, new row appended", B.sheets["Inventory"].rows().length === N && B.sheets["Inventory"].rows()[N - 1][0] === "znew"
    && B.sheets["Inventory"].rows()[5][0] === "z6");
resetCalls();
ctx.applyItems_(B, [{ kind: "asset", op: "snapshot", rows: Array.from({ length: N }, (_, i) => asset("z" + i)) }]);
const snap = { ...calls };
check("a full snapshot still rewrites the whole Inventory tab", B.sheets["Inventory"].rows().length === N && snap.written >= N * W
    && B.sheets["Deleted Inventory"].rows().map(r => r[0]).sort().join() === "z5,znew");
console.log(`  (Sheet work per batch at ${N} rows - one change: ${one.n} calls, ${one.read} cells read, ${one.written} written; ` +
    `10 spread changes: ${ten.n} calls, ${ten.read} read, ${ten.written} written; 100 spread changes: ${hundred.n} calls, ${hundred.read} read, ${hundred.written} written; delete + add: ${delNew.n} calls, ${delNew.read} read, ${delNew.written} written; ` +
    `full snapshot: ${snap.n} calls, ${snap.read} read, ${snap.written} written)`);

// the nightly snapshot takes the same lock as the app's batches (they write rows by position now)
B = fresh(); lockLog.length = 0;
ctx.nightlySnapshot();
check("nightly snapshot holds the script lock while it rewrites Inventory", lockLog.join() === "wait,release" && ids(B) === "n1");

// --- B12: a batch sent again after a lost reply doesn't log twice ---
B = fresh();
const logBatch = [{ kind: "log", op: "append", data: { at: "2026-10-21T01:00:00Z", action: "Asset edited", id: "L1" } },
    { kind: "log", op: "append", data: { at: "2026-10-21T01:00:01Z", action: "Asset edited", id: "L2" } }];
let st = ctx.applyItems_(B, logBatch);
st = ctx.applyItems_(B, logBatch.concat([{ kind: "log", op: "append", data: { at: "2026-10-21T01:00:02Z", action: "Asset added", id: "L3" } }]));
check("Log: the same lines sent again are not written twice, new ones are", B.sheets["Log"].rows().map(r => r[col("log", "id")]).join() === "L1,L2,L3" && st.logSkipped === 2);
ctx.applyItems_(B, [{ kind: "log", op: "append", data: { id: "L4", action: "x" } }, { kind: "log", op: "append", data: { id: "L4", action: "x" } }]);
check("Log: the same line twice in one batch is written once", B.sheets["Log"].rows().filter(r => r[col("log", "id")] === "L4").length === 1);
const logSheet = B.sheets["Log"];
for (let i = 0; i < 5000; i++) logSheet.v.push(Array.from({ length: ctx.TABS.log.cols.length }, (_, j) => j === col("log", "id") ? "old" + i : "x"));
resetCalls();
ctx.applyItems_(B, [{ kind: "log", op: "append", data: { id: "old4999", action: "x" } }, { kind: "log", op: "append", data: { id: "L5", action: "x" } }]);
check("Log: only the id column of the last 2,000 lines is read, not the whole tab", calls.read <= 2000 && logSheet.rows().filter(r => r[col("log", "id")] === "old4999").length === 1
    && logSheet.rows()[logSheet.rows().length - 1][col("log", "id")] === "L5");

// doPost: the script re-reads the log line from Firestore, and its reply says how many lines were already there
fsDocs["logs/P1"] = { at: "2026-10-21T02:00:00Z", action: "Asset edited", by: "u1" };
const postItems = items => ctx.doPost({ postData: { contents: JSON.stringify({ idToken: "tok", items }) } });
let r1 = postItems([{ kind: "log", op: "append", id: "P1" }]);
let r2 = postItems([{ kind: "log", op: "append", id: "P1" }]);
check("doPost: a re-sent log line is skipped and the reply says so (logSkipped; older apps ignore it)",
    r1.ok && r1.logSkipped === 0 && r2.ok && r2.count === 1 && r2.logSkipped === 1 && B.sheets["Log"].rows().filter(r => r[col("log", "id")] === "P1").length === 1);

// --- B5: a finished round's lines in part records beside it; the Audits tab's not-found column reads them ---
const aLine = (i, checked) => ({ id: "x" + i, label: "SM58 #" + i, location: "Rack " + i, checked, model: "SM58", category: "Mics", condition: "Available", qty: 1 });
fsDocs["audits/A1"] = { name: "Nov", venue: "Warehouse", status: "closed", closedAt: "2026-11-20T02:00:00Z", summary: { total: 4, checked: 2, discrepancies: 0, parts: 2 } };
fsDocs["auditLines/A1_0"] = { roundId: "A1", part: 0, items: [aLine(1, true), aLine(2, false)] };
fsDocs["auditLines/A1_1"] = { roundId: "A1", part: 1, items: [aLine(3, true), aLine(4, false)] };
fsDocs["audits/A0"] = { name: "Oct", venue: "Store", status: "closed", summary: { total: 2, checked: 1, items: [aLine(5, true), aLine(6, false)] } };
batchGets.length = 0;
let ra = postItems([{ kind: "audit", op: "upsert", id: "A1" }, { kind: "audit", op: "upsert", id: "A0" }, { kind: "audit", op: "upsert", id: "A1" }]);
const aud = id => B.sheets["Audits"].rows().find(r => r[0] === id);
check("Audits tab: a round with its lines in parts gets its not-found list from both parts", ra.ok && aud("A1")[col("audit", "notFound")] === "2"
    && aud("A1")[col("audit", "notFoundItems")] === "SM58 #2 @ Rack 2; SM58 #4 @ Rack 4");
check("Audits tab: a round with its lines inside (finished before) is unchanged", aud("A0")[col("audit", "notFoundItems")] === "SM58 #6 @ Rack 6");
check("...the parts cost one extra request, one read per part", batchGets.join() === "2,2");
fsDocs["audits/A2"] = { name: "Big", venue: "Warehouse", status: "closed", summary: { total: 6000, checked: 0, parts: 1 } };
fsDocs["auditLines/A2_0"] = { roundId: "A2", part: 0, items: Array.from({ length: 6000 }, (_, i) => aLine(i, false)) };
ra = postItems([{ kind: "audit", op: "upsert", id: "A2" }]);
const nf = ra.ok && aud("A2")[col("audit", "notFoundItems")];
check("a very long not-found list is cut to fit one Sheet cell (50,000 characters) instead of failing the batch", ra.ok && nf.length <= 50000 && / more \(see the PDF\)$/.test(nf));

// ===== Stage 5 review (P1, P2) =====
// --- P1: a deleted asset's details are never lost from the backup ---
const cloneBook = b => { const c = book(); Object.entries(b.sheets).forEach(([k, sh]) => { const x = new Sheet(k);
    x.v = sh.v.map(r => r ? r.slice() : []); x.f = sh.f.slice(); x.rows0 = sh.rows0; x.frozen = sh.frozen; c.sheets[k] = x; }); return c; };
const timeless = { "Inventory": col("asset", "deletedAt"), "Deleted Inventory": col("asset", "deletedAt"), "Log": col("log", "receivedAt") };
const dump = b => Object.keys(b.sheets).sort().map(k => k + ":" + JSON.stringify(b.sheets[k].rows().map(r =>
    Array.from({ length: 40 }, (_, j) => j === timeless[k] || r[j] === undefined ? "" : r[j])))).join("\n");
const inTab = (b, tab, id) => !!b.sheets[tab] && b.sheets[tab].rows().some(r => r[0] === id && r[col("asset", "model")] === "XLR");
B = fresh();
ctx.applyItems_(B, ["d1", "d2", "d3", "d4", "d5", "d6"].map(id => ({ kind: "asset", op: "upsert", data: asset(id, { serialNo: "SN-" + id }) }))
    .concat([{ kind: "asset", op: "upsert", data: asset("dx") }, { kind: "ticket", op: "upsert", data: { id: "t1", stage: "requested", faultDescription: "hum" } },
        { kind: "loan", op: "upsert", data: { id: "l1", status: "requested" } }, { kind: "log", op: "append", data: { id: "L0", action: "x" } }]));
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "dx" } }]);
const start5 = cloneBook(B);
const goneOnce = { kind: "asset", op: "delete", data: { id: "d2" } };
ctx.applyItems_(B, [goneOnce]);
ctx.applyItems_(B, [goneOnce]);           // the reply was lost: the same delete again (the asset is gone from Firestore, so only its id)
const d2row = B.sheets["Deleted Inventory"].rows().find(r => r[0] === "d2");
check("P1: an asset delete sent again keeps the asset's details in Deleted Inventory", inTab(B, "Deleted Inventory", "d2") && d2row[col("asset", "serialNo")] === "SN-d2"
    && B.sheets["Deleted Inventory"].rows().filter(r => r[0] === "d2").length === 1);
B = cloneBook(start5); activeBook = B;
ctx.applyItems_(B, [goneOnce, goneOnce]);
check("P1: ...also when the same delete is twice in one batch", inTab(B, "Deleted Inventory", "d2") && !inTab(B, "Inventory", "d2"));
B = cloneBook(start5); activeBook = B;
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "never" } }]);
check("P1: an asset the backup never had still gets a Deleted Inventory row (id and time), as before", B.sheets["Deleted Inventory"].rows().some(r => r[0] === "never" && r[col("asset", "deletedAt")]));
// the request stops at any point (any Sheet call fails); the app sends the same batch again
const big = Array.from({ length: 2000 }, (_, i) => ({ label: "Long cable label number " + i, serialNo: "S" + i }));
B = cloneBook(start5); activeBook = B;
let e5 = ""; try { ctx.applyItems_(B, [goneOnce, { kind: "loan", op: "upsert", data: { id: "l9", items: big } }]); } catch (e) { e5 = e.message; }
check("P1: a batch whose later tab fails has already moved the deleted asset to Deleted Inventory", /50000/.test(e5) && inTab(B, "Deleted Inventory", "d2"));
const batch5 = [goneOnce, { kind: "asset", op: "delete", data: { id: "d5" } }, { kind: "asset", op: "upsert", data: { id: "d3", remarks: "edited" } },
    { kind: "asset", op: "upsert", data: asset("d7") }, { kind: "ticket", op: "upsert", data: { id: "t1", stage: "verified" } },
    { kind: "ticket", op: "upsert", data: { id: "t2", stage: "requested" } }, { kind: "log", op: "append", data: { id: "L1", action: "y" } },
    { kind: "loan", op: "upsert", data: { id: "l1", status: "approved" } }, goneOnce];
const ref5 = cloneBook(start5); activeBook = ref5; ctx.applyItems_(ref5, JSON.parse(JSON.stringify(batch5)));
let stops = 0, neither = [], differs = [];
for (let k = 1; k < 200; k++) {
    B = cloneBook(start5); activeBook = B; faultIn = k;
    let stopped = false; try { ctx.applyItems_(B, JSON.parse(JSON.stringify(batch5))); } catch (e) { stopped = true; }
    faultIn = 0;
    if (!stopped) break;
    stops++;
    ["d2", "d5"].forEach(id => { if (!inTab(B, "Inventory", id) && !inTab(B, "Deleted Inventory", id)) neither.push(k + ":" + id); });
    ctx.applyItems_(B, JSON.parse(JSON.stringify(batch5)));
    if (dump(B) !== dump(ref5)) differs.push(k);
}
check(`P1: stopped at each of its ${stops} Sheet writes, a request never leaves a deleted asset in neither tab`, stops > 10 && !neither.length);
check("P1: ...and sending the batch again then gives the same Sheet as one clean run", stops > 10 && !differs.length);
if (neither.length || differs.length) console.log("   neither:", neither.join(" "), "| differs at:", differs.join(" "));
// many scattered deletes (a Replace-all import): not one deleteRows call each
B = fresh();
ctx.applyItems_(B, [{ kind: "asset", op: "snapshot", rows: Array.from({ length: N }, (_, i) => asset("y" + i)) }]);
resetCalls();
ctx.applyItems_(B, Array.from({ length: 100 }, (_, k) => ({ kind: "asset", op: "delete", data: { id: "y" + (k * 197 + 3) } })));
const del100 = { ...calls, by: { ...calls.by } };
const left = B.sheets["Inventory"].rows();
check("P1: 100 scattered asset deletes rewrite the tab in a few calls, not 100 deleteRows", !del100.by.deleteRows && del100.n <= 40 && del100.read <= 540000
    && left.length === N - 100 && !left.some(r => r[0] === "y3" || r[0] === "y19506") && left[3][0] === "y4"
    && B.sheets["Deleted Inventory"].rows().length === 100 && B.sheets["Deleted Inventory"].rows()[99][col("asset", "model")] === "XLR");
resetCalls();
ctx.applyItems_(B, Array.from({ length: 5 }, (_, k) => ({ kind: "asset", op: "delete", data: { id: "y" + (k * 1000 + 1) } })));
check("P1: ...a few deletes still delete just those rows", calls.by.deleteRows === 5 && B.sheets["Inventory"].rows().length === N - 105);
console.log(`  (100 scattered deletes at ${N} rows: ${del100.n} calls, ${del100.read} cells read, ${del100.written} written)`);

// --- P2: the owner sorts or edits a tab by hand while a request runs ---
// sortAfter(sheet, k): the tab's rows are reversed (Data > Sort, Z-A) right after the k-th read of it
const sortAfter = (sh, k, how) => {
    let reads = 0; const orig = sh.getRange.bind(sh);
    sh.getRange = (...a) => { const px = orig(...a), gv = px.getValues;
        px.getValues = () => { const out = gv(); if (++reads === k) (how || (() => { sh.v = [sh.v[0], ...sh.v.slice(1).reverse()]; }))(); return out; }; return px; };
    return () => { sh.getRange = orig; };
};
const tix = b => b.sheets["Maintenance"].rows().map(r => r[0] + ":" + r[col("ticket", "stage")]).join(" ");
const tixBook = () => { const b = fresh(); ctx.applyItems_(b, ["t1", "t2", "t3", "t4", "t5"].map(id => ({ kind: "ticket", op: "upsert", data: { id, stage: "s-" + id } }))); return b; };
for (const [k, when] of [[1, "between the ID read and the row read"], [2, "between the row read and the write"]]) {
    B = tixBook();
    const undo = sortAfter(B.sheets["Maintenance"], k);
    let msg = ""; try { ctx.applyItems_(B, [{ kind: "ticket", op: "upsert", data: { id: "t2", stage: "verified" } }]); } catch (e) { msg = e.message; }
    undo();
    check(`P2: sorted ${when}: nothing is written to that tab and the request fails with a plain message`,
        tix(B) === "t5:s-t5 t4:s-t4 t3:s-t3 t2:s-t2 t1:s-t1" && /^The Maintenance tab was sorted or edited during the backup/.test(msg));
    ctx.applyItems_(B, [{ kind: "ticket", op: "upsert", data: { id: "t2", stage: "verified" } }]);
    check(`P2: ...sent again, it updates the right row in the sorted tab (${when})`, tix(B) === "t5:s-t5 t4:s-t4 t3:s-t3 t2:verified t1:s-t1");
}
B = fresh();
ctx.applyItems_(B, ["e1", "e2", "e3", "e4"].map(id => ({ kind: "asset", op: "upsert", data: asset(id) })));
let undo = sortAfter(B.sheets["Inventory"], 1);
let msg2 = ""; try { ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "e2" } }]); } catch (e) { msg2 = e.message; }
undo();
check("P2: an asset deleted while Inventory is sorted: no row deleted, no other asset copied to Deleted Inventory", /Inventory tab was sorted/.test(msg2)
    && ids(B) === "e4,e3,e2,e1" && !(B.sheets["Deleted Inventory"] && B.sheets["Deleted Inventory"].rows().length));
ctx.applyItems_(B, [{ kind: "asset", op: "delete", data: { id: "e2" } }]);
check("P2: ...sent again, the right asset is moved", ids(B) === "e4,e3,e1" && B.sheets["Deleted Inventory"].rows().map(r => r[0]).join() === "e2");
// many scattered deletes (whole-tab rewrite) and a full snapshot check the same way
B = fresh();
ctx.applyItems_(B, Array.from({ length: 60 }, (_, i) => ({ kind: "asset", op: "upsert", data: asset("g" + i) })));
undo = sortAfter(B.sheets["Inventory"], 2);
msg2 = ""; try { ctx.applyItems_(B, Array.from({ length: 25 }, (_, i) => ({ kind: "asset", op: "delete", data: { id: "g" + (i * 2) } }))); } catch (e) { msg2 = e.message; }
undo();
check("P2: ...also when many deletes rewrite the tab whole", /Inventory tab was sorted/.test(msg2) && B.sheets["Inventory"].rows().length === 60 && B.sheets["Inventory"].rows()[0][0] === "g59");
undo = sortAfter(B.sheets["Inventory"], 1);
msg2 = ""; try { ctx.applyItems_(B, [{ kind: "asset", op: "snapshot", rows: [asset("g1")] }]); } catch (e) { msg2 = e.message; }
undo();
check("P2: ...and a full snapshot", /Inventory tab was sorted/.test(msg2) && B.sheets["Inventory"].rows().length === 60);
// a row the owner types in at the bottom meanwhile is not overwritten by a new record
B = tixBook();
undo = sortAfter(B.sheets["Maintenance"], 1, () => B.sheets["Maintenance"].v.push(["by hand", "typed"]));
ctx.applyItems_(B, [{ kind: "ticket", op: "upsert", data: { id: "t6", stage: "new" } }, { kind: "ticket", op: "upsert", data: { id: "t1", stage: "edited" } }]);
undo();
check("P2: new rows go after the current last row (a row typed in meanwhile stays)", tix(B) === "t1:edited t2:s-t2 t3:s-t3 t4:s-t4 t5:s-t5 by hand:typed t6:new");
B = fresh();
ctx.applyItems_(B, [{ kind: "log", op: "append", data: { id: "Q1", action: "x" } }]);
undo = sortAfter(B.sheets["Log"], 1, () => B.sheets["Log"].v.push(["owner line"]));
ctx.applyItems_(B, [{ kind: "log", op: "append", data: { id: "Q2", action: "x" } }]);
undo();
check("P2: ...the same for Log lines", B.sheets["Log"].rows().map(r => r[0] === "owner line" ? "owner" : r[col("log", "id")]).join() === "Q1,owner,Q2");
// through doPost and the app's real queue (public/js/backup.js): the refusal is a "wait and send the whole batch again"
B = tixBook();
["t2", "t4"].forEach(id => { fsDocs["maintenance/" + id] = { stage: "via app " + id }; });
const qmem = new Map(), qposts = [], qtimers = [];
const qctx = { console: { warn() {}, log() {} }, JSON, Date, Object, Array, String, Math, Promise, Error,
    localStorage: { getItem: k => qmem.has(k) ? qmem.get(k) : null, setItem: (k, v) => qmem.set(k, String(v)), removeItem: k => qmem.delete(k) },
    fetch: async (u, o) => { qposts.push(JSON.parse(o.body).items.length); const out = ctx.doPost({ postData: { contents: o.body } }); return { json: async () => out }; },
    setTimeout: (f, ms) => { qtimers.push(ms); return 1; }, clearTimeout: () => {},
    window: { APP_CONFIG: { sheetsWebAppUrl: "https://script.example/exec" } }, ReadStats: { script() {} },
    authUser: { uid: "u1" }, profile: { status: "active" } };
vm.createContext(qctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/backup.js"), "utf8") + "\nthis.Backup = Backup;", qctx);
let qstat = null;
qctx.Backup.init({ mode: "cloud", getIdToken: async () => "tok" }, () => null, s => { qstat = s; });
undo = sortAfter(B.sheets["Maintenance"], 1);
const quiet = console.error; console.error = () => {};      // doPost logs the refusal
qctx.Backup.push([{ kind: "ticket", op: "upsert", id: "t2", data: { id: "t2" } }, { kind: "ticket", op: "upsert", id: "t4", data: { id: "t4" } }]);
(async () => {
    for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
    undo(); console.error = quiet;
    const first = { posts: qposts.join(), pending: qstat.pending, parked: qstat.parked, timer: qtimers.join(), err: qstat.error };
    await qctx.Backup.flush();
    check("P2: the app keeps the whole batch and tries again in 30 s (not item by item, nothing set aside)",
        first.posts === "2" && first.pending === 2 && first.parked === 0 && first.timer === "30000" && /sorted or edited/.test(first.err));
    check("P2: ...and the next send writes both rows to the right records", qposts.join() === "2,2" && qstat.pending === 0
        && tix(B) === "t5:s-t5 t4:via app t4 t3:s-t3 t2:via app t2 t1:s-t1");
    finish();
})();
function finish() {
// --- M6: the host account gets every column the app has today ---
const pctx = {}; vm.createContext(pctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js/perms.js"), "utf8") + "\nthis.ROW_KEYS = ROW_KEYS; this.ALL_FIELD_KEYS = ALL_FIELD_KEYS;", pctx);
ctx.hostUpsert_("host@example.invalid", "password123");
const strs = f => (f && f.arrayValue && f.arrayValue.values || []).map(v => v.stringValue);
const hp = patches[patches.length - 1].fields;
check("host account: view columns match the app's columns (perms.js ROW_COLUMNS), incl. Designation and Drawer",
    JSON.stringify(strs(hp.viewCols)) === JSON.stringify([...pctx.ROW_KEYS]) && strs(hp.viewCols).includes("designation") && strs(hp.viewCols).includes("drawer"));
check("host account: edit columns match the app's fields (perms.js ALL_FIELDS)", JSON.stringify(strs(hp.editCols)) === JSON.stringify([...pctx.ALL_FIELD_KEYS]));

console.log(`\n${pass}/${pass + fail} backup Sheet checks passed`);
process.exit(fail ? 1 : 0);
}
