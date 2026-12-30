/**
 * Showbase -> Google Sheets ONE-WAY backup
 * ------------------------------------------------------------------
 * Bind this script to the backup spreadsheet (Extensions > Apps Script), then
 * Deploy > New deployment > Web app:  Execute as "Me",  Who has access "Anyone".
 * Paste the /exec URL into public/js/config.js -> sheetsWebAppUrl.
 *
 * "Anyone" only means the URL is reachable. Every request must carry a valid Firebase
 * ID token for an *active* app user, or it is rejected before anything is written.
 *
 * Tabs (created automatically):
 *   Inventory    one row per asset, upserted by ID (deleted assets are kept, with "deletedAt")
 *   Maintenance  one row per maintenance ticket, upserted by ID
 *   Loans        one row per equipment loan, upserted by ID
 *   Shows        one row per show sign-out list, upserted by ID
 *   Discrepancies  one row per inventory-check report, upserted by ID
 *   Audits       one row per inventory-check round (venue, progress, result), upserted by ID
 *   Log          append-only audit trail (a line sent twice, after a lost reply, is written once)
 *
 * Full backups (Admin "Backup now", optional nightlySnapshot) rewrite the Inventory tab from one settled read of
 * the database, or write nothing. The last good one is noted on cell A1 of the Inventory tab (hover to read).
 *
 * It also handles one admin action: { action: 'resetPassword', idToken, uid, password }.
 * The caller must be an active Admin, or (v5.4) an active Co-Admin an Admin has given "Reset other
 * people's passwords" (perm.admin.resetPw); Co-Admins can't reset Admins. Checked live, not cached. The script then sets the new
 * password through the Identity Toolkit admin API using the deploying account's own Google
 * credentials - so deploy it with the Google account that OWNS the Firebase project.
 */

const CFG = {
  FIREBASE_API_KEY: 'YOUR-OWN-KEY-STAYS-IN-GOOGLE',
  FIREBASE_PROJECT_ID: 'starpac-audio',
  REQUIRE_ACTIVE_PROFILE: true,  // also check users/{uid}.status == 'active' in Firestore
  // Host (primary Admin) signs in with a username instead of an email. Must match public/js/config.js.
  HOST_USERNAME: 'Starpacsound Admin',
  USERNAME_DOMAIN: 'showbase.local'
};

// Settings > Release check in the app reads this number.
const RELEASE = '7.3.4';

// Calls made with YOUR Google login. X-Goog-User-Project bills them to the Firebase project; without it
// Google uses the script's hidden default project, where the Identity Toolkit / Firestore APIs are off.
function ownerAuth_() {
  return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Goog-User-Project': CFG.FIREBASE_PROJECT_ID };
}

// Same rule as the app: "Starpacsound Admin" -> "starpacsound.admin@showbase.local"
function usernameToEmail_(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '') + '@' + CFG.USERNAME_DOMAIN;
}

const TABS = {
  asset: {
    name: 'Inventory',
    cols: ['id', 'kind', 'category', 'brand', 'model', 'description', 'internalAssetNo', 'qty', 'assetNo', 'serialNo', 'code',
           'itemSpace', 'itemLocation', 'condition', 'yearOfPurchase', 'remarks', 'updatedAt', 'updatedBy', 'deletedAt', 'faultStatus', 'faultyQty', 'rackPos', 'designation', 'drawer', 'software', 'ips', 'loanQty']
  },
  ticket: {
    name: 'Maintenance',
    cols: ['id', 'stage', 'assetId', 'assetLabel', 'category', 'brand', 'model', 'serialNo', 'assetNo', 'logType',
           'requestedCondition', 'faultDescription', 'newSpace', 'newLocation', 'maintDate', 'requestedBy', 'requestedAt',
           'verifiedBy', 'verifiedAt', 'verifyNotes', 'confirmedCondition', 'vendor', 'dateSent', 'expectedReturn', 'sendNotes',
           'sentBy', 'sentAt', 'dateReturned', 'cost', 'resolution', 'finalCondition', 'resolvedBy', 'resolvedAt',
           'rejectReason', 'rejectedBy', 'rejectedAt']
  },
  loan: {
    name: 'Loans',
    cols: ['id', 'status', 'source', 'borrowerName', 'requestedByName', 'requestedBy', 'requestedAt', 'items', 'collectDate', 'returnDate', 'reason',
           'assigned', 'approvedBy', 'approvedAt', 'approveNote', 'collectedAt', 'returnRequestedAt', 'returnNote',
           'returnedAt', 'receivedBy', 'receiveNote', 'rejectReason', 'rejectedBy', 'rejectedAt', 'cancelledAt']
  },
  show: {
    name: 'Shows',
    cols: ['id', 'title', 'showDate', 'venue', 'status', 'createdByName', 'createdBy', 'signedOutAt', 'items',
           'signedInAt', 'signedInBy', 'missingCount']
  },
  discrepancy: {
    name: 'Discrepancies',
    cols: ['id', 'status', 'assetLabel', 'category', 'brand', 'model', 'missing', 'current', 'proposed', 'note',
           'byName', 'by', 'at', 'reviewedBy', 'reviewedAt', 'reviewNote', 'assetId']
  },
  audit: {
    name: 'Audits',
    cols: ['id', 'name', 'venue', 'status', 'startedByName', 'startedAt', 'closedByName', 'closedAt', 'total', 'checked', 'notFound', 'discrepancies', 'notFoundItems']
  },
  // Deleted assets are moved here, so the Inventory tab only lists what still exists.
  assetDeleted: {
    name: 'Deleted Inventory',
    cols: ['id', 'kind', 'category', 'brand', 'model', 'description', 'internalAssetNo', 'qty', 'assetNo', 'serialNo', 'code',
           'itemSpace', 'itemLocation', 'condition', 'yearOfPurchase', 'remarks', 'updatedAt', 'updatedBy', 'deletedAt', 'faultStatus', 'faultyQty', 'rackPos', 'designation', 'drawer', 'software', 'ips', 'loanQty']
  },
  log: {
    name: 'Log',
    append: true,
    cols: ['at', 'by', 'action', 'assetLabel', 'category', 'changes', 'note', 'assetId', 'ticketId', 'id', 'receivedAt']
  }
};

