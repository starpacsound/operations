/**
 * Showbase -> GUIDES (PDF manuals kept in one Google Drive folder, shown inside the app)
 * ------------------------------------------------------------------
 * Put your guides (PDF files, or live Google Docs, which become PDFs automatically) in ONE Drive folder. Sub-folders become sections, down to 5 levels (Theatre > Front of House > ...).
 * This script lets the app list and open them for signed-in people, without anyone needing
 * a Google account or Drive access. People only need their Showbase login.
 *
 * Setup (once): Extensions > Apps Script (or script.google.com > New project), paste this file,
 * then Deploy > New deployment > Web app: Execute as "Me", Who has access "Anyone".
 * Run "setupTriggers" once (Run button) so the list refreshes by itself every hour.
 * Paste the /exec address into the app: Guides > Manage guides.
 * Deploy with the Google account that OWNS the Firebase project and the Drive folder.
 *
 * Reads: the app's own Firestore usage is zero. This script reads the caller's profile once per
 * 5 minutes per person (1 read) to check who they are. Lists and PDFs are kept on the phone.
 */

const CFG = {
  FIREBASE_API_KEY: 'AIzaSyAraFqQWYbeAf1NoRikNpyBYF98rvyxjKo',
  FIREBASE_PROJECT_ID: 'starpac-audio',
  MAX_MB: 15,               // a PDF bigger than this is listed but cannot be opened (keep guides small)
  REVIEW_MONTHS: 6          // "review by" reminder: every guide is due for a look this many months after its last update / review
};

const RELEASE = '7.3.7';    // the app compares this with its own number (Settings > Release check)
const MODES = ['all', 'roles', 'people', 'except', 'hidden'];   // who may see: everyone, chosen crew roles (SE, ST, ...), chosen people, nobody (editors only)
const CHUNK = 8000;           // letters per stored piece; everything stored is plain letters (see bigSet_), so this is bytes too

// ------------------------------------------------------------------ web app
function doGet() { return json_({ ok: true, service: 'showbase-guides', release: RELEASE }); }

// { idToken, action: "list"|"get"|"save"|"reviewed"|"refresh"|"setFolder"|"check", ... }
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const me = verifyUser_(body.idToken);
    askedTooOften_(me.uid);
    return json_(handle_(me, body));
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: sayError_(err), busy: err && err.busy ? true : undefined });
  }
}
// Messages written here are plain; Google's own technical ones go to the script's log and the person gets one short line.
function sayError_(err) { return err && err.name && err.name !== 'Error' ? 'The Guides script had a problem. Try again in a moment.' : String((err && err.message) || err); }

function handle_(me, body) {
  const a = body.action;
  if (!viewOk_(me)) throw new Error('You do not have access to Guides');
  if (a === 'list') return list_(me, body);
  if (a === 'get') return get_(me, body);
  if (a === 'who') { if (!manageOk_(me)) throw new Error('Only Admins, or Co-Admins who were given "Manage guides", can do this'); return who_(body); }
  if (a === 'check' || a === 'setFolder' || a === 'save' || a === 'reviewed' || a === 'refresh' || a === 'forget') {
    if (!manageOk_(me)) throw new Error('Only Admins, or Co-Admins who were given "Manage guides", can do this');
    if (a === 'check') return check_(me);
    return locked_(function () {
      if (a === 'setFolder') { if (me.role !== 'Admin') throw new Error('Only an Admin can choose the folder'); return setFolder_(body); }
      if (a === 'save') return save_(me, body);
      if (a === 'reviewed') return reviewed_(body);
      if (a === 'forget') { if (me.role !== 'Admin') throw new Error('Only an Admin can do this'); return forget_(me); }
      return refresh_(me, body);
    });
  }
  throw new Error('Unknown action');
}

// One person's requests in ten minutes: far above normal use, so nobody can use up the script's daily time by asking again and again.
function askedTooOften_(uid) {
  let n = 0;
  try {
    const cache = CacheService.getScriptCache(), key = 'ask_' + uid + '_' + Math.floor(Date.now() / 600000);
    n = (+cache.get(key) || 0) + 1;
    cache.put(key, String(n), 700);
  } catch (e) { /* no cache: nothing is counted */ }
  if (n > 400) throw new Error('Too many requests in a short time. Try again in a few minutes.');
}

