// v7.3.5: the backup of everything and the restore (apps-script/Code.gs), run against the Firestore emulator: fill a database, copy it, change it,
// wipe it, put it back and compare record by record. Google Drive, the sign-in accounts and the Sheet's windows are stand-ins.
// Run: firebase emulators:exec --only firestore --project demo-showbase "node tests/full_backup.emulator.cjs"
const fs = require("fs"), path = require("path"), vm = require("vm"), zlib = require("zlib"), { execFileSync } = require("child_process");
const HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080", PROJECT = "demo-restore", BASE = `http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;
const src = fs.readFileSync(path.join(__dirname, "../apps-script/Code.gs"), "utf8").replace(/FIREBASE_PROJECT_ID: *'[^']*'/, `FIREBASE_PROJECT_ID: '${PROJECT}'`).replace(/FIREBASE_API_KEY: *'[^']*'/, "FIREBASE_API_KEY: 'test'");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

let calls = [], refuse = null, between = null;
const moments = {};
const http = (url, o = {}) => {
    const out = execFileSync("curl", ["-s", "-g", "--noproxy", "*", "-w", "\n%{http_code}", "-X", (o.method || "get").toUpperCase(), "-H", "Authorization: Bearer owner", "-H", "Content-Type: application/json", ...(o.payload ? ["--data-binary", "@-"] : []), url],
        { input: o.payload || "", maxBuffer: 1 << 28 }).toString(), at = out.lastIndexOf("\n");
    return { getResponseCode: () => +out.slice(at + 1), getContentText: () => out.slice(0, at) };
};
let logins = [{ localId: "u1", email: "ann@x.com", emailVerified: true, passwordHash: "SECRET" }, { localId: "u2", email: "bob@x.com", emailVerified: true, disabled: true }];
const UrlFetchApp = { fetch(url, o = {}) {
    calls.push(url.replace(/^https:\/\//, "") + " " + (o.payload || "").slice(0, 200));
    if (refuse && refuse(url, o)) return { getResponseCode: () => 503, getContentText: () => "{}" };
    if (/identitytoolkit/.test(url)) {
        const body = o.payload ? JSON.parse(o.payload) : {}, say = b => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(b) });
        if (/batchGet/.test(url)) return say({ users: logins });
        if (/\/accounts$/.test(url)) { if (logins.some(u => u.email === body.email)) return { getResponseCode: () => 400, getContentText: () => JSON.stringify({ error: { message: "EMAIL_EXISTS" } }) }; logins.push(body); return say({ localId: body.localId }); }
    }
    // the script's clock is ahead of the emulator's here: each moment it names is the moment it named it first
    if (o.payload) o = { ...o, payload: o.payload.replace(/"readTime":"([^"]+)"/, (m, t) => `"readTime":"${moments[t] = moments[t] || new Date().toISOString()}"`) };
    if (between) between(url, o);
    return http(url.replace("https://firestore.googleapis.com/v1", `http://${HOST}/v1`), o);
} };
// ---------- Drive ----------
let ids = 0; const byId = {};
const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
const blob = (data, type, name) => ({ data, name, type, getDataAsString: () => data.toString("utf8"), setContentType() { return this; } });
const file = (name, data) => { const f = { id: "f" + ++ids, name, data, getId: () => f.id, getName: () => f.name, setTrashed() { f.gone = true; }, getBlob: () => blob(f.data, "", f.name) }; return byId[f.id] = f; };
const folder = name => {
    const d = { id: "d" + ++ids, name, files: [], subs: [], bin: false, getId: () => d.id, getName: () => name, isTrashed: () => d.bin, setTrashed(b) { d.bin = b; },
        createFolder: n => { const x = folder(n); d.subs.push(x); return x; }, getFolders: () => iter(d.subs.filter(x => !x.bin)), getFoldersByName: n => iter(d.subs.filter(x => !x.bin && x.name === n)),
        createFile: (a, text) => { const x = typeof a === "string" ? file(a, Buffer.from(text)) : file(a.name, a.data); d.files.push(x); return x; }, getFiles: () => iter(d.files.filter(x => !x.gone)), getFilesByName: n => iter(d.files.filter(x => !x.gone && x.name === n)) };
    return byId[d.id] = d;
};
const drive = folder("My Drive"), get = id => { if (!byId[id]) throw new Error("not found"); return byId[id]; };
const props = {}, triggers = [];
let clock = Date.parse("2026-12-29T18:00:00.000Z") - Date.now(), says = [], answers = [], lockFree = true;
class FakeDate extends Date { constructor(...a) { a.length ? super(...a) : super(Date.now() + clock); } static now() { return Date.now() + clock; } }
const ctx = { console: { log() {}, warn() {}, error(e) { if (process.env.SHOW) console.log("  (script)", e); } }, JSON, Math, Object, Array, Number, String, Error, RegExp, Date: FakeDate, encodeURIComponent, UrlFetchApp,
    DriveApp: { createFolder: n => drive.createFolder(n), getFolderById: get, getFileById: get },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k in props ? props[k] : null, setProperty: (k, v) => { if (String(v).length > 9000) throw new Error("too long for a property"); props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
    LockService: { getDocumentLock: () => ({ tryLock: () => lockFree, releaseLock() {} }), getScriptLock: () => { throw new Error("must not take the app's lock"); } },
    ScriptApp: { getOAuthToken: () => "owner", getProjectTriggers: () => triggers.slice(), deleteTrigger: t => { triggers.splice(triggers.indexOf(t), 1); }, newTrigger: fn => { const t = { fn, getHandlerFunction: () => fn }; const b = { timeBased: () => b, everyDays: () => b, atHour: h => (t.hour = h, b), after: () => b, inTimezone: () => b, create: () => { triggers.push(t); return t; } }; return b; } },
    ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: "json" } },
    Utilities: { newBlob: (d, t, n) => blob(Buffer.from(d), t, n), gzip: (b, n) => blob(zlib.gzipSync(b.data), "", n || b.name), ungzip: b => blob(zlib.gunzipSync(b.data), "", b.name), sleep() {},
        formatDate: (d, z, f) => f === "Z" ? "-0800" : new Date(+d + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ") },
    SpreadsheetApp: { getUi: () => ({ alert: t => { says.push(t); }, prompt: (title, text) => { says.push(title + "\n" + text); const a = answers.shift(); return { getSelectedButton: () => a === undefined ? "no" : "ok", getResponseText: () => a }; }, ButtonSet: {}, Button: { OK: "ok" } }) } };
vm.createContext(ctx); vm.runInContext(src, ctx);
const run = code => vm.runInContext(code, ctx);
const night = days => { clock += days * 86400000; };

// ---------- the database ----------
const enc = v => v === null ? { nullValue: null } : v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === "string" ? { stringValue: v } : typeof v === "boolean" ? { booleanValue: v } : typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
    : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const wipe = () => http(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "delete" });
