// =====================================================================
// Today (v5.3): the first page. "My next show" card (from the jobs I'm booked on) and tiles for
// what needs the viewer now, each only when they have the permission for it. Everything comes from
// data the app already loads, plus two small reads while this page is open, for bookers only:
// this week's jobs (to spot shows short of crew) and next month's availability copy (who hasn't filled it).
// =====================================================================
let todayWeekJobs = [], todayWeekUnsub = null, todayWeekFrom = "", todayMidnight = null;
let todayWeekGrid = [], todayWeekGridUnsubs = new Map();   // v7.2: month records of this week's booked people (month -> its list)
let todayNextGrid = [], todayGridUnsub = null, todayGridMonth = "";

const jobSort = (a, b) => (a.date + (a.start || "")).localeCompare(b.date + (b.start || ""));
// Today's first, then the next ones (shows before maintenance calls on the same day).
// A show I withdrew from is not my next show any more (B37).
const iWithdrew = j => { const d = myAvailDoc(j.month), day = jobDay(j); return !!d && (d.withdrawn || []).includes(day) && !["S", "C"].includes(dayState(d, day)); };
// One that started yesterday evening and runs past midnight stays until its end.
const stillRunning = j => j.date === addDays(-1) && !!j.start && !!j.end && j.end !== "23:59" && j.end <= j.start && new Date(nowMs() + SG_MS).toISOString().slice(11, 16) < j.end;
const upcomingJobs = () => myJobs.filter(j => (j.date >= today() || stillRunning(j)) && !iWithdrew(j)).sort((a, b) => a.date.localeCompare(b.date) || (a.kind === "show" ? 0 : 1) - (b.kind === "show" ? 0 : 1) || String(a.start).localeCompare(String(b.start)));
// Roles still short on a job (booked people by role vs the manpower asked for). v7.2: someone who withdrew no longer fills a
// place: known from the month record when it is loaded (this week's months, see syncToday).
const stillOn = (j, uid) => { const d = todayWeekGrid.find(x => x.uid === uid && x.month === j.month); return !d || ["S", "C"].includes(dayState(d, jobDay(j))); };
const shortRoles = j => (j.manpower || []).map(x => ({ role: x.role, need: +x.qty || 0, have: (j.crew || []).filter(c => c.role === x.role && stillOn(j, c.uid)).length }))
    .filter(x => x.have < x.need);

// Bookers: the two lists start the first time Today opens and then stay on until sign-out (v5.11), so going back and forth
// between pages costs nothing; a live list only pays for what changes.
function syncToday() {
    const on = currentView === "today" && !!profile;
    // v6.8 (K7): the week follows the date: after midnight the next look at Today starts the new week's list
    // (one read per show that week, once a day, and only for someone who looks at Today).
    if (on && todayWeekUnsub && todayWeekFrom !== today()) stopTodayWeek();
    if (on && canSeeAll() && !todayWeekUnsub) {
        todayWeekFrom = today();
        const last = addDays(6), open = uniq([today().slice(0, 7), last.slice(0, 7)]).filter(m => !memberBlind(m));
        // someone who doesn't see hidden months asks for the open months by name (the database refuses anything wider)
        if (!open.length) { todayWeekJobs = []; todayWeekUnsub = () => {}; }
        else todayWeekUnsub = store.watchCol("jobs", { where: seesHidden() ? [["date", ">=", today()], ["date", "<=", last]] : [["month", "in", open]] },
            rows => { todayWeekJobs = rows.filter(j => j.date >= todayWeekFrom && j.date <= last); syncTodayWeekGrid(); if (currentView === "today") requestRender(); },
            err => { console.error(err); todayWeekJobs = []; });
    }
    // ...and a Today page left open is drawn again just after midnight (Singapore time, like today()).
    if (on && !todayMidnight) {
        todayMidnight = setTimeout(() => { todayMidnight = null; if (currentView === "today") requestRender(); }, msToMidnight() + 1000);
    }
    const next = addMonths(thisMonth(), 1);
    if (on && canBook() && (!todayGridUnsub || todayGridMonth !== next)) {
        stopTodayGrid();
        todayGridMonth = next;
        todayGridUnsub = watchBookMonth(next,
            rows => { todayNextGrid = rows; if (currentView === "today") requestRender(); },
            err => { console.error(err); });
    }
}
// v7.2: who on this week's shows withdrew is in the month records, so those are followed too (the saved month copy the team
// grid uses: about 1 read per month), only once a show with crew is on this week.
function syncTodayWeekGrid() {
    const need = uniq(todayWeekJobs.filter(j => j.kind === "show" && (j.crew || []).length).map(j => j.month));
    need.filter(m => !todayWeekGridUnsubs.has(m)).forEach(m => {
        todayWeekGridUnsubs.set(m, null);
        todayWeekGridUnsubs.set(m, watchBookMonth(m, rows => {
            todayWeekGrid = [...todayWeekGrid.filter(d => d.month !== m), ...rows];
            if (currentView === "today") requestRender();
        }, err => { console.error(err); }));
    });
}
function stopTodayGrid() {
    if (todayGridUnsub) { try { todayGridUnsub(); } catch (e) { /* ignore */ } }
    todayGridUnsub = null; todayGridMonth = ""; todayNextGrid = [];
}
function stopTodayWeek() {
    if (todayWeekUnsub) { try { todayWeekUnsub(); } catch (e) { /* ignore */ } }
    todayWeekUnsub = null; todayWeekJobs = []; todayWeekFrom = "";
    todayWeekGridUnsubs.forEach(u => { if (u) try { u(); } catch (e) { /* ignore */ } });
    todayWeekGridUnsubs.clear(); todayWeekGrid = [];
}
function stopToday() {
    stopTodayWeek();
    clearTimeout(todayMidnight); todayMidnight = null;
    stopTodayGrid();
}

