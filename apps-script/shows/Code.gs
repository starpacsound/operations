/**
 * Showbase -> SHOWS Google Sheet + booking emails (one-way, app -> Sheet)
 * ------------------------------------------------------------------
 * Availability, bookings and crew role ticks live only in the app. This script just:
 *   - rebuilds the monthly Shows Sheet (one tab per month, Sunday-Saturday week blocks) whenever the
 *     app saves a booking, a show / maintenance call or someone's availability, and
 *   - emails people when a booker changes their booking (only when "email on booking" is on in the app).
 * Bind it to the Shows Sheet (Extensions > Apps Script), then Deploy > New deployment > Web app:
 * Execute as "Me", Who has access "Anyone". Paste the /exec URL into public/js/config.js -> showsWebAppUrl.
 * Deploy with the Google account that OWNS the Firebase project: it reads Firestore with that account's access.
 * Share the Sheet view-only with the team. Nothing is ever written back to the app.
 *
 * Reads per update: the saved copies the app keeps (peopleCopy/active, availMonths/{month}) plus only
 * what changed since, and that month's shows - about 5 reads + the month's shows (no timers).
 */

const CFG = {
  FIREBASE_API_KEY: 'YOUR-OWN-KEY-STAYS-IN-GOOGLE',
  FIREBASE_PROJECT_ID: 'starpac-audio',
  APP_URL: 'https://starpacsound.github.io/operations/',                       // e.g. https://<you>.github.io/<repo>/  (link in emails)
  USERNAME_DOMAIN: 'showbase.local', // username logins (host) have no real mailbox - never emailed
  // Leave '' when this script is bound to the Shows Sheet itself (the usual setup). Or paste another
  // Sheet's ID (the long part of its URL between /d/ and /edit) to write the shows there.
  SHOWS_SHEET_ID: '',
  // Venue colours / legend in the shows Sheet, in display order (name matched case-insensitively,
  // "contains" also matches, e.g. 'GAL/STU' matches "Gallery / Studio" only if you list both names).
  // Any venue whose name contains one of the words goes in that group (first match wins); anything else is "Other".
  VENUES: [
    { name: 'THT', match: ['theatre', 'theater', 'tht'], color: '#e06666', tint: '#f4cccc' },
    { name: 'TERRACE', match: ['terrace', 'terrance'], color: '#f6b26b', tint: '#fce5cd' },
    { name: 'LOFT', match: ['loft'], color: '#93c47d', tint: '#d9ead3' },
    { name: 'GAL/STU', match: ['studio', 'gallery', 'gal/stu'], color: '#6d9eeb', tint: '#c9daf8' }
  ],
  OTHER_VENUE: { name: 'Other', color: '#b4a7d6', tint: '#d9d2e9' },
  MAINT_COLOR: { color: '#ffffff', tint: '#ffffff' },   // maintenance calls: no colour
  CONFIRMED_COLOR: '#00ffff',         // crew row: confirmed booking (cyan)
  SOFT_COLOR: '#ffff00',              // crew row: soft booking (yellow)
  TBC_COLOR: '#ffff00',               // text colour of the time line / manpower line that is still TBC
  APP_START_MONTH: '2027-01',         // the app only writes month tabs from here; earlier tabs are never touched
  PUSH_ENABLED: false                 // v7.0: true = also send a phone notification to a booked person (needs the one-time Firebase set-up in STEPS-v7.0)
};

// Settings > Release check in the app reads this number.
const RELEASE = '7.3.4';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SKEW_MS = 10 * 60 * 1000;          // clocks a few minutes off: re-check docs saved shortly before a copy
const CHG_SKEW_MS = 12 * 60 * 1000;      // the same for bookings, whose saves carry the database's own time (chg): only the copy's mark can be off

// ------------------------------------------------------------------ web app (called by the app)
function doGet() { return json_({ ok: true, service: 'showbase-shows', release: CFG.FIREBASE_API_KEY === 'YOUR-OWN-KEY-STAYS-IN-GOOGLE' ? 'no settings' : RELEASE }); }

// { action: "sync", idToken, months: ["2026-11"], notices: [{ uid, month, day, now, t }] }   (t: when the app made the notice; apps before v6.6 leave it out)
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const me = verifyUser_(body.idToken);
    const canBook = me.role === 'Admin' || !!(me.perm && me.perm.avail && me.perm.avail.book === true);
    // someone who can't book only ever changes their own bookings; a Co-Admin may also have changed the colours or a venue, which redraws other months
    const ownOnly = !canBook && me.role !== 'Co-Admin';
    askedTooOften_(me.uid, !ownOnly);
    if (body.action === 'summary') return json_(summary_(me, body));
    if (body.action !== 'sync') throw new Error('Unknown action');
    const months = (Array.isArray(body.months) ? body.months : []).filter(realMonth_).filter(function (m, i, all) { return all.indexOf(m) === i; }).slice(0, 6);   // v7.0: earlier tabs (Oct-Dec 26 and older) are never touched
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    let appSet;
    const failed = [];
    let own = 0;
    try {
      // v7.1.1: a hidden month (not published in the app) is never drawn, emailed or sent to a phone; if it has a tab already, that is hidden.
      // Read after the wait for the lock, so a month hidden while this was waiting is not drawn any more.
      appSet = fsGet_('settings/app') || {};
      months.forEach(function (m) {
        // Each month on its own: one that can't be drawn never stops the others, or the emails.
        try {
          if (monthHidden_(m, appSet)) return hideTab_(m, appSet);
          // v7.3.4: someone who can't book only ever changes their own bookings (a withdrawal): one month at a time, and only a month they are in
          if (ownOnly) {
            if (own) return failed.push(m);
            const mine = monthDoc_(me.uid + '_' + m) || {};
            if (!list_(mine.soft).length && !list_(mine.conf).length && !list_(mine.withdrawn).length) return;
            own++;
          }
          const d = monthData_(m); writeShowsSheet_(m, d.states, d.users, d.docs, appSet);
        } catch (e) { console.error(m + ': ' + ((e && e.stack) || e)); failed.push(m); }
      });
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    // Only bookers' changes are emailed (members changing their own days never are).
    // A long redraw may have passed a Publish or Hide on the way: what is hidden now is not sent.
    if (canBook && Array.isArray(body.notices) && body.notices.length) appSet = fsGet_('settings/app') || {};
    const notices = (Array.isArray(body.notices) ? body.notices : []).filter(function (x) { return x && !monthHidden_(String(x.month), appSet); }).slice(0, 200);
    const emails = canBook && notices.length ? emailNotices_(notices, me) : null;
    // v7.0: phone notification to the booked person (only when PUSH_ENABLED); never blocks the reply
    if (CFG.PUSH_ENABLED && canBook && notices.length) { try { pushNotices_(notices, me); } catch (e) { console.warn('Push not sent: ' + ((e && e.message) || e)); } }
    // emails: { sent, unsent, unsentNames } when booking emails were due, so the booker hears about any not sent.
    // Older apps ignore it.
    const drawn = months.filter(function (m) { return failed.indexOf(m) < 0; }), out = { ok: true, months: drawn };
    if (emails) out.emails = emails;
    if (failed.length) out.failed = failed;     // the app asks for these again
    return json_(out);
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: sayError_(err) });
  }
}
// The script's own messages are plain; anything technical (Google's, or a slip in the code) stays in the script's log.
function sayError_(err) { return err && err.name && err.name !== 'Error' ? 'The Shows Sheet script had a problem. It will try again.' : String((err && err.message) || err); }
function dbFailed_(r) { console.error('Firestore answered ' + r.getResponseCode() + ': ' + r.getContentText()); return new Error('Firestore read failed (' + r.getResponseCode() + ')'); }
// One person's requests in ten minutes: far above normal use, so nobody can use up the day's reads by asking again and again.
const ASK_MAX_ = 60, ASK_MAX_OWN_ = 10, ASK_MAX_OWN_LONG_ = 30;      // the second: Members who can't book; the third: the same, in six hours
function askedTooOften_(uid, canBook) {
  try {
    const cache = CacheService.getScriptCache(), key = 'ask_' + uid + '_' + Math.floor(Date.now() / 600000), n = (+cache.get(key) || 0) + 1;
    cache.put(key, String(n), 700);
    let much = n > (canBook ? ASK_MAX_ : ASK_MAX_OWN_);
    if (!canBook) {
      const six = 'ask_' + uid + '_h' + Math.floor(Date.now() / 21600000), k = (+cache.get(six) || 0) + 1;
      cache.put(six, String(k), 21600);
      much = much || k > ASK_MAX_OWN_LONG_;
    }
    if (much) { const e = new Error('Too many requests in a short time. Try again in a few minutes.'); e.tooMany = true; throw e; }
  } catch (e) { if (e && e.tooMany) throw e; /* no cache: nothing is counted */ }
}
// Real months only, January 2027 to December 2035. A tab is named by month and two digits of the year, so "2126-10" would be the
// team's own "Oct 26": it is refused here, and the old tabs are refused by name as well (safeTab_).
const LAST_MONTH_ = '2035-12', OLD_TABS_ = ['Oct 26', 'Nov 26', 'Dec 26'];
function realMonth_(m) { return typeof m === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(m) && m >= CFG.APP_START_MONTH && m <= LAST_MONTH_; }
function safeTab_(m) {
  const name = tabName_(m);
  if (!realMonth_(m) || OLD_TABS_.indexOf(name) >= 0) throw new Error('That tab is never changed by the app');
  return name;
}

