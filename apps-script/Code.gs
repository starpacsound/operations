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
const RELEASE = '7.3.7';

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
  // when the last backup of everything was finished (only the time): Settings > Release check in the app warns when it is old
  // and that the last try did not make a good copy (no details: anybody who knows the address can ask this)
  let full = '', bad = false;
  try { full = JSON.parse(props_().getProperty('fullLast') || '{}').at || ''; bad = !!props_().getProperty('fullFailed'); } catch (e) { console.error(e); }
  return json_(Object.assign({ ok: true, service: 'showbase-sheets-backup', release: CFG.FIREBASE_API_KEY === 'YOUR-OWN-KEY-STAYS-IN-GOOGLE' ? 'no settings' : RELEASE, full: full }, bad ? { fullFailed: true } : {}));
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
    const sent = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    askedTooOften_(user.uid, user.role, sent.length);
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
const ASK_MAX_ = 90, MEMBER_RECORDS_ = 1500;      // the second: records a Member may have read in six hours (each is one database read)
function askedTooOften_(uid, role, records) {
  try {
    const cache = CacheService.getScriptCache(), key = 'ask_' + uid + '_' + Math.floor(Date.now() / 600000), n = (+cache.get(key) || 0) + 1;
    cache.put(key, String(n), 700);
    let much = n > ASK_MAX_;
    if (!much && role === 'Member') {
      const six = 'rec_' + uid + '_' + Math.floor(Date.now() / 21600000), k = (+cache.get(six) || 0) + records;
      much = k > MEMBER_RECORDS_;
      if (!much) cache.put(six, String(k), 21600);
    }
    if (much) { const e = new Error('Too many backup requests in a short time. It will try again later.'); e.tooMany = true; throw e; }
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
  if (v.length > 49900) v = v.slice(0, 49900) + ' ...';      // a longer text would make the whole write fail (capCell_'s "and N more" still fits)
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
    .addSeparator()
    .addItem('Backup of everything: set up', 'setUpFullBackup')
    .addItem('Backup of everything: how is it?', 'fullBackupStatus')
    .addItem('Forget the backup folder', 'forgetFullFolder')
    .addItem('Restore from a backup…', 'restoreFromBackup')
    .addItem('Continue a restore', 'continueRestore')
    .addItem('Forget an unfinished restore', 'forgetRestore')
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
  // there is one Primary Admin: whoever else held the mark (after "change primary admin" in a restore) stays an Admin without it
  for (let left = 5, other = primaryNow_(uid); other.id && left; other = primaryNow_(uid), left--) {
    const off = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + '/users/' + other.id + '?updateMask.fieldPaths=isPrimary&updateMask.fieldPaths=updatedAt',
      { method: 'patch', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(), payload: JSON.stringify({ fields: { isPrimary: b(false), updatedAt: s(now) } }) });
    if (off.getResponseCode() !== 200) throw new Error('The host account is ready, but ' + other.name + ' still has the Primary Admin mark too: ' + off.getContentText());
  }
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

// ------------------------------------------------------------------ backup of everything (v7.3.5)
// Every night the database itself is copied to a private folder in YOUR Google Drive, exactly as stored (types included), so it can be put
// back. The Sheet above is for reading; this is for recovery. Nothing here is reachable from the app or its address: only from the Sheet's own
// menu "Showbase admin" and the nightly timer, with your Google account.
//   daily     what changed since the last copy, the whole stock, the settings and the open counting rounds
//   weekly    everything there is; monthly: the first of those in a calendar month, kept longer
//   Log       every activity log line once, kept for good
// Each copy is one moment of the database (Firestore's readTime). A copy counts once its manifest is written, after its files were read
// back and counted, and once the stock is whole: every group the app's list names is there in the listed version, and together they hold as many
// different assets as the database has. Otherwise the copy is thrown away, the last good one stays, and Release check in the app warns.
// Not copied: NOT_COPIED_ below.
const FULL_ = { FOLDER: 'Showbase backups (private)', SECS: 240, READS: 15000, PAGE: 300, PART: 4000000, DAYS: 35, WEEKS: 63, MONTHS: 400, WRITES: 12000, NIGHT: 3000, PLAN: 50000, APP: 30000 };
// READS and WRITES: what this script may use in one day of the free plan (WRITES together with the app's imports). NIGHT: reads a restore leaves for that night's copy. PLAN: the free plan's
// reads a day; APP: what is kept of them for everybody's ordinary work.
const COPIED_ = 'People and their ticks, sign-in accounts (without passwords), shows, free days, bookings, reminders, gear lists, loans, fault and check reports, Inventory Check rounds, the whole stock, settings (published months, venues, kits, crew roles, venue cards) and the Activity Log.';
const NOT_COPIED_ = 'Passwords, the phones\' addresses for notifications, alerts (such as "withdrew" messages), the guide files in Google Drive (PDFs), and the tabs of your Google Sheets.';
// by: the field that says when a record was saved last. slack: hours looked back again (a phone's own clock can be wrong; the database's can't).
const ALL_ = [
  { col: 'settings', group: 'settings', whole: true }, { col: 'crewRoles', group: 'settings', whole: true }, { col: 'venueCards', group: 'settings', whole: true },
  { col: 'users', group: 'people', whole: true },
  { col: 'invMeta', group: '', whole: true }, { col: 'invBundles', group: 'stock', whole: true, page: 5 },
  { col: 'jobs', group: 'roster', by: 'updatedAt', slack: 26 }, { col: 'avail', group: 'roster', by: 'updatedAt', slack: 26 },
  { col: 'bookings', group: 'roster', by: 'chg', time: true, slack: 1 },
  { col: 'shows', group: 'gear', by: 'chg', time: true, slack: 1 }, { col: 'loans', group: 'loans', by: 'chg', time: true, slack: 1 },
  { col: 'maintenance', group: 'faults', by: 'chg', time: true, slack: 1 }, { col: 'discrepancies', group: 'faults', by: 'chg', time: true, slack: 1 },
  { col: 'reminders', group: 'roster', by: 'chg', time: true, slack: 1 },
  { col: 'audits', group: 'rounds', by: 'startedAt', slack: 26 }, { col: 'audits', group: 'rounds', by: 'closedAt', slack: 26, daily: true },
  { col: 'auditLines', group: 'rounds', whole: true, page: 50 }, { col: 'checkTicks', group: 'rounds', whole: true, page: 50 },
  { col: 'logins', group: 'logins', whole: true }, { col: 'logs', group: 'log', by: 'at', slack: 48 }
];
const GROUPS_ = { people: 'People and what they may do', roster: 'Shows, free days and bookings', settings: 'Settings, venues, kits', gear: 'Gear lists (Show Sign-Out)', loans: 'Equipment loans',
  faults: 'Fault reports and check reports', rounds: 'Inventory Check rounds', stock: 'Stock (every asset)', logins: 'Sign-in accounts that are missing', log: 'Activity log' };
const props_ = () => PropertiesService.getScriptProperties();
const FULL_NAME_ = /^(\d{4}-\d{2}-\d{2}) (\d{4}) (daily|weekly|monthly)$/;
const DB_ = () => 'projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents';

// Menu. Run once after pasting this version: Google asks to allow the script to keep files in your Drive.
function setUpFullBackup() {
  fullRoot_();
  ScriptApp.getProjectTriggers().filter(function (t) { return ['nightlyFullBackup', 'continueFullBackup'].indexOf(t.getHandlerFunction()) >= 0; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('nightlyFullBackup').timeBased().everyDays(1).atHour(2).inTimezone('Asia/Singapore').create();
  const s = runFull_();
  say_((s.done ? 'The nightly backup of everything is on (between 2 and 3 AM, Singapore time), and the first copy is made:\n\n' + countText_(s.n)
    : s.why === 'reads' ? 'The nightly backup of everything is on. The first copy is large and has used its share of today\'s free reads, so it goes on tonight.'
    : s.why === 'busy' ? 'The nightly backup of everything is on. A copy is being made right now.'
    : 'The nightly backup of everything is on. The first copy is large, so it goes on by itself in the background. Look again in 15 minutes with Showbase admin > "Backup of everything: how is it?".') + editors_());
}
function nightlyFullBackup() { runFull_(); }
function continueFullBackup() {
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'continueFullBackup'; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  if (props_().getProperty('fullRun')) runFull_();
}
function say_(text) { try { SpreadsheetApp.getUi().alert(text); } catch (e) { console.log(text); } }      // from the editor there is no window
const num_ = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function countText_(n) { return Object.keys(n).map(function (k) { return '  ' + k + ': ' + num_(n[k]); }).join('\n'); }

function fullRoot_() {
  const id = props_().getProperty('fullFolder');
  if (id) {
    // Only a folder that is really in the bin is replaced. Drive not answering for a moment, or someone else than you opening this menu, is not a reason.
    for (let i = 0; ; i++) {
      try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; break; }
      catch (e) {
        if (i < 2) { Utilities.sleep(3000); continue; }
        throw new Error('The backup folder in Google Drive could not be opened. Only the Google account that set the backup up can use this. If the folder was deleted for good, choose "Forget the backup folder" and set the backup up again. (' + ((e && e.message) || e) + ')');
      }
    }
  }
  const f = DriveApp.createFolder(FULL_.FOLDER);
  props_().deleteProperty('fullLogs'); props_().deleteProperty('fullRun');       // a new folder starts with everything, the whole log too
  props_().setProperty('fullFolder', f.getId());
  return f;
}
function forgetFullFolder() { ['fullFolder', 'fullLogs', 'fullRun', 'fullLast', 'fullFailed'].forEach(function (k) { props_().deleteProperty(k); }); say_('Forgotten. Now choose "Backup of everything: set up". Files that are still in Drive stay there.'); }
function sub_(root, name) { const it = root.getFoldersByName(name); return it.hasNext() ? it.next() : root.createFolder(name); }
// The finished copies, newest first: [{ name, day, kind, folder, m }]. m is the manifest; without one a copy is not finished.
function copies_() {
  const out = [], it = fullRoot_().getFolders();
  while (it.hasNext()) {
    const f = it.next(), p = FULL_NAME_.exec(f.getName());
    if (!p) continue;
    const mf = f.getFilesByName('manifest.json');
    out.push({ name: f.getName(), day: p[1], kind: p[3], folder: f, m: mf.hasNext() ? JSON.parse(mf.next().getBlob().getDataAsString()) : null });
  }
  return out.sort(function (a, b) { return a.name < b.name ? 1 : -1; });
}
const dayAge_ = day => Math.round((Date.parse(sgDay_()) - Date.parse(day)) / 86400000);
const sgDay_ = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

function startFull_() {
  const have = copies_().filter(function (c) { return c.m; }), full = have.filter(function (c) { return c.kind !== 'daily'; })[0], day = sgDay_();
  const kind = !have.some(function (c) { return c.kind === 'monthly' && c.day.slice(0, 7) === day.slice(0, 7); }) ? 'monthly' : dayAge_(full.day) >= 7 ? 'weekly' : 'daily';
  const name = day + ' ' + new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16).replace(':', '') + ' ' + kind;
  return { name: name, kind: kind, folder: fullRoot_().createFolder(name).getId(), began: new Date().toISOString(), since: have[0] ? have[0].m.began : '', step: 0, after: null, part: 0, n: {}, files: [], reads: 0 };
}

// Goes on where it stopped: Google ends a script after six minutes, and a night's reads are limited so the app always has enough.
function runFull_() {
  const lock = LockService.getDocumentLock();               // not the lock the app's own backup uses: that one is never kept waiting
  if (!lock) throw new Error('This script does not belong to a Sheet, so the backup of everything cannot run here.');
  if (!lock.tryLock(1000)) return { done: false, why: 'busy' };
  const t0 = Date.now();
  try {
    let s = JSON.parse(props_().getProperty('fullRun') || 'null');
    if (s) { try { if (DriveApp.getFolderById(s.folder).isTrashed()) s = null; } catch (e) { s = null; } }
    if (s && Date.now() - Date.parse(s.began) > 10 * 86400000) s = null;        // ten nights (150,000 records) and not finished: from the start
    if (!s) s = startFull_();
    const today = new Date(Date.now() - 8 * 3600000).toISOString().slice(0, 10);      // the free plan's day turns at about 4 PM Singapore time
    if (s.readDay !== today) { s.readDay = today; s.reads = 0; }
    const used = dayUse_().r;                                        // what a restore's comparison took of today's share
    let told = s.reads;
    if (s.reads + used >= FULL_.READS) return { done: false, why: 'reads' };
    if (!s.at || Date.now() - Date.parse(s.at) > 45 * 60000) {      // one moment for the whole copy; the database refuses one that is older than an hour
      if (s.at) s.moved = true;                                      // a copy made over several nights is not from one moment, and says so
      s.at = new Date(Date.now() - 5000).toISOString();
      const m = ALL_.findIndex(function (a) { return a.col === 'invMeta'; });
      // the stock groups and the list that names them have to be from one moment: both again
      if (ALL_[s.step] && ALL_[s.step].col === 'invBundles') { s.step = m; s.after = null; s.files = s.files.filter(function (f) { return !/^inv(Meta|Bundles)-/.test(f[0]); }); delete s.n.invMeta; delete s.n.invBundles; }
    }
    const out = DriveApp.getFolderById(s.folder), logs = sub_(fullRoot_(), 'Log');
    let why = '';
    while (s.step < ALL_.length && !why) {
      const a = ALL_[s.step];
      if (a.daily && s.kind !== 'daily') { s.step++; continue; }
      const rows = [];
      let size = 0, end = false;
      while (!end && !why && size < FULL_.PART) {
        const got = a.col === 'logins' ? loginsPage_(s) : docsPage_(s, a);
        got.rows.forEach(function (r) { const line = JSON.stringify(r); size += line.length; rows.push(line); });
        s.after = got.after; end = !got.after;
        if (Date.now() - t0 > FULL_.SECS * 1000) why = 'time'; else if (s.reads + used >= FULL_.READS) why = 'reads';
      }
      if (rows.length) {
        const file = a.col + '-' + (++s.part) + '.json.gz';
        const to = a.col === 'logs' ? logs : out, called = a.col === 'logs' ? s.name + ' ' + file : file, twin = to.getFilesByName(called);
        while (twin.hasNext()) twin.next().setTrashed(true);        // written just before an earlier try was cut off
        to.createFile(Utilities.gzip(Utilities.newBlob(rows.join('\n'), 'application/json', file), called));
        if (a.col !== 'logs') s.files.push([file, rows.length]);
        s.n[a.col] = (s.n[a.col] || 0) + rows.length;
        if (a.col === 'logs') s.logAt = fromValue_(JSON.parse(rows[rows.length - 1]).fields.at);
      }
      if (end && a.col === 'invBundles') { s.assets = countAssets_(s); s.reads += Math.ceil(s.assets / 1000) + 1; }      // at the same moment as the groups
      if (end) { s.step++; s.after = null; if (a.col === 'logs') s.logEnd = true; }
      // so many log lines that they fill a night (the first time): the copy itself is finished, the log goes on tomorrow from there
      else if (a.col === 'logs' && why === 'reads') { s.step++; s.after = null; }
      props_().setProperty('fullRun', JSON.stringify(s));
      use_({ b: s.reads - told }); told = s.reads;
    }
    if (s.step < ALL_.length) {
      if (why === 'time') ScriptApp.newTrigger('continueFullBackup').timeBased().after(60000).create();
      return { done: false, why: why };
    }
    if (Date.now() - t0 > FULL_.SECS * 500) { ScriptApp.newTrigger('continueFullBackup').timeBased().after(60000).create(); return { done: false, why: 'time' }; }     // the last part gets a run of its own
    // Something wrong with the finished copy: it is thrown away and the next night starts a new one.
    const bad = function (text) { props_().deleteProperty('fullRun'); return new Error(text); };
    const meta = s.files.filter(function (f) { return f[0].indexOf('invMeta-') === 0; })[0], use = meta ? readFile_(out, meta[0]).filter(function (r) { return r.name === 'invMeta/changes'; })[0] : null;
    if (use && use.fields.bundles && Object.keys(fromValue_(use.fields.bundles)).length && !(s.n.invBundles > 0)) throw bad('The database has no stock groups. In the app: Settings > Rebuild inventory bundles.');
    if (!(s.n.invBundles > 0) && s.assets > 0) throw bad('There are assets, but no stock groups to copy them from. In the app: Settings > Rebuild inventory bundles.');
    const restored = props_().getProperty('stockRestored');
    if (restored) {
      const b = docNow_('work/rebuild');
      // a finished rebuild other than the one (finished or running) that was noted when the assets were put back. No clocks: a phone's can be wrong.
      if (!(b && b.v.done === true && b.v.id && b.v.id !== restored)) throw bad('Assets were restored from a backup and the stock groups have not been rebuilt since, so this copy was not kept. The last good copy stays. In the app: Settings > Rebuild inventory bundles.');
      props_().deleteProperty('stockRestored');
    }
    const groups = {}, assets = {};
    s.files.forEach(function (f) {                            // read back what was written: a file that can't be opened or is short is no backup
      const rows = readFile_(out, f[0]);
      if (rows.length !== f[1]) throw bad('The backup file ' + f[0] + ' holds ' + rows.length + ' records instead of ' + f[1] + '.');
      if (f[0].indexOf('invBundles-') === 0) rows.forEach(function (r) { groups[r.name.split('/')[1]] = r.fields; });
    });
    // The stock is whole: every group on the app's list, in the version it names, and as many different assets as the database has.
    const listed = use && use.fields.bundles ? fromValue_(use.fields.bundles) : {}, names = Object.keys(listed);
    const lost = names.filter(function (b) { return !groups[b]; }), old = names.filter(function (b) { return groups[b] && Number(fromValue_(groups[b].v || { integerValue: '0' })) !== Number(listed[b] && listed[b].v || 0); });
    names.forEach(function (b) { if (groups[b]) Object.keys(groups[b].items && groups[b].items.mapValue.fields || {}).forEach(function (id) { assets[id] = 1; }); });
    const have = Object.keys(assets).length;
    if (lost.length || old.length || have !== s.assets) throw bad('The stock is not complete, so this copy was not kept: ' + num_(names.length - lost.length) + ' of ' + num_(names.length) + ' stock groups' +
      (old.length ? ' (' + num_(old.length) + ' in an old version)' : '') + ', ' + num_(have) + ' of ' + num_(s.assets) + ' assets. The last good copy stays. In the app: Settings > Rebuild inventory bundles, then "Backup of everything: set up" to copy again.');
    out.createFile('manifest.json', JSON.stringify({ v: 1, kind: s.kind, began: s.began, moment: s.loose || s.moved ? '' : s.at, since: s.kind === 'daily' ? s.since : '', n: s.n, assets: s.assets, files: s.files, ended: new Date().toISOString() }), 'application/json');
    if (s.logEnd || s.logAt) props_().setProperty('fullLogs', JSON.stringify(s.logEnd ? { at: s.began, end: true } : { at: s.logAt, end: false }));
    props_().setProperty('fullLast', JSON.stringify({ at: new Date().toISOString(), name: s.name, n: s.n, assets: s.assets }));
    props_().deleteProperty('fullRun'); props_().deleteProperty('fullFailed');
    tidyFull_();
    return { done: true, n: s.n, name: s.name };
  } catch (err) {
    props_().setProperty('fullFailed', sgt_(new Date()) + ' SGT: ' + String((err && err.message) || err).slice(0, 300));
    throw err;                                                // Google emails you that the timer failed; the next night goes on from the last saved step
  } finally {
    lock.releaseLock();
  }
}

// How many asset records there are, counted by the database (1 read per 1,000), at the moment of this copy.
function countAssets_(s) {
  const q = { structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: 'inventory' }] }, aggregations: [{ alias: 'n', count: {} }] } };
  if (!s.loose) q.readTime = s.at;
  const ask = function () { return UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':runAggregationQuery', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(), payload: JSON.stringify(q) }); };
  let res = ask();
  if (res.getResponseCode() === 400 && q.readTime) { delete q.readTime; res = ask(); if (res.getResponseCode() === 200) s.loose = true; }      // the same fall-back as docsPage_
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const hit = JSON.parse(res.getContentText()).filter(function (x) { return x.result; })[0];
  if (!hit) throw new Error('The database did not say how many assets there are.');
  return Number(fromValue_(hit.result.aggregateFields.n));
}
// What this script used of the free plan's day (it turns at about 4 PM Singapore time): b = reads of the nightly copy, r = reads of a restore.
function dayUse_() {
  const day = new Date(Date.now() - 8 * 3600000).toISOString().slice(0, 10), u = JSON.parse(props_().getProperty('dayUse') || 'null');
  return u && u.day === day ? u : { day: day, b: 0, r: 0 };
}
function use_(more) { const u = dayUse_(); u.b += more.b || 0; u.r += more.r || 0; props_().setProperty('dayUse', JSON.stringify(u)); }
// One page of a collection as stored: { rows: [{ name: "col/id", fields }], after }. after = where the next page starts, null at the end.
function docsPage_(s, a) {
  const q = { from: [{ collectionId: a.col }], limit: a.page || FULL_.PAGE }, where = function (field, op, value) { q.where = { fieldFilter: { field: { fieldPath: field }, op: op, value: value } }; }, by = [];
  let since = s.since, from = '';
  if (a.col === 'logs') { const l = JSON.parse(props_().getProperty('fullLogs') || 'null'); since = !l ? '' : l.end ? l.at : ''; from = l && !l.end ? l.at : ''; }
  else if (s.kind !== 'daily') since = '';
  if (from) { where('at', 'GREATER_THAN_OR_EQUAL', { stringValue: from }); by.push('at'); }
  else if (a.col === 'logs' && !since) by.push('at');
  else if (a.by && since) {
    const t = new Date(Date.parse(since) - a.slack * 3600000).toISOString();
    where(a.by, 'GREATER_THAN', a.time ? { timestampValue: t } : { stringValue: t }); by.push(a.by);
  }
  q.orderBy = by.concat(['__name__']).map(function (f) { return { field: { fieldPath: f }, direction: 'ASCENDING' }; });
  if (s.after) q.startAt = { values: s.after, before: false };
  const ask = function (time) {
    return UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':runQuery', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
      payload: JSON.stringify(time ? { structuredQuery: q, readTime: time } : { structuredQuery: q }) });
  };
  let res = ask(s.loose ? '' : s.at);
  if (res.getResponseCode() === 400 && !s.loose) { const again = ask(''); if (again.getResponseCode() === 200) { console.warn('No single moment: ' + res.getContentText().slice(0, 300)); s.loose = true; res = again; } }   // better a copy taken over a few minutes than none
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const got = JSON.parse(res.getContentText());
  if (got.some(function (x) { return x.error; })) throw new Error('The database stopped in the middle of its answer (' + a.col + ').');       // never taken for the end of the list
  const docs = got.filter(function (x) { return x.document; }).map(function (x) { return x.document; }), last = docs[docs.length - 1];
  s.reads += Math.max(1, docs.length);
  return { rows: docs.map(function (d) { return { name: d.name.split('/documents/')[1], fields: d.fields || {} }; }),
    after: docs.length < q.limit ? null : by.map(function (f) { return last.fields[f]; }).concat([{ referenceValue: last.name }]) };
}
// Who can sign in: number, address, confirmed, switched off. Never a password or anything made from one.
function loginsPage_(s) {
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/accounts:batchGet?maxResults=500' + (s.after ? '&nextPageToken=' + encodeURIComponent(s.after) : ''),
    { headers: ownerAuth_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('The list of sign-in accounts could not be read (' + res.getResponseCode() + ')');
  const o = JSON.parse(res.getContentText()), us = o.users || [];
  return { rows: us.map(function (u) { return { uid: u.localId, email: u.email || '', verified: !!u.emailVerified, disabled: !!u.disabled, name: u.displayName || '' }; }), after: us.length && o.nextPageToken ? o.nextPageToken : null };
}
function readFile_(folder, name) {
  const it = folder.getFilesByName(name);
  if (!it.hasNext()) throw new Error('The backup file ' + name + ' is missing.');
  return Utilities.ungzip(it.next().getBlob().setContentType('application/x-gzip')).getDataAsString('UTF-8').split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); });
}
// Old copies go to Drive's bin (Google empties it after 30 days). The newest full copy always stays.
function tidyFull_() {
  let full = false, young = false;      // young: a newer daily copy of the same full one is still kept, and it needs this one
  copies_().forEach(function (c) {
    const old = dayAge_(c.day), keep = !c.m ? old < 11 : c.kind === 'daily' ? young || old <= FULL_.DAYS : !full || old <= (c.kind === 'monthly' ? FULL_.MONTHS : FULL_.WEEKS);
    if (c.m && c.kind !== 'daily') full = true;
    if (c.m) young = c.kind === 'daily' && keep;
    if (!keep) c.folder.setTrashed(true);
  });
}
function fullBackupStatus() {
  const last = JSON.parse(props_().getProperty('fullLast') || 'null'), on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'nightlyFullBackup'; }), bad = props_().getProperty('fullFailed');
  say_((bad ? 'WARNING: the last try did NOT make a good copy (' + bad + ')\n' + (last ? 'The copy below is the last good one and was not touched.' : '') + '\n\n' : '') + (on ? 'The nightly backup of everything is ON.' : 'The nightly backup of everything is OFF. Choose "Backup of everything: set up".') + '\n\n' +
    (last ? 'Last copy: ' + sgt_(last.at) + ' SGT (' + last.name + ')\n' + countText_(last.n) : 'No copy has been finished yet.') +
    (props_().getProperty('fullRun') ? '\n\nA copy is being made right now, or goes on tonight.' : '')  +
    '\n\nIn the copy: ' + COPIED_ + '\n\nNOT in the copy: ' + NOT_COPIED_ + '\n\nFolder in your Google Drive: ' + FULL_.FOLDER + '. Do not share it: it holds everybody\'s details.' + editors_());
}
// Whoever may edit this Sheet may edit this script, and the nightly timers run it with the owner's Google rights.
function editors_() {
  const text = '\n\nKeep yourself the only Editor of this Sheet (Share: everybody else Viewer). An Editor can change this script, and it runs with your Google rights.';
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet(), owner = ss.getOwner(), others = ss.getEditors().filter(function (u) { return !owner || u.getEmail() !== owner.getEmail(); });
    return others.length ? '\n\nWARNING: ' + others.length + ' other ' + (others.length === 1 ? 'person can' : 'people can') + ' edit this Sheet.' + text : text;
  } catch (e) { return text; }
}