function nextShowHtml() {
    const list = upcomingJobs();
    const j = list[0];
    if (!j) return `<div class="panel today-card empty"><h2 class="today-h">My next show</h2><p class="muted">You're not booked on any upcoming shows. When an Admin books you, it shows here.</p></div>`;
    const when = j.date === today() ? "Today" : j.date === addDays(1) ? "Tomorrow" : fmtDay(j.month, jobDay(j));
    const st = dayState(myAvailDoc(j.month), jobDay(j));
    const g = jobShowOf(j);
    const gear = !g ? `<span class="muted small">No gear signed out yet.</span>`
        : g.status === "out" ? `<span class="small">Gear signed out · ${plural((g.items || []).length, "line")}${g.items.some(i => i.accounted) ? ` · ${(g.items || []).filter(i => i.accounted).length} ticked back in` : ""}</span>`
        : g.missingCount ? `<span class="warn-tag">⚠ Gear signed in · ${plural(num0(g.missingCount), "missing item")}</span>` : `<span class="ok-tag">✓ Gear signed in</span>`;
    const later = list.slice(1, 4);
    return `<div class="panel today-card">
        <div class="today-card-top">
            <div><span class="u-sub">${j.kind === "show" ? "My next show" : "My next maintenance call"} · ${esc(when)}</span>
                <h2 class="today-show">${esc(j.title)}</h2></div>
            ${st === "C" ? `<span class="chip st-C">Confirmed</span>` : st === "S" ? `<span class="chip st-S">Soft booked</span>` : ""}
        </div>
        <div class="ev-facts">
            ${(myEntry(j).ct || []).length ? `<div><span class="u-sub">My call time${j.ctOk ? "" : " (to be confirmed)"}</span><b>${esc(fmtCallTimes(myEntry(j).ct))}</b><span class="muted small">Show ${esc(fmtRange(j))}</span></div>`
                : `<div><span class="u-sub">Call time</span><b>${esc(fmtTime(j.start))}</b><span class="muted small">${esc(fmtRange(j))}</span></div>`}
            <div><span class="u-sub">Venue</span><b>${j.venue ? venueCardLink(j) : "-"}</b></div>
            <div><span class="u-sub">My role</span><b>${esc(crewRoleOf(j, authUser.uid) || "-")}</b>${myEntry(j).intern ? ` <span class="muted small">Intern</span>` : ""}</div>
            ${myEntry(j).gear ? `<div><span class="u-sub">My gear</span><b>${esc(myEntry(j).gear)}</b></div>` : ""}
        </div>
        ${shownNotes(j) ? `<p class="muted">${esc(shownNotes(j))}</p>` : ""}
        <div><span class="u-sub">Team${crewHidden(j) ? "" : ` (${(j.crew || []).length})`}</span>
            <ul class="ev-crew today-crew">${shownCrew(j).map(c => `<li><b>${esc(c.name)}</b> <span class="role-pill">${esc(c.role)}</span>${c.uid === authUser.uid ? ` <span class="muted small">(you)</span>` : ""}</li>`).join("")}</ul></div>
        ${typeof gearPlanHtml === "function" ? gearPlanHtml(j) : ""}
        <div class="today-gear">${gear}
            <span class="toolbar">${g || isAdmin() || can("shows", "shared") ? `<button type="button" class="btn ${g ? "" : "btn-primary"}" data-today-gear="${esc(j.id)}">${g ? "Open gear list" : "Sign out gear"}</button>` : ""}
            ${myShowText(j) ? `<button type="button" class="btn" data-copy-show="${esc(j.id)}">Copy my show details</button>` : ""}</span></div>
        ${later.length ? `<p class="muted small today-later">Then: ${later.map(x => `${esc(fmtDay(x.month, jobDay(x)))} ${esc(x.title)}`).join(" · ")}</p>` : ""}
    </div>`;
}