// ------------------------------------------------------------------ who may do what
function viewOk_(me) {
  if (me.role === 'Admin') return true;
  const g = (me.perm && me.perm.guides) || null;
  return g ? g.view !== false : true;           // profiles saved before Guides existed: everyone may read
}
function manageOk_(me) {
  if (me.role === 'Admin') return true;
  // v7.3: a Member too, but only when it was ticked for them since then (before, the tick did nothing for a Member)
  return (me.role === 'Co-Admin' || me.permV >= 2) && !!(me.perm && me.perm.guides && me.perm.guides.manage === true);
}
// Who may see a guide: every setting on the way down must allow it: the guide's own, its folder's, and each folder above.
// A setting left alone is skipped. If nothing at all has been set, the guide is not shared yet (editors only).
function chain_(cfg, sec, g, byId) {
  const out = [];
  const own = g && cfg.g[g.id] && cfg.g[g.id].vis;
  if (own) out.push(own);
  let cur = sec, n = 0;
  while (cur && n++ < 10) {
    const v = cfg.s[cur.id] && cfg.s[cur.id].vis;
    if (v) out.push(v);
    cur = cur.parent ? byId[cur.parent] : null;
  }
  return out;
}
function visOk_(v, me) {
  if (!v) return true;
  if (v.mode === 'all') return true;
  if (v.mode === 'hidden') return false;
  if (v.mode === 'roles') return (v.roles || []).some(function (r) { return (me.crew || []).indexOf(r) >= 0; });
  if (v.mode === 'people') return (v.people || []).indexOf(me.uid) >= 0;
  if (v.mode === 'except') return (v.people || []).indexOf(me.uid) < 0;
  return false;
}
function canSee_(cfg, sec, g, byId, me) {
  if (manageOk_(me)) return true;
  const c = chain_(cfg, sec, g, byId);
  return c.length > 0 && c.every(function (v) { return visOk_(v, me); });
}
// Short label for the card: Hidden / Not shared yet / Everyone / SE, ST only / 3 people
function label_(c) {
  if (!c.length) return 'Not shared yet';
  if (c.some(function (v) { return v.mode === 'hidden'; })) return 'Hidden';
  const r = c.filter(function (v) { return v.mode !== 'all'; })[0];
  if (!r) return 'Everyone';
  if (r.mode === 'roles') return (r.roles || []).length ? r.roles.join(', ') + ' only' : 'No roles picked';
  if (r.mode === 'except') return 'All except ' + (r.people || []).length;
  return (r.people || []).length + ((r.people || []).length === 1 ? ' person' : ' people');
}
function byId_(idx) { const m = {}; idx.sections.forEach(function (s) { m[s.id] = s; }); return m; }

