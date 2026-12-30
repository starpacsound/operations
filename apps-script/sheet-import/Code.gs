/**
 * Showbase: IMPORT FROM GOOGLE SHEET (standalone web app, its own deployment)
 * ----------------------------------------------------------------------
 * Lets an Admin (or a Co-Admin who may import) press "Import from Sheet" in the app.
 * The app asks this script to READ the waiting rows of a Sheet, checks them itself, adds the good ones, then asks
 * this script to MOVE the finished rows from the "Assets" tab to the "Imported" tab. Nothing is ever added to the
 * app by this script: it only reads and moves rows inside the Sheet.
 *
 * Setup (once): script.google.com > New project, paste this file, paste YOUR SCRIPT KEY on the FIREBASE_API_KEY line
 * (the same key your other scripts use, NOT the website key), Deploy > New deployment > Web app,
 * Execute as "Me", Who has access "Anyone". Paste the /exec address in the app (Import from Sheet window).
 * Share each Sheet with the Google account that deployed this script (Editor).
 */
const CFG = {
  FIREBASE_API_KEY: 'PASTE-YOUR-SCRIPT-KEY-HERE',
  FIREBASE_PROJECT_ID: 'starpac-audio',
  MAX_ROWS: 5000,           // rows read per check
  ASSETS_TAB: 'Assets',
  IMPORTED_TAB: 'Imported'
};

const RELEASE = '7.3.5';    // the app compares this with its own number (Settings > Release check)
function doGet() { return json_({ ok: true, service: 'showbase-sheet-import', release: RELEASE }); }

// { idToken, action: "check"|"read"|"done", sheet: <link or id>, kind: "detailed"|"general", rows: [{ n, sig, result }] }
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const me = verifyUser_(body.idToken);
    askedTooOften_(me.uid);
    const kind = body.kind === 'general' ? 'general' : 'detailed';
    if (!allowed_(me, kind)) throw new Error(kind === 'general' ? 'Only an Admin, or a Co-Admin who may import general assets, can do this' : 'Only an Admin, or a Co-Admin who may import assets, can do this');
    const id = sheetId_(body.sheet);
    savedSheet_(id, kind);
    if (body.action === 'check') return json_(check_(id));
    if (body.action === 'read') return json_(locked_(function () { return read_(id); }));
    if (body.action === 'done') return json_(locked_(function () { return done_(id, body.rows); }));
    throw new Error('Unknown action');
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: sayError_(err), busy: err && err.busy ? true : undefined });
  }
}
// Messages written here are plain; Google's own technical ones go to the script's log and the person gets one short line.
function sayError_(err) { return err && err.name && err.name !== 'Error' ? 'The import script had a problem. Try again in a moment.' : String((err && err.message) || err); }
// v7.3.2: only the Sheet an Admin saved in the app for this kind of asset is read, never another Sheet this Google account can open.
function savedSheet_(id, kind) {
  const app = fsGet_('settings/app') || {};
  const saved = String(app[kind === 'general' ? 'sheetImportGeneral' : 'sheetImportDetailed'] || '');
  if (!saved || sheetId_(saved) !== id) throw new Error('This is not the Sheet saved in the app for this kind of asset. An Admin can set it in the Import from Sheet window.');
}
// One person's requests in ten minutes: far above normal use.
function askedTooOften_(uid) {
  let n = 0;
  try {
    const cache = CacheService.getScriptCache(), key = 'ask_' + uid + '_' + Math.floor(Date.now() / 600000);
    n = (+cache.get(key) || 0) + 1;
    cache.put(key, String(n), 700);
  } catch (e) { /* no cache: nothing is counted */ }
  if (n > 40) throw new Error('Too many import requests in a short time. Try again in a few minutes.');
}

function allowed_(me, kind) {
  if (me.role === 'Admin') return true;
  const c = me.perm && me.perm.catalogue;
  if (me.role !== 'Co-Admin' || !c || c.import !== true || c.addDetailed !== true || c.importSheet === false) return false;
  return kind === 'general' ? c.addGeneral === true : true;
}
function sheetId_(v) {
  const s = String(v || '').trim();
  const m = /\/spreadsheets\/d\/([\w-]{20,})/.exec(s) || /^([\w-]{20,})$/.exec(s);
  if (!m) throw new Error('That does not look like a Google Sheet link');
  return m[1];
}
function open_(id) {
  try { return SpreadsheetApp.openById(id); }
  catch (e) { throw new Error('The script cannot open that Sheet. Share it with the Google account that owns this script (Editor).'); }
}
function assetsTab_(ss) {
  const sh = ss.getSheetByName(CFG.ASSETS_TAB);
  if (!sh) throw new Error('The Sheet has no tab called "' + CFG.ASSETS_TAB + '"');
  return sh;
}
const sig_ = function (cells) { return digest_(cells.join('\u0001')); };
const blank_ = function (cells) { return !cells.some(function (c) { return String(c).trim() !== ''; }); };