// v7.1.1: months from APP_START_MONTH on are hidden until an Admin presses Publish in the app (settings/app.publishedMonths).
function monthHidden_(m, appSet) { return m >= CFG.APP_START_MONTH && (appSet.publishedMonths || []).indexOf(m) < 0; }
function showsBook_(appSet) {
  // v7.0: an Admin chooses the Sheet in the app's Settings (settings/app.showsSheetId); else CFG.SHOWS_SHEET_ID; else the Sheet this script is bound to.
  const pickedId = /^[A-Za-z0-9_-]{20,100}$/.test(appSet.showsSheetId || '') ? appSet.showsSheetId : '';
  return pickedId || CFG.SHOWS_SHEET_ID ? SpreadsheetApp.openById(pickedId || CFG.SHOWS_SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}
const tabName_ = m => MONTHS[+m.slice(5, 7) - 1] + ' ' + m.slice(2, 4);   // e.g. "Oct 26"
// Hides a month's tab if there is one, and empties it: someone who can view the Sheet could open a hidden tab by copying the Sheet.
// Publish draws it again. Only a tab this script drew is emptied (the mark on its first cell). A Sheet always shows one tab, so when
// this is the only one a plain "Nothing published yet" tab takes its place.
const MARK_ = 'Generated by Showbase', NONE_TAB_ = 'Nothing published yet';
function hideTab_(m, appSet) {
  const book = showsBook_(appSet), sh = book.getSheetByName(safeTab_(m));
  if (!sh) return;
  if (!sh.isSheetHidden()) {
    if (book.getSheets().filter(function (x) { return !x.isSheetHidden(); }).length < 2) {
      const none = book.getSheetByName(NONE_TAB_) || book.insertSheet(NONE_TAB_);
      none.getRange(1, 1).setValue('No month is published yet.');
      if (none.isSheetHidden()) none.showSheet();
    }
    sh.hideSheet();
  }
  if (String(sh.getRange(1, 1).getNote() || '').indexOf(MARK_) !== 0) return;
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).breakApart();
  sh.clear();
  sh.getRange(1, 1).setNote(MARK_ + '. This month is not published, so nothing is shown.');
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// Returns the caller's app profile (must be signed in, verified and approved).
function verifyUser_(idToken) {
  if (!idToken) throw new Error('Missing sign-in token');
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Invalid or expired sign-in token');
  const u = (JSON.parse(res.getContentText()).users || [])[0];
  if (!u) throw new Error('Unknown user');
  if (!u.emailVerified) throw new Error('Email not verified');
  const p = fsGet_('users/' + u.localId);
  if (!p || p.status !== 'active') throw new Error('Account is not approved');
  if (p.mustChangePassword === true) throw new Error('Choose your own password first');
  if (p.accessUntil && p.role !== 'Admin' && new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) > p.accessUntil) throw new Error('Access has ended');
  p.uid = u.localId;
  return p;
}

// ------------------------------------------------------------------ the month's data, cheaply
// People and availability come from the saved copies the app keeps (1 read each) plus only the docs
// saved since; if a copy doesn't exist yet, everything is read once.
const sinceOf_ = mark => new Date(Date.parse(mark) - SKEW_MS).toISOString();
let people_ = null;                      // per execution
function activePeople_() {
  if (people_) return people_;
  const copy = fsGet_('peopleCopy/active');
  if (copy && copy.rows && copy.mark) {
    people_ = copy.rows;
    const changed = queryWhere_('users', [['status', '==', 'active'], ['updatedAt', '>', sinceOf_(copy.mark)]]);
    Object.keys(changed).forEach(function (id) { people_[id] = changed[id]; });
  } else people_ = listUsers_();
  return people_;
}
function monthData_(m) {
  const users = activePeople_();
  const copy = fsGet_('availMonths/' + m);
  let docs;
  if (copy && copy.rows && copy.mark) {
    docs = {};
    Object.keys(copy.rows).forEach(function (k) { const d = copy.rows[k]; if (d && d.uid) docs[d.uid] = d; });
    const changed = queryWhere_('avail', [['month', '==', m], ['updatedAt', '>', sinceOf_(copy.mark)]]);
    Object.keys(changed).forEach(function (k) { if (changed[k].uid) docs[changed[k].uid] = changed[k]; });
  } else docs = queryAvail_(m);
  if (m >= CFG.APP_START_MONTH) docs = withBookings_(m, docs);
  const n = daysIn_(m), states = {};
  Object.keys(docs).forEach(function (uid) {
    // A record with the wrong kind of data in it is left out, so it can't stop the whole month.
    try { states[uid] = docStates_(docs[uid], n); } catch (e) { console.warn('Skipped a bad record: ' + uid); delete docs[uid]; }
  });
  return { users: users, docs: docs, states: states };
}

