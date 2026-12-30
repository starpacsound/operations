const fs = require("fs"), vm = require("vm"), crypto = require("crypto");
// Offline test of apps-script/sheet-import/Code.gs against a mock Sheet and Firestore.  Run: node tests/sheet_import_script.test.cjs
const src = fs.readFileSync(require("path").join(__dirname, "../apps-script/sheet-import/Code.gs"), "utf8").replace("PASTE-YOUR-SCRIPT-KEY-HERE", "TESTKEY");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// ---------- mock spreadsheet ----------
const mkSheet = (name, rows, maxRows) => {
  const sh = { name, rows, max: maxRows || rows.length, frozen: 0 };
  Object.assign(sh, {
    getLastRow: () => { let l = 0; sh.rows.forEach((r, i) => { if (r.some(c => String(c) !== "")) l = i + 1; }); return l; },
    getLastColumn: () => sh.rows.reduce((m, r) => Math.max(m, r.reduce((k, c, i) => (String(c) !== "" ? i + 1 : k), 0)), 0),
    getMaxRows: () => sh.max, getMaxColumns: () => 26, insertColumnsAfter: () => {},
    getRange: (r, c, nr, nc) => ({
      getDisplayValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => String((sh.rows[r - 1 + i] || [])[c - 1 + j] ?? ""))),
      setNumberFormat() { return this; },
      setValues(v) { v.forEach((row, i) => { while (sh.rows.length < r + i) sh.rows.push([]); const R = sh.rows[r - 1 + i]; while (R.length < c - 1) R.push(""); row.forEach((x, j) => { R[c - 1 + j] = x; }); }); sh.max = Math.max(sh.max, sh.rows.length); if (sh.after) sh.after(r, c, v); return this; }
    }),
    setFrozenRows: n => { sh.frozen = n; },
    insertRowsAfter: (a, n) => { for (let i = 0; i < n; i++) sh.rows.splice(a, 0, []); sh.max += n; },
    deleteRows: (at, n) => { if (sh.beforeDelete) sh.beforeDelete(); sh.rows.splice(at - 1, n); sh.max -= n; }
  });
  return sh;
};
const sheets = {};
let ss;
const resetSheet = () => {
  sheets.Assets = mkSheet("Assets", [
    ["Type", "Category", "Brand", "Model", "Serial No.", "Row check"],
    ["Detailed", "Mics", "Shure", "SM58", "S1", "OK"],
    ["", "", "", "", "", ""],
    ["Detailed", "Mics", "Shure", "SM58", "S2", "OK"],
    ["Detailed", "Mics", "Sennheiser", "e935", "S3", "OK"],
    ["", "", "", "", "", ""]
  ], 6);
  delete sheets.Imported;
  ss = { getName: () => "Test Sheet", getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = mkSheet(n, [], 1)) };
};
resetSheet();

const users = { tAdmin: { uid: "a", role: "Admin" }, tCoOk: { uid: "c1", role: "Co-Admin", perm: { catalogue: { import: true, addDetailed: true, addGeneral: false } } }, tCo: { uid: "c2", role: "Co-Admin" }, tMem: { uid: "m", role: "Member" },
  // v6.3: people whose ticks are only half right (the script must check the role and each tick, not just that ticks exist)
  tMemTicked: { uid: "m2", role: "Member", perm: { catalogue: { import: true, addDetailed: true, addGeneral: true } } },
  tCoNoAdd: { uid: "c3", role: "Co-Admin", perm: { catalogue: { import: true, addDetailed: false } } },
  tCoNoImp: { uid: "c4", role: "Co-Admin", perm: { catalogue: { import: false, addDetailed: true } } },
  // v7.3
  tCoNoSheet: { uid: "c5", role: "Co-Admin", perm: { catalogue: { import: true, addDetailed: true, importSheet: false } } },
  tCoEnded: { uid: "c6", role: "Co-Admin", until: "2026-01-01", perm: { catalogue: { import: true, addDetailed: true } } } };