// ------------------------------------------------------------------ web app
function doGet() {
  return json_({ ok: true, service: 'showbase-sheets-backup', release: CFG.FIREBASE_API_KEY === 'YOUR-OWN-KEY-STAYS-IN-GOOGLE' ? 'no settings' : RELEASE });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'resetPassword') return json_(resetPassword_(body));
    if (body.action === 'passwordChanged') {      // "password" in the answer tells the app that this script knows the question
      try { return json_(passwordChanged_(body)); }
      catch (err) { console.error(err); return json_({ ok: false, password: true, error: sayError_(err) }); }
    }
    const user = verifyUser_(body.idToken);
    askedTooOften_(user.uid);
    const sent = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    // v6.7: the lock is taken BEFORE Firestore is read, so requests are written in the order they were read (an
    // older copy can't land last) and a full snapshot never overlaps another request's load-and-save of a tab.
    // The sign-in check above stays outside: it reads nothing the Sheet depends on.
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    let items, stats, snap = null;
    try {
      // Never trust what the browser sent: re-read every document from Firestore as the project owner,
      // so an approved user can't write made-up rows into the backup.
      items = trustedItems_(sent, user);
      stats = applyItems_(ss, items) || {};
      const s = items.filter(function (it) { return it.op === 'snapshot'; })[0];
      if (s) snap = noteSnapshot_(ss, s.rows.length, 'Backup now by ' + user.email, s.rows.twice);
      SpreadsheetApp.flush();   // everything is really in the Sheet before the next request may read it
    } finally {
      lock.releaseLock();
    }
    // snapshot / logSkipped are new in v6.7; older apps read only ok, count and by.
    const out = { ok: true, count: items.length, by: user.email, logSkipped: stats.logSkipped || 0 };
    if (snap) out.snapshot = snap;
    return json_(out);
  } catch (err) {
    console.error(err);
    const out = { ok: false, error: sayError_(err) };
    if (err && err.snapshotSkipped) { if (!err.held) skipSnapshot_(err.snapshotSkipped, 'Backup now'); out.snapshotSkipped = true; }
    return json_(out);
  }
}

// What the person is told. The script's own messages are plain; anything technical (Google's, or a slip in the code) stays in
// the script's log and the app hears only that it should try again.
function sayError_(err) {
  const msg = String((err && err.message) || err);
  if (err && err.name && err.name !== 'Error') return /lock|time-?out|timed out/i.test(msg) ? 'The backup is busy. It will try again.' : 'The backup script had a problem. It will try again.';
  return msg;
}
function dbFailed_(res) {
  console.error('Firestore answered ' + res.getResponseCode() + ': ' + res.getContentText());
  return new Error('Firestore read failed (' + res.getResponseCode() + ')');
}
// One person's requests in ten minutes: far above normal use, so nobody can use up the day's reads by asking again and again.
const ASK_MAX_ = 90;
function askedTooOften_(uid) {
  try {
    const cache = CacheService.getScriptCache(), key = 'ask_' + uid + '_' + Math.floor(Date.now() / 600000), n = (+cache.get(key) || 0) + 1;
    cache.put(key, String(n), 700);
    if (n > ASK_MAX_) { const e = new Error('Too many backup requests in a short time. It will try again later.'); e.tooMany = true; throw e; }
  } catch (e) { if (e && e.tooMany) throw e; /* no cache: nothing is counted */ }
}

// ------------------------------------------------------------------ auth
function verifyUser_(idToken) {
  if (!idToken) throw new Error('Missing sign-in token');
  const cache = CacheService.getScriptCache();
  const key = 'tok_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken)).slice(0, 40);
  const hit = cache.get(key);
  // The sign-in is remembered for 5 minutes; whether the account is still active is asked every time (1 read).
  if (hit) return withRole_(JSON.parse(hit), idToken);

  const res = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Invalid or expired sign-in token');
  const u = (JSON.parse(res.getContentText()).users || [])[0];
  if (!u) throw new Error('Unknown user');
  if (!u.emailVerified) throw new Error('Email not verified');
  const user = { uid: u.localId, email: u.email, role: '' };
  cache.put(key, JSON.stringify(user), 300); // 5 min
  return withRole_(user, idToken);
}
function withRole_(user, idToken) {
  if (CFG.REQUIRE_ACTIVE_PROFILE) {
    // Read the caller's own profile *as the caller* - Firestore rules allow that.
    const r = UrlFetchApp.fetch(
      'https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID +
      '/databases/(default)/documents/users/' + user.uid,
      { headers: { Authorization: 'Bearer ' + idToken }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('No app profile for this account');
    const fields = JSON.parse(r.getContentText()).fields || {};
    if (!fields.status || fields.status.stringValue !== 'active') throw new Error('Account is not approved');
    if (fsBool_(fields, 'mustChangePassword')) throw new Error('Choose your own password first');
    if (accessEnded_(fields)) throw new Error('Access has ended');
    user.role = (fields.role && fields.role.stringValue) || '';
    user.fullBackup = user.role === 'Admin' || (user.role === 'Co-Admin' && fsPerm_(fields, 'admin', 'fullBackup'));
  }
  return user;
}

// ------------------------------------------------------------------ trusted backup items
const BACKUP_COL = { asset: 'inventory', ticket: 'maintenance', loan: 'loans', show: 'shows', discrepancy: 'discrepancies', audit: 'audits', log: 'logs' };
function trustedItems_(sent, user) {
  const out = [];
  // Full Inventory rewrite: Admins, and Co-Admins an Admin ticked "Run a Full backup" for (v7.3). It is built here from Firestore - the browser's rows are ignored.
  if (sent.some(function (it) { return it && it.op === 'snapshot'; })) {
    if (!user.fullBackup) throw new Error('Only Admins can run a full backup');
    const held = snapHeld_();
    if (held) { const again = new Error(held); again.snapshotSkipped = held; again.held = true; throw again; }
    out.push({ kind: 'asset', op: 'snapshot', rows: listInventory_() });
  }
  const wanted = sent.filter(function (it) {
    return it && it.op !== 'snapshot' && BACKUP_COL[it.kind] && /^[A-Za-z0-9_.\-]{1,200}$/.test(String(it.id || ''));
  });
  if (!wanted.length) return out;
  const path = it => 'projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/' + BACKUP_COL[it.kind] + '/' + it.id;
  const names = wanted.map(path).filter(function (n, i, a) { return a.indexOf(n) === i; });
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents:batchGet', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: ownerAuth_(), payload: JSON.stringify({ documents: names })
  });
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const found = {};
  JSON.parse(res.getContentText()).forEach(function (x) {
    if (!x.found) return;
    const o = {};
    Object.keys(x.found.fields || {}).forEach(function (k) { o[k] = fromValue_(x.found.fields[k]); });
    found[x.found.name] = o;
  });
  addRoundLines_(wanted.filter(function (it) { return it.kind === 'audit' && found[path(it)]; })
    .map(function (it) { return Object.assign(found[path(it)], { id: it.id }); }));
  const hidden = hiddenMonths_(wanted.map(function (it) { return it.kind === 'show' && user.role === 'Member' ? found[path(it)] : null; }));
  wanted.forEach(function (it) {
    const d = found[path(it)];
    if (d && it.kind === 'show' && user.role === 'Member' && hidden(d)) return;   // a hidden month's show is not copied for a Member
    if (d) out.push({ kind: it.kind, op: it.kind === 'log' ? 'append' : 'upsert', data: Object.assign({}, d, { id: it.id }) });
    else if (it.op === 'delete' && it.kind !== 'log') out.push({ kind: it.kind, op: 'delete', data: { id: it.id } });   // gone: keep the old row, stamp deletedAt
  });
  return out;
}