// One tile = a count, a short list and a button to the page that deals with it.
// Pressing anywhere on a tile does what its button does; a show in the list opens that show.
const todayTile = (cls, title, rows, view, btn, extra, attr) => `<div class="panel today-tile ${cls}" ${view && canOpenView(view) ? attr || `data-today-go="${view}"` : ""}>
    <div class="today-tile-h"><b>${esc(title)}</b><span class="today-count">${rows.length}</span></div>
    ${rows.length ? `<ul class="today-list">${rows.slice(0, 5).join("")}${rows.length > 5 ? `<li class="muted small">+${rows.length - 5} more</li>` : ""}</ul>` : ""}
    ${extra || ""}
    ${view && canOpenView(view) ? `<button type="button" class="btn btn-sm" ${attr || `data-today-go="${view}"`}>${esc(btn)}</button>` : ""}
</div>`;

function todayTiles() {
    const tiles = [];
    const li = (main, sub, tap) => `<li ${tap ? `class="tap" ${tap}` : ""}>${tap ? `<button type="button" class="link-btn">${main}</button>` : `<span>${main}</span>`}${sub ? `<span class="muted small">${sub}</span>` : ""}</li>`;
    if (can("maintenance", "verify")) {
        const reqs = visibleTickets().filter(t => t.stage === "request");
        if (reqs.length) tiles.push(todayTile("t-warn", "Fault reports to verify", reqs.map(t => li(esc(t.assetLabel || t.model || "Asset"), esc(t.requestedByName || t.requestedBy || ""))), "maintenance", "Open Faults & Repairs"));
    }
    if (can("loans", "manage")) {
        const todo = loans.filter(l => l.status === "requested" || l.status === "returnRequested");
        if (todo.length) tiles.push(todayTile("t-warn", "Loans to approve / receive", todo.map(l => li(esc(l.requestedByName || l.requestedBy || ""), l.status === "requested" ? "wants to borrow" : "returning")), "loans", "Open Equipment Loans"));
    }
    const late = loans.filter(isLoanOverdue);
    if (late.length) tiles.push(todayTile("t-err", "Overdue loans", late.map(l => li(esc(l.borrowerName || l.requestedByName || ""), `due ${esc(fmtDate(l.returnDate))}`)), "loans", "Open Equipment Loans"));
    const tbc = loans.filter(isLoanTbcLong);
    if (tbc.length) tiles.push(todayTile("t-warn", "Loans with no return date (out over 30 days)", tbc.map(l => li(esc(l.borrowerName || l.requestedByName || ""), `out since ${esc(fmtDate(l.collectedAt || l.collectDate))}`)), "loans", "Set return dates"));
    if (canSeeAll()) {
        const short = todayWeekJobs.filter(j => j.kind === "show" && j.date >= today() && j.date <= addDays(6) && shortRoles(j).length).sort(jobSort);
        if (short.length) tiles.push(todayTile("t-warn", "Shows this week short of crew", short.map(j => li(`${esc(fmtDay(j.month, jobDay(j)))} · ${esc(j.title)}`, shortRoles(j).map(r => `${esc(r.role)} ${r.have}/${r.need}`).join(" "), `data-today-job="${esc(j.id)}"`)), "availability", "Book crew", "", `data-today-job="${esc(short[0].id)}"`));
    }
    const out = shows.filter(s => s.status === "out" && (can("shows", "viewAll") || s.createdByUid === authUser.uid || onShowCrew(s)))
        .sort((a, b) => String(a.showDate).localeCompare(String(b.showDate)));
    if (out.length) tiles.push(todayTile(out.some(s => s.showDate < today()) ? "t-warn" : "", "Gear still signed out", out.map(s => li(`${s.showDate < today() ? "⚠ " : ""}${esc(s.title)}`, `${esc(fmtDate(s.showDate))}${s.venue ? " · " + esc(s.venue) : ""}`, `data-today-show="${esc(s.id)}"`)), "shows", "Open Show Sign-Out"));
    if (canBook() && todayGridMonth && !bookChecking(todayGridMonth)) {      // until the month's list is there, nobody is said to be missing
        const missing = rosterPeople(todayNextGrid).filter(p => !monthFilled(p.doc) && !availOptional(p.uid));
        if (missing.length) tiles.push(todayTile("", `${missing.length === 1 ? "1 person hasn't" : missing.length + " people haven't"} filled ${monthTitle(todayGridMonth)}`,
            missing.sort(rosterCmp).map(p => li(esc(p.name), esc(p.casualId))), "", "",
            can("avail", "remind") ? `<button type="button" class="btn btn-primary btn-sm" data-today-remind>Remind them (${missing.length})</button>` : ""));
    }
    return tiles;
}