const enc = v => typeof v === "boolean" ? { booleanValue: v } : typeof v === "object" ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } } : { stringValue: String(v) };
let lookups = 0, stopAtFlush = false;
const cache = {}, props = {};
const saved = { sheetImportDetailed: "https://docs.google.com/spreadsheets/d/" + "A".repeat(30) + "/edit", sheetImportGeneral: "https://docs.google.com/spreadsheets/d/" + "A".repeat(30) + "/edit" };
const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
const ctx = {
  console: { ...console, error: () => {} }, JSON, Math, Date, Object, Array, Number, String, Error, Buffer, RegExp,
  UrlFetchApp: { fetch(url, opt) {
    if (url.includes("accounts:lookup")) { lookups++; const t = JSON.parse(opt.payload).idToken; return users[t] ? resp(200, { users: [{ localId: users[t].uid, emailVerified: true }] }) : resp(403, { error: { message: "Requests from referer <empty> are blocked." } }); }
    if (url.includes("/settings/app")) return resp(200, { fields: Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, enc(v)])) });
    const uid = url.split("/users/")[1]; const u = Object.values(users).find(x => x.uid === uid);
    return u ? resp(200, { fields: { role: enc(u.role), status: enc("active"), ...(u.until ? { accessUntil: enc(u.until) } : {}), perm: enc(u.perm || {}) } }) : resp(404, {});
  } },
  ScriptApp: { getOAuthToken: () => "x" },
  CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => ctx.lockFree, releaseLock: () => {} }) }, lockFree: true,
  SpreadsheetApp: { flush: () => { if (stopAtFlush === true) stopAtFlush = 1; if (stopAtFlush && --stopAtFlush === 0) { stopAtFlush = false; throw new Error("stopped"); } }, openById: id => { if (id === "A".repeat(30)) return ss; throw new Error("no access"); } },
  ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: "json" } },
  Utilities: { base64EncodeWebSafe: b => Buffer.from(b).toString("base64url"), computeDigest: (a, s) => crypto.createHash("md5").update(s).digest(), DigestAlgorithm: { MD5: 1 }, Charset: { UTF_8: 1 }, formatDate: () => "2026-12-01 18:00" }
};
vm.createContext(ctx); vm.runInContext(src, ctx);
const call = (token, body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ idToken: token, ...body }) } }).s);
const SH = "https://docs.google.com/spreadsheets/d/" + "A".repeat(30) + "/edit";

