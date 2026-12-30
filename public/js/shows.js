// =====================================================================
// Show Sign-Out / Sign-In
// A member names the show, builds a list of gear (names + quantities), and later ticks off what came
// back before hitting Sign In. Unticked items are recorded as missing. Lists are kept permanently and
// are searchable by show title.
// v5.3: a sign-out can be linked to a calendar job (id "job_<jobId>", { jobId, crewUids }). It's shared with
// everyone booked on that job: they all see it, can add gear, tick items back in (saved for the whole crew,
// 1 read + 1 write per tick) and sign it in. Plain sign-outs work as before.
// =====================================================================
const showOpen = new Set();
const showTicks = {}; // showId -> Set(item index) while signing in (local until Sign In)

const isJobShow = s => !!(s && s.jobId);
const onShowCrew = s => !!(authUser && isJobShow(s) && (s.crewUids || []).includes(authUser.uid));
// v7.3: "Sign in, tick and add gear on anyone's show" opens every list; the two "shared list" ticks can close a show's own crew list.
const myList = s => !!authUser && s.createdByUid === authUser.uid;
const canSignIn = s => s.status === "out" && (isAdmin() || myList(s) || (onShowCrew(s) && can("shows", "sharedIn")) || can("shows", "others"));
// H14: on a job's shared list the rules let only its crew (and Admins) tick or add gear; the person who started it but was
// taken off the crew may still sign it in.
const canTickShow = s => !isJobShow(s) ? canSignIn(s) : s.status === "out" && (isAdmin() || can("shows", "others") || (onShowCrew(s) && (can("shows", "shared") || can("shows", "sharedIn"))));
const canAddGear = s => s.status === "out" && (isAdmin() || can("shows", "others") || (onShowCrew(s) && can("shows", "shared")));
// Someone else's list, opened by that tick: the app asks first, and the log says for whom.
const forOther = s => !isAdmin() && !myList(s) && !onShowCrew(s);
const jobShowId = j => "job_" + j.id;
const jobShowOf = j => j ? shows.find(s => s.id === jobShowId(j)) : null;
// Ticks: a shared list keeps them on the record (everyone sees them); a plain one keeps them in this browser until Sign In.
const showTickSet = s => isJobShow(s) ? new Set(sharedFlags(s).map((f, i) => f ? i : -1).filter(i => i >= 0)) : ownTickSet(s);
// A line of one's own list that is not the same any more (gear was added to it) is not ticked: what was added has not been counted back.
const lineKey = it => it ? `${+it.qty || 0}|${it.name}` : "";
const showTickLines = {};   // showId -> { index: the line as it was when ticked }
function ownTickSet(s) {
    const set = showTicks[s.id] || (showTicks[s.id] = ownTicksOf(s)), was = showTickLines[s.id] || (showTickLines[s.id] = {});
    Object.keys(was).forEach(i => { if (!set.has(+i)) delete was[i]; });
    [...set].forEach(i => { const now = lineKey((s.items || [])[i]); if (was[i] === undefined) was[i] = now; else if (was[i] !== now) { set.delete(i); delete was[i]; } });
    return set;
}
// F6: a shared tick shows at once. showTickOpt holds the ticks this browser is saving, per line:
// show id -> Map(item index -> { on, tok, done, seen }). A line gives way as soon as the stored list shows it, when the save
// fails, or once the save has come back and the list in memory is no longer the copy seen when the tick was made (its
// updatedAt differs: never compared with a device clock), or 15 s later, so what is shown always ends up being what is stored.
const showTickOpt = new Map();
function sharedFlags(s) {
    const m = showTickOpt.get(s.id);
    // Before our save is back, someone else's save of another line can arrive first; it does not end ours (no flicker).
    if (m) m.forEach((o, i) => { const it = (s.items || [])[i];
        if ((it && !!it.accounted === o.on) || (o.done && (String(s.updatedAt || "") !== o.seen || Date.now() - o.done > OPT_KEEP_MS))) m.delete(i); });
    return (s.items || []).map((it, i) => m && m.has(i) ? m.get(i).on : !!it.accounted);
}
// Show these ticks ({ index: on }) at once. Returns settle(ok), to call when the save comes back.
function tickAtOnce(s, lines) {
    const tok = {}, m = showTickOpt.get(s.id) || new Map();
    showTickOpt.set(s.id, m);
    const seen = String(s.updatedAt || "");
    Object.entries(lines).forEach(([i, on]) => m.set(+i, { on: !!on, tok, done: 0, seen }));
    renderShows();
    return ok => {
        let kept = 0;
        m.forEach((o, i) => { if (o.tok !== tok) return; if (ok) { o.done = Date.now(); kept++; } else m.delete(i); });
        if (!ok) renderShows();
        // The backstop ends what is left after 15 s, and redraws only if a line still showed a tick the database does not have.
        if (kept) setTimeout(() => {
            const cur = shows.find(x => x.id === s.id);
            let wrong = false;
            m.forEach((o, i) => { if (o.tok !== tok) return; const it = cur && (cur.items || [])[i]; if (!it || !!it.accounted !== o.on) wrong = true; m.delete(i); });
            if (wrong) requestRender();
        }, OPT_KEEP_MS + 100);
    };
}
const showCrewNames = s => {
    const j = allKnownJobs().find(x => x.id === s.jobId);
    return j ? shownCrew(j).map(c => c.name).filter(Boolean) : [];
};

