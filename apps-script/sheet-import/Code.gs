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

const RELEASE = '7.3.2';    // the app compares this with its own number (Settings > Release check)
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
    if (body.action === 'read') return json_(read_(id));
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

// Is the Sheet reachable, and how many rows are waiting / done?
function check_(id) {
  const ss = open_(id), sh = assetsTab_(ss), im = ss.getSheetByName(CFG.IMPORTED_TAB);
  const last = Math.min(sh.getLastRow(), 1 + CFG.MAX_ROWS);
  let waiting = 0;
  if (last > 1) {
    const w = Math.max(1, sh.getLastColumn());
    sh.getRange(2, 1, last - 1, w).getDisplayValues().forEach(function (r) { if (!blank_(r)) waiting++; });
  }
  return { ok: true, title: ss.getName(), waiting: waiting, imported: im ? Math.max(0, im.getLastRow() - 1) : 0 };
}

// The waiting rows: [{ n: sheet row number, c: [cell text...], sig }]
function read_(id) {
  const ss = open_(id), sh = assetsTab_(ss);
  const lastCol = sh.getLastColumn(), lastRow = sh.getLastRow();
  if (lastCol < 1 || lastRow < 1) throw new Error('The Assets tab is empty. Row 1 must hold the column headings.');
  const headers = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const out = [];
  let truncated = false;
  if (lastRow > 1) {
    const take = Math.min(lastRow - 1, CFG.MAX_ROWS);
    truncated = lastRow - 1 > CFG.MAX_ROWS;
    sh.getRange(2, 1, take, lastCol).getDisplayValues().forEach(function (cells, i) {
      if (!blank_(cells)) out.push({ n: i + 2, c: cells, sig: sig_(cells) });
    });
  }
  return { ok: true, title: ss.getName(), headers: headers, rows: out, truncated: truncated };
}

// Move finished rows from Assets to Imported. A row is known by what it said when it was read: if someone sorted the Sheet
// meanwhile it is found at its new place, and if someone changed it, it stays where it is and is counted in "kept".
function done_(id, rows) {
  const ss = open_(id), sh = assetsTab_(ss);
  const items = (Array.isArray(rows) ? rows : []).slice(0, CFG.MAX_ROWS).filter(function (r) { return r && r.n >= 2 && Math.floor(r.n) === r.n; });
  if (!items.length) return { ok: true, moved: 0, kept: 0 };
  const asked = {};
  items.forEach(function (r) { if (asked[r.n]) throw new Error('The same Sheet row was sent twice, so nothing was moved. Check the Sheet again.'); asked[r.n] = 1; });
  const lastCol = sh.getLastColumn(), lastRow = sh.getLastRow();
  if (lastRow < 2) return { ok: true, moved: 0, kept: items.length };
  const headers = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const now = sh.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues();       // one read for the whole tab
  const sigAt = {}, bySig = {}, used = {};
  now.forEach(function (cells, i) { if (blank_(cells)) return; const s = sig_(cells); sigAt[i + 2] = s; (bySig[s] = bySig[s] || []).push(i + 2); });
  const move = [], look = [];
  items.forEach(function (r) { if (sigAt[r.n] === r.sig) { used[r.n] = 1; move.push({ n: r.n, r: r }); } else look.push(r); });
  let kept = 0;
  look.forEach(function (r) {
    const n = (bySig[r.sig] || []).filter(function (x) { return !used[x]; })[0];
    if (n) { used[n] = 1; move.push({ n: n, r: r }); } else kept++;
  });
  if (move.length) {
    move.sort(function (a, b) { return a.n - b.n; });
    let im = ss.getSheetByName(CFG.IMPORTED_TAB);
    if (!im) { im = ss.insertSheet(CFG.IMPORTED_TAB); im.getRange(1, 1, 1, lastCol + 2).setValues([headers.concat(['Imported on', 'Result'])]); im.setFrozenRows(1); }
    const props = PropertiesService.getScriptProperties(), flag = 'moving_' + id;
    // The last move stopped between copying and removing? Then the rows already copied are only removed, not copied a second time.
    const from = +props.getProperty(flag) || 0, have = {};
    if (from && im.getLastRow() >= from) im.getRange(from, 1, im.getLastRow() - from + 1, lastCol).getDisplayValues().forEach(function (c) { const s = sig_(c); have[s] = (have[s] || 0) + 1; });
    const stamp = Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyyy-MM-dd HH:mm');
    const vals = [];
    move.forEach(function (m) { if (have[m.r.sig]) have[m.r.sig]--; else vals.push(now[m.n - 2].concat([stamp, String(m.r.result || 'Added').slice(0, 40)])); });
    const at = im.getLastRow() + 1;
    if (!from) props.setProperty(flag, String(at));
    if (vals.length) im.getRange(at, 1, vals.length, vals[0].length).setNumberFormat('@').setValues(vals);
    SpreadsheetApp.flush();
    // delete from the bottom up, in runs, so row numbers stay right; keep at least one row under the headings
    const need = move.length + 2;
    if (sh.getMaxRows() < need + 1) sh.insertRowsAfter(sh.getMaxRows(), need);
    const nums = move.map(function (m) { return m.n; }).sort(function (a, b) { return b - a; });
    let i = 0;
    while (i < nums.length) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] - 1) j++;
      sh.deleteRows(nums[j], nums[i] - nums[j] + 1);
      i = j + 1;
    }
    SpreadsheetApp.flush();
    props.deleteProperty(flag);
  }
  return { ok: true, moved: move.length, kept: kept };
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
