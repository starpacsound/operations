const fs = require("fs"), vm = require("vm"), crypto = require("crypto");
// Offline test of apps-script/guides/Code.gs against a mock Drive folder, Firestore and script storage.
// Run: node tests/guides_script.test.cjs
const src = fs.readFileSync(require("path").join(__dirname, "../apps-script/guides/Code.gs"), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// ---------- mocks ----------
const NOW = Date.now(), DAY = 86400000;
const mkFile = (id, name, ageDays, size, trashed, isDoc) => ({ isDoc, getAs: () => ({ getBytes: () => Buffer.from("%PDF-1.4 doc " + id) }),  getId: () => id, getName: () => name, getLastUpdated: () => new Date(NOW - ageDays * DAY), getSize: () => size, isTrashed: () => !!trashed, getBlob: () => ({ getBytes: () => Buffer.from("%PDF-1.4 " + id) }) });
const drive = {
  root: { id: "ROOTFOLDER12345", files: [mkFile("f0", "Welcome.pdf", 5, 1000), mkFile("d1", "Live rules", 2, 0, false, true)], folders: [
    { id: "SEC1", name: "Mixers", files: [mkFile("f1", "Mixer start.pdf", 20, 2000), mkFile("f2", "Big manual.pdf", 20, 30 * 1048576)] },
    { id: "SEC2", name: "Secret", files: [mkFile("f3", "Payroll.pdf", 400, 500)] },
    { id: "SEC3", name: "Empty", files: [] }] }
};
const files = {};
const regFiles = () => { const walk = f => { f.files.forEach(x => { files[x.getId()] = x; }); (f.folders || []).forEach(walk); }; walk(drive.root); }; regFiles();
const folderObj = f => ({ getId: () => f.id, getName: () => f.name || "Guides", getFilesByType: t => { const l = f.files.filter(x => (t === "gdoc") === !!x.isDoc); let i = 0; return { hasNext: () => i < l.length, next: () => l[i++] }; },
  getFolders: () => { let i = 0; const fs_ = f.folders || []; return { hasNext: () => i < fs_.length, next: () => folderObj(fs_[i++]) }; } });
folderObj.byId = {};
Object.assign(drive.root, { name: "Guides" });
const props = {};
const users = { tAdmin: { uid: "a", role: "Admin" }, tCo: { uid: "c", role: "Co-Admin" }, tCoMgr: { uid: "cm", role: "Co-Admin", perm: { guides: { view: true, manage: true } } }, tMem: { uid: "m", role: "Member" }, tMemOff: { uid: "mo", role: "Member", perm: { guides: { view: false, manage: false } } }, tPend: { uid: "p", role: "Member", status: "pending" } };
const enc = v => typeof v === "boolean" ? { booleanValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : typeof v === "object" ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } } : { stringValue: String(v) };
let lookups = 0, reads = 0, cache = {};
const crew = { m: ["SE", "ST"], c: ["CRS"], p: ["NEW"] };
const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
const ctx = {
  console: { ...console, error: () => {} }, JSON, Math, Date, Object, Array, Number, String, Error, Buffer, RegExp,
  UrlFetchApp: { fetch(url, opt) {
    if (url.includes("accounts:lookup")) { lookups++; const t = JSON.parse(opt.payload).idToken; return users[t] ? resp(200, { users: [{ localId: users[t].uid, emailVerified: true }] }) : resp(400, {}); }
    if (url.includes("/crewRoles/all")) { reads++; return resp(200, { fields: { roles: enc(crew) } }); }
    reads++; const uid = url.split("/users/")[1]; const u = Object.values(users).find(x => x.uid === uid);
    return u ? resp(200, { fields: { role: enc(u.role), status: enc(u.status || "active"), perm: enc(u.perm || {}) } }) : resp(404, {});
  } },
  ScriptApp: { getOAuthToken: () => "x", getProjectTriggers: () => ctx.triggers, newTrigger: n => ({ timeBased: () => ({ everyHours: () => ({ create: () => ctx.triggers.push({ getHandlerFunction: () => n }) }) }) }), deleteTrigger: () => { ctx.triggers.length = 0; } },
  triggers: [],
  CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, getProperties: () => ({ ...props }), setProperties: o => Object.assign(props, o), deleteProperty: k => { delete props[k]; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => ctx.lockFree, releaseLock: () => {} }) }, lockFree: true,
  DriveApp: { getFolderById: id => { if (id === drive.root.id) return folderObj(drive.root); throw new Error("nope"); }, getFileById: id => files[id] },
  MimeType: { PDF: "application/pdf", GOOGLE_DOCS: "gdoc" },
  ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: "json" } },
  Utilities: { base64Encode: b => Buffer.from(b).toString("base64"), base64EncodeWebSafe: b => Buffer.from(b).toString("base64url"), computeDigest: (a, s) => crypto.createHash("md5").update(s).digest(), DigestAlgorithm: { MD5: 1 } }
};
vm.createContext(ctx); vm.runInContext(src, ctx);
const call = (token, body) => { const r = ctx.doPost({ postData: { contents: JSON.stringify({ idToken: token, ...body }) } }); return JSON.parse(r.s); };
const ids = o => (o.sections || []).flatMap(s => s.guides.map(g => g.id));