// v7.3.5: a row that was imported gets its own receipt number, written in the row itself in a column "Showbase receipt". A sort or an inserted row
// moves the number along with it, so what is removed is always the row that was imported, never the row that now stands in its place.
const RECEIPT_ = 'Showbase receipt';
// The Assets tab without the receipt column: { headers, rows: [{ n, cells, mark }], col } (col: where the receipts are, 0 = none yet)
function tab_(sh, most) {
  const lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headers: [], rows: [], col: 0, all: 0 };
  const take = most ? Math.min(lastRow, most + 1) : lastRow, v = sh.getRange(1, 1, take, lastCol).getDisplayValues();       // one read for the whole tab
  const at = v[0].indexOf(RECEIPT_), rest = function (r) { return at < 0 ? r : r.slice(0, at).concat(r.slice(at + 1)); };
  return { headers: rest(v[0]), col: at + 1, all: lastRow - 1, rows: v.slice(1).map(function (r, i) { return { n: i + 2, cells: rest(r), mark: at < 0 ? '' : String(r[at]).trim() }; }) };
}
// The receipts that are in the Imported tab, each with the mark of what its row said: { number: mark }. (Kept as number|mark in one cell.)
function receipts_(im) {
  const out = {};
  if (!im || im.getLastRow() < 2) return out;
  const at = im.getRange(1, 1, 1, im.getLastColumn()).getDisplayValues()[0].indexOf(RECEIPT_);
  if (at >= 0) im.getRange(2, at + 1, im.getLastRow() - 1, 1).getDisplayValues().forEach(function (r) { const p = String(r[0]).split('|'); if (p[0]) out[p[0]] = p[1] || ''; });
  return out;
}
// Remove the rows whose receipt is in the Imported tab AND that still say what was copied there. (A sort of only some columns leaves the receipts
// behind, in other rows: such a receipt is taken out and its row stays.) Someone may be sorting the Sheet at that very second: afterwards the rows are counted again,
// and if a row went that should have stayed it is put back at the end, and the imported one is removed at its new place.
function sweep_(ss, sh) {
  const first = tab_(sh);
  if (!first.rows.some(function (r) { return r.mark; })) return;             // nothing to clear away: the usual case
  const done = receipts_(ss.getSheetByName(CFG.IMPORTED_TAB)), over = function (r) { return !!r.mark && r.mark in done && done[r.mark] === sig_(r.cells); };
  if (first.rows.some(function (r) { return r.mark in done && !over(r); })) {
    sh.getRange(1, first.col, first.rows.length + 1, 1).setValues([[RECEIPT_]].concat(first.rows.map(function (r) { return [r.mark in done && !over(r) ? '' : r.mark]; })));
    SpreadsheetApp.flush();
  }
  for (let round = 0; round < 3; round++) {
    const t = tab_(sh), gone = t.rows.filter(over);
    if (!gone.length) return;
    const need = gone.length + 2;                              // at least one row stays under the headings
    if (sh.getMaxRows() < need + 1) sh.insertRowsAfter(sh.getMaxRows(), need);
    const nums = gone.map(function (r) { return r.n; }).sort(function (a, b) { return b - a; });      // from the bottom up, in runs
    let i = 0;
    while (i < nums.length) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] - 1) j++;
      sh.deleteRows(nums[j], nums[i] - nums[j] + 1);
      i = j + 1;
    }
    SpreadsheetApp.flush();
    const now = tab_(sh), wrong = now.rows.filter(over).length;
    if (!wrong) return;
    const have = {};
    now.rows.forEach(function (r) { const s = sig_(r.cells); have[s] = (have[s] || 0) + 1; });
    const lost = t.rows.filter(function (r) { if (over(r) || blank_(r.cells)) return false; const s = sig_(r.cells); if (have[s]) { have[s]--; return false; } return true; }).slice(0, wrong);
    if (lost.length) {
      const at = sh.getLastRow() + 1, k = now.col;
      if (sh.getMaxRows() < at + lost.length) sh.insertRowsAfter(sh.getMaxRows(), lost.length + 1);
      sh.getRange(at, 1, lost.length, lost[0].cells.length + (k ? 1 : 0)).setValues(lost.map(function (r) { return k ? r.cells.slice(0, k - 1).concat([r.mark], r.cells.slice(k - 1)) : r.cells; }));
      SpreadsheetApp.flush();
    }
  }
}