// ------------------------------------------------------------------ list / get
function list_(me, body) {
  const mgr = manageOk_(me);            // editors always get everything, marked with who can see it
  let idx = bigGet_('IDX');
  const folder = PropertiesService.getScriptProperties().getProperty('FOLDER_ID');
  if (!folder) return { ok: true, folderSet: false, me: { manage: mgr }, sections: [], ver: 'none' };
  if (!idx) idx = scan_();
  const cfg = cfg_();
  const now = Date.now();
  const byId = byId_(idx);
  const months = function (g) { return (cfg.g[g.id] && +cfg.g[g.id].months) || CFG.REVIEW_MONTHS; };
  let problems = 0;
  const out0 = idx.sections.map(function (sec) {
    const guides = [];
    sec.guides.forEach(function (g) {
      if (!canSee_(cfg, sec, g, byId, me)) return;
      const c = cfg.g[g.id] || {};
      const last = Math.max(g.updated, +c.rev || 0);
      const due = addMonths_(last, months(g));
      const big = g.size > CFG.MAX_MB * 1048576;
      const item = { id: g.id, name: c.name || g.name, updated: g.updated, size: g.size, ver: g.updated + ':' + g.size, doc: !!g.doc, tooBig: big, due: due, overdue: due < now };
      if (mgr) {
        const ch = chain_(cfg, sec, g, byId);
        item.lbl = label_(ch); item.hidden = !ch.length || ch.some(function (v) { return v.mode === 'hidden'; });
        item.vis = c.vis || null; item.months = months(g); item.reviewed = +c.rev || 0; item.isNew = !ch.length;
        if (big || item.overdue) problems++;
      }
      item.o = c.ord === undefined ? 1e9 : c.ord;
      guides.push(item);
    });
    guides.sort(byOrd_);
    guides.forEach(function (x) { delete x.o; });
    const s = { o: (cfg.s[sec.id] && cfg.s[sec.id].ord !== undefined) ? cfg.s[sec.id].ord : 1e9, id: sec.id, name: (cfg.s[sec.id] && cfg.s[sec.id].name) || sec.path[sec.path.length - 1], path: sec.path, parent: sec.parent || '', guides: guides };
    if (mgr) { s.vis = (cfg.s[sec.id] && cfg.s[sec.id].vis) || null; s.lbl = label_(chain_(cfg, sec, null, byId)); }
    return s;
  });
  // keep a folder if it has guides you may see, or holds a folder that does (so the tree has its branches)
  const keep = {};
  if (mgr) out0.forEach(function (s) { keep[s.id] = 1; });
  else {
    const m = {}; out0.forEach(function (s) { m[s.id] = s; });
    out0.forEach(function (s) { if (!s.guides.length) return; let c = s, n = 0; while (c && n++ < 10) { keep[c.id] = 1; c = c.parent ? m[c.parent] : null; } });
  }
  const sections = treeOrder_(out0.filter(function (s) { return keep[s.id]; }));
  const out = { ok: true, folderSet: true, me: { manage: mgr, problems: problems }, scanned: idx.at, sections: sections };
  if (mgr && idx.left) out.me.left = idx.left;       // v7.3.2: say so when the folder holds more than the list can
  out.ver = digest_(JSON.stringify([out.sections, out.me]));
  if (body.have && body.have === out.ver) return { ok: true, same: true, ver: out.ver, me: out.me, folderSet: true };
  return out;
}

function byOrd_(a, b) {
  if (a.o !== b.o) return a.o - b.o;
  return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : (a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
}
// Folders in the order the editors chose (then A to Z), each folder followed by what is inside it.
function treeOrder_(secs) {
  const kids = {}, ids = {};
  secs.forEach(function (s) { ids[s.id] = 1; });
  secs.forEach(function (s) { const k = s.parent && ids[s.parent] ? s.parent : ''; (kids[k] = kids[k] || []).push(s); });
  const out = [];
  (function walk(k, d) {
    (kids[k] || []).sort(byOrd_).forEach(function (s) { delete s.o; out.push(s); if (d < 12) walk(s.id, d + 1); });
  })('', 0);
  return out;
}
// Who can see this folder or guide right now? body: { kind: 's'|'g', id, people: [{ id, ed }] } (ed = an editor, who sees everything)
function who_(body) {
  const idx = bigGet_('IDX') || scan_(), cfg = cfg_(), byId = byId_(idx);
  let sec = null, g = null;
  if (body.kind === 's') sec = byId[String(body.id)];
  else idx.sections.forEach(function (s) { s.guides.forEach(function (x) { if (x.id === String(body.id)) { sec = s; g = x; } }); });
  if (!sec) throw new Error('That folder or guide was not found');
  const ch = chain_(cfg, sec, g, byId);
  const can = {};
  (Array.isArray(body.people) ? body.people : []).slice(0, 500).forEach(function (p) {
    const uid = String(p.id || '');
    can[uid] = !!p.ed || (ch.length > 0 && ch.every(function (v) { return visOk_(v, { uid: uid, crew: crewOf_(uid) }); }));
  });
  return { ok: true, shared: ch.length > 0, can: can };
}

function get_(me, body) {
  const id = String(body.id || '');
  const idx = bigGet_('IDX');
  if (!idx) throw new Error('No guides yet');
  const cfg = cfg_();
  let hit = null;
  idx.sections.forEach(function (sec) { sec.guides.forEach(function (g) { if (g.id === id) hit = { sec: sec, g: g }; }); });
  if (!hit) throw new Error('That guide is no longer there');
  if (!canSee_(cfg, hit.sec, hit.g, byId_(idx), me)) throw new Error('You do not have access to this guide');
  const f = DriveApp.getFileById(id);
  if (f.isTrashed()) throw new Error('That guide is no longer there');
  if (hit.g.doc) {            // a live Google Doc: Drive makes the PDF from its current text; it refreshes by itself when the Doc is edited
    const bytes = f.getAs(MimeType.PDF).getBytes();
    if (bytes.length > CFG.MAX_MB * 1048576) throw new Error('This guide is bigger than ' + CFG.MAX_MB + ' MB as a PDF. Ask a manager to shorten it.');
    return { ok: true, id: id, ver: f.getLastUpdated().getTime() + ':0', b64: Utilities.base64Encode(bytes) };
  }
  if (f.getSize() > CFG.MAX_MB * 1048576) throw new Error('This PDF is bigger than ' + CFG.MAX_MB + ' MB. Ask a manager to shrink it.');
  const bytes = f.getBlob().getBytes();
  return { ok: true, id: id, ver: f.getLastUpdated().getTime() + ':' + f.getSize(), b64: Utilities.base64Encode(bytes) };
}

// ------------------------------------------------------------------ manager actions
function check_(me) {
  const p = PropertiesService.getScriptProperties();
  const fid = p.getProperty('FOLDER_ID');
  const out = { ok: true, version: 1, folderSet: !!fid, trigger: ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'scheduledScan'; }), role: me.role };
  if (fid) {
    try { out.folderName = DriveApp.getFolderById(fid).getName(); } catch (e) { out.folderError = 'The script can no longer open the folder'; }
    const idx = bigGet_('IDX');
    out.scanned = idx ? idx.at : 0;
    out.count = idx ? idx.sections.reduce(function (n, s) { return n + s.guides.length; }, 0) : 0;
    out.skipped = idx ? idx.skipped || 0 : 0;
    out.left = idx ? idx.left || null : null;
    out.kept = idx ? gone_(idx, cfg_()).length : 0;       // settings kept for folders and guides that are not in the list now
  }
  return out;
}