// v5.11: full-timers keep the last 60 days live (plus anything still signed out); older lists load on request.
let showsOldLoading = false, showsOldFrom = "";
async function loadOlderShows(force, earlier) {
    if (showsOldLoading) return;
    showsOldLoading = true; renderShows();
    try {
        const all = can("shows", "viewAll"), live = addDays(-SHOWS_LIVE_DAYS), uid = authUser.uid;
        // P6: people who see everyone's lists get 3 months at a time
        const cut = all && earlier && showsOldFrom ? showsOldFrom : live, first = firstMonthSeen() && firstMonthSeen() + "-01";
        const from = (d => first > d ? first : d)(all ? addDays(-92, new Date(cut + "T00:00:00Z")) : ""), since = first ? [["showDate", ">=", first]] : [];
        // R4: members load their own older sign-outs and their shows' older shared lists.
        // v7.3.4: someone who may not see hidden months asks for the older months by name ("" = ordinary sign-outs), as the database wants it
        const cutM = cut.slice(0, 7), firstM = from ? from.slice(0, 7) : first ? first.slice(0, 7) : "2025-01";
        const older = []; for (let m = cutM; m >= firstM && older.length < 60; m = addMonths(m, -1)) if (!memberBlind(m)) older.push(m);
        const byMonth = async w => { const out = []; for (let i = 0; i < older.length; i += 30) out.push(...await store.getAll("shows", { where: [...w, ["month", "in", older.slice(i, i + 30)]] })); return out; };
        const fetch = limitedLists() && gearMonthsOn() ? async () => (all
            ? [...await store.getAll("shows", { where: [["month", "==", ""], ["showDate", ">=", from], ["showDate", "<", cut]] }), ...await byMonth([])]
            : [...await getBounded("shows", { where: [["createdByUid", "==", uid], ["month", "==", ""], ...since, ["showDate", "<", cut]] }, { where: [["createdByUid", "==", uid], ["month", "==", ""]] }), ...await byMonth([["createdByUid", "==", uid]]), ...await byMonth([["crewUids", "array-contains", uid]])]) : all ? () => store.getAll("shows", { where: [["showDate", ">=", from], ["showDate", "<", cut]] })
            : async () => [...await getBounded("shows", { where: [["createdByUid", "==", uid], ...since, ["showDate", "<", cut]] }, { where: [["createdByUid", "==", uid]] }),
                ...await store.getAll("shows", { where: [["crewUids", "array-contains", uid], ...since, ["showDate", "<", cut]] })];
        const r = await Bundles.cachedList(store, oldKey("shows" + (from ? ":" + from : "")), fetch, force);
        const got = r.rows.filter(s => !(s.showDate >= cut)), ids = new Set(got.map(s => s.id));
        showsOld = earlier ? [...showsOld.filter(s => !ids.has(s.id)), ...got] : got; showsOldAt = r.at; showsOldFrom = from;   // H8: the no-index fallback also brings recent ones (live lists have those)
        mergeShows();
    } catch (err) { toast(friendlyError(err), "err"); }
    showsOldLoading = false;
    renderShows();
}
// H8: a show this device saved is kept in step in the older-shows copy and its saved copy on the device, so that copy
// never shows it as it was before (a crew list older than 60 days that is still out lives only there).
function patchOldShow(id, patch) {
    const i = showsOld.findIndex(s => s.id === id);
    if (i < 0) return;
    showsOld = showsOld.map((s, k) => k === i ? { ...s, ...patch } : s);
    const at = showsOld[i].showDate, keyFrom = can("shows", "viewAll") ? showsOldFrom : "";
    if (!keyFrom || (at >= keyFrom && at < addDays(92, new Date(keyFrom + "T00:00:00Z")))) Bundles.putCachedList(store, oldKey("shows" + (keyFrom ? ":" + keyFrom : "")), showsOldAt, showsOld.filter(x => !keyFrom || (x.showDate >= keyFrom && x.showDate < addDays(92, new Date(keyFrom + "T00:00:00Z"))))).catch(() => {});
    mergeShows();
}
// Nothing older to load: the tick is off for them, or Settings lets them look back less far than the list already goes.
const mayLoadOlder = () => tabOn("shows") && (can("shows", "viewAll") || can("shows", "older")) && !(firstMonthSeen() && firstMonthSeen() + "-01" >= (showsOldFrom || addDays(-SHOWS_LIVE_DAYS)));
const olderShowsBar = () => !tabOn("shows") || (!showsOldAt && !mayLoadOlder()) ? "" : showsOldAt
    ? `<p class="muted small old-bar">Older shows ${showsOldFrom ? `since ${esc(fmtDate(showsOldFrom))} ` : ""}loaded ${esc(fmtDateTime(new Date(showsOldAt).toISOString()))}. <button type="button" class="link-btn" data-old-shows="refresh">Refresh</button>${showsOldFrom ? ` · <button type="button" class="btn btn-sm" data-old-shows="earlier" ${showsOldLoading ? "disabled" : ""}>${showsOldLoading ? "Loading…" : "Load earlier"}</button>` : ""}</p>`
    : `<p class="muted small old-bar">${showsOldLoading ? "Loading older shows…" : `Showing the last ${SHOWS_LIVE_DAYS} days and anything still signed out. <button type="button" class="btn btn-sm" data-old-shows="load">Load older shows</button>`}</p>`;