// From APP_START_MONTH on the bookings have their own records (bookings/{uid}_{month}); avail holds the free days, and any
// booking made before that change. Both are read as one, like the app does.
function joinBookings_(a, b) {
  if (!b) return a;
  const list = function (d, k) { return d && Array.isArray(d[k]) ? d[k] : []; }, inB = list(b, 'soft').concat(list(b, 'conf'));
  const conf = list(a, 'conf').filter(function (x) { return inB.indexOf(x) < 0; }).concat(list(b, 'conf'));
  const soft = list(a, 'soft').filter(function (x) { return inB.indexOf(x) < 0; }).concat(list(b, 'soft')).filter(function (x) { return conf.indexOf(x) < 0; });
  const out = {};
  Object.keys(b).forEach(function (k) { out[k] = b[k]; });
  Object.keys(a || {}).forEach(function (k) { out[k] = a[k]; });
  out.conf = conf; out.soft = soft;
  out.avail = list(a, 'avail').concat(conf, soft);
  out.updatedAt = [(a && a.updatedAt) || '', b.updatedAt || ''].sort().pop();
  out.bookedBy = b.updatedBy || ''; out.bookedAt = b.updatedAt || '';
  return out;
}
function withBookings_(m, docs) {
  const copy = fsGet_('bookingMonths/' + m), bk = {};
  if (copy && copy.rows && copy.mark) {
    Object.keys(copy.rows).forEach(function (k) { const d = copy.rows[k]; if (d && d.uid) bk[d.uid] = d; });
    let changed;
    // Its index may not be made yet: then the month's bookings are read whole.
    // v7.3.4: a copy that goes by the database's own time is topped up by that time, so a phone with a wrong clock can't hide a booking.
    try {
      changed = queryWhere_('bookings', [['month', '==', m], copy.by === 'chg' ? ['chg', '>', { ts: new Date(Date.parse(copy.mark) - CHG_SKEW_MS).toISOString() }]
        : ['updatedAt', '>', sinceOf_(copy.mark)]]);
    }
    catch (e) { changed = {}; queryCol_('bookings', 'month', m).forEach(function (d) { if (d.uid) changed[d.uid] = d; }); }
    Object.keys(changed).forEach(function (k) { if (changed[k].uid) bk[changed[k].uid] = changed[k]; });
  } else queryCol_('bookings', 'month', m).forEach(function (d) { if (d.uid) bk[d.uid] = d; });
  Object.keys(bk).forEach(function (uid) { docs[uid] = joinBookings_(docs[uid] || null, bk[uid]); });
  return docs;
}
// The month's shows and calls: read once in a run (the Sheet first, then the emails), one read each.
const jobs_ = {};
function monthJobs_(m, fresh) { return !fresh && jobs_[m] ? jobs_[m] : (jobs_[m] = queryCol_('jobs', 'month', m)); }
// One person's month for the emails and phone alerts.
function monthDoc_(key) {
  const a = fsGet_('avail/' + key);
  return key.slice(-7) >= CFG.APP_START_MONTH ? joinBookings_(a, fsGet_('bookings/' + key)) : a;
}

function docStates_(doc, n) {
  const has = function (k, d) { return !!doc && Array.isArray(doc[k]) && doc[k].indexOf(d) >= 0; };
  let s = '';
  for (let i = 1; i <= n; i++) {
    const d = (i < 10 ? '0' : '') + i;
    s += has('conf', d) ? 'C' : has('soft', d) ? 'S' : has('avail', d) ? 'A' : '-';
  }
  return s;
}


const list_ = function (x) { return Array.isArray(x) ? x : []; };
const monthKey_ = d => d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
const daysIn_ = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
const nameOf_ = (u, doc) => (u && (u.displayName || String(u.email || '').split('@')[0])) || (doc && doc.name) || '?';
const casualOf_ = (u, doc) => (u && u.casualId) || (doc && doc.casualId) || '';

// Text typed by people (names, show titles, venues...) must never become a Sheets formula:
// a leading = + - @ would make Sheets run it (e.g. =IMPORTDATA to leak data). Prefix ' so it stays text.
function cell_(v) {
  if (typeof v !== 'string') return v;
  return /^[=+\-@]/.test(v) && v !== '-' ? "'" + v : v;
}

// a lighter version of a colour, for the spacer rows under a show
function lighten_(hex) {
  const n = parseInt(hex.slice(1), 16), mix = function (c) { return Math.round(c + (255 - c) * 0.7); };
  return '#' + [mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)].map(function (c) { return ('0' + c.toString(16)).slice(-2); }).join('');
}

const hm_ = t => !t ? '' : t === '23:59' ? '0000' : String(t).replace(':', '');   // 24-hour like the team's sheet; midnight = 0000