// ------------------------------------------------------------------ putting it back
// From the menu only. First it says what it would cost, from the files alone; only after COMPARE does it read the database, and it says what it would
// do; nothing is written before you type RESTORE. By default only records that are missing come back. Records it would replace are copied to Drive
// first ("before restore ..."). A comparison or a restore that is too large for one day goes on the next: "Continue a restore".
// The records of one copy: the full copy before it and the daily ones after it, the newest version of each.
function recordsAt_(name, groups) {
  const all = copies_().filter(function (c) { return c.m && c.name <= name; }), at = all.findIndex(function (c) { return c.kind !== 'daily'; });
  if (at < 0) throw new Error('There is no full copy from before ' + name + '.');
  const chain = all.slice(0, at + 1).reverse();
  // A daily copy holds what changed since the copy before it: that one has to be here too.
  if (chain.some(function (c) { return c.kind === 'daily' && c.m.since && !chain.some(function (p) { return p.m.began === c.m.since; }); }))
    throw new Error('A daily copy between the last full copy and ' + name + ' is missing, so it would leave changes out. Choose the weekly or monthly copy from before it, or a later full one.');
  const byCol = {}, out = {};
  ALL_.forEach(function (a) { if (groups.indexOf(a.group) >= 0) byCol[a.col] = a; });
  let listed = null;                                          // the stock groups in use, by the newest of these copies
  chain.forEach(function (c) {
    // copied as a whole list every night: what is not in the newer list was removed since
    if (c.kind === 'daily') Object.keys(out).forEach(function (k) { if (byCol[k.split('/')[0]].whole) delete out[k]; });
    c.m.files.forEach(function (f) {
      const col = f[0].split('-')[0], a = byCol[col];
      if (!a && !(col === 'invMeta' && byCol.invBundles)) return;
      const rows = readFile_(c.folder, f[0]);
      if (rows.length !== f[1]) throw new Error('The file ' + f[0] + ' of ' + c.name + ' is damaged.');
      if (col === 'invMeta') { rows.forEach(function (r) { if (r.name === 'invMeta/changes' && r.fields.bundles) listed = fromValue_(r.fields.bundles); }); return; }
      rows.forEach(function (r) {
        if (col === 'logins') { out['logins/' + r.uid] = r; return; }
        out[r.name] = r.fields;
      });
    });
  });
  if (byCol.logs) { const it = sub_(fullRoot_(), 'Log').getFiles(); while (it.hasNext()) { const f = it.next(); if (f.getName().slice(0, name.length) > name) continue; Utilities.ungzip(f.getBlob().setContentType('application/x-gzip')).getDataAsString('UTF-8').split('\n').filter(Boolean).forEach(function (l) { const r = JSON.parse(l); out[r.name] = r.fields; }); } }
  if (listed && Object.keys(listed).some(function (b) { return !out['invBundles/' + b]; })) listed = null;       // the list and the groups don't belong together: rather an old asset too many than stock left out
  // stock is kept in the app's groups of assets: one record per asset again
  Object.keys(out).forEach(function (k) {
    if (k.indexOf('invBundles/') !== 0) return;
    const items = out[k].items && out[k].items.mapValue.fields || {};
    delete out[k];
    if (listed && !(k.split('/')[1] in listed)) return;       // left over from a stopped rebuild: not in use
    Object.keys(items).forEach(function (id) {
      const f = items[id].mapValue.fields || {}, was = out['inventory/' + id];
      if (!was || String(fromValue_(f.updatedAt || { stringValue: '' })) > String(fromValue_(was.updatedAt || { stringValue: '' }))) out['inventory/' + id] = f;
    });
  });
  return out;
}
const flat_ = v => v && typeof v === 'object' && !Array.isArray(v) ? '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + flat_(v[k]); }).join() + '}' : Array.isArray(v) ? '[' + v.map(flat_).join() + ']' : JSON.stringify(v);
const sameDoc_ = function (a, b) { const x = Object.assign({}, a), y = Object.assign({}, b); delete x.chg; delete y.chg; return flat_(x) === flat_(y); };
function readNow_(paths) {
  const out = {};
  for (let i = 0; i < paths.length; i += FULL_.PAGE) {
    const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':batchGet', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
      payload: JSON.stringify({ documents: paths.slice(i, i + FULL_.PAGE).map(function (p) { return DB_() + '/' + p; }) }) });
    if (res.getResponseCode() !== 200) throw dbFailed_(res);
    const got = JSON.parse(res.getContentText());
    if (got.some(function (x) { return x.error; }) || got.filter(function (x) { return x.found || x.missing; }).length < Math.min(FULL_.PAGE, paths.length - i)) throw new Error('The database stopped in the middle of its answer. Nothing was changed; try again.');
    got.forEach(function (x) { if (x.found) out[x.found.name.split('/documents/')[1]] = { t: x.found.updateTime, f: x.found.fields || {} }; });
    use_({ r: Math.min(FULL_.PAGE, paths.length - i) });
  }
  return out;
}
function loginsNow_() { const out = {}, s = { after: null }; do { const g = loginsPage_(s); g.rows.forEach(function (r) { out[r.uid] = r; }); s.after = g.after; } while (s.after); return out; }