function renderShows() {
    const host = $("shows-container");
    if (!host || !profile) return;
    const q = lc($("show-search").value).trim();
    const st = $("show-status").value;
    const mineOnly = can("shows", "viewAll") && $("show-mine").checked;
    Pack.paint();
    const list = shows.filter(s =>
        (!q || lc(s.title).includes(q) || lc(s.venue).includes(q)) &&
        (st === "ALL" || (st === "missing" ? s.missingCount > 0 : s.status === st)) &&
        (!mineOnly || s.createdByUid === authUser.uid))
        .sort((a, b) => (a.status === "out" ? 0 : 1) - (b.status === "out" ? 0 : 1) || String(b.showDate || b.signedOutAt).localeCompare(String(a.showDate || a.signedOutAt)));
    if (!list.length) {
        host.innerHTML = `<div class="empty-state">${shows.length ? "No shows match your search." : "No show sign-outs yet. Use <b>+ New Show Sign-Out</b> to start one."}</div>` + olderShowsBar();
        return;
    }
    host.innerHTML = `<div class="show-list">${list.map(s => {
        const open = showOpen.has(s.id) || (q && list.length === 1);
        const total = (s.items || []).reduce((n, i) => n + (+i.qty || 0), 0);
        const status = s.status === "out" ? `<span class="st st-out">Signed out</span>`
            : s.missingCount ? `<span class="st st-missing">Signed in · ${num0(s.missingCount)} missing</span>` : `<span class="st st-in">Signed in</span>`;
        let body = "";
        if (open) {
            const signing = canSignIn(s), ticking = canTickShow(s), adding = canAddGear(s);
            const ticks = showTickSet(s);
            const crewNames = isJobShow(s) ? showCrewNames(s) : [];
            body = `<div class="show-body">${damagedHtml("shows", s)}
                <div class="show-items">${(s.items || []).map((it, i) => {
                    if (ticking) return `<label class="show-item ${ticks.has(i) ? "ok" : ""}"><input type="checkbox" data-show="${esc(s.id)}" data-i="${i}" ${ticks.has(i) ? "checked" : ""}>
                        <span>${esc(it.name)}</span><span class="qty">× ${esc(it.qty)}</span></label>`;
                    const ok = s.status === "in" ? !!it.accounted : signing && ticks.has(i) ? true : null;   // H14: the crew's ticks, read-only
                    return `<div class="show-item ${ok === true ? "ok" : ok === false ? "miss" : ""}"><span class="mark">${ok === true ? "✓" : ok === false ? "✗" : "•"}</span>
                        <span>${esc(it.name)}</span><span class="qty">× ${esc(it.qty)}${ok === false ? " · missing" : ""}</span></div>`;
                }).join("")}</div>
                ${isJobShow(s) ? `<p class="muted small show-shared">👥 Shared with the show's crew${crewNames.length ? `: ${esc(crewNames.join(", "))}` : ""}. ${can("shows", "shared") && can("shows", "sharedIn") ? "Anyone on it can add gear, tick items back in and sign it in." : ""}${signing && !ticking ? " You're no longer on this show's crew, so you can only sign it in." : ""}</p>` : ""}
                <div class="show-foot">
                    <span class="muted small">Signed out ${fmtDateTime(s.signedOutAt)} by ${esc(s.createdByName || s.createdBy)}${s.signedInAt ? ` · signed in ${fmtDateTime(s.signedInAt)} by ${esc(s.signedInBy)}` : ""}</span>
                    ${signing || ticking ? `
                        ${ticking ? `<button type="button" class="btn btn-sm btn-primary" data-pack="${esc(s.id)}">Pack down</button>` : ""}
                        ${adding ? `<button type="button" class="btn btn-sm" data-show-add="${esc(s.id)}">+ Add gear</button>` : ""}
                        ${ticking ? `<button type="button" class="btn btn-sm" data-show-all="${esc(s.id)}">Tick all</button>` : ""}
                        <span class="show-back">${ticks.size} of ${(s.items || []).length} back</span>${signing ? `<button type="button" class="btn btn-ok btn-sm" data-signin="${esc(s.id)}">Sign In</button>` : ""}` : ""}
                </div></div>`;
        }
        return `<div class="show-card">
            <button type="button" class="show-head" data-show-toggle="${esc(s.id)}" aria-expanded="${!!open}">
                <span class="chev ${open ? "open" : ""}">▶</span>
                <span><span class="show-title">${esc(s.title)}</span><br><span class="show-meta">${isJobShow(s) ? `<span class="shared-tag" title="Shared with the show's crew">👥 crew list</span> ` : ""}${fmtDate(s.showDate)}${s.venue ? ` · ${venueTag(s.venue)}` : ""} · ${esc(s.createdByName || s.createdBy)} · ${plural((s.items || []).length, "line")}, ${total} pcs${damagedLines(s).length ? " (not complete)" : ""}</span></span>
                <span class="right">${status}</span>
            </button>${body}</div>`;
    }).join("")}</div>` + olderShowsBar();
}