function setFolder_(body) {
  const raw = String(body.folder || '').trim();
  const m = /folders\/([A-Za-z0-9_-]{10,})/.exec(raw) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(raw) || /^([A-Za-z0-9_-]{10,})$/.exec(raw);
  if (!m) throw new Error('That does not look like a Drive folder link');
  let f;
  try { f = DriveApp.getFolderById(m[1]); f.getName(); } catch (e) { throw new Error('The script cannot open that folder. Open it in Drive with the account that owns this script, then try again.'); }
  PropertiesService.getScriptProperties().setProperty('FOLDER_ID', m[1]);
  scan_();
  return check_({ role: 'Admin' });
}

// Section / guide settings. items: [{ t: 's'|'g', id, vis?: { mode, roles[], people[] } | null, months?, name? }]
function save_(me, body) {
  const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
  const cfg = cfg_();
  items.forEach(function (it) {
    const bag = it.t === 's' ? cfg.s : cfg.g;
    const id = String(it.id || '');
    if (!id) return;
    const c = bag[id] || (bag[id] = {});
    if ('vis' in it) {
      if (it.vis === null) delete c.vis;
      else {
        const v = it.vis || {};
        if (MODES.indexOf(v.mode) < 0) throw new Error('Unknown choice for who can see');
        c.vis = { mode: v.mode };
        if (v.mode === 'roles') c.vis.roles = (Array.isArray(v.roles) ? v.roles : []).map(function (r) { return String(r).slice(0, 12); }).slice(0, 12);
        if (v.mode === 'people' || v.mode === 'except') c.vis.people = (Array.isArray(v.people) ? v.people : []).map(function (u) { return String(u).slice(0, 40); }).slice(0, 400);
      }
    }
    if ('months' in it && it.t !== 's') { const n = Math.round(+it.months); c.months = n >= 1 && n <= 60 ? n : 0; }
    if ('name' in it) c.name = String(it.name || '').slice(0, 80);
    if ('ord' in it) { const o = Math.round(+it.ord); if (o >= 0 && o < 10000) c.ord = o; else delete c.ord; }
    if (!c.vis && !c.months && !c.name && !c.rev && c.ord === undefined) delete bag[id];
  });
  bigSet_('CFG', cfg);
  return list_(me, {});
}

function reviewed_(body) {
  const cfg = cfg_();
  const id = String(body.id || '');
  if (!id) throw new Error('Missing guide');
  (cfg.g[id] || (cfg.g[id] = {})).rev = Date.now();
  bigSet_('CFG', cfg);
  return { ok: true };
}

function refresh_(me, body) {
  scan_();
  return list_(me, {});
}