// ---- what today still allows. The app keeps its own count of the day's imports and rebuilds in the database; a restore reads it and adds itself.
function docNow_(path) {                                      // one record, or null
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + '/' + path, { headers: ownerAuth_(), muteHttpExceptions: true });
  if (res.getResponseCode() === 404) return null;
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const d = JSON.parse(res.getContentText());
  return { t: d.updateTime, v: fromValue_({ mapValue: { fields: d.fields || {} } }) };
}
function resetAt_() {                                         // when the free plan's day ends, written the way the app writes it (midnight in California)
  const z = /^([+-])(\d\d)(\d\d)$/.exec(Utilities.formatDate(new Date(), 'America/Los_Angeles', 'Z')), off = z ? (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]) * 60000 : -8 * 3600000;
  return new Date((Math.floor((Date.now() + off) / 86400000) + 1) * 86400000 - off).toISOString();
}
const today_ = until => Date.parse(until || '') > Date.now();
// Reads left today for a comparison: this script's own share less what the nightly copy needs, and never the reads kept for people's ordinary work.
// A rebuild of the stock groups today has read every asset once.
function readsLeft_() {
  const u = dayUse_(), b = docNow_('work/rebuild'), last = JSON.parse(props_().getProperty('fullLast') || '{}'), built = b && b.v.done === true && today_(b.v.day) ? last.assets || 20000 : 0;
  return { n: Math.max(0, Math.min(FULL_.READS - FULL_.NIGHT - u.b - u.r, FULL_.PLAN - FULL_.APP - built - u.b - u.r)), built: built };
}
// Writes for a restore: one allowance a day, shared with the app's imports (the record work/imports).
function writesLeft_() { const d = docNow_('work/imports'); return Math.max(0, FULL_.WRITES - (d && today_(d.v.until) ? Number(d.v.n) || 0 : 0)); }
function takeWrites_(want) {                                  // answers how many may be written now; want < 0 gives back
  for (let i = 0; i < 5; i++) {
    const d = docNow_('work/imports'), on = d && today_(d.v.until), used = on ? Number(d.v.n) || 0 : 0, take = want < 0 ? want : Math.min(want, Math.max(0, FULL_.WRITES - used));
    if (!take) return 0;
    const f = { until: { stringValue: on ? d.v.until : resetAt_() }, n: { integerValue: String(Math.max(0, used + take)) }, by: { stringValue: 'owner (backup script)' }, at: { stringValue: new Date().toISOString() } };
    const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
      payload: JSON.stringify({ writes: [{ update: { name: DB_() + '/work/imports', fields: f }, currentDocument: d ? { updateTime: d.t } : { exists: false } }] }) });
    if (res.getResponseCode() === 200) return take;
    if ([400, 404, 409].indexOf(res.getResponseCode()) < 0) throw dbFailed_(res);
  }
  throw new Error('Somebody is importing assets at this moment. Try again in a few minutes.');
}
// Tells the app what a restore used today, so that "Rebuild inventory bundles" can warn.
function noteUse_() {
  const f = { until: { stringValue: resetAt_() }, reads: { integerValue: String(dayUse_().r) }, at: { stringValue: new Date().toISOString() } };
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(), payload: JSON.stringify({ writes: [{ update: { name: DB_() + '/work/restore', fields: f } }] }) });
  if (res.getResponseCode() !== 200) console.error(res.getContentText().slice(0, 300));
}

