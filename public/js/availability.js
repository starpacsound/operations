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
const monthKeyOf = d => d.toLocaleDateString("en-CA").slice(0, 7);
const thisMonth = () => monthKeyOf(new Date());
const addMonths = (m, k) => monthKeyOf(new Date(+m.slice(0, 4), +m.slice(5, 7) - 1 + k, 1));
const daysInMonth = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
const dd = n => String(n).padStart(2, "0");
const monthTitle = m => new Date(m + "-01T00:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" });
const dayDate = (m, day) => new Date(`${m}-${day}T00:00:00`);
const fmtDay = (m, day) => dayDate(m, day).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const isPastDay = (m, day) => `${m}-${day}` < today();
const dayState = (doc, day) => !doc ? "" : (doc.conf || []).includes(day) ? "C" : (doc.soft || []).includes(day) ? "S" : (doc.avail || []).includes(day) ? "A" : "";
// v7.0: in a month not yet published a member's own calendar shows a booked day as plain "available".
const memberDayState = (doc, day, m) => { const s = dayState(doc, day); return (s === "S" || s === "C") && memberBlind(m) ? ((doc.avail || []).includes(day) ? "A" : "") : s; };
const myAvailDoc = m => availMine.find(d => d.month === m);
// Availability time window for a day ("" = all day)
const dayTimes = (doc, day) => (doc && doc.times && doc.times[day]) || "";
const fmtWindow = w => { if (!w) return "All day"; const [a, b] = w.split("-"); return `${fmtTime(a)}–${fmtTime(b)}`; };

const canBook = () => can("avail", "book");
const canSeeAll = () => can("avail", "viewAll") || canBook();
const monthsAhead = () => (window.APP_CONFIG && window.APP_CONFIG.availMonthsAhead) || 6;

// The shows script's reply can say some booking emails were not sent. quotaOut counts those it held back
// because Google's daily email limit was already used up; others failed for a reason it can't be sure of.
// An older script's reply has no "emails" field, so nothing is shown.
function bookingMailNotice(e) {
    const n = e && Number(e.unsent);
    if (!(n > 0)) return;
    const names = (Array.isArray(e.unsentNames) ? e.unsentNames : []).filter(x => typeof x === "string" && x).slice(0, 5);
    const who = names.length ? ` (${names.join(", ")}${n > names.length ? ` and ${n - names.length} more` : ""})` : "";
    const why = Number(e.quotaOut) >= n ? "Today's email limit is used up" : "The daily email limit may be used up";
    toast(`${n} booking ${n === 1 ? "email" : "emails"} could not be sent${who}. ${why}; they will not be re-sent automatically.`, "err", Infinity);   // stays until dismissed: the reply may arrive while the app is hidden
}