$("shows-container").addEventListener("click", async e => {
    const ob = e.target.closest("[data-old-shows]");
    if (ob) return loadOlderShows(ob.dataset.oldShows === "refresh", ob.dataset.oldShows === "earlier");
    const fix = e.target.closest("[data-fix-lines]");
    if (fix) return fixDamagedLines("shows", shows.find(s => s.id === fix.dataset.fixLines));
    const t = e.target.closest("[data-show-toggle]");
    if (t) { const id = t.dataset.showToggle; showOpen.has(id) ? showOpen.delete(id) : showOpen.add(id); return renderShows(); }
    const all = e.target.closest("[data-show-all]");
    if (all) {
        const s = shows.find(x => x.id === all.dataset.showAll);
        if (isJobShow(s)) return saveSharedTicks(s, Object.fromEntries((s.items || []).map((_, i) => [i, true])));
        showTicks[s.id] = new Set((s.items || []).map((_, i) => i)); keepOwnTicks(s); return renderShows();
    }
    const add = e.target.closest("[data-show-add]");
    if (add) return openNewShow({ addTo: shows.find(x => x.id === add.dataset.showAdd) });
    const si = e.target.closest("[data-signin]");
    if (si) signInShow(shows.find(x => x.id === si.dataset.signin));
});
$("shows-container").addEventListener("change", e => {
    const c = e.target.closest("[data-show]");
    if (!c) return;
    const s = shows.find(x => x.id === c.dataset.show);
    if (isJobShow(s)) return saveSharedTicks(s, { [c.dataset.i]: c.checked });
    const set = showTickSet(s);
    c.checked ? set.add(+c.dataset.i) : set.delete(+c.dataset.i);
    keepOwnTicks(s);
    renderShows();
});

// Shared list: a tick is saved for the whole crew. F6: it shows at once and goes back if the save fails.
// v7.1.1: only the ticked lines are saved, onto the list as it is in the database at that moment (read and written in one
// database transaction). When two people save in the same second the database lets one through and runs the other again on
// the new list, so both ticks stay. Ticks made while one of this person's saves is on its way go together in the next one.
const SIGNED_IN_MSG = "This list has already been signed in.";
const tickQueue = new Map();     // show id -> { waiting: { index: { on, name, qty } }, settles: [], running: promise | null }
// Lines are only ever added at the end, so a line keeps its place; its name is checked all the same.
const sameLine = (items, i, name) => items[i] && items[i].name === name ? i : items.findIndex(it => it.name === name);
function saveSharedTicks(s, wanted) {
    if (!s || !canTickShow(s)) return Promise.resolve();
    const shown = sharedFlags(s), lines = {};
    Object.keys(wanted).forEach(i => { if ((s.items || [])[i] && !!wanted[i] !== shown[i]) lines[i] = !!wanted[i]; });
    if (!Object.keys(lines).length) return Promise.resolve();
    const q = tickQueue.get(s.id) || { waiting: {}, settles: [], running: null };
    tickQueue.set(s.id, q);
    Object.keys(lines).forEach(i => { q.waiting[i] = { on: lines[i], name: s.items[i].name, qty: s.items[i].qty }; });
    q.settles.push(tickAtOnce(s, lines));
    // v7.3 (P8): it waits a moment, so ticks made one after another are one save. Leaving the page or the app sends them at once.
    clearTimeout(q.timer);
    if (!q.first) q.first = Date.now();
    const run = () => {
        clearTimeout(q.timer); q.timer = 0; q.first = 0;
        if (!q.running) q.running = (async () => {
            try { while (Object.keys(q.waiting).length) await sendTicks(s.id, q); } finally { q.running = null; }
        })();
        return q.running;
    };
    q.run = run;
    return new Promise(ok => {
        (q.ends = q.ends || []).push(ok);
        q.timer = setTimeout(() => run().then(() => q.ends.splice(0).forEach(f => f())), Math.max(0, Math.min(SHOW_TICK_WAIT, q.first + SHOW_TICK_MAX - Date.now())));
    });
}
const SHOW_TICK_WAIT = 700, SHOW_TICK_MAX = 2500;
// Ticks still waiting go out now (one show, or all of them). Answers once they are saved.
function flushShowTicks(id) {
    return Promise.all([...tickQueue.entries()].filter(([k, q]) => (!id || k === id) && (q.timer || q.running) && q.run)
        .map(([, q]) => q.run().then(() => (q.ends || []).splice(0).forEach(f => f()))));
}
document.addEventListener("visibilitychange", () => { if (document.hidden) flushShowTicks(); });
window.addEventListener("pagehide", () => { flushShowTicks(); });
async function sendTicks(id, q) {
    const lines = q.waiting, settles = q.settles;
    q.waiting = {}; q.settles = [];
    let items = null, changed = [];
    try {
        await commitOps([{ op: "read", reads: [["shows", id]], build: ([d]) => {
            items = null; changed = [];
            if (!d) throw new Error("This sign-out was deleted.");
            if (d.status !== "out") throw new Error(SIGNED_IN_MSG);
            const next = (d.items || []).map(it => ({ ...it }));
            let any = false;
            Object.keys(lines).forEach(i => {
                const l = lines[i], k = sameLine(next, +i, l.name);
                if (k < 0) return;
                if (l.on && +next[k].qty !== +l.qty) { changed.push(`${next[k].name} is now × ${next[k].qty}`); return; }   // more was added to it: not ticked unseen
                if (!!next[k].accounted !== l.on) { next[k].accounted = l.on; any = true; }
            });
            if (!any) return [];
            items = next;
            return [{ op: "update", col: "shows", id, data: { items, ...meta() } }];
        } }]);
        if (items) patchOldShow(id, { items });   // H8
        settles.forEach(f => f(!changed.length));
        if (changed.length) { toast(`Someone added more a moment ago: ${changed.join(", ")}. Count again, then tick it.`, "err", 8000); renderShows(); }
    } catch (er) { settles.forEach(f => f(false)); toast(friendlyError(er), "err"); renderShows(); }
}
$("show-mine").addEventListener("change", renderShows);