// ---- the comparison
const newPlan_ = () => ({ n: {}, todo: [], before: [], power: [], back: [], choice: [], gone: [] });
// Who is Primary Admin now: their number, or ''. (1 read) but = anybody else who holds the mark, switched off or not.
function primaryNow_(but) {
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':runQuery', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'users' }], where: { fieldFilter: { field: { fieldPath: 'isPrimary' }, op: 'EQUAL', value: { booleanValue: true } } }, limit: 5 } }) });
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  const d = JSON.parse(res.getContentText()).filter(function (x) { return x.document; }).map(function (x) { return x.document; })
    .filter(function (x) { return but ? x.name.split('/').pop() !== but : fsStr_(x.fields, 'role') === 'Admin' && fsStr_(x.fields, 'status') === 'active'; })[0];
  return d ? { id: d.name.split('/').pop(), name: fsStr_(d.fields, 'displayName') || fsStr_(d.fields, 'email') } : { id: '', name: '' };
}
const TITLES_ = { jobs: 'Shows and calls', loans: 'Loans', shows: 'Gear lists' };
function called_(p, f) {                                      // how a person knows this record
  const col = p.split('/')[0], v = k => { const x = f[k] ? fromValue_(f[k]) : ''; return typeof x === 'string' || typeof x === 'number' ? String(x) : ''; };
  return col === 'loans' ? (v('borrowerName') || v('requestedByName') || 'No name') + (v('collectDate') ? ', from ' + v('collectDate') : '') + (v('status') ? ' (' + v('status') + ')' : '')
    : (v('title') || 'No title') + ' ' + (v(col === 'jobs' ? 'date' : 'showDate') || v('month') || 'no date') + (col === 'shows' && v('status') ? ' (' + v('status') + ')' : '');
}
// Some records of the copy (back: path -> fields) against what is stored now. mode "missing" or "replace". Adds to the plan q.
// The Primary Admin of today and the months published today stay as they are; the copy's own version of those goes along (c) and is used only if
// the owner says so.
function compareSome_(q, back, paths, mode, prime) {
  const now = readNow_(paths);
  const count = function (p, k) { const c = p.split('/')[0]; q.n[c] = q.n[c] || { missing: 0, different: 0, same: 0 }; q.n[c][k]++; };
  const role = f => fsStr_(f, 'status') === 'active' ? ({ Admin: 2, 'Co-Admin': 1 })[fsStr_(f, 'role')] || 0 : -1;
  // the ticks only an Admin gives, and a Co-Admin's Admin tools
  const BIG = [['avail', 'book', 'Book people'], ['catalogue', 'delete', 'Delete assets'], ['logs', 'view', 'Activity Log'], ['avail', 'publish', 'Publish months']];
  const has = f => { const q = f && f.perm ? fromValue_(f.perm) : {}, on = {}; BIG.forEach(function (b) { if (q[b[0]] && q[b[0]][b[1]] === true) on[b[2]] = 1; }); if (on['Book people'] && q.avail.confirm === true) on['Confirm bookings'] = 1; Object.keys(q.admin || {}).forEach(function (k) { if (q.admin[k] === true) on['Admin tool: ' + k] = 1; }); return on; };
  // the crew's days of every show that would come back, in one go (one request per show would not fit in a script's six minutes)
  const days = {};
  if (mode !== 'replace') paths.forEach(function (p) { const d = p.indexOf('jobs/') === 0 && !now[p] && dueShow_(back[p]); if (d) crewDays_(d).forEach(function (x) { days[x] = 1; }); });
  const booked = Object.keys(days).length ? readNow_(Object.keys(days)) : {};
  paths.forEach(function (p) {
    // "Maintenance in progress" is a switch of this moment, never something to put back: it stays as it is now.
    if (p === 'settings/app') { const b = Object.assign({}, back[p]); delete b.maint; if (now[p] && now[p].f.maint) b.maint = now[p].f.maint; back[p] = b; }
    // (a record that holds only the pause, or the pause and that switch, counts as gone: see pauseIfGone_)
    const held = now[p], cur = p === 'settings/app' && held && Object.keys(held.f).every(function (k) { return ['bookingPaused', 'maint', 'updatedAt', 'updatedBy'].indexOf(k) >= 0; }) ? undefined : held;
    const k = !cur ? 'missing' : sameDoc_(cur.f, back[p]) ? 'same' : 'different', col = p.split('/')[0];
    count(p, k);
    if (k === 'same' || (k === 'different' && mode !== 'replace')) return;
    if (prime.id && p === 'users/' + prime.id) return;         // today's Primary Admin keeps their own record as it is
    const t = { p: p, t: held ? held.t : '', f: back[p] };
    if (col === 'users') {
      const who = fsStr_(back[p], 'displayName') || fsStr_(back[p], 'email');
      if (prime.id && fsBool_(back[p], 'isPrimary')) { t.c = { k: 'primary', f: back[p] }; t.f = Object.assign({}, back[p], { isPrimary: { booleanValue: false } }); q.choice.push({ k: 'primary', was: who }); }
      if (role(t.f) >= 0) {
        const was = cur && role(cur.f) >= 0 ? has(cur.f) : {}, more = Object.keys(has(t.f)).filter(function (k) { return !was[k]; });
        if (role(t.f) > (cur ? role(cur.f) : -1) || more.length) q.power.push({ r: role(t.f) * 100 + more.length, t: who + ': ' + fsStr_(t.f, 'role') + (more.length ? ' (' + more.join(', ') + ')' : '') });
      }
    }
    if (p === 'settings/app') {                               // no such record now: nothing is published today, and that stays too
      const list = f => { const l = f.publishedMonths ? fromValue_(f.publishedMonths) : []; return (Array.isArray(l) ? l : []).slice().sort().join(', '); };
      const was = cur ? cur.f : {};
      if (list(was) !== list(back[p])) {
        t.c = { k: 'months', f: back[p] }; t.f = Object.assign({}, back[p]); q.choice.push({ k: 'months', now: list(was) || 'none', was: list(back[p]) || 'none' });
        if (was.publishedMonths) t.f.publishedMonths = was.publishedMonths; else delete t.f.publishedMonths;
      }
    }
    if (k === 'missing' && TITLES_[col]) q.back.push({ c: col, t: called_(p, back[p]) });
    if (col === 'jobs' && !cur && mode !== 'replace') t.f = stillBooked_(q, p, t.f, booked);
    if (cur) q.before.push(JSON.stringify({ name: p, fields: cur.f }));
    q.todo.push(t);
  });
}
// A show that was deleted and comes back. Deleting it gave its crew's days back, so they stay on its list (that list is what the owner books
// them again from) and are named. Only whoever is on ANOTHER show that day by now is left off: nobody is on two shows.
// (A booking record that is missing too comes back from the same copy.) 1 read for each person on such a show, from today on.
function dueShow_(f) {
  const d = fromValue_({ mapValue: { fields: f } }), month = String(d.month || '');
  return month < HIDE_FROM_ || String(d.date || '') < sgDay_() || !Array.isArray(d.crewUids) || !d.crewUids.length ? null : d;
}
const crewDays_ = d => d.crewUids.map(function (u) { return 'bookings/' + u + '_' + d.month; });
function stillBooked_(q, p, f, now) {
  const d = dueShow_(f);
  if (!d) return f;
  const day = String(d.date).slice(8, 10), off = {}, left = [], loose = [];
  d.crewUids.forEach(function (u) {
    const rec = now['bookings/' + u + '_' + d.month];
    if (!rec) return;
    const b = fromValue_({ mapValue: { fields: rec.f } }), held = (b.shows || {})[day];
    const other = d.kind !== 'maint' && held && held !== p.split('/')[1];
    if (!other && (b.soft || []).concat(b.conf || []).indexOf(day) >= 0) return;
    const c = (d.crew || []).filter(function (x) { return x && x.uid === u; })[0], who = (c && c.name) || b.name || u;
    if (other) { off[u] = 1; left.push(who); } else loose.push(who);
  });
  if (!left.length && !loose.length) return f;
  q.gone.push(called_(p, f) + ': ' + [left.length ? 'LEFT OFF, on another show: ' + left.join(', ') : '', loose.length ? 'on the list but NOT booked: ' + loose.join(', ') : ''].filter(Boolean).join('; '));
  if (!left.length) return f;
  const out = Object.assign({}, f), values = function (k) { return (f[k] && f[k].arrayValue && f[k].arrayValue.values) || []; };
  out.crewUids = { arrayValue: { values: values('crewUids').filter(function (v) { return !off[v.stringValue]; }) } };
  out.crew = { arrayValue: { values: values('crew').filter(function (v) { return !off[fsStr_(v.mapValue && v.mapValue.fields, 'uid')]; }) } };
  return out;
}
const goneText_ = l => !l || !l.length ? '' : '\n\nCheck the crew of these shows, and book again whoever should be on:\n  ' + l.slice(0, 15).join('\n  ') + (l.length > 15 ? '\n  and ' + (l.length - 15) + ' more (the whole list is in Google Drive, ' + FULL_.FOLDER + ' > Restores)' : '');
// The sign-in accounts of the copy: only those that are missing come back.
function compareLogins_(q, back) {
  const have = loginsNow_(), c = q.n.logins = { missing: 0, different: 0, same: 0 };
  Object.keys(back).forEach(function (p) { if (p.indexOf('logins/') === 0) { const k = have[back[p].uid] ? 'same' : 'missing'; c[k]++; if (k === 'missing') q.todo.push({ login: back[p] }); } });
}
const mostFirst_ = l => l.slice().sort(function (a, b) { return b.r - a.r; }).map(function (x) { return x.t; });
// All of it in one go, whatever it costs (the tests use it): what would be done, without doing it.
function restorePlan_(name, groups, mode) {
  const back = recordsAt_(name, groups), q = newPlan_(), prime = groups.indexOf('people') >= 0 ? primaryNow_() : { id: '', name: '' };
  compareSome_(q, back, Object.keys(back).filter(function (p) { return p.indexOf('logins/') !== 0; }), mode, prime);
  if (groups.indexOf('logins') >= 0) compareLogins_(q, back);
  return Object.assign(q, { name: name, groups: groups, prime: prime.id, primeName: prime.name, power: mostFirst_(q.power) });
}
const gz_ = (name, rows) => Utilities.gzip(Utilities.newBlob(rows.join('\n'), 'application/json', name), name);
const ungz_ = id => Utilities.ungzip(DriveApp.getFileById(id).getBlob().setContentType('application/x-gzip')).getDataAsString('UTF-8').split('\n').filter(Boolean).map(function (l) { return JSON.parse(l); });
// The same in portions: the copy's records are put in one file, each run leaves what it found in another, the place is kept in "restoreCmp".
function compareStart_(name, groups, mode, back) {
  const f = sub_(fullRoot_(), 'Restores').createFile(gz_('compare ' + sgt_(new Date()).replace(/:/g, '') + '.json.gz', Object.keys(back).map(function (p) { return JSON.stringify([p, back[p]]); })));
  props_().setProperty('restoreCmp', JSON.stringify({ file: f.getId(), name: name, groups: groups, mode: mode, at: 0, of: Object.keys(back).length, parts: [], began: new Date().toISOString() }));
}
// Answers { plan } when all is compared, or { why: 'reads' | 'time', at, of }.
function compareGo_() {
  const lock = LockService.getDocumentLock();
  if (!lock || !lock.tryLock(1000)) throw new Error('A backup or a restore is running. Try again in a few minutes.');
  try {
    const s = JSON.parse(props_().getProperty('restoreCmp') || 'null'), t0 = Date.now();
    if (!s) throw new Error('No comparison is waiting.');
    if (s.groups.indexOf('roster') >= 0 && !bookingPaused_()) throw new Error('Tick "Pause booking" in the app first (Settings, Release check).');
    if (s.at < s.of) {
      const rows = ungz_(s.file), back = {}, q = newPlan_(), prime = s.groups.indexOf('people') >= 0 ? primaryNow_() : { id: '' };
      if (s.prime !== undefined && s.prime !== prime.id) throw new Error('The Primary Admin changed since this comparison began. Choose "Forget an unfinished restore" and start again.');
      s.prime = prime.id; s.primeName = prime.name;
      let left = readsLeft_().n, why = '';
      rows.forEach(function (r) { back[r[0]] = r[1]; });
      while (s.at < s.of && !why) {
        if (left <= 0) { why = 'reads'; break; }
        const part = rows.slice(s.at, s.at + Math.min(FULL_.PAGE, left)).map(function (r) { return r[0]; }), paths = part.filter(function (p) { return p.indexOf('logins/') !== 0; });
        if (paths.length) compareSome_(q, back, paths, s.mode, prime);
        s.at += part.length; left -= paths.length;
        if (s.at < s.of && Date.now() - t0 > FULL_.SECS * 500) why = 'time';      // the files were read before this, and the restore may follow in the same run
      }
      if (s.at >= s.of && s.groups.indexOf('logins') >= 0) compareLogins_(q, back);
      s.parts.push(sub_(fullRoot_(), 'Restores').createFile(gz_('compared ' + s.at + ' ' + sgt_(new Date()).replace(/:/g, '') + '.json.gz', [JSON.stringify(q)])).getId());
      props_().setProperty('restoreCmp', JSON.stringify(s));
      noteUse_();
      if (s.at < s.of) return { why: why, at: s.at, of: s.of };
    }
    const plan = newPlan_();
    s.parts.forEach(function (id) {
      const q = ungz_(id)[0];
      ['todo', 'before', 'power', 'back', 'choice', 'gone'].forEach(function (k) { (q[k] || []).forEach(function (x) { plan[k].push(x); }); });
      Object.keys(q.n).forEach(function (c) { plan.n[c] = plan.n[c] || { missing: 0, different: 0, same: 0 }; Object.keys(q.n[c]).forEach(function (k) { plan.n[c][k] += q.n[c][k]; }); });
    });
    return { plan: Object.assign(plan, { name: s.name, groups: s.groups, prime: s.prime || '', primeName: s.primeName || '', compared: s.of, power: mostFirst_(plan.power) }) };
  } finally { lock.releaseLock(); }
}
// No settings record at all: the database then lets everybody book. A record that only pauses booking is put there before anything else.
function pauseIfGone_() {
  if (docNow_('settings/app')) return;
  const made = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
    payload: JSON.stringify({ writes: [{ update: { name: DB_() + '/settings/app', fields: { bookingPaused: { booleanValue: true } } }, currentDocument: { exists: false } }] }) });
  if (made.getResponseCode() !== 200) throw dbFailed_(made);
  say_('The app\'s settings were gone, so anybody could book. Booking has just been paused.');
}
function bookingPaused_() {
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + '/settings/app', { headers: ownerAuth_(), muteHttpExceptions: true });
  if (res.getResponseCode() === 404) return true;             // no settings at all: nobody can book
  if (res.getResponseCode() !== 200) throw dbFailed_(res);
  return fsBool_(JSON.parse(res.getContentText()).fields, 'bookingPaused');
}
// Another Primary Admin, by the owner's typed word: today's gives the right up and the copy's gets it in ONE save, before anything else is put back.
// Either both happen or neither, so there is always exactly one. Answers the rest of the plan.
function swapPrimary_(plan, todo) {
  const next = todo.filter(function (t) { return t.f && t.p.indexOf('users/') === 0 && fsBool_(t.f, 'isPrimary'); });
  if (next.length !== 1 || fsStr_(next[0].f, 'role') !== 'Admin' || fsStr_(next[0].f, 'status') !== 'active') throw new Error('The copy does not name one Primary Admin, so nothing was changed. Continue without changing the Primary Admin.');
  const a = 'users/' + plan.prime, b = next[0].p, uid = b.split('/')[1];
  const have = loginsNow_(), back = todo.filter(function (t) { return t.login && t.login.uid === uid; })[0], acc = have[uid] || (back && back.login), stop = ' Nothing was changed: keep today\'s Primary Admin, or put that right first.';
  if (!acc) throw new Error('That person has no sign-in account any more, so nobody could sign in as Primary Admin. Nothing was changed. Put "Sign-in accounts that are missing" back too, or keep today\'s Primary Admin.');
  if (acc.disabled) throw new Error('That person\'s sign-in is switched off, so nobody could sign in as Primary Admin.' + stop);
  if (!have[uid] && acc.email && Object.keys(have).some(function (k) { return have[k].email.toLowerCase() === acc.email.toLowerCase(); })) throw new Error('That person\'s address now belongs to another sign-in account, so theirs can\'t come back.' + stop);
  const got = takeWrites_(2);
  if (got < 2) { if (got) takeWrites_(-got); throw new Error('Today\'s free writes are used up, so nothing was changed: ' + LATER_ + '.'); }
  for (let i = 0; i < 3; i++) {                                // as they are at this moment: opening the app writes on a person's record
    const cur = readNow_([a, b]), w = function (p, f) { return { update: { name: DB_() + '/' + p, fields: Object.assign({}, f, { updatedAt: { stringValue: new Date().toISOString() } }) }, currentDocument: cur[p] ? { updateTime: cur[p].t } : { exists: false } }; };
    if (!cur[a]) break;
    const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
      payload: JSON.stringify({ writes: [w(a, Object.assign({}, cur[a].f, { isPrimary: { booleanValue: false } })), w(b, next[0].f)] }) });
    if (res.getResponseCode() === 200) { plan.before.push(JSON.stringify({ name: a, fields: cur[a].f })); return todo.filter(function (t) { return t !== next[0]; }); }
    if ([400, 404, 409].indexOf(res.getResponseCode()) < 0) throw dbFailed_(res);
  }
  throw new Error('The Primary Admin could not be changed, and nothing else was. Try "Continue a restore" once more.');
}
// change: { primary: true } and { months: true } use the copy's version of those two; without it today's stay.
function restoreStart_(plan, change) {
  const root = sub_(fullRoot_(), 'Restores'), tag = sgt_(new Date()).replace(/:/g, ''), yes = change || {};
  let todo = plan.todo.map(function (t) { return t.c ? { p: t.p, t: t.t, f: yes[t.c.k] ? t.c.f : t.f } : t; });
  const nowPrime = plan.groups.indexOf('people') >= 0 ? primaryNow_().id : (plan.prime || '');
  // Cut off just after the change of Primary Admin: the copy's one has the right already, so that step is done.
  const its = plan.todo.filter(function (t) { return t.c && t.c.k === 'primary'; })[0], swapped = !!its && !!plan.prime && nowPrime !== plan.prime && its.p === 'users/' + nowPrime;
  if (swapped) todo = todo.filter(function (t) { return t.p !== its.p; });
  else {
    if (nowPrime !== (plan.prime || '')) throw new Error('The Primary Admin changed since the comparison, so nothing was put back. Choose "Forget an unfinished restore" and start again.');
    if (yes.primary && plan.prime) todo = swapPrimary_(plan, todo);
  }
  if (plan.before.length) root.createFile(gz_('before restore ' + tag + '.json.gz', plan.before));
  if ((plan.gone || []).length) root.createFile('crew to check ' + tag + '.txt', plan.gone.join('\n'), 'text/plain');      // the message shows only the start
  const f = root.createFile(gz_('plan ' + tag + '.json.gz', todo.map(function (t) { return JSON.stringify(t); })));
  props_().setProperty('restoreRun', JSON.stringify({ file: f.getId(), from: plan.name, groups: plan.groups, at: 0, of: todo.length, done: yes.primary && plan.prime ? 1 : 0, left: 0, gone: (plan.gone || []).slice(0, 16).map(function (x) { return x.slice(0, 150); }) }));
  props_().deleteProperty('restoreCmp');
  return restoreGo_();
}
const CHG_ = ALL_.filter(function (a) { return a.by === 'chg'; }).map(function (a) { return a.col; });
// Up to 200 records at a time, each only if nobody touched it since the comparison. Stops for time or for the day's writes and can go on.
// The day's writes are taken before they are used, from the same allowance as the app's imports; what was not needed is given back.
function restoreGo_() {
  const lock = LockService.getDocumentLock();
  if (!lock || !lock.tryLock(1000)) throw new Error('A backup or a restore is running. Try again in a few minutes.');
  try {
    const s = JSON.parse(props_().getProperty('restoreRun') || 'null'), t0 = Date.now();
    if (!s) throw new Error('No restore is waiting.');
    if (s.groups.indexOf('roster') >= 0 && !bookingPaused_()) throw new Error('Tick "Pause booking" in the app first (Settings, Release check).');
    const todo = ungz_(s.file), want = todo.slice(s.at).filter(function (t) { return !t.login; }).length, got = want ? takeWrites_(want) : 0;
    // After a loss there is no invMeta/changes, and without it every phone downloads the whole stock, one read per asset, as assets come back.
    // An empty list is put there first: the app shows no stock until Rebuild.
    if (s.groups.indexOf('stock') >= 0 && todo.slice(s.at).some(function (t) { return t.p && t.p.indexOf('inventory/') === 0; }) && !docNow_('invMeta/changes')) {
      const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(),
        payload: JSON.stringify({ writes: [{ update: { name: DB_() + '/invMeta/changes', fields: { seq: { integerValue: String(Math.floor(Date.now() / 1000)) }, bundles: { mapValue: { fields: {} } }, recent: { arrayValue: {} }, updatedAt: { stringValue: new Date().toISOString() } } }, currentDocument: { exists: false } }] }) });
      if ([200, 400, 409].indexOf(res.getResponseCode()) < 0) throw dbFailed_(res);
    }
    if (want && !got && !todo[s.at].login) return { done: false, why: 'writes', s: s };
    let room = got;
    // A plan can wait for days: whoever is Primary Admin by now stays the only one.
    if (s.groups.indexOf('people') >= 0) { const p = primaryNow_(); todo.forEach(function (t) { if (p.id && t.f && t.p.indexOf('users/') === 0 && t.p !== 'users/' + p.id && fsBool_(t.f, 'isPrimary')) t.f.isPrimary = { booleanValue: false }; }); }
    const now = new Date().toISOString();
    const write = function (t) {
      const col = t.p.split('/')[0], f = Object.assign({}, t.f), w = { update: { name: DB_() + '/' + t.p, fields: f }, currentDocument: t.t ? { updateTime: t.t } : { exists: false } };
      if (f.updatedAt && col !== 'settings') f.updatedAt = { stringValue: now };      // so phones that kept a list see that it changed
      if (CHG_.indexOf(col) >= 0) { delete f.chg; w.updateTransforms = [{ fieldPath: 'chg', setToServerValue: 'REQUEST_TIME' }]; }
      if (t.p === 'settings/app') f.bookingPaused = { booleanValue: true };           // booking stays paused until you have looked
      return w;
    };
    const send = function (list) {
      const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(), payload: JSON.stringify({ writes: list.map(write) }) });
      const code = res.getResponseCode();
      if (code === 200) return true;
      if (code === 400 || code === 404 || code === 409) { console.error(res.getContentText().slice(0, 500)); return false; }
      throw dbFailed_(res);
    };
    // Assets that are replaced (a missing one is caught by the count): the stock groups still hold what was there before, the nightly copy must not be taken from them until they are rebuilt.
    const replaces = s.groups.indexOf('stock') >= 0 && todo.slice(s.at).some(function (t) { return t.p && t.p.indexOf('inventory/') === 0 && t.t; });
    const mark = function () { const b = docNow_('work/rebuild'); props_().setProperty('stockRestored', String((b && b.v.id) || 'none')); };
    if (replaces) mark();
    let why = '';
    try { while (s.at < todo.length && !why) {
      if (todo[s.at].login) {
        const u = todo[s.at].login;
        try { idt_('/accounts', Object.assign({ localId: u.uid, emailVerified: u.verified, disabled: u.disabled }, u.email ? { email: u.email } : {}, u.name ? { displayName: u.name } : {})); s.done++; } catch (e) { console.error(e); s.left++; }
        s.at++;
      } else {
        const list = [];
        let size = 0;
        while (s.at + list.length < todo.length && list.length < Math.min(200, room) && size < 3000000 && !todo[s.at + list.length].login) { const t = todo[s.at + list.length]; size += JSON.stringify(t).length; list.push(t); }
        // one of them was changed or added meanwhile: the others one by one, that one is left as it is. (Sent before, with the answer lost: it is there already.)
        if (send(list)) s.done += list.length;
        else { const cur = readNow_(list.map(function (t) { return t.p; })); list.forEach(function (t) { if (send([t])) s.done++; else if (cur[t.p] && sameBut_(cur[t.p].f, t.f)) s.done++; else s.left++; }); }
        s.at += list.length; room -= list.length;
      }
      props_().setProperty('restoreRun', JSON.stringify(s));
      if (s.at < todo.length) { if (room <= 0 && !todo[s.at].login) why = 'writes'; else if (Date.now() - t0 > FULL_.SECS * 600) why = 'time'; }
    } } finally { if (replaces) try { mark(); } catch (e) { console.error(e); }       // again: one may have begun while this ran
      if (room > 0) try { takeWrites_(-room); } catch (e) { console.error(e); } }      // not given back: counted too high until tomorrow
    if (why) return { done: false, why: why, s: s };
    // the app's working copies of the people, free days and bookings are thrown away: the app makes new ones from the records
    if (s.groups.indexOf('people') >= 0 || s.groups.indexOf('roster') >= 0) ['peopleCopy', 'availMonths', 'bookingMonths'].forEach(function (c) {
      const names = listCollection_(c, 20).map(function (d) { return DB_() + '/' + c + '/' + d.id; });
      if (names.length) { const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + DB_() + ':commit', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: ownerAuth_(), payload: JSON.stringify({ writes: names.map(function (x) { return { delete: x }; }) }) }); if (res.getResponseCode() !== 200) throw dbFailed_(res); }
    });
    props_().deleteProperty('restoreRun');
    writeLog_({ email: 'owner (backup script)', localId: 'owner' }, 'Owner (backup script)', 'Backup restored', s.from, s.done + ' records put back: ' + s.groups.join(', '));
    return { done: true, s: s };
  } finally {
    lock.releaseLock();
  }
}
const sameBut_ = function (a, b) { const x = Object.assign({}, a), y = Object.assign({}, b); ['updatedAt', 'bookingPaused'].forEach(function (k) { delete x[k]; delete y[k]; }); return sameDoc_(x, y); };