// Which of these gear lists belong to a month that is not published? From January 2027 on; 1 read, only when there is one.
const HIDE_FROM_ = '2027-01';
function hiddenMonths_(lists) {
  const later = function (d) { return !!d && !!d.jobId && String(d.showDate || '').slice(0, 7) >= HIDE_FROM_; };
  if (!lists.some(later)) return function () { return false; };
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/settings/app', { headers: ownerAuth_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200 && res.getResponseCode() !== 404) throw dbFailed_(res);
  const f = res.getResponseCode() === 200 ? JSON.parse(res.getContentText()).fields || {} : {};
  const open = f.publishedMonths ? fromValue_(f.publishedMonths) : [];
  return function (d) { return later(d) && open.indexOf(String(d.showDate).slice(0, 7)) < 0; };
}

// v6.8 (B5): a big finished round keeps its item lines in part records beside it (auditLines/{roundId}_{n},
// summary.parts); other rounds keep them in summary.items. Read the parts (one request, one read per part, only for a
// round that has them) so the Audits tab's not-found column is built the same way for both.
function addRoundLines_(rounds) {
  const docPath = 'projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/auditLines/';
  const todo = rounds.filter(function (r, i) { return r && r.summary && !Array.isArray(r.summary.items) && +r.summary.parts > 0 && rounds.indexOf(r) === i; });
  if (!todo.length) return;
  const names = [];
  todo.forEach(function (r) { for (let n = 0; n < Math.min(+r.summary.parts, 100); n++) names.push(docPath + r.id + '_' + n); });
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents:batchGet', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: ownerAuth_(), payload: JSON.stringify({ documents: names })
  });
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const parts = {};
  JSON.parse(res.getContentText()).forEach(function (x) {
    if (x.found) parts[x.found.name.split('/').pop()] = fromValue_((x.found.fields || {}).items || { arrayValue: {} });
  });
  todo.forEach(function (r) {
    let items = [];
    for (let n = 0; n < +r.summary.parts; n++) items = items.concat(parts[r.id + '_' + n] || []);
    r.summary.items = items;
  });
}

// ------------------------------------------------------------------ admin: temporary password
function fsGet_(path, idToken) {
  const r = UrlFetchApp.fetch(
    'https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/' + path,
    { headers: { Authorization: 'Bearer ' + idToken }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return null;
  return JSON.parse(r.getContentText()).fields || {};
}
const fsStr_ = (f, k) => (f && f[k] && f[k].stringValue) || '';
const fsBool_ = (f, k) => !!(f && f[k] && f[k].booleanValue);
// v7.3: a person's last day of access, in Singapore days (Admins have none).
const accessEnded_ = f => !!fsStr_(f, 'accessUntil') && fsStr_(f, 'role') !== 'Admin' && new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) > fsStr_(f, 'accessUntil');
// perm.<mod>.<feat> on a profile read through the REST API (nested maps).
const fsPerm_ = (f, mod, feat) => {
  const m = f && f.perm && f.perm.mapValue && f.perm.mapValue.fields && f.perm.mapValue.fields[mod];
  return fsBool_(m && m.mapValue && m.mapValue.fields, feat);
};

function resetPassword_(body) {
  const uid = String(body.uid || '');
  const pw = String(body.password || '');
  if (!body.idToken) throw new Error('Missing sign-in token');
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new Error('Bad user id');
  if (pw.length < 8 || pw.length > 64) throw new Error('Temporary password must be 8-64 characters');

  // Who is asking? Always checked live (no cache) for admin actions.
  const look = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: body.idToken }), muteHttpExceptions: true });
  if (look.getResponseCode() !== 200) throw new Error('Invalid or expired sign-in token');
  const caller = (JSON.parse(look.getContentText()).users || [])[0];
  if (!caller) throw new Error('Unknown user');
  if (!caller.emailVerified) throw new Error('Email not verified');
  const me = fsGet_('users/' + caller.localId, body.idToken);
  const myRole = fsStr_(me, 'role');
  const isAdmin = myRole === 'Admin';
  const coAdminTool = myRole === 'Co-Admin' && fsPerm_(me, 'admin', 'resetPw');
  if (!me || fsStr_(me, 'status') !== 'active' || !(isAdmin || coAdminTool)) throw new Error('You are not allowed to reset passwords');
  if (fsBool_(me, 'mustChangePassword')) throw new Error('Choose your own password first');
  if (accessEnded_(me)) throw new Error('Access has ended');
  if (caller.localId === uid) throw new Error('Use "Change password" for your own account');

  // Read the target as the admin (rules allow it). The primary admin can't be reset by others.
  const target = fsGet_('users/' + uid, body.idToken);
  if (!target) throw new Error('That person has no app profile');
  if (fsBool_(target, 'isPrimary')) throw new Error("The primary admin's password can't be reset by others");
  if (fsStr_(target, 'role') === 'Admin' && !fsBool_(me, 'isPrimary')) throw new Error("Only the primary Admin can reset an Admin's password");
  if (!isAdmin && fsStr_(target, 'role') !== 'Member') throw new Error('Co-Admins can reset Members only');
  // The app flags the account first, so the person is forced to pick their own password at next sign-in.
  if (!fsBool_(target, 'mustChangePassword')) throw new Error('Account is not flagged for a password change');

  const res = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/accounts:update',
    { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: ownerAuth_(),
      payload: JSON.stringify({ localId: uid, password: pw }) });
  if (res.getResponseCode() !== 200) {
    console.error(res.getContentText());
    throw new Error('Firebase refused the change (' + res.getResponseCode() + '). Is this script deployed by the Firebase project owner?');
  }
  console.log('Password reset for ' + uid + ' by ' + caller.email);
  // When Google says the temporary password was set: only a password set after this moment counts as the person's own (passwordChanged_).
  try { PropertiesService.getScriptProperties().setProperty('tp_' + uid, String(+(idt_('/accounts:lookup', { localId: [uid] }).users || [{}])[0].passwordUpdatedAt || Date.now())); }
  catch (e) { console.error(e); }
  return { ok: true, logged: writeLog_(caller, fsStr_(me, 'displayName'), 'Password reset', fsStr_(target, 'email'), 'Temporary password issued - must set a new one at next sign-in') };
}