// ------------------------------------------------------------------ 3rd Sheet: compiled shows (one-way)
// Rebuilt from the app's data on every sync, so edits, new bookings and removals always show the latest.
// Don't edit it by hand - it's overwritten. Layout follows the team's existing monthly sheet:
// week blocks (Sunday-Saturday), names + IDs on the left, each show as a venue-coloured block
// (name / time / manpower) with the booked crew underneath, maintenance calls at the bottom.
function writeShowsSheet_(m, mergedByUid, users, docs, appSet) {
  const book = showsBook_(appSet);
  const y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1, n = daysIn_(m);
  const tab = safeTab_(m);
  const jobs = monthJobs_(m, true).filter(function (j) { return j && /^\d{4}-\d{2}-\d{2}$/.test(j.date || ''); });
  // v7.0: colours and hidden months come from the app's Settings (settings/app: sheetColors, publishedMonths), read once in doPost.
  const sc = appSet.sheetColors || {};
  const hexOf = (k, dflt) => /^#[0-9a-fA-F]{6}$/.test(sc[k] || '') ? sc[k] : dflt;
  const COL_CONFIRMED = hexOf('CONFIRMED', CFG.CONFIRMED_COLOR), COL_SOFT = hexOf('SOFT', CFG.SOFT_COLOR), COL_TBC = hexOf('TBC_TX', CFG.TBC_COLOR);
  const TX_CONFIRMED = hexOf('CONFIRMED_TX', '#000000'), TX_SOFT = hexOf('SOFT_TX', '#000000');
  const COLS = 9;                                                   // A name, B ID, C..I Sun..Sat
  const dd = d => (d < 10 ? '0' : '') + d;
  const stateOf = (uid, d) => ((mergedByUid[uid] || '')[d - 1]) || '-';
  const nameOf = uid => nameOf_(users[uid], docs[uid]);
  const venueOf = j => {
    if (j.kind === 'maint') return 'MAINT';
    const v = String(j.venue || '').toLowerCase();
    const hit = CFG.VENUES.filter(function (x) { return x.name.toLowerCase() === v || x.match.some(function (k) { return v.indexOf(k) >= 0; }); })[0];
    return hit ? hit.name : 'OTHER';
  };
  const baseVenueCfg = k => k === 'MAINT' ? CFG.MAINT_COLOR : k === 'OTHER' ? CFG.OTHER_VENUE : CFG.VENUES.filter(function (x) { return x.name === k; })[0];
  // the app's Settings can set each venue group's show block (K), faint background band (K_BG) and text (K_TX)
  const venueCfg = k => {
    const b = baseVenueCfg(k), c = sc[k], bg = sc[k + '_BG'], ok = x => /^#[0-9a-fA-F]{6}$/.test(x || '');
    return { color: ok(c) ? c : b.color, tint: ok(bg) ? bg : ok(c) ? lighten_(c) : b.tint, tx: hexOf(k + '_TX', '#000000') };
  };
  const shortVenue = v => String(v || '').replace(/\bStudio\b\s*/gi, 'STU ').replace(/\bGallery\b\s*/gi, 'GAL ').replace(/\s+/g, ' ').trim();   // "Studio 1-3, 4" -> "STU 1-3, 4"
  // v7.0: each show keeps its own Soft / Confirmed per person (crew entry st); older entries follow the day
  const effOf = (c, day) => { const d = stateOf(c.uid, day); return d === 'S' || d === 'C' ? (c.st === 'S' || c.st === 'C' ? c.st : d) : d; };
  const callTimes = c => (c.ct || []).map(function (w) { return '(' + (w.label ? w.label + '/' : '') + hhmm(w.from) + '-' + hhmm(w.to) + ')'; }).join(' ');
  const bands = CFG.VENUES.map(function (x) { return x.name; }).concat(['OTHER', 'MAINT']);
  const hhmm = t => t === '23:59' ? '0000' : String(t || '').replace(':', '');   // midnight shown as 0000 like the team's sheet

  // Each job -> a list of [text, background, fontColour, bold] lines.
  function block(j) {
    const day = +j.date.slice(8, 10);
    const crew = list_(j.crew).filter(function (c) { return ['S', 'C'].indexOf(effOf(c, day)) >= 0; });
    const confirmed = crew.length > 0 && crew.every(function (c) { return effOf(c, day) === 'C'; });
    const vc = venueCfg(venueOf(j));
    const lines = [];
    if (j.kind === 'maint') {
      lines.push([j.title || 'Maintenance', vc.color, vc.tx, true]);
      if (j.start) lines.push([hhmm(j.start) + ' - ' + hhmm(j.end), vc.color, vc.tx, false]);
    } else {
      // v7.1: the title is plain. "TBC" goes on the time line until the show's "Call time confirmed" is ticked, and on the manpower
      // line until every booked crew member is confirmed; a TBC line is written in the TBC text colour.
      const numbered = venueOf(j) === 'GAL/STU' && j.venue ? ' (' + shortVenue(j.venue) + ')' : '';
      lines.push([j.title + numbered, vc.color, vc.tx, true]);
      lines.push([hhmm(j.start) + ' - ' + hhmm(j.end) + (+j.breakH > 0 ? ' (' + (+j.breakH) + 'H)' : (j.notes && /^\(?\d+(\.\d+)?h\)?$/i.test(j.notes) ? ' (' + j.notes.replace(/[()]/g, '').toUpperCase() + ')' : '')) + (j.ctOk ? '' : ' TBC'), vc.color, j.ctOk ? vc.tx : COL_TBC, false]);
      if ((j.manpower || []).length) lines.push([j.manpower.map(function (x) { return x.qty + x.role; }).join(', ') + (confirmed ? '' : ' TBC'), vc.color, confirmed ? vc.tx : COL_TBC, false]);
      if (j.sheetNote) lines.push([(String(j.sheetNote).charAt(0) === '*' ? '' : '*') + j.sheetNote, vc.color, vc.tx, false]);
    }
    // "Name ROLE" - cyan when confirmed, yellow when soft booked.
    crew.forEach(function (c) {
      lines.push([[(c.name || nameOf(c.uid)) + (c.role ? ' ' + c.role : ''), c.intern ? '(Intern)' : '', callTimes(c), c.gear || ''].filter(Boolean).join(' '), effOf(c, day) === 'C' ? COL_CONFIRMED : COL_SOFT, effOf(c, day) === 'C' ? TX_CONFIRMED : TX_SOFT, false]);
    });
    lines.push(['', vc.tint, vc.tx, false]);                       // spacer
    return { band: venueOf(j), lines: lines };
  }
  const blocksByDate = {};
  jobs.slice().sort(function (a, b) { return String(a.start).localeCompare(String(b.start)); }).forEach(function (j) {
    let b = null;
    try { b = block(j); } catch (e) { console.warn('Skipped a show that could not be drawn: ' + ((e && e.message) || e)); }
    if (b) (blocksByDate[j.date] = blocksByDate[j.date] || []).push(b);
  });

  const vals = [], bgs = [], fcs = [], fws = [], merges = [];
  const row = (v, bg, fc, fw) => { vals.push(v); bgs.push(bg); fcs.push(fc); fws.push(fw); };
  const blank = c => Array(COLS).fill(c === undefined ? '' : c);
  // Rows 1-3: legend, title, weekday names
  const leg = CFG.VENUES.concat([]);
  row([leg[0] ? leg[0].name : '', leg[1] ? leg[1].name : '', y && Utilities.formatDate(new Date(y, mo, 1), Session.getScriptTimeZone(), 'MMMM yyyy'), '', '', '', '', '', ''],
    [leg[0] ? venueCfg(leg[0].name).color : null, leg[1] ? venueCfg(leg[1].name).color : null, '#000000', '#000000', '#000000', '#000000', '#000000', '#000000', '#000000'],
    ['#000000', '#000000', '#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff'], blank('bold'));
  row([leg[2] ? leg[2].name : '', leg[3] ? leg[3].name : '', '', '', '', '', '', '', ''],
    [leg[2] ? venueCfg(leg[2].name).color : null, leg[3] ? venueCfg(leg[3].name).color : null, '#000000', '#000000', '#000000', '#000000', '#000000', '#000000', '#000000'], blank('#000000'), blank('normal'));
  merges.push([1, 3, 2, 7]);
  row(['Name', 'ID No.', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], blank('#fce5cd'), blank('#000000'), blank('normal'));

  // Week blocks
  const first = new Date(y, mo, 1);
  let start = 1 - first.getDay();                                   // Sunday on/before the 1st
  let week = 1;
  while (start <= n) {
    const days = [];
    for (let k = 0; k < 7; k++) days.push(start + k);
    const inMonth = d => d >= 1 && d <= n;
    // Left-hand list: everyone CONFIRMED to work this week - shows AND maintenance calls (soft bookings left out),
    // each person once, sorted by ID No. like the team's sheet.
    const firstShow = {};
    jobs.slice().sort(function (a, b) { return (a.date + a.start).localeCompare(b.date + b.start); })
      .forEach(function (j) {
        const d = +j.date.slice(8, 10);
        if (days.indexOf(d) < 0 || !inMonth(d)) return;
        list_(j.crew).forEach(function (c) {
          if (effOf(c, d) === 'C' && !(c.uid in firstShow)) firstShow[c.uid] = Object.keys(firstShow).length;
        });
      });
    const idOf = uid => casualOf_(users[uid], docs[uid]);
    const people = Object.keys(firstShow).sort(function (a, b) {
      return idOf(a).localeCompare(idOf(b), undefined, { numeric: true }) || nameOf(a).localeCompare(nameOf(b));
    });
    // Lay out each day's column: bands in venue order, each band as tall as its tallest day
    const cols = days.map(function () { return []; });
    bands.forEach(function (band) {
      const per = days.map(function (d) {
        if (!inMonth(d)) return [];
        return [].concat.apply([], (blocksByDate[m + '-' + dd(d)] || []).filter(function (b) { return b.band === band; }).map(function (b) { return b.lines; }));
      });
      const h = Math.max.apply(null, per.map(function (p) { return p.length; }));
      if (!h) return;
      const tint = venueCfg(band).tint;
      per.forEach(function (lines, k) {
        for (let i = 0; i < h; i++) cols[k].push(lines[i] || ['', inMonth(days[k]) ? tint : '#999999', '#000000', false]);
      });
    });
    const height = Math.max(people.length, cols[0].length, 6);
    row(['Week ' + week, '', ...days.map(function (d) { return inMonth(d) ? d : ''; })],
      ['#fce5cd', '#fce5cd', ...days.map(function (d) { return inMonth(d) ? '#fce5cd' : '#999999'; })], blank('#000000'), blank('bold'));
    merges.push([vals.length, 1, 1, 2]);
    for (let i = 0; i < height; i++) {
      const uid = people[i];
      const v = [uid ? nameOf(uid) : '', uid ? casualOf_(users[uid], docs[uid]) : ''], bg = [null, null], fc = ['#000000', '#000000'], fw = ['normal', 'normal'];
      days.forEach(function (d, k) {
        const cell = cols[k][i];
        if (!inMonth(d)) { v.push(''); bg.push('#999999'); fc.push('#000000'); fw.push('normal'); }
        else if (cell) { v.push(cell[0]); bg.push(cell[1]); fc.push(cell[2]); fw.push(cell[3] ? 'bold' : 'normal'); }
        else { v.push(''); bg.push(null); fc.push('#000000'); fw.push('normal'); }
      });
      row(v, bg, fc, fw);
    }
    start += 7; week++;
  }

  // The whole month is worked out above before the tab is touched. The new text then goes over the old in one step, and only the
  // rows left over below are cleared: a script stopped half-way leaves an old or plain-looking tab, never a blank one.
  if (vals.length < 9 || vals.some(function (r) { return r.length !== COLS; })) throw new Error('The month could not be put together');
  let sh = book.getSheetByName(tab);
  if (!sh) sh = book.insertSheet(tab);
  sh.getRange(1, 1, sh.getMaxRows(), Math.min(sh.getMaxColumns(), COLS)).breakApart();
  if (sh.getMaxRows() < vals.length) sh.insertRowsAfter(sh.getMaxRows(), vals.length - sh.getMaxRows());
  const rg = sh.getRange(1, 1, vals.length, COLS);
  rg.clearFormat();
  // Typed text such as 12/12 or 007 stays text; only the day numbers are numbers.
  rg.setNumberFormats(vals.map(function (row) { return row.map(function (v) { return typeof v === 'number' ? '0' : '@'; }); }));
  rg.setValues(vals.map(function (row) { return row.map(cell_); })).setBackgrounds(bgs).setFontColors(fcs).setFontWeights(fws).setFontSize(9).setVerticalAlignment('middle');
  if (sh.getMaxRows() > vals.length) sh.getRange(vals.length + 1, 1, sh.getMaxRows() - vals.length, sh.getMaxColumns()).clear();
  merges.forEach(function (x) { sh.getRange(x[0], x[1], x[2], x[3]).merge(); });
  sh.getRange(1, 3).setFontSize(16).setHorizontalAlignment('center');
  sh.getRange(1, 1, 3, 2).setHorizontalAlignment('center');
  sh.getRange(3, 3, 1, 7).setHorizontalAlignment('center');
  sh.setColumnWidth(1, 110); sh.setColumnWidth(2, 75); sh.setColumnWidths(3, 7, 150);
  sh.setFrozenRows(3);
  rg.setBorder(true, true, true, true, true, false, '#bbbbbb', SpreadsheetApp.BorderStyle.SOLID);
  // Only a published month gets here (doPost): a tab hidden while the month was hidden is shown again.
  try {
    if (sh.isSheetHidden()) sh.showSheet();
    const none = book.getSheetByName(NONE_TAB_);
    if (none && !none.isSheetHidden()) none.hideSheet();
  } catch (e) { /* leave as it is */ }
  sh.getRange(1, 1).setNote(MARK_ + ' from the app - edits here are overwritten. Updated ' + new Date().toLocaleString());
}