// v7.0: softbook change alerts. Shown to Admins and to Co-Admins ticked for it. Each person closes them with the X for themselves only:
// the closed ones are remembered in their own small record (1 write per close), so a closed alert never comes back on any device.
const myDismissed = () => (myPrefs && myPrefs.dismissed) || [];
function softAlertsHtml() {
    if (!can("avail", "softAlert")) return "";
    const gone = new Set(myDismissed());
    const list = softAlerts.filter(a => !gone.has(a.id) && `${a.month}-${a.day}` >= today()).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    if (!list.length) return "";
    return `<h2 class="section-title">Softbook changes</h2><div class="today-tiles">${list.map(a => `<div class="av-banner warn" data-softalert="${esc(a.id)}">⚠ <b>${esc(a.name)}</b> is no longer available on <b>${esc(fmtDay(a.month, a.day))}</b>${a.titles ? ` (soft booked on ${esc(a.titles)})` : ""}.
        <button type="button" class="toast-x" data-softalert-x="${esc(a.id)}" aria-label="Close this alert">✕</button></div>`).join("")}</div>`;
}
async function closeSoftAlert(id) {
    const keep = new Set(softAlerts.map(a => a.id));
    const was = myDismissed(), next = uniq([...was.filter(x => keep.has(x)), id]);     // forget closed ones that have aged out
    myPrefs = { ...(myPrefs || {}), dismissed: next };                       // gone at once, saved in a moment; back again if the save fails
    requestRender(true);
    try { await commitOps([{ op: "merge", col: "prefs", id: authUser.uid, data: { dismissed: next } }]); }
    catch (er) { myPrefs = { ...(myPrefs || {}), dismissed: myDismissed().filter(x => x !== id || was.includes(x)) }; toast(friendlyError(er), "err"); requestRender(); }
}
// v7.0: phone notifications card (only once an Admin has done the one-time set-up; see push.js)
const pushKey = () => "sb_push_" + (authUser ? authUser.uid : "");
const pushOn = () => { try { return localStorage.getItem(pushKey()) === "1"; } catch (e) { return false; } };
function pushCardHtml() {
    if (!can("avail", "edit") || !Push.configured() || !(can("avail", "push") || pushOn())) return "";
    if (!Push.supported()) return `<div class="panel today-install"><b>🔔 Phone notifications</b><p class="small muted">Not available here. On iPhone / iPad, add the app to the Home Screen first (iOS 16.4 or newer), then open it from there.</p></div>`;
    return pushOn()
        ? `<div class="panel today-install"><b>🔔 Notifications are on for this phone.</b> You get a message when you are booked. <button type="button" class="link-btn" data-push="off">Turn off</button></div>`
        : `<div class="panel today-install"><b>🔔 Get a message on this phone when you are booked</b> <button type="button" class="btn btn-sm btn-primary" data-push="on">Turn on</button></div>`;
}
// Two things people often need, one press from the first page.
function todayQuickHtml() {
    const b = (k, t) => `<button type="button" class="btn" data-today-quick="${k}">${t}</button>`;
    const h = (can("maintenance", "submit") ? b("fault", "Report a fault") : "") + (can("loans", "request") ? b("loan", "Request a loan") : "");
    return h ? `<div class="today-quick">${h}</div>` : "";
}
function goToJob(id) {
    const j = todayWeekJobs.find(x => x.id === id) || allKnownJobs().find(x => x.id === id);
    if (!j) return switchView("availability");
    availMonth = j.month; availTab = "shows"; availQuery = ""; jobOpen.add(id);
    switchView("availability");
    scrollToRow(`[data-jb-toggle="${CSS.escape(id)}"]`);
}
function goToShow(id) {
    showOpen.add(id);
    $("show-search").value = ""; $("show-status").value = "ALL"; if ($("show-mine")) $("show-mine").checked = false;
    switchView("shows");
    scrollToRow(`[data-show-toggle="${CSS.escape(id)}"]`);
}
const scrollToRow = q => setTimeout(() => { const el = document.querySelector(q); if (el) el.scrollIntoView({ block: "center" }); }, 60);
function renderToday() {
    const host = $("today-container");
    if (!host || !profile) return;
    syncToday();
    const tiles = todayTiles();
    host.innerHTML = `${softAlertsHtml()}${nextShowHtml()}${todayQuickHtml()}
        <h2 class="section-title">Needs you</h2>
        ${tiles.length ? `<div class="today-tiles">${tiles.join("")}</div>` : `<div class="empty-state">Nothing waiting on you right now. ✓</div>`}
        ${pushCardHtml()}
        ${installHelpHtml()}`;
}

