// =====================================================================
// Availability & bookings
// Members tap days on a calendar to mark themselves available. Admins / Co-Admins with the "book"
// permission soft-book (orange) or confirm (red) people from the team grid. Everything lives in the app;
// there is no roster Google Sheet any more. Firestore holds one doc per person per month:
//   avail/{uid}_{YYYY-MM}  { uid, month, name, casualId, avail[], soft[], conf[], withdrawn[], times{day: "HH:MM-HH:MM"} }
//                          (no times entry = available all day)
//   crewRoles/all          { roles: { uid: ["SE", …] } }  crew role ticks, one record for everyone (1 read).
//                          Ticked in the team grid by bookers; readable only by people who can see
//                          everyone / book (never by members)
// Days are "01".."31". avail includes booked days; soft / conf are the bookings; withdrawn = soft
// bookings the member pulled out of (flagged for bookers until someone books that day again).
// After a booking / availability save, Roster.push asks apps-script/shows/Code.gs to rebuild that month
// of the Shows Google Sheet and email people whose booking a booker changed (if emails are on).
// =====================================================================
let availMonth = "";            // "YYYY-MM" shown in both views
let availTab = "mine";
let availQuery = "", availRole = "", availDay = "";
let availGridUnsub = null, availGridKey = "";
let crewRoleMap = {};
           // uid -> ["SE", …] (loaded only for Admins / Co-Admins)

const AV_STATE = { A: "Available", S: "Soft booked", C: "Confirmed", "": "Not available" };
const thisMonth = () => today().slice(0, 7);   // Singapore time, like every date in the app (core.js)
const addMonths = (m, k) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + k, 1)).toISOString().slice(0, 7);
const daysInMonth = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
const dd = n => String(n).padStart(2, "0");
const monthTitle = m => new Date(m + "-01T00:00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const dayDate = (m, day) => new Date(`${m}-${day}T00:00:00`);
// v7.3 (P2): the roster asks for each day once per person, so each day's text is worked out once.
const dayTexts = new Map();
const fmtDay = (m, day) => {
    const k = `${m}|${day}`;
    let t = dayTexts.get(k);
    if (t === undefined) { if (dayTexts.size > 1000) dayTexts.clear(); dayTexts.set(k, t = dayDate(m, day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })); }
    return t;
};
const isPastDay = (m, day) => `${m}-${day}` < today();
const dayState = (doc, day) => !doc ? "" : (doc.conf || []).includes(day) ? "C" : (doc.soft || []).includes(day) ? "S" : (doc.avail || []).includes(day) ? "A" : "";
// v7.0: in a month not yet published a member's own calendar shows a booked day as plain "available".
const memberDayState = (doc, day, m) => { const s = dayState(doc, day); return (s === "S" || s === "C") && memberBlind(m) ? ((doc.avail || []).includes(day) ? "A" : "") : s; };
const myAvailDoc = m => availMine.find(d => d.month === m);
// Availability time window for a day ("" = all day)
const dayTimes = (doc, day) => { const w = doc && doc.times && doc.times[day]; return typeof w === "string" ? w : ""; };      // (anything but text would stop the whole roster from drawing)
const fmtWindow = w => { if (!w) return "All day"; const [a, b] = w.split("-"); return `${fmtTime(a)}–${fmtTime(b)}`; };

const canBook = () => can("avail", "book");
const canSeeAll = () => can("avail", "viewAll") || canBook();
const monthsAhead = () => (window.APP_CONFIG && window.APP_CONFIG.availMonthsAhead) || 6;

// The shows script's reply can say some booking emails were not sent. quotaOut counts those it held back
// because Google's daily email limit was already used up; others failed for a reason it can't be sure of.
// An older script's reply has no "emails" field, so nothing is shown.
function bookingMailNotice(e) {
    const un = e && Number(e.unsure), who0 = un > 0 && Array.isArray(e.unsureNames) ? e.unsureNames.filter(x => typeof x === "string" && x).slice(0, 5).join(", ") : "";
    if (un > 0) toast(`${plural(un, "booking email")} may or may not have gone out${who0 ? ` (${who0})` : ""}: Google stopped in the middle. It is not sent again, so please ask them yourself.`, "err", Infinity);
    const n = e && Number(e.unsent);
    if (!(n > 0)) return;
    const names = (Array.isArray(e.unsentNames) ? e.unsentNames : []).filter(x => typeof x === "string" && x).slice(0, 5);
    const who = names.length ? ` (${names.join(", ")}${n > names.length ? ` and ${n - names.length} more` : ""})` : "";
    const why = Number(e.quotaOut) >= n ? "Today's email limit is used up" : "The daily email limit may be used up";
    toast(`${n} booking ${n === 1 ? "email" : "emails"} could not be sent${who}. ${why}; they will not be re-sent automatically.`, "err", Infinity);   // stays until dismissed: the reply may arrive while the app is hidden
}

// ---------- Shows Sheet redraw ping ----------
// Each redraw costs the Shows script about 5 reads plus one per show that month, so pushes for the same
// months share one request (60 s after the last push, at most 3 min after the first). Hiding a month never waits.
const Roster = (() => {
    const url = () => String((window.APP_CONFIG && (window.APP_CONFIG.showsWebAppUrl || window.APP_CONFIG.rosterWebAppUrl)) || "").trim();
    const DELAY = 60000, MAX_WAIT = 180000;
    // v7.1.1: the waits between failed tries. After the last one the app stops and shows a message with "Try again";
    // everything waiting stays on this device.
    const RETRIES = [30000, 60000, 120000, 240000, 480000], MAX_TRIES = RETRIES.length + 1;
    // A booking notice still waiting at the next opening is emailed only if it is younger than this: the script
    // remembers the notices it emailed for 6 hours, so an older one could email the same change twice, or long
    // after the fact. Its month is still redrawn (always safe to repeat); the booker is told what was not emailed.
    const NOTICE_MAX_AGE = 6 * 3600 * 1000;
    const SEND_MAX = 200;           // booking changes per send (the script reads no more); the rest goes with the next one
    const pending = new Set();
    // v7.1.1: months hidden again, whose tab still has to be hidden in the Sheet. A month is never in both sets: hiding it
    // cancels its waiting redraw (a Publish still waiting included), and publishing it cancels its waiting hide.
    const hides = new Set();
    let tries = 0, stopped = false; // failed tries in a row; stopped = gave up, waiting for "Try again"
    let notices = [];               // booking changes made by a booker, for the emails (the script checks each one)
    const flights = new Set();      // sends on their way: kept in the copy on this device until answered
    let timer = null, firstAt = 0;
    let send = null, wait = DELAY;  // tests swap in a stub transport and a shorter wait (useTransport); normal use posts to the script
    const enabled = () => !!send || (!!store && store.mode === "cloud" && !!url());
    // What is waiting is also kept on this device, per person. A booking made just before the app is closed (the
    // wait above has not run out yet), or a send that failed, then still reaches the Sheet, and its email still goes
    // out, the next time that person opens the app (resume, called from startApp in shell.js). Apps before v6.6 ignore it.
    const keyFor = uid => "sb_shows_pending_" + uid;
    const curUid = () => typeof authUser !== "undefined" && authUser && authUser.uid ? authUser.uid : null;
    // H4: what is in memory belongs to the person signed in when it was queued (owner); sign-out empties it (reset), and a
    // send checks it is still that person, so one person's months or notices never go with the next person's sign-in.
    let owner = null, gen = 0;
    const claim = () => { const u = curUid(); if (!owner) owner = u; return !!u && owner === u; };
    // v7.1.1: a hidden month sends nothing (no redraw, no email, no phone alert); the script refuses it too. While the
    // app's settings are not loaded yet nobody can tell, so a waiting month still goes and the script decides.
    const hiddenNow = m => typeof monthPublished === "function" && typeof settings !== "undefined" && !!settings.app && !monthPublished(m);
    // One notice per person and day: a newer one replaces an older one, so a retried or resumed send never lists a day twice.
    const sameDay = (a, b) => a.uid === b.uid && a.month === b.month && a.day === b.day;
    const merge = (older, newer) => older.filter(x => !newer.some(n => sameDay(x, n))).concat(newer);
    function remember() {
        const k = owner && owner === curUid() ? keyFor(owner) : null;
        if (!k) return;
        const fl = [...flights];
        const months = [...new Set([...fl.flatMap(f => f.months), ...pending])];
        const hid = [...new Set([...fl.flatMap(f => f.hides), ...hides])];
        const ns = merge(fl.reduce((acc, f) => merge(acc, f.notices), []), notices);
        try {
            if (months.length || ns.length || hid.length) localStorage.setItem(k, JSON.stringify({ months, notices: ns.slice(-2000), ...(hid.length ? { hides: hid } : {}) }));
            else localStorage.removeItem(k);
        } catch (e) { /* storage full or blocked: only the safety net is lost */ }
    }
    // Take what was sent off a person's saved copy (used when they signed out while it was being sent).
    function forgetSent(k, months, sent, hid) {
        try {
            const v = JSON.parse(localStorage.getItem(k) || "null");
            if (!v) return;
            const done = new Set(sent.map(n => JSON.stringify(n)));
            const m = (v.months || []).filter(x => !months.includes(x)), n = (v.notices || []).filter(x => !done.has(JSON.stringify(x)));
            const h = (v.hides || []).filter(x => !(hid || []).includes(x));
            if (m.length || n.length || h.length) localStorage.setItem(k, JSON.stringify({ months: m, notices: n, ...(h.length ? { hides: h } : {}) })); else localStorage.removeItem(k);
        } catch (e) { /* unreadable: it is sent again next time, which only redraws again */ }
    }
    let resumedFor = null;
    function resume(again) {
        const uid = curUid();
        if (!uid || !enabled() || (resumedFor === uid && !again)) return;
        resumedFor = uid;
        let v = null;
        try { v = JSON.parse(localStorage.getItem(keyFor(uid)) || "null"); } catch (e) { /* unreadable: nothing to resume */ }
        const months = v && Array.isArray(v.months) ? v.months.filter(m => /^\d{4}-\d{2}$/.test(m)) : [];
        const hid = v && Array.isArray(v.hides) ? v.hides.filter(m => /^\d{4}-\d{2}$/.test(m) && !months.includes(m)) : [];
        if (!months.length && !hid.length) return;
        const all = Array.isArray(v.notices) ? v.notices.filter(n => n && typeof n === "object") : [];
        if (!claim()) return;
        const { fresh, old } = splitOld(all);
        notices = merge(fresh, notices);
        months.forEach(push);
        hid.forEach(hide);
        tellOld(old, "the app was closed");
    }
    function splitOld(all) {
        const now = nowMs(), fresh = all.filter(n => typeof n.t === "number" && now - n.t <= NOTICE_MAX_AGE);
        return { fresh, old: all.length - fresh.length };
    }
    const tellOld = (old, why) => { if (old) toast(`${old} booking ${old === 1 ? "change was" : "changes were"} not emailed: ${why} before ${old === 1 ? "it" : "they"} went out. Please tell the crew yourself.`, "err", Infinity); };
    // t (when it was made) tells the script a re-send of this notice (reply lost: same t, not emailed again) from the same
    // day booked again later (new t). Older scripts ignore it.
    function note(n) {
        if (!enabled() || !claim()) return;
        if (typeof monthPublished === "function" && !monthPublished(n.month)) return;   // v7.1.1: a booking made while the month is hidden is never emailed, not even at Publish
        notices = merge(notices, [{ ...n, t: nowMs() }]);
        remember();
    }
    function schedule(ms) { clearTimeout(timer); timer = setTimeout(flush, ms); }
    function push(month) {
        if (!enabled() || !claim()) return;
        if (hiddenNow(month)) return;
        hides.delete(month);
        queue(() => pending.add(month));
    }
    // v7.1.1 "Hide again": the month's waiting redraw and its notices are cancelled (also the ones on their way, should they
    // fail), and the script is asked only to hide the tab.
    function hide(month) {
        if (!enabled() || !claim()) return;
        pending.delete(month);
        notices = notices.filter(n => n.month !== month);
        flights.forEach(f => { f.months = f.months.filter(m => m !== month); f.notices = f.notices.filter(n => n.month !== month); });
        queue(() => hides.add(month), true);
    }
    function queue(add, now0) {
        const now = Date.now();
        if (!pending.size && !hides.size) firstAt = now;
        add();
        remember();
        if (tries && timer) return;      // waiting between failed tries: this goes with the next one, no sooner
        schedule(now0 ? 0 : Math.max(0, Math.min(wait, firstAt + MAX_WAIT - now)));
    }
    // "Try again" on the message: a fresh set of tries, now. Booking notices too old to email safely are left out and said so.
    function retry() {
        if (!enabled() || !claim()) return;
        tries = 0; stopped = false; showsSheetBar(null);
        const { fresh, old } = splitOld(notices);
        notices = fresh;
        tellOld(old, "the Shows Sheet did not answer");
        remember();
        return flush();
    }
    const post = (payload, keepalive) => fetch(url(), { method: "POST", body: JSON.stringify(payload), keepalive: !!keepalive }).then(r => r.json());
    async function flush(keepalive) {
        clearTimeout(timer); timer = null;
        // Hidden meanwhile, on this device or another one: that month is not redrawn and its notices are not sent.
        [...pending].filter(hiddenNow).forEach(m => pending.delete(m));
        notices = notices.filter(n => !hiddenNow(n.month));
        if (!pending.size && !hides.size) { remember(); if (stopped) { tries = 0; stopped = false; showsSheetBar(null); } return; }
        // The script redraws at most 6 months per request (doPost): send 6 at a time, so none is dropped.
        const months = [...pending].slice(0, 6), hid = [...hides].slice(0, 6 - months.length);
        const sent = notices.slice(0, SEND_MAX), uid = owner, g = gen, batch = { months, notices: sent, hides: hid };
        months.forEach(m => pending.delete(m)); hid.forEach(m => hides.delete(m)); notices = notices.slice(SEND_MAX);
        notices.forEach(n => { if (!hides.has(n.month)) pending.add(n.month); });
        flights.add(batch);
        try {
            const idToken = await store.getIdToken();
            if (g !== gen || !uid || uid !== curUid()) return;      // signed out meanwhile: that person's saved copy keeps it
            if (!idToken) throw new Error("No sign-in token yet");
            // A hidden month travels in "months" like any other: the script sees it is hidden and only hides its tab.
            const out = await (send || post)({ action: "sync", idToken, months: [...months, ...hid], notices: sent }, keepalive);
            if (!out || !out.ok) throw new Error((out && out.error) || "Shows Sheet update rejected");
            if (g !== gen) return forgetSent(keyFor(uid), months, sent, hid);   // signed out while it was sending
            flights.delete(batch);
            bookingMailNotice(out.emails);
            // v7.3.2: months the script could not draw this time (the others, and the emails, are done) are asked for again
            const undone = (Array.isArray(out.failed) ? out.failed : []).filter(m => batch.months.includes(m) || hid.includes(m));
            // v7.3.4: an earlier request with the same notices has not finished, or the database did not answer for someone: the notices stay here
            // until it is known what became of them (those already emailed are recognised)
            const busy = !!(out.emails && out.emails.busy > 0);
            if (busy) {
                notices = merge(batch.notices, notices);
                batch.notices.forEach(n => { if (!hides.has(n.month)) pending.add(n.month); });
            }
            if (undone.length) {
                undone.forEach(m => { if (hid.includes(m)) { if (!pending.has(m)) hides.add(m); } else if (!hides.has(m)) pending.add(m); });
                remember();
                return failedTry(new Error(`Not drawn: ${undone.join(", ")}`));
            }
            if (busy) { remember(); return failedTry(new Error("Some booking emails still have to be sent")); }
            tries = 0; stopped = false; showsSheetBar(null);
            remember();                 // sent: forget it (or keep only what was pushed meanwhile)
            if ((pending.size || hides.size) && !timer) schedule(0);   // more than 6 months were waiting
        } catch (err) {
            if (g !== gen) return;      // signed out while it was sending: the saved copy of that person keeps it
            flights.delete(batch);
            // batch.months / batch.notices, not months / sent: a month hidden while this was on its way was taken out of them
            batch.months.forEach(m => { if (!hides.has(m)) pending.add(m); });
            hid.forEach(m => { if (!pending.has(m)) hides.add(m); });
            notices = merge(batch.notices, notices);
            remember();
            failedTry(err);
        } finally { flights.delete(batch); }
    }
    function failedTry(err) {
        tries++;
        if (tries < MAX_TRIES) {
            console.warn("Shows Sheet update failed, will retry:", err);
            schedule(RETRIES[tries - 1]);
        } else {
            clearTimeout(timer); timer = null;
            stopped = true;
            console.warn(`Shows Sheet update failed ${MAX_TRIES} times, stopped:`, err);
            showsSheetBar({ months: [...pending, ...hides].sort() });
        }
    }
    // Leaving the page (or switching away on a phone) sends what is waiting rather than waiting for the timer.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && (pending.size || hides.size) && timer && !tries) flush(true); });
    const useTransport = (fn, ms) => { send = fn || null; wait = (fn && ms) || DELAY; };
    // Sign-out (shell.js teardown): forget what is in memory and its timer. The per-person copy on this device stays.
    function reset() { clearTimeout(timer); timer = null; pending.clear(); hides.clear(); tries = 0; stopped = false; showsSheetBar(null); notices = []; flights.clear(); owner = null; resumedFor = null; gen++; }
    return { push, hide, retry, note, enabled, flush, resume, reset, useTransport, DELAY, MAX_WAIT, RETRIES, MAX_TRIES };
})();
// v7.1.1: the message shown once the Shows Sheet did not answer MAX_TRIES times in a row; null takes it away.
function showsSheetBar(state) {
    if (typeof document === "undefined" || !document.body || !document.createElement) return;
    const old = document.getElementById("shows-sheet-bar");
    if (old) old.remove();
    if (!state) return;
    const el = document.createElement("div");
    el.id = "shows-sheet-bar"; el.className = "idle-warn"; el.setAttribute("role", "alert");
    el.innerHTML = `<span>⚠ <b>The Shows Sheet is not answering.</b> Your bookings are saved in the app. Still waiting to be sent: ${esc(state.months.map(monthTitle).join(", "))}.</span>
        <button type="button" class="btn btn-sm btn-primary" id="shows-sheet-retry">Try again</button>
        <button type="button" class="toast-x" id="shows-sheet-x" aria-label="Close">×</button>`;
    document.body.appendChild(el);
    document.getElementById("shows-sheet-retry").addEventListener("click", () => { toast("Sending to the Shows Sheet again…"); Roster.retry(); });
    document.getElementById("shows-sheet-x").addEventListener("click", () => el.remove());
}

