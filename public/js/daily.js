// =====================================================================
// Daily workflow helpers (v7.3): find replacement crew, pack-down mode, mark several days at once, fault tags, continue an
// inventory check, today's handovers, compare matching models, copy my show details, frequently used.
// They work with what the page already loaded and with this device's own memory: no extra database reads or writes.
// =====================================================================
const dayStore = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } },
    set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked: it lasts until the page closes */ } },
    key: name => `sb_${name}_${authUser ? authUser.uid : ""}`,
    // Someone else signed in on this device: what was kept here for others goes. Pack-down ticks and check places are work in progress
    // (X7.1), so they stay for their own person; favourites and venue memory go.
    keepOnly(uid) {
        try { Object.keys(localStorage).filter(k => /^sb_(fav|venue)_/.test(k) && !k.endsWith("_" + uid)).forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
    }
};

// ---------- 1. Find replacement crew (My Availability › Shows & manpower) ----------
// How much of a show someone's free hours cover: "all", "part" or "" (free that day, but not then).
function freeCover(win, j) {
    if (!win || !j.start || !outsideHours(win, j)) return "all";
    const [a, b] = spanOf(...win.split("-")), [c, d] = spanOf(j.start, j.end || j.start);
    return a < d && c < b ? "part" : "";
}
// people = roster rows. Returns { whole, part, other, notThen, unfilled }: never anyone already on a show that day.
function crewFor(j, role, people) {
    const day = jobDay(j), out = { whole: [], part: [], other: [], notThen: 0, unfilled: 0 };
    people.forEach(r => {
        if (r.off) return;
        const st = dayState(r.doc, day), on = jobsOfPerson(r.uid, j.date).filter(x => ["S", "C"].includes(crewStatus(x, r.uid)));
        if (on.some(x => x.id === j.id || x.kind === "show")) return;
        const booked = st === "S" || st === "C";
        if (booked && !on.length) return;                       // booked for something with no details yet
        if (!booked && st !== "A") { if (!monthFilled(r.doc) && !availOptional(r.uid)) out.unfilled++; return; }
        const win = dayTimes(r.doc, day), cover = freeCover(win, j);
        if (!cover) { out.notThen++; return; }
        const p = { uid: r.uid, name: r.name, casualId: r.casualId || "", roles: r.roles || [], win, cover, calls: on, withdrew: !!r.doc && (r.doc.withdrawn || []).includes(day) && (j.crewUids || []).includes(r.uid) };
        (p.roles.some(x => lc(x) === lc(role)) ? (cover === "all" ? out.whole : out.part) : out.other).push(p);
    });
    return out;
}
const findCrewHtml = j => {
    if (!mayBookNow(j.month) || j.date < today() || !monthJobsReady(j.month)) return "";
    const short = manpowerFill(j).filter(f => f.need > f.have);
    return short.length ? `<div class="job-find">${short.map(f => `<button type="button" class="btn btn-sm" data-find-crew="${esc(j.id)}" data-role="${esc(f.role)}">${esc(f.role)} ${num0(f.have)}/${num0(f.need)} · Find ${f.need - f.have} crew</button>`).join("")}</div>` : "";
};
function openCrewFinder(jobId, role) {
    const j = monthJobs.find(x => x.id === jobId);
    if (!j || !mayBookNow(j.month)) return;
    const f = crewFor(j, role, rosterPeople().sort(rosterCmp));
    const rows = (list, title, hint) => `<section class="find-sec"><h4>${esc(title)} <span class="count">${list.length}</span></h4>${list.length ? `<ul class="find-list">${list.map(p => `<li>
        <button type="button" class="find-row" data-find-pick="${esc(p.uid)}" data-find-text="${esc(lc(`${p.name} ${p.casualId} ${p.roles.join(" ")}`))}">
            <span><b>${esc(p.name)}</b> <span class="u-sub mono">${esc(p.casualId)}</span></span>
            <span class="find-tags">${p.roles.map(r => `<span class="role-pill">${esc(r)}</span>`).join("")}<span class="muted small">Free ${esc(fmtWindow(p.win))}</span>
                ${p.withdrew ? `<span class="warn-tag">Withdrew from this ${j.kind === "show" ? "show" : "call"}</span>` : ""}
                ${p.calls.map(c => `<span class="warn-tag">Maintenance call ${esc(fmtRange(c))}</span>`).join("")}</span></button></li>`).join("")}</ul>` : `<p class="muted small">${hint}</p>`}</section>`;
    showModal({
        title: `Find ${esc(role)} for ${esc(j.title)}`, body: `
        <p class="muted small">${esc(fmtDay(j.month, jobDay(j)))}${j.start ? " · " + esc(fmtRange(j)) : ""}${j.venue ? " · " + esc(j.venue) : ""}. Anyone already on a show that day is left out.</p>
        <div id="find-lists">
            <input type="search" class="filter-input" id="find-search" placeholder="Search name or Casual ID" aria-label="Search name or Casual ID">
            ${rows(f.whole, `${role}, free for the whole call`, "Nobody with this role is free for all of it.")}
            ${rows(f.part, `${role}, free for part of it`, "Nobody.")}
            ${rows(f.other, "Other crew who are free", "Nobody.")}
            <p class="muted small">${[f.notThen ? `${plural(f.notThen, "person")} free that day, but not during these hours.` : "", f.unfilled ? `${plural(f.unfilled, "person")} ${f.unfilled === 1 ? "hasn't" : "haven't"} filled in ${monthTitle(j.month)}, so they are not listed.` : "", `The role comes from the role ticks in the Team roster.`].filter(Boolean).join(" ")}</p>
        </div>
        <div id="find-confirm" class="hidden"></div>`,
        onMount(root) {
            const lists = root.querySelector("#find-lists"), box = root.querySelector("#find-confirm");
            root.querySelector("#find-search").addEventListener("input", e => { const q = lc(e.target.value).trim(); root.querySelectorAll("[data-find-text]").forEach(b => b.closest("li").classList.toggle("hidden", !!q && !b.dataset.findText.includes(q))); });
            const back = () => { box.classList.add("hidden"); lists.classList.remove("hidden"); };
            root.addEventListener("click", async e => {
                if (e.target.closest("[data-find-back]")) return back();
                const pick = e.target.closest("[data-find-pick]");
                if (pick) {
                    const p = [...f.whole, ...f.part, ...f.other].find(x => x.uid === pick.dataset.findPick);
                    const st = !mayConfirm() ? "S" : j.kind === "show" ? showStatusOf(j) : j.showSt === "C" ? "C" : "S";
                    const notes = [p.cover === "part" ? `Free ${fmtWindow(p.win)}, but this runs ${fmtRange(j)}.` : "", p.withdrew ? "They withdrew from this one before." : "", ...p.calls.map(c => `On ${c.title} (maintenance call) ${fmtRange(c)} that day.`),
                        p.roles.some(x => lc(x) === lc(role)) ? "" : `${role} is not ticked for them in the Team roster.`].filter(Boolean);
                    box.innerHTML = `<dl class="kv"><dt>Person</dt><dd><b>${esc(p.name)}</b> ${esc(p.casualId)}</dd><dt>Role</dt><dd>${esc(role)}</dd><dt>Date</dt><dd>${esc(fmtDay(j.month, jobDay(j)))} ${esc(fmtRange(j))}</dd><dt>Booked as</dt><dd>${st === "C" ? "Confirmed" : "Soft booked"}</dd></dl>
                        ${notes.map(n => `<p class="warn-text small">⚠ ${esc(n)}</p>`).join("")}
                        <div class="form-actions"><button type="button" class="btn btn-ghost" data-find-back>Back</button><button type="button" class="btn btn-primary" data-find-book="${esc(p.uid)}">${notes.length ? "Book anyway" : `Book ${esc(p.name)}`}</button></div>`;
                    lists.classList.add("hidden"); box.classList.remove("hidden");
                    return box.querySelector("[data-find-book]").focus();
                }
                const bk = e.target.closest("[data-find-book]");
                if (!bk) return;
                bk.disabled = true;
                const cur = monthJobs.find(x => x.id === jobId);       // as it is now, not as it was when this opened
                if (!cur) { closeDynModal(); return toast(SHOW_GONE, "err"); }
                const fill = manpowerFill(cur).find(x => lc(x.role) === lc(role));
                if (fill && fill.have >= fill.need) { closeDynModal(); return toast(`${role} was filled by someone else a moment ago.`, "err"); }
                try { if (await addPersonToJob(cur, bk.dataset.findBook, role) === true) return closeDynModal(); } finally { if (bk.isConnected) bk.disabled = false; }
            });
        }
    });
}

