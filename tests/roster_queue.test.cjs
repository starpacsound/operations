// Offline checks of the Shows Sheet queue in public/js/availability.js (Roster, sheetView, bookingMailNotice,
// the Roster.push line of saveMine) with a fake sign-in, localStorage, fetch and clock. No browser, no Firebase.
// "Closing the app" = dropping one loaded copy of the file; "opening it again" = loading a new copy on the same storage.
// Run: node tests/roster_queue.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const read = f => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
const SRC = read("availability.js");
const URL_ = "https://script.example/macros/s/x/exec";
const M = "2031-03", M2 = "2031-04";
const HOUR = 3600 * 1000;

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// ---------- shared by every loaded copy: the device's storage, the network and the clock ----------
const storage = new Map();
const localStorage = { getItem: k => storage.has(k) ? storage.get(k) : null, setItem: (k, v) => { storage.set(k, String(v)); }, removeItem: k => { storage.delete(k); } };
let clock = Date.UTC(2031, 2, 1, 2, 0, 0);
class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock); }
    static now() { return clock; }
}
let timers = [], timerSeq = 0;
const setTimeoutF = (fn, ms) => { const id = ++timerSeq; timers.push({ id, at: clock + Math.max(0, +ms || 0), fn }); return id; };
const clearTimeoutF = id => { timers = timers.filter(t => t.id !== id); };
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
async function advance(ms) {
    const end = clock + ms;
    for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift(); clock = Math.max(clock, t.at); t.fn();
        await settle();
    }
    clock = end; await settle();
}
// the network: every request the app makes to the shows script, and what the script answers next
let sent = [], answer = () => ({ ok: true, months: [] });
const fetchF = async (url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push({ url, body, keepalive: !!opt.keepalive, at: clock });
    const out = await answer(body);
    return { json: async () => out };
};
let toasts = [];

// One loaded copy of availability.js, as when the app is opened. Its sign-in can be switched like shell.js does.
function openApp(uid) {
    const listeners = {};
    const doc = { visibilityState: "visible", hidden: false, addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); } };
    const ctx = {
        console: { log() {}, warn() {}, error() {} }, JSON, Promise, Map, Set, Math, Object, Array, String, Number, Boolean, RegExp, Error, isFinite, Infinity,
        Date: FakeDate, setTimeout: setTimeoutF, clearTimeout: clearTimeoutF, localStorage, fetch: fetchF, document: doc,
        window: { APP_CONFIG: { showsWebAppUrl: URL_ } }, authUser: uid ? { uid } : null,
        $: () => null, toast: (msg, kind, ms) => toasts.push({ msg, kind, ms }), friendlyError: e => String(e && e.message || e),
        nowIso: () => new FakeDate().toISOString(), myEmail: () => "me@x.com", myName: () => "Me", profile: { casualId: "SC0001" },
        availMine: [], commits: [],
        // v6.5's saveMine sends list changes (bundles.js Fv) and waits for the list of my months to have answered
        uniq: arr => [...new Set(arr)], Fv: { union: (...v) => ({ __fv: "union", v }), remove: (...v) => ({ __fv: "remove", v }) }
    };
    ctx.store = { mode: "cloud", getIdToken: async () => ctx.authUser ? "tok-" + ctx.authUser.uid : null };
    ctx.commitOps = async ops => { ctx.commits.push(ops); };
    vm.createContext(ctx);
    vm.runInContext(SRC + "\nthis.Roster = Roster; this.saveMine = saveMine; this.listAnswered = rows => { availMine = rows; if (typeof availMineSeen !== 'undefined') availMineSeen = rows; }; this.bookingMailNotice = typeof bookingMailNotice === 'function' ? bookingMailNotice : null;", ctx);
    return {
        ctx, R: ctx.Roster,
        signIn(u) { ctx.authUser = u ? { uid: u } : null; },
        // shell.js teardown (sign-out) then startApp (sign-in), as they call the queue
        signOut() { if (typeof ctx.Roster.reset === "function") ctx.Roster.reset(); ctx.authUser = null; },
        start() { if (typeof ctx.Roster.resume === "function") ctx.Roster.resume(); },
        hide() { doc.visibilityState = "hidden"; doc.hidden = true; (listeners.visibilitychange || []).forEach(fn => fn()); }
    };
}
const reset = () => { storage.clear(); timers = []; sent = []; toasts = []; answer = () => ({ ok: true, months: [] }); };
const keyOf = uid => "sb_shows_pending_" + uid;
const stored = uid => { try { return JSON.parse(storage.get(keyOf(uid)) || "null"); } catch (e) { return "unreadable"; } };
const months = () => sent.map(s => s.body.months);
const J = x => JSON.stringify(x);