// ---------- Bookings from January 2027 on have their own records ----------
// A person may always read their own month record (avail), so from 2027-01 it holds only their free days. Bookings are in
// bookings/{uid}_{month} { uid, month, name, casualId, soft[], conf[], withdrawn[], shows{} }. The database lets the person read
// theirs only while an Admin has the month published; bookers always can. Publish and Hide change that one setting, no booking
// is moved. Everywhere in the app the two are shown joined, as one record; a booking save says which month it is for (op.book)
// and commitOps lets split() send it to the right place. Bookings made before this version are still in avail: they are joined
// in too, and moved at the next save, Publish or Hide, or with "Lock them away".
// All this starts by itself once the matching database rules are published (check()); until then bookings stay in avail.
// shows{} holds one show per person per day ("05": the show's id): v7.3.2 fills it with every booking, and the database rules only
// let someone be added to a show whose place it is. So nobody is on two shows on one day, whatever two bookers press at once.
// A booking save says what happens to the place (place on the op, or on a write it builds):
//   { day, take: id }  the day is for this show · { day, fill: id }  the same, only if nothing is there yet · { day, free: id | "*" }
const Hidden = (() => {
    const COL = "bookings";
    let on = null, ready = false;
    const list = (d, k) => (d && Array.isArray(d[k]) ? d[k] : []);
    const booked = d => list(d, "soft").length + list(d, "conf").length + list(d, "withdrawn").length > 0;
    const idParts = id => ({ uid: id.slice(0, -8), month: id.slice(-7) });
    // Do the database rules know the new place? One read, once per sign-in, and only for bookers looking at a hidden month.
    const check = () => on || (on = (store.mode === "demo" || Release.rulesOk() ? Promise.resolve(true) : store.getDoc(COL, "check").then(() => true, err => {
        if (err && err.code === "permission-denied") return false;
        on = null; throw err;
    })).then(v => { ready = v; return v; }));
    // One person's month as bookers see it: their own record a + the bookings kept apart d.
    function join(a, d, id) {
        const own = list(a, "avail"), from = { hasOwn: !!a, hasBk: !!d, bkSoft: list(d, "soft"), bkAt: (d && d.updatedAt) || "", bkWithdrawn: list(d, "withdrawn") };
        if (!d) return a ? { ...a, own, apart: true, open: booked(a), shows: {}, ...from } : a;
        const inD = new Set([...list(d, "soft"), ...list(d, "conf")]);
        const conf = uniq([...list(a, "conf").filter(x => !inD.has(x)), ...list(d, "conf")]).sort();
        const soft = uniq([...list(a, "soft").filter(x => !inD.has(x)), ...list(d, "soft")]).filter(x => !conf.includes(x)).sort();
        const taken = new Set([...soft, ...conf]);
        return { id, ...idParts(id), name: d.name || "", casualId: d.casualId || "", ...(a || {}), soft, conf,
            withdrawn: uniq([...list(a, "withdrawn"), ...list(d, "withdrawn")]).filter(x => !taken.has(x)).sort(),
            avail: uniq([...own, ...taken]).sort(), own, apart: true, open: booked(a), shows: d.shows || {}, ...from,      // open = some of it is still in the member's own record
            updatedAt: `${(a && a.updatedAt) || ""}|${d.updatedAt || ""}` };
    }
    // What a booking save (data on the joined record) means for the two records.
    function placed(shows, p, id) {
        if (!p) return shows;
        const out = { ...shows }, cur = out[p.day];
        if (p.free) { if (cur && (p.free === "*" || p.free === cur)) delete out[p.day]; return out; }
        if (p.fill) { if (!cur) out[p.day] = p.fill; return out; }
        if (cur && cur !== p.take) throw Object.assign(new Error("They are already on another show that day."), { placeHeld: { id, day: p.day, job: cur } });
        out[p.day] = p.take;
        return out;
    }
    // A place that belongs to a show that was deleted, or that the person is not on any more, is given back. false = it is a real one.
    async function release({ id, day, job }) {
        let freed = false;
        await commitOps([{ op: "read", reads: [[COL, id], ["jobs", job]], build: ([d, j]) => {
            freed = false;
            if (!d || (d.shows || {})[day] !== job) { freed = true; return []; }
            if (j && (j.crewUids || []).includes(idParts(id).uid) && [...list(d, "soft"), ...list(d, "conf")].includes(day)) return [];
            freed = true;
            const shows = { ...d.shows }; delete shows[day];
            return [{ op: "update", col: COL, id, data: { shows, updatedAt: nowIso(), updatedBy: myEmail() } }];
        } }]);
        return freed;
    }
    function writes(w, a, d) {
        const cur = join(a, d, w.id) || {}, next = w.op === "set" ? w.data : { ...cur, ...Bundles.resolve(w.data, cur) };
        const stamp = { updatedAt: w.data.updatedAt || nowIso(), updatedBy: w.data.updatedBy || myEmail() };
        const out = [{ op: "set", col: COL, id: w.id, data: { ...idParts(w.id), name: next.name || "", casualId: next.casualId || "",
            soft: list(next, "soft"), conf: list(next, "conf"), withdrawn: list(next, "withdrawn"), shows: placed((d && d.shows) || {}, w.place, w.id), ...stamp } }];
        if (booked(a)) out.push({ op: "update", col: "avail", id: w.id, data: { soft: [], conf: [], withdrawn: [], ...stamp } });
        return out;
    }
    function wrap(o) {
        const reads = o.op === "read" ? o.reads : [["avail", o.id]], ids = reads.filter(r => r[0] === "avail").map(r => r[1]);
        return { ...o, op: "read", reads: [...reads, ...ids.map(id => [COL, id])], build: docs => {
            const own = new Map(), draft = new Map(ids.map((id, i) => [id, docs[reads.length + i]]));
            const seen = reads.map(([col, id], i) => { if (col !== "avail") return docs[i]; own.set(id, docs[i]); return join(docs[i], draft.get(id), id); });
            const made = o.op === "read" ? o.build(seen) || [] : [{ op: o.op, col: o.col, id: o.id, data: o.data }];
            return made.flatMap(w => w.col === "avail" ? writes(o.place && !w.place ? { ...w, place: o.place } : w, own.get(w.id), draft.get(w.id)) : [w]);
        } };
    }
    // One person's month as it is stored now, in the shape a booking save sees it (2 reads from January 2027 on, 1 before).
    async function record(id) {
        const m = idParts(id).month, a = await store.getDoc("avail", id);
        return m >= PUBLISH_FROM && await check() ? join(a, await store.getDoc(COL, id), id) : a;
    }
    async function split(ops) {
        const away = o => o.book && o.book >= PUBLISH_FROM;
        return ops.some(away) && await check() ? ops.map(o => away(o) ? wrap(o) : o) : ops;
    }
    // Moves a month's bookings that are still in avail to their own records, a few people at a time, each group all-or-nothing.
    // Safe to run again after a stop: each record is read inside the save, and one that was moved already is left alone.
    async function move(m) {
        if (m < PUBLISH_FROM || !(await check())) return 0;
        const from = (await store.getAll("avail", { where: [["month", "==", m]] })).filter(booked);
        for (let i = 0; i < from.length; i += 5) {
            await commitOps(from.slice(i, i + 5).map(({ id }) => ({ op: "read", reads: [["avail", id], [COL, id]], build: ([a, d]) =>
                booked(a) ? writes({ op: "update", id, data: { updatedAt: nowIso(), updatedBy: myEmail() } }, a, d || null) : [] })));
        }
        return from.length;
    }
    // A booking save; when a day's place turns out to be left over from an old show, it is given back and the save tried once more.
    async function save(ops) {
        try { return await commitOps(ops); }
        catch (err) { if (!err || !err.placeHeld || !(await release(err.placeHeld))) throw err; return commitOps(ops); }
    }
    // Settings › Release check › Prepare months: moves what is left, gives every booked show its place, and says who is on two shows a day.
    // Counts the bookings before and after; it changes no booking.
    async function prepare(m, tell, paused) {
        const where = { where: [["month", "==", m]] }, count = rows => rows.reduce((n, d) => n + list(d, "soft").length + list(d, "conf").length, 0);
        const both = async () => { const [a, d] = [await store.getAll("avail", where), await store.getAll(COL, where)], dm = new Map(d.map(x => [x.id, x])), am = new Map(a.map(x => [x.id, x]));
            return uniq([...am.keys(), ...dm.keys()]).map(id => join(am.get(id) || null, dm.get(id) || null, id)); };
        const rows = await both(), before = count(rows);
        // While booking is paused only the places may be written (v7.3.5): bookings that still have to be moved wait
        if (paused && rows.some(r => r.open)) throw new Error(`${monthTitle(m)} has bookings from before version 7.3.1 that must be moved first. That can only be done while booking is not paused.`);
        if (tell) tell("moving");
        await move(m);
        const jobs = (await store.getAll("jobs", where)).filter(j => j.kind === "show").sort((x, y) => String(x.id).localeCompare(String(y.id)));
        const twice = [], todo = [], byId = new Map(rows.map(r => [r.id, r]));
        const want = new Map();       // record id -> { day: [jobs] }
        jobs.forEach(j => (j.crewUids || []).forEach(uid => {
            const id = `${uid}_${m}`, day = jobDay(j), r = byId.get(id);
            if (!r || !["S", "C"].includes(dayState(r, day))) return;
            if (!want.has(id)) want.set(id, {});
            (want.get(id)[day] = want.get(id)[day] || []).push(j);
        }));
        want.forEach((days, id) => {
            const r = byId.get(id), fill = {};
            Object.entries(days).forEach(([day, js]) => {
                if (js.length > 1) twice.push({ name: r.name || "Someone", month: m, day, titles: js.map(j => j.title) });
                const held = (r.shows || {})[day];
                if (!js.some(j => j.id === held)) fill[day] = (js.find(j => ((j.crew || []).find(c => c.uid === r.uid) || {}).st === "C") || js[0]).id;
            });
            if (Object.keys(fill).length) todo.push({ id, fill });
        });
        for (let i = 0; i < todo.length; i += 5) {
            // Two steps for a place left over from an old show: the rules never let one save hand a taken day to another show.
            const part = todo.slice(i, i + 5);
            const stale = part.filter(t => Object.keys(t.fill).some(day => (byId.get(t.id).shows || {})[day]));
            if (stale.length) await commitOps(stale.map(t => ({ op: "read", reads: [[COL, t.id]], build: ([d]) => { if (!d) return []; const shows = { ...d.shows }; Object.keys(t.fill).forEach(day => { delete shows[day]; }); return [{ op: "update", col: COL, id: t.id, data: { shows, updatedAt: nowIso(), updatedBy: myEmail() } }]; } })));
            await commitOps(part.map(t => ({ op: "read", reads: [[COL, t.id]], build: ([d]) => d ? [{ op: "update", col: COL, id: t.id, data: { shows: { ...t.fill, ...(d.shows || {}) }, updatedAt: nowIso(), updatedBy: myEmail() } }] : [] })));
            if (tell) tell(`${Math.min(i + 5, todo.length)} of ${todo.length}`);
        }
        return { month: m, before, after: count(await both()), filled: todo.length, twice };
    }
    return { COL, check, isOn: () => ready, join, record, split, move, save, prepare, reset() { on = null; ready = false; } };
})();