// ---------- 3. Mark several days at once (My Availability) ----------
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekdayOf = (m, day) => new Date(`${m}-${day}T00:00:00Z`).getUTCDay();
// What the choice would do to month m. days = the picked days for "dates"; win = hours ("" = all day).
// Returns { add: [[day, win]], change: [[day, win]], keep: [days], booked: [days], left: [days of m nobody could copy], lost: [days of last month with no day to go to] }: booked and past days are never touched, and in a
// hidden month booked days are not named (doc then holds only the person's own free days, or memberDayState hides them).
function multiDayPlan(m, doc, prev, kind, opts) {
    const o = opts || {}, want = new Map(), n = daysInMonth(m), left = [], lost = [];
    for (let i = 1; i <= n; i++) {
        const day = dd(i), w = weekdayOf(m, day);
        if (kind === "weekend" && (w === 0 || w === 6)) want.set(day, o.win || "");
        else if (kind === "evening" && w >= 1 && w <= 5) want.set(day, "18:00-23:59");
        else if (kind === "dates" && (o.days || []).includes(day)) want.set(day, o.win || "");
    }
    if (kind === "last" && prev) {
        // first Saturday to first Saturday, and so on
        const nth = day => `${Math.ceil(+day / 7)}`, pm = prev.month, was = new Map();
        const visible = d => { const s = memberDayState(prev, d, pm); return s === "A" || ((s === "S" || s === "C") && (ownDays(prev).includes(d) || !prev.own)); };
        for (let i = 1; i <= daysInMonth(pm); i++) { const d = dd(i); if (visible(d)) was.set(`${weekdayOf(pm, d)}:${nth(d)}`, dayTimes(prev, d)); }
        for (let i = 1; i <= n; i++) { const d = dd(i), k = `${weekdayOf(m, d)}:${nth(d)}`; if (was.has(k)) want.set(d, was.get(k)); }
        // a fifth Saturday has no partner in a month with four: these days are named, so nobody thinks they were copied
        const fifths = month => new Set(Array.from({ length: daysInMonth(month) - 28 }, (_, i) => weekdayOf(month, dd(29 + i)))), had = fifths(pm);
        for (let i = 29; i <= n; i++) { const w = weekdayOf(m, dd(i)); if (!had.has(w) && was.has(`${w}:4`)) left.push(dd(i)); }
        const has = fifths(m);       // and the other way round: last month's fifth Saturday has no day to go to
        for (let i = 29; i <= daysInMonth(pm); i++) { const w = weekdayOf(pm, dd(i)); if (!has.has(w) && was.has(`${w}:5`)) lost.push(dd(i)); }
    }
    const plan = { add: [], change: [], keep: [], booked: [], left: [], lost };
    want.forEach((win, day) => {
        if (isPastDay(m, day)) return;
        const st = memberDayState(doc, day, m);
        if (st === "S" || st === "C") return plan.booked.push(day);
        if (st !== "A") return plan.add.push([day, win]);
        if (o.replace && dayTimes(doc, day) !== win && !["S", "C"].includes(dayState(doc, day))) return plan.change.push([day, win]);
        plan.keep.push(day);
    });
    plan.left = left.filter(d => !isPastDay(m, d) && memberDayState(doc, d, m) === "");
    return plan;
}
function openMultiDays() {
    const m = availMonth, doc = myAvailDoc(m), n = daysInMonth(m), pm = addMonths(m, -1), prev = myAvailDoc(pm);
    if (!myMonthReady()) return;
    const picked = new Set();
    let kind = "weekend", all = true;
    const opt = (v, t, s) => `<label class="hp-opt"><input type="radio" name="md" value="${v}" ${v === "last" && !prev ? "disabled" : ""}><span><b>${t}</b>${s ? `<span class="muted small">${s}</span>` : ""}</span></label>`;
    const first = (weekdayOf(m, "01") + 6) % 7;
    showModal({
        title: `Select days in ${esc(monthTitle(m))}`, body: `<form id="md-form" class="form-stack" novalidate>
            <div class="hp-opts" role="radiogroup" aria-label="Which days">
                ${opt("weekend", "Every Sat & Sun")}${opt("evening", "Every weekday after 6 pm", "1800 to midnight")}${opt("dates", "Selected dates")}
                ${opt("last", "Same hours as last month", prev ? `First Saturday to first Saturday, and so on, from ${esc(monthTitle(pm))}` : `${esc(monthTitle(pm))} isn't here to copy from`)}</div>
            <div id="md-cal" class="md-cal hidden" role="group" aria-label="Pick dates">${["M", "T", "W", "T", "F", "S", "S"].map(x => `<span>${x}</span>`).join("")}${"<i></i>".repeat(first)}${Array.from({ length: n }, (_, i) => { const d = dd(i + 1), off = isPastDay(m, d); return `<button type="button" data-md="${d}" aria-pressed="false" ${off ? "disabled" : ""}>${i + 1}</button>`; }).join("")}</div>
            <div id="md-hours" class="md-hours"><label class="check-inline"><input type="checkbox" id="md-all" checked> All day</label>
                <span class="hp-times hidden" id="md-times"><input type="text" id="md-from" data-combo="jobTime" placeholder="From e.g. 1400" autocomplete="off" aria-label="From"><span>to</span><input type="text" id="md-to" data-combo="jobTime" placeholder="To e.g. 2300" autocomplete="off" aria-label="Until"></span></div>
            <label class="check-inline"><input type="checkbox" id="md-replace"> Replace hours I already marked</label>
            <div id="md-preview" class="md-preview" role="status"></div>
            <p id="md-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary" id="md-save">Save</button></div></form>`,
        onMount(root) {
            const $r = q => root.querySelector(q);
            const err = t => { $r("#md-error").textContent = t || ""; $r("#md-error").classList.toggle("hidden", !t); };
            const hours = () => {
                if (all || kind === "evening" || kind === "last") return { win: "" };
                const a = parseTime($r("#md-from").value); let b = parseTime($r("#md-to").value);
                if (b === "00:00") b = "23:59";
                return !a ? { bad: "Enter the time you're free from (e.g. 1400)." } : !b ? { bad: "Enter the time you're free until (e.g. 2300, or 0000 for midnight)." } : b <= a ? { bad: "The end time must be after the start time." } : { win: `${a}-${b}` };
            };
            const plan = win => multiDayPlan(m, doc, prev, kind, { days: [...picked], win, replace: $r("#md-replace").checked });
            const paint = () => {
                root.querySelectorAll("[name=md]").forEach(i => { i.checked = i.value === kind; i.closest(".hp-opt").classList.toggle("on", i.checked); });
                $r("#md-cal").classList.toggle("hidden", kind !== "dates");
                $r("#md-hours").classList.toggle("hidden", kind === "evening" || kind === "last");
                $r("#md-times").classList.toggle("hidden", all);
                const h = hours(), p = plan(h.win || ""), names = l => l.map(x => { const [d, w] = Array.isArray(x) ? x : [x]; return `${WEEKDAYS[weekdayOf(m, d)]} ${+d}${w ? ` (${fmtWindow(w)})` : ""}`; }).join(", ");
                $r("#md-preview").innerHTML = [p.add.length ? `<p><b>Will be added (${p.add.length}):</b> ${esc(names(p.add))}</p>` : `<p class="muted">Nothing to add yet.</p>`,
                    p.change.length ? `<p><b>New hours (${p.change.length}):</b> ${esc(names(p.change))}</p>` : "", p.keep.length ? `<p class="muted">Already marked, stay as they are: ${esc(names(p.keep))}</p>` : "",
                    p.booked.length ? `<p class="muted">Booked, not touched: ${esc(names(p.booked))}</p>` : "",
                    p.left.length ? `<p><b>Not copied (last month had only four):</b> ${esc(names(p.left))}. Mark ${p.left.length === 1 ? "it" : "them"} yourself if you are free.</p>` : "",
                    p.lost.length ? `<p><b>Not copied (this month has only four):</b> ${esc(p.lost.map(d => `${WEEKDAYS[weekdayOf(pm, d)]} ${+d} ${monthTitle(pm).slice(0, 3)}`).join(", "))}.</p>` : ""].join("");
                $r("#md-save").disabled = !p.add.length && !p.change.length;
                $r("#md-save").textContent = p.add.length + p.change.length ? `Save ${plural(p.add.length + p.change.length, "day")}` : "Save";
                err("");
            };
            root.addEventListener("change", e => { if (e.target.name === "md") kind = e.target.value; if (e.target.id === "md-all") all = e.target.checked; paint(); });
            ["#md-from", "#md-to"].forEach(q => $r(q).addEventListener("input", paint));
            $r("#md-cal").addEventListener("click", e => { const b = e.target.closest("[data-md]"); if (!b) return; const d = b.dataset.md; picked.has(d) ? picked.delete(d) : picked.add(d); b.setAttribute("aria-pressed", String(picked.has(d))); paint(); });
            onSubmit($r("#md-form"), async e => {
                e.preventDefault();
                const h = hours(); if (h.bad) return err(h.bad);
                const p = plan(h.win), set = [...p.add, ...p.change];
                if (!set.length) return err("Pick at least one day.");
                const times = { ...((doc && doc.times) || {}) };
                set.forEach(([d, w]) => { if (w) times[d] = w; else delete times[d]; });
                if (await saveMine(m, { avail: uniq([...((doc && doc.avail) || []), ...p.add.map(x => x[0])]).sort(), times }, [], doc || null)) { closeDynModal(); toast(`${plural(set.length, "day")} saved in ${monthTitle(m)}`); }
            });
            paint();
        }
    });
}

// ---------- 2. Pack-down mode (Show Sign-Out) ----------
// A full-screen list for the end of the night. A line counts as back only once its tick is saved (a shared crew list) or kept on this
// device (a list of one's own, until Sign In).
const Pack = (() => {
    const HOLD_MS = 5000;                 // a ticked line stays in place this long, with Undo
    let id = "", hideDone = false, at = new Map(), failed = new Set(), timer = 0, opener = null;
    const box = () => $("packdown");
    const show = () => shows.find(s => s.id === id);
    const waiting = (s, i) => { const m = showTickOpt.get(s.id), o = m && m.get(i); return !!o && o.on && !o.done; };
    // Each line as this screen shows it. back = really back; saving / failed = ticked here, not in the database.
    function lines(s) {
        const on = showTickSet(s);
        return (s.items || []).map((it, i) => ({ i, name: it.name, qty: +it.qty || 0, on: on.has(i), saving: isJobShow(s) && waiting(s, i), failed: failed.has(i) && !on.has(i), held: Date.now() - (at.get(i) || 0) < HOLD_MS }))
            .map(l => ({ ...l, back: l.on && !l.saving }));
    }
    const left = ls => { const n = ls.filter(l => !l.back); return { lines: n.length, pieces: n.reduce((t, l) => t + l.qty, 0) }; };
    function rowHtml(l) {
        const note = l.failed ? `<span class="pd-note bad">Not saved yet. Tap to try again.</span>` : l.saving ? `<span class="pd-note">Not saved yet…</span>` : l.on && l.held ? `<span class="pd-undo">Undo</span>` : "";
        return `<button type="button" class="pd-row ${l.back ? "back" : ""} ${l.failed || l.saving ? "wait" : ""}" data-pd="${l.i}" aria-pressed="${l.on}"><span class="pd-box" aria-hidden="true">${l.on ? "✓" : ""}</span><span class="pd-name">${esc(l.name)}${note}</span><span class="pd-qty">× ${num0(l.qty)}</span></button>`;
    }
    function paint() {
        const el = box(), s = show();
        if (!el || !id) return;
        if (!s || s.status !== "out" || !canTickShow(s)) return close();
        const ls = lines(s), top = ls.filter(l => !l.back || l.held), done = ls.filter(l => l.back && !l.held), n = left(ls);
        el.querySelector("#pd-title").textContent = s.title;
        el.querySelector("#pd-count").textContent = n.lines ? `${plural(n.lines, "line")} left · ${plural(n.pieces, "piece")} left` : "Everything is back ✓";
        el.querySelector("#pd-count").classList.toggle("done", !n.lines);
        const list = el.querySelector("#pd-list"), focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.pd : undefined;
        list.innerHTML = `${top.map(rowHtml).join("")}${done.length ? hideDone ? `<p class="muted small pd-hid">${plural(done.length, "finished line")} hidden</p>` : `<h3 class="pd-h">Back (${done.length})</h3>${done.map(rowHtml).join("")}` : ""}`;
        if (focus !== undefined) { const b = list.querySelector(`[data-pd="${focus}"]`); if (b) b.focus({ preventScroll: true }); }
        clearTimeout(timer);
        const next = ls.filter(l => l.on && l.held).map(l => at.get(l.i) + HOLD_MS - Date.now());
        if (next.length) timer = setTimeout(paint, Math.max(50, Math.min(...next) + 20));
    }
    function open(showId) {
        const s = shows.find(x => x.id === showId);
        if (!s || !canTickShow(s)) return;
        close(); id = showId; at = new Map(); failed = new Set(); hideDone = false; opener = document.activeElement;
        const el = document.createElement("div");
        el.id = "packdown"; el.className = "packdown"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-labelledby", "pd-title");
        el.innerHTML = `<div class="pd-head"><div><span class="u-sub">Pack down</span><h2 id="pd-title"></h2></div><button type="button" class="icon-btn" data-pd-close aria-label="Close pack down">✕</button></div>
            <div class="pd-bar"><b id="pd-count" role="status"></b><label class="check-inline"><input type="checkbox" id="pd-hide"> Hide finished lines</label></div>
            <div class="pd-list" id="pd-list"></div>
            <div class="pd-foot"><button type="button" class="btn" data-pd-close>Close</button><button type="button" class="btn btn-ok" data-pd-signin>Sign In</button></div>`;
        document.body.appendChild(el); document.body.classList.add("pd-on");
        el.addEventListener("change", e => { if (e.target.id === "pd-hide") { hideDone = e.target.checked; paint(); } });
        el.addEventListener("click", e => {
            if (e.target.closest("[data-pd-close]")) return close(true);
            if (e.target.closest("[data-pd-signin]")) return signInShow(show());
            const b = e.target.closest("[data-pd]"); if (b) tick(+b.dataset.pd);
        });
        paint(); el.querySelector("[data-pd-close]").focus();
    }
    async function tick(i) {
        const s = show(), sid = id;
        if (!s) return;
        const l = lines(s)[i], on = !l.on;
        failed.delete(i); on ? at.set(i, Date.now()) : at.delete(i);
        if (!isJobShow(s)) { const set = showTickSet(s); on ? set.add(i) : set.delete(i); keepOwnTicks(s); renderShows(); return paint(); }
        const p = saveSharedTicks(s, { [i]: on });
        paint();
        await p;
        // The save came back: if the list still doesn't have it, it was refused or the signal went.
        const now = show();
        if (id !== sid || !now) return;
        if (on && !showTickSet(now).has(i)) { failed.add(i); at.delete(i); }
        paint();
    }
    function close(back) {
        clearTimeout(timer); id = "";
        const el = box(); if (el) el.remove();
        document.body.classList.remove("pd-on");
        if (back && opener && opener.isConnected) opener.focus();
        opener = null;
    }
    return { open, close, paint, isOpen: () => !!id, lines, left };
})();
// A list of one's own keeps its ticks on this device, so a reload or an automatic sign-out doesn't lose them. The item's name and number go with
// each tick: a line that is not the same any more is not ticked.
function keepOwnTicks(s) {
    if (isJobShow(s) || !authUser) return;
    const k = dayStore.key("pack"), all = dayStore.get(k) || {}, on = [...showTickSet(s)].filter(i => (s.items || [])[i]).map(i => [i, s.items[i].name, +s.items[i].qty || 0]);
    delete all[s.id];
    if (on.length) all[s.id] = on;
    const ids = Object.keys(all);
    ids.slice(0, Math.max(0, ids.length - 20)).forEach(x => delete all[x]);
    dayStore.set(k, Object.keys(all).length ? all : null);
}
const ownTicksOf = s => new Set((((authUser && dayStore.get(dayStore.key("pack"))) || {})[s.id] || []).filter(([i, name, qty]) => (s.items || [])[i] && s.items[i].name === name && (+s.items[i].qty || 0) === qty).map(x => x[0]));
function dropOwnTicks(showId) { const k = dayStore.key("pack"), all = dayStore.get(k); if (all && all[showId]) { delete all[showId]; dayStore.set(k, Object.keys(all).length ? all : null); } }

// ---------- 4. Fault tags (Faults & Repairs › Log Maintenance) ----------
const FAULT_TAGS = ["No audio", "Distortion", "RF dropouts", "Battery contact", "Intermittent signal", "Broken connector", "Loose connection", "Damaged insulation", "Cannot power on", "Overheating", "Display faulty", "Channel faulty"];
const faultTagsHtml = () => `<div class="fault-tags" id="lm-tags" role="group" aria-label="What is wrong">${FAULT_TAGS.map(t => `<button type="button" class="tag-btn" data-fault-tag="${esc(t)}" aria-pressed="false">${esc(t)}</button>`).join("")}</div>`;
// Saved as ordinary words, so search and the backup Sheet keep working: "RF dropouts, Battery contact. Only on channel 3."
const faultText = (tags, note) => [FAULT_TAGS.filter(t => tags.includes(t)).join(", "), String(note || "").trim()].filter(Boolean).join(". ");
function bindFaultTags(root) {
    const box = root.querySelector("#lm-tags"), type = root.querySelector("#lm-type"), label = root.querySelector('label[for="lm-desc"]');
    const isFault = () => type.value === "Fault";
    const paint = () => { box.classList.toggle("hidden", !isFault()); label.textContent = isFault() ? "Note (optional if a button above is pressed)" : "Log entry *"; };
    box.addEventListener("click", e => { const b = e.target.closest("[data-fault-tag]"); if (b) { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); const m = b.closest(".modal-backdrop"); if (m) m.dataset.typed = "1"; } });
    type.addEventListener("change", paint); paint();
    return { isFault, text: note => faultText(isFault() ? [...box.querySelectorAll('[aria-pressed="true"]')].map(b => b.dataset.faultTag) : [], note) };
}

// ---------- 5. Continue an inventory check ----------
// The last place is remembered on this device, per person and round. A "rack" is one item location.
const checkPlace = r => ((dayStore.get(dayStore.key("chk")) || {})[r.id]) || null;
function keepCheckPlace(place) {
    const r = curRound();
    if (!r || !authUser) return;
    const k = dayStore.key("chk"), all = dayStore.get(k) || {};
    delete all[r.id]; all[r.id] = place;
    const ids = Object.keys(all); ids.slice(0, Math.max(0, ids.length - 10)).forEach(x => delete all[x]);
    dayStore.set(k, all);
}
// Everything in this round, in walking order: the same order of spaces, locations, types and labels as on the page.
function checkWalk(r) {
    const { tree, sortKeys } = buildTree(roundScope(r)), out = [];
    sortKeys(tree).forEach(space => sortKeys(tree.get(space)).forEach(loc => { const cats = tree.get(space).get(loc);
        sortKeys(cats).forEach(cat => { const list = cats.get(cat).slice(), subs = subsOf(list), lab = new Map(list.map(a => [a.id, assetLabel(a)]));
            list.sort((x, y) => (subs ? byNum(subKeyOf(x), subKeyOf(y)) : 0) || byNum(lab.get(x.id), lab.get(y.id))).forEach(a => out.push({ a, space, loc, cat, sub: subs ? subKeyOf(a) : "" })); }); }));
    return out;
}
// The next one not ticked after "from" (an asset, or a location), going round to the start.
function nextUnchecked(walk, place, wholeRack) {
    if (!walk.length) return null;
    let at = -1;
    if (place && place.id && !wholeRack) at = walk.findIndex(x => x.a.id === place.id);
    if (at < 0 && place) { const here = walk.map((x, i) => x.space === place.space && x.loc === place.loc ? i : -1).filter(i => i >= 0); if (here.length) at = wholeRack ? here[here.length - 1] : here[0] - 1; }
    for (let i = 1; i <= walk.length; i++) { const x = walk[(at + i + walk.length) % walk.length]; if (!isChecked(x.a.id)) return x; }
    return null;
}
function goToCheck(x, wholeRack) {
    if ($("check-search").value) $("check-search").value = "";
    const cKey = `C|${x.space}|${x.loc}|${x.cat}`, sKey = `S|${cKey.slice(2)}|${x.sub}`, st = rackState.check;
    st.set(`L|${x.space}|${x.loc}`, true); st.set(cKey, true); if (x.sub) st.set(sKey, true);
    if (x.a) [cKey, sKey].forEach(k => showAllCats.check.add(k));
    renderCheck();
    const host = $("check-container"), loc = [...host.querySelectorAll(".rack-loc")].find(b => b.dataset.space === x.space && b.dataset.loc === x.loc);
    const row = !wholeRack && x.a && host.querySelector(`.check-box[data-id="${CSS.escape(x.a.id)}"]`), el = row ? row.closest("tr") : loc;
    if (!el) return;
    (row || loc).scrollIntoView({ block: row ? "center" : "start" });
    el.classList.add("here"); setTimeout(() => el.classList.remove("here"), 2500);
    if (row) row.focus({ preventScroll: true });
    keepCheckPlace({ space: x.space, loc: x.loc, id: row ? x.a.id : "" });
}
function checkGoHtml(r) {
    const wait = stockNotReady() || (!ticksReady(r.id) ? "Loading ticks…" : ""), p = checkPlace(r), off = wait ? "disabled" : "";
    return `<button type="button" class="btn btn-sm" data-chk-go="last" ${wait || !p ? "disabled" : ""}>Continue from last location</button>
        <button type="button" class="btn btn-sm" data-chk-go="item" ${off}>Next unchecked item</button>
        <button type="button" class="btn btn-sm" data-chk-go="rack" ${off}>Next unfinished rack</button>
        <button type="button" class="btn btn-sm" data-chk-go="fold" ${off}>Collapse completed locations</button>
        <span class="muted small">${wait ? (invError ? "The stock list isn't loaded, so these wait." : "Still loading, so nothing is skipped.") : p ? `Last here: ${esc(p.space)} › ${esc(p.loc)}` : ""}</span>`;
}
function paintCheckGo() {
    const el = $("check-go"), r = curRound();
    if (!el) return;
    el.classList.toggle("hidden", !r); el.innerHTML = r ? checkGoHtml(r) : "";
}
function checkGo(what) {
    const r = curRound();
    if (!r || stockNotReady() || !ticksReady(r.id)) return;
    const walk = checkWalk(r), p = checkPlace(r);
    if (what === "fold") {
        const left = new Map(); walk.forEach(x => { const k = `L|${x.space}|${x.loc}`; left.set(k, (left.get(k) || 0) + (isChecked(x.a.id) ? 0 : 1)); });
        const done = [...left].filter(([, n]) => !n); done.forEach(([k]) => rackState.check.set(k, false));
        renderCheck();
        return toast(done.length ? `${plural(done.length, "completed location")} folded away` : "No location is completed yet");
    }
    if (what === "last") {
        const x = p && (walk.find(w => w.a.id === p.id) || walk.find(w => w.space === p.space && w.loc === p.loc));
        return x ? goToCheck(x, x.a.id !== p.id) : toast("That location is not part of this round any more.", "err");
    }
    const x = nextUnchecked(walk, p, what === "rack");
    x ? goToCheck(x, what === "rack") : toast("Everything in this round is ticked ✓");
}

// ---------- 6. Today's warehouse handovers (Equipment Loans) ----------
let loanHandover = false;
const HANDOVERS = [["collect", "Collections today"], ["back", "Returns expected today"], ["asked", "Returns requested"], ["late", "Overdue returns"], ["tomorrow", "Collections tomorrow"]];
// Each loan once, in its most urgent group: { collect: [[loan, note]], ... }
function handoverGroups(list, day, next) {
    const out = { collect: [], back: [], asked: [], late: [], tomorrow: [] };
    list.forEach(l => {
        const out2 = ["collected", "returnRequested"].includes(l.status);
        if (out2 && isLoanOverdue(l)) out.late.push([l, l.status === "returnRequested" ? "The borrower says it's back" : ""]);
        else if (l.status === "returnRequested") out.asked.push([l, ""]);
        else if (l.status === "collected") { if (l.returnDate === day && !l.returnTbc) out.back.push([l, ""]); }
        else if (["approved", "requested"].includes(l.status) && l.collectDate) {
            const note = l.status === "requested" ? "Not approved yet" : l.collectDate < day ? "Not collected yet" : "";
            if (l.collectDate <= day) out.collect.push([l, note]); else if (l.collectDate === next) out.tomorrow.push([l, note]);
        }
    });
    return out;
}
const canHandover = () => can("loans", "manage") || can("loans", "viewAll");
function handoversHtml() {
    const g = handoverGroups(loans, today(), addDays(1)), mgr = can("loans", "manage");
    return `<p class="muted small">${esc(fmtDate(today()))} and tomorrow, Singapore time. Press the button again for the full page.</p>` + HANDOVERS.map(([k, t]) => `<section class="board-section">
        <div class="board-head"><h3>${t}</h3><span class="count">${g[k].length}</span></div>
        ${g[k].length ? `<div class="loan-list">${g[k].map(([l, note]) => `${note ? `<p class="handover-note warn-text small">⚠ ${esc(note)}</p>` : ""}${loanCard(l, mgr)}`).join("")}</div>` : `<p class="muted small none-line">None</p>`}</section>`).join("");
}
function paintHandoverBtn() {
    const b = $("loan-handover");
    if (!b) return;
    if (!canHandover()) loanHandover = false;
    b.classList.toggle("hidden", !canHandover()); b.setAttribute("aria-pressed", String(loanHandover)); b.textContent = loanHandover ? "Show all loans" : "Today's handovers";
}

// ---------- 7. Compare matching models (Software Version) ----------
let swComparing = false;
// Units of the same brand and model, each kind of software on its own. top = the version more than half of them run ("" = no clear majority).
function swGroups(assets) {
    const models = new Map();
    assets.filter(a => !RETIRED.includes(a.condition)).forEach(a => { const k = lc(`${dv(a.brand)}|${dv(a.model)}`).trim(); if (!models.has(k)) models.set(k, []); models.get(k).push(a); });
    const out = [];
    models.forEach(list => {
        if (list.length < 2) return;
        const kinds = new Map();
        list.forEach(a => parseSw(a.software).forEach(r => { const k = lc(r.why); if (!kinds.has(k)) kinds.set(k, { why: r.why, by: new Map(), has: new Set() }); const g = kinds.get(k); if (!g.by.has(r.ver)) g.by.set(r.ver, []); g.by.get(r.ver).push(a); g.has.add(a.id); }));
        kinds.forEach(g => {
            const vers = [...g.by.entries()].sort((x, y) => y[1].length - x[1].length || byNum(x[0], y[0])), n = g.has.size;
            const top = vers[0][1].length * 2 > n ? vers[0][0] : "";
            out.push({ name: `${dv(list[0].brand)} ${dv(list[0].model)}`.trim(), why: g.why, vers, top, total: list.length, known: n, none: list.filter(a => !g.has.has(a.id)), differ: vers.length > 1 });
        });
    });
    return out.sort((x, y) => (y.differ - x.differ) || (y.none.length > 0) - (x.none.length > 0) || byNum(x.name, y.name));
}
function swCompareHtml(q) {
    const groups = swGroups(canViewCol("software") ? inventory : []).filter(g => !q || lc(`${g.name} ${g.why} ${g.vers.map(v => v[0]).join(" ")}`).includes(q));
    if (!groups.length) return `<div class="empty-state">${q ? "Nothing matches." : "No model has two or more units with a software version yet."}</div>`;
    const unit = (a, ver) => `<li><b>${esc(assetLabel(a))}</b> <span class="muted small">${esc([dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › ") || "No location")}</span>${ver ? ` <span class="sw-diff">${esc(ver)}</span>` : ""}</li>`;
    const card = g => `<section class="panel sw-cmp ${g.differ ? "differs" : ""}"><h3>${esc(g.name)}${g.why ? ` <span class="muted">· ${esc(g.why)}</span>` : ""}</h3>
        ${g.top ? `<p>${g.differ ? "Most run" : "All recorded units run"} <b>${esc(g.top)}</b> <span class="muted small">(${g.vers[0][1].length} of ${g.known})</span></p>${g.differ ? `<p class="small"><b>Different:</b></p><ul class="sw-units">${g.vers.slice(1).map(([v, l]) => l.map(a => unit(a, v)).join("")).join("")}</ul>` : ""}`
            : `<p>No version is on most of them:</p><div class="sw-sides">${g.vers.map(([v, l]) => `<div><b>${esc(v)}</b> <span class="muted small">(${l.length})</span><ul class="sw-units">${l.map(a => unit(a)).join("")}</ul></div>`).join("")}</div>`}
        ${g.none.length ? `<details><summary class="small">Not recorded (${g.none.length})</summary><ul class="sw-units">${g.none.map(a => unit(a)).join("")}</ul></details>` : ""}</section>`;
    const diff = groups.filter(g => g.differ), same = groups.filter(g => !g.differ);
    return `<p class="muted small">"Different" doesn't mean out of date: the version most units run is not always the newest.</p>${diff.length ? diff.map(card).join("") : `<div class="empty-state">No differences: matching units run the same version ✓</div>`}
        ${same.length ? `<details class="sw-same"${diff.length ? "" : " open"}><summary>Same version on every recorded unit (${same.length})</summary>${same.map(card).join("")}</details>` : ""}`;
}

// ---------- 8. Copy my show details (Today › My next show) ----------
// Only the person's own details, and only for a published month. The show's general note is left out: it may hold someone's name or number.
function myShowText(j) {
    if (!j || !monthPublished(j.month) || !(j.crewUids || []).includes(authUser.uid)) return "";
    const me = myEntry(j), st = crewStatus(j, authUser.uid), ct = me.ct || [], d = dayDate(j.month, jobDay(j)), later = j.kind === "show" && !j.ctOk ? ", to be confirmed" : "";
    if (st !== "S" && st !== "C") return "";
    const date = `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${d.toLocaleDateString("en-GB", { month: "short" })} ${d.getFullYear()}`;
    return [`${date} · ${j.title}`,
        ct.length ? `Call ${fmtCallTimes(ct)} (SGT${later})` : j.start ? `Call ${fmtTime(j.start)}${j.end ? `, finish ${fmtTime(j.end)}` : ""} (SGT${later})` : "",
        ct.length && j.start ? `Show ${fmtTime(j.start)}${j.end ? ` to ${fmtTime(j.end)}` : ""}` : "",
        j.venue ? `Venue: ${j.venue}` : "", `Role: ${[crewRoleOf(j, authUser.uid) || "-", me.intern ? "Intern" : "", st === "C" ? "Confirmed" : "Soft booked"].filter(Boolean).join(" · ")}`, me.gear ? `Bring: ${me.gear}` : ""].filter(Boolean).join("\n");
}
function openCopyShow(id) {
    const j = myJobs.find(x => x.id === id), text = myShowText(j);
    if (!text) return toast(j && !monthPublished(j.month) ? "This month isn't published yet, so its details can't be copied." : "These details can't be copied right now.", "err");
    showModal({
        title: "Copy my show details", size: "sm", body: `<p class="muted small">Only your own details. Check them, then copy.</p><textarea id="cp-text" rows="7" readonly aria-label="Text to copy">${esc(text)}</textarea>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Close</button><button type="button" class="btn btn-primary" id="cp-go">Copy</button></div>`,
        onMount(root) {
            root.querySelector("#cp-go").addEventListener("click", async () => {
                const box = root.querySelector("#cp-text");
                let ok = false;
                try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { box.focus(); box.select(); box.setSelectionRange(0, text.length); try { ok = document.execCommand("copy"); } catch (er) { /* the text stays selected */ } }
                if (ok) { closeDynModal(); toast("Copied"); } else toast("Press and hold the text to copy it.", "err");
            });
        }
    });
}

// ---------- 9. Frequently used ----------
// Kept on this device, separately for each person: the starred ones first, then the latest used. Up to eight are shown.
// where: "cat" (Asset Catalogue, a model), "gear" (item names in Show Sign-Out and Equipment Loans), "guide".
const Fav = (() => {
    const MAX = 24, SHOW = 8;
    const key = () => dayStore.key("fav");
    const all = () => { const v = dayStore.get(key()); return v && typeof v === "object" ? v : {}; };
    const put = (where, list) => { const v = all(); v[where] = [...list.filter(x => x.star), ...list.filter(x => !x.star)].slice(0, MAX); dayStore.set(key(), v); };
    function used(where, k, name) {
        if (!authUser || !k) return;
        const list = all()[where] || [], old = list.find(x => x.k === k);
        put(where, [{ k, name: String(name || k).slice(0, 80), star: !!(old && old.star) }, ...list.filter(x => x.k !== k)]);
    }
    function star(where, k) { put(where, (all()[where] || []).map(x => x.k === k ? { ...x, star: !x.star } : x)); }
    // What was deleted, or the person may no longer see, drops off (judged only once the list it comes from is here).
    const known = {
        cat: () => stockNotReady() ? null : new Set(inventory.map(groupKeyOf)),
        gear: () => stockNotReady() ? null : new Set(equipmentList().map(e => lc(e.name))),
        guide: () => gd.list ? new Set(gdAllGuides(gd.list).map(g => g.id)) : new Set()
    };
    function list(where) { const ok = known[where](); return (all()[where] || []).filter(x => !ok || ok.has(x.k)).slice(0, SHOW); }
    function html(where) {
        const l = authUser ? list(where) : [];
        return l.length ? `<div class="fav-strip" role="group" aria-label="Frequently used"><span class="muted small">Frequently used</span>${l.map(x => `<span class="fav-chip"><button type="button" data-fav-use="${esc(x.k)}" data-fav-in="${where}">${esc(x.name)}</button><button type="button" class="fav-star" data-fav-star="${esc(x.k)}" data-fav-in="${where}" aria-pressed="${!!x.star}" aria-label="${x.star ? "Remove the star from" : "Star"} ${esc(x.name)}">${x.star ? "★" : "☆"}</button></span>`).join("")}</div>` : "";
    }
    function paint(where) { document.querySelectorAll(`[data-fav-strip="${where}"]`).forEach(el => { const h = html(where); if (el._h !== h) { el._h = h; el.innerHTML = h; } }); }
    return { used, star, html, paint, list, clear() { dayStore.set(key(), null); ["cat", "gear", "guide"].forEach(paint); } };
})();

document.addEventListener("click", e => {
    const t = e.target.closest && e.target.closest("[data-find-crew],[data-pack],[data-multi-days],[data-chk-go],[data-copy-show],[data-fav-star],[data-fav-use],#loan-handover,#sw-compare");
    if (!t) return;
    if (t.dataset.findCrew) return openCrewFinder(t.dataset.findCrew, t.dataset.role);
    if (t.dataset.pack) return Pack.open(t.dataset.pack);
    if (t.dataset.multiDays !== undefined) return openMultiDays();
    if (t.dataset.chkGo) return checkGo(t.dataset.chkGo);
    if (t.dataset.copyShow) return openCopyShow(t.dataset.copyShow);
    if (t.id === "loan-handover") { loanHandover = !loanHandover; return renderLoans(); }
    if (t.id === "sw-compare") { swComparing = !swComparing; return renderSoftware(); }
    const where = t.dataset.favIn;
    if (t.dataset.favStar) { Fav.star(where, t.dataset.favStar); return Fav.paint(where); }
    const k = t.dataset.favUse;
    if (where === "guide") { const g = gd.list && gdAllGuides(gd.list).find(x => x.id === k); if (g) gdOpenReader(g); return; }
    if (where === "cat") { clearAllFilters(); const a = inventory.find(x => groupKeyOf(x) === k); if (!a) return; $("search-input").value = [a.brand === "Generic" ? "" : a.brand, a.model].filter(Boolean).join(" "); openDrawers.add(k); Fav.used("cat", k, t.textContent); return handleSearch(); }
    // gear: put on the list of the window that is open
    const box = t.closest("form"), inp = box && box.querySelector("[data-combo=equipment]"), eq = equipmentList().find(x => lc(x.name) === k);
    if (inp && eq) inp.dispatchEvent(new CustomEvent("combo:pick", { detail: { value: eq.name, data: eq } }));
});
// Inventory Check: the place is remembered when a location is opened or something is ticked.
document.addEventListener("click", e => {
    const n = e.target.closest && e.target.closest("#check-container [data-node]");
    if (n) { const l = n.closest(".rack-loc"); keepCheckPlace({ space: l.dataset.space, loc: l.dataset.loc, id: "" }); paintCheckGo(); }
});
document.addEventListener("change", e => {
    const c = e.target.closest && e.target.closest("#check-container .check-box");
    if (c) { const l = c.closest(".rack-loc"); keepCheckPlace({ space: l.dataset.space, loc: l.dataset.loc, id: c.dataset.id }); paintCheckGo(); }
});