// ------------------------------------------------------------------ scanning the Drive folder
function scheduledScan() {
  if (!PropertiesService.getScriptProperties().getProperty('FOLDER_ID')) return;
  const idx = bigGet_('IDX');
  if (idx && Date.now() - idx.at < 50 * 60000) return;
  locked_(function () { scan_(); });
}

// v7.3.2: every hour is enough (Refresh does it at once). A 15-minute timer set up earlier keeps working and simply skips the scans in between.
const MAX_DEPTH = 5, MAX_SECTIONS = 150, MAX_FILES = 300;
function scan_() {
  const fid = PropertiesService.getScriptProperties().getProperty('FOLDER_ID');
  if (!fid) throw new Error('Choose the guides folder first');
  const root = DriveApp.getFolderById(fid);
  const left = { folders: 0, files: [] };       // what did not fit, so an editor is told instead of guides going missing silently
  const pdfs = function (folder) {
    const out = [];
    let more = false;
    // PDF files, and live Google Docs (turned into a PDF when someone opens them; size is unknown until then, so 0)
    [[MimeType.PDF, false], [MimeType.GOOGLE_DOCS, true]].forEach(function (kind) {
      const it = folder.getFilesByType(kind[0]);
      while (it.hasNext()) {
        if (out.length >= MAX_FILES) { more = true; break; }
        const f = it.next();
        out.push({ id: f.getId(), name: f.getName().replace(/\.pdf$/i, ''), updated: f.getLastUpdated().getTime(), size: kind[1] ? 0 : f.getSize(), doc: kind[1] });
      }
    });
    if (more) left.files.push(folder.getName());
    out.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    return out;
  };
  let skipped = 0, count = 0;
  // Every folder under the guides folder (up to 5 levels) is a section; a folder keeps its place in the tree via path + parent.
  const walk = function (folder, path, parent, depth) {
    const node = { id: folder.getId(), path: path, parent: parent, guides: pdfs(folder), kids: [] };
    count++;
    if (depth < MAX_DEPTH && count < MAX_SECTIONS) {
      const subs = folder.getFolders(), list = [];
      while (subs.hasNext()) list.push(subs.next());
      list.sort(function (a, b) { return a.getName().toLowerCase() < b.getName().toLowerCase() ? -1 : 1; });
      list.forEach(function (sf) { if (count < MAX_SECTIONS) node.kids.push(walk(sf, path.concat(sf.getName()), node.id, depth + 1)); else left.folders++; });
    } else if (folder.getFolders().hasNext()) left.folders++;
    node.has = node.guides.length > 0 || node.kids.some(function (k) { return k.has; });
    return node;
  };
  const tree = walk(root, [], '', 0);
  const sections = [];
  const flat = function (n, isRoot) {
    if (!n.has) { skipped++; return; }
    if (isRoot) { if (n.guides.length) sections.push({ id: n.id, path: ['General'], parent: '', guides: n.guides }); }
    else sections.push({ id: n.id, path: n.path, parent: n.parent === fid ? '' : n.parent, guides: n.guides });
    n.kids.forEach(function (k) { flat(k, false); });
  };
  flat(tree, true);
  const idx = { at: Date.now(), sections: sections, skipped: skipped };
  if (left.folders || left.files.length) idx.left = { folders: left.folders, files: left.files.slice(0, 5) };
  bigSet_('IDX', idx);
  return idx;       // v7.3.2: who-can-see settings are kept, also for a folder that is empty or missing just now (see forget_)
}
// Settings of folders and guides that are not in the list at the moment. They stay until an Admin removes them:
// a Hidden folder that looked empty for one scan must still be hidden when its files are back.
function gone_(idx, cfg) {
  const ids = {};
  idx.sections.forEach(function (s) { ids[s.id] = 1; s.guides.forEach(function (g) { ids[g.id] = 1; }); });
  return Object.keys(cfg.s).filter(function (k) { return !ids[k]; }).map(function (k) { return ['s', k]; })
    .concat(Object.keys(cfg.g).filter(function (k) { return !ids[k]; }).map(function (k) { return ['g', k]; }));
}
function forget_(me) {
  const idx = scan_(), cfg = cfg_(), list = gone_(idx, cfg);
  list.forEach(function (x) { delete cfg[x[0]][x[1]]; });
  if (list.length) bigSet_('CFG', cfg);
  return check_(me);
}