// Everyone's records of one month, for bookers: one saved copy of the whole month + only the docs changed since
// (bundles.js), instead of one read per person. From January 2027 the bookings, which have their own records, are joined in.
// v7.3.6: until the database has confirmed a month's list (and counted an older saved copy), it is shown but nobody is booked from it.
const bookChecks = new Map();              // month -> the lists of it that are open now: { own, apart, failed }
const bookChecking = m => [...(bookChecks.get(m) || [])].some(s => s.failed || !(s.own && s.apart));
const mayBookNow = m => canBook() && !bookChecking(m);
const bookCheckNote = m => !bookChecking(m) ? "" : `<span class="av-checking muted small" role="status">${[...bookChecks.get(m)].some(s => s.failed) ? "The latest bookings couldn't be checked. Trying again…" : "Checking latest bookings…"}</span>`;
async function booksChecked(m, ms = 10000) {        // before a booking save: a press that came too early waits a moment
    for (const end = Date.now() + ms; bookChecking(m); await new Promise(r => setTimeout(r, 50))) {
        if ([...bookChecks.get(m)].some(s => s.failed)) throw new Error("The latest bookings couldn't be checked, so nothing was saved. Try again in a minute.");
        if (Date.now() > end) throw new Error("The latest bookings are still being checked. Nothing was saved. Try again in a moment.");
    }
}
// A check that failed (the signal dropped just then, the database refused for a moment) is asked again after a wait. Until it is answered nobody is booked.
const BOOK_RETRY_MS = [5000, 15000, 30000, 60000, 120000];
function watchBookMonth(m, cb, onErr) {
    const st = { own: false, apart: m < PUBLISH_FROM, failed: false };
    if (!bookChecks.has(m)) bookChecks.set(m, new Set());
    bookChecks.get(m).add(st);
    let off = null, timer = null, tries = 0, told = false;
    const start = () => {
        off = watchBookRows(m, st, rows => { if (st.own && st.apart && !st.failed) { tries = 0; told = false; } cb(rows); }, err => {
            st.failed = true;
            if (timer) return;                 // both lists of the month can fail together
            timer = setTimeout(() => { timer = null; off(); Object.assign(st, { own: false, apart: m < PUBLISH_FROM, failed: false }); start(); }, BOOK_RETRY_MS[Math.min(tries++, BOOK_RETRY_MS.length - 1)]);
            if (!told && onErr) onErr(err);
            told = true; requestRender();
        });
    };
    start();
    return () => { clearTimeout(timer); bookChecks.get(m).delete(st); off(); };
}
function watchBookRows(m, st, cb, onErr) {
    const opts = { canWrite: seesHidden() };      // a Member who may only look uses the saved copies, and does not save them
    if (m < PUBLISH_FROM) return Bundles.watchAvailMonth(store, m, opts, (rows, checked) => { st.own = !!checked; cb(rows); }, onErr);
    let own = null, apart = null, stopped = false, offApart = null;
    const send = () => {
        if (stopped || !own || !apart) return;
        const a = new Map(own.map(d => [d.id, d])), d = new Map(apart.map(x => [x.id, x]));
        cb(Hidden.isOn() ? uniq([...a.keys(), ...d.keys()]).map(id => Hidden.join(a.get(id) || null, d.get(id) || null, id)) : own);
    };
    const failed = err => { if (stopped) return; apart = apart || []; if (onErr) onErr(err); };
    const offOwn = Bundles.watchAvailMonth(store, m, opts, (rows, checked) => { own = rows; st.own = !!checked; send(); }, onErr);
    (memberBlind(m) ? Promise.resolve(false) : Hidden.check()).then(on => {
        if (stopped) return;
        const got = (rows, checked) => { apart = rows; st.apart = !!checked; send(); };
        if (!on) return got([], true);
        offApart = Bundles.watchCopy(store, { copyCol: "bookingMonths", copyId: m, liveCol: Hidden.COL, where: [["month", "==", m]], canWrite: opts.canWrite, extra: { month: m }, byChg: Release.booksStamped() }, got, err => {
            if (!err || err.code !== "failed-precondition" || stopped) return failed(err);
            // its index is not there yet: the plain question, which needs none
            const old = offApart; if (old) old();
            offApart = store.watchCol(Hidden.COL, { where: [["month", "==", m]] }, (rows, fromCache) => got(rows, !fromCache || st.apart), failed, true);
        });
    }, failed);
    return () => { stopped = true; [offOwn, offApart].forEach(f => { if (f) try { f(); } catch (e) { /* ignore */ } }); };
}

// ---------- New-booking notices (per browser) ----------
const seenKey = () => "sb_av_seen_" + (authUser ? authUser.uid : "");
function myBookings(fromToday) {
    const t = today();
    const out = [];
    availMine.forEach(d => {
        if (memberBlind(d.month)) return;
        [...(d.soft || []), ...(d.conf || [])].forEach(day => {
            const date = `${d.month}-${day}`;
            if (!fromToday || date >= t) out.push({ month: d.month, day, date, state: dayState(d, day) });
        });
    });
    return out.sort((a, b) => a.date.localeCompare(b.date));
}
const bookingSig = b => `${b.date}:${b.state}`;
function unseenBookings() {
    let seen = [];
    try { seen = JSON.parse(localStorage.getItem(seenKey()) || "[]"); } catch (e) { seen = []; }
    return myBookings(true).filter(b => !seen.includes(bookingSig(b)));
}
function markBookingsSeen() {
    try { localStorage.setItem(seenKey(), JSON.stringify(myBookings(true).map(bookingSig))); } catch (e) { /* storage blocked */ }
}