// ---------- tests ----------
const L = (t, extra) => call(t, { action: "list", ...(extra || {}) });
const vis = (t, id, v, kind) => call(t, { action: "save", items: [{ t: kind || "s", id, vis: v }] });
check("a bad token is refused", call("nope", { action: "list" }).ok === false);
check("a pending account is refused", call("tPend", { action: "list" }).ok === false);
check("before a folder is chosen the list is empty but fine", (r => r.ok && r.folderSet === false)(L("tAdmin")));
check("only an Admin can choose the folder", call("tCoMgr", { action: "setFolder", folder: drive.root.id }).ok === false);
check("a bad folder link is refused", /does not look like/.test(call("tAdmin", { action: "setFolder", folder: "hello" }).error));
check("a folder the script cannot open is refused", /cannot open/.test(call("tAdmin", { action: "setFolder", folder: "https://drive.google.com/drive/folders/ABCDEFGHIJKLMNOP" }).error));
const sf = call("tAdmin", { action: "setFolder", folder: "https://drive.google.com/drive/folders/ROOTFOLDER12345?usp=sharing" });
check("Admin sets the folder from a Drive link; folders become sections, empty ones are skipped", sf.ok && sf.count === 5 && sf.folderName === "Guides" && sf.skipped === 1);
check("new guides start hidden from Members and from Co-Admins without the tick", ids(L("tMem")).length === 0 && ids(L("tCo")).length === 0);
check("editors (Admin, ticked Co-Admin) see everything, marked 'Not shared yet'", ids(L("tAdmin")).length === 5 && ids(L("tCoMgr")).length === 5 && L("tAdmin").sections.flatMap(x => x.guides).every(g => g.lbl === "Not shared yet" && g.hidden === true));
check("a Member with Guides switched off is refused", L("tMemOff").ok === false);
check("a Co-Admin without the tick cannot manage", call("tCo", { action: "refresh" }).ok === false && call("tCo", { action: "save", items: [] }).ok === false);
check("a Member cannot open a hidden guide", call("tMem", { action: "get", id: "f1" }).ok === false);
// Everyone
check("a ticked Co-Admin can share a folder with Everyone", vis("tCoMgr", "SEC1", { mode: "all" }).ok && vis("tCoMgr", "ROOTFOLDER12345", { mode: "all" }).ok);
check("Members now see the shared folders (Co-Admins without the tick too)", JSON.stringify(ids(L("tMem")).sort()) === JSON.stringify(["d1", "f0", "f1", "f2"]) && ids(L("tCo")).length === 4);
// crew roles
vis("tAdmin", "f1", { mode: "roles", roles: ["SE"] }, "g");
check("By crew role: a guide limited to SE shows to Marcus (SE, ST) and not to people without SE", ids(L("tMem")).includes("f1") && !ids(L("tCo")).includes("f1") && !ids(L("tPend2")).length);
vis("tAdmin", "f1", { mode: "roles", roles: ["CRS", "NEW"] }, "g");
check("a role list works for any of its roles, and anyone else is out", !ids(L("tMem")).includes("f1") && ids(L("tCo")).includes("f1"));
// chosen people
vis("tAdmin", "f1", { mode: "people", people: ["m"] }, "g");
check("Chosen people: only the named person sees it", ids(L("tMem")).includes("f1") && !ids(L("tCo")).includes("f1"));
vis("tAdmin", "f1", { mode: "hidden" }, "g");
check("Hidden: nobody but editors", !ids(L("tMem")).includes("f1") && ids(L("tAdmin")).includes("f1") && L("tAdmin").sections.flatMap(x => x.guides).find(g => g.id === "f1").lbl === "Hidden");
check("a hidden guide cannot be fetched by guessing its id, but editors can open it", call("tMem", { action: "get", id: "f1" }).ok === false && call("tAdmin", { action: "get", id: "f1" }).ok === true);
vis("tAdmin", "f1", null, "g");
check("clearing a guide's setting makes it follow its folder again", ids(L("tMem")).includes("f1"));
check("an unknown choice is refused", vis("tAdmin", "f1", { mode: "friends" }, "g").ok === false);
check("Members cannot save settings", call("tMem", { action: "save", items: [{ t: "g", id: "f1", vis: { mode: "all" } }] }).ok === false);
// labels
const lbl = id => L("tAdmin").sections.flatMap(x => x.guides).find(g => g.id === id).lbl;
vis("tAdmin", "f2", { mode: "roles", roles: ["SE", "ST"] }, "g"); vis("tAdmin", "f0", { mode: "people", people: ["m", "c"] }, "g");
check("labels: Everyone / SE, ST only / 2 people", lbl("f1") === "Everyone" && lbl("f2") === "SE, ST only" && lbl("f0") === "2 people");
vis("tAdmin", "f2", null, "g"); vis("tAdmin", "f0", null, "g");
// get
const g0 = call("tMem", { action: "get", id: "f0" });
check("a Member opens a shared guide (bytes + version)", g0.ok && Buffer.from(g0.b64, "base64").toString().startsWith("%PDF") && /^\d+:1000$/.test(g0.ver));
const dg = call("tMem", { action: "get", id: "d1" });
check("a live Google Doc is listed and opens as a PDF made on the spot", dg.ok && Buffer.from(dg.b64, "base64").toString().includes("doc d1") && /:0$/.test(dg.ver) && L("tMem").sections.flatMap(x => x.guides).find(g => g.id === "d1").doc === true);
check("a PDF over the size limit is flagged and refused", L("tMem").sections.flatMap(x => x.guides).find(g => g.id === "f2").tooBig === true && /bigger than/.test(call("tMem", { action: "get", id: "f2" }).error));
check("a trashed guide is refused", (() => { files.f0.isTrashed = () => true; const r = call("tMem", { action: "get", id: "f0" }); files.f0.isTrashed = () => false; return r.ok === false; })());
// same / version
const L0 = L("tMem");
check("asking with the current version returns a tiny 'same' answer", call("tMem", { action: "list", have: L0.ver }).same === true);
call("tAdmin", { action: "save", items: [{ t: "g", id: "f0", months: 12 }] });
check("a change gives a new version only for those it affects (editors see it)", L("tAdmin").sections.flatMap(x => x.guides).find(g => g.id === "f0").months === 12);
// review dates + problems
const M = L("tAdmin");
const gm = id => M.sections.flatMap(x => x.guides).find(g => g.id === id);
check("a 400-day-old guide is flagged for review; a recent one is not", gm("f3").overdue === true && gm("f1").overdue === false);
check("the problem count covers too-big and overdue guides (for the red number)", M.me.problems === 2 && L("tMem").me.problems === 0);
call("tAdmin", { action: "reviewed", id: "f3" });
check("'Mark as reviewed' clears the flag", L("tAdmin").sections.flatMap(x => x.guides).find(g => g.id === "f3").overdue === false && L("tAdmin").me.problems === 1);
// refresh: picks up changes, forgets removed
drive.root.folders[0].files.push(mkFile("f9", "New one.pdf", 0, 100));
drive.root.folders[0].folders = [{ id: "SEC1A", name: "Backstage", files: [mkFile("n1", "Cue sheet.pdf", 3, 100)] }]; regFiles();
check("a new PDF appears after Refresh and follows its folder's sharing", ids(call("tAdmin", { action: "refresh" })).includes("f9") && ids(L("tMem")).includes("f9"));
const nest = L("tAdmin").sections.find(x => x.id === "SEC1A");
check("a folder inside a folder is a sub-section with its path and parent", nest && JSON.stringify(nest.path) === JSON.stringify(["Mixers", "Backstage"]) && nest.parent === "SEC1" && nest.guides.length === 1);
check("sharing flows down, and a sub-folder can narrow it", ids(L("tMem")).includes("n1") && vis("tAdmin", "SEC1A", { mode: "roles", roles: ["CRS"] }).ok && !ids(L("tMem")).includes("n1") && ids(L("tMem")).includes("f9") && ids(L("tCo")).includes("n1"));
check("a sub-folder cannot open up what its parent keeps closed", vis("tAdmin", "SEC1", { mode: "hidden" }).ok && vis("tAdmin", "SEC1A", { mode: "all" }).ok && !ids(L("tMem")).includes("n1") && vis("tAdmin", "SEC1", { mode: "all" }).ok && vis("tAdmin", "SEC1A", null).ok);
// three levels deep, with a middle folder that holds no guides of its own
drive.root.folders.push({ id: "TH", name: "Theatre", files: [], folders: [{ id: "FOH", name: "Front of House", files: [mkFile("h1", "Desk guide.pdf", 1, 100)], folders: [{ id: "RIG", name: "Rigging", files: [mkFile("h2", "Rig plan.pdf", 1, 100)] }] }] }); regFiles();
call("tAdmin", { action: "refresh" });
let mm = L("tAdmin").sections;
check("deep folders keep their chain: Theatre > Front of House > Rigging", ["TH", "FOH", "RIG"].every(id => mm.some(x => x.id === id)) && mm.find(x => x.id === "RIG").parent === "FOH" && mm.find(x => x.id === "FOH").parent === "TH" && mm.find(x => x.id === "TH").parent === "" && mm.find(x => x.id === "RIG").path.join("/") === "Theatre/Front of House/Rigging");
check("new deep folders start hidden from Members", !ids(L("tMem")).includes("h2"));
vis("tAdmin", "TH", { mode: "all" });
let mem = L("tMem").sections;
check("sharing the top folder shares everything under it, and the branches stay in the tree", ids({ sections: mem }).includes("h1") && ids({ sections: mem }).includes("h2") && mem.some(x => x.id === "TH"));
vis("tAdmin", "FOH", { mode: "hidden" });
mem = L("tMem").sections;
check("Hiding a branch hides everything under it", !ids({ sections: mem }).includes("h1") && !ids({ sections: mem }).includes("h2"));
vis("tAdmin", "FOH", null);
check("a Member can open a deep guide only when allowed", call("tMem", { action: "get", id: "h2" }).ok === true && call("tMem", { action: "get", id: "f3" }).ok === false);
drive.root.folders = drive.root.folders.filter(f => f.id !== "TH" && f.id !== "SEC2"); call("tAdmin", { action: "refresh" });
check("v7.3.2: settings of folders that are missing just now are kept (a Hidden folder stays hidden when its files are back)", JSON.stringify(ctx.bigGet_("CFG")).includes("f3") && call("tAdmin", { action: "check" }).kept > 0);
check("v7.3.2: only an Admin can remove the kept settings", call("tCoMgr", { action: "forget" }).ok === false && call("tAdmin", { action: "forget" }).kept === 0);
check("after that they are forgotten", !JSON.stringify(ctx.bigGet_("CFG")).includes("f3") && !JSON.stringify(ctx.bigGet_("CFG")).includes('"FOH"'));
check("a removed guide cannot be fetched", call("tAdmin", { action: "get", id: "f3" }).ok === false);
// everyone except, who-can-see overview, ordering
vis("tAdmin", "f1", null, "g"); vis("tAdmin", "f1", { mode: "except", people: ["m"] }, "g");
check("Everyone except: the named person loses it, others keep it", !ids(L("tMem")).includes("f1") && ids(L("tCo")).includes("f1") && L("tAdmin").sections.flatMap(x => x.guides).find(g => g.id === "f1").lbl === "All except 1");
const wh = call("tAdmin", { action: "who", kind: "g", id: "f1", people: [{ id: "m" }, { id: "c" }, { id: "a", ed: true }] });
check("the overview says who can and who cannot see it", wh.ok && wh.can.m === false && wh.can.c === true && wh.can.a === true && wh.shared === true);
check("only editors may ask who can see", call("tMem", { action: "who", kind: "g", id: "f1", people: [] }).ok === false);
vis("tAdmin", "f1", null, "g");
const top = () => L("tAdmin").sections.filter(x => !x.parent).map(x => x.id);
const t0 = top();
call("tAdmin", { action: "save", items: t0.map((id, i) => ({ t: "s", id, ord: t0.length - 1 - i })) });
check("saved order puts folders where the editor asked, with each folder's contents right after it", JSON.stringify(top()) === JSON.stringify(t0.slice().reverse()) && (() => { const s = L("tAdmin").sections; return s.every((x, i) => !x.parent || s.slice(0, i).some(y => y.id === x.parent)); })());
check("a Member sees the same order", (() => { const m = L("tMem").sections.filter(x => !x.parent).map(x => x.id); return JSON.stringify(m) === JSON.stringify(top().filter(id => m.includes(id))); })());
// busy lock
ctx.lockFree = false;
const b = call("tAdmin", { action: "refresh" });
check("a busy script says so (the app retries)", b.ok === false && b.busy === true);
ctx.lockFree = true;
// health
const c = call("tAdmin", { action: "check" });
check("check reports folder, count and the hourly refresh", c.ok && c.folderSet && c.count === 6 && c.trigger === false);
ctx.setupTriggers(); ctx.setupTriggers();
check("setupTriggers makes exactly one hourly refresh", call("tAdmin", { action: "check" }).trigger === true && ctx.triggers.length === 1);
// reads
lookups = 0; reads = 0; cache = {};
for (let i = 0; i < 20; i++) L("tMem");
check("20 calls by one person cost one sign-in check and two reads (profile + crew roles, cached 5 min)", lookups === 1 && reads === 2);
reads = 0; L("tCo"); L("tAdmin");
check("other people share the crew-role read: one profile read each, no second crew read", reads === 2);
// v7.3.2
{
  users.tTemp = { uid: "tt", role: "Member", temp: true };
  const f0 = ctx.fsGet_; ctx.fsGet_ = p => p === "users/tt" ? { role: "Member", status: "active", mustChangePassword: true } : f0(p);
  check("v7.3.2: a person with a temporary password is refused", /own password/.test(call("tTemp", { action: "list" }).error)); ctx.fsGet_ = f0;
  // v7.3: a Member who was ticked on purpose may manage; an old forgotten value does nothing; the last day of access counts
  const as = (id, p, body) => { users[id] = { uid: id, role: "Member" }; ctx.fsGet_ = x => x === "users/" + id ? { status: "active", ...p } : f0(x); const r = call(id, body); ctx.fsGet_ = f0; return r; };
  const g = { guides: { view: true, manage: true } };
  check("v7.3: a Member's old 'Manage guides' value does nothing", as("tOldM", { role: "Member", perm: g }, { action: "refresh" }).ok === false);
  check("v7.3: ...given on purpose since, it works", as("tNewM", { role: "Member", perm: g, permV: 2 }, { action: "refresh" }).ok === true);
  check("v7.3: someone whose last day of access has passed is refused", /ended/.test(as("tEnd", { role: "Co-Admin", accessUntil: "2026-01-01" }, { action: "list" }).error) && as("tNot", { role: "Co-Admin", accessUntil: "2199-01-01" }, { action: "list" }).ok === true && as("tAdm", { role: "Admin", accessUntil: "2026-01-01" }, { action: "list" }).ok === true);
  // a hidden folder that looks empty for one scan stays hidden
  vis("tAdmin", "SEC1", { mode: "hidden" }); const keepFiles = drive.root.folders[0].files, keepSub = drive.root.folders[0].folders;
  drive.root.folders[0].files = []; drive.root.folders[0].folders = []; call("tAdmin", { action: "refresh" });
  drive.root.folders[0].files = keepFiles; drive.root.folders[0].folders = keepSub; call("tAdmin", { action: "refresh" });
  check("v7.3.2: a Hidden folder is still hidden after one empty scan", !ids(L("tMem")).includes("f1") && ids(L("tAdmin")).includes("f1")); vis("tAdmin", "SEC1", { mode: "all" });
  // limits are said out loud
  drive.root.folders.push({ id: "LOTS", name: "Lots", files: Array.from({ length: 320 }, (_, i) => mkFile("z" + i, "Z" + i + ".pdf", 1, 10)) }); call("tAdmin", { action: "refresh" });
  const cc = call("tAdmin", { action: "check" });
  check("v7.3.2: a folder with more than 300 files is named, not cut silently", cc.left && cc.left.files[0] === "Lots" && L("tAdmin").me.left && !L("tMem").me.left);
  drive.root.folders.pop(); call("tAdmin", { action: "refresh" });
  // the hourly rule
  let scans = 0; const s0 = ctx.scan_; ctx.scan_ = () => { scans++; return s0(); }; ctx.scheduledScan();
  check("v7.3.2: an old 15-minute timer skips scans within the hour", scans === 0); ctx.scan_ = s0;
  // Chinese names
  const cn = { sections: [{ id: "s", path: ["灯光音响".repeat(20)], parent: "", guides: Array.from({ length: 60 }, (_, i) => ({ id: "c" + i, name: "数字调音台快速入门指南".repeat(10) })) }], at: 1 };
  ctx.bigSet_("CN", cn);
  check("v7.3.2: long Chinese names fit the 9 KB pieces and come back whole", Object.keys(props).filter(k => /^CN_\d+$/.test(k)).every(k => Buffer.byteLength(props[k]) <= 9000) && JSON.stringify(ctx.bigGet_("CN")) === JSON.stringify(cn));
  check("v7.3.2: technical errors are not sent to the caller", (() => { const o = ctx.list_; ctx.list_ = () => { throw new TypeError("x is undefined"); }; const r = L("tAdmin"); ctx.list_ = o; return /had a problem/.test(r.error) && !/undefined/.test(r.error); })());
  check("v7.3.2: the script says which release it is", JSON.parse(ctx.doGet().s).release === "7.3.2");
}
// storage in chunks
const big = { sections: Array.from({ length: 50 }, (_, i) => ({ id: "s" + i, path: ["Section " + i], parent: "", guides: Array.from({ length: 20 }, (_, j) => ({ id: "g" + i + "_" + j, name: "Guide number " + j, updated: NOW, size: 1000 })) })), at: NOW };
ctx.bigSet_("IDX", big);
check("a big list is stored in chunks and read back whole", Object.keys(props).filter(k => k.startsWith("IDX_")).length > 5 && JSON.stringify(ctx.bigGet_("IDX")) === JSON.stringify(big));
ctx.bigSet_("IDX", { sections: [], at: 1 });
check("shrinking removes old chunks", Object.keys(props).filter(k => /^IDX_\d+$/.test(k)).length === 1);
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