// The activity log line is written here, not by the browser, so a reset can't be left out of the log or signed with another name.
function writeLog_(caller, name, action, label, note) {
  try {
    const s = function (v) { return { stringValue: String(v) }; };
    const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/logs',
      { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(), payload: JSON.stringify({ fields: {
        at: s(new Date().toISOString()), by: s(caller.email), byName: s(name || caller.email), byUid: s(caller.localId), action: s(action), assetId: s(''), assetLabel: s(label),
        category: s(''), changes: { arrayValue: {} }, note: s(note), ticketId: s('') } }) });
    return res.getResponseCode() === 200;
  } catch (e) { console.error(e); return false; }
}

// The person chose their own password: Google is asked when it was last set, and only then is the "choose a new password" mark taken
// off. The database refuses to let anyone take it off by themselves.
function passwordChanged_(body) {
  if (!body.idToken) throw new Error('Missing sign-in token');
  const look = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: body.idToken }), muteHttpExceptions: true });
  if (look.getResponseCode() !== 200) throw new Error('Invalid or expired sign-in token');
  const u = (JSON.parse(look.getContentText()).users || [])[0];
  if (!u) throw new Error('Unknown user');
  const me = fsGet_('users/' + u.localId, body.idToken);
  if (!me) throw new Error('No app profile for this account');
  if (!fsBool_(me, 'mustChangePassword')) return { ok: true, password: true };
  const props = PropertiesService.getScriptProperties(), key = 'tp_' + u.localId;
  // A temporary password given before this version left no such time: then it is the time the reset was asked for, plus a minute.
  const since = +props.getProperty(key) || Date.parse(fsStr_(me, 'tempPasswordSetAt')) + 60000 || Date.now() - 600000;
  if (!(+u.passwordUpdatedAt > since)) throw new Error('Choose your own password first');
  const now = new Date().toISOString();
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/users/' + u.localId +
    '?updateMask.fieldPaths=mustChangePassword&updateMask.fieldPaths=passwordChangedAt&updateMask.fieldPaths=updatedAt&currentDocument.exists=true',
    { method: 'patch', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
      payload: JSON.stringify({ fields: { mustChangePassword: { booleanValue: false }, passwordChangedAt: { stringValue: now }, updatedAt: { stringValue: now } } }) });
  if (res.getResponseCode() !== 200) { console.error(res.getContentText()); throw new Error('Your new password is saved, but the app could not note it. Sign out, sign in with the new password and try again.'); }
  props.deleteProperty(key);
  return { ok: true, password: true };
}

// ------------------------------------------------------------------ sheet writing
function applyItems_(ss, items) {
  const tables = {};
  // A handful of edited records: only the tab's list of numbers and those very rows are read and written, not the whole tab.
  const few = {};
  items.forEach(function (it) { if (it.op !== 'upsert') few[it.kind] = null; else if (few[it.kind] !== null) (few[it.kind] = few[it.kind] || []).push(String((it.data && it.data.id) || '')); });
  const table = kind => tables[kind] || (tables[kind] = few[kind] && few[kind].length <= FEW_ ? loadFew_(ss, TABS[kind], few[kind]) : loadTable_(ss, TABS[kind]));
  const received = new Date().toISOString();
  const stats = { logSkipped: 0 };

  // Move one Inventory row (already in Sheet format) to the Deleted Inventory tab.
  const moveToDeleted = function (row, when) {
    const del = table('assetDeleted');
    const out = row.slice();
    const at = TABS.asset.cols.indexOf('deletedAt');
    if (!out[at]) out[at] = sgt_(when);
    const id = String(out[0]);
    if (del.index[id] !== undefined) del.rows[del.index[id]] = out; else { del.index[id] = del.rows.length; del.rows.push(out); }
    del.dirty = true;
  };

  items.forEach(function (it) {
    const def = TABS[it.kind];
    if (!def) return;
    const t = table(it.kind);
    if (it.op === 'append') {
      // A batch sent again after a lost reply: its Log lines are already there. Skip ids among the last LOG_TAIL_
      // lines or earlier in this batch (duplicates only come from recent re-sends, so the tail is enough).
      const id = String((it.data && it.data.id) || '');
      if (id) {
        if (!t.seen) t.seen = recentIds_(t, LOG_TAIL_);
        if (t.seen[id] || t.seen[cell_(id)]) { stats.logSkipped++; return; }
        t.seen[id] = true;
      }
      t.appends.push(toRow_(def, Object.assign({}, it.data, { receivedAt: received })));
    } else if (it.op === 'upsert') {
      upsert_(t, def, it.data);
    } else if (it.op === 'delete' && it.kind === 'asset') {
      // Take the asset out of Inventory and keep its last known row in Deleted Inventory.
      const id = String(it.data.id || '');
      const del = table('assetDeleted');
      if (t.index[id] !== undefined) {
        moveToDeleted(t.rows[t.index[id]], received);
        t.rows.splice(t.index[id], 1); reindex_(t); t.dirty = true;
      } else if (del.index[id] !== undefined) {
        // P1: not in Inventory but already kept in Deleted Inventory: this delete was sent again (reply lost, or the
        // request stopped part way). The asset is gone from the database, so all we have is its id: keep the kept
        // row and only fill cells it has empty.
        const row = toRow_(def, it.data);
        del.rows[del.index[id]] = del.rows[del.index[id]].map(function (v, i) { return v === '' ? row[i] : v; });
        del.dirty = true;
      } else {
        stats.unknown = (stats.unknown || 0) + 1;        // the Sheet never had it: a delete for a made-up record adds no row
      }
    } else if (it.op === 'delete') {
      if (t.index[String(it.data.id || '')] !== undefined) upsert_(t, def, Object.assign({}, it.data, { deletedAt: received }));
    } else if (it.op === 'snapshot') {
      tooSmall_((it.rows || []).length, t.rows.filter(function (r) { return r[0] !== ''; }).length);
      const live = {};
      (it.rows || []).forEach(function (r) { live[String(r.id)] = true; });
      // Rows no longer in the database (or marked deleted by an older version) go to Deleted Inventory.
      const at = def.cols.indexOf('deletedAt');
      t.rows.forEach(function (r) { if (r[0] !== '' && (!live[String(r[0])] || r[at])) moveToDeleted(r, received); });
      t.rows = (it.rows || []).map(function (r) { return toRow_(def, r); });
      reindex_(t);
      t.dirty = true;
    }
  });

  // P1: Deleted Inventory first. If a later save fails, a deleted asset is in both tabs until the batch is sent
  // again (which takes it out of Inventory), never in neither.
  Object.keys(tables).sort(function (a, b) { return (b === 'assetDeleted') - (a === 'assetDeleted'); })
    .forEach(function (k) { saveTable_(tables[k]); });
  return stats;
}