// ---------- Render ----------
function renderAvailability() {
    const host = $("avail-container");
    if (!host || !profile) return;
    if (!availMonth) availMonth = thisMonth();
    const canMine = can("avail", "edit");
    if (!canMine) availTab = "team";
    if (!canSeeAll()) availTab = "mine";
    const teamSide = availTab === "team" || availTab === "shows";
    if (teamSide) { watchAvailGrid(); watchMonthJobs(); } else { stopAvailGrid(); stopMonthJobs(); }

    const tabs = canSeeAll() ? `<div class="sub-tabs" role="tablist">
        ${canMine ? `<button type="button" class="sub-tab ${availTab === "mine" ? "active" : ""}" data-av-tab="mine" role="tab">My availability</button>` : ""}
        <button type="button" class="sub-tab ${availTab === "team" ? "active" : ""}" data-av-tab="team" role="tab">Team roster${availAlerts() ? ` <span class="nav-badge">${availAlerts()}</span>` : ""}</button>
        <button type="button" class="sub-tab ${availTab === "shows" ? "active" : ""}" data-av-tab="shows" role="tab">Shows &amp; manpower</button>
    </div>` : "";
    const minM = teamSide ? [addMonths(thisMonth(), -12), firstMonthSeen()].sort()[1] : thisMonth();
    const maxM = addMonths(thisMonth(), monthsAhead() - 1);
    const nav = `<div class="av-nav">
        <button type="button" class="btn btn-sm" data-av-month="-1" ${availMonth <= minM ? "disabled" : ""} aria-label="Previous month">‹</button>
        <h2 class="av-month">${esc(monthTitle(availMonth))}</h2>
        <button type="button" class="btn btn-sm" data-av-month="1" ${availMonth >= maxM ? "disabled" : ""} aria-label="Next month">›</button>
        ${availMonth !== thisMonth() ? `<button type="button" class="link-btn" data-av-month="0">This month</button>` : ""}
        <span class="av-legend"><i class="av-lg A"></i>Available <i class="av-lg S"></i>Soft booked <i class="av-lg C"></i>Confirmed</span>${teamSide && canBook() ? bookCheckNote(availMonth) : ""}
    </div>`;
    host.innerHTML = `<div class="stick">${tabs}${nav}</div>` + (availTab === "team" ? teamHtml() : availTab === "shows" ? jobsHtml() : mineHtml()) + (coTool("mails") ? availSettingsHtml() : "");
    if (availTab === "mine") markBookingsSeen();
    if (availTab === "team") rosterToToday();
    renderNavBadges();
}

function mineHtml() {
    const m = availMonth, doc = myAvailDoc(m), n = daysInMonth(m);
    const first = (dayDate(m, "01").getDay() + 6) % 7; // Monday first
    const cells = [];
    for (let i = 0; i < first; i++) cells.push(`<div class="av-cell blank"></div>`);
    for (let i = 1; i <= n; i++) {
        const day = dd(i), st = memberDayState(doc, day, m), past = isPastDay(m, day);
        const wd = (doc && (doc.withdrawn || []).includes(day) && !st);
        const sun = dayDate(m, day).getDay() === 0;
        const jt = ["S", "C"].includes(st) ? myJobsOn(`${m}-${day}`).map(j => j.title).join(" + ") : "";
        cells.push(`<button type="button" class="av-cell st-${st || "N"} ${past ? "past" : ""} ${sun ? "sun" : ""} ${`${m}-${day}` === today() ? "today" : ""}" data-av-day="${day}"
            ${past ? "disabled" : ""} aria-label="${esc(fmtDay(m, day))}: ${AV_STATE[st]}${st ? " " + esc(fmtWindow(dayTimes(doc, day))) : ""}" title="${esc(AV_STATE[st])}${st === "C" ? " - ask an Admin to change" : ""}">
            <span class="d">${i}</span><span class="s">${jt ? `<span class="jt">${esc(jt)}</span>` : ""}${st ? esc(AV_STATE[st]) : wd ? "Withdrawn" : ""}${st && dayTimes(doc, day) ? `<span class="tw">${esc(fmtWindow(dayTimes(doc, day)))}</span>` : ""}</span><span class="s-short">${st && dayTimes(doc, day) ? esc(fmtTime(dayTimes(doc, day).split("-")[0])) + "+" : { A: "Free", S: "Soft", C: "Conf" }[st] || (wd ? "Out" : "")}</span></button>`);
    }
    const count = k => n && Array.from({ length: n }, (_, i) => dayState(doc, dd(i + 1))).filter(s => s === k).length;
    const fresh = unseenBookings();
    const upcoming = myBookings(true).slice(0, 12);
    const banner = fresh.length ? `<div class="av-banner">🔔 <b>New booking${fresh.length > 1 ? "s" : ""}:</b> ${fresh.slice(0, 5).map(b => `${esc(fmtDay(b.month, b.day))}${myJobsOn(b.date).length ? " · " + esc(myJobsOn(b.date).map(j => j.title).join(" + ")) : ""} (${b.state === "C" ? "confirmed" : "soft"})`).join(", ")}${fresh.length > 5 ? "…" : ""}</div>` : "";
    const asks = pendingAsks();
    const askHtml = asks.map(a => `<div class="av-banner ask">📝 <b>Please fill in your availability for ${esc(monthTitle(a.month))}.</b>
        <span class="muted small">${a.last ? `Reminder from ${esc(a.last.byName || "an Admin")} · ${esc(fmtDateTime(a.last.at))}${a.count > 1 ? ` · ${a.count} reminders` : ""}` : `Due by the end of ${esc(monthTitle(thisMonth()))}`}</span>
        <span class="toolbar">${a.month !== m ? `<button type="button" class="btn btn-sm btn-primary" data-av-goto="${a.month}">Fill in ${esc(monthTitle(a.month).split(" ")[0])}</button>` : ""}
        <button type="button" class="btn btn-sm" data-av-none="${a.month}">I'm not available in ${esc(monthTitle(a.month).split(" ")[0])}</button></span></div>`).join("");
    const noneNote = doc && doc.noAvail && !(doc.avail || []).length ? `<div class="av-banner">You said you're <b>not available</b> in ${esc(monthTitle(m))}. <button type="button" class="link-btn" data-av-undo-none="${m}">Undo</button></div>` : "";
    return `${askHtml}${banner}${noneNote}
    <div class="av-layout">
        <div class="panel av-cal-panel">
            <div class="av-week">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(w => `<span class="${w === "Sun" ? "sun" : ""}">${w}</span>`).join("")}</div>
            <div class="av-cal" id="av-cal">${cells.join("")}</div>
            <div class="av-cal-foot">
                <span class="muted small">Tap a date to say when you're free. ${count("A") + count("S") + count("C")} day(s) available this month.</span>
                <span class="toolbar"><button type="button" class="btn btn-sm btn-primary" data-multi-days>Select multiple days</button>
                <button type="button" class="btn btn-sm" data-av-bulk="all">Mark all remaining days</button>
                <button type="button" class="btn btn-sm" data-av-bulk="clear">Clear unbooked days</button></span>
            </div>
        </div>
        <div class="panel av-side">
            <h3>Your bookings</h3>
            ${upcoming.length ? `<ul class="av-book-list my-bookings">${upcoming.map(b => `<li><div><span class="chip st-${b.state}">${b.state === "C" ? "Confirmed" : "Soft booked"}</span> <b>${esc(fmtDay(b.month, b.day))}</b></div>${myBookingDetailHtml(b)}</li>`).join("")}</ul>`
                : `<p class="muted small">No upcoming bookings yet. When an Admin books you (in the app or the roster sheet) it shows here.</p>`}
            <p class="muted small av-help"><b>Soft booked</b> = pencilled in${can("avail", "withdraw") ? "; you can still withdraw" : "; ask an Admin or Co-Admin if you can't make it"}.<br><b>Confirmed</b> = locked; ask an Admin or Co-Admin to change it.</p>
        </div>
    </div>`;
}

// ---------- Team grid ----------
function watchAvailGrid() {
    const key = availMonth;
    if (key === availGridKey && availGridUnsub) return;
    stopAvailGrid();
    availGridKey = key;
    availGridUnsub = watchBookMonth(key, rows => {
        availGrid = rows;
        if ((currentView === "availability" && (availTab === "team" || availTab === "shows")) || currentView === "events") requestRender();
        else renderNavBadges();
    }, err => { console.error(err); toast(`Couldn't load the roster: ${friendlyError(err)}`, "err"); });
}
function stopAvailGrid() {
    if (availGridUnsub) { try { availGridUnsub(); } catch (e) { /* ignore */ } }
    availGridUnsub = null; availGridKey = ""; availGrid = [];
}
const availAlerts = () => canBook() ? availGrid.reduce((n, d) => n + (d.withdrawn || []).filter(day => !dayState(d, day) && !isPastDay(d.month, day)).length, 0) : 0;

// Everyone on the roster for the month on screen: people with a month doc, plus (from the users list,
// which Admins and bookers can read) everyone allowed to mark availability who hasn't started yet.
function rosterPeople(grid = availGrid) {
    const rolesOf = uid => crewRoleMap[uid] || [];
    const rows = grid.map(d => ({ uid: d.uid, name: d.name || "", casualId: d.casualId || "", roles: rolesOf(d.uid), doc: d }));
    users.filter(u => u.status === "active" && u.role !== "Admin" && effectivePerm(u).avail.edit && !rows.some(r => r.uid === u.id))
        .forEach(u => rows.push({ uid: u.id, name: personNameOf(u), casualId: u.casualId || "", roles: rolesOf(u.id), doc: null }));
    // B12: someone whose account was disabled is not offered for booking any more. They stay in the roster, marked, only while bookings are left.
    if (!users.length || !canBook()) return rows;
    const active = new Set(users.filter(u => u.status === "active").map(u => u.id));
    rows.forEach(r => { r.off = !active.has(r.uid); });
    return rows.filter(r => !r.off || (r.doc && ((r.doc.soft || []).length || (r.doc.conf || []).length)));
}
function gridRows() {
    const rows = rosterPeople();
    const q = lc(availQuery).trim();
    return rows
        .filter(r => (!q || lc(`${r.name} ${r.casualId}`).includes(q)) && (!availRole || r.roles.includes(availRole)) && (!availDay || dayState(r.doc, availDay)))
        .sort(rosterCmp);
}
// v5.4.1: team roster order = Casual ID number, lowest first (C9 before C20788); Co-Admins right below the casuals, A-Z.
const idNum = id => { const m = /(\d+)/.exec(String(id || "")); return m ? +m[1] : Infinity; };
const rosterRank = p => availOptional(p.uid) ? 1 : idNum(p.casualId) === Infinity ? 2 : 0;
const rosterCmp = (a, b) => rosterRank(a) - rosterRank(b) || (rosterRank(a) === 0 ? idNum(a.casualId) - idNum(b.casualId) : 0) || a.name.localeCompare(b.name) || String(a.casualId).localeCompare(String(b.casualId));
const personNameOf = u => u.displayName || String(u.email || "").split("@")[0];

// The roster opens at today's column; after that it stays where the person slid it.
let rosterAt = { month: "", x: 0 };
function rosterToToday() {
    const w = document.querySelector("#view-availability .av-grid-wrap"), now = w && w.querySelector("[data-now]");
    if (!w) return;
    if (rosterAt.month !== availMonth) {
        const p = w.querySelector(".av-person");
        rosterAt = { month: availMonth, x: now ? Math.max(0, now.offsetLeft - (p ? p.offsetWidth : 0)) : 0 };
    }
    w.scrollLeft = rosterAt.x;
    w.addEventListener("scroll", () => { rosterAt.x = w.scrollLeft; }, { passive: true });
}