// A cancellation leaves nothing to look up, so its notice counts only if that person's month really was saved around then.
function reallyChanged_(doc, x, booker) {
  if (!doc) return false;
  const at = Date.parse(doc.bookedAt || doc.updatedAt || ''), t = typeof x.t === 'number' ? x.t : Date.now(), by = String(doc.bookedBy || doc.updatedBy || '').toLowerCase();
  if (!at) return false;
  return at >= t - 15 * 60000 && (by === String(booker.email || '').toLowerCase() || at > t);
}

// ------------------------------------------------------------------ who may be told, and only once (v7.3.4)
// A message is first claimed (marked "being sent"), then sent, then marked sent. So two requests at the same time, or a run that Google stops
// half-way, never tell anyone twice. A claim that stays "being sent" longer than a run can last is not sent again: nobody can know whether it
// went out, so the booker is told to ask that person.
const RUN_MAX_MS_ = 7 * 60000, KEEP_S_ = 21600;
function cache_() { try { return CacheService.getScriptCache(); } catch (e) { console.warn('Script cache unavailable: ' + e); return null; } }
// { mark: 'mine' | 'done' | 'busy' | 'unsure' }
function claim_(marks) {
  const out = {}, cache = cache_(), take = {};
  if (!cache || !marks.length) { marks.forEach(function (k) { out[k] = 'mine'; }); return out; }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const was = cache.getAll(marks) || {};
    marks.forEach(function (k) {
      const v = String(was[k] || '');
      out[k] = !v ? 'mine' : v.charAt(0) !== 's' ? 'done' : Date.now() - (+v.slice(1) || 0) < RUN_MAX_MS_ ? 'busy' : 'unsure';
      if (out[k] === 'mine') take[k] = 's' + Date.now();
    });
    if (Object.keys(take).length) cache.putAll(take, KEEP_S_);
  } catch (e) { console.warn('Script cache unavailable: ' + e); marks.forEach(function (k) { out[k] = out[k] || 'mine'; }); }
  finally { lock.releaseLock(); }
  return out;
}
function claimed_(marks, sent) {
  const cache = cache_(), all = {};
  if (!cache || !marks.length) return;
  marks.forEach(function (k) { all[k] = '1'; });
  try { if (sent) cache.putAll(all, KEEP_S_); else cache.removeAll(marks); } catch (e) { console.warn('Script cache unavailable: ' + e); }
}
// Asked again right before each message, because a run can last minutes: is this person still with us?
function mayTell_(uid) {
  const u = fsGet_('users/' + uid);
  if (!u || u.status !== 'active') return null;
  if (u.accessUntil && u.role !== 'Admin' && new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) > u.accessUntil) return null;
  return u;
}
// ...and is the notice still what is saved, in a month that is still published?
const FRESH_MS_ = 20000;
function stillSo_(uid, notes, docs, readAt) {
  const app = fsGet_('settings/app') || {};
  return notes.filter(function (x) {
    if (monthHidden_(x.month, app)) return false;
    const key = uid + '_' + x.month;
    if (Date.now() - readAt[key] > FRESH_MS_) { docs[key] = monthDoc_(key); readAt[key] = Date.now(); }
    const now = docStates_(docs[key], daysIn_(x.month))[x.day - 1];
    return now === x.now || (x.now !== 'S' && x.now !== 'C' && now !== 'S' && now !== 'C');
  });
}