// ---------- Shows Sheet redraw ping ----------
// Each redraw costs the Shows script about 5 reads plus one per show that month, so pushes for the same
// months within a few seconds share one request (DELAY after the last push, at most MAX_WAIT after the first).
const Roster = (() => {
    const url = () => String((window.APP_CONFIG && (window.APP_CONFIG.showsWebAppUrl || window.APP_CONFIG.rosterWebAppUrl)) || "").trim();
    const DELAY = 5000, MAX_WAIT = 15000, RETRY = 30000;
    // A booking notice still waiting at the next opening is emailed only if it is younger than this: the script
    // remembers the notices it emailed for 6 hours, so an older one could email the same change twice, or long
    // after the fact. Its month is still redrawn (always safe to repeat); the booker is told what was not emailed.
    const NOTICE_MAX_AGE = 6 * 3600 * 1000;
    const pending = new Set();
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
    // One notice per person and day: a newer one replaces an older one, so a retried or resumed send never lists a day twice.
    const sameDay = (a, b) => a.uid === b.uid && a.month === b.month && a.day === b.day;
    const merge = (older, newer) => older.filter(x => !newer.some(n => sameDay(x, n))).concat(newer);
    function remember() {
        const k = owner && owner === curUid() ? keyFor(owner) : null;
        if (!k) return;
        const fl = [...flights];
        const months = [...new Set([...fl.flatMap(f => f.months), ...pending])];
        const ns = merge(fl.reduce((acc, f) => merge(acc, f.notices), []), notices);
        try {
            if (months.length || ns.length) localStorage.setItem(k, JSON.stringify({ months, notices: ns.slice(-200) }));
            else localStorage.removeItem(k);
        } catch (e) { /* storage full or blocked: only the safety net is lost */ }
    }
    // Take what was sent off a person's saved copy (used when they signed out while it was being sent).
    function forgetSent(k, months, sent) {
        try {
            const v = JSON.parse(localStorage.getItem(k) || "null");
            if (!v) return;
            const done = new Set(sent.map(n => JSON.stringify(n)));
            const m = (v.months || []).filter(x => !months.includes(x)), n = (v.notices || []).filter(x => !done.has(JSON.stringify(x)));
            if (m.length || n.length) localStorage.setItem(k, JSON.stringify({ months: m, notices: n })); else localStorage.removeItem(k);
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
        if (!months.length) return;
        const all = Array.isArray(v.notices) ? v.notices.filter(n => n && typeof n === "object") : [];
        const now = Date.now(), fresh = all.filter(n => typeof n.t === "number" && now - n.t <= NOTICE_MAX_AGE);
        if (!claim()) return;
        notices = merge(fresh, notices);
        months.forEach(push);
        const old = all.length - fresh.length;
        if (old) toast(`${old} booking ${old === 1 ? "change was" : "changes were"} not emailed: the app was closed before ${old === 1 ? "it" : "they"} went out. Please tell the crew yourself.`, "err", Infinity);
    }
    // t (when it was made) tells the script a re-send of this notice (reply lost: same t, not emailed again) from the same
    // day booked again later (new t). Older scripts ignore it.
    function note(n) {
        if (!enabled() || !claim()) return;
        notices = merge(notices, [{ ...n, t: Date.now() }]);
        remember();
    }
    function schedule(ms) { clearTimeout(timer); timer = setTimeout(flush, ms); }
    function push(month) {
        if (!enabled() || !claim()) return;
        const now = Date.now();
        if (!pending.size) firstAt = now;
        pending.add(month);
        remember();
        schedule(Math.max(0, Math.min(wait, firstAt + MAX_WAIT - now)));
    }
    const post = (payload, keepalive) => fetch(url(), { method: "POST", body: JSON.stringify(payload), keepalive: !!keepalive }).then(r => r.json());
    async function flush(keepalive) {
        clearTimeout(timer); timer = null;
        if (!pending.size) return;
        // The script redraws at most 6 months per request (doPost): send 6 at a time, so none is dropped.
        const months = [...pending].slice(0, 6), sent = notices, uid = owner, g = gen, batch = { months, notices: sent };
        months.forEach(m => pending.delete(m)); notices = [];
        flights.add(batch);
        try {
            const idToken = await store.getIdToken();
            if (g !== gen || !uid || uid !== curUid()) return;      // signed out meanwhile: that person's saved copy keeps it
            if (!idToken) throw new Error("No sign-in token yet");
            const out = await (send || post)({ action: "sync", idToken, months, notices: sent }, keepalive);
            if (!out || !out.ok) throw new Error((out && out.error) || "Shows Sheet update rejected");
            if (g !== gen) return forgetSent(keyFor(uid), months, sent);   // signed out while it was sending
            flights.delete(batch);
            bookingMailNotice(out.emails);
            remember();                 // sent: forget it (or keep only what was pushed meanwhile)
            if (pending.size && !timer) schedule(0);   // more than 6 months were waiting
        } catch (err) {
            if (g !== gen) return;      // signed out while it was sending: the saved copy of that person keeps it
            console.warn("Shows Sheet update failed, will retry:", err);
            flights.delete(batch);
            months.forEach(m => pending.add(m));
            notices = merge(sent, notices);
            remember();
            schedule(RETRY);
        } finally { flights.delete(batch); }
    }
    // Leaving the page (or switching away on a phone) sends what is waiting rather than waiting for the timer.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && pending.size && timer) flush(true); });
    const useTransport = (fn, ms) => { send = fn || null; wait = (fn && ms) || DELAY; };
    // Sign-out (shell.js teardown): forget what is in memory and its timer. The per-person copy on this device stays.
    function reset() { clearTimeout(timer); timer = null; pending.clear(); notices = []; flights.clear(); owner = null; resumedFor = null; gen++; }
    return { push, note, enabled, flush, resume, reset, useTransport, DELAY, MAX_WAIT };
})();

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
    const minM = teamSide ? addMonths(thisMonth(), -12) : thisMonth();
    const maxM = addMonths(thisMonth(), monthsAhead() - 1);
    const nav = `<div class="av-nav">
        <button type="button" class="btn btn-sm" data-av-month="-1" ${availMonth <= minM ? "disabled" : ""} aria-label="Previous month">‹</button>
        <h2 class="av-month">${esc(monthTitle(availMonth))}</h2>
        <button type="button" class="btn btn-sm" data-av-month="1" ${availMonth >= maxM ? "disabled" : ""} aria-label="Next month">›</button>
        ${availMonth !== thisMonth() ? `<button type="button" class="link-btn" data-av-month="0">This month</button>` : ""}
        <span class="av-legend"><i class="av-lg A"></i>Available <i class="av-lg S"></i>Soft booked <i class="av-lg C"></i>Confirmed</span>
    </div>`;
    host.innerHTML = `<div class="stick">${tabs}${nav}</div>` + (availTab === "team" ? teamHtml() : availTab === "shows" ? jobsHtml() : mineHtml()) + (isAdmin() ? availSettingsHtml() : "");
    if (availTab === "mine") markBookingsSeen();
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
                <span class="toolbar"><button type="button" class="btn btn-sm" data-av-bulk="all">Mark all remaining days</button>
                <button type="button" class="btn btn-sm" data-av-bulk="clear">Clear unbooked days</button></span>
            </div>
        </div>
        <div class="panel av-side">
            <h3>Your bookings</h3>
            ${upcoming.length ? `<ul class="av-book-list my-bookings">${upcoming.map(b => `<li><div><span class="chip st-${b.state}">${b.state === "C" ? "Confirmed" : "Soft booked"}</span> <b>${esc(fmtDay(b.month, b.day))}</b></div>${myBookingDetailHtml(b)}</li>`).join("")}</ul>`
                : `<p class="muted small">No upcoming bookings yet. When an Admin books you (in the app or the roster sheet) it shows here.</p>`}
            <p class="muted small av-help"><b>Soft booked</b> = pencilled in; you can still withdraw.<br><b>Confirmed</b> = locked; ask an Admin or Co-Admin to change it.</p>
        </div>
    </div>`;
}

// ---------- Team grid ----------
function watchAvailGrid() {
    const key = availMonth;
    if (key === availGridKey && availGridUnsub) return;
    stopAvailGrid();
    availGridKey = key;
    // One saved copy of the whole month + only the docs changed since (bundles.js), instead of one read per person.
    availGridUnsub = Bundles.watchAvailMonth(store, key, { canWrite: canSeeAll() }, rows => {
        availGrid = rows;
        if ((currentView === "availability" && (availTab === "team" || availTab === "shows")) || currentView === "events") requestRender(true);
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
    return rows;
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

function teamHtml() {
    const m = availMonth, n = daysInMonth(m), rows = gridRows();
    const days = Array.from({ length: n }, (_, i) => dd(i + 1));
    const head = days.map(day => {
        const d = dayDate(m, day), sun = d.getDay() === 0;
        return `<th class="av-dh ${sun ? "sun" : ""} ${availDay === day ? "on" : ""}" data-av-dayfilter="${day}" title="Show who is available on ${esc(fmtDay(m, day))}">
            <span>${+day}</span><small>${"SMTWTFS"[d.getDay()]}</small></th>`;
    }).join("");
    const roleCols = crewRoleChoices();
    const body = rows.map(r => `<tr>
        <th class="av-person"><span class="u-name">${esc(r.name || "—")}</span><span class="u-sub mono">${esc(r.casualId || "")}</span></th>
        ${roleCols.map(role => `<td class="av-role ${r.roles.includes(role) ? "on" : ""} ${canBook() ? "tickable" : ""}" ${canBook() ? `data-av-crole="${esc(r.uid)}" data-role="${esc(role)}" tabindex="0"` : ""}
            title="${esc(role)}: ${r.roles.includes(role) ? "ticked" : "not ticked"}${canBook() ? " - click to change" : ""}">${r.roles.includes(role) ? "✓" : ""}</td>`).join("")}
        ${days.map(day => {
            const st = dayState(r.doc, day), wd = !st && r.doc && (r.doc.withdrawn || []).includes(day);
            const js = ["S", "C"].includes(st) ? jobsOfPerson(r.uid, jobDate(m, day)) : [];
            const label = wd ? "!" : ""; // v6.9: colours only, no show letters
            const tw = st ? dayTimes(r.doc, day) : "";
            const tip = wd ? "withdrew from a soft booking" : `${AV_STATE[st]}${tw ? " " + fmtWindow(tw) : ""}${js.length ? " · " + js.map(j => `${j.title} ${fmtRange(j)} as ${crewRoleOf(j, r.uid)}`).join(" + ") : ["S", "C"].includes(st) ? " · needs show details" : ""}`;
            return `<td class="av-gc st-${st || "N"} ${wd ? "wd" : ""} ${tw ? "part" : ""} ${canBook() ? "bookable" : ""}" ${canBook() ? `data-av-book="${esc(r.uid)}" data-day="${day}" tabindex="0"` : ""}
                title="${esc(r.name)} · ${esc(fmtDay(m, day))}: ${esc(tip)}">${esc(label)}</td>`;
        }).join("")}</tr>`).join("");
    const counts = days.map(day => {
        const av = rows.filter(r => dayState(r.doc, day) === "A").length;
        const bk = rows.filter(r => ["S", "C"].includes(dayState(r.doc, day))).length;
        return `<td class="av-count" title="${av} free, ${bk} booked">${av ? `<b>${av}</b>` : ""}${bk ? `<span>${bk}</span>` : ""}</td>`;
    }).join("");
    const roles = roleCols;
    const alerts = availAlerts();
    return `<div class="filter-bar">
        <input type="search" id="av-search" class="filter-input" placeholder="Search name or Casual ID…" value="${esc(availQuery)}">
        <select id="av-role" class="filter-select"><option value="">All roles</option>${roles.map(r => `<option ${availRole === r ? "selected" : ""}>${esc(r)}</option>`).join("")}</select>
        ${availDay ? `<button type="button" class="chip-btn" data-av-dayfilter="${availDay}">Free / booked on ${esc(fmtDay(m, availDay))} ✕</button>` : `<span class="muted small">Tip: click a date to see who's free that day.</span>`}
    </div>
    ${alerts ? `<div class="av-banner warn">⚠ ${plural(alerts, "soft booking")} withdrawn by the member - marked <b>!</b> in the grid.</div>` : ""}
    <div class="panel"><div class="table-scroll av-grid-wrap">
        <table class="av-grid"><thead><tr><th class="av-person">Person <span class="u-sub">${rows.length} listed</span></th>${roleCols.map(role => `<th class="av-role-h" title="Crew role${canBook() ? " - click a cell to tick / untick" : ""}">${esc(role)}</th>`).join("")}${head}</tr></thead>
        <tbody>${body || `<tr><td colspan="${n + 1 + roleCols.length}" class="empty-cell">${availGrid.length ? "Nobody matches the filters." : "No availability for this month yet."}</td></tr>`}</tbody>
        <tfoot><tr><th class="av-person"><span class="u-sub"><b>free</b> / booked</span></th>${roleCols.map(role => `<td class="av-count">${rows.filter(r => r.roles.includes(role)).length || ""}</td>`).join("")}${counts}</tr></tfoot></table>
    </div></div>
    ${publishBarHtml(m)}
    ${remindPanelHtml()}
    <p class="muted small">Colours show each person\'s state (free, soft-booked, confirmed); <b>!</b> = withdrew from a soft booking. Role ticks (${roleCols.map(esc).join(" / ")}) are only seen by Admins / Co-Admins${canBook() ? "; click one to tick or untick it" : ""}. ${canBook() ? "Click a day cell to book someone onto a show or maintenance call. " : ""}${Roster.enabled() ? "Bookings also update the Shows Google Sheet." : store.mode === "cloud" ? "Shows Google Sheet not connected (set showsWebAppUrl in config.js)." : "Demo: the Shows Google Sheet isn't connected."}</p>`;
}