const write = writes => { for (let i = 0; i < writes.length; i += 400) { const r = http(BASE + ":commit", { method: "post", payload: JSON.stringify({ writes: writes.slice(i, i + 400) }) }); if (r.getResponseCode() !== 200) throw new Error(r.getContentText().slice(0, 400)); } };
const name = p => `projects/${PROJECT}/databases/(default)/documents/${p}`;
const put = docs => write(Object.entries(docs).map(([p, d]) => ({ update: { name: name(p), fields: enc(d).mapValue.fields } })));
const drop = paths => write(paths.map(p => ({ delete: name(p) })));
const COLS = ["users", "settings", "crewRoles", "venueCards", "jobs", "avail", "bookings", "shows", "loans", "maintenance", "discrepancies", "reminders", "audits", "auditLines", "checkTicks", "logs", "inventory", "peopleCopy", "availMonths", "prefs"];
const all = () => { const out = {}; COLS.forEach(c => { let t = ""; do { const b = JSON.parse(http(`${BASE}/${c}?pageSize=300${t ? "&pageToken=" + encodeURIComponent(t) : ""}`).getContentText()); (b.documents || []).forEach(d => { out[d.name.split("/documents/")[1]] = d.fields || {}; }); t = b.nextPageToken || ""; } while (t); }); return out; };
const flat = v => run("flat_")(v), bare = (d, p) => { const x = { ...d }; delete x.chg; delete x.updatedAt; if (p === "settings/app") delete x.bookingPaused; return flat(x); };
const T = (d = 0) => new FakeDate(FakeDate.now() + d * 86400000);