// A stock list that is empty, or less than half of what the Sheet holds, is a list that was half read or half built far more often
// than a real clear-out: nothing is written. After a real clear-out the owner allows it once from the Sheet's own menu.
function tooSmall_(now, had) {
  if (now >= had / 2 && (now || !had)) return;
  if (had < 20 && now) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('allowSmaller') === 'yes') { props.deleteProperty('allowSmaller'); return; }
  const e = new Error('The stock list has ' + now + ' assets but the Sheet has ' + had + ', so nothing was written. If that many were really removed, open the backup Sheet, choose Showbase admin, then "Allow a smaller full backup once", and press Full backup again.');
  e.snapshotSkipped = 'the stock list was much smaller than the Sheet (' + now + ' against ' + had + ')';
  throw e;
}
function allowSmallerBackup() {
  PropertiesService.getScriptProperties().setProperty('allowSmaller', 'yes');
  SpreadsheetApp.getUi().alert('The next full backup may be smaller than the Sheet. Press Full backup in the app now.');
}

// Log lines whose ids are checked before appending (one read of up to this many cells, only when a batch has Log lines).
const LOG_TAIL_ = 2000;
function recentIds_(t, n) {
  const seen = {};
  const at = t.def.cols.indexOf('id');
  const last = t.sheet.getLastRow();
  if (at < 0 || last < 2) return seen;
  const from = Math.max(2, last - n + 1);
  t.sheet.getRange(from, at + 1, last - from + 1, 1).getValues().forEach(function (r) { if (r[0] !== '') seen[String(r[0])] = true; });
  return seen;
}

function reindex_(t) {
  t.index = {};
  t.rows.forEach(function (r, i) { if (r[0] !== '') t.index[String(r[0])] = i; });
}

// Times in the Sheet are Singapore time, e.g. "2026-10-21 17:42:10". Plain dates (show / return dates) are left as they are.
const ISO_TIME_ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
function sgt_(v) {
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? String(v) : Utilities.formatDate(d, 'Asia/Singapore', 'yyyy-MM-dd HH:mm:ss');
}
// Header label: time columns say they're in SGT.
const isTimeCol_ = c => c === 'at' || /At$/.test(c);
const headerOf_ = c => isTimeCol_(c) ? c + ' (SGT)' : c;

const FEW_ = 25;
function loadFew_(ss, def, ids) {
  const t = loadTable_(ss, def, true), n = def.cols.length, last = t.sheet.getLastRow();
  t.few = {};
  if (last > 1) t.sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function (r, i) { t.rows.push(null); if (r[0] !== '') t.index[String(r[0])] = i; });
  ids.forEach(function (id) {
    const i = t.index[id];
    if (i !== undefined && !t.rows[i]) t.rows[i] = t.sheet.getRange(2 + i, 1, 1, n).getValues()[0];
  });
  return t;
}
function saveFew_(t) {
  const n = t.def.cols.length;
  Object.keys(t.few).map(Number).sort(function (a, b) { return a - b; }).forEach(function (i) {
    t.sheet.getRange(2 + i, 1, 1, n).setNumberFormat('@').setValues([safeRow_(t.rows[i])]);
  });
}

function loadTable_(ss, def, headOnly) {
  let sheet = ss.getSheetByName(def.name);
  if (!sheet) {
    sheet = ss.insertSheet(def.name);
    sheet.getRange(1, 1, 1000, def.cols.length).setNumberFormat('@'); // keep serials like "00123" as text
  }
  const header = sheet.getRange(1, 1, 1, def.cols.length);
  header.setValues([def.cols.map(headerOf_)]).setFontWeight('bold');
  sheet.setFrozenRows(1);

  const t = { sheet: sheet, def: def, rows: [], index: {}, appends: [], dirty: false, origCount: 0, was: [] };
  if (!def.append && !headOnly) {
    const last = sheet.getLastRow();
    if (last > 1) t.rows = sheet.getRange(2, 1, last - 1, def.cols.length).getValues();
    t.origCount = t.rows.length;
    t.was = t.rows.map(function (r) { return JSON.stringify(r); });   // v7.3: to write only what changed (saveTable_)
    reindex_(t);
  }
  return t;
}

function upsert_(t, def, data) {
  const id = String(data.id || '');
  if (!id) return;
  const row = toRow_(def, data);
  if (t.index[id] !== undefined) {
    // keep existing values for columns the new payload doesn't carry
    const old = t.rows[t.index[id]];
    t.rows[t.index[id]] = row.map(function (v, i) { return v === '' && !(def.cols[i] in data) ? old[i] : v; });
  } else {
    t.index[id] = t.rows.length;
    t.rows.push(row);
  }
  if (t.few) t.few[t.index[id]] = true;
  t.dirty = true;
}