function teamHtml() {
    const m = availMonth, n = daysInMonth(m), rows = gridRows();
    const days = Array.from({ length: n }, (_, i) => dd(i + 1));
    const head = days.map(day => {
        const d = dayDate(m, day), sun = d.getDay() === 0;
        return `<th class="av-dh ${sun ? "sun" : ""} ${availDay === day ? "on" : ""}" ${`${m}-${day}` === today() ? "data-now" : ""} data-av-dayfilter="${day}" title="Show who is available on ${esc(fmtDay(m, day))}">
            <span>${+day}</span><small>${"SMTWTFS"[d.getDay()]}</small></th>`;
    }).join("");
    const roleCols = crewRoleChoices();
    const body = rows.map(r => `<tr>
        <th class="av-person"><span class="u-name">${esc(r.name || "—")}</span><span class="u-sub mono">${esc(r.casualId || "")}${r.off ? " · account off" : ""}</span></th>
        ${roleCols.map(role => `<td class="av-role ${r.roles.includes(role) ? "on" : ""} ${can("avail", "roles") ? "tickable" : ""}" ${can("avail", "roles") ? `data-av-crole="${esc(r.uid)}" data-role="${esc(role)}" tabindex="0"` : ""}
            title="${esc(role)}: ${r.roles.includes(role) ? "ticked" : "not ticked"}${can("avail", "roles") ? " - tap to change" : ""}">${r.roles.includes(role) ? "✓" : ""}</td>`).join("")}
        ${days.map(day => {
            const st = dayState(r.doc, day), wd = !st && r.doc && (r.doc.withdrawn || []).includes(day);
            const js = ["S", "C"].includes(st) ? jobsOfPerson(r.uid, jobDate(m, day)) : [];
            const tw = st ? dayTimes(r.doc, day) : "";
            const off = !monthPublished(m) && ["S", "C"].includes(st) && r.doc.apart && !r.doc.open && !ownDays(r.doc).includes(day);   // v7.3: booked in a hidden month, and not marked free by them
            const tip = wd ? "withdrew from a soft booking" : `${AV_STATE[st]}${tw ? " " + fmtWindow(tw) : ""}${js.length ? " · " + js.map(j => `${j.title} ${fmtRange(j)} as ${crewRoleOf(j, r.uid)}`).join(" + ") : ["S", "C"].includes(st) ? " · needs show details" : ""}${off ? " · ⚠ they have not marked this day free" : ""}`;
            return `<td class="av-gc st-${st || "N"} ${wd ? "wd" : ""} ${tw ? "part" : ""} ${mayBookNow(m) ? "bookable" : ""}" ${mayBookNow(m) ? `data-av-book="${esc(r.uid)}" data-day="${day}" tabindex="0"` : ""}
                title="${esc(r.name)} · ${esc(fmtDay(m, day))}: ${esc(tip)}">${wd ? "!" : off ? "?" : ""}</td>`;
        }).join("")}</tr>`).join("");
    const counts = days.map(day => {
        const av = rows.filter(r => dayState(r.doc, day) === "A").length;
        const bk = rows.filter(r => ["S", "C"].includes(dayState(r.doc, day))).length;
        return `<td class="av-count" title="${av} free, ${bk} booked">${av ? `<b>${av}</b>` : ""}${bk ? `<span>${bk}</span>` : ""}</td>`;
    }).join("");
    const roles = roleCols;
    const alerts = availAlerts();
    return `<div class="filter-bar">
        <input type="search" id="av-search" aria-label="Search people" class="filter-input" placeholder="Search name or Casual ID…" value="${esc(availQuery)}">
        <select id="av-role" class="filter-select"><option value="">All roles</option>${roles.map(r => `<option ${availRole === r ? "selected" : ""}>${esc(r)}</option>`).join("")}</select>
        ${availDay ? `<button type="button" class="chip-btn" data-av-dayfilter="${availDay}">Free / booked on ${esc(fmtDay(m, availDay))} ✕</button>` : `<span class="muted small">Tip: tap a date to see who's free that day.</span>`}
    </div>
    ${alerts ? `<div class="av-banner warn">⚠ ${plural(alerts, "soft booking")} withdrawn by the member - marked <b>!</b> in the grid.</div>` : ""}
    <div class="panel"><div class="table-scroll av-grid-wrap">
        <table class="av-grid"><thead><tr><th class="av-person">Person <span class="u-sub">${rows.length} listed</span></th>${roleCols.map(role => `<th class="av-role-h" title="Crew role${canBook() ? " - tap a cell to tick / untick" : ""}">${esc(role)}</th>`).join("")}${head}</tr></thead>
        <tbody>${body || `<tr><td colspan="${n + 1 + roleCols.length}" class="empty-cell">${availGrid.length ? "Nobody matches the filters." : "No availability for this month yet."}</td></tr>`}</tbody>
        <tfoot><tr><th class="av-person"><span class="u-sub"><b>free</b> / booked</span></th>${roleCols.map(role => `<td class="av-count">${rows.filter(r => r.roles.includes(role)).length || ""}</td>`).join("")}${counts}</tr></tfoot></table>
    </div></div>
    ${publishBarHtml(m)}
    ${remindPanelHtml()}
    <p class="muted small">Colours show each person\'s state (free, soft-booked, confirmed); <b>!</b> = withdrew from a soft booking${monthPublished(m) ? "" : `; <b>?</b> = booked on a day they have not marked free`}. Role ticks (${roleCols.map(esc).join(" / ")}) are only seen by Admins / Co-Admins${canBook() ? "; tap one to tick or untick it" : ""}. ${canBook() ? "Tap a day cell to book someone onto a show or maintenance call. " : ""}${Roster.enabled() ? "Bookings also update the Shows Google Sheet." : store.mode === "cloud" ? "Shows Google Sheet not connected (set showsWebAppUrl in config.js)." : "Demo: the Shows Google Sheet isn't connected."}</p>`;
}