// ------------------------------------------------------------------ phone notifications (v7.0, Firebase Cloud Messaging, free)
// Each person opts in once on their phone (the app saves a notification address in prefs/{uid}, 1 write). When a booker changes someone's
// booking the notice is checked against the saved state like the email is, and ONLY that person gets a short message (about 1 read each).
// Repeated notices are skipped for 6 hours (script cache) like emails. Nothing is ever written back to the app.
function pushNotices_(notices, booker) {
  const byUid = {}, docs = {}, readAt = {};
  notices.forEach(function (x) {
    if (!x || !/^[A-Za-z0-9_-]{1,128}$/.test(String(x.uid)) || !/^\d{4}-\d{2}$/.test(String(x.month)) || !(x.day >= 1 && x.day <= 31)) return;
    if (x.uid === booker.uid) return;
    const key = x.uid + '_' + x.month;
    if (!(key in docs)) { docs[key] = monthDoc_(key); readAt[key] = Date.now(); }
    const now = docStates_(docs[key], daysIn_(x.month))[x.day - 1];
    if (now !== (x.now === 'S' || x.now === 'C' ? x.now : '-') && !(x.now === '-' && now === 'A')) return;
    if (x.now === '-' && !reallyChanged_(docs[key], x, booker)) return;
    (byUid[x.uid] = byUid[x.uid] || []).push({ month: x.month, day: +x.day, now: now, t: typeof x.t === 'number' ? Math.floor(x.t) : (docs[key] && docs[key].updatedAt) || '' });
  });
  const out = { sent: 0, noPhone: 0, failed: 0 };
  Object.keys(byUid).forEach(function (uid) {
    let forget = function () {}, asked = false;
    // each person on their own: an answer that fails to come for one never stops the others
    try {
      const prefs = fsGet_('prefs/' + uid);
      if (!prefs || !prefs.pushToken) { out.noPhone++; return; }
      const mark = 'pk_' + uid + '|' + byUid[uid].map(function (x) { return [x.month, x.day, x.now, x.t].join(':'); }).join(',');
      const markKey = mark.length > 240 ? mark.slice(0, 240) : mark;
      if (claim_([markKey])[markKey] !== 'mine') return;
      forget = function () { claimed_([markKey], false); };
      if (!mayTell_(uid)) return forget();
      byUid[uid] = stillSo_(uid, byUid[uid], docs, readAt);
      if (!byUid[uid].length) return forget();
      const m = byUid[uid][0].month, date = m + '-' + ('0' + byUid[uid][0].day).slice(-2);
      const when = Utilities.formatDate(new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, byUid[uid][0].day), Session.getScriptTimeZone(), 'EEE d MMM');
      const what = byUid[uid][0].now === 'S' ? 'Soft booked' : byUid[uid][0].now === 'C' ? 'Confirmed' : 'Booking cancelled';
      const jobs = ['S', 'C'].indexOf(byUid[uid][0].now) < 0 ? [] : monthJobs_(m).filter(function (j) { return j.date === date && (j.crewUids || []).indexOf(uid) >= 0; });
      const body = what + ': ' + when + (jobs.length ? ' - ' + jobs.map(function (j) { return j.title; }).join(' + ') : '') + (byUid[uid].length > 1 ? ' (+' + (byUid[uid].length - 1) + ' more)' : '');
      asked = true;
      const r = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/messages:send', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        payload: JSON.stringify({ message: { token: prefs.pushToken, data: { title: 'Your bookings were updated', body: body.slice(0, 160), url: CFG.APP_URL ? CFG.APP_URL + '#availability' : '' }, webpush: { headers: { Urgency: 'high', TTL: '3600' } } } })
      });
      if (r.getResponseCode() >= 200 && r.getResponseCode() < 300) { out.sent++; claimed_([markKey], true); }
      else { out.failed++; forget(); console.warn('Push refused (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 200)); }
    } catch (e) { out.failed++; if (!asked) forget(); /* asked but no answer: it may have arrived, so it stays claimed */ console.warn('Push failed: ' + ((e && e.message) || e)); }
  });
  return out;
}

// ------------------------------------------------------------------ email (only when switched on in the app)
// notices come from the booker's app; each is checked against the person's saved availability first.
// Returns { sent, unsent, quotaOut, unsentNames, repeat, busy, unsure } (people, one email each; quotaOut = not sent because the
// daily limit was already used up; repeat = notices already emailed), or null when emails are switched off.
// A notice already emailed is not emailed again: the app re-sends its notices when a reply is lost. Each sent
// notice is remembered for 6 hours in the script cache. The key carries the time the booker's app made the notice
// (t, from app v6.6): a re-send has the same t, while the same day booked again later is a new notice with a new t, so it
// is still emailed. Notices from older apps have no t: their key carries the saved availability's updatedAt instead
// (which also changes when anything else in that person's month is saved, so a re-send can then be emailed again).
function emailNotices_(notices, booker) {
  const s = fsGet_('settings/availability');
  if (!s || s.emailOnBooking !== true) return null;
  const res = { sent: 0, unsent: 0, quotaOut: 0, unsentNames: [], repeat: 0, busy: 0, unsure: 0, unsureNames: [] };
  const missed = u => { res.unsent++; if (res.unsentNames.length < 20) res.unsentNames.push(nameOf_(u)); };
  const byUid = {}, docs = {}, readAt = {}, marks = [];
  notices.forEach(function (x) {
    if (!x || !/^[A-Za-z0-9_-]{1,128}$/.test(String(x.uid)) || !/^\d{4}-\d{2}$/.test(String(x.month)) || !(x.day >= 1 && x.day <= 31)) return;
    if (x.uid === booker.uid) return;                                  // your own change
    const key = x.uid + '_' + x.month;
    if (!(key in docs)) { docs[key] = monthDoc_(key); readAt[key] = Date.now(); }
    const now = docStates_(docs[key], daysIn_(x.month))[x.day - 1];
    if (now !== (x.now === 'S' || x.now === 'C' ? x.now : '-') && !(x.now === '-' && now === 'A')) return;   // not what's saved: ignore
    if (x.now === '-' && !reallyChanged_(docs[key], x, booker)) return;       // "cancelled" for a booking nobody touched
    const at = typeof x.t === 'number' && isFinite(x.t) && x.t > 0 ? 't' + Math.floor(x.t) : docs[key] && docs[key].updatedAt;
    const mark = at ? 'bk_' + [x.uid, x.month, +x.day, now, at].join('|') : '';
    if (mark && marks.indexOf(mark) >= 0) return;                     // the same notice twice in one request
    if (mark) marks.push(mark);
    (byUid[x.uid] = byUid[x.uid] || []).push({ month: x.month, day: +x.day, now: now, mark: mark });
  });
  let off = false;
  Object.keys(byUid).forEach(function (uid) {
    // Claimed person by person, just before the email: if Google stops this run, only the person being emailed at that moment is uncertain.
    let state;
    try { state = claim_(byUid[uid].map(function (x) { return x.mark; }).filter(Boolean)); }
    catch (e) { console.warn('Booking email waits: ' + e); res.busy += byUid[uid].length; return; }      // the lock was not free: the app asks again
    const keep = byUid[uid].filter(function (x) { return !x.mark || state[x.mark] === 'mine'; });
    if (byUid[uid].some(function (x) { return x.mark && state[x.mark] === 'unsure'; })) {
      const who = activePeople_()[uid];
      res.unsure++; if (res.unsureNames.length < 20 && who) res.unsureNames.push(nameOf_(who));
    }
    // an earlier request has claimed it and may still be sending: the app keeps the notice and asks again, until it is known what became of it
    const busy = byUid[uid].filter(function (x) { return x.mark && state[x.mark] === 'busy'; }).length;
    res.busy += busy;
    res.repeat += byUid[uid].length - keep.length - busy;
    if (!keep.length) return;
    byUid[uid] = keep;
    const mine = keep.map(function (x) { return x.mark; }).filter(Boolean), forget = function () { claimed_(mine, false); };
    let u, asked = false;
    try {
      // Asked again for each person: the switch, the person, and what is saved now.
      if (!off && (fsGet_('settings/availability') || {}).emailOnBooking !== true) off = true;
      u = off ? null : mayTell_(uid);
      if (!u || !u.email || /@/.test(u.email) === false || u.email.toLowerCase().endsWith('@' + CFG.USERNAME_DOMAIN)) return forget();
      if (MailApp.getRemainingDailyQuota() < 1) { console.warn('Email quota used up for today'); res.quotaOut++; forget(); return missed(u); }
      byUid[uid] = stillSo_(uid, byUid[uid], docs, readAt);
      if (!byUid[uid].length) return forget();
      const lines = byUid[uid].map(function (x) { return bookingLine_(uid, x.month, x.day, x.now, monthJobs_(x.month)); });
      asked = true;
      MailApp.sendEmail({
        to: u.email,
        subject: 'Your bookings were updated (' + byUid[uid].length + ')',   // a number only: nothing typed by people
        htmlBody: '<p>Hi ' + html_(u.displayName || '') + ',</p><p>Your bookings changed:</p><ul>' + lines.join('') + '</ul>' +
          (CFG.APP_URL ? '<p><a href="' + html_(CFG.APP_URL) + '#availability">Open your availability</a></p>' : '') +
          '<p style="color:#888">Sent automatically by Showbase.</p>'
      });
    } catch (err) {
      // The database did not answer before the email was even tried: the app keeps the notice and asks again. (A notice without a mark can't be
      // recognised when it comes again, so that one is only counted.)
      if (!asked && mine.length === keep.length) { console.warn('Booking email waits: ' + ((err && err.message) || err)); forget(); res.busy += mine.length; return; }
      // Google refused the email itself, e.g. the daily limit ran out mid-batch. Count it and carry on: failing the whole request
      // would make the app send it again.
      console.warn('Booking email not sent: ' + ((err && err.message) || err));
      forget();
      return missed(u || activePeople_()[uid] || {});
    }
    res.sent++;
    claimed_(mine, true);
  });
  return res;
}