// Is the Sheet reachable, and how many rows are waiting / done?
function check_(id) {
  const ss = open_(id), sh = assetsTab_(ss), im = ss.getSheetByName(CFG.IMPORTED_TAB);
  const done = receipts_(im);
  const waiting = tab_(sh, CFG.MAX_ROWS).rows.filter(function (r) { return !blank_(r.cells) && !(r.mark && done[r.mark] === sig_(r.cells)); }).length;
  return { ok: true, title: ss.getName(), waiting: waiting, imported: im ? Math.max(0, im.getLastRow() - 1) : 0 };
}

// The waiting rows: [{ n: sheet row number, c: [cell text...], sig }]
function read_(id) {
  const ss = open_(id), sh = assetsTab_(ss);
  sweep_(ss, sh);                                              // rows an earlier import copied but could not remove any more
  const t = tab_(sh, CFG.MAX_ROWS);
  if (!t.headers.length) throw new Error('The Assets tab is empty. Row 1 must hold the column headings.');
  return { ok: true, title: ss.getName(), headers: t.headers, truncated: t.all > CFG.MAX_ROWS,
    rows: t.rows.filter(function (r) { return !blank_(r.cells); }).map(function (r) { return { n: r.n, c: r.cells, sig: sig_(r.cells) }; }) };
}

// Move finished rows from Assets to Imported. A row is known by what it said when it was read: if someone sorted the Sheet
// meanwhile it is found at its new place, and if someone changed it, it stays where it is and is counted in "kept".
//   1. a receipt number is written in each of those rows; 2. read again: is it still in the right row? 3. copied to Imported with the number;
//   4. only rows whose number is in Imported are removed. Stopped anywhere, the next try goes on and copies nothing twice.
function done_(id, rows) {
  const ss = open_(id), sh = assetsTab_(ss);
  const items = (Array.isArray(rows) ? rows : []).slice(0, CFG.MAX_ROWS).filter(function (r) { return r && r.n >= 2 && Math.floor(r.n) === r.n; });
  if (!items.length) return { ok: true, moved: 0, kept: 0 };
  const asked = {};
  items.forEach(function (r) { if (asked[r.n]) throw new Error('The same Sheet row was sent twice, so nothing was moved. Check the Sheet again.'); asked[r.n] = 1; });
  const t = tab_(sh);
  if (!t.rows.length) return { ok: true, moved: 0, kept: items.length };
  let im = ss.getSheetByName(CFG.IMPORTED_TAB);
  const copied = receipts_(im), sigAt = {}, bySig = {}, used = {}, byN = {};
  t.rows.forEach(function (r) { if (blank_(r.cells)) return; const s = sig_(r.cells); byN[r.n] = r; sigAt[r.n] = s; (bySig[s] = bySig[s] || []).push(r.n); });
  const move = [], look = [];
  items.forEach(function (r) { if (sigAt[r.n] === r.sig) { used[r.n] = 1; move.push({ n: r.n, r: r }); } else look.push(r); });
  let kept = 0;
  look.forEach(function (r) {
    const n = (bySig[r.sig] || []).filter(function (x) { return !used[x]; })[0];
    if (n) { used[n] = 1; move.push({ n: n, r: r }); } else kept++;
  });
  if (!move.length) { sweep_(ss, sh); return { ok: true, moved: 0, kept: kept }; }
  move.sort(function (a, b) { return a.n - b.n; });
  // 1. receipts, in one write for the whole column (a number from an interrupted try stays)
  const col = t.col || t.headers.length + 1, tag = Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyMMdd-HHmmss') + '-' + digest_(String(Math.random())).slice(0, 4) + '-', want = {};
  if (sh.getMaxColumns() < col) sh.insertColumnsAfter(sh.getMaxColumns(), 1);
  move.forEach(function (m, i) { const r = byN[m.n]; m.mark = r.mark && !want[r.mark] ? r.mark : tag + (i + 1); r.mark = m.mark; want[m.mark] = m; });
  sh.getRange(1, col, t.rows.length + 1, 1).setNumberFormat('@').setValues([[RECEIPT_]].concat(t.rows.map(function (r) { return [r.mark]; })));
  SpreadsheetApp.flush();
  // 2. in the right rows? A number that landed in another row (the Sheet was sorted in that second) is taken out again and its row stays
  const now = tab_(sh), ok = {}, seen = {};
  let fix = false;
  now.rows.forEach(function (r) {
    if (!r.mark || !want[r.mark]) return;
    if (sig_(r.cells) === want[r.mark].r.sig && !seen[r.mark]) { seen[r.mark] = 1; ok[r.mark] = r; } else { fix = true; r.mark = ''; }
  });
  if (fix) { sh.getRange(1, now.col, now.rows.length + 1, 1).setValues([[RECEIPT_]].concat(now.rows.map(function (r) { return [r.mark]; }))); SpreadsheetApp.flush(); }
  const go = move.filter(function (m) { return ok[m.mark] && (!(m.mark in copied) || copied[m.mark] === sig_(ok[m.mark].cells)); });
  kept += move.length - go.length;
  // 3. copy
  const w = now.headers.length;
  if (!im) { im = ss.insertSheet(CFG.IMPORTED_TAB); im.getRange(1, 1, 1, w + 3).setValues([now.headers.concat(['Imported on', 'Result', RECEIPT_])]); im.setFrozenRows(1); }
  let rc = im.getRange(1, 1, 1, Math.max(1, im.getLastColumn())).getDisplayValues()[0].indexOf(RECEIPT_) + 1;
  if (!rc) { rc = Math.max(im.getLastColumn(), w + 2) + 1; if (im.getMaxColumns() < rc) im.insertColumnsAfter(im.getMaxColumns(), rc - im.getMaxColumns()); im.getRange(1, rc, 1, 1).setValues([[RECEIPT_]]); }
  if (rc < w + 3) throw new Error('The Assets tab has more columns than the Imported tab has room for. Rename the Imported tab (for example "Imported until today") and check the Sheet again: a new one is made. Nothing was moved.');
  const stamp = Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyyy-MM-dd HH:mm'), blanks = [];
  for (let i = w + 3; i < rc; i++) blanks.push('');
  const vals = go.filter(function (m) { return !(m.mark in copied); }).map(function (m) { return ok[m.mark].cells.concat([stamp, String(m.r.result || 'Added').slice(0, 40)], blanks, [m.mark + '|' + sig_(ok[m.mark].cells)]); });
  if (vals.length) im.getRange(im.getLastRow() + 1, 1, vals.length, rc).setNumberFormat('@').setValues(vals);
  SpreadsheetApp.flush();
  // 4. remove
  sweep_(ss, sh);
  PropertiesService.getScriptProperties().deleteProperty('moving_' + id);      // the mark of the versions before
  return { ok: true, moved: go.length, kept: kept };
}