// v7.3: the stretches of rows that differ from what the tab holds ([first, last] row numbers, from 0), so one edited asset
// writes one row and not the whole tab. Stretches a few rows apart are written as one; with very many of them, everything
// from the first to the last is written in one go (each write is one slow call to the Sheet).
const RUN_GAP_ = 10, RUNS_MAX_ = 25;
function changedRuns_(t) {
  const runs = [];
  t.rows.forEach(function (r, i) {
    if (i < t.was.length && t.was[i] === JSON.stringify(r)) return;
    const last = runs[runs.length - 1];
    if (last && i - last[1] <= RUN_GAP_) last[1] = i; else runs.push([i, i]);
  });
  return runs.length > RUNS_MAX_ ? [[runs[0][0], runs[runs.length - 1][1]]] : runs;
}

// Neighbouring rows are written back as they were read, and Sheets reads "'=1+1" back as "=1+1": every text is made safe again.
const safeRow_ = function (r) { return r.map(function (v) { return typeof v === 'string' ? cell_(v) : v; }); };
function saveTable_(t) {
  if (t.few) return saveFew_(t);
  const n = t.def.cols.length;
  if (t.dirty) {
    changedRuns_(t).forEach(function (run) {
      t.sheet.getRange(2 + run[0], 1, run[1] - run[0] + 1, n).setNumberFormat('@').setValues(t.rows.slice(run[0], run[1] + 1).map(safeRow_));
    });
    if (t.origCount > t.rows.length) t.sheet.getRange(2 + t.rows.length, 1, t.origCount - t.rows.length, n).clearContent();
  }
  if (t.appends.length) {
    const start = t.sheet.getLastRow() + 1;
    t.sheet.getRange(start, 1, t.appends.length, n).setNumberFormat('@').setValues(t.appends);
  }
}

function toRow_(def, data) {
  return def.cols.map(function (c) {
    if (c === 'changes') return cell_(capText_(formatChanges_(changesOf_(data))));
    if (c === 'items' || c === 'assigned') return cell_(formatList_(data[c]));
    if (c === 'current' || c === 'proposed') return cell_(formatMap_(data[c]));
    if (c === 'returnDate' && data.returnTbc && !data.returnDate) return 'TBC';   // loan with no return date yet (v5.3)
    if (data.summary && ['total', 'checked', 'discrepancies'].indexOf(c) >= 0) return cell_(data.summary[c]);
    if (data.summary && c === 'notFound') return cell_((data.summary.total || 0) - (data.summary.checked || 0));
    if (data.summary && c === 'notFoundItems') return cell_(capCell_((data.summary.items || []).filter(function (i) { return !i.checked; })
      .map(function (i) { return i.label + (i.location ? ' @ ' + i.location : ''); })));
    if (typeof data[c] === 'string' && ISO_TIME_.test(data[c])) return sgt_(data[c]);
    return cell_(data[c]);
  });
}

// A Sheet cell holds at most 50,000 characters (a longer one makes the whole write fail): join a list up to that.
function capCell_(list) {
  let out = '', n = 0;
  for (; n < list.length; n++) {
    const next = (n ? '; ' : '') + list[n];
    if (out.length + next.length > 49000) break;
    out += next;
  }
  return n < list.length ? out + '; ... and ' + (list.length - n) + ' more (see the PDF)' : out;
}

// [{qty, name}] -> "2 x SM58; 1 x XLR"   [{label, serialNo}] -> "SM58 #1 (S/N 123); ..."
function formatList_(list) {
  if (!Array.isArray(list)) return list || '';
  return list.map(function (o) {
    if (o && o.qty !== undefined) return o.qty + ' x ' + o.name + (o.accounted === false ? ' (missing)' : '');
    if (o && o.label) return o.label + (o.serialNo ? ' (S/N ' + o.serialNo + ')' : '');
    return JSON.stringify(o);
  }).join('; ');
}

function formatMap_(m) {
  if (!m || typeof m !== 'object') return m || '';
  return Object.keys(m).map(function (k) { return k + ': ' + m[k]; }).join('; ');
}

// v7.3.4: the app keeps what changed as one text (changesText); lines from before have a list
function changesOf_(data) {
  if (typeof data.changesText !== 'string') return data.changes;
  try { return JSON.parse(data.changesText); } catch (e) { return data.changesText; }
}
const capText_ = s => String(s).length > 49000 ? String(s).slice(0, 49000) + ' ...' : s;

function formatChanges_(changes) {
  if (!Array.isArray(changes)) return changes || '';
  return changes.map(function (c) { return c.field + ': ' + (c.from || '(blank)') + ' -> ' + (c.to || '(blank)'); }).join('; ');
}

// Stringify, and neutralise anything a spreadsheet would treat as a formula.
function cell_(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') v = JSON.stringify(v);
  v = String(v);
  return /^[=+\-@]/.test(v) && v !== '-' ? "'" + v : v;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ------------------------------------------------------------------ host account: set up / recover
// Sheet menu "Showbase admin" -> "Set up / recover host account…". Creates the host login the first time,
// and afterwards resets its password (e.g. if the host forgot it). Only works for someone who can edit this
// Sheet AND owns / edits the Firebase project - it uses that person's Google credentials, not the app.
// The password is typed into the prompt; it is never stored in this script.
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Showbase admin')
    .addItem('Set up / recover host account…', 'setupOrRecoverHost')
    .addItem('Allow a smaller full backup once', 'allowSmallerBackup')
    .addToUi();
}

function setupOrRecoverHost() {
  const ui = SpreadsheetApp.getUi();
  const email = usernameToEmail_(CFG.HOST_USERNAME);
  const r = ui.prompt('Host account: ' + CFG.HOST_USERNAME,
    'New password for "' + CFG.HOST_USERNAME + '" (at least 8 characters).\nSign-in email behind the scenes: ' + email,
    ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const pw = r.getResponseText();
  if (pw.length < 8) { ui.alert('Use at least 8 characters.'); return; }
  try {
    const msg = hostUpsert_(email, pw);
    ui.alert(msg + '\n\nSign in to the app with:\nUsername: ' + CFG.HOST_USERNAME + '\nPassword: (the one you just typed)');
  } catch (err) {
    ui.alert('Failed: ' + ((err && err.message) || err));
  }
}

function idt_(path, payload) {
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + path,
    { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: ownerAuth_(), payload: JSON.stringify(payload) });
  const body = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() !== 200) {
    throw new Error((body.error && body.error.message) || ('HTTP ' + res.getResponseCode()) +
      '. Is your Google account an Owner/Editor of the Firebase project, and is Email/Password sign-in enabled?');
  }
  return body;
}