// v7.0: Publish / Hide a month (Admins). Months before Jan 2027 are always visible.
function publishBarHtml(m) {
    if (m < PUBLISH_FROM) return "";
    const pub = monthPublished(m);
    return `<div class="av-banner ${pub ? "" : "warn"}">${pub ? `✅ <b>${esc(monthTitle(m))} is published.</b> Members can see their shows and bookings.` : `🙈 <b>${esc(monthTitle(m))} is hidden.</b> Members see no shows or bookings in it until you publish.`}
        ${isAdmin() ? `<button type="button" class="btn btn-sm ${pub ? "" : "btn-primary"}" data-av-publish="${esc(m)}" data-av-to="${pub ? "hide" : "publish"}">${pub ? "Hide again" : "Publish"}</button>` : `<span class="muted small">An Admin publishes it.</span>`}</div>`;
}
async function setMonthPublished(m, on) {
    const cur = (settings.app && settings.app.publishedMonths) || [];
    const next = on ? uniq([...cur, m]).sort() : cur.filter(x => x !== m);
    try {
        await commitOps([{ op: "merge", col: "settings", id: "app", data: { publishedMonths: next, updatedBy: myEmail(), updatedAt: nowIso() } },
            makeLog(on ? "Month published" : "Month hidden", { label: monthTitle(m) }, [], on ? "Members can now see it" : "Members no longer see it")]);
        Roster.push(m);        // the Shows Sheet tab is shown or hidden to match
        toast(on ? `${monthTitle(m)} published` : `${monthTitle(m)} hidden from members`);
    } catch (er) { toast(friendlyError(er), "err"); }
}
function availSettingsHtml() {
    const on = !!(settings.availability && settings.availability.emailOnBooking);
    return `<div class="panel av-settings">
        <label class="switch-row"><input type="checkbox" id="av-email-toggle" ${on ? "checked" : ""}>
            <span><b>Email people when they're booked</b><span class="u-sub">Soft booked, confirmed or cancelled - sent by the Shows Sheet's Apps Script from its Google account. Admin only.</span></span></label>
    </div>`;
}