// ---------- install as a phone app (PWA) ----------
let installPrompt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; if (currentView === "today") requestRender(); });
window.addEventListener("appinstalled", () => { installPrompt = null; if (currentView === "today") requestRender(); });
const isInstalled = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function installHelpHtml() {
    if (isInstalled()) return "";
    return `<details class="panel today-install" id="today-install">
        <summary><b>📱 Put ${esc(appName())} on your phone's home screen</b></summary>
        ${installPrompt ? `<p><button type="button" class="btn btn-primary btn-sm" data-today-install>Install app</button></p>` : ""}
        <ul class="small">
            <li><b>Android (Chrome):</b> tap <b>Install app</b> above, or the ⋮ menu › <b>Install app</b> / <b>Add to Home screen</b>.</li>
            <li><b>iPhone / iPad:</b> open this page in <b>Safari</b>, tap the Share button (□↑) › <b>Add to Home Screen</b> › Add.</li>
        </ul>
        <p class="muted small">It opens full screen like an app and loads faster. You still need internet for live data.</p>
    </details>`;
}

(function bindToday() {
    const v = $("view-today");
    if (!v) return;
    v.addEventListener("click", async e => {
        const pb = e.target.closest("[data-push]");
        if (pb) {
            try {
                if (pb.dataset.push === "on") { await Push.enable(); try { localStorage.setItem(pushKey(), "1"); } catch (er) { /* ignore */ } toast("Notifications are on for this phone"); }
                else { await Push.disable(); try { localStorage.removeItem(pushKey()); } catch (er) { /* ignore */ } toast("Notifications are off for this phone"); }
            } catch (er) { toast(friendlyError(er), "err"); }
            return requestRender(true);
        }
        const sx = e.target.closest("[data-softalert-x]");
        if (sx) return closeSoftAlert(sx.dataset.softalertX);
        const g = e.target.closest("[data-today-gear]");
        if (g) return openJobGear(myJobs.find(j => j.id === g.dataset.todayGear));
        const qk = e.target.closest("[data-today-quick]");
        if (qk) return qk.dataset.todayQuick === "fault" ? openLogMaintenance() : openLoanRequest();
        const jb = e.target.closest("[data-today-job]");
        if (jb) return goToJob(jb.dataset.todayJob);
        const sh = e.target.closest("[data-today-show]");
        if (sh) return goToShow(sh.dataset.todayShow);
        const rm = e.target.closest("[data-today-remind]");
        const go = !rm && e.target.closest("[data-today-go]");
        if (go) return switchView(go.dataset.todayGo);
        if (e.target.closest("[data-today-remind]")) return remindNow("all", todayGridMonth, todayNextGrid);
        if (e.target.closest("[data-today-install]") && installPrompt) {
            installPrompt.prompt();
            try { await installPrompt.userChoice; } catch (er) { /* ignore */ }
            installPrompt = null; requestRender();
        }
    });
})();