// One line of a booking email: the day, Soft booked / Confirmed / cancelled, and the shows and calls the person is on that day.
function bookingLine_(uid, m, day, now, jobs) {
  const d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, day);
  const when = Utilities.formatDate(d, Session.getScriptTimeZone(), 'EEE d MMM yyyy');
  const what = now === 'S' ? 'Soft booked' : now === 'C' ? 'Confirmed' : 'Booking cancelled';
  const date = m + '-' + ('0' + day).slice(-2);
  const mine = (now === 'S' || now === 'C') ? jobs.filter(function (j) { return j.date === date && (j.crewUids || []).indexOf(uid) >= 0; }) : [];
  const st = function (j) { const c = list_(j.crew).filter(function (x) { return x.uid === uid; })[0] || {}; return c.st === 'S' || c.st === 'C' ? c.st : now; };
  const each = mine.some(function (j) { return st(j) !== now; });      // v7.3.4: not all the same: say it for each show or call
  const detail = mine.map(function (j) {
    const c = list_(j.crew).filter(function (x) { return x.uid === uid; })[0] || {}, role = c.role || '';
    const own = list_(c.ct).map(function (w) { return (w.label ? w.label + ' ' : '') + hm_(w.from) + '-' + hm_(w.to); }).join(', ');
    return j.title + ', ' + hm_(j.start) + (j.end ? '-' + hm_(j.end) : '') + (j.venue ? ' @ ' + j.venue : '') + (role ? ' (you: ' + role + (c.intern ? ', intern' : '') + ')' : '') + (own ? ' - your call: ' + own : '') + (c.gear ? ' - gear: ' + c.gear : '') + (each ? ' - ' + (st(j) === 'C' ? 'Confirmed' : 'Soft booked') : '');
  }).join('; ');
  return '<li><b>' + html_(when) + '</b> - ' + (each ? 'Your bookings' : what) + (detail ? ': ' + html_(detail) : '') + '</li>';
}

// v7.3: "Email each person one summary" at Publish. { action: "summary", idToken, month: "2027-01", run, retry }
// One email per booked person with all their days in the month from today on. Asked for only by someone who may publish, and sent only
// while booking emails are switched on and the month is published. run = which Publish it belongs to. Who was emailed is kept in the script's own
// properties: "being sent" before the email, "sent" after it. Asking again (a lost reply, or "Send the rest" the next day) reaches only those
// still waiting; retry also tries the addresses Google refused. Nobody can know about an email that was stopped in the middle, so it is never
// sent again: the reply names that person.
// round = one press of "Send the rest": an address refused in this round is not tried again in it, so asking again goes on with the others.
// Answers { ok, sent, more, left, names, failed, failedCount, unsure, unsureCount, hidden }: more = ask again straight away; left / names = not emailed,
// the daily limit is used up; failed / unsure = names (at most 20, the count is the true number); hidden = the month was hidden on the way, so it stopped.
const SUMMARY_AT_ONCE_ = 40, SUMMARY_PARTS_ = 8;
function summary_(me, body) {
  const m = String(body.month || ''), run = Math.floor(+body.run) || 0, round = Math.floor(+body.round) || 0, av = (me.perm && me.perm.avail) || {};
  if (!(me.role === 'Admin' || (me.role === 'Co-Admin' && av.book === true && av.publish === true))) throw new Error('Not allowed');
  if (!realMonth_(m) || !run) throw new Error('Unknown month');
  if (monthHidden_(m, fsGet_('settings/app') || {})) throw new Error('That month is hidden');
  const s = fsGet_('settings/availability');
  if (!s || s.emailOnBooking !== true) return { ok: true, off: true, sent: 0, left: 0, names: [] };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);                      // two requests at once would email the same people
  try {
    const props = PropertiesService.getScriptProperties(), key = 'summary_' + m;
    const read = function (k) { try { return JSON.parse(props.getProperty(k) || 'null'); } catch (e) { return null; /* unreadable: a new list */ } };
    const was = read(key);
    if (was && was.run > run) return { ok: true, sent: 0, left: 0, names: [] };     // a later Publish has taken over
    // The list is kept in parts, because one property holds little. Each part says which run it belongs to. A list begun by the script
    // before 7.3.4 (done: the first 8 letters of each person) still counts for its own run.
    const oldDone = was && was.run === run && Array.isArray(was.done) ? was.done : [], parts = [];
    if (!was || was.run !== run) props.setProperty(key, JSON.stringify({ run: run }));
    for (let i = 0; i < SUMMARY_PARTS_; i++) { const p = read(key + '_' + i); parts.push(p && p.run === run && p.st ? p.st : {}); }
    const partOf = function (uid) { let h = 0; for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) % 100003; return h % SUMMARY_PARTS_; };
    const stateOf = function (uid) { return parts[partOf(uid)][uid] || (oldDone.indexOf(uid.slice(0, 8)) >= 0 ? '1' : ''); };
    const mark = function (uid, st) { const i = partOf(uid); if (st) parts[i][uid] = st; else delete parts[i][uid]; props.setProperty(key + '_' + i, JSON.stringify({ run: run, st: parts[i] })); };
    const data = monthData_(m), now = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const names = function (list) { return list.slice(0, 20).map(function (x) { return nameOf_(x.u); }); };
    const daysOf = function (states) {
      return states.split('').map(function (st, i) { return { day: i + 1, st: st }; })
        .filter(function (x) { return (x.st === 'S' || x.st === 'C') && m + '-' + ('0' + x.day).slice(-2) >= now; });
    };
    const everyone = Object.keys(data.states).map(function (uid) {
      return { uid: uid, u: data.users[uid], days: daysOf(data.states[uid]) };
    }).filter(function (x) {
      const mail = x.u && String(x.u.email || '');
      return x.days.length && mail && /@/.test(mail) && !mail.toLowerCase().endsWith('@' + CFG.USERNAME_DOMAIN) && x.uid !== me.uid;
    });
    // "f" = refused; with a number: in which round of trying again
    const refused = body.retry === true && round ? 'f' + round.toString(36) : 'f';
    // Only one run at a time gets here (the lock), so "being sent" now means that an earlier one was stopped in the middle.
    everyone.forEach(function (x) { if (stateOf(x.uid) === 's') mark(x.uid, 'u'); });
    const due = everyone.filter(function (x) { const st = stateOf(x.uid); return !st || (st.charAt(0) === 'f' && body.retry === true && !(round && st === refused)); });
    const answer = function (o) {
      const bad = everyone.filter(function (x) { return stateOf(x.uid).charAt(0) === 'f'; }), un = everyone.filter(function (x) { return stateOf(x.uid) === 'u'; });
      if (bad.length) { o.failed = names(bad); o.failedCount = bad.length; }
      if (un.length) { o.unsure = names(un); o.unsureCount = un.length; }
      return o;
    };
    if (!due.length) return answer({ ok: true, sent: 0, left: 0, names: [] });
    const jobs = monthJobs_(m, true), title = MONTHS[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4);
    let sent = 0, stop = false, hidden = false;
    for (let i = 0; i < due.length && i < SUMMARY_AT_ONCE_; i++) {
      const x = due[i];
      // Asked again before every email: still published, still switched on, and the person still with us?
      if (monthHidden_(m, fsGet_('settings/app') || {})) { hidden = true; break; }
      if ((fsGet_('settings/availability') || {}).emailOnBooking !== true) return answer({ ok: true, off: true, sent: sent, left: 0, names: [] });
      const u = mayTell_(x.uid);
      if (!u || !/@/.test(String(u.email || ''))) { x.gone = true; continue; }
      if (MailApp.getRemainingDailyQuota() < 1) { stop = true; break; }
      // The list of people comes from the month's saved copy, which can still hold a booking that was deleted. The days in the email are the ones
      // saved now (2 reads for each email).
      const days = daysOf(docStates_(monthDoc_(x.uid + '_' + m), daysIn_(m)));
      if (!days.length) { x.gone = true; continue; }
      mark(x.uid, 's');
      try {
        MailApp.sendEmail({
          to: u.email,
          subject: 'Your bookings for ' + title + ' (' + days.length + ')',
          htmlBody: '<p>Hi ' + html_(u.displayName || '') + ',</p><p>' + title + ' is published. Your bookings:</p><ul>' +
            days.map(function (d) { return bookingLine_(x.uid, m, d.day, d.st, jobs); }).join('') + '</ul>' +
            (CFG.APP_URL ? '<p><a href="' + html_(CFG.APP_URL) + '#availability">Open your availability</a></p>' : '') +
            '<p style="color:#888">Sent automatically by Showbase.</p>'
        });
      } catch (err) {
        console.warn('Summary email not sent: ' + ((err && err.message) || err));
        if (MailApp.getRemainingDailyQuota() < 1) { mark(x.uid, ''); stop = true; break; }
        x.sent = true; mark(x.uid, refused);                 // an address Google refuses: named in the reply, tried again only when asked
        continue;
      }
      sent++; x.sent = true; mark(x.uid, '1');
    }
    const rest = due.filter(function (x) { return !x.sent && !x.gone; });
    return answer({ ok: true, sent: sent, more: !stop && !hidden && rest.length > 0, left: stop || hidden ? rest.length : 0,
      names: stop || hidden ? names(rest) : [], hidden: hidden || undefined });
  } finally {
    lock.releaseLock();
  }
}