(async () => {
    // ---------- a booking, then the app is closed inside the wait, then opened again ----------
    reset();
    let a = openApp("u1");
    a.start();
    a.R.note({ uid: "c1", month: M, day: 3, now: "S" }); a.R.push(M);
    await advance(1000);
    const kept = stored("u1");
    check("R1: a waiting redraw and its booking notice are kept on the device, per person", !!kept && J(kept.months) === J([M]) && (kept.notices || []).length === 1
        && kept.notices[0].uid === "c1" && sent.length === 0);
    a = null;                                       // the tab is closed: its timer never runs
    timers = [];
    let b = openApp("u1");
    b.start();
    await advance(20000);
    check("R1: ...the next opening sends the month and the booking notice", sent.length === 1 && J(sent[0].body.months) === J([M]) && sent[0].body.notices.length === 1
        && sent[0].body.notices[0].uid === "c1" && sent[0].body.idToken === "tok-u1");
    check("R1: ...and once sent, nothing is left waiting on the device", stored("u1") === null);
    b.start(); await advance(20000);
    check("R1: ...opening again does not send it twice", sent.length === 1);

    // ---------- sign-out, someone else signs in on the same device ----------
    reset();
    a = openApp("u1"); a.start();
    a.R.note({ uid: "c1", month: M, day: 4, now: "C" }); a.R.push(M);
    await advance(500);
    a.signOut(); a.signIn("u2"); a.start();
    await advance(60000);
    check("H4: after sign-out, the next person's sign-in sends nothing of the first person's", !sent.some(s => s.body.months.includes(M) || s.body.idToken === "tok-u1"));
    check("H4: ...and it stays kept on the device for the first person", !!stored("u1") && J(stored("u1").months) === J([M]));
    a.R.note({ uid: "c2", month: M2, day: 9, now: "S" }); a.R.push(M2);
    await advance(20000);
    check("H4: ...the second person's own booking goes with their own sign-in, without the first person's notice",
        sent.length === 1 && J(sent[0].body.months) === J([M2]) && sent[0].body.idToken === "tok-u2" && J(sent[0].body.notices.map(n => n.uid)) === J(["c2"]));
    a.signOut(); a.signIn("u1"); a.start();
    await advance(20000);
    check("H4: the first person signs in again and theirs goes, under their own sign-in", sent.length === 2 && J(sent[1].body.months) === J([M])
        && sent[1].body.idToken === "tok-u1" && J(sent[1].body.notices.map(n => n.uid + n.day)) === J(["c14"]) && stored("u1") === null);
    // signed out while a send is on its way: the answer does not touch the next person's queue
    reset();
    a = openApp("u1"); a.start();
    let release; answer = () => new Promise(r => { release = () => r({ ok: true, months: [] }); });
    a.R.push(M); await advance(20000);
    a.signOut(); a.signIn("u2"); a.start();
    a.R.push(M2);
    release && release(); await settle();
    answer = () => ({ ok: true, months: [] });
    await advance(20000);
    check("H4: signed out while a send was on its way: the next person's waiting month still goes, the first person's is not sent again",
        sent.length === 2 && J(sent[1].body.months) === J([M2]) && sent[1].body.idToken === "tok-u2" && stored("u1") === null);

    // ---------- a failed send is kept, then retried in order ----------
    reset();
    a = openApp("u1"); a.start();
    let down = true;
    answer = () => { if (down) throw new Error("offline"); return { ok: true, months: [] }; };
    a.R.note({ uid: "c1", month: M, day: 1, now: "S" }); a.R.push(M);
    await advance(20000);
    const n1 = sent.length;
    a.R.note({ uid: "c2", month: M, day: 2, now: "C" }); a.R.push(M2);
    check("R1: a failed send is kept on the device (closing the app now loses nothing)", n1 >= 1 && !!stored("u1")
        && J(stored("u1").months.slice().sort()) === J([M, M2]) && J(stored("u1").notices.map(n => n.uid)) === J(["c1", "c2"]));
    down = false;
    await advance(60000);
    const last = sent[sent.length - 1];
    check("R1: ...and retried, with the notices in the order they were made", !!last && J(last.body.months.slice().sort()) === J([M, M2]) && J(last.body.notices.map(n => n.uid)) === J(["c1", "c2"])
        && stored("u1") === null);
    // the same day noted again while the first try was on its way and then failed: only the newest notice for that day is sent
    reset();
    a = openApp("u1"); a.start();
    answer = () => new Promise((_, no) => { release = () => no(new Error("offline")); });
    a.R.note({ uid: "c1", month: M, day: 1, now: "S" }); a.R.push(M);
    await advance(6000);
    a.R.note({ uid: "c1", month: M, day: 1, now: "C" }); a.R.push(M);
    answer = () => ({ ok: true, months: [] });
    release(); await settle();
    await advance(60000);
    const l2 = sent[sent.length - 1];
    check("R1: ...a day noted again while the send was failing goes once, as its newest state", !!l2 && J(l2.body.notices.map(n => n.now)) === J(["C"]));
    // no sign-in token for a moment (still the same person): kept and retried, not dropped
    reset();
    a = openApp("u1"); a.start();
    const realTok = a.ctx.store.getIdToken; let noTok = true;
    a.ctx.store.getIdToken = async () => noTok ? null : realTok();
    a.R.push(M); await advance(20000);
    noTok = false; await advance(60000);
    check("R1: no sign-in token for a moment: what was waiting is kept and sent later", sent.length === 1 && J(sent[0].body.months) === J([M]));
    // a month pushed while a send is on its way: the copy on the device keeps both until each is answered
    reset();
    a = openApp("u1"); a.start();
    answer = () => new Promise(r => { release = () => r({ ok: true, months: [] }); });
    a.R.push(M); await advance(20000);
    a.R.push(M2);
    const during = stored("u1");
    release(); await settle();
    check("R1: a month pushed while a send is on its way: the device keeps both until each is sent", !!during && J(during.months.slice().sort()) === J([M, M2])
        && !!stored("u1") && J(stored("u1").months) === J([M2]));
    answer = () => ({ ok: true, months: [] });
    await advance(20000);

    // ---------- several saves within the wait share one request; the wait is capped ----------
    reset();
    a = openApp("u1"); a.start();
    a.R.push(M); await advance(2000); a.R.push(M); await advance(2000); a.R.push(M2);
    await advance(30000);
    check("R1: several saves within the wait make one request", sent.length === 1 && J(sent[0].body.months.slice().sort()) === J([M, M2]));
    reset();
    a = openApp("u1"); a.start();
    const t0 = clock;
    for (let i = 0; i < 8; i++) { a.R.push(M); await advance(3000); }
    check("R1: ...a stream of saves still sends within 15 s of the first", sent.length >= 1 && sent[0].at - t0 <= 15000);
    await advance(30000);

    // ---------- the script redraws at most 6 months per request: more are sent in turn, none dropped ----------
    reset();
    a = openApp("u1"); a.start();
    const many = Array.from({ length: 8 }, (_, i) => `2031-${String(i + 1).padStart(2, "0")}`);
    many.forEach(m => a.R.push(m));
    await advance(30000);
    check("R1: more than 6 months waiting are sent 6 at a time, none dropped", sent.length === 2 && sent.every(x => x.body.months.length <= 6)
        && J(sent.flatMap(x => x.body.months).sort()) === J(many) && stored("u1") === null);

    // ---------- the page is hidden (tab closed, phone switched away): send at once ----------
    reset();
    a = openApp("u1"); a.start();
    a.R.push(M);
    await advance(100);
    a.hide(); await settle();
    check("R1: the page going hidden sends what is waiting at once (keepalive)", sent.length === 1 && sent[0].keepalive === true && J(sent[0].body.months) === J([M]));

    // ---------- the script's reply ----------
    reset();
    a = openApp("u1"); a.start();
    a.R.note({ uid: "c1", month: M, day: 3, now: "C" }); a.R.push(M);
    await advance(20000);
    check("old script: a reply of { ok: true } and nothing else: no warning, nothing left waiting", sent.length === 1 && toasts.length === 0 && stored("u1") === null);
    answer = () => ({ ok: true, months: [M], emails: { sent: 1, unsent: 2, quotaOut: 2, unsentNames: ["Marcus", "Nadia"] } });
    a.R.note({ uid: "c1", month: M, day: 4, now: "C" }); a.R.push(M);
    await advance(20000);
    const tw = toasts[toasts.length - 1];
    check("B14: an email report with unsent names reaches the booker, by name, and stays until dismissed", !!tw && tw.kind === "err" && tw.ms === Infinity
        && tw.msg.startsWith("2 booking emails could not be sent (Marcus, Nadia).") && /Today's email limit is used up/.test(tw.msg));
    toasts = [];
    a.ctx.bookingMailNotice && a.ctx.bookingMailNotice({ sent: 0, unsent: 1, quotaOut: 0, unsentNames: ["Marcus"] });
    check("B14: ...a failure the script can't explain says the limit MAY be used up", toasts.length === 1 && /^1 booking email could not be sent \(Marcus\)\. The daily email limit may be used up/.test(toasts[0].msg));
    toasts = [];
    if (a.ctx.bookingMailNotice) { a.ctx.bookingMailNotice(undefined); a.ctx.bookingMailNotice({}); a.ctx.bookingMailNotice({ sent: 3, unsent: 0, unsentNames: [] }); }
    check("B14: ...and nothing is shown when every email went out, or for an older script's reply", !!a.ctx.bookingMailNotice && toasts.length === 0);
    answer = () => ({ ok: false, error: "Invalid or expired sign-in token" });
    a.R.push(M); await advance(20000);
    check("a refused update ({ ok: false }) is kept for a retry, as before", !!stored("u1") && J(stored("u1").months) === J([M]));
    answer = () => ({ ok: true, months: [] }); await advance(60000);

    // ---------- P4: each notice carries the time it was made ----------
    reset();
    a = openApp("u1"); a.start();
    a.R.note({ uid: "c1", month: M, day: 5, now: "C" }); a.R.push(M);
    const madeAt = clock;
    await advance(20000);
    const nt = sent.length ? sent[0].body.notices[0] : null;
    check("P4: each booking notice sent to the script carries the time it was made (t), keeping its shape", !!nt && nt.t === madeAt
        && nt.uid === "c1" && nt.month === M && nt.day === 5 && nt.now === "C");

    // ---------- waiting notices that are old by the next opening ----------
    reset();
    storage.set(keyOf("u1"), J({ months: [M, "junk"], notices: [{ uid: "c1", month: M, day: 3, now: "S", t: clock - 7 * HOUR }, { uid: "c2", month: M, day: 4, now: "C", t: clock - 1 * HOUR }, { uid: "c3", month: M, day: 5, now: "C" }] }));
    b = openApp("u1"); b.start();
    await advance(20000);
    check("resume: an old waiting notice (over 6 hours) is not emailed, a recent one is, the month is still redrawn",
        sent.length === 1 && J(sent[0].body.months) === J([M]) && J(sent[0].body.notices.map(n => n.uid)) === J(["c2"]));
    check("resume: ...and the booker is told how many booking emails were not sent", toasts.some(x => /^2 booking changes were not emailed/.test(x.msg) && x.ms === Infinity));
    reset();
    storage.set(keyOf("u1"), "{not json");
    b = openApp("u1"); b.start(); await advance(20000);
    check("resume: an unreadable saved copy is ignored without an error", sent.length === 0);

    // ---------- saveMine: only a change the Sheet shows asks for a redraw ----------
    reset();
    a = openApp("u1"); a.start();
    a.ctx.availMine = [{ id: "u1_" + M, uid: "u1", month: M, name: "Me", casualId: "SC0001", avail: ["01"], soft: ["05"], conf: ["06"], withdrawn: [], times: {} }];
    await a.ctx.saveMine(M, { avail: ["01", "02", "05", "06"], times: { "02": "10:00-12:00" } }, []);
    await a.ctx.saveMine(M, { noAvail: true }, []);
    await advance(30000);
    check("R1: a free-day save that changes nothing the Sheet shows sends nothing", a.ctx.commits.length === 2 && sent.length === 0);
    await a.ctx.saveMine(M, { avail: ["01", "05", "06"], soft: [], withdrawn: ["05"] }, []);
    await advance(30000);
    check("R1: ...a save that touches a soft or confirmed day does", sent.length === 1 && J(sent[0].body.months) === J([M]));
    a.ctx.listAnswered([]);          // the list of my months has answered: there is no record for M2 yet
    await a.ctx.saveMine(M2, { avail: ["03"] }, []);
    await advance(30000);
    check("R1: ...a first save of a month with free days only sends nothing either", sent.length === 1 && a.ctx.commits.length === 4);
    a.ctx.availMine = [{ id: "u1_" + M, uid: "u1", month: M, name: "Old name", casualId: "SC0001", avail: ["06"], soft: [], conf: ["06"], withdrawn: [] }];
    await a.ctx.saveMine(M, { avail: ["06", "07"] }, []);
    await advance(30000);
    check("R1: ...a save that changes the name printed beside a booking does", sent.length === 2);
    // joined with v6.5 (K1): what a save changes is judged against the record the pop-up opened with, not against a
    // newer record that already holds someone else's booking
    const opened = { id: "u1_" + M, uid: "u1", month: M, name: "Me", casualId: "SC0001", avail: ["01"], soft: [], conf: [], withdrawn: [], times: {} };
    a.ctx.listAnswered([{ ...opened, avail: ["01", "09"], soft: ["09"] }]);       // a booker soft-booked day 09 while my pop-up was open
    const sentBefore = sent.length, commitsBefore = a.ctx.commits.length;
    await a.ctx.saveMine(M, { avail: ["01", "02"], soft: [], withdrawn: [], times: {} }, [], opened);
    await advance(30000);
    const mine = (a.ctx.commits[commitsBefore] || [])[0] || { data: {} };
    check("R1 + K1: a booking someone else added while my pop-up was open is not undone, and my free-day save asks for no redraw",
        a.ctx.commits.length === commitsBefore + 1 && sent.length === sentBefore && !("soft" in mine.data) && J(mine.data.avail) === J({ __fv: "union", v: ["02"] }));

    // ---------- shell.js calls the queue at sign-in and sign-out ----------
    const shell = read("shell.js");
    const body = name => { const i = shell.indexOf("function " + name + "("); return i < 0 ? "" : shell.slice(i, shell.indexOf("\n}\n", i)); };
    check("shell.js: sign-out (teardown) empties the queue in memory; opening the app (startApp) resumes what was waiting",
        /^\s*Roster\.reset\(\);/m.test(body("teardown")) && /^\s*Roster\.resume\(\);/m.test(body("startApp")));
    // Sign out sends what is waiting before it signs out (and waits only a moment for the answer)
    const so = body("doSignOut");
    check("shell.js: Sign out sends what is waiting first, then signs out",
        /await Promise\.race\(\[Roster\.flush\(true\),/.test(so) && so.indexOf("Roster.flush(true)") < so.indexOf("store.signOut()") && so.indexOf("store.signOut()") > 0);

    // ...and that order works: the request leaves under the person's own sign-in, and the answer arriving after sign-out clears their copy
    reset();
    a = openApp("u1"); a.start();
    let letGo; answer = () => new Promise(r => { letGo = () => r({ ok: true }); });
    a.R.note({ uid: "p9", month: M, day: 9, now: "C" }); a.R.push(M);
    const leaving = a.R.flush(true);                 // what doSignOut starts
    await settle();
    const leftAs = sent.length === 1 ? sent[0].body.idToken : "";
    a.signOut();                                     // the 2.5 s ran out: sign-out goes ahead while the request is on its way
    check("sign-out: what was waiting leaves under that person's own sign-in, and is kept on the device until it is answered",
        leftAs === "tok-u1" && sent[0].keepalive === true && !!stored("u1") && J(stored("u1").months) === J([M]));
    letGo(); await leaving; await settle();
    check("sign-out: ...the answer arriving after sign-out clears that person's copy, so it is not sent again", stored("u1") === null);

    console.log(`\n${pass}/${pass + fail} Shows Sheet queue checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.log("FAIL crashed: " + (e && e.stack || e)); console.log(`\n${pass}/${pass + fail + 1} Shows Sheet queue checks passed`); process.exit(1); });