check("a bad token is refused, with Google's reason", (r => r.ok === false && /403/.test(r.error) && /referer/.test(r.error))(call("nope", { action: "check", sheet: SH })));
check("a Member is refused", call("tMem", { action: "check", sheet: SH }).ok === false);
check("a Co-Admin with no import permission is refused", call("tCo", { action: "check", sheet: SH }).ok === false);
check("a Co-Admin who may import can check detailed but not general", call("tCoOk", { action: "check", sheet: SH }).ok === true && call("tCoOk", { action: "check", sheet: SH, kind: "general" }).ok === false);
check("v7.3: a Co-Admin with Import from Google Sheet unticked is refused", call("tCoNoSheet", { action: "check", sheet: SH }).ok === false);
check("v7.3: someone whose last day of access has passed is refused", /ended/.test(call("tCoEnded", { action: "check", sheet: SH }).error));
check("a Member is refused even with the import ticks (Members never import)", call("tMemTicked", { action: "check", sheet: SH }).ok === false && call("tMemTicked", { action: "read", sheet: SH }).ok === false);
check("a Co-Admin with the import tick but not the add tick is refused", call("tCoNoAdd", { action: "check", sheet: SH }).ok === false);
check("a Co-Admin with the add tick but not the import tick is refused", call("tCoNoImp", { action: "check", sheet: SH }).ok === false);
check("a bad link is refused", /does not look like/.test(call("tAdmin", { action: "check", sheet: "hello" }).error));
check("v7.3.2: a Sheet that is not the one saved in the app is refused", /not the Sheet saved/.test(call("tAdmin", { action: "check", sheet: "https://docs.google.com/spreadsheets/d/" + "B".repeat(30) }).error));
saved.sheetImportDetailed = saved.sheetImportDetailed.replace(/A{30}/, "B".repeat(30));
check("v7.3.2: each kind only reads its own Sheet", /not the Sheet saved/.test(call("tAdmin", { action: "check", sheet: SH }).error) && call("tAdmin", { action: "check", sheet: SH, kind: "general" }).ok === true);
check("a Sheet the script cannot open is refused", /cannot open/.test(call("tAdmin", { action: "check", sheet: "https://docs.google.com/spreadsheets/d/" + "B".repeat(30) }).error));
saved.sheetImportDetailed = SH;
const c1 = call("tAdmin", { action: "check", sheet: SH });
check("check says how many rows are waiting (blank rows are not counted)", c1.ok && c1.title === "Test Sheet" && c1.waiting === 3 && c1.imported === 0);
const rd = call("tAdmin", { action: "read", sheet: SH });
check("read returns the headings and the waiting rows with their row numbers", rd.ok && rd.headers[2] === "Brand" && rd.rows.length === 3 && JSON.stringify(rd.rows.map(r => r.n)) === "[2,4,5]" && rd.rows[0].c[3] === "SM58");
check("a Sheet without an Assets tab is refused", (() => { const s = sheets.Assets; delete sheets.Assets; const r = call("tAdmin", { action: "check", sheet: SH }); sheets.Assets = s; return /no tab called "Assets"/.test(r.error); })());
// done: move rows 2 and 4 (added) ; row 5 had a problem so stays
const mv = call("tAdmin", { action: "done", sheet: SH, rows: [{ n: 2, sig: rd.rows[0].sig, result: "Added" }, { n: 4, sig: rd.rows[1].sig, result: "Already there" }] });
check("done moves the finished rows and keeps the rest", mv.ok && mv.moved === 2 && mv.kept === 0 && sheets.Assets.rows.filter(r => r[0] === "Detailed").length === 1 && sheets.Assets.rows.find(r => r[3] === "e935"));
check("the Imported tab is created with the headings, the date and the result", sheets.Imported && sheets.Imported.rows[0].slice(-3).join() === "Imported on,Result,Showbase receipt" && sheets.Imported.rows.length === 3 && sheets.Imported.rows[1][3] === "SM58" && sheets.Imported.rows[2][7] === "Already there" && sheets.Imported.rows[1][6] === "2026-12-01 18:00");
check("the check now sees one waiting and two imported", (r => r.waiting === 1 && r.imported === 2)(call("tAdmin", { action: "check", sheet: SH })));
// changed row is not moved
resetSheet();
const rd2 = call("tAdmin", { action: "read", sheet: SH });
sheets.Assets.rows[1][3] = "SM57";   // someone edited row 2 after the check
const mv2 = call("tAdmin", { action: "done", sheet: SH, rows: [{ n: 2, sig: rd2.rows[0].sig, result: "Added" }, { n: 4, sig: rd2.rows[1].sig, result: "Added" }] });
check("a row edited after the check is left alone", mv2.moved === 1 && mv2.kept === 1 && sheets.Assets.rows.some(r => r[3] === "SM57") && !sheets.Assets.rows.some(r => r[4] === "S2"));
// v7.3.2: sorted, sent twice, stopped halfway
resetSheet();
{
  const rs = call("tAdmin", { action: "read", sheet: SH });
  const A = sheets.Assets.rows; [A[1], A[4]] = [A[4], A[1]];   // someone sorts the Sheet meanwhile
  const m = call("tAdmin", { action: "done", sheet: SH, rows: [{ n: 2, sig: rs.rows[0].sig, result: "Added" }] });
  check("v7.3.2: a row that moved in a sort is found at its new place, and no other row is touched", m.moved === 1 && m.kept === 0 && !sheets.Assets.rows.some(r => r[4] === "S1") && sheets.Assets.rows.some(r => r[4] === "S3") && sheets.Imported.rows[1][4] === "S1");
  resetSheet(); const r2 = call("tAdmin", { action: "read", sheet: SH });
  check("v7.3.2: the same row number twice moves nothing", /sent twice/.test(call("tAdmin", { action: "done", sheet: SH, rows: [{ n: 2, sig: r2.rows[0].sig }, { n: 2, sig: r2.rows[1].sig }] }).error) && !sheets.Imported && sheets.Assets.rows.filter(r => r[0] === "Detailed").length === 3);
  stopAtFlush = 2;
  const ask = { action: "done", sheet: SH, rows: r2.rows.map(r => ({ n: r.n, sig: r.sig, result: "Added" })) };
  const s1 = call("tAdmin", ask), copied = sheets.Imported.rows.length, s2 = call("tAdmin", ask);
  check("v7.3.2: stopped between copying and removing, the next try only removes (nothing is in Imported twice)", s1.ok === false && copied === 4 && s2.moved === 3 && sheets.Imported.rows.length === 4 && !sheets.Assets.rows.some(r => r[0] === "Detailed") && !Object.keys(props).length);
  for (const k of Object.keys(cache)) cache[k] = "40";
  check("v7.3.2: far too many requests in ten minutes are refused", /Too many/.test(call("tAdmin", { action: "check", sheet: SH }).error)); for (const k of Object.keys(cache)) delete cache[k];
  check("v7.3.2: the script says which release it is", JSON.parse(ctx.doGet().s).release === "7.3.5");
}
// v7.3.5: receipts written in the rows: whoever sorts the Sheet, only the imported rows go
{
  const cell = r => sheets.Assets.rows.filter(x => x[0] === "Detailed").map(x => x[4]).sort().join(), swap = (a, b) => { const A = sheets.Assets.rows; [A[a], A[b]] = [A[b], A[a]]; };
  const ask = (rd, list) => call("tAdmin", { action: "done", sheet: SH, rows: list.map(i => ({ n: rd.rows[i].n, sig: rd.rows[i].sig, result: "Added" })) }), read = () => call("tAdmin", { action: "read", sheet: SH });
  resetSheet(); let r = read(), m;
  { let once = 0; sheets.Assets.beforeDelete = () => { if (!once++) swap(1, 4); }; }                    // sorted at the very second of removing
  m = ask(r, [0]); check("14: sorted while removing: the imported row goes, the row that stood in its place is still there", m.ok && m.moved === 1 && cell() === "S2,S3" && sheets.Imported.rows.length === 2 && sheets.Imported.rows[1][4] === "S1");
  resetSheet(); r = read(); { let once = 0; sheets.Assets.after = (row, c) => { if (c > 6 && !once++) swap(1, 4); }; }      // sorted just after the receipts: they move along
  m = ask(r, [0]); check("14: sorted after the receipts were written: they moved along", m.moved === 1 && cell() === "S2,S3" && sheets.Imported.rows[1][4] === "S1");
  resetSheet(); r = read(); { const A = sheets.Assets, was = A.after; let once = 0; const gr = A.getRange; A.getRange = (a, c, n, w) => { const x = gr(a, c, n, w), sv = x.setValues; x.setValues = function (v) { if (c > 6 && !once++) swap(1, 4); return sv.call(this, v); }; return x; }; void was; }
  m = ask(r, [0]); check("14: sorted between reading and writing the receipts: nothing wrong is copied or removed, the row stays", m.moved === 0 && m.kept === 1 && cell() === "S1,S2,S3" && !(sheets.Imported && sheets.Imported.rows.length > 1) && !sheets.Assets.rows.slice(1).some(x => x[6]));
  // stopped after copying, someone tidies the Imported tab and sorts Assets, then the Sheet is checked again
  resetSheet(); r = read(); stopAtFlush = 2; m = ask(r, [0, 1]);
  const had = sheets.Imported.rows.length; swap(1, 5); sheets.Imported.rows.splice(1, 0, ["", "", "", "", "", ""]);
  r = read(); check("14: stopped after copying: the next check clears the copied rows by their receipt and doesn't offer them again", m.ok === false && had === 3 && r.rows.length === 1 && r.rows[0].c[4] === "S3" && r.rows[0].c.length === 6 && r.headers.length === 6 && cell() === "S3");
  // only the old columns are sorted (a filter that doesn't know the new column): the receipts stay behind, in other rows
  const part = (a, b) => { const A = sheets.Assets.rows, x = A[a].slice(0, 6), y = A[b].slice(0, 6); A[a].splice(0, 6, ...y); A[b].splice(0, 6, ...x); };
  resetSheet(); r = read(); stopAtFlush = 2; m = ask(r, [0]); part(1, 4); r = read();
  check("14: sorted without the receipt column after a stop: the row that was never imported stays", cell() === "S1,S2,S3" && r.rows.length === 3);
  m = ask(r, [1, 2]); check("14: ...and can be imported", m.moved === 2 && sheets.Imported.rows.length === 4);
  resetSheet(); r = read(); { let once = 0; sheets.Imported = undefined; delete sheets.Imported; const ins = ss.insertSheet; ss.insertSheet = n => { const x = ins(n); x.after = (row) => { if (row > 1 && !once++) part(1, 4); }; return x; }; }
  m = ask(r, [0]); check("14: ...the same between copying and removing: nothing that wasn't imported goes", cell() === "S1,S2,S3" && sheets.Imported.rows.length === 2);
  // the Assets tab is wider or narrower than when the Imported tab was made, or a heading there was renamed: still moved once, and once only
  for (const [what, prep] of [["wider", () => { sheets.Assets.rows[0].push("Colour"); sheets.Assets.rows[1].push("red"); sheets.Imported = mkSheet("Imported", [["Type", "Category", "Brand", "Model", "Serial No.", "Row check", "Imported on", "Result"]]); }],
      ["narrower", () => { sheets.Imported = mkSheet("Imported", [["Type", "Category", "Brand", "Model", "Serial No.", "Row check", "Colour", "Imported on", "Result", "Showbase receipt"]]); }],
      ["renamed", () => { sheets.Imported = mkSheet("Imported", [["Type", "Category", "Brand", "Model", "Serial No.", "Row check", "When", "Result"]]); }]]) {
    resetSheet(); prep(); r = read(); m = ask(r, [0]);
    check(`14: Imported tab ${what}: moved once`, m.moved === 1 && cell() === "S2,S3" && sheets.Imported.rows.filter(x => x[4] === "S1").length === 1);
  }
  // an Imported tab from before has no receipt column: it gets one beside what is there
  resetSheet(); sheets.Imported = mkSheet("Imported", [["Type", "Category", "Brand", "Model", "Serial No.", "Row check", "Imported on", "Result"], ["Detailed", "x", "x", "x", "OLD", "OK", "2026-11-01", "Added"]]);
  r = read(); m = ask(r, [0, 1, 2]); check("14: an older Imported tab goes on, with the receipts in their own column", m.moved === 3 && cell() === "" && sheets.Imported.rows.length === 5 && sheets.Imported.rows[0][8] === "Showbase receipt" && sheets.Imported.rows[2][6] === "2026-12-01 18:00" && new Set(sheets.Imported.rows.slice(2).map(x => x[8])).size === 3);
  check("14: a second import into the same Sheet works the same way", (() => { const A = sheets.Assets; A.rows.push(["Detailed", "Mics", "A", "B", "S9", "OK"]); const q = read(), d = ask(q, [0]); return q.rows.length === 1 && d.moved === 1 && sheets.Imported.rows.length === 6 && cell() === ""; })());
}
// moving every row keeps the sheet usable
resetSheet();
sheets.Assets.rows = [["Type", "Category", "Brand", "Model"], ["Detailed", "A", "B", "C"], ["Detailed", "A", "B", "D"]]; sheets.Assets.max = 3;
const rd3 = call("tAdmin", { action: "read", sheet: SH });
const mv3 = call("tAdmin", { action: "done", sheet: SH, rows: rd3.rows.map(r => ({ n: r.n, sig: r.sig, result: "Added" })) });
check("moving every row still leaves the headings and room to add more", mv3.moved === 2 && sheets.Assets.rows[0][0] === "Type" && sheets.Assets.max >= 2);
check("a busy script says so", (() => { ctx.lockFree = false; const r = call("tAdmin", { action: "done", sheet: SH, rows: [{ n: 2, sig: "x" }] }); ctx.lockFree = true; return r.busy === true; })());
check("the placeholder key is caught with a clear message", (() => { const c2 = vm.createContext({ ...ctx }); vm.runInContext(src.replace("TESTKEY", "PASTE-YOUR-SCRIPT-KEY-HERE"), c2); const r = JSON.parse(c2.doPost({ postData: { contents: JSON.stringify({ idToken: "tAdmin", action: "check", sheet: SH }) } }).s); return /not been pasted/.test(r.error); })());
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
