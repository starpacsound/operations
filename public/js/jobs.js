// =====================================================================
// Shows & maintenance calls on the roster ("jobs")
//   jobs/{id} { kind: "show" | "maint", date "YYYY-MM-DD", month "YYYY-MM", title, start "14:00", end "17:00",
//               venue, manpower [{ role, qty }], notes, crew [{ uid, name, casualId, role }], crewUids [] }
// One record per show per date: editing it updates everyone booked on it.
// Each person has at most ONE show per day, plus any number of maintenance calls.
// Soft / confirmed stays per person per day in avail/{uid}_{month} (soft[] / conf[]), so a job's crew
// member shows as soft / confirmed / withdrew / released from that.
// Remembered lists for type-and-select live in settings/rosterLists { titles[], roles[], times[] }.
// =====================================================================
let monthJobs = [];        // bookers: jobs in the month on screen
let myJobs = [];           // anyone: jobs I'm crew on
let jobsUnsub = null, jobsKey = "", jobsAnswered = "";      // jobsAnswered: the month whose shows list has answered (K5)
const jobOpen = new Set();

const JOB_KIND = { show: "Show", maint: "Maintenance call" };
const jobDate = (m, day) => `${m}-${day}`;
const jobDay = j => j.date.slice(8, 10);

// ---------- time helpers: "2pm", "2:30 pm", "1430", "14:30", "9" -> "HH:MM" ----------
function parseTime(s) {
    const t = String(s || "").trim().toLowerCase().replace(/\s+/g, "").replace(/\./g, ":");
    if (!t) return "";
    let m = /^(\d{1,2})(?::?(\d{2}))?(am|pm)?$/.exec(t);
    if (!m) return null;
    let h = +m[1];
    const min = m[2] ? +m[2] : 0;
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
// Times are shown 24-hour like the team's sheet: "0800", "1430", midnight = "0000".
// (An end time of midnight is stored as "23:59" so it sorts after the start.)
function fmtTime(hhmm) {
    if (!hhmm) return "";
    if (hhmm === "23:59") return "0000";
    return hhmm.replace(":", "");
}
// Minutes from the start of the day. An end at or before the start is after midnight; 23:59 stands for midnight.
const spanOf = (start, end) => { const t = s => s === "23:59" ? 1440 : +s.slice(0, 2) * 60 + +s.slice(3, 5), a = t(start || "00:00"); let b = t(end || start || "00:00"); if (b <= a) b += 1440; return [a, b]; };
// Does a show run outside the hours someone marked free ("18:00-23:00")? Counted past midnight too (B16).
const outsideHours = (win, j) => { const [a, b] = spanOf(...win.split("-")), [c, d] = spanOf(j.start, j.end || j.start); return c < a || (j.end ? d : c) > b; };
const fmtRange = j => j.start ? `${fmtTime(j.start)}${j.end ? "–" + fmtTime(j.end) : ""}` : "";

// ---------- data ----------
function watchMonthJobs() {
    const key = availMonth;
    if (key === jobsKey && jobsUnsub) return;
    stopMonthJobs();
    jobsKey = key;
    if (memberBlind(key)) { jobsAnswered = key; jobsUnsub = () => {}; return; }   // v7.3: a hidden month is not even asked for
    jobsUnsub = store.watchCol("jobs", { where: [["month", "==", key]] }, rows => {
        monthJobs = rows; jobsAnswered = key;
        if (["availability", "events"].includes(currentView)) requestRender();      // never under someone who is typing (B25)
    }, err => { console.error(err); toast(`Couldn't load shows: ${friendlyError(err)}`, "err"); });
}
function stopMonthJobs() {
    if (jobsUnsub) { try { jobsUnsub(); } catch (e) { /* ignore */ } }
    jobsUnsub = null; jobsKey = ""; jobsAnswered = ""; monthJobs = [];
}
const monthJobsReady = m => jobsKey === m && jobsAnswered === m;
// ---- several venues on one show (v5.4): chips + the usual search box; picking or typing then leaving adds a chip ----
const venuePickerHtml = (id, label, req, help) => `<div class="field span2"><label for="${id}">${label}${req ? " *" : ""}</label>
    <div class="cat-list vp-chips" id="${id}-chips"></div>
    <input type="text" id="${id}" data-combo="venue" autocomplete="off" placeholder="${help || "Search or type a venue - add more than one if needed"}"></div>`;
function venuePicker(root, id) {
    const inp = root.querySelector("#" + id), box = root.querySelector("#" + id + "-chips");
    let list = [];
    const paint = () => {
        box.innerHTML = list.map((v, i) => `<span class="cat-box">${esc(v)}${inp.disabled ? "" : ` <button type="button" class="icon-btn" data-vp-rm="${i}" aria-label="Remove ${esc(v)}">✕</button>`}</span>`).join("");
        const combined = fmtVenues(list);
        if (list.length > 1) box.insertAdjacentHTML("beforeend", `<span class="muted small vp-as">shows as <b>${esc(combined)}</b></span>`);
    };
    const add = raw => {
        const v = String(raw || "").trim().replace(/\s+/g, " ");
        if (v && !list.some(x => lc(x) === lc(v))) list.push(v);
        inp.value = ""; paint();
    };
    inp.addEventListener("change", () => add(inp.value));
    box.addEventListener("click", e => { const b = e.target.closest("[data-vp-rm]"); if (b) { list.splice(+b.dataset.vpRm, 1); paint(); } });
    paint();
    return {
        get: () => { const t = inp.value.trim(); if (t) add(t); return list.slice(); },   // text still in the box counts
        set: arr => { list = (arr || []).slice(); inp.value = ""; paint(); },
        repaint: paint
    };
}
const allKnownJobs = () => { const map = new Map(); [...myJobs, ...monthJobs].forEach(j => map.set(j.id, j)); return [...map.values()]; };
const jobsOn = date => allKnownJobs().filter(j => j.date === date).sort((a, b) => (a.kind === "show" ? 0 : 1) - (b.kind === "show" ? 0 : 1) || String(a.start).localeCompare(String(b.start)));
const jobsOfPerson = (uid, date) => jobsOn(date).filter(j => (j.crewUids || []).includes(uid));
const crewRoleOf = (j, uid) => ((j.crew || []).find(c => c.uid === uid) || {}).role || "";
const availDocOf = (uid, m) => availGrid.find(d => d.uid === uid && d.month === m) || (uid === (authUser && authUser.uid) ? myAvailDoc(m) : null);

// Crew status on a job, from the person's day state.
function crewStatus(j, uid) {
    const d = availDocOf(uid, j.month), day = jobDay(j);
    const st = dayState(d, day);
    // v7.0: each show keeps its own Soft / Confirmed for the person (crew entry "st"); entries saved before v7.0 have none and follow the day.
    if (st === "S" || st === "C") { const e = (j.crew || []).find(c => c.uid === uid); return e && (e.st === "S" || e.st === "C") ? e.st : st; }
    if (d && (d.withdrawn || []).includes(day)) return "W";
    return "R"; // released: booking cleared (e.g. in the Sheet)
}
const CREW_STATUS = { S: "Soft", C: "Confirmed", W: "Withdrew", R: "Released" };
// v7.0: a show is confirmed when it has crew and every one of them is confirmed; otherwise it is "Not confirmed" (TBC in the Shows Sheet).
const showConfirmed = j => { const live = (j.crew || []).filter(c => ["S", "C"].includes(crewStatus(j, c.uid))); return live.length > 0 && live.every(c => crewStatus(j, c.uid) === "C"); };

// v7.0: custom call times per person per show: up to 2 windows, each "[Label/]HHMM-HHMM", e.g. "0330-1200" or "Setup/1430-1830, Strike/2200-0000".
function parseCallTimes(text) {
    const out = [], parts = String(text || "").split(/[,;]+/).map(x => x.trim()).filter(Boolean);
    if (parts.length > 2) return { error: "At most 2 call-time windows per person." };
    for (const p of parts) {
        const m = /^(?:([^/]{1,12})\/)?\s*(\d{1,2}:?\d{2})\s*[-–]\s*(\d{1,2}:?\d{2})$/.exec(p);
        if (!m) return { error: `"${p}" is not a call time. Use 0330-1200, or Setup/1430-1830.` };
        const a = parseTime(m[2]), b = parseTime(m[3]);
        if (!a || !b) return { error: `"${p}" has a time that is not valid.` };
        out.push({ ...(m[1] ? { label: m[1].trim() } : {}), from: a, to: b });
    }
    return { list: out };
}
const fmtCallTimes = ct => (ct || []).map(w => `${w.label ? w.label + "/" : ""}${fmtTime(w.from)}-${fmtTime(w.to)}`).join(", ");

function manpowerFill(j) {
    const live = (j.crew || []).filter(c => ["S", "C"].includes(crewStatus(j, c.uid)));
    const needed = j.manpower || [];
    const roles = uniq([...needed.map(x => x.role), ...live.map(c => c.role)]);
    return roles.map(role => {
        const have = live.filter(c => c.role === role);
        const need = num0((needed.find(x => x.role === role) || {}).qty);
        return { role, have: have.length, soft: have.filter(c => crewStatus(j, c.uid) === "S").length, need };
    });
}
// v6.9: one break per show, in hours (0 = none). Shown as "1200 - 1500 (1H)" in the Shows Sheet.
const BREAK_OPTIONS = [0, 0.5, 1, 1.5, 2];
const fmtBreak = h => h > 0 ? "(" + (+h) + "H)" : "";
const breakSelectHtml = (id, cur) => `<div class="field"><label for="${id}">Break</label><select id="${id}">${BREAK_OPTIONS.map(h => `<option value="${h}" ${(+cur || 0) === h ? "selected" : ""}>${h ? h + " hour" + (h === 1 ? "" : "s") : "No break"}</option>`).join("")}</select></div>`;
// v6.9: manpower is compulsory on every show and maintenance call: at least one role from the crew role list, with how many people (pax).
function manpowerProblem(list, kept) {   // kept = roles the show being edited already had (still allowed even if removed from the list since)
    const rows = (list || []).filter(x => x.role);
    if (!rows.length) return "Add the manpower needed: pick a role and how many people.";
    const ok = [...crewRoleChoices(), ...(kept || [])].map(r => String(r).toUpperCase());
    const bad = rows.find(x => !ok.includes(String(x.role).toUpperCase()));
    if (bad) return `"${bad.role}" is not a crew role. Pick one from the list (roles are edited in Settings).`;
    if (rows.some(x => !(+x.qty >= 1))) return "Every manpower role needs a number of people (1 or more).";
    return "";
}
const fillChips = j => manpowerFill(j).map(f => `<span class="mp-chip ${f.need && f.have < f.need ? "short" : f.need && f.soft ? "soft" : f.need ? "ok" : ""}" title="${num0(f.have)} booked${f.soft ? ` (${num0(f.soft)} soft)` : ""}${f.need ? ` of ${num0(f.need)} needed` : ""}">${esc(f.role)} ${num0(f.have)}${f.need ? "/" + f.need : ""}</span>`).join("");

// ---------- type-and-select sources ----------
const rosterList = k => ((settings.rosterLists && settings.rosterLists[k]) || []);
Combo.register("jobTitle", () => {
    const used = countBy(allKnownJobs().filter(j => j.kind === "show"), j => j.title);
    return uniq([...rosterList("titles"), ...Object.keys(used)]).sort((a, b) => a.localeCompare(b))
        .map(t => ({ value: t, sub: used[t] ? plural(used[t], "date") + " this month" : "" }));
});
Combo.register("maintTitle", () => uniq(["Maintenance call", ...rosterList("maintTitles"), ...allKnownJobs().filter(j => j.kind === "maint").map(j => j.title)]));
Combo.register("jobTime", inp => {
    const typed = parseTime(inp.value);
    // The whole day in time order: 0000, 0030 ... 2330 (plus any odd times already used, e.g. 1945).
    const grid = [];
    for (let h = 0; h <= 23; h++) ["00", "30"].forEach(m => grid.push(`${String(h).padStart(2, "0")}:${m}`));
    const used = [...rosterList("times"), ...allKnownJobs().flatMap(j => [j.start, j.end])].filter(t => /^\d{2}:\d{2}$/.test(t || "") && t !== "23:59");
    const list = uniq([...(typed && typed !== "23:59" ? [typed] : []), ...uniq([...grid, ...used]).sort()]);
    return list.map(t => ({ value: fmtTime(t), search: t }));
});
Combo.register("crewRole", () => (settings.app && Array.isArray(settings.app.crewRoleList)) ? crewRoles() : uniq([...crewRoleChoices(), ...rosterList("roles")]));

function listAddOps(add) {
    if (!Fv.ready()) return [];       // (the save itself says to reload the page)
    const cur = settings.rosterLists || {};
    const data = {};
    Object.entries(add).forEach(([k, vals]) => {
        const list = cur[k] || [];
        const fresh = vals.filter(v => v && !list.some(x => lc(x) === lc(v)));
        // Codex 44: only the new entries are added to the stored list, so one someone else added a moment ago stays
        if (fresh.length) data[k] = list.length >= 400 ? [...list, ...fresh].slice(-300) : Fv.union(...uniq(fresh));
    });
    return Object.keys(data).length ? [{ op: "merge", col: "settings", id: "rosterLists", data }] : [];
}

// v7.3: pieces of "Book people". Without "Confirm bookings" someone may soft book, and a confirmed day stays as it is.
const mayConfirm = () => can("avail", "confirm");
const mayJobs = () => can("avail", "jobs");
const CONFIRM_OFF = "Your account can soft book only. Confirming, or changing a confirmed booking, needs an Admin or someone allowed to confirm.";

// ---------- booking a person on a day (the cell click) ----------
function openDayModal(row, day) {
    const m = availMonth, date = jobDate(m, day);
    const doc0 = row.doc;
    const st0 = dayState(doc0, day);
    const mine = () => jobsOfPerson(row.uid, date);
    const hasShow = () => mine().some(j => j.kind === "show");
    const defaultRole = (crewRoleMap[row.uid] || [])[0] || "";
    let pickedJob = null;      // existing job on this date chosen in the add form
    let kind = hasShow() ? "maint" : "show";
    let manpower = [];

    const assignedHtml = () => mine().length ? mine().map(j => `<div class="job-card vn-edge kind-${esc(j.kind)}"${venueStyle(j)}>
        <div><span class="kind-chip ${esc(j.kind)}">${esc(JOB_KIND[j.kind])}</span> <b>${esc(j.title)}</b>
            <div class="u-sub">${esc(fmtRange(j))}${j.venue ? " · " + venueTag(j.venue) : ""} · as <b>${esc(crewRoleOf(j, row.uid) || "—")}</b></div></div>
        <div class="toolbar">${mayJobs() ? `<button type="button" class="btn btn-sm" data-dm-edit="${esc(j.id)}">Edit show</button>` : ""}
            <button type="button" class="btn btn-sm btn-danger" data-dm-remove="${esc(j.id)}">Remove</button></div></div>`).join("")
        : `<p class="muted small">Not on any show or call this day yet.</p>`;

    const sameDay = () => jobsOn(date).filter(j => j.kind === kind && !(j.crewUids || []).includes(row.uid));
    const mpHtml = () => manpower.map((x, i) => `<div class="mp-row">
        <input type="text" data-combo="crewRole" value="${esc(x.role)}" data-mp-role="${i}" placeholder="Role" aria-label="Role" ${pickedJob || !mayJobs() ? "disabled" : ""}>
        <input type="number" min="1" max="99" value="${num0(x.qty)}" data-mp-qty="${i}" aria-label="How many" ${pickedJob || !mayJobs() ? "disabled" : ""}>
        ${pickedJob || !mayJobs() ? "" : `<button type="button" class="icon-btn" data-mp-rm="${i}" aria-label="Remove">✕</button>`}</div>`).join("");

    showModal({
        title: `${esc(row.name)} · ${esc(fmtDay(m, day))}`, size: "lg", body: `
        <form id="dm-form" class="form-stack" novalidate>
            <div class="dm-top">
                <span class="muted small">${esc(row.casualId || "")}${(crewRoleMap[row.uid] || []).length ? " · " + crewRoleMap[row.uid].map(esc).join(" ") : ""} · now <b>${esc(AV_STATE[st0])}</b>${st0 ? ` · free <b>${esc(fmtWindow(dayTimes(doc0, day)))}</b>` : ""}</span>
            </div>
            <div><h4 class="dm-h">Booked on</h4><div id="dm-assigned">${assignedHtml()}</div></div>
            <div class="dm-add">
                <h4 class="dm-h">Add to a show or call</h4>
                <div class="seg-tabs dm-kind" role="tablist">
                    <button type="button" class="seg-tab" data-dm-kind="show">Show</button>
                    <button type="button" class="seg-tab" data-dm-kind="maint">Maintenance call</button>
                </div>
                <p class="muted small hidden" id="dm-one-show">Already on a show this day (one show per day). You can still add a maintenance call.</p>
                ${mayJobs() ? "" : `<p class="muted small">Pick one of the shows or calls on this date. Making a new one is not ticked for your account.</p>`}
                <div id="dm-sameday" class="chip-row"></div>
                <div class="form-grid">
                    <div class="field span2"><label for="dm-title" id="dm-title-l">Show name</label><input type="text" id="dm-title" autocomplete="off"></div>
                    <div class="field"><label for="dm-start">Start</label><input type="text" id="dm-start" data-combo="jobTime" placeholder="e.g. 1400" autocomplete="off"></div>
                    <div class="field"><label for="dm-end">End</label><input type="text" id="dm-end" data-combo="jobTime" placeholder="e.g. 1700" autocomplete="off"></div>
                    ${breakSelectHtml("dm-break", 0)}
                    ${venuePickerHtml("dm-venue", "Venue")}
                    <div class="field span2"><label>Manpower needed *</label>
                        <div id="dm-mp"></div><button type="button" class="link-btn" id="dm-mp-add">+ Add role</button></div>
                    <div class="field span2"><label for="dm-notes">Notes <span class="muted small">(optional)</span></label><input type="text" id="dm-notes" maxlength="200"></div>
                </div>
                <p class="muted small hidden" id="dm-locked">Details belong to the existing show - change them with “Edit show” so everyone booked is updated.</p>
                <div class="form-grid">
                    <div class="field"><label for="dm-role">${esc(row.name)}'s role *</label><input type="text" id="dm-role" data-combo="crewRole" value="${esc(defaultRole)}" autocomplete="off"></div>
                </div>
            </div>
            <div class="field"><label>Booking</label>
                <div class="seg-tabs dm-state" role="radiogroup">
                    <button type="button" class="seg-tab" data-dm-state="S" ${st0 === "C" && !mayConfirm() ? "disabled" : ""}><i class="av-lg S"></i>Soft booked</button>
                    <button type="button" class="seg-tab" data-dm-state="C" ${st0 !== "C" && !mayConfirm() ? `disabled title="${CONFIRM_OFF}"` : ""}><i class="av-lg C"></i>Confirmed</button>
                </div></div>
            <p id="dm-error" class="error-msg hidden"></p>
            <div class="form-actions">
                ${st0 === "S" || (st0 === "C" && mayConfirm()) ? `<button type="button" class="btn btn-danger" id="dm-clear" style="margin-right:auto">Clear booking</button>` : ""}
                <button type="button" class="btn btn-ghost" data-close>Cancel</button>
                <button type="submit" class="btn btn-primary">Save</button>
            </div>
        </form>`,
        onMount(root) {
            const $r = s => root.querySelector(s);
            const err = msg => { $r("#dm-error").textContent = msg || ""; $r("#dm-error").classList.toggle("hidden", !msg); };
            let state = st0 === "C" ? "C" : "S";
            const paintState = () => root.querySelectorAll("[data-dm-state]").forEach(b => b.classList.toggle("active", b.dataset.dmState === state));
            const vpD = venuePicker(root, "dm-venue");
            const fields = ["#dm-title", "#dm-start", "#dm-end", "#dm-venue", "#dm-notes"];
            function fill(j) {
                $r("#dm-title").value = j ? j.title : ""; $r("#dm-start").value = j ? fmtTime(j.start) : ""; $r("#dm-end").value = j ? fmtTime(j.end) : "";
                $r("#dm-notes").value = j ? j.notes || "" : "";
                manpower = j ? (j.manpower || []).map(x => ({ ...x })) : [{ role: "", qty: 1 }];
                fields.forEach(s => { $r(s).disabled = !!j || !mayJobs(); });
                vpD.set(j ? jobVenueList(j) : []);
                $r("#dm-mp-add").classList.toggle("hidden", !!j || !mayJobs());
                $r("#dm-locked").classList.toggle("hidden", !j);
                $r("#dm-mp").innerHTML = mpHtml();
            }
            function paintKind() {
                const showBlocked = hasShow();
                if (kind === "show" && showBlocked) kind = "maint";
                root.querySelectorAll("[data-dm-kind]").forEach(b => { b.classList.toggle("active", b.dataset.dmKind === kind); b.disabled = b.dataset.dmKind === "show" && showBlocked; });
                $r("#dm-one-show").classList.toggle("hidden", !showBlocked);
                $r("#dm-title-l").textContent = kind === "show" ? "Show name" : "Call name";
                $r("#dm-title").dataset.combo = kind === "show" ? "jobTitle" : "maintTitle";
                $r("#dm-title").placeholder = kind === "show" ? "Type a new show or pick one" : "e.g. Maintenance call";
                const others = sameDay();
                $r("#dm-sameday").innerHTML = others.length ? `<span class="muted small">On this date:</span> ${others.map(j => `<button type="button" class="chip-btn ${pickedJob && pickedJob.id === j.id ? "on" : ""}" data-dm-pick="${esc(j.id)}">${esc(j.title)} · ${esc(fmtRange(j))}${(j.crew || []).length ? ` · ${(j.crew || []).length} booked` : ""}</button>`).join("")}
                    ${pickedJob && mayJobs() ? `<button type="button" class="link-btn" data-dm-pick="">+ New ${kind === "show" ? "show" : "call"} instead</button>` : ""}` : "";
            }
            root.addEventListener("click", async e => {
                const k = e.target.closest("[data-dm-kind]");
                if (k && !k.disabled) { kind = k.dataset.dmKind; pickedJob = null; fill(null); if (kind === "maint" && !$r("#dm-title").value) $r("#dm-title").value = "Maintenance call"; return paintKind(); }
                const p = e.target.closest("[data-dm-pick]");
                if (p) { pickedJob = p.dataset.dmPick ? jobsOn(date).find(j => j.id === p.dataset.dmPick) : null; fill(pickedJob); return paintKind(); }
                const s = e.target.closest("[data-dm-state]");
                if (s && !s.disabled) { state = s.dataset.dmState; return paintState(); }
                if (e.target.id === "dm-mp-add") { manpower.push({ role: "", qty: 1 }); $r("#dm-mp").innerHTML = mpHtml(); const ins = root.querySelectorAll("[data-mp-role]"); ins[ins.length - 1].focus(); return; }
                const rm = e.target.closest("[data-mp-rm]");
                if (rm) { manpower.splice(+rm.dataset.mpRm, 1); $r("#dm-mp").innerHTML = mpHtml(); return; }
                const ed = e.target.closest("[data-dm-edit]");
                if (ed) { closeDynModal(); return openJobEditor(allKnownJobs().find(j => j.id === ed.dataset.dmEdit)); }
                const rmv = e.target.closest("[data-dm-remove]");
                if (rmv) {
                    const j = allKnownJobs().find(x => x.id === rmv.dataset.dmRemove);
                    if (await removeFromJob(j, row.uid, row.name)) { $r("#dm-assigned").innerHTML = assignedHtml(); paintKind(); }
                    return;
                }
                if (e.target.id === "dm-clear") {
                    if (!(await uiConfirm({ title: `Clear ${row.name}'s booking?`, message: `${fmtDay(m, day)} goes back to "available" and they're taken off ${plural(mine().length, "show / call")} that day.`, confirmText: "Clear booking", danger: true }))) return;
                    await saveDay(row, day, "", null, mine());
                    closeDynModal();
                }
            });
            root.addEventListener("input", e => {
                const r = e.target.dataset.mpRole, q = e.target.dataset.mpQty;
                if (r !== undefined) manpower[+r].role = e.target.value.trim().toUpperCase();
                if (q !== undefined) manpower[+q].qty = Math.max(1, parseInt(e.target.value, 10) || 1);
            });
            root.addEventListener("combo:pick", e => {
                if (e.target.id !== "dm-title" || kind !== "show") return;
                // Picking a show already on this date joins it; picking a past show copies its usual details.
                const same = sameDay().find(j => lc(j.title) === lc(e.target.value));
                if (same) { pickedJob = same; fill(same); return paintKind(); }
                const past = allKnownJobs().filter(j => j.kind === "show" && lc(j.title) === lc(e.target.value)).sort((a, b) => b.date.localeCompare(a.date))[0];
                if (past) {
                    if (!$r("#dm-start").value) $r("#dm-start").value = fmtTime(past.start); if ($r("#dm-break")) $r("#dm-break").value = String(+past.breakH || 0);
                    if (!$r("#dm-end").value) $r("#dm-end").value = fmtTime(past.end);
                    if (!vpD.get().length) vpD.set(jobVenueList(past));
                    if (!manpower.some(x => x.role)) { manpower = (past.manpower || []).map(x => ({ ...x })); if (!manpower.length) manpower = [{ role: "", qty: 1 }]; $r("#dm-mp").innerHTML = mpHtml(); }
                }
            });
            onSubmit($r("#dm-form"), async e => {
                e.preventDefault();
                const title = $r("#dm-title").value.trim();
                const adding = !!(pickedJob || title);
                if (!adding && !mine().length) return err(kind === "show" ? "Type or pick the show name." : "Give the call a name.");
                let draft = null;
                if (adding) {
                    const role = $r("#dm-role").value.trim().toUpperCase();
                    if (!role) return err(`Give ${row.name} a role for this ${kind === "show" ? "show" : "call"}.`);
                    if (pickedJob) draft = { job: pickedJob, role };
                    else if (!mayJobs()) return err("Pick one of the shows or calls on this date.");
                    else {
                        const start = parseTime($r("#dm-start").value), end = parseTime($r("#dm-end").value);
                        if (!title) return err(kind === "show" ? "Type or pick the show name." : "Give the call a name.");
                        if (start === null || !start) return err("Start time: e.g. 1400.");
                        if (end === null || !end) return err("End time: e.g. 1700 (0000 = midnight).");
                        const venues = vpD.get(), venue = fmtVenues(venues);
                        if (kind === "show" && !venue) return err("Choose the venue.");
                        const mpErr = manpowerProblem(manpower); if (mpErr) return err(mpErr);
                        const mp = manpower.filter(x => x.role).map(x => ({ role: x.role.toUpperCase(), qty: x.qty }));
                        draft = { fresh: { kind, title, start, end, venue, venues, notes: $r("#dm-notes").value.trim(), manpower: mp, breakH: +$r("#dm-break").value || 0 }, role };
                    }
                    // K5: "already on a show" is only known once this month's shows have loaded here.
                    if (kind === "show" && !monthJobsReady(m)) return err("Still loading that month's shows. Try again in a moment.");
                    if (kind === "show" && hasShow()) return err(`${row.name} is already on a show this day.`);
                    const win = dayTimes(doc0, day), js_ = pickedJob || (draft && draft.fresh);
                    if (win && js_ && js_.start && outsideHours(win, js_)
                        && !(await uiConfirm({ title: "Outside their available hours", confirmText: "Book anyway",
                            message: `${row.name} is free ${fmtWindow(win)} that day, but this runs ${fmtRange(js_)}.` }))) return;
                }
                err("");
                if (await saveDay(row, day, state, draft, mine())) closeDynModal();
            });
            fill(null); paintKind(); paintState();
            if (!mine().length || !hasShow()) focusSoon($r("#dm-title"), 40);
        }
    });
}

// Save one person-day: optionally add them to a job (new or existing), and set the day's booking state.
async function saveDay(row, day, state, draft, currentJobs) {
    const m = availMonth, date = jobDate(m, day), d = row.doc;
    const ops = [], logs = [];
    let jobsAfter = currentJobs.slice();
    const crewEntry = role => ({ uid: row.uid, name: row.name, casualId: row.casualId || "", role, ...(state === "S" || state === "C" ? { st: state } : {}) });
    // v7.3.4: changing or clearing a booking goes by what is stored now, not by this screen: someone may have put them on another show since.
    let now = null;
    try { now = await dayNow({ month: m, date }, [row.uid]); } catch (err) { toast(friendlyError(err), "err"); return false; }
    // adding: whatever they are on by now counts, with the status it has by now
    const isNow = x => { const e = ((x && x.crew) || []).find(c => c.uid === row.uid), k = dayState(now.rows.get(row.uid), day); return !e || !["S", "C"].includes(k) ? "" : ["S", "C"].includes(e.st) ? e.st : k; };
    if (draft) { currentJobs = now.others; jobsAfter = currentJobs.filter(x => !(draft.job && draft.job.id === x.id)); }
    else {
        const said = list => list.filter(x => (x.crewUids || []).includes(row.uid)).map(x => x.id + ":" + (((x.crew || []).find(c => c.uid === row.uid) || {}).st || "")).sort().join();
        if (said(now.others) !== said(currentJobs)) { toast(`${row.name}'s bookings that day were changed a moment ago, so nothing was saved. Close this and check the grid.`, "err", 8000); return false; }
        const both = !["S", "C"].includes(state) ? [] : currentJobs.filter(x => ["S", "C"].includes(crewStatus(x, row.uid)) && crewStatus(x, row.uid) !== state);
        if (both.length > 1 && !(await uiConfirm({ title: `Change ${plural(both.length, "booking")}?`, confirmText: state === "C" ? "Confirm them all" : "Set them all to Soft",
            message: `${row.name} becomes ${CREW_STATUS[state]} for:\n${both.map(x => "• " + x.title).join("\n")}\n\nTo change only one of them, use “Edit details” of that show or call.` }))) return false;
    }
    if (draft && draft.fresh) {
        const id = formId("jobs");
        const j = { ...draft.fresh, date, month: m, crew: [crewEntry(draft.role)], crewUids: [row.uid], createdBy: myEmail(), createdAt: nowIso(), updatedBy: myEmail(), updatedAt: nowIso() };
        ops.push({ op: "set", col: "jobs", id, data: j });
        ops.push(...listAddOps({ [j.kind === "show" ? "titles" : "maintTitles"]: [j.title], roles: [draft.role, ...j.manpower.map(x => x.role)], times: [j.start, j.end] }));
        if (j.venue && typeof venuesAddOps === "function") ops.push(...venuesAddOps(j.venues));
        logs.push(makeLog(j.kind === "show" ? "Show created" : "Maintenance call created", { label: `${j.title} · ${fmtDay(m, day)}` }, [], `${fmtRange(j)}${j.venue ? " @ " + j.venue : ""}`));
        jobsAfter.push({ ...j, id });
    } else if (draft && draft.job) {
        const j = draft.job;
        ops.push(jobCrewOp(j.id, row.uid, crewEntry(draft.role)));
        ops.push(...listAddOps({ roles: [draft.role] }));
        jobsAfter.push(j);
    }
    // v7.0: the day-level Soft / Confirmed set here also becomes the status of each other show they are already on that day.
    // Booking rule: a confirmed show stays confirmed whatever else is added that day. A show they withdrew from is let go.
    let dayKind = state;
    if (draft && draft.job && isNow(currentJobs.find(x => x.id === draft.job.id)) === "C") dayKind = "C";       // ...also when it is the very show they are added to again
    if (state === "S" || state === "C") currentJobs.filter(x => !(draft && draft.job && draft.job.id === x.id)).forEach(x => {
        const e = (x.crew || []).find(c => c.uid === row.uid), is = draft ? isNow(x) : crewStatus(x, row.uid);
        if (!e) return;
        if (draft && !["S", "C"].includes(is)) { ops.push(jobCrewOp(x.id, row.uid, null)); return; }
        // (no show added, and they withdrew before: booked again for what is listed here, so its own status goes along with the day)
        if (!["S", "C"].includes(is) && x.kind === "show" && x !== currentJobs.find(y => y.kind === "show")) return;
        if (draft) { if (is === "C") dayKind = "C"; if (e.st !== is) ops.push(jobStOp(x, row.uid, row.name, is, true)); }
        else if (is !== state || e.st !== state) ops.push(jobStOp(x, row.uid, row.name, state));
    });
    if (!mayConfirm() && (dayState(d, day) === "C") !== (dayKind === "C")) { toast(CONFIRM_OFF, "err", 8000); return false; }
    if (!state) {
        // Clearing: take them off every job that day.
        currentJobs.forEach(j => ops.push(jobCrewOp(j.id, row.uid, null)));
        jobsAfter = [];
    }
    // K5: booking onto a show a day this device shows as not booked: the stored record is checked inside the save, so two
    // bookers at once can't put the same person on two shows that day (1 extra read).
    const onShow = draft && ((draft.job && draft.job.kind === "show") || (draft.fresh && draft.fresh.kind === "show"));
    // v7.3: ...also when the day is already booked here (soft booked without a show, or a maintenance call): the save is refused
    // when that record was changed since this device last saw it.
    if (state && draft) {    // Codex 38: someone whose account was closed meanwhile can't be booked (1 read)
        let who = null;
        try { who = await store.getDoc("users", row.uid); } catch (err) { if (!err || err.code !== "permission-denied") { toast(friendlyError(err), "err"); return false; } }
        if (!who || who.status !== "active") { toast(`${row.name}'s account is not active any more, so they can't be booked. Nothing was saved.`, "err"); return false; }
    }
    if (state && onShow) {   // asked of the database itself (1 read), not of this device's list
        try {
            const theirs = await store.getAll("jobs", { where: [["crewUids", "array-contains", row.uid], ["date", "==", date]] });
            const other = theirs.find(x => x.kind === "show" && !(draft.job && draft.job.id === x.id) && ["S", "C"].includes(crewStatus(x, row.uid)));
            if (other) { toast(`${row.name} is already on ${other.title} that day.`, "err"); return false; }
        } catch (err) { toast(friendlyError(err), "err"); return false; }
    }
    if (draft) {
        const add = draft.job || draft.fresh, [a, b] = spanOf(add.start, add.end);
        const hit = currentJobs.find(x => x.id !== add.id && ["S", "C"].includes(crewStatus(x, row.uid)) && (([c, d]) => a < d && c < b)(spanOf(x.start, x.end)));
        if (hit && !(await uiConfirm({ title: "These times overlap", confirmText: "Book anyway", message: `${row.name} is on ${hit.title} ${fmtRange(hit)}, and this runs ${fmtRange(add)}.` }))) return false;
    }
    // v7.3.2: the one show this day is for (availability.js › Hidden)
    const newId = draft && draft.fresh ? (ops.find(o => o.col === "jobs" && o.op === "set") || {}).id : null;
    const kept = !state || onShow ? null : currentJobs.find(x => x.kind === "show" && (!draft || ["S", "C"].includes(crewStatus(x, row.uid))));
    const showId = onShow ? (draft.job ? draft.job.id : newId) : kept ? kept.id : null;
    const place = !state ? { day, free: "*" } : showId ? { day, take: showId } : null;
    const what = jobsAfter.map(j => `${j.title} (${(draft && (draft.job === j || (draft.fresh && j.title === draft.fresh.title))) ? draft.role : crewRoleOf(j, row.uid)})`).join(", ");
    // The day as it was saved: "Confirmed" stays when it was confirmed meanwhile and this only adds a show or call to it.
    let saved = dayKind;
    const logDay = (from, to) => {
        saved = to;
        return makeLog(to === "C" ? "Booking confirmed" : to === "S" ? "Soft booked" : "Booking cleared", { label: `${row.name} · ${fmtDay(m, day)}` },
            [{ field: "booking", from: AV_STATE[from], to: AV_STATE[to] }], what);
    };
    try { ops.push(dayStateOp(row, day, dayKind, m, !!(state && onShow), place, { adding: !!draft, log: logDay, now, moved: ops.some(o => o.moved) })); }
    catch (err) { toast(friendlyError(err), "err"); return false; }
    try {
        await Hidden.save([...ops, ...logs]);
        sendNotes(ops);
        Roster.push(m);
        toast(`${row.name} · ${fmtDay(m, day)}: ${AV_STATE[saved]}${what ? " · " + what : ""}`);
        return true;
    } catch (err) { toast(friendlyError(err), "err"); return false; }
}

// B7: a job's crew is changed on the stored record (read inside the save: 1 read), so two bookers at once don't drop
// each other's people. entry = the person's crew entry to add / replace, or null to take them off. The job's shared
// sign-out list gets the same crew (the rules check it matches the job).
// K2: a show deleted meanwhile refuses the whole save when someone is being added to it (taking someone off stays silent).
const SHOW_GONE = "That show was deleted a moment ago, so nothing was saved. Close this and check the list.";
// Someone who is on it already keeps what is stored for them (call times, intern, gear note); only what entry says is changed.
function jobCrewOp(jobId, uid, entry) {
    return { op: "read", reads: [["jobs", jobId]], build: ([d]) => {
        if (!d) { if (entry) throw new Error(SHOW_GONE); return []; }
        const had = (d.crew || []).find(c => c.uid === uid);
        const crew = had && entry ? d.crew.map(c => c === had ? { ...had, ...entry, ...(had.st === "C" ? { st: "C" } : {}) } : c) : (d.crew || []).filter(c => c.uid !== uid).concat(entry ? [entry] : []);
        const crewUids = entry ? uniq([...(d.crewUids || []), uid]) : (d.crewUids || []).filter(u => u !== uid);
        return [{ op: "update", col: "jobs", id: jobId, data: { crew, crewUids, updatedBy: myEmail(), updatedAt: nowIso() } }, ...jobShowCrewOps(jobId, crewUids)];
    } };
}

// v7.3.4: only someone's Soft / Confirmed on a show or call. The rest of their entry stays as it is stored (before, this screen's older copy
// of it went back in). onlyIfNone = an entry saved before v7.0 gets the status it already follows; one that has its own is left alone.
function jobStOp(j, uid, name, st, onlyIfNone) {
    return { op: "read", moved: !onlyIfNone, reads: [["jobs", j.id]], build: ([d]) => {
        const e = d && (d.crew || []).find(c => c.uid === uid);
        if (!e) { if (onlyIfNone) return []; throw new Error(d ? `${name} was taken off ${j.title} a moment ago, so nothing was saved. Close this and check the grid.` : SHOW_GONE); }
        if (onlyIfNone ? ["S", "C"].includes(e.st) : e.st === st) return [];
        return [{ op: "update", col: "jobs", id: j.id, data: { crew: d.crew.map(c => c === e ? { ...e, st } : c), updatedBy: myEmail(), updatedAt: nowIso() } }];
    } };
}

// The avail-doc write that sets one person's day to soft / confirmed / cleared in month m.
// B7: when their month record is loaded here, only this day is added to / removed from the stored lists, so a change someone
// else saved meanwhile stays. B8: when it isn't loaded here, the record is read inside the save (1 read).
// K5: mustBeFree = the save is refused if the stored record has the day booked by a save this device has not seen (read inside the save, 1 read).
// place (v7.3.2) = what happens to the day's one show, see availability.js › Hidden.
// edit = { adding, log, now, moved } (saveDay): now = what was stored when they pressed Save (dayNow), moved = the status of a show changed, so they
// are told even if the day as a whole stays what it was.
//  the day is decided on the stored record. A confirmed day stays confirmed when something is added to it
// (adding), and is not changed by someone whose screen doesn't show it as confirmed yet. log(from, to) makes the log line.
function dayStateOp(row, day, kind, m, mustBeFree, place, edit) {
    m = m || availMonth;
    const d = row.doc, id = d ? d.id : `${row.uid}_${m}`;
    const stamp = { updatedAt: nowIso(), updatedBy: myEmail() };
    const change = { soft: kind === "S" ? Fv.union(day) : Fv.remove(day), conf: kind === "C" ? Fv.union(day) : Fv.remove(day), withdrawn: Fv.remove(day),
        ...(kind ? { avail: Fv.union(day) } : {}), ...stamp };
    const first = { uid: row.uid, month: m, name: row.name, casualId: row.casualId || "", avail: [day], soft: kind === "S" ? [day] : [], conf: kind === "C" ? [day] : [], withdrawn: [], ...stamp };   // no record yet
    // A booking change for someone: the Shows Sheet script may email them (it checks the saved state first).
    // K2: the notice is held on the op and handed to Roster only once the save went through (sendNotes), so a refused
    // save leaves nothing queued.
    const notes = [];
    const note = was => { if (was !== kind && (["S", "C"].includes(was) || kind)) notes.push({ uid: row.uid, month: m, day: +day, now: kind || "-" }); };
    if (d && !mustBeFree && !edit) { note(dayState(d, day)); return { op: "update", col: "avail", id, data: change, notes, book: m, place }; }
    return { op: "read", book: m, place, reads: [["avail", id], ...(edit && edit.now ? edit.now.reads : [])], notes, build: ([cur, ...docs]) => {
        notes.length = 0;               // a transaction that is tried again builds again
        const gone = x => ((x && x.withdrawn) || []).includes(day);
        if (kind && gone(cur) && !gone(d)) throw new Error(`${row.name} withdrew from that day a moment ago, so nothing was saved. Close this and check the grid.`);
        if (mustBeFree && ["S", "C"].includes(dayState(cur, day)) && (!["S", "C"].includes(dayState(d, day)) || cur.updatedAt !== d.updatedAt))
            throw new Error(`${row.name} was booked on that day a moment ago. Check the grid.`);
        if (edit) {
            if (edit.now) edit.now.check(row.uid, cur, docs);
            const was = dayState(cur, day), sure = was === "C" && kind !== "C";
            if (sure && !edit.adding && dayState(d, day) !== "C") throw new Error(`${row.name} was confirmed for that day a moment ago, so nothing was changed. Check the grid.`);
            const to = sure && edit.adding ? "C" : kind, said = [edit.log(was, to)];
            if (to !== kind) return [{ op: "update", col: "avail", id, data: { withdrawn: Fv.remove(day), avail: Fv.union(day), ...stamp } }, ...said];
            if (!cur && !kind) return said;
            if (was === kind && kind && edit.moved) notes.push({ uid: row.uid, month: m, day: +day, now: kind }); else note(was);
            if (cur) return [{ op: "update", col: "avail", id, data: change }, ...said];
            return [{ op: "set", col: "avail", id, data: first }, ...said];
        }
        if (cur) { const was = dayState(cur, day); if (!kind && !["S", "C"].includes(was)) return []; note(was); return [{ op: "update", col: "avail", id, data: change }]; }
        if (!kind) return [];
        note("");
        return [{ op: "set", col: "avail", id, data: first }];
    } };
}
// v7.3.4: some people's day as the database has it now, for a save that takes someone off, clears or softens them. Going by the lists on this
// screen, an old one could clear a day that is Confirmed for another show by now. check() is for inside the save: if the person's record or
// one of that day's shows was changed after this was read, the save stops (dayMoved) and freshly() starts again from the new state.
async function dayNow(j, uids) {
    const rows = new Map(await Promise.all(uids.map(async u => [u, await Hidden.record(`${u}_${j.month}`)])));
    const jobs = await store.getAll("jobs", { where: [["date", "==", j.date]] });      // after the records: a booking in between then shows as a changed record
    const others = jobs.filter(x => x.id !== j.id && uids.some(u => (x.crewUids || []).includes(u)));
    return { rows, job: jobs.find(x => x.id === j.id) || null, others, reads: others.map(x => ["jobs", x.id]),
        check(uid, cur, docs) {
            if (stampOf(cur) !== stampOf(rows.get(uid)) || others.some((x, i) => !docs[i] || docs[i].updatedAt !== x.updatedAt))
                throw Object.assign(new Error("Someone else changed that day a moment ago, so nothing was saved. Check it and try again."), { dayMoved: true });
            return docs.filter(x => (x.crewUids || []).includes(uid));
        } };
}
const stampOf = d => (d && d.updatedAt) || "";
async function freshly(fn) {
    for (let left = 2; ; left--) { try { return await fn(); } catch (err) { if (!left || !err || !err.dayMoved) throw err; } }
}
// What a day is from the shows and calls a person is on (as stored). An entry without its own status, saved before v7.0, follows the day.
const dayKindOf = (jobs, uid, was) => { const st = jobs.map(x => { const e = (x.crew || []).find(c => c.uid === uid); return e && ["S", "C"].includes(e.st) ? e.st : e ? was : ""; }); return st.includes("C") ? "C" : st.includes("S") ? "S" : ""; };
// Someone comes off a show or call: their day takes the status of what is left, or is given back.
// Worked out on the stored records (now = dayNow); a day that is not booked any more, or that is another show's by now, is left alone.
function leaveDayOp(uid, j, now) {
    const day = jobDay(j), m = j.month, id = `${uid}_${m}`, notes = [], stamp = { updatedAt: nowIso(), updatedBy: myEmail() };
    return { op: "read", book: m, place: { day, free: j.id }, reads: [["avail", id], ...now.reads], notes, build: ([cur, ...docs]) => {
        notes.length = 0;
        const left = now.check(uid, cur, docs), was = dayState(cur, day), holds = ((cur && cur.shows) || {})[day], held = !!cur && holds === j.id;
        if (cur && j.kind === "show" && holds && !held && !left.some(x => x.id === holds)) return [];
        const kind = ["S", "C"].includes(was) ? dayKindOf(left, uid, was) : "";
        if (!cur || ((!["S", "C"].includes(was) || was === kind) && !held)) return [];
        if (!["S", "C"].includes(was) || was === kind) return [{ op: "update", col: "avail", id, data: stamp }];      // only the show's place is given back
        notes.push({ uid, month: m, day: +day, now: kind || "-" });
        return [{ op: "update", col: "avail", id, data: { soft: kind === "S" ? Fv.union(day) : Fv.remove(day), conf: kind === "C" ? Fv.union(day) : Fv.remove(day), withdrawn: Fv.remove(day), ...stamp } }];
    } };
}
// K2: booking notices of a save, handed to Roster once it has gone through.
const sendNotes = ops => ops.forEach(o => (o.notes || []).forEach(n => Roster.note(n)));

async function removeFromJob(j, uid, name) {
    if (!j) return false;
    const others = jobsOfPerson(uid, j.date).filter(x => x.id !== j.id);
    const m = j.month, day = jobDay(j);
    if (!mayConfirm() && crewStatus(j, uid) === "C") { toast(CONFIRM_OFF, "err", 8000); return false; }
    if (!(await uiConfirm({ title: `Take ${name} off ${j.title}?`, confirmText: "Remove", danger: true,
        message: others.length ? `They stay booked for ${others.map(x => x.title).join(", ")} that day.` : `${fmtDay(m, day)} goes back to "available" for them.` }))) return false;
    try {
        const ops = await freshly(async () => {
            // Asked again now (that day's shows and their own record): someone may have booked them on something else while the question was open.
            const now = await dayNow(j, [uid]);
            if (!now.job || !(now.job.crewUids || []).includes(uid)) return null;
            const all = [jobCrewOp(j.id, uid, null), leaveDayOp(uid, j, now)];
            await commitOps([...all, makeLog("Removed from show", { label: `${name} · ${j.title}` }, [], fmtDay(m, day))]);
            return all;
        });
        if (!ops) { toast(`${name} was already taken off ${j.title}`); return true; }
        sendNotes(ops);
        Roster.push(m);
        toast(`${name} removed from ${j.title}`);
        return true;
    } catch (err) { toast(friendlyError(err), "err"); return false; }
}

// ---------- edit a show / call for everyone booked on it (or create one with nobody yet) ----------
// v7.1.1: how each box of the Edit window is compared and shown. venue and venues are one box.
const JOB_FIELDS = {
    title: { label: "Name", keys: ["title"] }, start: { label: "Start", keys: ["start"], show: d => fmtTime(d.start) }, end: { label: "End", keys: ["end"], show: d => fmtTime(d.end) },
    venue: { label: "Venue", keys: ["venue", "venues"], show: d => d.venue || "" }, breakH: { label: "Break", keys: ["breakH"], show: d => +d.breakH ? `${+d.breakH}H` : "No break", log: "break" },
    notes: { label: "Notes", keys: ["notes"] }, gearPlan: { label: "Gear pre-list", keys: ["gearPlan"], show: d => planText(d.gearPlan), log: "gear pre-list" },
    sheetNote: { label: "Line under the show in the Sheet", keys: ["sheetNote"] }, ctOk: { label: "Call time confirmed", keys: ["ctOk"], show: d => d.ctOk ? "Ticked" : "Not ticked", log: "call time confirmed" },
    showSt: { label: "Show status", keys: ["showSt"], show: d => d.showSt === "C" ? "Confirmed" : "Not confirmed", log: "show status" },
    manpower: { label: "Manpower needed", keys: ["manpower"], show: d => (d.manpower || []).map(x => `${num0(x.qty)} ${x.role}`).join(", ") }
};
// The gear pre-list is a table: quantity, equipment, remarks. Each row is stored as one line, "4x SM58 | with stands", so lists made before
// (and an app that is still an older version) read it too. "4x SM58" or "SM58 x4" is 4 of SM58; a line without a number is 1.
const PLAN_ROWS = 60;
function planRow(line) {
    const [main, ...rest] = String(line || "").split("|"), t = main.trim();
    const m = /^(\d{1,3})\s*[x×*]\s*(.+)$/i.exec(t), n = m ? null : /^(.+?)\s+[x×]\s*(\d{1,3})$/i.exec(t);
    return { qty: lineQty(m ? m[1] : n ? n[2] : 1), name: (m ? m[2] : n ? n[1] : t).trim(), note: rest.join("|").trim() };
}
const planRows = plan => (plan || []).map(planRow).filter(r => r.name);
const planLine = r => `${lineQty(r.qty)}x ${String(r.name).replace(/\|/g, "/").trim().slice(0, 80)}${String(r.note || "").trim() ? ` | ${String(r.note).trim().slice(0, 80)}` : ""}`;
const planText = plan => planRows(plan).map(planLine).join("\n");
// (always one row to type in)
const planEditHtml = list => planTableHtml(list.length ? list : [{ qty: 1, name: "", note: "" }]);
const planTableHtml = rows => `<table class="data-table compact plan-table"><thead><tr><th>SN</th><th>Qty</th><th>Equipment</th><th>Remarks</th><th></th></tr></thead><tbody>${rows.map((r, i) => `<tr>
        <td class="plan-sn">${i + 1}</td>
        <td class="plan-qty"><input type="number" class="cell-input" min="1" max="999" value="${esc(r.qty)}" data-plan-qty="${i}" aria-label="Quantity, row ${i + 1}"></td>
        <td class="plan-name"><input type="text" class="cell-input" data-combo="equipment" autocomplete="off" maxlength="80" value="${esc(r.name)}" data-plan-name="${i}" placeholder="e.g. SM58" aria-label="Equipment, row ${i + 1}"></td>
        <td class="plan-note"><input type="text" class="cell-input" maxlength="80" value="${esc(r.note)}" data-plan-note="${i}" placeholder="Remarks" aria-label="Remarks, row ${i + 1}"></td>
        <td class="plan-rm"><button type="button" class="icon-btn" data-plan-rm="${i}" aria-label="Remove row ${i + 1}">✕</button></td></tr>`).join("")}</tbody></table>
    <button type="button" class="link-btn" data-plan-add>+ Add row</button>`;
const readPlan = root => [...root.querySelectorAll("[data-plan-name]")].map(el => { const i = el.dataset.planName, v = k => root.querySelector(`[data-plan-${k}="${i}"]`).value.trim(); return { qty: v("qty"), name: v("name"), note: v("note") }; });
function bindPlan(root, box) {
    box.addEventListener("click", e => {
        const add = e.target.closest("[data-plan-add]"), rm = e.target.closest("[data-plan-rm]");
        if (!add && !rm) return;
        const rows = readPlan(root);
        if (rm) rows.splice(+rm.dataset.planRm, 1);
        else if (rows.length >= PLAN_ROWS) return toast(`A pre-list holds up to ${PLAN_ROWS} rows.`, "err");
        else rows.push({ qty: 1, name: "", note: "" });
        const m = box.closest(".modal-backdrop"); if (m) m.dataset.typed = "1";
        box.innerHTML = planEditHtml(rows);
        if (add) { const all = box.querySelectorAll("[data-plan-name]"); all[all.length - 1].focus(); }
    });
}
const jobFieldText = (f, d) => JOB_FIELDS[f].show ? JOB_FIELDS[f].show(d) : String(d[f] || "");
// The boxes that were changed: { field: the values to store }. showSt0 = the status the window opened with.
function jobChangedFields(j, data, showSt0) {
    const out = {};
    Object.keys(JOB_FIELDS).forEach(f => {
        const was = f === "showSt" ? { showSt: showSt0 } : j;
        if (jobFieldText(f, was) !== jobFieldText(f, data)) out[f] = Object.fromEntries(JOB_FIELDS[f].keys.map(k => [k, data[k]]));
    });
    return out;
}
const CREW_FIELDS = { role: { label: "role" }, st: { label: "status", show: v => v ? CREW_STATUS[v] : "" }, ct: { label: "call times", show: fmtCallTimes }, intern: { label: "Intern", show: v => v ? "Ticked" : "Not ticked" }, gear: { label: "gear note" } };
const crewFieldText = (f, v) => CREW_FIELDS[f].show ? CREW_FIELDS[f].show(v) : String(v || "");
// People's own Soft / Confirmed on a show, saved with the show in one go. sts = { uid: "S" | "C" }. d = the show and rows = the month
// records as stored, read inside the save: someone who withdrew (or was taken off) a moment ago is left alone, and so is someone whose
// day belongs to another show. now (dayNow) + docs are needed when anyone goes to Soft: another booking that is confirmed keeps the day.
// Returns the uids left out.
function crewStatusWrites(d, sts, rows, notes, now, docs) {
    const day = d.date.slice(8, 10), writes = [], out = [];
    Object.keys(sts).forEach(uid => {
        const cur = rows[uid], was = dayState(cur, day), holds = ((cur && cur.shows) || {})[day];
        if (!["S", "C"].includes(was) || (d.kind === "show" && holds && holds !== d.id)) { out.push(uid); return; }
        // a person's day is Confirmed when any of their shows that day is, otherwise Soft
        const kind = sts[uid] === "C" || dayKindOf(now.check(uid, cur, docs), uid, was) === "C" ? "C" : "S";
        const e = (d.crew || []).find(c => c.uid === uid) || {}, own = ["S", "C"].includes(e.st) ? e.st : was;
        if (was !== kind || own !== sts[uid]) notes.push({ uid, month: d.month, day: +day, now: kind });      // told also when only this show's status changed
        if (was === kind) return;
        writes.push({ op: "update", col: "avail", id: cur.id, ...(d.kind === "show" ? { place: { day, fill: d.id } } : {}), data: { soft: kind === "S" ? Fv.union(day) : Fv.remove(day), conf: kind === "C" ? Fv.union(day) : Fv.remove(day),
            withdrawn: Fv.remove(day), avail: Fv.union(day), updatedAt: nowIso(), updatedBy: myEmail() } });
    });
    return { writes, out };
}
// The save of the Edit window. mine = jobChangedFields; patch = { uid: { role, st, ct, intern, gear, stIfNone } }.
// The show (and the month record of everyone whose status changes) is read inside the save. A box someone else changed
// since the window opened is only overwritten if the person says so: the save is refused with er.jobConflicts, settle()
// takes the answer for each, and the same op is saved again.
function jobEditOp(j, mine, patch, people) {
    const base = JSON.parse(JSON.stringify(j)), notes = [];
    mine = { ...mine }; patch = Object.fromEntries(Object.entries(patch).map(([u, p]) => [u, { ...p }]));
    const stUids = Object.keys(patch).filter(u => patch[u].st), entry = (d, uid) => (d.crew || []).find(c => c.uid === uid);
    const reads = [["jobs", j.id], ...stUids.map(u => ["avail", `${u}_${j.month}`])];
    let now = null;
    const op = { op: "read", book: j.month, notes, leftOut: [], reads,
        // before each try: what else the people who go to Soft are booked on that day
        async ready() { const soft = stUids.filter(u => (patch[u] || {}).st === "S"); now = soft.length ? await dayNow(j, soft) : null; op.reads = [...reads, ...(now ? now.reads : [])]; },
        build: ([d, ...av]) => {
            notes.length = 0; op.leftOut = [];
            if (!d) throw new Error(SHOW_GONE);
            const clash = [];
            Object.keys(mine).forEach(f => {
                const t = jobFieldText(f, d), m = jobFieldText(f, mine[f]);
                if (t !== jobFieldText(f, base) && t !== m) clash.push({ f, label: JOB_FIELDS[f].label, mine: m, theirs: t, stored: d });
            });
            Object.keys(patch).forEach(uid => {
                const e = entry(d, uid), b = entry(base, uid) || {};
                if (!e) return;            // taken off the show meanwhile: nothing to change for them
                Object.keys(CREW_FIELDS).filter(f => patch[uid][f] !== undefined).forEach(f => {
                    const t = crewFieldText(f, e[f]), m = crewFieldText(f, patch[uid][f]);
                    if (t !== crewFieldText(f, b[f]) && t !== m) clash.push({ f, uid, label: `${e.name}: ${CREW_FIELDS[f].label}`, mine: m, theirs: t, stored: d });
                });
            });
            if (clash.length) throw Object.assign(new Error("Someone else changed this show too."), { jobConflicts: clash });
            const rows = Object.fromEntries(stUids.map((u, i) => [u, av[i]]));
            const sts = Object.fromEntries(stUids.filter(u => (patch[u] || {}).st && entry(d, u)).map(u => [u, patch[u].st]));
            const { writes, out } = crewStatusWrites({ ...d, id: j.id }, sts, rows, notes, now, av.slice(stUids.length));
            const nameOf = uid => (people.find(c => c.uid === uid) || {}).name || "Someone";
            op.leftOut = [...out, ...stUids.filter(u => !entry(d, u))].map(nameOf);
            const touched = Object.keys(patch).some(u => entry(d, u));
            const data = { ...Object.assign({}, ...Object.values(mine)), updatedBy: myEmail(), updatedAt: nowIso() };
            if (touched) data.crew = (d.crew || []).map(c => {
                if (!patch[c.uid] || out.includes(c.uid)) return c;
                const { stIfNone, ...p } = patch[c.uid];
                return { ...c, ...p, ...(stIfNone && !p.st && !["S", "C"].includes(c.st) ? { st: stIfNone } : {}) };
            });
            return [{ op: "update", col: "jobs", id: j.id, data }, ...writes];
        },
        settle(c, keepMine) {
            if (keepMine) {              // theirs has been seen: it no longer counts as a surprise
                if (c.uid) { const b = entry(base, c.uid), e = entry(c.stored, c.uid); if (b) b[c.f] = e[c.f]; else (base.crew = base.crew || []).push({ ...e }); }
                else JOB_FIELDS[c.f].keys.forEach(k => { base[k] = c.stored[k]; });
            } else if (c.uid) { delete patch[c.uid][c.f]; if (!Object.keys(patch[c.uid]).length) delete patch[c.uid]; }
            else { delete mine[c.f]; op.dropped.push(JOB_FIELDS[c.f].log || c.f); }
        },
        dropped: [],                     // boxes where theirs was kept, by the name the activity log uses
        empty: () => !Object.keys(mine).length && !Object.keys(patch).length };
    return op;
}

function openJobEditor(j, preset) {
    if (!mayJobs()) return toast("Creating and editing shows is not ticked for your account.", "err");
    const isNew = !j;
    const kind0 = j ? j.kind : (preset && preset.kind) || "show";
    let manpower = j ? (j.manpower || []).map(x => ({ ...x })) : [{ role: "", qty: 1 }];
    const showSt0 = j ? showStatusOf(j) : "S";
    // v7.1.1: someone who withdrew ("W") or whose booking was cleared ("R") is shown as such and left exactly as they are:
    // no status to pick, not in "Confirm all" or "Show status", not counted as booked, nothing saved for them.
    const isLive = c => c._st === "S" || c._st === "C";
    let crew = j ? (j.crew || []).map(c => ({ ...c, _st: crewStatus(j, c.uid), _ct: fmtCallTimes(c.ct) })) : [];
    const live = () => crew.filter(isLive), live0 = live().length;
    const mpHtml = () => manpower.map((x, i) => `<div class="mp-row">
        <input type="text" data-combo="crewRole" value="${esc(x.role)}" data-mp-role="${i}" placeholder="Role" aria-label="Role">
        <input type="number" min="1" max="99" value="${num0(x.qty)}" data-mp-qty="${i}" aria-label="How many">
        <button type="button" class="icon-btn" data-mp-rm="${i}" aria-label="Remove">✕</button></div>`).join("");
    // v7.0: per person on THIS show: status (Soft / Confirmed), own call times, Intern tick and a gear note ("x2 HH"); they print in the Shows Sheet.
    const crewHtml = () => crew.length ? `<div class="table-wrap"><table class="data-table compact"><thead><tr><th>Person</th><th>Role</th><th>Status</th><th>Call times <span class="muted small">(optional)</span></th><th>Intern</th><th>Gear note</th></tr></thead><tbody>${crew.map((c, i) => !isLive(c) ? `<tr class="je-off">
        <td>${esc(c.name)} <span class="u-sub mono">${esc(c.casualId || "")}</span></td><td><span class="role-pill">${esc(c.role)}</span></td>
        <td colspan="4"><span class="chip cs-${c._st}">${CREW_STATUS[c._st]}</span> <span class="muted small">Left as they are. To book them again, use “Booking…” beside their name in the Shows list.</span></td></tr>` : `<tr>
        <td>${esc(c.name)} <span class="u-sub mono">${esc(c.casualId || "")}</span></td>
        <td><input type="text" class="cell-input" data-combo="crewRole" data-crew-role="${i}" value="${esc(c.role)}" aria-label="Role of ${esc(c.name)}"></td>
        <td>${j ? `<select class="cell-input" data-crew-st="${i}" ${mayConfirm() ? "" : "disabled"} aria-label="Status of ${esc(c.name)}"><option value="S" ${c._st === "S" ? "selected" : ""}>Soft</option><option value="C" ${c._st === "C" ? "selected" : ""}>Confirmed</option></select>` : ""}</td>
        <td><input type="text" class="cell-input" data-crew-ct="${i}" value="${esc(c._ct)}" placeholder="e.g. 0330-1200" aria-label="Call times of ${esc(c.name)}"></td>
        <td><input type="checkbox" data-crew-intern="${i}" ${c.intern ? "checked" : ""} aria-label="${esc(c.name)} is an intern"></td>
        <td><input type="text" class="cell-input" data-crew-gear="${i}" maxlength="40" value="${esc(c.gear || "")}" placeholder="e.g. x2 HH" aria-label="Gear note for ${esc(c.name)}"></td></tr>`).join("")}</tbody></table></div>
        ${j && live().length && mayConfirm() ? `<div class="form-actions" style="justify-content:flex-start"><button type="button" class="btn btn-sm" id="je-confirm-all">Confirm all</button></div>` : ""}` : `<p class="muted small">Nobody booked yet - book people from the roster grid or with “Add person” in the Shows list.</p>`;
    showModal({
        title: isNew ? `New ${JOB_KIND[kind0].toLowerCase()}` : `${esc(j.title)} · ${esc(fmtDay(j.month, jobDay(j)))}`, size: "lg", body: `
        <form id="je-form" class="form-stack" novalidate>
            ${isNew ? `<div class="seg-tabs" role="tablist"><button type="button" class="seg-tab ${kind0 === "show" ? "active" : ""}" data-je-kind="show">Show</button><button type="button" class="seg-tab ${kind0 === "maint" ? "active" : ""}" data-je-kind="maint">Maintenance call</button></div>` : ""}
            <div class="form-grid">
                <div class="field span2"><label for="je-title">${kind0 === "show" ? "Show name" : "Call name"} *</label><input type="text" id="je-title" data-combo="${kind0 === "show" ? "jobTitle" : "maintTitle"}" value="${esc(j ? j.title : kind0 === "maint" ? "Maintenance call" : "")}" autocomplete="off"></div>
                <div class="field"><label for="je-date">Date *</label><input type="date" id="je-date" value="${esc(j ? j.date : (preset && preset.date) || today())}"></div>
                <div class="field"><label for="je-start">Start *</label><input type="text" id="je-start" data-combo="jobTime" value="${esc(j ? fmtTime(j.start) : "")}" placeholder="e.g. 1400" autocomplete="off"></div>
                <div class="field"><label for="je-end">End *</label><input type="text" id="je-end" data-combo="jobTime" value="${esc(j ? fmtTime(j.end) : "")}" placeholder="e.g. 1700" autocomplete="off"></div>
                ${breakSelectHtml("je-break", j ? j.breakH : 0)}
                ${venuePickerHtml("je-venue", "Venue", kind0 === "show")}
                <div class="field span2"><label>Manpower needed *</label><div id="je-mp">${mpHtml()}</div><button type="button" class="link-btn" id="je-mp-add">+ Add role</button></div>
                <div class="field span2"><label for="je-notes">Notes</label><input type="text" id="je-notes" maxlength="200" value="${esc(j ? j.notes || "" : "")}"></div>
                <div class="field span2"><label>Gear pre-list <span class="muted small">(optional. The crew see it, and it fills in their list when they sign gear out)</span></label><div id="je-gearplan">${planEditHtml(j ? planRows(j.gearPlan) : [])}</div></div>
                <div class="field"><label for="je-showst">Show status</label><select id="je-showst" ${mayConfirm() ? "" : "disabled"}><option value="S" ${showSt0 === "S" ? "selected" : ""}>Not confirmed (everyone Soft)</option><option value="C" ${showSt0 === "C" ? "selected" : ""}>Confirmed (everyone Confirmed)</option></select></div>
                <div class="field span2"><label class="switch-row"><input type="checkbox" id="je-ctok" ${j && j.ctOk ? "checked" : ""}><span>Call time confirmed<span class="muted small">Until ticked, the Shows Sheet shows TBC on the time line</span></span></label></div>
                <div class="field span2"><label for="je-sheetnote">Line under the show in the Sheet <span class="muted small">(optional, e.g. musician bringing own KB)</span></label><input type="text" id="je-sheetnote" maxlength="80" value="${esc(j ? j.sheetNote || "" : "")}"></div>
            </div>
            ${isNew ? "" : `<div><h4 class="dm-h">Booked (${live0})</h4><div id="je-crew">${crewHtml()}</div></div>`}
            <p id="je-error" class="error-msg hidden"></p>
            <div class="form-actions">
                ${isNew ? "" : `${can("avail", "jobsDelete") ? `<button type="button" class="btn btn-danger" id="je-delete">Delete ${j.kind === "show" ? "show" : "call"}</button>` : ""}
                    <button type="button" class="btn" id="je-repeat" style="margin-right:auto">Repeat on other dates…</button>`}
                <button type="button" class="btn btn-ghost" data-close>Cancel</button>
                <button type="submit" class="btn btn-primary">${isNew ? "Create" : live0 > 1 ? `Save for all ${live0}` : "Save"}</button>
            </div>
        </form>`,
        onMount(root) {
            const $r = s => root.querySelector(s);
            const err = msg => { $r("#je-error").textContent = msg || ""; $r("#je-error").classList.toggle("hidden", !msg); };
            let kind = kind0;
            const vpE = venuePicker(root, "je-venue");
            vpE.set(jobVenueList(j));
            bindPlan(root, $r("#je-gearplan"));
            root.addEventListener("click", async e => {
                const k = e.target.closest("[data-je-kind]");
                if (k) { closeDynModal(); return openJobEditor(null, { ...(preset || {}), kind: k.dataset.jeKind, date: $r("#je-date").value }); }
                if (e.target.id === "je-mp-add") { manpower.push({ role: "", qty: 1 }); $r("#je-mp").innerHTML = mpHtml(); return; }
                const rm = e.target.closest("[data-mp-rm]");
                if (rm) { manpower.splice(+rm.dataset.mpRm, 1); $r("#je-mp").innerHTML = mpHtml(); return; }
                if (e.target.id === "je-confirm-all") { live().forEach(c => { c._st = "C"; c._touched = true; }); $r("#je-crew").innerHTML = crewHtml(); return; }
                if (e.target.id === "je-repeat") { closeDynModal(); return openRepeatJob(j); }
                if (e.target.id === "je-delete") {
                    if (!(await uiConfirm({ title: `Delete ${j.title}?`, danger: true, confirmText: "Delete",
                        message: crew.length ? `${plural(crew.length, "person")} come off it. Anyone with nothing else that day goes back to "available".` : "Nobody is booked on it." }))) return;
                    if (await deleteJob(j)) closeDynModal();
                }
            });
            root.addEventListener("input", e => {
                const r = e.target.dataset.mpRole, q = e.target.dataset.mpQty, c = e.target.dataset.crewRole;
                if (r !== undefined) manpower[+r].role = e.target.value.trim().toUpperCase();
                if (q !== undefined) manpower[+q].qty = Math.max(1, parseInt(e.target.value, 10) || 1);
                if (c !== undefined) crew[+c].role = e.target.value.trim().toUpperCase();
                const ct = e.target.dataset.crewCt, gear = e.target.dataset.crewGear;
                if (ct !== undefined) crew[+ct]._ct = e.target.value;
                if (gear !== undefined) crew[+gear].gear = e.target.value.trim();
            });
            root.addEventListener("change", e => {
                const c = e.target.dataset.crewRole; if (c !== undefined) crew[+c].role = e.target.value.trim().toUpperCase();
                if (e.target.id === "je-showst") { live().forEach(x => { x._st = e.target.value; x._touched = true; }); const box = $r("#je-crew"); if (box) box.innerHTML = crewHtml(); return; }
                const st = e.target.dataset.crewSt, iv = e.target.dataset.crewIntern;
                if (st !== undefined) { crew[+st]._st = e.target.value; crew[+st]._touched = true; }
                if (iv !== undefined) crew[+iv].intern = e.target.checked;
            });
            // v5.4: picking a name used before fills in its last times, venue, manpower and notes (change any of them, e.g. the date).
            if (isNew) root.addEventListener("combo:pick", e => {
                if (e.target.id !== "je-title") return;
                const past = latestJobNamed(kind, e.target.value);
                if (!past) return;
                $r("#je-start").value = fmtTime(past.start); $r("#je-end").value = fmtTime(past.end); if ($r("#je-break")) $r("#je-break").value = String(+past.breakH || 0);
                if (past.venue) vpE.set(jobVenueList(past));
                $r("#je-notes").value = past.notes || "";
                manpower = (past.manpower || []).map(x => ({ ...x })); $r("#je-mp").innerHTML = mpHtml();
                toast(`Filled in from ${past.title} on ${fmtDay(past.month, jobDay(past))} - change anything you need`);
            });
            onSubmit($r("#je-form"), async e => {
                e.preventDefault();
                const title = $r("#je-title").value.trim(), date = $r("#je-date").value;
                const start = parseTime($r("#je-start").value), end = parseTime($r("#je-end").value), venues = vpE.get(), venue = fmtVenues(venues);
                if (!title) return err("Give it a name.");
                if (!date) return err("Pick the date.");
                if (!start) return err("Start time: e.g. 1400.");
                if (!end) return err("End time: e.g. 1700 (0000 = midnight).");
                if (kind === "show" && !venue) return err("Choose the venue.");
                if (live().some(c => !c.role)) return err("Every booked person needs a role.");
                { const mpErr = manpowerProblem(manpower, j ? (j.manpower || []).map(x => x.role) : []); if (mpErr) return err(mpErr); }
                if (!isNew && date !== j.date) return err("To move a show to another date, create it on the new date and book people there.");
                // v7.0: what changed per person on this show (role, status, own call times, intern, gear note)
                const crewPatch = {};
                if (!isNew) for (let i = 0; i < crew.length; i++) {
                    const c = crew[i];
                    if (!isLive(c)) continue;
                    const o = (j.crew || []).find(x => x.uid === c.uid) || {}, p = {};
                    if (c.role !== o.role) p.role = c.role;
                    const now = crewStatus(j, c.uid);
                    if (c._touched && c._st !== now) p.st = c._st;
                    else if (!["S", "C"].includes(o.st) && ["S", "C"].includes(now)) p.stIfNone = now;   // an older entry gets its own status written the first time the show is saved
                    const ct = parseCallTimes(c._ct);
                    if (ct.error) return err(`${c.name}: ${ct.error}`);
                    if (fmtCallTimes(ct.list) !== fmtCallTimes(o.ct)) p.ct = ct.list;
                    if (!!c.intern !== !!o.intern) p.intern = !!c.intern;
                    if ((c.gear || "") !== (o.gear || "")) p.gear = c.gear || "";
                    if (Object.keys(p).length) crewPatch[c.uid] = p;
                }
                const data = { title, start, end, venue, venues, breakH: +$r("#je-break").value || 0, notes: $r("#je-notes").value.trim(), gearPlan: readPlan(root).filter(r => r.name).slice(0, PLAN_ROWS).map(planLine), sheetNote: $r("#je-sheetnote").value.trim(), ctOk: !!$r("#je-ctok").checked, showSt: $r("#je-showst").value === "C" ? "C" : "S", manpower: manpower.filter(x => x.role).map(x => ({ role: x.role, qty: x.qty })),
                    updatedBy: myEmail(), updatedAt: nowIso() };
                { const bad = isNew && jobDateProblem([date]); if (bad) return err(bad); }
                // (an existing show: only when its times were changed)
                if ((isNew || start !== j.start || end !== j.end) && !(await jobDatesOk(isNew ? [date] : [], start, end, "save it"))) return;
                if (isNew && await alreadySaved("jobs")) { closeDynModal(); return toast(`${title} created`); }
                const ops = [];
                let editOp = null;
                if (isNew) ops.push({ op: "set", col: "jobs", sched: true, id: formId("jobs"), data: { ...data, kind, date, month: date.slice(0, 7), crew: [], crewUids: [], createdBy: myEmail(), createdAt: nowIso() } });
                else {
                    const changes = [];
                    ["title", "start", "end", "venue", "notes", "sheetNote"].forEach(k => { if ((j[k] || "") !== data[k]) changes.push({ field: k, from: j[k] || "", to: data[k] }); });
                    if (JSON.stringify(j.manpower || []) !== JSON.stringify(data.manpower)) changes.push({ field: "manpower", from: (j.manpower || []).map(x => x.qty + x.role).join(" "), to: data.manpower.map(x => x.qty + x.role).join(" ") });
                    if (planText(j.gearPlan) !== planText(data.gearPlan)) changes.push({ field: "gear pre-list", from: (j.gearPlan || []).length + " lines", to: data.gearPlan.length + " lines" });
                    if (showSt0 !== data.showSt) changes.push({ field: "show status", from: showSt0 === "C" ? "Confirmed" : "Not confirmed", to: data.showSt === "C" ? "Confirmed" : "Not confirmed" });
                    if (!!j.ctOk !== data.ctOk) changes.push({ field: "call time confirmed", from: j.ctOk ? "yes" : "no", to: data.ctOk ? "yes" : "no" });
                    if ((+j.breakH || 0) !== data.breakH) changes.push({ field: "break", from: (+j.breakH || 0) + "H", to: data.breakH + "H" });
                    const people = live(), roleChanges = people.filter(c => crewPatch[c.uid] && crewPatch[c.uid].role !== undefined);
                    // Only what was changed in this window is saved; the rest of the show stays as it is stored.
                    const mine = jobChangedFields(j, data, showSt0);
                    if (!Object.keys(mine).length && !Object.keys(crewPatch).length) return closeDynModal();
                    if (changes.length && people.length > 1 && !(await uiConfirm({ title: `Update ${j.title} for everyone?`, confirmText: `Update all ${people.length}`,
                        message: `${changes.map(c => `${c.field}: ${c.field === "start" || c.field === "end" ? fmtTime(c.from) : c.from || "(blank)"} → ${c.field === "start" || c.field === "end" ? fmtTime(c.to) : c.to || "(blank)"}`).join("\n")}\n\nEveryone booked sees the new details:\n${people.map(c => "• " + c.name).join("\n")}` }))) return;
                    editOp = jobEditOp(j, mine, crewPatch, people);
                    ops.push(editOp);
                    ops.push(makeLog("Show details changed", { label: `${title} · ${fmtDay(j.month, jobDay(j))}` }, changes.map(c => ({ field: c.field, from: String(c.from), to: String(c.to) })),
                        `${plural(people.length, "person")} updated${roleChanges.length ? ` · roles: ${roleChanges.map(c => `${c.name} ${c.role}`).join(", ")}` : ""}${Object.values(crewPatch).some(p => p.st) ? " · status changed" : ""}`));
                }
                ops.push(...listAddOps({ [kind === "show" ? "titles" : "maintTitles"]: [title], roles: [...data.manpower.map(x => x.role), ...live().map(c => c.role)], times: [start, end] }));
                if (venue && typeof venuesAddOps === "function") ops.push(...venuesAddOps(venues));
                if (isNew) ops.push(makeLog(kind === "show" ? "Show created" : "Maintenance call created", { label: `${title} · ${fmtDay(date.slice(0, 7), date.slice(8))}` }, [], `${fmtTime(start)}–${fmtTime(end)}${venue ? " @ " + venue : ""}`));
                try {
                    // Someone else changed the same box while this window was open: show both and let the person choose, then save again.
                    for (;;) {
                        try { await freshly(async () => { if (editOp) await editOp.ready(); await commitOps(ops); }); break; }
                        catch (er) {
                            if (!er || !er.jobConflicts || !editOp) throw er;
                            for (const c of er.jobConflicts) editOp.settle(c, await uiConfirm({ title: `Someone else changed “${c.label}”`, confirmText: "Keep mine", cancelText: "Keep theirs",
                                message: `While you had this show open, someone else changed it too.\n\nYours: ${c.mine || "(blank)"}\nTheirs: ${c.theirs || "(blank)"}` }));
                            if (editOp.empty()) { closeDynModal(); return toast("Nothing of yours left to save: theirs was kept."); }
                            ops.filter(o => o.col === "logs").forEach(o => { o.data.changes = (o.data.changes || []).filter(x => !editOp.dropped.includes(x.field)); });
                        }
                    }
                    sendNotes(ops);
                    Roster.push(isNew ? date.slice(0, 7) : j.month);
                    closeDynModal();
                    const left = editOp ? editOp.leftOut : [];
                    toast(isNew ? `${title} created` : `${title} updated${live0 > 1 ? ` for ${plural(live0, "person")}` : ""}`);
                    if (left.length) toast(`${left.join(", ")} withdrew or came off this show a moment ago, so nothing was changed for them.`, "err", 8000);
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
}

// v7.3.5: a date or time that is probably a slip is asked about before it is saved; one the Shows Sheet can't hold is refused.
const JOB_YEARS = [2020, 2035];
const realDay = d => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ""), x = m && new Date(Date.UTC(+m[1], m[2] - 1, +m[3])); return !!x && x.getUTCMonth() === m[2] - 1 && x.getUTCDate() === +m[3]; };
function jobDateProblem(dates) {
    const bad = dates.find(d => !realDay(d) || +d.slice(0, 4) < JOB_YEARS[0] || +d.slice(0, 4) > JOB_YEARS[1]);
    return bad ? `${bad} can't be right. Shows can be from ${JOB_YEARS[0]} to ${JOB_YEARS[1]}.` : "";
}
const jobMinutes = (start, end) => { const min = t => t === "23:59" ? 1440 : +t.slice(0, 2) * 60 + +t.slice(3), n = min(end) - min(start); return n > 0 ? n : n + 1440; };
function jobDoubts(dates, start, end) {
    const out = [], old = dates.filter(d => d < today()), last = addMonths(thisMonth(), monthsAhead() - 1), far = dates.filter(d => d.slice(0, 7) > last), n = start && end ? jobMinutes(start, end) : 0;
    if (old.length) out.push(`${old.map(fmtDate).join(", ")} ${old.length === 1 ? "is" : "are"} in the past.`);
    if (far.length) out.push(`${far.map(fmtDate).join(", ")} ${far.length === 1 ? "is" : "are"} after ${monthTitle(last)}, the last month the app shows now. ${far.length === 1 ? "It" : "They"} can't be opened until that month is nearer.`);
    if (n > 720) out.push(start === end ? `It starts and ends at ${fmtTime(start)}, so it would last 24 hours.` : `From ${fmtTime(start)} to ${fmtTime(end)} is ${+(n / 60).toFixed(1)} hours${min0(end) <= min0(start) ? ", ending the next day" : ""}.`);
    return out;
}
const min0 = t => +t.slice(0, 2) * 60 + +t.slice(3);
// true = go on
async function jobDatesOk(dates, start, end, word) {
    const doubts = jobDoubts(dates, start, end);
    return !doubts.length || !!(await uiConfirm({ title: "Is this right?", confirmText: `Yes, ${word}`, cancelText: "Go back", message: `${doubts.join("\n")}\nNothing is saved yet.` }));
}

// The most recent show / call with this name that the app has loaded (to copy its usual details).
const latestJobNamed = (kind, title) => allKnownJobs().filter(j => j.kind === kind && lc(j.title) === lc(String(title || "").trim()))
    .sort((a, b) => b.date.localeCompare(a.date))[0] || null;

// ---------- v5.4: repeat a show / call on other dates ----------
// Copies the name, times, venue, manpower and notes to each date; nobody is booked on the copies.
const REPEAT_MAX = 26;
function repeatDates(from, mode, count, picked) {
    if (mode === "pick") return uniq(picked).filter(d => d && d !== from).sort();
    const step = { week: 7, fortnight: 14, day: 1, month: 0 }[mode];
    const out = [];
    for (let i = 1; i <= Math.min(count, REPEAT_MAX); i++) {
        const d = new Date(from + "T00:00:00");
        if (mode === "month") { d.setMonth(d.getMonth() + i); if (d.getDate() !== +from.slice(8)) continue; }   // e.g. no 31 Feb
        else d.setDate(d.getDate() + step * i);
        out.push(`${d.getFullYear()}-${dd(d.getMonth() + 1)}-${dd(d.getDate())}`);
    }
    return out;
}
function openRepeatJob(j) {
    if (!j || !mayJobs()) return;
    const picked = [];
    const what = j.kind === "show" ? "show" : "call";
    showModal({
        title: `Repeat ${esc(j.title)}`, body: `
        <form id="rp-form" class="form-stack" novalidate>
            <p class="muted small">Makes copies of <b>${esc(j.title)}</b> (${esc(fmtRange(j))}${j.venue ? " · " + esc(j.venue) : ""}${(j.manpower || []).length ? " · manpower " + esc(j.manpower.map(x => x.qty + " " + x.role).join(", ")) : ""}) on other dates. Nobody is booked on the copies - book crew on each one. You can still change any copy afterwards with <b>Edit details</b>.</p>
            <div class="field"><label for="rp-mode">Repeat</label>
                <select id="rp-mode">
                    <option value="week">Every week (same weekday)</option>
                    <option value="fortnight">Every 2 weeks</option>
                    <option value="month">Every month (same date)</option>
                    <option value="day">Every day</option>
                    <option value="pick">On dates I pick</option>
                </select></div>
            <div class="field" id="rp-count-f"><label for="rp-count">How many more times? (max ${REPEAT_MAX})</label><input type="number" id="rp-count" min="1" max="${REPEAT_MAX}" value="4"></div>
            <div class="field hidden" id="rp-pick-f"><label for="rp-date">Add a date</label>
                <div class="vn-add"><input type="date" id="rp-date" value="${esc(j.date)}"><button type="button" class="btn btn-sm" id="rp-add">Add date</button></div></div>
            <div><h4 class="dm-h">New dates</h4><div id="rp-list" class="cat-list"></div></div>
            <p id="rp-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary" id="rp-go">Create copies</button></div>
        </form>`,
        onMount(root) {
            const $r = q => root.querySelector(q);
            const err = m => { $r("#rp-error").textContent = m || ""; $r("#rp-error").classList.toggle("hidden", !m); };
            const dates = () => repeatDates(j.date, $r("#rp-mode").value, Math.max(1, parseInt($r("#rp-count").value, 10) || 1), picked);
            const paint = () => {
                const pick = $r("#rp-mode").value === "pick";
                $r("#rp-count-f").classList.toggle("hidden", pick);
                $r("#rp-pick-f").classList.toggle("hidden", !pick);
                const ds = dates();
                $r("#rp-list").innerHTML = ds.map(d => `<span class="cat-box">${esc(fmtDay(d.slice(0, 7), d.slice(8)))}${pick ? ` <button type="button" class="icon-btn" data-rp-rm="${d}" aria-label="Remove">✕</button>` : ""}</span>`).join("")
                    || `<span class="muted small">${pick ? "Add the dates you want." : "No dates."}</span>`;
                $r("#rp-go").textContent = ds.length ? `Create ${plural(ds.length, "copy")}` : "Create copies";
            };
            root.addEventListener("input", e => { if (["rp-mode", "rp-count"].includes(e.target.id)) { err(""); paint(); } });
            root.addEventListener("change", e => { if (e.target.id === "rp-mode") paint(); });
            root.addEventListener("click", e => {
                if (e.target.id === "rp-add") {
                    const d = $r("#rp-date").value;
                    if (!d) return;
                    if (d === j.date) return err("That's the date of this one - pick another.");
                    if (picked.length >= REPEAT_MAX) return err(`Up to ${REPEAT_MAX} dates at a time.`);
                    if (!picked.includes(d)) picked.push(d);
                    err(""); paint();
                }
                const rm = e.target.closest("[data-rp-rm]");
                if (rm) { picked.splice(picked.indexOf(rm.dataset.rpRm), 1); paint(); }
            });
            onSubmit($r("#rp-form"), async e => {
                e.preventDefault();
                const ds = dates();
                if (!ds.length) return err("Add at least one date.");
                { const bad = jobDateProblem(ds); if (bad) return err(bad); }
                if (!(await jobDatesOk(ds, "", "", "repeat it"))) return;
                // Skip dates that already have a ${what} with the same name (also in months not open on screen).
                let existing = [];
                try { existing = await store.getAll("jobs", { where: [["date", "in", ds]] }); } catch (er) { return err(friendlyError(er)); }
                const clash = new Set(existing.filter(x => x.kind === j.kind && lc(x.title) === lc(j.title)).map(x => x.date));
                const todo = ds.filter(d => !clash.has(d));
                if (!todo.length) return err(`Every one of those dates already has ${j.title}.`);
                const base = { kind: j.kind, title: j.title, start: j.start, end: j.end, venue: j.venue || "", venues: jobVenueList(j), notes: j.notes || "", breakH: +j.breakH || 0, gearPlan: (j.gearPlan || []).slice(), manpower: (j.manpower || []).map(x => ({ role: x.role, qty: x.qty })) };
                const ops = todo.map(d => ({ op: "set", col: "jobs", sched: true, id: store.newId("jobs"), data: { ...base, date: d, month: d.slice(0, 7), crew: [], crewUids: [],
                    createdBy: myEmail(), createdAt: nowIso(), updatedBy: myEmail(), updatedAt: nowIso() } }));
                ops.push(makeLog(j.kind === "show" ? "Show repeated" : "Maintenance call repeated", { label: j.title }, [], `${plural(todo.length, "copy")}: ${todo.join(", ")}`));
                try {
                    await commitOps(ops);
                    uniq(todo.map(d => d.slice(0, 7))).forEach(m => Roster.push(m));
                    closeDynModal();
                    toast(`${j.title}: ${plural(todo.length, "copy")} made${clash.size ? ` (${plural(clash.size, "date")} skipped - already there)` : ""}`);
                } catch (er) { err(friendlyError(er)); }
            });
            paint();
        }
    });
}

async function deleteJob(j) {
    if (!can("avail", "jobsDelete")) return false;
    if (!mayConfirm() && (j.crew || []).some(c => crewStatus(j, c.uid) === "C")) { toast(CONFIRM_OFF, "err", 8000); return false; }
    // K4: the show is read inside the save: if someone changed who is on it since this editor opened, those people would
    // stay booked on nothing, so the delete is refused and the person reopens it.
    // B36: gear that is still out would have no show to be signed in from. A finished list stays in Show Sign-Out as a record.
    let list = null;
    try { list = await store.getDoc("shows", jobShowId(j)); }
    catch (err) {
        if (!err || err.code !== "permission-denied") { toast(friendlyError(err), "err"); return false; }
        toast(`${j.title} has a gear list you can't open. Ask an Admin to delete the show.`, "err"); return false;
    }
    if (list && list.status === "out") { toast(`The gear for ${j.title} is still signed out. Sign it in first, then delete the show.`, "err", 8000); return false; }
    const crewKey = x => uniq((x.crew || []).map(c => c.uid)).sort().join();
    const gone = { op: "read", sched: true, reads: [["jobs", j.id]], build: ([d]) => {
        if (!d) throw new Error(`${j.title} was already deleted by someone else.`);
        if (crewKey(d) !== crewKey(j)) throw new Error(`Someone changed who is booked on ${j.title} a moment ago. Close this, open it again and delete it then.`);
        return [{ op: "delete", col: "jobs", id: j.id }];
    } };
    try {
        const uids = uniq((j.crew || []).map(c => c.uid));
        // still on another show or call that day: the day takes the status of what is left, as the database has it now
        const ops = await freshly(async () => {
            const now = uids.length ? await dayNow(j, uids) : null, all = [gone, ...uids.map(u => leaveDayOp(u, j, now))];
            await commitOps([...all, makeLog(j.kind === "show" ? "Show deleted" : "Maintenance call deleted", { label: `${j.title} · ${fmtDay(j.month, jobDay(j))}` }, [], `${plural(uids.length, "person")} taken off`)]);
            return all;
        });
        sendNotes(ops);
        Roster.push(j.month);
        toast(`${j.title} deleted`);
        return true;
    } catch (err) { toast(friendlyError(err), "err"); return false; }
}

// Book someone straight from the Shows list.
async function addPersonToJob(j, uid, role) {
    const doc = availGrid.find(d => d.uid === uid && d.month === j.month);
    const person = rosterPeople().find(r => r.uid === uid) || { uid, name: (doc && doc.name) || "?", casualId: (doc && doc.casualId) || "", doc };
    if (j.kind === "show" && jobsOfPerson(uid, j.date).some(x => x.kind === "show" && ["S", "C"].includes(crewStatus(x, uid)))) return toast(`${person.name} is already on a show that day.`, "err");
    const st = dayState(person.doc, jobDay(j));
    // v7.1: a show marked Confirmed / Not confirmed gives its status to anyone added to it
    // ...and a day already confirmed without any show stays confirmed
    const alone = st === "C" && !jobsOfPerson(uid, j.date).some(x => ["S", "C"].includes(crewStatus(x, uid)));
    const state = !mayConfirm() ? (st === "C" ? "C" : "S") : alone ? "C" : j.kind === "show" ? showStatusOf(j) : (j.showSt === "C" ? "C" : "S");
    return saveDay(person, jobDay(j), state, { job: j, role: role.toUpperCase() }, jobsOfPerson(uid, j.date));
}

// v7.1: one tap on the show: every booked person becomes Confirmed ("C") or Soft ("S"), and the show remembers it, so people added later
// get the same status. The show and everyone's month record are read inside the save. v7.3.4: if the crew is not the one on this screen any
// more, nobody is changed until the person has seen who is on it now, and the message says how many were really changed.
async function setShowStatus(j, st) {
    if (!mayConfirm()) return toast(CONFIRM_OFF, "err", 8000);
    const word = st === "C" ? "Confirmed" : "Soft", ownSt = (x, uid) => ((x.crew || []).find(c => c.uid === uid) || {}).st || "";
    let base = j;
    const once = async () => {
        const uids = uniq((base.crew || []).map(c => c.uid)), notes = [], said = { n: 0, left: [] };
        const now = st === "S" && uids.length ? await dayNow(base, uids) : null;
        const ops = [{ op: "read", book: j.month, notes, reads: [["jobs", j.id], ...uids.map(u => ["avail", `${u}_${j.month}`]), ...(now ? now.reads : [])], build: ([d, ...av]) => {
            notes.length = 0;
            if (!d) throw new Error(SHOW_GONE);
            const uidsNow = uniq((d.crew || []).map(c => c.uid));
            if (uidsNow.slice().sort().join() !== uids.slice().sort().join() || uids.some(u => ownSt(d, u) !== ownSt(base, u) && ownSt(d, u) !== st))
                throw Object.assign(new Error("Someone else changed who is on this show a moment ago, so nothing was saved."), { crewMoved: { ...d, id: j.id } });
            const rows = Object.fromEntries(uids.map((u, i) => [u, av[i]])), day = jobDay(j), live = uids.filter(u => ["S", "C"].includes(dayState(rows[u], day)));
            const { writes, out } = crewStatusWrites({ ...d, id: j.id }, Object.fromEntries(live.map(u => [u, st])), rows, notes, now, av.slice(uids.length));
            const done = live.filter(u => !out.includes(u)), nameOf = u => ((d.crew || []).find(c => c.uid === u) || {}).name || "Someone";
            said.n = done.length;
            said.left = uids.filter(u => !done.includes(u)).map(u => `${nameOf(u)} ${out.includes(u) ? "is on another show that day" : ((rows[u] || {}).withdrawn || []).includes(day) ? "withdrew" : "is not booked that day any more"}`);
            return [{ op: "update", col: "jobs", id: j.id, data: { showSt: st, crew: (d.crew || []).map(c => done.includes(c.uid) ? { ...c, st } : c), updatedBy: myEmail(), updatedAt: nowIso() } }, ...writes,
                makeLog(st === "C" ? "Show confirmed" : "Show set to not confirmed", { label: `${j.title} · ${fmtDay(j.month, day)}` }, [{ field: "status", from: showConfirmed(base) ? "Confirmed" : "Not confirmed", to: st === "C" ? "Confirmed" : "Not confirmed" }], `${plural(said.n, "person")} now ${word}`)];
        } }];
        await commitOps(ops);
        return { ops, said };
    };
    try {
        for (;;) {
            let res;
            try { res = await freshly(once); }
            catch (er) {
                if (!er || !er.crewMoved) throw er;
                const d = er.crewMoved, was = uniq((base.crew || []).map(c => c.uid)), is = uniq((d.crew || []).map(c => c.uid)), name = (x, u) => ((x.crew || []).find(c => c.uid === u) || {}).name || "Someone";
                const lines = [...is.filter(u => !was.includes(u)).map(u => `${name(d, u)} was added`), ...was.filter(u => !is.includes(u)).map(u => `${name(base, u)} was taken off`),
                    ...is.filter(u => was.includes(u) && ownSt(d, u) !== ownSt(base, u)).map(u => `${name(d, u)} was set to ${CREW_STATUS[ownSt(d, u)] || "no status"}`)];
                if (!(await uiConfirm({ title: `${j.title} changed a moment ago`, confirmText: st === "C" ? "Confirm everyone" : "Set everyone to Soft",
                    message: `${lines.join("\n")}\n\nOn it now: ${(d.crew || []).map(c => c.name).join(", ") || "nobody"}.\nNothing is saved yet.` }))) return;
                base = d; continue;
            }
            sendNotes(res.ops); Roster.push(j.month);
            const { n, left } = res.said, all = n + left.length;
            return !left.length ? toast(!n ? `${j.title} is marked ${st === "C" ? "confirmed" : "not confirmed"}` : n === 1 ? `${j.title}: 1 person is ${word}` : `${j.title}: all ${n} are ${word}`)
                : toast(`${j.title}: ${n} of ${all} ${n === 1 ? "is" : "are"} ${word}. Not changed: ${left.join("; ")}.`, "err", 10000);
        }
    } catch (er) { toast(friendlyError(er), "err"); }
}
const bookedOn = j => (j.crew || []).filter(c => ["S", "C"].includes(crewStatus(j, c.uid))).length;   // people who withdrew are not counted
const showStatusOf = j => (j.crew || []).some(c => ["S", "C"].includes(crewStatus(j, c.uid))) ? (showConfirmed(j) ? "C" : "S") : (j.showSt === "C" ? "C" : "S");

// ---------- compiled list: Shows tab (Admin / Co-Admin) ----------
function jobsHtml() {
    const m = availMonth;
    const list = monthJobs.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.kind === "show" ? 0 : 1) - (b.kind === "show" ? 0 : 1) || String(a.start).localeCompare(String(b.start)));
    const q = lc(availQuery).trim();
    const shown = list.filter(j => !q || lc(`${j.title} ${j.venue} ${(j.crew || []).map(c => c.name + " " + c.casualId + " " + c.role).join(" ")}`).includes(q));
    // Booked days with no show / call attached (e.g. painted in the Sheet)
    const loose = [];
    availGrid.forEach(d => [...(d.soft || []), ...(d.conf || [])].forEach(day => {
        if (!jobsOfPerson(d.uid, jobDate(m, day)).length) loose.push({ d, day, st: dayState(d, day) });
    }));
    loose.sort((a, b) => a.day.localeCompare(b.day) || String(a.d.name).localeCompare(String(b.d.name)));
    const people = rosterPeople().sort(rosterCmp);     // K6: everyone on the roster, not only the Team tab's search / filters
    const groups = shown.map(j => {
        const open = jobOpen.has(j.id) || (q && shown.length <= 3);
        const crewRows = (j.crew || []).map(c => {
            const s = crewStatus(j, c.uid);
            return `<tr><td><b>${esc(c.name)}</b> <span class="u-sub mono">${esc(c.casualId || "")}</span></td><td><span class="role-pill">${esc(c.role)}</span></td>
                <td><span class="chip cs-${s}">${CREW_STATUS[s]}</span></td>
                <td class="nowrap">${mayBookNow(m) ? `<button type="button" class="btn btn-sm" data-jb-day="${esc(c.uid)}" data-day="${jobDay(j)}">Booking…</button>
                <button type="button" class="btn btn-sm btn-danger" data-jb-remove="${esc(j.id)}" data-uid="${esc(c.uid)}">Remove</button>` : ""}</td></tr>`;
        }).join("");
        const free = people.filter(r => !r.off && dayState(r.doc, jobDay(j)) === "A" && !(j.crewUids || []).includes(r.uid) && !(j.kind === "show" && jobsOfPerson(r.uid, j.date).some(x => x.kind === "show")));
        return `<div class="asset-group job-group vn-edge kind-${esc(j.kind)} ${open ? "open" : ""}"${venueStyle(j)}>
            <button type="button" class="group-head job-head" data-jb-toggle="${esc(j.id)}" aria-expanded="${open}">
                <span class="chev ${open ? "open" : ""}">▶</span>
                <span class="job-date">${esc(fmtDay(m, jobDay(j)))}</span>
                <span class="kind-chip ${esc(j.kind)}">${j.kind === "show" ? "Show" : "Maint."}</span>
                <span class="job-title"><b>${esc(j.title)}</b><span class="u-sub">${esc(fmtRange(j))}${j.venue ? " · " + venueTag(j.venue) : ""}${j.notes ? " · " + esc(j.notes) : ""}</span></span>
                <span class="mp-chips">${fillChips(j) || `<span class="muted small">no manpower set</span>`}</span>
                <span class="job-count">${bookedOn(j)} booked</span>
            </button>
            ${j.kind === "show" ? (() => { const sc = showStatusOf(j), n = (j.crew || []).filter(c => ["S", "C"].includes(crewStatus(j, c.uid))).length;
                return `<div class="job-status"><span class="chip cs-${sc}">${sc === "C" ? "Show confirmed" : "Not confirmed"}</span>
                    ${mayConfirm() && !bookChecking(m) ? (sc === "C" ? `<button type="button" class="link-btn" data-jb-setst="S" data-jb-id="${esc(j.id)}">Set to not confirmed</button>`
                        : `<button type="button" class="btn btn-sm btn-primary" data-jb-setst="C" data-jb-id="${esc(j.id)}">${n ? `Confirm all (${n})` : "Mark confirmed"}</button>`) : ""}</div>`; })() : ""}
            ${findCrewHtml(j)}
            ${open ? `<div class="job-body">
                <table class="data-table compact"><thead><tr><th>Person</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${crewRows || `<tr><td colspan="4" class="empty-cell">Nobody booked yet</td></tr>`}</tbody></table>
                ${mayBookNow(m) ? `<div class="job-actions">
                    <form class="job-add" data-jb-add="${esc(j.id)}">
                        <select data-jb-person aria-label="Person to add"><option value="">+ Add someone free that day…</option>${free.map(r => `<option value="${esc(r.uid)}">${esc(r.name)}${r.roles.length ? " (" + r.roles.map(esc).join(" ") + ")" : ""} · ${esc(fmtWindow(dayTimes(r.doc, jobDay(j))))}</option>`).join("")}</select>
                        <input type="text" data-combo="crewRole" data-jb-role placeholder="Role" aria-label="Role" autocomplete="off">
                        <button type="submit" class="btn btn-sm">${j.showSt === "C" && mayConfirm() ? "Add (confirmed)" : "Add (soft)"}</button>
                    </form>
                    <span class="acc-spacer"></span>
                    ${mayJobs() ? `<button type="button" class="btn btn-sm" data-jb-repeat="${esc(j.id)}">Repeat…</button>
                    <button type="button" class="btn btn-sm" data-jb-edit="${esc(j.id)}">Edit details${bookedOn(j) > 1 ? ` (all ${bookedOn(j)})` : ""}</button>` : ""}
                </div>` : ""}
            </div>` : ""}
        </div>`;
    }).join("");
    const totals = (() => {
        const t = {};
        monthJobs.forEach(j => manpowerFill(j).forEach(f => { t[f.role] = (t[f.role] || 0) + f.have; }));
        return Object.entries(t).sort().map(([r, n]) => `<span class="mp-chip">${esc(r)} ${n}</span>`).join("");
    })();
    return `<div class="filter-bar">
        <input type="search" id="av-search" aria-label="Search shows" class="filter-input" placeholder="Search show, venue, person, role…" value="${esc(availQuery)}">
        ${mayJobs() ? `<button type="button" class="btn btn-primary" data-jb-new="show">+ New show</button><button type="button" class="btn" data-jb-new="maint">+ Maintenance call</button>` : ""}
    </div>
    <p class="muted small">${plural(monthJobs.filter(j => j.kind === "show").length, "show")} · ${plural(monthJobs.filter(j => j.kind === "maint").length, "maintenance call")} this month ${totals ? "· booked person-days by role: " + totals : ""}</p>
    ${loose.length ? `<div class="panel needs-details"><h4 class="dm-h">Needs details <span class="muted small">booked days not attached to a show or call (e.g. booked before the show was added)</span></h4>
        <ul class="av-book-list">${loose.map(x => `<li><span class="chip st-${x.st}">${x.st === "C" ? "Confirmed" : "Soft"}</span> ${esc(fmtDay(m, x.day))} · <b>${esc(x.d.name)}</b>
            ${mayBookNow(m) ? `<button type="button" class="link-btn" data-jb-day="${esc(x.d.uid)}" data-day="${esc(x.day)}">Add details</button>` : ""}</li>`).join("")}</ul></div>` : ""}
    <div class="job-list">${groups || `<div class="empty-state">${monthJobs.length ? "Nothing matches your search." : `No shows or calls in ${esc(monthTitle(m))} yet.${mayJobs() ? " Tap a day in the Team roster, or use <b>+ New show</b>." : ""}`}</div>`}</div>`;
}

(function bindJobs() {
    const view = $("view-availability");
    if (!view) return;
    view.addEventListener("click", async e => {
        const t = e.target;
        const tg = t.closest("[data-jb-toggle]");
        if (tg) { const id = tg.dataset.jbToggle; jobOpen.has(id) ? jobOpen.delete(id) : jobOpen.add(id); return renderAvailability(); }
        const nw = t.closest("[data-jb-new]");
        if (nw) return openJobEditor(null, { kind: nw.dataset.jbNew, date: availMonth === thisMonth() ? today() : `${availMonth}-01` });
        const ss = t.closest("[data-jb-setst]");
        if (ss) { const j = monthJobs.find(x => x.id === ss.dataset.jbId); if (j) { ss.disabled = true; await setShowStatus(j, ss.dataset.jbSetst); } return; }
        const ed = t.closest("[data-jb-edit]");
        if (ed) return openJobEditor(monthJobs.find(j => j.id === ed.dataset.jbEdit));
        const rp = t.closest("[data-jb-repeat]");
        if (rp) return openRepeatJob(monthJobs.find(j => j.id === rp.dataset.jbRepeat));
        const rm = t.closest("[data-jb-remove]");
        if (rm) { const j = monthJobs.find(x => x.id === rm.dataset.jbRemove); const c = (j.crew || []).find(x => x.uid === rm.dataset.uid); return removeFromJob(j, c.uid, c.name); }
        const dy = t.closest("[data-jb-day]");
        if (dy) { const row = rosterPeople().find(r => r.uid === dy.dataset.jbDay); if (row) openDayModal(row, dy.dataset.day); }
    });
    view.addEventListener("submit", async e => {
        const f = e.target.closest("[data-jb-add]");
        if (!f) return;
        e.preventDefault();
        const j = monthJobs.find(x => x.id === f.dataset.jbAdd);
        const uid = f.querySelector("[data-jb-person]").value, role = f.querySelector("[data-jb-role]").value.trim();
        if (!uid) return toast("Pick someone to add.", "err");
        if (!role) return toast("Give them a role.", "err");
        await submitOnce(f, e, () => addPersonToJob(j, uid, role));
    });
})();

// ---------- member view helpers ----------
// B27: what was set for this person on this show: their own call times, Intern and the gear note ("" when nothing was).
const myEntry = j => (j.crew || []).find(c => authUser && c.uid === authUser.uid) || {};
function myCallHtml(j) {
    const c = myEntry(j), bits = [];
    if ((c.ct || []).length) bits.push(`Your call time <b>${esc(fmtCallTimes(c.ct))}</b>${j.ctOk ? "" : ` <span class="muted">(to be confirmed)</span>`}`);
    if (c.intern) bits.push("Intern");
    if (c.gear) bits.push(`Your gear: <b>${esc(c.gear)}</b>`);
    return bits.length ? `<div class="my-call">${bits.join(" · ")}</div>` : "";
}
function myJobsOn(date) { return myJobs.filter(j => j.date === date).sort((a, b) => (a.kind === "show" ? 0 : 1) - (b.kind === "show" ? 0 : 1)); }
function myBookingDetailHtml(b) {
    const js = myJobsOn(b.date);
    if (!js.length) return `<div class="u-sub">Details to follow</div>`;
    return js.map(j => {
        const team = shownCrew(j).filter(c => c.uid !== authUser.uid);
        return `<div class="my-job vn-edge kind-${esc(j.kind)}"${venueStyle(j)}><b>${esc(j.title)}</b>${j.kind === "maint" ? ` <span class="kind-chip maint">Maint.</span>` : ""}
            <div class="u-sub">${esc(fmtRange(j))}${j.venue ? " · " + venueTag(j.venue) : ""} · you: <b>${esc(crewRoleOf(j, authUser.uid))}</b></div>
            ${myCallHtml(j)}
            ${shownNotes(j) ? `<div class="u-sub">${esc(shownNotes(j))}</div>` : ""}
            ${team.length ? `<details class="my-team"><summary>Team (${team.length})</summary><ul>${team.map(c => `<li>${esc(c.name)} - ${esc(c.role)}</li>`).join("")}</ul></details>` : ""}</div>`;
    }).join("");
}