function hostUpsert_(email, pw) {
  const found = (idt_('/accounts:lookup', { email: [email] }).users || [])[0];
  let uid, created = false;
  if (found) {
    uid = found.localId;
    idt_('/accounts:update', { localId: uid, password: pw, disableUser: false, emailVerified: true });
  } else {
    uid = idt_('/accounts', { email: email, password: pw, displayName: CFG.HOST_USERNAME, emailVerified: true }).localId;   // no mailbox: mark verified
    created = true;
  }
  // Make sure the app profile exists and is the active primary Admin (written with your Google
  // credentials, which Firestore treats as an admin, so security rules don't apply here).
  const now = new Date().toISOString();
  const s = v => ({ stringValue: v }), b = v => ({ booleanValue: v });
  const arr = list => ({ arrayValue: { values: list.map(s) } });
  // v6.8 (M6): same lists, in the same order, as ROW_COLUMNS / ALL_FIELDS in public/js/perms.js (tests/small_fixes.test.cjs checks).
  const ROW = ['internalAssetNo', 'qty', 'assetNo', 'serialNo', 'code', 'itemSpace', 'itemLocation', 'designation', 'condition',
               'yearOfPurchase', 'remarks', 'drawer', 'software', 'ips'];
  const fields = {
    email: s(email), role: s('Admin'), status: s('active'), isPrimary: b(true), mustChangePassword: b(false), emailVerified: b(true),
    viewCols: arr(ROW), editCols: arr(['category', 'brand', 'model', 'description'].concat(ROW)),
    viewCats: arr([]), editCats: arr([]), passwordChangedAt: s(now), updatedAt: s(now)   // updatedAt: the app's people list picks up changes by it
  };
  if (created) { fields.displayName = s(CFG.HOST_USERNAME); fields.createdAt = s(now); fields.casualId = s(''); fields.perm = { mapValue: { fields: {} } }; }
  const mask = Object.keys(fields).map(function (k) { return 'updateMask.fieldPaths=' + k; }).join('&');
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID +
    '/databases/(default)/documents/users/' + uid + '?' + mask,
    { method: 'patch', contentType: 'application/json', muteHttpExceptions: true,
      headers: ownerAuth_(), payload: JSON.stringify({ fields: fields }) });
  if (res.getResponseCode() !== 200) throw new Error('Login is ready, but the app profile could not be saved: ' + res.getContentText());
  console.log((created ? 'Created' : 'Recovered') + ' host account ' + email);
  return created ? 'Host account created and set as primary Admin.' : 'Host password reset. The account is active and still the primary Admin.';
}

// ------------------------------------------------------------------ optional: nightly full snapshot
// Safety net in case a browser was closed before its queued backups were sent.
// Reads Firestore with YOUR Google account (you must be an Owner/Editor of the Firebase project),
// then rewrites the Inventory tab. Run installNightlySnapshot() once from the editor to schedule it.
// v6.7: it takes the same lock as the app's requests, before it reads anything (both load and save whole tabs:
// without the lock the later save wins and the other's rows are gone).
function nightlySnapshot() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(60000);   // longer than the app's 30 s: nobody is waiting on the nightly
  } catch (err) {
    skipSnapshot_('another backup request held the lock for over a minute', 'nightly');
    throw err;
  }
  try {
    let docs;
    try {
      docs = listInventory_();
    } catch (err) {
      if (!err.snapshotSkipped) throw err;
      skipSnapshot_(err.snapshotSkipped, 'nightly');
      if (err.busy) return;   // stock kept changing: the Sheet keeps its last good copy until the next run
      throw err;              // a failed read: the trigger reports it, as before
    }
    applyItems_(ss, [{ kind: 'asset', op: 'snapshot', rows: docs }]);
    noteSnapshot_(ss, docs.length, 'nightly', docs.twice);
  } finally {
    lock.releaseLock();
  }
}

// The last good snapshot, where the owner sees it: the lastSnapshot property and a NOTE on Inventory A1 (a note,
// not a value, so it is never read as data; loadTable_ / saveTable_ only set values, which leaves notes alone).
// Returned to the app for its "Full backup done" message.
function noteSnapshot_(ss, count, source, twice) {
  const at = new Date();
  const when = sgt_(at);
  const text = when + ' SGT, ' + String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' assets (' + source + ')' +
    (twice ? '. ' + twice + (twice === 1 ? ' asset is' : ' assets are') + ' stored twice in the stock bundles (the newer copy was kept): run Rebuild bundles in Settings' : '');
  PropertiesService.getScriptProperties().setProperty('lastSnapshot', text);
  try {
    const sheet = ss.getSheetByName(TABS.asset.name);
    if (sheet) sheet.getRange(1, 1).setNote('Last full backup: ' + text + '\nThe rows below are rewritten from the database at every full backup.');
  } catch (err) {
    console.error(err);   // the rows are written; a missing note is not worth failing the request for
  }
  return twice ? { count: count, at: at.toISOString(), atSgt: when, twice: twice } : { count: count, at: at.toISOString(), atSgt: when };
}

// A snapshot that wrote nothing, and why (script property lastSnapshotSkipped; lastSnapshot keeps the last good one).
function skipSnapshot_(reason, source) {
  PropertiesService.getScriptProperties().setProperty('lastSnapshotSkipped', sgt_(new Date()) + ' SGT (' + source + '): ' + reason);
}

function installNightlySnapshot() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'nightlySnapshot'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('nightlySnapshot').timeBased().everyDays(1).atHour(3).inTimezone('Asia/Singapore').create();
}