// Run this once from the editor (Run > setupTriggers): refreshes the list every hour.
function setupTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'scheduledScan') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('scheduledScan').timeBased().everyHours(1).create();
}

// ------------------------------------------------------------------ small stores (script properties, in chunks)
function cfg_() {
  const c = bigGet_('CFG') || {};
  return { s: c.s || {}, g: c.g || {} };
}
function bigGet_(key) {
  const all = PropertiesService.getScriptProperties().getProperties();
  const n = +all[key + '_n'];
  if (!n) return null;
  let s = '';
  for (let i = 0; i < n; i++) s += all[key + '_' + i] || '';
  try { return JSON.parse(s); } catch (e) { return null; }
}
function bigSet_(key, obj) {
  const p = PropertiesService.getScriptProperties();
  const s = JSON.stringify(obj).replace(/[\u0080-\uffff]/g, function (c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });   // Chinese names: one letter can take 3 bytes, a stored piece holds 9 KB
  if (s.length > 230000) throw new Error('The guides list is too big to keep. Use fewer or shorter folder and file names.');       // Google keeps 500 KB for the whole script
  const n = Math.ceil(s.length / CHUNK) || 1;
  const old = +p.getProperty(key + '_n') || 0;
  const put = {};
  for (let i = 0; i < n; i++) put[key + '_' + i] = s.substr(i * CHUNK, CHUNK);
  put[key + '_n'] = String(n);
  p.setProperties(put);
  for (let i = n; i < old; i++) p.deleteProperty(key + '_' + i);
}
function locked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) { const e = new Error('Busy, try again in a moment'); e.busy = true; throw e; }
  try { return fn(); } finally { lock.releaseLock(); }
}
function addMonths_(ms, n) { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); }
function digest_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s)).slice(0, 16);
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// ------------------------------------------------------------------ who is calling (same check as the other Showbase scripts)
const FS_BASE = () => 'https://firestore.googleapis.com/v1/projects/' + CFG.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
const auth_ = () => ({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Goog-User-Project': CFG.FIREBASE_PROJECT_ID });

// Returns the caller's profile { uid, role, perm, status }. Cached 5 minutes so opening guides costs about 1 read per person.
function verifyUser_(idToken) {
  if (!idToken) throw new Error('Missing sign-in token');
  const cache = CacheService.getScriptCache();
  const ck = 'u_' + digest_(idToken);
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Invalid or expired sign-in token');
  const u = (JSON.parse(res.getContentText()).users || [])[0];
  if (!u) throw new Error('Unknown user');
  if (!u.emailVerified && !/@showbase\.local$/i.test(u.email || '')) throw new Error('Email not verified');
  const p = fsGet_('users/' + u.localId);
  if (!p || p.status !== 'active') throw new Error('Account is not approved');
  if (p.mustChangePassword === true) throw new Error('Choose your own password first');
  if (p.accessUntil && p.role !== 'Admin' && new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) > p.accessUntil) throw new Error('Access has ended');
  const me = { uid: u.localId, role: p.role, status: p.status, permV: +p.permV || 0, perm: { guides: (p.perm && p.perm.guides) || null }, crew: crewOf_(u.localId) };
  cache.put(ck, JSON.stringify(me), 300);
  return me;
}
// Crew role ticks (SE, ST, CRS, NEW) live in one record for everyone; kept 5 minutes for all callers together (1 read per 5 minutes).
function crewOf_(uid) {
  const cache = CacheService.getScriptCache();
  let m = cache.get('crew');
  if (m) m = JSON.parse(m);
  else {
    const d = fsGet_('crewRoles/all');
    m = (d && d.roles) || {};
    try { cache.put('crew', JSON.stringify(m), 300); } catch (e) { /* too big to cache: read again next time */ }
  }
  return Array.isArray(m[uid]) ? m[uid] : [];
}
function fsGet_(path) {
  const r = UrlFetchApp.fetch(FS_BASE() + '/' + path, { headers: auth_(), muteHttpExceptions: true });
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() !== 200) { console.error('Firestore answered ' + r.getResponseCode() + ': ' + r.getContentText()); throw new Error('Firestore read failed (' + r.getResponseCode() + ')'); }
  return fromFields_(JSON.parse(r.getContentText()).fields || {});
}
function fromFields_(f) { const o = {}; Object.keys(f).forEach(function (k) { o[k] = fromValue_(f[k]); }); return o; }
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