// ---------- Actions ----------
// Crew role ticks: one shared record (crewRoles/all); bookers tick / untick from the team grid.
async function toggleCrewRole(uid, role) {
    if (!canBook()) return;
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
    const doc = myAvailDoc(m);
    const was = base === undefined ? doc : base;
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
    // times is written whole: only the days changed in the pop-up are changed on the newer record.
    if (doc && next.times && was !== doc) {
        const t0 = (was && was.times) || {}, t = { ...(doc.times || {}) };
        uniq([...Object.keys(t0), ...Object.keys(next.times)]).forEach(day => {
            if (t0[day] === next.times[day]) return;
            if (next.times[day]) t[day] = next.times[day]; else delete t[day];
        });
        data.times = t;
    }
    const op = doc ? { op: "update", col: "avail", id: doc.id, data: { ...data, ...stamp } }
        : { op: "set", col: "avail", id: `${authUser.uid}_${m}`, data: { uid: authUser.uid, month: m, avail: [], soft: [], conf: [], withdrawn: [], ...next, ...stamp } };
    // R1: a save that changes nothing the Shows Sheet prints asks for no redraw. Judged like the save itself: against the
    // record the pop-up opened with (was), so a booking someone else added meanwhile doesn't look like this person's change.
    const redraw = sheetView(was) !== sheetView({ ...(was || {}), ...next, ...stamp });
    try { await commitOps([op, ...(logs || [])]); if (redraw) Roster.push(m); }
    catch (err) { toast(friendlyError(err), "err"); }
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
            $r("#hp-form").addEventListener("submit", async e => {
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
    if (row && canBook()) openDayModal(row, cell.dataset.day);
}

// ---------- "Please fill in your availability" reminders ----------
// Automatic: from the 15th of every month, anyone who hasn't filled NEXT month is asked to.
// Manual: Admins / Co-Admins press "Remind now" (everyone not filled, or chosen people) - a reminders/{id} doc
// { month, uids[], byUid, byName, at }. A reminder clears itself once the person marks a day (or says
// they're not available that month).
const REMIND_DAY = 15;
// v5.4.1: Co-Admins may fill in their availability but never have to - they're not flagged, counted or reminded.
const availOptional = uid => { const u = users.find(x => x.id === uid); return !!u && u.role === "Co-Admin"; };
const monthFilled = doc => !!doc && (((doc.avail || []).length > 0) || doc.noAvail === true);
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
    el.style.cssText = "bottom:auto;top:1.2rem;border-color:var(--accent)";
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
    if (!canBook()) return "";
    const m = availMonth;
    if (m < thisMonth()) return "";
    const people = rosterPeople().sort(rosterCmp);
    const sent = reminders.filter(r => r.month === m);
    const info = p => {
        const mine = sent.filter(r => (r.uids || []).includes(p.uid)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return { count: mine.length, last: mine[0] };
    };
    const status = p => p.doc && (p.doc.avail || []).length ? "filled" : p.doc && p.doc.noAvail ? "none" : availOptional(p.uid) ? "optional" : "missing";
    const missing = people.filter(p => status(p) === "missing");
    const auto = m === addMonths(thisMonth(), 1) ? (+today().slice(8, 10) >= REMIND_DAY ? "on now - members who haven't filled it see a reminder" : `starts on ${REMIND_DAY} ${monthTitle(thisMonth()).split(" ")[0]}`) : "";
    return `<details class="panel av-remind" id="av-remind" ${missing.length ? "open" : ""}>
        <summary><b>Reminders for ${esc(monthTitle(m))}</b> <span class="u-sub">${missing.length ? `${plural(missing.length, "person")} not filled yet` : "everyone has filled it in ✓"}${auto ? ` · automatic reminder ${esc(auto)}` : ""}</span></summary>
        <table class="data-table compact"><thead><tr><th class="c"><input type="checkbox" id="rm-all" aria-label="Select everyone not filled"></th><th>Person</th><th>${esc(monthTitle(m).split(" ")[0])}</th><th>Reminded</th></tr></thead><tbody>
        ${people.map(p => { const st = status(p), i = info(p); return `<tr>
            <td class="c">${st === "missing" ? `<input type="checkbox" data-rm-uid="${esc(p.uid)}" aria-label="Remind ${esc(p.name)}">` : ""}</td>
            <td>${esc(p.name)} <span class="u-sub mono">${esc(p.casualId)}</span></td>
            <td>${st === "filled" ? `<span class="ok-tag">✓ filled (${(p.doc.avail || []).length} days)</span>` : st === "none" ? `<span class="muted small">not available this month</span>` : st === "optional" ? `<span class="muted small">optional (Co-Admin)</span>` : `<span class="warn-tag">not filled yet</span>`}</td>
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
    await saveMine(m, { noAvail: !!on }, []);
    if (on) toast(`Noted: not available in ${monthTitle(m)}`);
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
    view.addEventListener("input", e => {
        if (e.target.id === "av-search") {
            availQuery = e.target.value;
            const pos = e.target.selectionStart;
            renderAvailability();
            const s = $("av-search"); if (s) { s.focus(); s.setSelectionRange(pos, pos); }
        }
    });
    view.addEventListener("change", async e => {
        if (e.target.id === "av-role") { availRole = e.target.value; return renderAvailability(); }
        if (e.target.id === "av-email-toggle" && isAdmin()) {
            const on = e.target.checked;
            try {
                await commitOps([{ op: "merge", col: "settings", id: "availability", data: { emailOnBooking: on, updatedBy: myEmail(), updatedAt: nowIso() } },
                    makeLog("Booking emails " + (on ? "turned on" : "turned off"), { label: "Availability" }, [], "")]);
                toast(on ? "Booking emails on" : "Booking emails off");
            } catch (err) { e.target.checked = !on; toast(friendlyError(err), "err"); }
        }
    });
})();