// Whole inventory for a full snapshot, as ONE moment or not at all (v6.7). Call it holding the lock.
// Once an Admin has built the bundles: read invMeta/changes (its seq goes up on every stock save, in the same
// transaction as the bundle writes, see public/js/bundles.js commitTx), read the bundles (about 30 reads for 20,000
// assets, several pages over a few seconds), read invMeta/changes again.
//   - seq moved: a stock save landed in the middle. Read again, up to SNAP_TRIES_ times; if it never settles, throw
//     (err.busy) so nothing is written: a part-old part-new picture would show an asset twice or not at all, and
//     "not at all" moves a live asset to Deleted Inventory.
//   - seq did not move but the bundles are not the ones invMeta/changes lists: they are being rebuilt, or a rebuild
//     was stopped half way. Waiting a few seconds does not mend that, so it throws at once (err.outOfStep).
// Either way err.snapshotSkipped says why, and the next requests are answered from snapHeld_ for a while.
// Before the bundles are built: every asset record (one read each, many pages). That has no seq, so it cannot be
// made one moment; it is still read under the lock.
// Any read that fails throws (err.snapshotSkipped set), so a partial read never reaches applyItems_.
const SNAP_TRIES_ = 3;
const SNAP_PAUSE_MS_ = 2000;
const SNAP_BUSY_ = 'Stock was being changed while the backup ran, so nothing was written. It will try again in a minute.';
const SNAP_STEP_ = 'The stock bundles are out of step, so nothing was written. If Rebuild bundles is running in Settings, wait for it to finish. If not, run it, then press Full backup again.';
function listInventory_() {
  let why = '', seq = 0;
  for (let i = 0; i < SNAP_TRIES_; i++) {
    if (i) Utilities.sleep(SNAP_PAUSE_MS_);
    let rows;
    try {
      const before = metaDoc_();
      if (!before) return listCollection_('inventory');   // bundles not built yet
      const docs = listCollection_('invBundles', 5);       // bundles are big: a few per page
      const after = metaDoc_();
      seq = after ? Number(after.seq) : 0;
      rows = after && Number(after.seq) === Number(before.seq) ? bundleRows_(before, docs) : null;
      if (rows === null) why = 'stock saved during the read (seq ' + before.seq + ' then ' + (after ? after.seq : 'none') + ')';
    } catch (err) {
      err.snapshotSkipped = String((err && err.message) || err).slice(0, 300);
      throw err;
    }
    if (rows && typeof rows !== 'string') return rows;
    if (typeof rows === 'string') {
      const step = new Error(SNAP_STEP_);
      step.outOfStep = true;
      step.snapshotSkipped = rows;
      holdSnap_(SNAP_STEP_, 600, seq);
      throw step;
    }
  }
  const busy = new Error(SNAP_BUSY_);
  busy.busy = true;
  busy.snapshotSkipped = why;
  holdSnap_(SNAP_BUSY_, 60);
  throw busy;
}

// A full backup that could not be taken costs reads at every try (every bundle, up to three times), and an app that
// keeps asking would spend the day's free reads on it: apps before v6.7 ask again every 30 s for as long as they are
// open. So after one that was skipped, a request for another is answered from here without reading the bundles:
//   - stock was changing: for 1 minute;
//   - bundles out of step: for 10 minutes, or until invMeta/changes moves (a rebuild or a stock save; 1 read to see).
// Returns the message to answer with, or '' when a full backup may be tried. The nightly snapshot does not ask.
function snapHeld_() {
  try {
    const cache = CacheService.getScriptCache();
    const v = JSON.parse(cache.get('snapHold') || 'null');
    if (!v || !v.msg) return '';
    if (v.seq === undefined) return v.msg;
    const meta = metaDoc_();
    if (meta && Number(meta.seq) === Number(v.seq)) return v.msg;
    cache.remove('snapHold');
    return '';
  } catch (e) {
    return '';   // no cache, or the look failed: just try the backup
  }
}
function holdSnap_(msg, seconds, seq) {
  try { CacheService.getScriptCache().put('snapHold', JSON.stringify(seq === undefined ? { msg: msg } : { msg: msg, seq: seq }), seconds); } catch (e) { /* no cache: nothing is held */ }
}

// invMeta/changes as a plain object, or null when the bundles have not been built.
function metaDoc_() {
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID +
    '/databases/(default)/documents/invMeta/changes', { headers: ownerAuth_(), muteHttpExceptions: true });
  if (res.getResponseCode() === 404) return null;
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const fields = JSON.parse(res.getContentText()).fields || {};
  const o = {};
  Object.keys(fields).forEach(function (k) { o[k] = fromValue_(fields[k]); });
  return o;
}

// The assets in the bundles invMeta/changes lists (as the app reads them; a bundle left over from a stopped rebuild
// is not listed and is left out), or a string saying why the bundles are out of step with it:
//   - a listed bundle is missing, or its version v is not the one listed (every save writes both in one
//     transaction; a rebuild writes the bundles first and invMeta/changes last, so mid-rebuild they differ).
// An asset id found in two bundles is NOT a reason to stop: with seq and the versions in step no save landed in the
// middle, so it is how the stock is stored (an old slip in the app's own bookkeeping when an asset changed
// category). The copy saved last (updatedAt) is kept, and the count goes on the snapshot's note so the owner can
// run Rebuild bundles. The per-bundle counts n are NOT used: they can drift.
function bundleRows_(meta, docs) {
  const listed = meta.bundles || {};
  const byId = {};
  docs.forEach(function (b) { byId[b.id] = b; });
  const out = [], at = Object.create(null);
  let twice = 0;
  const bids = Object.keys(listed).sort();
  for (let i = 0; i < bids.length; i++) {
    const bid = bids[i], b = byId[bid];
    if (!b) return 'bundle ' + bid + ' is listed in invMeta/changes but missing';
    if (Number(b.v) !== Number(listed[bid] && listed[bid].v)) return 'bundle ' + bid + ' is out of step with invMeta/changes (being rebuilt, or a rebuild was stopped)';
    const ids = Object.keys(b.items || {});
    for (let j = 0; j < ids.length; j++) {
      const id = ids[j];
      const row = { id: id };
      Object.keys(b.items[id]).forEach(function (k) { row[k] = b.items[id][k]; });
      if (at[id] !== undefined) {
        twice++;
        if (String(row.updatedAt || '') > String(out[at[id]].updatedAt || '')) out[at[id]] = row;
        continue;
      }
      at[id] = out.length;
      out.push(row);
    }
  }
  out.twice = twice;
  return out;
}

function listCollection_(col, pageSize) {
  const base = 'https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID +
               '/databases/(default)/documents/' + col + '?pageSize=' + (pageSize || 300);
  const out = [];
  let pageToken = '';
  do {
    const res = UrlFetchApp.fetch(base + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''),
      { headers: ownerAuth_(), muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw dbFailed_(res);
    const body = JSON.parse(res.getContentText());
    (body.documents || []).forEach(function (d) {
      const obj = { id: d.name.split('/').pop() };
      Object.keys(d.fields || {}).forEach(function (k) { obj[k] = fromValue_(d.fields[k]); });
      out.push(obj);
    });
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return out;
}

function fromValue_(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return '';
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue_);
  if ('mapValue' in v) {
    const o = {};
    Object.keys(v.mapValue.fields || {}).forEach(function (k) { o[k] = fromValue_(v.mapValue.fields[k]); });
    return o;
  }
  return '';
}