// v7.0: Publish / Hide a month (Admins). Months before Jan 2027 are always visible.
function publishBarHtml(m) {
    if (m < PUBLISH_FROM) return "";
    const pub = monthPublished(m);
    return `<div class="av-banner ${pub ? "" : "warn"}">${pub ? `✅ <b>${esc(monthTitle(m))} is published.</b> Members can see their shows and bookings.` : `🙈 <b>${esc(monthTitle(m))} is hidden.</b> Members see no shows or bookings in it until you publish.`}
        ${mayPublish() ? `<button type="button" class="btn btn-sm ${pub ? "" : "btn-primary"}" data-av-publish="${esc(m)}" data-av-to="${pub ? "hide" : "publish"}" ${monthMoving ? "disabled" : ""}>${pub ? "Hide again" : "Publish"}</button>${pub ? "" : Summary.tickHtml()}` : `<span class="muted small">An Admin publishes it.</span>`}
        ${mayPublish() ? lockAwayHtml(m, pub) + Summary.leftHtml(m, pub) : ""}</div>`;
}
// Publishing also puts the crew on that month's gear lists, so it needs to see them all.
const mayPublish = () => can("avail", "publish") && can("shows", "viewAll");
// v7.3: "Email each person one summary", a tick beside Publish: off every time, and only with booking emails switched on. The Shows script
// writes one email per booked person with all their days in the month. Google limits how many a day; who is left over is kept on this device
// with a button to send the rest (the script remembers who already got theirs).
const Summary = (() => {
    const KEY = "sb_summary_left", mailsOn = () => !!(settings.availability && settings.availability.emailOnBooking);
    let want = false, busy = false;
    const saved = () => { try { return JSON.parse(localStorage.getItem(KEY) || "null") || {}; } catch (e) { return {}; } };
    const keep = (m, v) => { const all = saved(); if (v) all[m] = v; else delete all[m]; try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) { /* storage blocked */ } };
    const url = () => String((window.APP_CONFIG && (window.APP_CONFIG.showsWebAppUrl || window.APP_CONFIG.rosterWebAppUrl)) || "").trim();
    const post = async body => store.mode !== "cloud" ? { ok: true, demo: true }
        : fetch(url(), { method: "POST", body: JSON.stringify({ ...body, idToken: await store.getIdToken() }) }).then(r => r.json());
    const tickHtml = () => `<label class="check-inline av-summary"><input type="checkbox" id="av-summary" ${want && mailsOn() ? "checked" : ""} ${mailsOn() ? "" : "disabled"}> Email each person one summary${mailsOn() ? "" : ` <span class="muted small">(booking emails are off)</span>`}</label>`;
    const leftHtml = (m, pub) => {
        const l = saved()[m];
        return !l || !pub ? "" : `<div class="small">✉ ${!l.n ? "The summary emails for this month did not finish." : `${plural(l.n, "person")} did not get the summary email yet${l.names.length ? `: ${esc(l.names.join(", "))}${l.n > l.names.length ? " and others" : ""}` : ""}. ${l.bad ? "Google refused the address: check it first." : "Google's daily limit starts again tomorrow."}`} <button type="button" class="btn btn-sm" data-av-summary="${esc(m)}" ${busy ? "disabled" : ""}>${busy ? "Sending…" : "Send the rest"}</button> <button type="button" class="link-btn" data-av-summary-drop="${esc(m)}">Don't send</button></div>`;
    };
    // run = which Publish this belongs to; the script starts a new list of "already emailed" for a new one
    async function send(m, run, retry) {
        if (busy) return;
        busy = true; renderAvailability();
        let sent = 0, out = null;
        const round = nowMs();        // one press of the button: the script tries each refused address once in it
        try {
            for (let i = 0; i < 20; i++) {          // up to 40 people a request, so the script never runs out of time
                out = await post({ action: "summary", month: m, run, ...(retry ? { retry: true, round } : {}) });
                if (!out || !out.ok) throw new Error((out && out.error) || "The Shows script did not answer.");
                if (out.demo) { toast("Demo: no emails are sent. In the real app each booked person gets one email."); keep(m, null); break; }
                sent += out.sent || 0;
                if (!out.more) break;
            }
            if (out && !out.demo) {
                if (out.off) toast("Booking emails are switched off, so no summary was sent.", "err");
                else if (out.hidden) { keep(m, null); toast(`${plural(sent, "summary email")} sent, then the month was hidden, so the others were stopped.`, "err", 10000); }
                else if (out.left) { keep(m, { run, n: out.left, names: (out.names || []).slice(0, 12) }); toast(`${plural(sent, "summary email")} sent. ${plural(out.left, "person")} not emailed: Google's daily limit is used up. Send the rest tomorrow.`, "err", 10000); }
                else {
                    const bad = Array.isArray(out.failed) ? out.failed : [], unsure = Array.isArray(out.unsure) ? out.unsure : [];
                    const nBad = +out.failedCount || bad.length, nUnsure = +out.unsureCount || unsure.length, who = (l, n) => l.join(", ") + (n > l.length ? ` and ${n - l.length} more` : "");      // the names are a short list, the counts are not
                    keep(m, nBad ? { run, n: nBad, names: bad.slice(0, 12), bad: true } : null);
                    toast(`${plural(sent, "summary email")} sent${nBad ? `. Google refused ${plural(nBad, "address")}: ${who(bad, nBad)}` : ""}${nUnsure ? `. Not sure about ${who(unsure, nUnsure)}: Google stopped in the middle, so it is not sent again. Please ask them` : ""}`, bad.length || unsure.length ? "err" : undefined, bad.length || unsure.length ? 15000 : undefined);
                }
            }
        } catch (er) {
            keep(m, { run, n: 0, names: [] });
            toast(`The summary emails stopped: ${friendlyError(er)} Press “Send the rest” to go on. Whoever already got it is left out.`, "err", 10000);
        }
        busy = false; renderAvailability();
    }
    return { tickHtml, leftHtml, send, tick: on => { want = on; }, take: () => { const w = want && mailsOn(); want = false; return w; }, rest: m => { const l = saved()[m]; if (l) return send(m, l.run, true); }, drop: m => { keep(m, null); renderAvailability(); } };
})();
// Are this month's bookings all in their own records, which a member can read only while the month is published?
function lockAwayHtml(m, pub) {
    if (!availGrid.length) return "";
    if (!Hidden.isOn()) return pub ? "" : `<div class="small">⚠ Until the new database rules are published, only the app itself does the hiding.</div>`;
    const open = availGrid.filter(d => d.open).length, apart = availGrid.some(d => ["soft", "conf"].some(k => (d[k] || []).length));
    if (open) return `<div class="small">${plural(open, "person")} still ${open === 1 ? "has" : "have"} bookings here saved the old way. <button type="button" class="btn btn-sm" data-av-lock="${esc(m)}" ${monthMoving ? "disabled" : ""}>Lock them away</button></div>`;
    return apart && !pub ? `<div class="muted small">🔒 The database keeps these bookings from members.</div>` : "";
}
let monthMoving = false;       // a Publish / Hide / Lock away is running
async function lockMonth(m) {
    if (monthMoving || !mayPublish()) return;
    try { await Release.guard(); } catch (er) { return toast(friendlyError(er), "err", 10000); }
    monthMoving = true; renderAvailability();
    try { const n = await Hidden.move(m); toast(n ? `Bookings locked away (${plural(n, "person")})` : "Nothing left to move."); }
    catch (er) { toast(`Stopped part-way, nothing is lost: ${friendlyError(er)} Press the button again to finish.`, "err", 10000); }
    monthMoving = false; renderAvailability();
}
async function setMonthPublished(m, on) {
    if (monthMoving || !mayPublish()) return;
    try { await Release.guard(); } catch (er) { return toast(friendlyError(er), "err", 10000); }
    monthMoving = true; renderAvailability();
    const mail = on && Summary.take();
    publishUnsure = null;
    try { await setMonthPublishedNow(m, on); } finally { monthMoving = false; renderAvailability(); }
    if (publishUnsure) { publishUnsure.mail = mail; return publishArrived(); }      // (it sends the summary itself: never two runs)
    if (mail && monthPublished(m)) await Summary.send(m, nowMs());
}
// Gear lists already started for that month's shows: Hide takes the crew off them (they could still read them), Publish puts them back.
async function monthListCrew(m, on) {
    const lists = (await store.getAll("shows", { where: [["showDate", ">=", `${m}-01`], ["showDate", "<=", `${m}-31`]] })).filter(s => s.jobId);
    for (let i = 0; i < lists.length; i += 5) {
        await commitOps(lists.slice(i, i + 5).map(s => ({ op: "read", reads: [["jobs", s.jobId], ["shows", s.id]], build: ([j, cur]) => {
            const want = on && j ? j.crewUids || [] : [];
            return !cur || sameUids(cur.crewUids || [], want) ? [] : [{ op: "update", col: "shows", id: s.id, data: { crewUids: want, updatedAt: nowIso(), updatedBy: myEmail() } }];
        } })));
    }
}
const sameUids = (a, b) => a.length === b.length && a.every(x => b.includes(x));
async function setMonthPublishedNow(m, on) {
    // Bookings still saved the old way go to their own records first. Should that fail, nothing is published or hidden.
    if (availGrid.some(d => d.month === m && d.open)) {
        try { await Hidden.move(m); }
        catch (er) { return toast(`${monthTitle(m)} is not ${on ? "published" : "hidden"} yet: ${friendlyError(er)} Press the button again to finish.`, "err", 10000); }
    }
    try {
        // Only this month is added to / taken off the stored list, so two Admins changing different months both keep theirs.
        await commitOps([{ op: "merge", col: "settings", id: "app", data: { publishedMonths: on ? Fv.union(m) : Fv.remove(m), updatedBy: myEmail(), updatedAt: nowIso() } },
            makeLog(on ? "Month published" : "Month hidden", { label: monthTitle(m) }, [], on ? "Members can now see it" : "Members no longer see it")]);
    } catch (er) {
        if (er && er.unsure) publishUnsure = { m, on };
        return toast(friendlyError(er), "err");
    }
    const cur = (settings.app && settings.app.publishedMonths) || [];      // (as it is now: another month may have been changed meanwhile)
    settings.app = { ...(settings.app || {}), publishedMonths: on ? uniq([...cur, m]).sort() : cur.filter(x => x !== m) };   // at once, so the send below never judges the month by the old list
    publishedChanged();
    await monthMoved(m, on);
}
// A Publish or Hide whose answer got lost with the signal: when the settings say it went through after all, the rest is done then (publishedChanged).
let publishUnsure = null;          // { m, on, mail }
async function publishArrived() {
    const x = publishUnsure;
    if (!x || monthMoving || monthPublished(x.m) !== x.on) return;
    publishUnsure = null;
    if ((settings.app || {}).updatedBy !== myEmail()) return;       // somebody else published or hid it since: their device does the rest (and sends the one summary)
    await monthMoved(x.m, x.on);
    if (x.mail && monthPublished(x.m)) await Summary.send(x.m, nowMs());
}
async function monthMoved(m, on) {
    // v7.1.1: Publish sends the whole month once; Hide cancels anything still waiting for it and only hides its tab.
    if (on) Roster.push(m); else Roster.hide(m);
    toast(on ? `${monthTitle(m)} published` : `${monthTitle(m)} hidden from members`);
    ListCrew.want(m, on);
    if (!(await ListCrew.run())) toast(`${monthTitle(m)} is ${on ? "published" : "hidden"}, but the crew on its gear lists could not be updated yet. Keep the app open: it tries again by itself, also the next time you open it.`, "err", 10000);
}
// The gear lists still to be updated after a Publish or Hide, kept on this device until it is done: a lost signal or a closed app
// half-way leaves nobody able to read a hidden month's list for longer than needed.
const ListCrew = (() => {
    const KEY = "sb_listcrew", WAITS = [5000, 15000, 60000, 180000, 600000];
    const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { return {}; } };
    let left = null, timer = null, tries = 0, busy = null;
    const all = () => left || (left = read());
    const keep = () => { try { Object.keys(left).length ? localStorage.setItem(KEY, JSON.stringify(left)) : localStorage.removeItem(KEY); } catch (e) { /* storage blocked: it lasts until the page closes */ } };
    // One at a time: a press while it is working (Hide straight after Publish, a second month) joins the run, which goes on until nothing is left.
    const run = () => busy || (busy = work().finally(() => { busy = null; }));
    async function work() {
        clearTimeout(timer);
        if (!authUser || !settings.app || !can("avail", "publish")) return !Object.keys(all()).length;
        try {
            for (let m; (m = Object.keys(all())[0]);) {
                const on = left[m];
                if (monthPublished(m) === on) await monthListCrew(m, on);      // changed again since by someone else: that press does it
                if (!left) return false;                                      // signed out meanwhile
                if (left[m] === on) { delete left[m]; keep(); }
            }
            tries = 0;
            return true;
        } catch (er) {
            console.warn("Gear lists of a month:", er && er.code);
            if (tries < WAITS.length) timer = setTimeout(run, WAITS[tries++]);
            return false;
        }
    }
    const again = () => { if (Object.keys(all()).length) { tries = 0; run(); } };       // the app opened, or the signal came back
    return { run, again, want(m, on) { all()[m] = on; tries = 0; keep(); }, waiting: () => Object.keys(all()), stop() { clearTimeout(timer); left = null; } };
})();
function availSettingsHtml() {
    const on = !!(settings.availability && settings.availability.emailOnBooking);
    return `<div class="panel av-settings">
        <label class="switch-row"><input type="checkbox" id="av-email-toggle" ${on ? "checked" : ""}>
            <span><b>Email people when they're booked</b><span class="u-sub">Soft booked, confirmed or cancelled - sent by the Shows Sheet's Apps Script from its Google account.</span></span></label>
    </div>`;
}