// ------------------------------------------------------------------ helpers (same checks as the other Showbase scripts)
function locked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) { const e = new Error('The script is busy, try again in a moment.'); e.busy = true; throw e; }
  try { return fn(); } finally { lock.releaseLock(); }
}
function digest_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8)).slice(0, 16);
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

const FS_BASE = () => 'https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
const auth_ = () => ({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Goog-User-Project': CFG.FIREBASE_PROJECT_ID });

function verifyUser_(idToken) {
  if (!idToken) throw new Error('Missing sign-in token');
  if (/^PASTE/.test(CFG.FIREBASE_API_KEY)) throw new Error('The script key has not been pasted into the script yet (top of Code.gs).');
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    let why = '';
    try { const j = JSON.parse(res.getContentText()); why = (j.error && (j.error.message || j.error.status)) || ''; } catch (e) { why = String(res.getContentText()).slice(0, 120); }
    throw new Error('Invalid or expired sign-in token (Google said ' + res.getResponseCode() + (why ? ': ' + why : '') + ')');
  }
  const u = (JSON.parse(res.getContentText()).users || [])[0];
  if (!u) throw new Error('Unknown user');
  if (!u.emailVerified && !/@showbase\.local$/i.test(u.email || '')) throw new Error('Email not verified');
  const p = fsGet_('users/' + u.localId);
  if (!p || p.status !== 'active') throw new Error('Account is not approved');
  if (p.mustChangePassword === true) throw new Error('Choose your own password first');
  if (p.accessUntil && p.role !== 'Admin' && new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) > p.accessUntil) throw new Error('Access has ended');
  return { uid: u.localId, role: p.role, perm: { catalogue: (p.perm && p.perm.catalogue) || null } };
}
function fsGet_(path) {
  const res = UrlFetchApp.fetch(FS_BASE() + '/' + path, { headers: auth_(), muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code === 404) return null;
  if (code !== 200) throw new Error('Could not read the app\'s records (' + code + ')');
  return fromFields_(JSON.parse(res.getContentText()).fields || {});
}
function fromFields_(f) { const o = {}; Object.keys(f).forEach(function (k) { o[k] = fromValue_(f[k]); }); return o; }
function fromValue_(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return +v.integerValue;
  if ('doubleValue' in v) return v.doubleValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue_);
  if ('mapValue' in v) return fromFields_(v.mapValue.fields || {});
  return null;
}