async function signInShow(s) {
    if (!s || !canSignIn(s)) return;
    if (damagedLines(s).length) return toast(damagedSay("list", "signed in"), "err", 8000);
    if (forOther(s) && !(await uiConfirm({ title: `Sign in “${s.title}”?`, confirmText: "Continue", message: `You are signing this in for ${s.createdByName || s.createdBy}'s show. Continue? Your name is recorded.` }))) return;
    if (isJobShow(s)) return signInShared(s);
    const ticks = showTickSet(s);
    await finishSignIn(s, (s.items || []).map((it, i) => ({ ...it, accounted: ticks.has(i) })));
}
// v7.1.1: a shared list is signed in from the list as it is stored now, not from the copy on this screen: ticks and gear
// the others just saved are in it. If it changes again between the question and the save, the question is asked again.
async function signInShared(s) {
    await flushShowTicks(s.id);      // this person's own ticks first
    try {
        for (;;) {
            const fresh = await store.getDoc("shows", s.id);
            if (!fresh) return toast("This sign-out was deleted.", "err");
            if (fresh.status !== "out") return toast(SIGNED_IN_MSG, "err");
            if (damagedLines(fresh).length) return toast(damagedSay("list", "signed in"), "err", 8000);
            if (await finishSignIn(fresh, (fresh.items || []).map(it => ({ ...it, accounted: !!it.accounted })), true) !== "changed") return;
            toast("The list changed a moment ago. Please check it again.");
        }
    } catch (er) { toast(friendlyError(er), "err"); }
}
const listKey = (items, own) => JSON.stringify((items || []).map(it => [it.name, +it.qty || 0, own ? 0 : !!it.accounted]));   // own: its ticks are only on this device
async function finishSignIn(s, items, shared) {
    const missing = items.filter(i => !i.accounted);
    if (missing.length) {
        const ok = await uiConfirm({ title: `Sign in with ${plural(missing.length, "missing item")}?`, danger: true, confirmText: "Sign in anyway",
            message: `These will be recorded as missing:\n${missing.map(m => `• ${m.qty} × ${m.name}`).join("\n")}` });
        if (!ok) return;
    }
    const done = { status: "in", items, signedInAt: nowIso(), signedInBy: myEmail(), missingCount: missing.length, history: [...(s.history || []), { status: "in", at: nowIso(), by: myEmail() }] };
    const save = { op: "update", col: "shows", id: s.id, data: { ...done, ...meta() } };
    try {
        await commitOps([
            { op: "read", reads: [["shows", s.id]], build: ([d]) => {
                if (!d) throw new Error("This sign-out was deleted.");
                if (d.status !== "out") throw new Error(SIGNED_IN_MSG);
                if (listKey(d.items, !shared) !== listKey(items, !shared)) throw Object.assign(new Error("The list changed a moment ago."), { listChanged: d.items || [] });
                return [save];
            } },
            makeLog(forOther(s) ? "Show signed in for someone else" : "Show signed in", { label: s.title }, [], (forOther(s) ? `Signed in for ${s.createdByName || s.createdBy}'s show. ` : "") + (missing.length ? `Missing: ${missing.map(m => `${m.qty}× ${m.name}`).join(", ")}` : "All items accounted for"), { ticketId: s.id })
        ]);
        patchOldShow(s.id, done);   // H8
        delete showTicks[s.id]; delete showTickLines[s.id]; dropOwnTicks(s.id);
        toast(missing.length ? `Signed in · ${plural(missing.length, "item")} recorded as missing` : "Signed in · everything accounted for");
    } catch (er) { if (er && er.listChanged) {
            if (shared) return "changed";
            patchOldShow(s.id, { items: er.listChanged });
            return toast("Gear was added to this list a moment ago, so nothing was saved. Check the list and press Sign In again.", "err", 8000);
        }
        toast(friendlyError(er), "err"); }
}