// ---------- Actions ----------
// Crew role ticks: one shared record (crewRoles/all); bookers tick / untick from the team grid.
async function toggleCrewRole(uid, role) {
    if (!can("avail", "roles")) return;
    const cur = crewRoleMap[uid] || [];
    const order = crewRoleChoices();
    const next = (cur.includes(role) ? cur.filter(r => r !== role) : [...cur, role]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const person = rosterPeople().find(r => r.uid === uid);
    const name = person ? person.name : uid;
    try {
        // B7: only this tick is added / removed on the stored record, so two bookers ticking at once both keep theirs
        await commitOps([{ op: "merge", col: "crewRoles", id: "all", data: { roles: { [uid]: cur.includes(role) ? Fv.remove(role) : Fv.union(role) }, updatedAt: nowIso(), updatedBy: myEmail() } },
            makeLog("Crew roles changed", { label: name }, [{ field: "crewRoles", from: cur.join(" "), to: next.join(" ") }], "")]);
        crewRoleMap = { ...crewRoleMap, [uid]: next };      // the live record catches up a moment later
        renderAvailability();
    } catch (err) { toast(friendlyError(err), "err"); }
}

// Month not loaded (v6.5): my own month records come from one live list (shell.js). Until it has answered (first paint,
// a slow network, or a list that failed to load), "no record for this month" may only mean "not here yet", and a save
// would write a fresh, empty month over the stored one (and its bookings). So my own saves wait for that answer.
// availMineSeen is the list exactly as the listener handed it; sign-out puts a new empty list in availMine, which isn't it.
// (Only the listener fills availMine, so a non-empty list has answered too: that keeps saves working on a device that
// still runs an older shell.js from its cache for a moment after an upload.)
let availMineSeen = null;
function myMonthReady() {
    if (availMineSeen === availMine || availMine.length > 0) return true;
    toast("Still loading your availability. Please try again in a moment.", "err");
    return false;
}
// B7: what one save changes in a stored list of days: the days added OR the days removed, as a field change (bundles.js Fv),
// so a booking a booker saved a moment ago is not undone by this device's slightly older copy of the list.
// undefined = no change (leave the field out); null = days both added and removed (send the whole list).
const dayListChange = (was, now) => {
    const add = now.filter(x => !was.includes(x)), del = was.filter(x => !now.includes(x));
    return add.length && del.length ? null : add.length ? Fv.union(...add) : del.length ? Fv.remove(...del) : undefined;
};
// What the Shows Sheet prints for one person's month (apps-script/shows/Code.gs writeShowsSheet_): their soft and
// confirmed days (only those put them on a show block or the week list), and their name and Casual ID next to
// them. Free days, hours, "not available" and withdrawn days never appear there, so saving only those asks for no
// redraw (R1).
const sheetView = d => {
    const soft = [...((d && d.soft) || [])].sort(), conf = [...((d && d.conf) || [])].sort();
    const booked = soft.length + conf.length > 0;
    return JSON.stringify([soft, conf, booked ? (d.name || "") : "", booked ? (d.casualId || "") : ""]);
};
// K1: base = the record as it was when the pop-up opened (next was built from it). What the member changed is worked
// out against base, and applied to the newer record, so a day a booker added while the pop-up was open stays.
async function saveMine(m, next, logs, base) {
    if (!myMonthReady()) return;
    // From January 2027 the calendar shows booked days as free days too (join); only the days marked by the person are saved as such.
    const ownOnly = d => d && d.own ? { ...d, avail: d.own } : d;
    const doc = ownOnly(myAvailDoc(m));
    const seen = base === undefined ? myAvailDoc(m) : base, was = ownOnly(seen);
    if (seen && seen.own && next.avail) next = { ...next, avail: next.avail.filter(x => seen.own.includes(x) || !(seen.avail || []).includes(x)) };
    const stamp = { updatedAt: nowIso(), updatedBy: myEmail(), name: myName(), casualId: profile.casualId || "" };
    const data = { ...next };
    try {
        if (doc) ["avail", "soft", "withdrawn"].forEach(k => {
            if (!(k in next)) return;
            const w = (was && was[k]) || [], now = next[k] || [];
            const ch = dayListChange(w, now);
            if (ch === undefined) delete data[k];
            else if (ch) data[k] = ch;
            else data[k] = uniq([...(doc[k] || []).filter(x => !w.includes(x) || now.includes(x)), ...now.filter(x => !w.includes(x))]).sort();
        });
    } catch (err) { return toast(friendlyError(err), "err"); }
    // v7.3.2: of the hours only the days changed in this pop-up are saved, each on its own, so hours set on another phone (or saved
    // there while this one was offline) stay.
    if (doc && doc.hasOwn !== false && next.times) {
        const t0 = (was && was.times) || {};
        delete data.times;
        try {
            uniq([...Object.keys(t0), ...Object.keys(next.times)]).forEach(day => {
                if (t0[day] !== next.times[day]) data[`times.${day}`] = next.times[day] || Fv.drop();
            });
        } catch (err) { return toast(friendlyError(err), "err"); }
    }
    // From January 2027 the bookings are in their own record: what the member withdraws from is taken off there.
    const bkOps = [];
    if (doc && doc.hasBk) {
        const gone = doc.bkSoft.filter(x => next.soft && !next.soft.includes(x));
        if (gone.length) {
            // read inside the save: the day's place on the show is given back too, and a day a booker added meanwhile stays
            bkOps.push({ op: "read", key: ["withdraw", doc.bkAt || "", ...gone], reads: [["bookings", doc.id]], build: ([d]) => {
                if (!d) return [];
                if (gone.some(day => (d.conf || []).includes(day))) throw new Error("You were just confirmed for that day, so you can't withdraw any more. Please ask an Admin or Co-Admin.");
                const shows = { ...(d.shows || {}) }; gone.forEach(day => { delete shows[day]; });
                return [{ op: "update", col: "bookings", id: doc.id, data: { soft: (d.soft || []).filter(x => !gone.includes(x)), withdrawn: uniq([...(d.withdrawn || []), ...gone.filter(x => (d.soft || []).includes(x))]).sort(), shows, updatedAt: stamp.updatedAt, updatedBy: stamp.updatedBy } }];
            } });
            delete data.soft; delete data.withdrawn;
        }
    }
    const hasOwn = doc && doc.hasOwn !== false;       // false: only their bookings are there, no free days saved yet
    const op = hasOwn ? { op: "update", col: "avail", id: doc.id, data: { ...data, ...stamp } }
        : { op: "set", col: "avail", id: `${authUser.uid}_${m}`, data: { uid: authUser.uid, month: m, avail: [], ...next, soft: [], conf: [], withdrawn: [], ...stamp } };
    // R1: a save that changes nothing the Shows Sheet prints asks for no redraw. Judged like the save itself: against the
    // record the pop-up opened with (was), so a booking someone else added meanwhile doesn't look like this person's change.
    const redraw = sheetView(was) !== sheetView({ ...(was || {}), ...next, ...stamp });
    // v7.3: this person's first save of a month: a booker may have made the record a moment ago, so it is read inside the save and
    // the free days are added to it. The database rules before v7.3 refuse that read (then it is saved as before).
    const first = { op: "read", key: ["free", next.avail || [], next.times || {}, next.noAvail || ""], reads: [["avail", op.id]], build: ([cur]) => cur ? [{ op: "update", col: "avail", id: op.id, data: {
        ...(next.noAvail === undefined ? {} : { noAvail: next.noAvail }), avail: uniq([...(cur.avail || []), ...(next.avail || [])]).sort(), times: { ...(cur.times || {}), ...(next.times || {}) }, ...stamp } }] : [op] };
    try {
        if (hasOwn) await commitOps([op, ...bkOps, ...(logs || [])]);
        else try { await commitOps([first, ...bkOps, ...(logs || [])]); }
        catch (err) { if (!err || err.code !== "permission-denied") throw err; await commitOps([op, ...bkOps, ...(logs || [])]); }
        if (redraw) Roster.push(m);
        return true;
    } catch (err) {
        if (err && err.unsure && redraw) Roster.push(m);      // it may be saved: the Sheet looks at the record itself
        toast(friendlyError(err), "err");
    }
}

// ---------- Pop-up: when are you free on this day? ----------
// value passed to onSave: null = not available · "" = all day · "HH:MM-HH:MM" = those hours
function openHoursPicker({ title, sub, cur, allowNot, confirmText, onSave }) {
    let mode = cur === null || cur === undefined ? "all" : cur ? "time" : "all";
    const [s0, e0] = cur ? cur.split("-") : ["", ""];
    showModal({
        title: esc(title), size: "sm", body: `
        <form id="hp-form" class="form-stack" novalidate>
            ${sub ? `<p class="muted small hp-sub">${sub}</p>` : ""}
            <div class="hp-opts" role="radiogroup" aria-label="Availability">
                <label class="hp-opt"><input type="radio" name="hp" value="all"><span><b>Available all day</b></span></label>
                <label class="hp-opt"><input type="radio" name="hp" value="time"><span><b>Available at certain times</b>
                    <span class="hp-times">
                        <input type="text" id="hp-from" data-combo="jobTime" placeholder="From e.g. 1400" value="${esc(s0 ? fmtTime(s0) : "")}" autocomplete="off" aria-label="From">
                        <span>to</span>
                        <input type="text" id="hp-to" data-combo="jobTime" placeholder="To e.g. 2300" value="${esc(e0 ? fmtTime(e0) : "")}" autocomplete="off" aria-label="Until">
                    </span></span></label>
                ${allowNot ? `<label class="hp-opt"><input type="radio" name="hp" value="none"><span><b>Not available</b></span></label>` : ""}
            </div>
            <p id="hp-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">${esc(confirmText || "Save")}</button></div>
        </form>`,
        onMount(root) {
            const $r = q => root.querySelector(q);
            const err = m => { $r("#hp-error").textContent = m || ""; $r("#hp-error").classList.toggle("hidden", !m); };
            const set = v => { mode = v; root.querySelectorAll("[name=hp]").forEach(i => { i.checked = i.value === v; i.closest(".hp-opt").classList.toggle("on", i.value === v); }); };
            set(mode);
            root.addEventListener("change", e => { if (e.target.name === "hp") set(e.target.value); });
            ["#hp-from", "#hp-to"].forEach(q => $r(q).addEventListener("focus", () => set("time")));
            onSubmit($r("#hp-form"), async e => {
                e.preventDefault();
                if (mode === "none") { closeDynModal(); return onSave(null); }
                if (mode === "all") { closeDynModal(); return onSave(""); }
                const a = parseTime($r("#hp-from").value);
                let b = parseTime($r("#hp-to").value);
                if (b === "00:00") b = "23:59";            // end 0000 = until midnight
                if (!a) return err("Enter the time you're free from (e.g. 1400).");
                if (!b) return err("Enter the time you're free until (e.g. 2300, or 0000 for midnight).");
                if (b <= a) return err("The end time must be after the start time.");
                closeDynModal();
                onSave(`${a}-${b}`);
            });
            focusSoon(root.querySelector("[name=hp]:checked"), 30);
        }
    });
}

async function toggleMyDay(day) {
    const m = availMonth, doc = myAvailDoc(m), st = dayState(doc, day);
    if (isPastDay(m, day) || !myMonthReady()) return;
    if (memberBlind(m) && ["S", "C"].includes(st)) return toast(`${fmtDay(m, day)} can't be changed right now. Ask an Admin or Co-Admin.`, "err");
    if (st === "C") return toast(`${fmtDay(m, day)} is a confirmed booking - ask an Admin or Co-Admin to change it.`, "err");
    const next = { avail: [...((doc && doc.avail) || [])], soft: [...((doc && doc.soft) || [])], withdrawn: [...((doc && doc.withdrawn) || [])], times: { ...((doc && doc.times) || {}) } };
    if (st === "S" && !can("avail", "withdraw")) return toast(`You're soft booked on ${fmtDay(m, day)}. Ask an Admin or Co-Admin if you can't make it.`, "err");
    if (st === "S") {
        if (!(await uiConfirm({ title: `Withdraw from ${fmtDay(m, day)}?`, danger: true, confirmText: "Withdraw",
            message: "You're soft booked on this day. Withdrawing frees you up and flags it for the Admins." }))) return;
        next.avail = next.avail.filter(x => x !== day);
        next.soft = next.soft.filter(x => x !== day);
        next.withdrawn = uniq([...next.withdrawn, day]).sort();
        delete next.times[day];
        // v7.0: one short note for the people who may see softbook changes (their Today page)
        const note = { op: "set", col: "alerts", id: store.newId("alerts"), data: { uid: authUser.uid, name: myName(), month: m, day, titles: myJobsOn(`${m}-${day}`).map(j => j.title).join(" + ").slice(0, 200), at: nowIso() } };
        return saveMine(m, next, [makeLog("Soft booking withdrawn", { label: `${myName()} · ${fmtDay(m, day)}` }, [], "Member withdrew from a soft booking"), note], doc || null);
    }
    openHoursPicker({
        title: fmtDay(m, day), cur: st === "A" ? dayTimes(doc, day) : null, allowNot: st === "A",
        sub: st === "A" ? `You're marked <b>free ${esc(fmtWindow(dayTimes(doc, day)))}</b>. Change it, or choose Not available.` : "When are you free on this day?",
        onSave: v => {
            if (v === null) { next.avail = next.avail.filter(x => x !== day); delete next.times[day]; }
            else { next.avail = uniq([...next.avail, day]).sort(); if (v) next.times[day] = v; else delete next.times[day]; }
            return saveMine(m, next, [], doc || null);
        }
    });
}

async function bulkMine(kind) {
    const m = availMonth, doc = myAvailDoc(m), n = daysInMonth(m);
    if (!myMonthReady()) return;
    const future = Array.from({ length: n }, (_, i) => dd(i + 1)).filter(day => !isPastDay(m, day));
    const cur = (doc && doc.avail) || [];
    const times = { ...((doc && doc.times) || {}) };
    if (kind === "all") {
        const fresh = future.filter(day => !cur.includes(day));
        if (!fresh.length) return toast("Every remaining day is already marked.");
        return openHoursPicker({
            title: `Mark ${plural(fresh.length, "day")} in ${monthTitle(m)}`, cur: "", allowNot: false, confirmText: "Mark days",
            sub: "Every remaining day you haven't marked yet. Days you already marked keep their hours.",
            onSave: v => { fresh.forEach(day => { if (v) times[day] = v; }); return saveMine(m, { avail: uniq([...cur, ...fresh]).sort(), times }, [], doc || null); }
        });
    }
    const keep = day => isPastDay(m, day) || ["S", "C"].includes(dayState(doc, day));
    if (!(await uiConfirm({ title: `Clear ${monthTitle(m)}?`, message: "Removes every future day you marked available. Booked days stay.", confirmText: "Clear days" }))) return;
    const avail = cur.filter(keep);
    Object.keys(times).forEach(day => { if (!avail.includes(day)) delete times[day]; });
    await saveMine(m, { avail, times }, [], doc || null);
}

function openBookFor(cell) {
    const row = gridRows().find(r => r.uid === cell.dataset.avBook);
    if (row && mayBookNow(availMonth)) openDayModal(row, cell.dataset.day);
}

// ---------- "Please fill in your availability" reminders ----------
// Automatic: from the 15th of every month, anyone who hasn't filled NEXT month is asked to.
// Manual: Admins / Co-Admins press "Remind now" (everyone not filled, or chosen people) - a reminders/{id} doc
// { month, uids[], byUid, byName, at }. A reminder clears itself once the person marks a day (or says
// they're not available that month).
const REMIND_DAY = 15;
// v5.4.1: Co-Admins may fill in their availability but never have to - they're not flagged, counted or reminded.
const availOptional = uid => { const u = users.find(x => x.id === uid); return !!u && u.role === "Co-Admin"; };
const ownDays = doc => (doc && (doc.own || doc.avail)) || [];   // v7.3: days they marked themselves, where bookings are kept apart
const monthFilled = doc => !!doc && ((ownDays(doc).length > 0) || doc.noAvail === true);
function pendingAsks() {
    // Admins aren't on the roster (the Sheet leaves them out), so they're never asked.
    if (!can("avail", "edit") || !authUser || isAdmin() || (profile && profile.role === "Co-Admin")) return [];
    const months = new Set();
    if (+today().slice(8, 10) >= REMIND_DAY) months.add(addMonths(thisMonth(), 1));
    reminders.filter(r => (r.uids || []).includes(authUser.uid) && r.month >= thisMonth()).forEach(r => months.add(r.month));
    return [...months].sort().filter(m => !monthFilled(myAvailDoc(m))).map(m => {
        const mine = reminders.filter(r => r.month === m && (r.uids || []).includes(authUser.uid)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return { month: m, last: mine[0] || null, count: mine.length };
    });
}
// v7.0: new bookings are announced once when the person opens the app: a bar with an X. It remembers on this device which bookings were already
// announced (nothing is read or written for it), and it never comes back for the same bookings.
let bookingBannerShown = false;
function maybeBookingBanner() {
    if (bookingBannerShown || !profile || !can("avail", "edit")) return;
    const fresh = unseenBookings();
    if (!fresh.length) return;
    bookingBannerShown = true;
    const el = document.createElement("div");
    el.id = "booking-bar"; el.className = "idle-warn"; el.setAttribute("role", "status");
    el.className += " booking-bar";
    const first = fresh.slice(0, 3).map(b => `${fmtDay(b.month, b.day)}${myJobsOn(b.date).length ? " · " + myJobsOn(b.date).map(j => j.title).join(" + ") : ""} (${AV_STATE[b.state]})`).join("; ");
    el.innerHTML = `<span>🔔 <b>New booking${fresh.length > 1 ? "s" : ""}:</b> ${esc(first)}${fresh.length > 3 ? ` and ${fresh.length - 3} more` : ""}</span><button type="button" class="toast-x" id="booking-bar-x" aria-label="Close">✕</button>`;
    document.body.appendChild(el);
    $("booking-bar-x").addEventListener("click", () => { markBookingsSeen(); el.remove(); renderNavBadgesSafe(); });
}
const renderNavBadgesSafe = () => { try { renderNavBadges(); } catch (e) { /* not ready */ } };
let askToastShown = false;
function maybeAskToast() {
    if (askToastShown || !profile) return;
    const a = pendingAsks()[0];
    if (!a) return;
    askToastShown = true;
    toast(`📝 Please fill in your availability for ${monthTitle(a.month)} (My Availability).`);
}

function remindPanelHtml() {
    if (!can("avail", "remind")) return "";
    const m = availMonth;
    if (m < thisMonth() || bookChecking(m)) return "";      // before the list is there everybody would seem "not filled"
    const people = rosterPeople().sort(rosterCmp);
    const sent = reminders.filter(r => r.month === m);
    const info = p => {
        const mine = sent.filter(r => (r.uids || []).includes(p.uid)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return { count: mine.length, last: mine[0] };
    };
    const status = p => ownDays(p.doc).length ? "filled" : p.doc && p.doc.noAvail ? "none" : availOptional(p.uid) ? "optional" : "missing";
    const missing = people.filter(p => status(p) === "missing");
    const auto = m === addMonths(thisMonth(), 1) ? (+today().slice(8, 10) >= REMIND_DAY ? "on now - members who haven't filled it see a reminder" : `starts on ${REMIND_DAY} ${monthTitle(thisMonth()).split(" ")[0]}`) : "";
    return `<details class="panel av-remind" id="av-remind" ${missing.length ? "open" : ""}>
        <summary><b>Reminders for ${esc(monthTitle(m))}</b> <span class="u-sub">${missing.length ? `${plural(missing.length, "person")} not filled yet` : "everyone has filled it in ✓"}${auto ? ` · automatic reminder ${esc(auto)}` : ""}</span></summary>
        <table class="data-table compact"><thead><tr><th class="c"><input type="checkbox" id="rm-all" aria-label="Select everyone not filled"></th><th>Person</th><th>${esc(monthTitle(m).split(" ")[0])}</th><th>Reminded</th></tr></thead><tbody>
        ${people.map(p => { const st = status(p), i = info(p); return `<tr>
            <td class="c">${st === "missing" ? `<input type="checkbox" data-rm-uid="${esc(p.uid)}" aria-label="Remind ${esc(p.name)}">` : ""}</td>
            <td>${esc(p.name)} <span class="u-sub mono">${esc(p.casualId)}</span></td>
            <td>${st === "filled" ? `<span class="ok-tag">✓ filled (${ownDays(p.doc).length} days)</span>` : st === "none" ? `<span class="muted small">not available this month</span>` : st === "optional" ? `<span class="muted small">optional (Co-Admin)</span>` : `<span class="warn-tag">not filled yet</span>`}</td>
            <td class="small">${i.count ? `${plural(i.count, "time")} · last ${esc(fmtDateTime(i.last.at))}` : `<span class="muted">-</span>`}</td></tr>`; }).join("") || `<tr><td colspan="4" class="empty-cell">Nobody on the roster yet</td></tr>`}
        </tbody></table>
        <div class="toolbar av-remind-actions">
            <button type="button" class="btn btn-primary btn-sm" data-rm-send="all" ${missing.length ? "" : "disabled"}>Remind everyone not filled (${missing.length})</button>
            <button type="button" class="btn btn-sm" data-rm-send="some" ${missing.length ? "" : "disabled"}>Remind selected</button>
            <span class="muted small">They see it in the app until they mark a day for ${esc(monthTitle(m))}. You can remind again any time.</span>
        </div>
    </details>`;
}

// m / grid: another month than the one on screen (the Today page reminds for next month).
async function remindNow(kind, m = availMonth, grid = availGrid) {
    if (bookChecking(m)) return toast("The list of who has filled it in is still loading. Nobody was reminded. Try again in a moment.", "err");
    const people = rosterPeople(grid);
    const missing = people.filter(p => !monthFilled(p.doc) && !availOptional(p.uid));
    const uids = kind === "all" ? missing.map(p => p.uid) : [...document.querySelectorAll("[data-rm-uid]:checked")].map(c => c.dataset.rmUid);
    if (!uids.length) return toast(kind === "all" ? "Everyone has filled it in." : "Tick the people to remind first.", "err");
    const names = uids.map(u => (people.find(p => p.uid === u) || {}).name).filter(Boolean);
    try {
        await commitOps([{ op: "set", col: "reminders", id: store.newId("reminders"), data: { month: m, uids, byUid: authUser.uid, byName: myName(), at: nowIso() } },
            makeLog("Availability reminder sent", { label: monthTitle(m) }, [], `${plural(uids.length, "person")}: ${names.slice(0, 8).join(", ")}${names.length > 8 ? "…" : ""}`)]);
        toast(`Reminder sent to ${plural(uids.length, "person")} for ${monthTitle(m)}`);
    } catch (err) { toast(friendlyError(err), "err"); }
}

async function setNoAvail(m, on) {
    if (!myMonthReady()) return;
    const doc = myAvailDoc(m);
    if (on && doc && (doc.avail || []).length) return toast("You've already marked days in that month.", "err");
    if (on && !(await uiConfirm({ title: `Not available in ${monthTitle(m)}?`, confirmText: "I'm not available",
        message: "The reminder stops and Admins see you can't work that month. You can still mark days later." }))) return;
    if (await saveMine(m, { noAvail: !!on }, []) && on) toast(`Noted: not available in ${monthTitle(m)}`);
}

// ---------- Events ----------
(function bindAvailability() {
    const view = $("view-availability");
    if (!view) return;
    view.addEventListener("click", e => {
        const t = e.target;
        const tab = t.closest("[data-av-tab]");
        if (tab) { availTab = tab.dataset.avTab; return renderAvailability(); }
        const mv = t.closest("[data-av-month]");
        if (mv) { const k = +mv.dataset.avMonth; availMonth = k ? addMonths(availMonth, k) : thisMonth(); availDay = ""; return renderAvailability(); }
        const day = t.closest("[data-av-day]");
        if (day && can("avail", "edit")) return toggleMyDay(day.dataset.avDay);
        const pb = t.closest("[data-av-publish]");
        if (pb) return setMonthPublished(pb.dataset.avPublish, pb.dataset.avTo === "publish");
        const rest = t.closest("[data-av-summary]");
        if (rest) return Summary.rest(rest.dataset.avSummary);
        const noMail = t.closest("[data-av-summary-drop]");
        if (noMail) return Summary.drop(noMail.dataset.avSummaryDrop);
        const lock = t.closest("[data-av-lock]");
        if (lock) return lockMonth(lock.dataset.avLock);
        const go = t.closest("[data-av-goto]");
        if (go) { availMonth = go.dataset.avGoto; availTab = "mine"; return renderAvailability(); }
        const none = t.closest("[data-av-none]");
        if (none) return setNoAvail(none.dataset.avNone, true);
        const undo = t.closest("[data-av-undo-none]");
        if (undo) return setNoAvail(undo.dataset.avUndoNone, false);
        const rs = t.closest("[data-rm-send]");
        if (rs) return remindNow(rs.dataset.rmSend);
        if (t.id === "rm-all") { document.querySelectorAll("[data-rm-uid]").forEach(c => { c.checked = t.checked; }); return; }
        const bulk = t.closest("[data-av-bulk]");
        if (bulk) return bulkMine(bulk.dataset.avBulk);
        const df = t.closest("[data-av-dayfilter]");
        if (df) { availDay = availDay === df.dataset.avDayfilter ? "" : df.dataset.avDayfilter; return renderAvailability(); }
        const cr = t.closest("[data-av-crole]");
        if (cr) return toggleCrewRole(cr.dataset.avCrole, cr.dataset.role);
        const cell = t.closest("[data-av-book]");
        if (cell) return openBookFor(cell);
    });
    view.addEventListener("keydown", e => {
        const cr = e.target.closest && e.target.closest("[data-av-crole]");
        if (cr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); return toggleCrewRole(cr.dataset.avCrole, cr.dataset.role); }
        const cell = e.target.closest && e.target.closest("[data-av-book]");
        if (cell && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openBookFor(cell); }
    });
    const avSearchSoon = debounce(() => {
        const box = $("av-search");
        if (currentView !== "availability" || !box) return;
        const focused = document.activeElement === box, pos = box.selectionStart;
        renderAvailability();
        const s = $("av-search"); if (s && focused) { s.focus(); s.setSelectionRange(pos, pos); }
    }, 200);
    view.addEventListener("input", e => {
        if (e.target.id === "av-search") {
            availQuery = e.target.value;
            avSearchSoon();
        }
    });
    view.addEventListener("change", async e => {
        if (e.target.id === "av-summary") return Summary.tick(e.target.checked);
        if (e.target.id === "av-role") { availRole = e.target.value; return renderAvailability(); }
        if (e.target.id === "av-email-toggle" && coTool("mails")) {
            const on = e.target.checked;
            try {
                await commitOps([{ op: "merge", col: "settings", id: "availability", data: { emailOnBooking: on, updatedBy: myEmail(), updatedAt: nowIso() } },
                    makeLog("Booking emails " + (on ? "turned on" : "turned off"), { label: "Availability" }, [], "")]);
                toast(on ? "Booking emails on" : "Booking emails off");
            } catch (err) { e.target.checked = !on; toast(friendlyError(err), "err"); }
        }
    });
})();