const part = process.argv[2] || "";       // "small" or "large" runs one half
if (part !== "large") {
wipe();
const world = {}, at = T(-2).toISOString();
world["settings/app"] = { appName: "Showbase", bookingPaused: true, publishedMonths: ["2027-01"], ratio: 1.5, big: 12345678901, none: null, list: [], deep: { a: [{ b: [1, 2, { c: "é — 中文 \"q\"" }] }], "odd.key `x`": 1 } };
world["settings/venues"] = { list: ["LT1"] }; world["crewRoles/all"] = { rows: { u1: ["SE"] }, updatedAt: at }; world["venueCards/v1"] = { name: "LT1", updatedAt: at };
for (let i = 1; i <= 700; i++) world["users/u" + i] = { email: `p${i}@x.com`, displayName: "P" + i, role: i === 1 ? "Admin" : i < 5 ? "Co-Admin" : "Member", status: "active", perm: { shows: { mine: true } }, updatedAt: at };
["2026-08", "2026-12", "2027-01"].forEach(m => { for (let i = 1; i <= 120; i++) world[`avail/u${i}_${m}`] = { uid: "u" + i, month: m, avail: ["05"], soft: [], conf: [], updatedAt: at }; world["jobs/j" + m] = { month: m, date: m + "-05", title: "Show " + m, crew: [{ uid: "u5", st: "C" }], updatedAt: at }; });
for (let i = 1; i <= 50; i++) world[`bookings/u${i}_2027-01`] = { uid: "u" + i, month: "2027-01", soft: [], conf: ["05"], shows: { "05": "j2027-01" }, updatedAt: at, chg: T(-1) };
world["shows/s1"] = { title: "Gala", status: "out", items: [{ name: "XLR", qty: 4 }], updatedAt: at, chg: T(-1) }; world["loans/l1"] = { status: "collected", items: [], chg: T(-1) };
world["maintenance/t1"] = { stage: "request", chg: T(-1) }; world["discrepancies/d1"] = { status: "open", chg: T(-1) }; world["reminders/r1"] = { month: "2027-01", chg: T(-1) };
world["audits/a1"] = { name: "R", status: "closed", startedAt: at, closedAt: at, summary: { parts: 1 } }; world["auditLines/a1_0"] = { roundId: "a1", items: [{ label: "x" }] }; world["checkTicks/a2_0"] = { roundId: "a2", ticks: { x: { checked: true } } };
for (let i = 1; i <= 650; i++) world["logs/g" + i] = { at: T(-3 + i / 1000).toISOString(), action: "Edited", note: "n" + i };
const stock = {}; for (let i = 1; i <= 900; i++) stock["i" + i] = { category: i % 2 ? "Mics" : "Cables", model: "M" + i, qty: i, updatedAt: at };
const bundles = () => { const o = { "invMeta/changes": { seq: 5, bundles: {}, recent: [], updatedAt: at } }; ["Mics", "Cables"].forEach(c => { o["invBundles/" + c] = { v: 1, items: Object.fromEntries(Object.entries(stock).filter(([, a]) => a.category === c)) }; o["invMeta/changes"].bundles[c] = { v: 1 }; }); return o; };
Object.entries(stock).forEach(([k, v]) => { world["inventory/" + k] = v; });
world["prefs/u1"] = { pushToken: "PRIVATE-PUSH" };
put(world); put(bundles()); put({ "peopleCopy/all": { rows: {} }, "availMonths/2027-01": { rows: {} }, "invBundles/old": { v: 1, items: { sold: { model: "Sold last year" } } } });

// ------------------------------------------------ the first night
run("setUpFullBackup()");
const root = drive.subs[0], copies = () => root.subs.filter(f => !f.bin && /^\d{4}/.test(f.name)).map(f => f.name);
const mani = n => JSON.parse(root.subs.find(f => f.name === n).files.find(f => f.name === "manifest.json").data);
check("setting it up starts the nightly timer and makes the first copy, a full one", triggers.length === 1 && triggers[0].fn === "nightlyFullBackup" && triggers[0].hour === 2 && copies().length === 1 && /2026-12-30 0200 monthly/.test(copies()[0]) && /first copy is made/.test(says[0]));
const m1 = mani(copies()[0]);
check("every kind of record is in it, with the right numbers", m1.n.users === 700 && m1.n.avail === 360 && m1.n.bookings === 50 && m1.n.jobs === 3 && m1.n.invBundles === 3 && m1.n.logins === 2 && m1.n.logs === 650 && m1.n.auditLines === 1 && m1.n.checkTicks === 1 && m1.n.audits === 1);
const everything = Object.values(byId).filter(f => f.data).map(f => /gz$/.test(f.name) ? zlib.gunzipSync(f.data).toString() : f.data.toString()).join();
check("no passwords and no phone push addresses are in it", !/SECRET|passwordHash|PRIVATE-PUSH/.test(everything));
const asked = calls.filter(c => /runQuery/.test(c)).length;
check(`it asks in pages (${asked} questions) and as one moment of the database`, asked < 40 && !!m1.moment);
check("the script's own address says when the last copy was finished, and nothing else about it", (r => r.ok && r.full.slice(0, 10) === "2026-12-29" && r.release === "7.3.7" && Object.keys(r).length === 4)(JSON.parse(run("doGet()").s)));
says = []; run("fullBackupStatus()"); check("the menu says how it is", /is ON/.test(says[0]) && /users: 700/.test(says[0]));

// ------------------------------------------------ the next nights: only what changed
night(1);
put({ "users/u9": { ...world["users/u9"], displayName: "New name", updatedAt: T(-0.2).toISOString() }, "jobs/jnew": { month: "2027-01", date: "2027-01-09", title: "New", updatedAt: T(-0.2).toISOString() }, "bookings/u77_2027-01": { uid: "u77", month: "2027-01", conf: ["09"], updatedAt: T(-0.2).toISOString(), chg: T(-0.2) },
    "loans/l1": { status: "returned", items: [], chg: T(-0.2) }, "logs/new1": { at: T(-0.1).toISOString(), action: "Later" }, "settings/venues": { list: ["LT1", "LT2"] } });
drop(["venueCards/v1"]); stock.i3.qty = 999; delete stock.i4; put(bundles()); put({ "inventory/i3": stock.i3 }); drop(["inventory/i4"]); delete world["inventory/i4"];
calls = []; run("nightlyFullBackup()");
const m2 = mani(copies()[1]);
check("the next night is a small copy: what changed, plus the stock and the settings", /daily$/.test(copies()[1]) && m2.n.users === 700 && m2.n.jobs === 1 && m2.n.bookings === 1 && m2.n.loans === 1 && !m2.n.shows && m2.n.invBundles === 3 && m2.n.settings === 2 && m2.n.logs === 1);
const after2 = all();

// ------------------------------------------------ the database is lost
const groups = "['people','roster','settings','gear','loans','faults','rounds','stock','logins','log']";
const plan = (n, g, mode) => run("(n, g, m) => restorePlan_(n, g, m)")(n, run(g), mode);
let p = plan(copies()[1], groups, "missing");
check("nothing is missing: nothing would be written", p.todo.length === 0 && p.n.users.same === 700 && p.n.inventory.same === 899 && p.n.logins.same === 2);
wipe(); logins = logins.slice(1);
p = plan(copies()[1], groups, "missing");
check("everything is missing: all of it would come back, and it names who gets Admin or Co-Admin access", p.n.users.missing === 700 && p.n.inventory.missing === 899 && p.n.logins.missing === 1 && p.power.length > 4 && /P1: Admin/.test(p.power.slice(0, 4).join()) && p.power.slice(0, 4).every(x => /: (Admin|Co-Admin)/.test(x)) && /: Member/.test(p.power[4]));
let out = run("p => restoreStart_(p, { months: true })")(p);
const back = all();
const skip = k => /^(prefs|peopleCopy|availMonths)\//.test(k) || (k.startsWith("logs/") && !(k in after2)), wrong = [...new Set([...Object.keys(after2), ...Object.keys(back)])].filter(k => !skip(k) && !(after2[k] && back[k] && bare(after2[k], k) === bare(back[k], k)));
if (wrong.length) console.log(wrong.slice(0, 5), JSON.stringify(after2[wrong[0]]), JSON.stringify(back[wrong[0]]));
check(`put back: ${Object.keys(back).length} records are the same as before, field by field, and what was deleted before the copy stays deleted`, out.done && wrong.length === 0 && !back["inventory/i4"] && !back["venueCards/v1"] && back["inventory/i3"].qty.integerValue === "999");
check("...booking is paused, whatever the copy said", back["settings/app"].bookingPaused.booleanValue === true);
check("...records whose saves carry the database's own time carry a new one, so phones that kept a list see them", !!back["bookings/u1_2027-01"].chg.timestampValue && Math.abs(Date.parse(back["bookings/u1_2027-01"].chg.timestampValue) - Date.now()) < 120000);
check("...the sign-in account is back under its old number, the switched-off one stays switched off", logins.length === 2 && logins.some(u => u.localId === "u1" && u.email === "ann@x.com") && logins.find(u => u.localId === "u2").disabled);
check("...and the log says so", Object.values(back).some(d => d.action && d.action.stringValue === "Backup restored"));

// ------------------------------------------------ one mistake put right, the rest left alone
put({ "users/u9": { ...world["users/u9"], displayName: "Oops", role: "Member" }, "users/u10": { ...world["users/u10"], displayName: "Newer and right" }, "users/x1": { displayName: "Joined later", role: "Member" } }); drop(["users/u11", "shows/s1"]);
put({ "peopleCopy/all": { rows: {} }, "availMonths/2027-01": { rows: {} }, "bookingMonths/2027-01": { rows: {} } });
p = plan(copies()[1], "['people']", "missing"); out = run("p => restoreStart_(p)")(p); let nowDb = all();
check("only what is missing: one person back, changed ones and later ones untouched, other kinds not touched", p.todo.length === 1 && nowDb["users/u11"] && nowDb["users/u9"].displayName.stringValue === "Oops" && nowDb["users/x1"] && !nowDb["shows/s1"]);
check("...and the app's own copies of the people are thrown away, so nobody sees the old list", !nowDb["peopleCopy/all"] && !nowDb["availMonths/2027-01"]);
p = plan(copies()[1], "['people']", "replace");
put({ "users/u10": { ...world["users/u10"], displayName: "Changed while asking" } });           // between the comparison and RESTORE
out = run("p => restoreStart_(p)")(p); nowDb = all();
check("replace: the old version is back, and someone changed meanwhile is left alone", nowDb["users/u9"].displayName.stringValue === "New name" && nowDb["users/u10"].displayName.stringValue === "Changed while asking" && out.s.left === 1);
const kept = root.subs.find(f => f.name === "Restores").files.filter(f => /^before/.test(f.name)).map(f => zlib.gunzipSync(f.data).toString()).join();
check("...what was replaced is kept in Drive", /Oops/.test(kept));

// ------------------------------------------------ stopping and going on
wipe(); run("FULL_.WRITES = 300"); put({ "settings/app": { bookingPaused: true } });
p = plan(copies()[1], "['people','roster']", "missing"); out = run("p => restoreStart_(p)")(p);
check("a day's writes are limited: it stops and says when to go on", !out.done && out.why === "writes" && /5 PM/.test(run("r => restoreText_(r)")(out)) && Object.keys(all()).filter(k => k.startsWith("users/")).length < 700);
says = []; run("restoreFromBackup()"); check("...no second one starts over it", /not finished/.test(says[0]));
run("FULL_.WRITES = 100000"); night(1); http(BASE + "/settings/app", { method: "delete" }); put({ "settings/app": { bookingPaused: false } });
says = []; run("continueRestore()"); check("...and not while people can book", /Pause booking/.test(says[0]));
put({ "settings/app": { bookingPaused: true } }); let lost = 0; refuse = (u, o) => /:commit$/.test(u) && (lost++ === 1);
says = []; run("continueRestore()"); refuse = null; check("...the database not answering stops it, nothing is lost", /Stopped/.test(says[0]) && !!props.restoreRun);
{ const r = JSON.parse(props.restoreRun); r.at -= 100; props.restoreRun = JSON.stringify(r); }       // the answer of the last save got lost: 100 are sent again
says = []; run("continueRestore()"); nowDb = all();
check("...then all of it is there, and sending some twice did no harm", /^Done/.test(says[0]) && !/left alone/.test(says[0]) && Object.keys(nowDb).filter(k => k.startsWith("users/")).length === 700 && Object.keys(nowDb).filter(k => k.startsWith("avail/")).length === 360 && !props.restoreRun);

// ------------------------------------------------ the menu
const menu = (...a) => { says = []; answers = a; run("restoreFromBackup()"); return says.join("\n"); };
{ const was = all()["users/u20"], perm = x => ({ email: "u20@x.com", displayName: "P20", role: "Member", status: "active", perm: x, updatedAt: "2026-12-01T00:00:00.000Z" });
  put({ "users/u20": perm({ avail: { book: true } }) }); const q = run("restorePlan_(copies_()[0].name, ['people'], 'replace')"); check("replacing someone who has fewer ticks in the copy is no new power", !q.power.some(x => /P20/.test(x)));
  put({ "users/u20": was }); }
drop(["users/u20"]);
check("menu: a wrong number, an unknown kind, or no RESTORE changes nothing", /no number 9/.test(menu("9")) && /numbers from the list/.test(menu("1", "44")) && /Nothing was changed/.test(menu("1", "1", "1", "COMPARE", "yes")) && !all()["users/u20"]);
put({ "settings/app": { bookingPaused: false } }); check("menu: the roster only while booking is paused", /First tick/.test(menu("1", "2", "1")));
check("menu: typed RESTORE puts the one missing person back", /Done: 1 records/.test(menu("1", "1", "1", "COMPARE", "RESTORE")) && !!all()["users/u20"]);

// ------------------------------------------------ long nights and failures
wipe(); put(world); put(bundles()); night(5);
run("FULL_.READS = 500"); run("nightlyFullBackup()");
{ run("nightlyFullBackup()"); run("nightlyFullBackup()"); }
check("a night's reads are limited, however often it is started: the copy goes on the next night and isn't offered before it is finished", !!props.fullRun && run("copies_()").filter(c => c.m).length === 2);
for (let i = 0; i < 8 && props.fullRun; i++) { night(0.4); run("nightlyFullBackup()"); }
const last = copies()[copies().length - 1]; check("...and is complete at the end", !props.fullRun && /monthly$/.test(last) && mani(last).n.users === 700 && mani(last).n.avail === 360); run("FULL_.READS = 15000");
night(8); run("nightlyFullBackup()"); const wk = copies()[copies().length - 1], mw = mani(wk);
check("after a week a full copy again, with everything", /weekly$/.test(wk) && mw.n.avail === 360);
night(7); { let n = 0; between = u => { if (/runQuery/.test(u) && ++n === 8) { between = null; put({ "venueCards/late": { name: "late" }, "loans/late": { status: "x", chg: T(1) } }); } }; } run("nightlyFullBackup()"); const w2 = copies()[copies().length - 1], mw2 = mani(w2);
check("...and again a week later", /weekly$/.test(w2) && mw2.n.avail === 360 && mw2.n.users === 700);
check("saved while the copy was being made: not in it (one moment), the next copy has it", !mw2.n.venueCards === false && mw2.n.loans === 1 && !!all()["loans/late"]);
p = plan(w2, "['roster']", "missing"); check("...and a restore from it has the oldest months", p.n.avail.same === 360 && p.n.jobs.same === 3);
night(1); refuse = u => /runQuery/.test(u); let err = ""; try { run("nightlyFullBackup()"); } catch (e) { err = e.message; } refuse = null;
check("the database not answering: the timer fails loudly, nothing half is offered", /503/.test(err) && !!props.fullFailed && run("copies_()")[0].m === null);
run("nightlyFullBackup()"); check("...and the next try finishes that copy", run("copies_()")[0].m !== null);
const lf = byId[JSON.parse(JSON.stringify(run("copies_()[0].folder.getId()")))], uf = lf.files.find(f => /^settings/.test(f.name)); uf.data = zlib.gzipSync("{}"); let e2 = ""; try { plan(lf.name, "['settings']", "missing"); } catch (e) { e2 = e.message; }
check("a damaged file is refused before anything is written", /damaged/.test(e2));
lockFree = false; check("two at once: the second waits for another time", run("runFull_()").done === false); lockFree = true;
for (let i = 0; i < 16; i++) { night(7); run("nightlyFullBackup()"); }
const left = copies(); check("old copies are cleared away, one a month stays, the newest always", left.filter(n => /daily/.test(n)).length === 0 && left.filter(n => /weekly/.test(n)).length <= 9 && left.filter(n => /monthly/.test(n)).length >= 5);
{ const was = byId[root.id]; let n = 0, e3 = ""; byId[root.id] = undefined; try { run("nightlyFullBackup()"); } catch (e) { e3 = e.message; } byId[root.id] = was; check("Drive not answering: it says so, and never starts a second folder", /could not be opened/.test(e3) && drive.subs.length === 1); void n; }
{ // the answer stops in the middle, with "all well" on the outside
    night(1); const f0 = ctx.UrlFetchApp.fetch; let n = 0, e4 = ""; ctx.UrlFetchApp.fetch = (u, o) => { const r = f0(u, o); if (/runQuery/.test(u) && /"users"/.test(o.payload) && ++n === 2) { const t = JSON.parse(r.getContentText()).slice(0, 100).concat({ error: { code: 13 } }); return { getResponseCode: () => 200, getContentText: () => JSON.stringify(t) }; } return r; };
    try { run("nightlyFullBackup()"); } catch (e) { e4 = e.message; } ctx.UrlFetchApp.fetch = f0;
    check("an answer that stops half-way is never taken for the end of the list", /in the middle/.test(e4) && run("copies_()")[0].m === null);
    // cut off between writing a file and noting it
    const sp = ctx.PropertiesService.getScriptProperties, real = sp(); let k = 0; ctx.PropertiesService.getScriptProperties = () => ({ ...real, setProperty: (a, b) => { if (a === "fullRun" && ++k === 1) throw new Error("cut"); real.setProperty(a, b); } });
    try { run("nightlyFullBackup()"); } catch (e) { /* cut */ } ctx.PropertiesService.getScriptProperties = sp; drop(["users/u699"]); night(0.05);
    run("nightlyFullBackup()"); const c = run("copies_()")[0]; check("cut off between writing and noting: the next try writes that file again and finishes", c.m && c.m.n.users === 699 && !props.fullFailed);
}
{ // the stock is rebuilt between two parts of one copy: the list and the groups are taken again together
    night(1); refuse = (u, o) => /runQuery/.test(u) && /"invBundles"/.test(o.payload); try { run("nightlyFullBackup()"); } catch (e) { /* stopped at the stock */ } refuse = null; const at = JSON.parse(props.fullRun).step;
    drop(["invBundles/Mics", "invBundles/Cables"]); const o = bundles(), m = o["invMeta/changes"]; o["invBundles/n1"] = o["invBundles/Mics"]; o["invBundles/n2"] = o["invBundles/Cables"]; delete o["invBundles/Mics"]; delete o["invBundles/Cables"]; m.bundles = { n1: { v: 1 }, n2: { v: 1 } }; put(o);
    night(0.2); run("nightlyFullBackup()"); const c = run("copies_()")[0]; check("rebuilt while a copy was half-way: all of the stock is in it", at === 5 && !!c.m && Object.keys(run("(n) => recordsAt_(n, ['stock'])")(c.name)).length === Object.keys(stock).length);
    drop(["invBundles/n1", "invBundles/n2"]); night(1); let e = ""; try { run("nightlyFullBackup()"); } catch (x) { e = x.message; } put(o); run("nightlyFullBackup()");
    check("no stock groups: it says so, and is right again as soon as they are rebuilt", /no stock groups/.test(e) && !!run("copies_()")[0].m);
    put({ "invMeta/changes": { seq: 1, bundles: {} } }); drop(["invBundles/n1", "invBundles/n2", ...Object.keys(all()).filter(k => k.startsWith("inventory/"))]); night(1); run("nightlyFullBackup()"); check("an app without any stock yet is backed up too", !!run("copies_()")[0].m);
    put({ "inventory/zz": { model: "X" } }); night(1); let e9 = ""; try { run("nightlyFullBackup()"); } catch (x) { e9 = x.message; } drop(["inventory/zz"]); check("assets without any stock groups: the copy is refused, not called complete", /no stock groups to copy/.test(e9) && !run("copies_()")[0].m);
}
root.bin = true; run("nightlyFullBackup()"); check("the folder thrown away by mistake: a new one, with a full copy", drive.subs.length === 2 && drive.subs[1].subs.some(f => /monthly$/.test(f.name)) && zlib.gunzipSync(drive.subs[1].subs.find(f => f.name === "Log").files[0].data).toString().split("\n").length >= 650);

}
if (part !== "small") {
// ------------------------------------------------ 20,000 assets in 40 stock groups
wipe(); drive.subs.length = 0; triggers.length = 0; Object.keys(props).forEach(k => { delete props[k]; }); says = []; logins = []; refuse = between = null; night(1);
run("FULL_.READS = 15000; FULL_.WRITES = 12000");      // the real limits again: the first half of these checks changes them
const at = T(-2).toISOString(), G = 40, size = g => g === 17 ? 200 : g === 1 ? 800 : 500, big = {}, list = { "invMeta/changes": { seq: 9, bundles: {}, recent: [], updatedAt: at } };
for (let g = 1; g <= G; g++) { const items = {}; for (let i = 1; i <= size(g); i++) { const a = { category: "C" + g, model: `M${g}-${i}`, updatedAt: at }; items[`a${g}-${i}`] = a; big[`inventory/a${g}-${i}`] = a; } list["invBundles/g" + g] = { v: 3, items }; list["invMeta/changes"].bundles["g" + g] = { v: 3, n: size(g) }; }
const groupsIn = () => Object.entries(list).forEach(([k, v]) => put({ [k]: v }));
put(big); groupsIn(); put({ "settings/app": { appName: "S", bookingPaused: true, publishedMonths: ["2027-01"] } });
const nightly = () => { try { run("nightlyFullBackup()"); return ""; } catch (e) { return e.message; } };
run("setUpFullBackup()"); const good = props.fullLast, first = () => run("copies_()"), answer = () => JSON.parse(run("doGet()").s);
check("20,000 assets in 40 groups: the copy is whole, and says how many assets it holds", first()[0].m && first()[0].m.assets === 20000 && first()[0].m.n.invBundles === 40 && !answer().fullFailed);
night(1); drop(["invBundles/g17"]); let e = nightly();
check("one group of 40 missing (39 of 40, 19,800 of 20,000 assets): refused, with the numbers", /39 of 40 stock groups/.test(e) && /19,800 of 20,000 assets/.test(e) && !first()[0].m);
check("...the last good copy is untouched and still the one offered", props.fullLast === good && first().filter(c => c.m).length === 1);
says = []; run("fullBackupStatus()"); check("...the menu and the Release check say so", /^WARNING/.test(says[0]) && /last good one/.test(says[0]) && answer().fullFailed === true && answer().full === JSON.parse(good).at);
put({ "invBundles/g17": list["invBundles/g17"], "invBundles/g1": { v: 3, items: Object.fromEntries(Object.entries(list["invBundles/g1"].items).slice(0, 600)) } }); night(1); e = nightly();
check("all 40 groups there, but 200 assets short (19,800 of 20,000): refused", /40 of 40 stock groups/.test(e) && /19,800 of 20,000 assets/.test(e) && !first()[0].m && props.fullLast === good);
put({ "invBundles/g1": list["invBundles/g1"], "invBundles/g17": { ...list["invBundles/g17"], v: 2 } }); night(1); e = nightly();
check("a group in another version than the list names: refused", /1 in an old version/.test(e) && !first()[0].m);
put({ "invBundles/g17": list["invBundles/g17"] }); night(1); e = nightly();
check("put right: the next copy is whole and the warning is gone", !e && first()[0].m && first()[0].m.assets === 20000 && !answer().fullFailed && props.fullLast !== good);

// ------------------------------------------------ putting 20,000 assets back within the free plan's day
const menu = (...a) => { says = []; answers = a; run("restoreFromBackup()"); return says.join("\n"); }, go = (...a) => { says = []; answers = a; run("continueRestore()"); return says.join("\n"); };
let reads = 0, wrote = 0; const real = ctx.UrlFetchApp.fetch;
ctx.UrlFetchApp.fetch = (u, o) => { const p = o && o.payload ? JSON.parse(o.payload) : {}; if (/:batchGet$/.test(u)) reads += p.documents.length; if (/:commit$/.test(u)) wrote += p.writes.length; return real(u, o); };
drop(Array.from({ length: 13000 }, (_, i) => Object.keys(big)[i])); night(0.5);
let t = menu("1", "8", "1", "no");
check("restore: the cost is said before anything is compared, and stopping there costs nothing", /about 20,000 reads/.test(t) && /writes at most 20,000/.test(t) && /room for 1\d,\d{3} reads and 12,000 writes/.test(t) && /takes about 2 days/.test(t) && /no Rebuild inventory bundles/.test(t) && /Nothing was compared/.test(t) && reads === 0 && wrote === 0 && !props.restoreCmp);
t = menu("1", "8", "1", "COMPARE"); const day1 = reads;
check(`...the comparison stops before the reads kept for the app and the nightly copy (${day1})`, day1 > 9000 && day1 <= 12000 && /of 20,000 compared/.test(t) && /after 5 PM/.test(t) && !!props.restoreCmp);
check("...going on the same day reads nothing more, and a second restore can't start over it", /of 20,000 compared/.test(go()) && reads === day1 && /not finished/.test(menu("1")));
check("...the nightly copy still gets through in what is left (and says that the stock doesn't match while 13,000 assets are gone)", (() => { const err = nightly(); if (process.env.SHOW) console.log(err, props.dayUse, props.fullRun); return /stock is not complete/.test(err) && !props.fullRun; })());
put({ "work/rebuild": { id: "", name: "A", by: "a", at: T().toISOString(), day: T(1).toISOString(), done: true } }); night(1);
put({ "work/rebuild": { id: "", name: "A", by: "a", at: T().toISOString(), day: T(0.9).toISOString(), done: true } }); t = go();
check("...on a day the stock groups were rebuilt (20,000 reads) it waits too", reads === day1 && /of 20,000 compared/.test(t)); night(1);
t = go("no"); check("...the next day it finishes, each record read once, and asks", reads === 20000 && /13,000 missing/.test(t) && /Nothing was changed/.test(t) && /comparison is kept/.test(t));
put({ "work/imports": { until: T(0.5).toISOString(), n: 5000, by: "x", at: "" } }); wrote = 0; t = go("RESTORE");
const used = () => all2("work/imports").n; const all2 = p => run("(p) => docNow_(p).v")(p);
check("...asked again without reading again; the writes share the day with an import of 5,000", reads === 20000 && /7,000 of 13,000 done/.test(t) && /after 5 PM/.test(t) && wrote < 7100 && used() === 12000);
check("...the app is told what the restore read", all2("work/restore").reads >= 0 && !!all2("work/restore").until);
check("...the same day not one more", (() => { wrote = 0; go(); return wrote === 0; })()); night(1);
t = go(); check("...the next day the rest, and only what was needed is counted", /^Done: 6,000|^Done: 13,000/.test(t) && used() === 6000 && /Rebuild inventory bundles/.test(t) && /another day/.test(t) && !props.restoreRun);
check("...all 20,000 assets are there again", run("countAssets_({ loose: true })") === 20000);

// ------------------------------------------------ Primary Admin, published months, and what was deleted on purpose
wipe(); drive.subs.length = 0; Object.keys(props).forEach(k => { delete props[k]; }); night(1);
const P = (n, role, primary, more) => ({ displayName: n, email: n + "@x.com", role, status: "active", isPrimary: primary, perm: {}, updatedAt: at, ...more }), old = { "users/old": P("Olive", "Admin", true), "users/neo": P("Neo", "Member", false), "settings/app": { appName: "S", bookingPaused: true, publishedMonths: ["2027-01", "2027-02"] },
    "jobs/j1": { title: "Gala Night", date: "2027-01-09", month: "2027-01", crewUids: [], updatedAt: at }, "loans/l1": { borrowerName: "Bea", collectDate: "2026-12-20", status: "collected", items: [], chg: T(-1) }, "shows/s1": { title: "Gala Night gear", showDate: "2027-01-09", status: "out", items: [], chg: T(-1) } };
put(old); run("setUpFullBackup()");
const now = () => { put({ "users/old": P("Olive", "Admin", false, { displayName: "Olive B" }), "users/neo": P("Neo", "Admin", true), "settings/app": { appName: "New name", bookingPaused: true, publishedMonths: ["2027-01"] } }); drop(["jobs/j1", "loans/l1", "shows/s1"]); }, S = p => all2(p);
now(); t = menu("1", "1,2,3,4,5", "2", "COMPARE", "", "", "no");
check("restore: before RESTORE it names the show, the loan and the gear list that would come back", /Gala Night 2027-01-09/.test(t) && /Bea, from 2026-12-20 \(collected\)/.test(t) && /Gala Night gear 2027-01-09 \(out\)/.test(t) && /deleted them on purpose/.test(t));
check("...and who is and who was Primary Admin, and which months", /Today: Neo\nIn the copy: Olive/.test(t) && /Today: 2027-01\nIn the copy: 2027-01, 2027-02/.test(t) && /stays: Neo/.test(t) && /months stay: 2027-01\./.test(t));
t = menu("1", "1,2,3,4,5", "2", "COMPARE", "", "", "RESTORE");
check("...today's Primary Admin and published months stay by themselves; the rest is the old version", /Done/.test(t) && S("users/neo").isPrimary === true && S("users/neo").role === "Admin" && S("users/old").isPrimary === false && S("users/old").displayName === "Olive" && S("settings/app").appName === "S" && S("settings/app").publishedMonths.join() === "2027-01" && S("jobs/j1").title === "Gala Night");
now(); drop(["users/old"]); t = menu("1", "1", "1", "COMPARE", "", "RESTORE");
check("...also when only missing records come back: never a second Primary Admin", S("users/neo").isPrimary === true && S("users/old").isPrimary === false);
now(); t = menu("1", "1", "2", "COMPARE", "change primary admin", "no"); check("...half-typed words change nothing", /stays: Neo/.test(t));
logins = [{ localId: "old", email: "o@x.com" }]; now(); t = menu("1", "1,3", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "CHANGE MONTHS", "RESTORE");
check("...only when the owner types it do they change, each by itself, and there is one Primary Admin", /CHANGES to: Olive/.test(t) && /months CHANGE to: 2027-01, 2027-02/.test(t) && S("users/old").isPrimary === true && S("users/neo").isPrimary === false && S("users/neo").role === "Admin" && S("settings/app").publishedMonths.length === 2);
now(); t = menu("1", "1,3", "2", "COMPARE", "", "CHANGE MONTHS", "RESTORE"); check("...the months alone", S("users/neo").isPrimary === true && S("users/old").isPrimary === false && S("settings/app").publishedMonths.length === 2);
// the returning person opens the app between the question and RESTORE (it writes the time they were last there): both change together or not at all
const one = () => ["old", "neo"].filter(u => (S("users/" + u) || {}).isPrimary).join(), late = fn => { const ui = ctx.SpreadsheetApp.getUi, r = ui(); let done = false; ctx.SpreadsheetApp.getUi = () => ({ ...r, prompt: (a, b) => { const x = ui().prompt(a, b); if (/really/.test(a) && !done) { done = true; fn(); } return x; } }); return () => { ctx.SpreadsheetApp.getUi = ui; }; };
logins = [{ localId: "old", email: "o@x.com" }, { localId: "neo", email: "n@x.com" }];
now(); let undo = late(() => put({ "users/old": P("Olive", "Admin", false, { displayName: "Olive B", lastSeen: "now" }) })); t = menu("1", "1", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE"); undo();
check("Primary Admin changed by the owner's word: the other one opened the app meanwhile, still exactly one", one() === "old");
now(); put({ "work/imports": { until: T(0.5).toISOString(), n: 11999, by: "x", at: "" } }); t = menu("1", "1", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE");
check("...one save left today: nothing is changed, never half of it", one() === "neo" && /Stopped: .*5 PM/.test(t)); run("forgetRestore()"); drop(["work/imports"]);
now(); undo = late(() => { put({ "users/neo": P("Neo", "Admin", false), "users/third": P("Third", "Admin", true) }); }); t = menu("1", "1", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE"); undo();
check("...somebody else became Primary Admin since the comparison: stopped, nothing changed", one() === "" && S("users/third").isPrimary === true && /Primary Admin changed/.test(t)); run("forgetRestore()"); drop(["users/third"]);
now(); refuse = (u, o) => /:commit$/.test(u) && /isPrimary/.test(o.payload); t = menu("1", "1", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE"); refuse = null; check("...the database not answering: still today's", one() === "neo"); run("forgetRestore()");
logins = []; now(); t = menu("1", "1", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE"); check("...somebody who can't sign in any more is not made Primary Admin", one() === "neo" && /no sign-in account/.test(t)); run("forgetRestore()");
logins = [{ localId: "neo", email: "n@x.com" }, { localId: "old", email: "o@x.com", disabled: true }]; now(); t = menu("1", "1", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE"); check("...nor somebody whose sign-in is switched off", one() === "neo" && /switched off/.test(t)); run("forgetRestore()");
logins = [{ localId: "neo", email: "n@x.com" }, { localId: "newer", email: "O@x.com" }]; now(); { let e = ""; try { run("p => restoreStart_(p, { primary: true })")((q => { q.todo.push({ login: { uid: "old", email: "o@x.com" } }); return q; })(run("restorePlan_(copies_()[0].name, ['people'], 'replace')"))); } catch (x) { e = x.message; } check("...nor somebody whose address now belongs to another sign-in account", one() === "neo" && /another sign-in account/.test(e)); run("forgetRestore()"); }
// everybody lost, a restore over two days, and a new Primary Admin set up in between
wipe(); put({ "settings/app": { bookingPaused: true } }); { const q = run("restorePlan_(copies_()[0].name, ['people'], 'missing')"); run("FULL_.WRITES = 0"); run("p => restoreStart_(p)")(q); run("FULL_.WRITES = 12000"); put({ "users/host": P("Host", "Admin", true) }); run("restoreGo_()"); }
check("...a new Primary Admin set up while a restore waits: the old one comes back without that right", S("users/host").isPrimary === true && S("users/old").isPrimary === false);
// the settings record itself is gone: nothing is published today
now(); drop(["settings/app"]); t = menu("1", "3", "1", "COMPARE", "", "RESTORE"); check("...the settings are gone: no month becomes visible without being asked", /Today: none\nIn the copy: 2027-01, 2027-02/.test(t) && !(S("settings/app").publishedMonths || []).length && S("settings/app").appName === "S");
drop(["settings/app"]); t = menu("1", "3", "1", "COMPARE", "CHANGE MONTHS", "RESTORE"); check("...they do when the owner says so", S("settings/app").publishedMonths.length === 2);
wipe(); put({ "settings/app": { bookingPaused: true } }); t = menu("1", "1", "1", "COMPARE", "RESTORE"); check("...nobody left at all: the copy's Primary Admin comes back", S("users/old").isPrimary === true && !/Who is Primary/.test(t));
says = []; run("fullBackupStatus()"); check("the menu says what is in a copy and what is not", /In the copy: .*loans/.test(says[0]) && /NOT in the copy: Passwords, .*notifications, alerts .*Google Drive.*tabs/.test(says[0]));
}

if (part !== "large") {
// ------------------------------------------------ restore fixes of 7.3.7, each on a few records
const at = T(-2).toISOString(), P = (n, primary) => ({ displayName: n, email: n + "@x.com", role: "Admin", status: "active", isPrimary: primary, perm: {}, updatedAt: at });
const rec = p => run("(p) => docNow_(p)")(p), S = p => rec(p) && rec(p).v;
const menu = (...a) => { says = []; answers = a; run("restoreFromBackup()"); return says.join("\n"); };
const fresh = docs => { wipe(); drive.subs.length = 0; Object.keys(props).forEach(k => { delete props[k]; }); refuse = between = null; logins = []; night(1); run("FULL_.READS = 15000; FULL_.WRITES = 12000"); put(docs); run("setUpFullBackup()"); };
const nightly = () => { night(1); try { run("nightlyFullBackup()"); return ""; } catch (e) { return e.message; } };
const day = T(30).toISOString().slice(0, 10), month = day.slice(0, 7), dd = day.slice(8);
const book = (u, show) => ({ uid: u, month, soft: [], conf: show ? [dd] : [], shows: show ? { [dd]: show } : {}, updatedAt: at, chg: T(-1) });
const app = { appName: "S", bookingPaused: true, publishedMonths: [month] };

fresh({ "settings/app": app, "users/a": P("A", true), "jobs/G": { title: "Gala", date: day, month, kind: "show", crewUids: ["p", "q"], crew: [{ uid: "p", name: "Pat" }, { uid: "q", name: "Quinn" }], updatedAt: at },
    [`bookings/p_${month}`]: book("p", "G"), [`bookings/q_${month}`]: book("q", "G") });
drop(["jobs/G"]); put({ [`bookings/p_${month}`]: book("p", "OTHER"), [`bookings/q_${month}`]: book("q", "") });
let t = menu("1", "2", "1", "COMPARE", "RESTORE");
check("a restored show leaves off only crew who are on another show by now; the others stay on its list and are named", S("jobs/G").crewUids.join() === "q" && S("jobs/G").crew.length === 1 && /LEFT OFF, on another show: Pat/.test(t) && /NOT booked: Quinn/.test(t));

drop(["settings/app"]); t = menu("1", "3", "1", "no");
check("the settings are lost: booking is paused before anything else, even if the restore is then given up", S("settings/app").bookingPaused === true && /just been paused/.test(t) && /Nothing was compared/.test(t)); run("forgetRestore()");

const maint = { on: true, by: "a@x", at };
put({ "settings/app": { ...app, appName: "changed", maint } }); menu("1", "3", "2", "COMPARE", "RESTORE");
check("maintenance on now, off in the copy: a restore leaves it on", S("settings/app").appName === "S" && S("settings/app").maint.on === true);
drop(["settings/app"]); put({ "settings/app": { bookingPaused: true, maint } }); menu("1", "3", "1", "COMPARE", "CHANGE MONTHS", "RESTORE");
check("...settings lost and Maintenance pressed since: they still count as gone and come back, maintenance stays on", S("settings/app").appName === "S" && S("settings/app").maint.on === true);
fresh({ "settings/app": { ...app, maint }, "users/a": P("A", true) }); put({ "settings/app": { ...app, appName: "changed" } }); menu("1", "3", "2", "COMPARE", "RESTORE");
check("...on in the copy, off now: a restore does not switch it on", S("settings/app").appName === "S" && !S("settings/app").maint);

const asset = model => ({ category: "c", model, updatedAt: at });
fresh({ "settings/app": app, "users/a": P("A", true), "invMeta/changes": { seq: 2, bundles: { g: { v: 1 } } }, "invBundles/g": { v: 1, items: { i1: asset("M") } }, "inventory/i1": asset("M") });
put({ "inventory/i1": asset("CHANGED") }); menu("1", "8", "2", "COMPARE", "RESTORE"); const e1 = nightly(), e2 = nightly();
check("assets replaced by a restore: no nightly copy from the old stock groups until they are rebuilt", S("inventory/i1").model === "M" && /not been rebuilt/.test(e1) && /not been rebuilt/.test(e2) && run("copies_()").filter(c => c.m).length === 1);
put({ "work/rebuild": { id: "r2", done: true, at, by: "a", name: "A", day: at } }); const e3 = nightly();
check("...and kept again after the rebuild", !e3 && !props.stockRestored && run("copies_()").filter(c => c.m).length === 2);

fresh({ "settings/app": app, "users/old": P("Olive", true), "users/neo": P("Neo", false), "venueCards/v1": { name: "V", updatedAt: at } });
put({ "users/old": P("Olive", false), "users/neo": P("Neo", true) }); drop(["venueCards/v1"]); logins = [{ localId: "old", email: "o@x.com" }, { localId: "neo", email: "n@x.com" }];
{ const gzip = ctx.Utilities.gzip; let swapped = false; between = (u, o) => { if (/:commit$/.test(u) && /isPrimary/.test(o.payload)) swapped = true; };
    ctx.Utilities.gzip = (...a) => { if (swapped) throw new Error("cut off"); return gzip(...a); };
    t = menu("1", "1,3", "2", "COMPARE", "CHANGE PRIMARY ADMIN", "RESTORE"); ctx.Utilities.gzip = gzip; between = null; }
const half = /cut off/.test(t) && S("users/old").isPrimary === true && S("users/neo").isPrimary === false && !S("venueCards/v1") && !!props.restoreCmp;
says = []; answers = ["CHANGE PRIMARY ADMIN", "RESTORE"]; run("continueRestore()"); t = says.join("\n");
check("cut off just after the change of Primary Admin: Continue a restore goes on, still exactly one", half && /Done/.test(t) && S("users/old").isPrimary === true && S("users/neo").isPrimary === false && !!S("venueCards/v1") && !props.restoreCmp && !props.restoreRun);
}

wipe();
console.log(`\n${pass}/${pass + fail} backup and restore checks passed`);
process.exit(fail ? 1 : 0);