// v7.3: a word of warning beside a line that asks for more than there is: what the Asset Catalogue counts as Available, less
// what is on other lists still signed out (the lists this person can see). Never in the way: the list can still be saved.
const showsWith = (name, hereId) => shows.filter(s => s.status === "out").map(s => ({ title: s.id === hereId ? "" : s.title, n: (s.items || []).filter(i => lc(i.name) === lc(name) && !i.accounted).reduce((n, i) => n + (+i.qty || 0), 0) })).filter(x => x.n);
function gearShort(name, qty, stock, hereId) {
    const e = stock.get(lc(name));
    if (!e) return "";                      // not in the catalogue: tape, batteries and so on
    // Codex 14: what is on this list already counts too, and it is an estimate: a list only this person can't see isn't in it.
    const lists = showsWith(name, hereId);
    const out = lists.reduce((n, x) => n + x.n, 0);
    if (qty + out <= e.available) return "";
    return `About ${Math.max(0, e.available - out)} of ${e.total} free${out ? `, ${out} already out on ${lists.slice(0, 2).map(x => x.title ? `“${x.title}”` : "this list").join(" and ")}${lists.length > 2 ? ` and ${lists.length - 2} more` : ""}` : ""}`;
}
// opts.job: start the shared sign-out for a calendar job (title, date and venue filled in from it).
// opts.addTo: add gear to an existing shared sign-out.
function openNewShow(opts) {
    opts = opts || {};
    const job = opts.job, addTo = opts.addTo;
    if (addTo ? !canAddGear(addTo) : job ? !(isAdmin() || (onCrew(job) && can("shows", "shared"))) : !can("shows", "signOut")) return;
    // The pre-list the booker made is filled in already: the crew change what differs and save.
    const lines = job ? planRows(shownPlan(job)).map(r => ({ name: r.name, category: "", qty: r.qty })) : [];
    const head = addTo ? `<p class="muted">Adding to <b>${esc(addTo.title)}</b> · ${fmtDate(addTo.showDate)}${addTo.venue ? ` · ${esc(addTo.venue)}` : ""}. ${isJobShow(addTo) ? "Everyone on the show's crew sees the new lines." : ""}</p>`
        : `${job ? `<p class="muted small">Filled in from the calendar. This list is shared with everyone booked on the show.</p>` : ""}
            <div class="field"><label for="sh-title">Show / event title *</label><input type="text" id="sh-title" placeholder="e.g. Welcome Concert 2026" value="${job ? esc(job.title) : ""}" ${job ? "readonly" : "autofocus"}></div>
            <div class="form-grid">
                <div class="field"><label for="sh-date">Show date</label><input type="date" id="sh-date" value="${job ? esc(job.date) : today()}" ${job ? "readonly" : ""}></div>
                <div class="field"><label for="sh-venue">Venue *</label><input type="text" id="sh-venue" data-combo="venue" autocomplete="off" placeholder="Search or pick a venue" value="${job && job.venue ? esc(job.venue) : ""}"></div>
            </div>`;
    showModal({
        title: addTo ? "Add gear" : job ? "Sign out gear for this show" : "New show sign-out", body: `
        <form id="sh-form" class="form-stack" novalidate>
            ${head}
            <div class="field"><label for="sh-search">Add gear</label>
                <input type="text" id="sh-search" data-combo="equipment" autocomplete="off" placeholder="Type an item name, e.g. SM58, XLR, gaffer tape - then Enter">
                <span class="muted small">Pick from the catalogue. Not listed? Type its name and press Enter.</span><div data-fav-strip="gear"></div>${kitPickHtml()}</div>
            <div class="line-list" id="sh-lines"></div>
            <p id="sh-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">${addTo ? "Add to the list" : "Sign out gear"}</button></div>
        </form>`,
        onMount(root) {
            const search = root.querySelector("#sh-search");
            const err = m => { const p = root.querySelector("#sh-error"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
            let stock = new Map();
            const useStock = () => { if (!root.isConnected) return; stock = stockNotReady() ? new Map() : new Map(equipmentList().map(e => [lc(e.name), e])); renderLines(); Fav.paint("gear"); };
            const warnHtml = l => { const w = gearShort(l.name, l.qty, stock, addTo ? addTo.id : ""); return w ? `⚠ ${esc(w)}` : ""; };
            const renderLines = () => {
                root.querySelector("#sh-lines").innerHTML = lines.length ? lines.map((l, i) => `<div class="line-item">
                    <div class="name">${esc(l.name)}${l.category ? `<span>${esc(l.category)}</span>` : ""}<span class="warn-tag" data-short="${i}">${warnHtml(l)}</span></div>
                    <label class="muted small" for="sh-q-${i}">Qty</label><input type="number" id="sh-q-${i}" min="1" max="999" value="${l.qty}" data-qty="${i}">
                    <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove">✕</button></div>`).join("")
                    : `<div class="muted small sel-empty">No gear on the list yet.</div>`;
            };
            const addLine = (name, data) => {
                name = String(name || "").trim();
                if (!name) return;
                const ex = lines.find(l => lc(l.name) === lc(name));
                if (!ex && lines.length + (addTo ? (addTo.items || []).length : 0) >= MAX_LINES) return err(`A list holds up to ${MAX_LINES} lines.`);
                if (ex) ex.qty = lineQty(ex.qty + 1); else lines.push({ name, category: data ? data.category : "", qty: 1 });
                search.value = ""; err(""); renderLines();
            };
            // A kit's lines join the ones already there: the same item gets a higher number.
            bindKitPick(root, kit => {
                const had = lines.length; err("");
                kit.forEach(k => { const l = lines.find(x => lc(x.name) === lc(k.name)), n = l ? l.qty : 0; addLine(k.name, stock.get(lc(k.name))); const now = lines.find(x => lc(x.name) === lc(k.name)); if (now) now.qty = lineQty(n + k.qty); });
                renderLines(); if (lines.length < had + kit.length && lines.length + (addTo ? (addTo.items || []).length : 0) >= MAX_LINES) err(`A list holds up to ${MAX_LINES} lines, so part of the kit is not on it.`);
            }, () => lines);
            search.addEventListener("combo:pick", e => addLine(e.detail.value, e.detail.data));
            search.addEventListener("combo:commit", () => addLine(search.value));
            search.addEventListener("keydown", e => { if (e.key === "Enter" && search.value.trim() && !e.defaultPrevented) { e.preventDefault(); addLine(search.value); } });
            root.querySelector("#sh-lines").addEventListener("input", e => { const q = e.target.dataset.qty; if (q !== undefined) { lines[+q].qty = lineQty(e.target.value); root.querySelector(`[data-short="${q}"]`).innerHTML = warnHtml(lines[+q]); } });
            root.querySelector("#sh-lines").addEventListener("click", e => { const r = e.target.closest("[data-rm]"); if (r) { lines.splice(+r.dataset.rm, 1); renderLines(); } });
            onSubmit(root.querySelector("#sh-form"), async e => {
                e.preventDefault();
                if (search.value.trim()) addLine(search.value);
                if (addTo) return addGear(addTo, lines, err);
                const title = root.querySelector("#sh-title").value.trim();
                const venue = root.querySelector("#sh-venue").value.trim();
                if (!title) return err("Give the show a title.");
                if (!venue) return err("Choose the venue for this show.");
                if (!job && !can("shows", "venue") && !canBook() && savedVenues().length && !savedVenues().some(v => lc(v) === lc(venue))) return err("Pick a venue from the list. An Admin can add a new one.");
                if (!lines.length) return err("Add at least one item.");
                if (!job && await alreadySaved("shows")) { closeDynModal(); return toast(`"${title}" signed out`); }
                const id = job ? jobShowId(job) : formId("shows");
                let items = lines.map(l => ({ name: l.name, qty: l.qty, accounted: false })), joined = false;
                showOpen.add(id); // open the new list so it can be ticked off later
                try {
                    const data = {
                        title, titleLower: title.toLowerCase(), showDate: root.querySelector("#sh-date").value || today(), venue,
                        createdByUid: authUser.uid, createdBy: myEmail(), createdByName: myName(), signedOutAt: nowIso(), status: "out",
                        month: job ? job.month : "", items, missingCount: 0, history: [{ status: "out", at: nowIso(), by: myEmail() }],
                        ...(job ? { jobId: job.id, crewUids: (job.crewUids || []).slice() } : {}) };
                    await commitOps([
                        // B7: a show has one list. If someone on the crew started it while this window was open, this gear is added to theirs
                        // (before, it was replaced when an Admin saved second).
                        job ? { op: "read", reads: [["shows", id]], build: ([d]) => {
                            joined = !!d;
                            if (!d) return [{ op: "set", col: "shows", id, once: { col: "shows", id, hist: data.history[0].at, by: data.history[0].by, first: 1 }, data }];      // (known by its first history line: a lost answer never adds the gear a second time)
                            if (d.status !== "out") throw new Error(SIGNED_IN_MSG);
                            items = addLines(d.items, lines);
                            const { at, by } = data.history[0];
                            return [{ op: "update", col: "shows", id, once: { col: "shows", id, hist: at, by }, data: { items, history: [...(d.history || []), { status: "add", at, by }], ...meta() } }];
                        } } : { op: "set", col: "shows", id, data },
                        makeLog("Show signed out", { label: title }, [], `${venue} · ` + items.map(i => `${i.qty}× ${i.name}`).join(", "), { ticketId: id }),
                        ...(job ? [] : venueAddOps(venue))   // a job's combined venue text ("Studio 1-3") isn't a venue of its own
                    ]);
                    lines.slice().reverse().forEach(l => Fav.used("gear", lc(l.name), l.name));
                    closeDynModal();
                    renderShows();
                    toast(joined ? `Someone had already started this list, so your gear was added to it` : `"${title}" signed out`);
                    if (currentView !== "shows" && canOpenView("shows")) switchView("shows");
                } catch (er) { err(friendlyError(er)); }
            });
            renderLines(); useStock();
            needStock().then(useStock);
        }
    });
}

// Gear added onto a list as it is stored: the same item that isn't ticked back yet gets a higher number, anything else a new line.
function addLines(stored, lines) {
    const items = (stored || []).map(it => ({ ...it }));
    lines.forEach(l => {
        // v7.3.5: a line holds up to 999. What doesn't fit becomes a line of its own, so no piece disappears from the list.
        const ex = items.find(it => lc(it.name) === lc(l.name) && !it.accounted && (+it.qty || 0) + l.qty <= MAX_QTY);
        if (ex) ex.qty = (+ex.qty || 0) + l.qty; else items.push({ name: l.name, qty: l.qty, accounted: false });
    });
    if (items.length > MAX_LINES && items.length > (stored || []).length) throw new Error(`A list holds up to ${MAX_LINES} lines, and this would make ${items.length}. Nothing was saved.`);
    return items;
}
async function addGear(s, lines, err) {
    if (!lines.length) return err("Add at least one item.");
    // v7.1.1: added onto the list as it is stored at that moment (one database transaction), so a tick or a line someone else saves at the same time stays
    // v7.3.5: the list's own history keeps one entry per addition, by which a save without an answer is recognised (never added twice)
    let items = null;
    const at = nowIso(), by = myEmail();
    try {
        await commitOps([
            { op: "read", key: lines.map(l => [l.name, l.qty]), reads: [["shows", s.id]], build: ([d]) => {
                if (!d) throw new Error("This sign-out was deleted.");
                if (d.status !== "out") throw new Error(SIGNED_IN_MSG);
                items = addLines(d.items, lines);
                return [{ op: "update", col: "shows", id: s.id, once: { col: "shows", id: s.id, hist: at, by }, data: { items, history: [...(d.history || []), { status: "add", at, by }], ...meta() } }];
            } },
            makeLog(forOther(s) ? "Gear added to someone else's show" : "Show gear added", { label: s.title }, [], (forOther(s) ? `Added to ${s.createdByName || s.createdBy}'s show. ` : "") + lines.map(l => `${l.qty}× ${l.name}`).join(", "), { ticketId: s.id })
        ]);
        if (items) patchOldShow(s.id, { items });   // H8
        lines.slice().reverse().forEach(l => Fav.used("gear", lc(l.name), l.name));
        closeDynModal();
        toast(`Added ${plural(lines.length, "line")} to "${s.title}"`);
    } catch (er) { err(friendlyError(er)); }
}

// "Sign out gear" for a calendar job: open the crew's shared list, or start it if nobody has yet (1 read).
async function openJobGear(j) {
    if (!j) return;
    const id = jobShowId(j);
    let s = jobShowOf(j);
    if (!s) {
        try { s = await store.getDoc("shows", id); }
        catch (er) {
            // It exists but I was added to the crew after it was started: bring its crew list in line with the job, then read it.
            try { await commitOps([{ op: "update", col: "shows", id, data: { crewUids: listCrew(j.month, j.crewUids), ...meta() } }]); s = await store.getDoc("shows", id); }
            catch (er2) { return toast(friendlyError(er2), "err"); }
        }
    }
    if (!s && !monthPublished(j.month)) return toast(`${monthTitle(j.month)} is still hidden. Its gear lists can be started once an Admin publishes the month.`, "err");
    if (!s) return openNewShow({ job: j });
    const same = (a, b) => [...(a || [])].sort().join() === [...(b || [])].sort().join();
    if (!same(s.crewUids, listCrew(j.month, j.crewUids)) && s.status === "out" && (isAdmin() || onCrew(j)))
        commitOps([{ op: "update", col: "shows", id, data: { crewUids: listCrew(j.month, j.crewUids), ...meta() } }]).catch(() => {});
    if (!shows.some(x => x.id === id)) shows = [...shows, s];
    showOpen.add(id);
    $("show-search").value = ""; $("show-status").value = "ALL"; if ($("show-mine")) $("show-mine").checked = false;
    if (canOpenView("shows")) switchView("shows"); else toast("Ask an Admin for the Show Sign-Out tab to see the list.", "err");
}
// Bookers: keep a job's shared list in step when its crew changes (added to the same save).
// While a month is hidden its shows' gear lists carry no crew, so members can't read them (the database checks this too).
const listCrew = (month, uids) => monthPublished(month) ? (uids || []).slice() : [];
function jobShowCrewOps(jobId, crewUids) {
    const s = shows.find(x => x.id === "job_" + jobId);
    return s && s.status === "out" ? [{ op: "update", col: "shows", id: s.id, data: { crewUids: listCrew(String(s.showDate || "").slice(0, 7), crewUids), ...meta() } }] : [];
}

// ---------- Show venues (shared list in settings/venues; new venues typed at sign-out are added) ----------
const venueList = () => {
    const saved = (settings.venues && settings.venues.list) || [];
    return uniq(saved.length ? saved : shows.map(s => s.venue).filter(Boolean)).sort((a, b) => a.localeCompare(b));
};
function venueAddOps(venue) {
    const list = (settings.venues && settings.venues.list) || [];
    if (!venue || list.some(v => lc(v) === lc(venue))) return [];
    return venuesAddOps([venue]);
}
// Several venues at once (v5.4): one write, so the list isn't overwritten by each venue's own op.
function venuesAddOps(venues) {
    const list = (settings.venues && settings.venues.list) || [];
    const add = uniq(venues || []).filter(v => !list.some(x => lc(x) === lc(v)));
    if (!add.length) return [];
    // Codex 44: added inside the save onto the list as it is stored (1 read), so a venue or colour someone else added a moment ago stays
    return [{ op: "read", reads: [["settings", "venues"]], build: ([d]) => {
        const cur = (d && d.list) || [], colors = (d && d.colors) || {}, fresh = add.filter(v => !cur.some(x => lc(x) === lc(v)));
        return fresh.length ? [{ op: "merge", col: "settings", id: "venues", data: { list: [...cur, ...fresh], colors: Object.fromEntries(fresh.filter(v => !colors[v]).map(v => [v, venueColor(v)])) } }] : [];
    } }];
}
Combo.register("venue", () => {
    const used = countBy(shows, s => s.venue);
    return venueList().map(v => ({ value: v, sub: used[v] ? plural(used[v], "show") : "" }));
});