// Names, show titles, venues and roles are typed by people: escape them so they show as text in the email.
function html_(v) {
  return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// ------------------------------------------------------------------ Firestore REST (as the script owner)
const FS_BASE = () => 'https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
// X-Goog-User-Project bills these calls to the Firebase project, not the script's hidden default project.
const auth_ = () => ({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Goog-User-Project': CFG.FIREBASE_PROJECT_ID });

function fsGet_(path) {
  const r = UrlFetchApp.fetch(FS_BASE() + '/' + path, { headers: auth_(), muteHttpExceptions: true });
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() !== 200) throw dbFailed_(r);
  return fromFields_(JSON.parse(r.getContentText()).fields || {});
}


function listUsers_() {
  const out = {};
  let pageToken = '';
  do {
    const r = UrlFetchApp.fetch(FS_BASE() + '/users?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''),
      { headers: auth_(), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw dbFailed_(r);
    const body = JSON.parse(r.getContentText());
    (body.documents || []).forEach(function (d) { out[d.name.split('/').pop()] = fromFields_(d.fields || {}); });
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return out;
}


function queryWhere_(col, filters) {
  const OPS = { '==': 'EQUAL', '>': 'GREATER_THAN' };
  const ff = filters.map(function (f) { return { fieldFilter: { field: { fieldPath: f[0] }, op: OPS[f[1]], value: f[2] && f[2].ts ? { timestampValue: f[2].ts } : { stringValue: f[2] } } }; });
  const r = UrlFetchApp.fetch(FS_BASE() + ':runQuery', {
    method: 'post', contentType: 'application/json', headers: auth_(), muteHttpExceptions: true,
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: col }],
      where: ff.length === 1 ? ff[0] : { compositeFilter: { op: 'AND', filters: ff } } } })
  });
  if (r.getResponseCode() !== 200) throw new Error('Firestore query failed: ' + r.getContentText());
  const out = {};
  JSON.parse(r.getContentText()).forEach(function (x) { if (x.document) out[x.document.name.split('/').pop()] = fromFields_(x.document.fields || {}); });
  return out;
}

function queryCol_(col, field, value) {
  const r = UrlFetchApp.fetch(FS_BASE() + ':runQuery', {
    method: 'post', contentType: 'application/json', headers: auth_(), muteHttpExceptions: true,
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: col }],
      where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } } } })
  });
  if (r.getResponseCode() !== 200) throw new Error('Firestore query failed: ' + r.getContentText());
  return JSON.parse(r.getContentText()).filter(function (x) { return x.document; }).map(function (x) { return fromFields_(x.document.fields || {}); });
}

function queryAvail_(m) {
  const r = UrlFetchApp.fetch(FS_BASE() + ':runQuery', {
    method: 'post', contentType: 'application/json', headers: auth_(), muteHttpExceptions: true,
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'avail' }],
      where: { fieldFilter: { field: { fieldPath: 'month' }, op: 'EQUAL', value: { stringValue: m } } } } })
  });
  if (r.getResponseCode() !== 200) throw new Error('Firestore query failed: ' + r.getContentText());
  const out = {};
  JSON.parse(r.getContentText()).forEach(function (x) {
    if (!x.document) return;
    const d = fromFields_(x.document.fields || {});
    if (d.uid) out[d.uid] = d;
  });
  return out;
}


function toValue_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue_) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'object') { const f = {}; Object.keys(v).forEach(function (k) { f[k] = toValue_(v[k]); }); return { mapValue: { fields: f } }; }
  return { stringValue: String(v) };
}
function fromValue_(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue_);
  if ('mapValue' in v) return fromFields_(v.mapValue.fields || {});
  return null;
}
function fromFields_(f) { const o = {}; Object.keys(f).forEach(function (k) { o[k] = fromValue_(f[k]); }); return o; }