const LATER_ = 'go on after 5 PM Singapore time with "Continue a restore"';
function restoreText_(r) {
  const s = r.s;
  if (!r.done) return num_(s.at) + ' of ' + num_(s.of) + ' done. ' + (r.why === 'writes' ? 'The rest of the day\'s free writes is kept for the app: ' + LATER_ + '.' : 'Google stops a script after a few minutes: choose "Continue a restore" now.');
  return 'Done: ' + num_(s.done) + ' records put back.' + goneText_(s.gone) + (s.left ? ' ' + num_(s.left) + ' were left alone, because someone had changed them meanwhile (or the address is already in use).' : '') +
    (s.groups.indexOf('stock') >= 0 ? '\n\nNext: in the app, Settings > Rebuild inventory bundles. Until then the app does not show the assets that came back (or still shows the newer version of replaced ones), and the nightly backup reports the stock as not complete. A rebuild reads every asset once: if this restore was large, do it after 5 PM Singapore time on another day than the comparison, and no large import that day.' : '') +
    (s.groups.indexOf('roster') >= 0 ? '\n\nThen, while booking is still paused: the Primary Admin presses Prepare months (Settings > Release check) and looks at the roster. Untick Pause booking only when it is right.' : '') +
    (s.groups.indexOf('logins') >= 0 ? '\n\nAccounts that came back have no password: each person uses "Forgot password", or you give them a temporary one.' : '') +
    '\n\nNot in any copy, so not put back: ' + NOT_COPIED_ + '\n\nEverybody should close and reopen the app.';
}
// What a comparison and a restore of so many records would use, and what today still allows. Reads only a few records for that.
function costText_(back) {
  const recs = Object.keys(back).filter(function (p) { return p.indexOf('logins/') !== 0; }).length, r = readsLeft_(), w = writesLeft_(), days = Math.max(1, 1 + Math.ceil(Math.max(0, recs - r.n) / (FULL_.READS - FULL_.NIGHT)));
  return 'Comparing reads every one of these records once: about ' + num_(recs) + ' reads. Putting them back writes at most ' + num_(recs) + ' (only what is missing or chosen).\n\n' +
    'Today there is room for ' + num_(r.n) + ' reads and ' + num_(w) + ' writes. The free plan has 50,000 reads and 20,000 writes a day for everything; the rest is kept for people\'s work and tonight\'s backup.' +
    (r.built ? ' The stock groups were rebuilt today, which already used about ' + num_(r.built) + ' reads.' : '') + '\n\n' +
    (recs > r.n ? 'So the comparison takes about ' + days + ' days, a part each day. ' : 'The comparison fits in today. ') + (recs > w ? 'Putting everything back would take ' + (1 + Math.ceil((recs - w) / FULL_.WRITES)) + ' days at most. ' : '') +
    'It never starts the next part by itself.' + (recs > 3000 ? '\n\nOn the same day: no large import, no Rebuild inventory bundles (run that on its own day, after the restore) and no whole-company count.' : '');
}
function askUi_() { const ui = SpreadsheetApp.getUi(); return function (title, text) { const r = ui.prompt(title, text, ui.ButtonSet.OK_CANCEL); return r.getSelectedButton() === ui.Button.OK ? String(r.getResponseText()).trim() : null; }; }
function restoreFromBackup() {
  const ui = SpreadsheetApp.getUi(), ask = askUi_();
  if (props_().getProperty('restoreRun') || props_().getProperty('restoreCmp')) { ui.alert('An earlier restore is not finished. Choose "Continue a restore", or "Forget an unfinished restore".'); return; }
  // the last five weeks, and every older weekly and monthly copy
  const list = copies_().filter(function (c) { return c.m; }).filter(function (c, i) { return i < 35 || c.kind !== 'daily'; });
  if (!list.length) { ui.alert('No copy has been finished yet.'); return; }
  const a = ask('Restore, step 1 of 5: which copy?', 'Type its number.\n\n' + list.map(function (c, i) { return (i + 1) + '.  ' + c.name; }).join('\n'));
  if (a === null) return;
  const pick = list[+a - 1];
  if (!pick) { ui.alert('There is no number ' + a + '. Nothing was changed.'); return; }
  const keys = Object.keys(GROUPS_), g = ask('Restore, step 2 of 5: what?', 'Type one or more numbers with commas, for example 1,2.\n\n' + keys.map(function (k, i) { return (i + 1) + '.  ' + GROUPS_[k]; }).join('\n') + '\n\nNot in any copy: ' + NOT_COPIED_);
  if (g === null) return;
  const groups = g.split(/[\s,]+/).filter(Boolean).map(function (x) { return keys[+x - 1]; });
  if (!groups.length || groups.some(function (x) { return !x; })) { ui.alert('Type numbers from the list. Nothing was changed.'); return; }
  const m = ask('Restore, step 3 of 5: how?', 'Type 1 or 2.\n\n1.  Only put back what is missing now (recommended)\n2.  Also replace what is different now with the old version. Newer changes to those records are undone; they are kept in Drive.');
  if (m === null) return;
  if (m !== '1' && m !== '2') { ui.alert('Type 1 or 2. Nothing was changed.'); return; }
  try {
    pauseIfGone_();
    if (groups.indexOf('roster') >= 0 && !bookingPaused_()) { ui.alert('First tick "Pause booking" in the app (Settings, Release check), so nobody books while the roster is put back. Nothing was changed.'); return; }
    const back = recordsAt_(pick.name, groups);                 // from the files: no reads
    if (ask('Restore, step 4 of 5: compare?', costText_(back) + '\n\nNothing has been compared yet and nothing is changed by comparing. Type COMPARE to go on.') !== 'COMPARE') { ui.alert('Nothing was compared and nothing was changed.'); return; }
    compareStart_(pick.name, groups, m === '2' ? 'replace' : 'missing', back);
    restoreAsk_(compareGo_());
  } catch (err) { console.error(err); ui.alert('Stopped: ' + ((err && err.message) || err)); }
}
// The comparison is done, or a part of it: says so, and asks for RESTORE.
function restoreAsk_(r) {
  const ui = SpreadsheetApp.getUi(), ask = askUi_(), p = r.plan;
  if (!p) { ui.alert(num_(r.at) + ' of ' + num_(r.of) + ' compared. Nothing was changed. ' + (r.why === 'reads' ? 'The rest of the day\'s free reads is kept for the app: ' + LATER_ + '.' : 'Google stops a script after a few minutes: choose "Continue a restore" now.')); return; }
  const text = Object.keys(p.n).map(function (c) { return '  ' + c + ': ' + num_(p.n[c].missing) + ' missing, ' + num_(p.n[c].different) + ' different, ' + num_(p.n[c].same) + ' the same'; }).join('\n');
  const change = {}, count = p.todo.length, sure = [];
  // Two things stay as they are today unless the owner says otherwise, each asked by itself.
  const was = p.choice.filter(function (c) { return c.k === 'primary'; }).map(function (c) { return c.was; }), months = p.choice.filter(function (c) { return c.k === 'months'; })[0];
  if (was.length) {
    const x = ask('Who is Primary Admin?', 'Today: ' + p.primeName + '\nIn the copy: ' + was.join(', ') + '\n\nToday\'s Primary Admin stays, and ' + was.join(', ') + ' comes back without that right. That is recommended.\n\nPress OK with nothing typed to keep it so. Only to put the copy\'s Primary Admin back, type CHANGE PRIMARY ADMIN.');
    if (x === null) { restoreNo_(p); return; }
    if (x === 'CHANGE PRIMARY ADMIN') change.primary = true;
  }
  if (months) {
    const x = ask('Which months are published?', 'Today: ' + months.now + '\nIn the copy: ' + months.was + '\n\nToday\'s stay as they are. That is recommended: a month you hid does not become visible again.\n\nPress OK with nothing typed to keep it so. Only to use the copy\'s months, type CHANGE MONTHS.');
    if (x === null) { restoreNo_(p); return; }
    if (x === 'CHANGE MONTHS') change.months = true;
  }
  if (!count) { props_().deleteProperty('restoreCmp'); ui.alert('Nothing to put back.\n\n' + text); return; }
  if (p.primeName) sure.push(change.primary ? 'The Primary Admin CHANGES to: ' + was.join(', ') + '.' : 'The Primary Admin stays: ' + p.primeName + '.');
  if (months) sure.push(change.months ? 'The published months CHANGE to: ' + months.was + '.' : 'The published months stay: ' + months.now + '.');
  let names = '';
  if (p.back.length) {
    const by = {}; p.back.forEach(function (b) { (by[b.c] = by[b.c] || []).push(b.t); });
    names = '\n\nMissing now, so somebody may have deleted them on purpose. These would come back:' + Object.keys(by).map(function (c) { return '\n' + TITLES_[c] + ' (' + num_(by[c].length) + '):\n  ' + by[c].slice(0, 15).join('\n  ') + (by[c].length > 15 ? '\n  and ' + num_(by[c].length - 15) + ' more' : ''); }).join('');
    if (p.back.length > 15) {
      const file = 'would come back ' + sgt_(new Date()).replace(/:/g, '') + '.txt';
      sub_(fullRoot_(), 'Restores').createFile(file, Object.keys(by).map(function (c) { return TITLES_[c] + ' (' + by[c].length + ')\n' + by[c].join('\n'); }).join('\n\n'), 'text/plain');
      names += '\nThe whole list is in Google Drive: ' + FULL_.FOLDER + ' > Restores > ' + file;
    }
  }
  const yes = ask('Restore, step 5 of 5: really?', 'From ' + p.name + ':\n' + text + '\n\n' + num_(count) + ' records would be written.' + (sure.length ? '\n' + sure.join('\n') : '') + names + goneText_(p.gone) +
    (p.power.length ? '\n\nThese people would get access they don\'t have now:\n  ' + p.power.slice(0, 30).join('\n  ') + (p.power.length > 30 ? '\n  and ' + (p.power.length - 30) + ' more' : '') : '') + '\n\nType RESTORE to do it.');
  if (yes !== 'RESTORE') { restoreNo_(p); return; }
  ui.alert(restoreText_(restoreStart_(p, change)));
}
// Not now. A large comparison is kept, so that its reads are not spent twice.
function restoreNo_(p) {
  const keep = p.compared > 2000;
  if (!keep) props_().deleteProperty('restoreCmp');
  SpreadsheetApp.getUi().alert('Nothing was changed.' + (keep ? ' The comparison is kept: "Continue a restore" shows it again without reading everything twice, "Forget an unfinished restore" throws it away.' : ''));
}
function continueRestore() {
  try {
    if (props_().getProperty('restoreCmp')) restoreAsk_(compareGo_()); else say_(restoreText_(restoreGo_()));
  } catch (err) { console.error(err); say_('Stopped: ' + ((err && err.message) || err)); }
}
function forgetRestore() { props_().deleteProperty('restoreRun'); props_().deleteProperty('restoreCmp'); say_('The unfinished restore is forgotten. What it had already put back stays.'); }
