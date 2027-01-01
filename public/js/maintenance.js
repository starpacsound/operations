// =====================================================================
// Maintenance: request -> confirmed -> repairing -> closed (or rejected)
// =====================================================================
const STAGE_INFO = {
    request: { label: "Requests", desc: "Fault reports waiting for Admin / Co-Admin verification." },
    confirmed: { label: "Confirmed Faulty", desc: "Verified faulty. Waiting to be sent for repair (or fixed in-house)." },
    repairing: { label: "Repairing", desc: "Currently with an external vendor." }
};
const stageLabel = s => (STAGE_INFO[s] && STAGE_INFO[s].label) || s;
const ticketAsset = t => assetById(t.assetId);

// Tickets for assets this user can't see are hidden (unless they raised it themselves).
function visibleTickets() {
    if (isAdmin() || !pList("viewCats").length) return tickets;
    return tickets.filter(t => pList("viewCats").includes(t.category) || t.requestedByUid === (authUser && authUser.uid));
}

function ticketAssetCell(t) {
    const a = ticketAsset(t) || t;
    const ids = [canViewCol("serialNo") && dv(a.serialNo) ? `S/N ${esc(dv(a.serialNo))}` : "",
        canViewCol("assetNo") && dv(a.assetNo) ? esc(dv(a.assetNo)) : ""].filter(Boolean).join(" · ");
    return `<div class="asset-cell"><b>${esc(ticketAsset(t) ? assetLabel(a) : t.assetLabel)}</b><span>${esc(`${dv(a.brand)} ${dv(a.model)}`)} · ${esc(a.category)}${t.faultQty ? ` · <b>${num0(t.faultQty)} faulty unit${t.faultQty === 1 ? "" : "s"}</b>` : ""}</span>
        ${ids ? `<span class="ids">${ids}</span>` : ""}${ticketAsset(t) ? "" : `<span class="warn-text">asset no longer in inventory</span>`}</div>`;
}

const canVerify = () => can("maintenance", "verify");
const canRepair = () => can("maintenance", "repair");
const canSend = () => can("maintenance", "send"), canFix = () => can("maintenance", "fix");   // v7.3: the two halves of it
const seeAllRequests = () => can("maintenance", "viewAll") || canVerify();
const seeWork = () => can("maintenance", "viewWork") || canRepair();

function renderMaintenance() {
    const host = $("maint-sections");
    if (!host || !profile) return;
    const vt = visibleTickets();
    const mine = t => authUser && t.requestedByUid === authUser.uid;
    const section = (stage, list, title, desc) => {
        let head, row;
        if (stage === "request") {
            head = ["Asset", "Reported", "Type", "Requested status", "Fault description", "New location", ""];
            row = t => [
                ticketAssetCell(t),
                `<div class="who">${esc(t.requestedByName || t.requestedBy)}<span>${fmtDateTime(t.requestedAt)}</span></div>`,
                `<span class="lt ${typeClass(t.logType)}">${esc(t.logType || "Fault")}</span>`,
                t.requestedCondition ? `<span class="pill ${condClass(t.requestedCondition)}">${esc(t.requestedCondition)}</span>` : `<span class="muted small">No change</span>`,
                `<div class="desc">${esc(t.faultDescription)}</div>`,
                esc([t.newSpace, t.newLocation].filter(Boolean).join(" › ") || "—"),
                t.stage !== "request" ? `<span class="st st-${t.stage === "repairing" ? "returnRequested" : "approved"}">${esc(stageLabel(t.stage))}</span>`
                    : canVerify() ? `<button type="button" class="btn btn-ok btn-sm" data-act="verify" data-id="${esc(t.id)}">Verify &amp; Confirm</button>
                       <button type="button" class="btn btn-danger btn-sm" data-act="reject" data-id="${esc(t.id)}">Reject</button>`
                    : `<span class="muted small">Awaiting verification</span>`
            ];
        } else {
            head = ["Asset", "Fault", "Verified", "Verification notes", "Status · location", ""];
            row = t => {
                const a = ticketAsset(t);
                return [
                    ticketAssetCell(t),
                    `<div class="desc">${esc(t.faultDescription)}</div><span class="muted small">by ${esc(t.requestedByName || t.requestedBy)}</span>`,
                    `<div class="who">${esc(t.verifiedBy)}<span>${fmtDateTime(t.verifiedAt)}</span></div>`,
                    `<div class="desc">${esc(t.verifyNotes)}</div>`,
                    a ? `<span class="pill ${condClass(a.condition)}">${esc(a.condition)}</span><div class="muted small">${esc([dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › "))}</div>` : "—",
                    canSend() || canFix() ? `${canSend() ? `<button type="button" class="btn btn-primary btn-sm" data-act="send" data-id="${esc(t.id)}">Send to Repair</button>` : ""}
                           ${canFix() ? `<button type="button" class="btn btn-sm" data-act="resolve" data-id="${esc(t.id)}" title="Fixed without a vendor">Fixed in-house</button>` : ""}`
                        : `<span class="muted small">With the repair team</span>`
                ];
            };
        }
        if (!list.length) return `<div class="none-fold stage-${stage}"><h3>${title}</h3><span class="muted small">${stage === "request" ? "No open fault reports" : "Nothing here"}</span></div>`;
        const body = list.length
            ? list.map(t => `<tr data-ticket="${esc(t.id)}">${row(t).map(c => `<td>${c}</td>`).join("")}</tr>`).join("")
            : `<tr><td colspan="${head.length}" class="empty-cell">${stage === "request" ? "No open fault reports" : "Nothing here"}</td></tr>`;
        return `<div class="maint-section stage-${stage}">
            <div class="maint-head"><div><h3>${title} <span class="count">${list.length}</span></h3><p class="muted small">${desc}</p></div></div>
            <div class="panel"><div class="table-scroll"><table class="data-table maint-table">
                <thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody>
            </table></div></div></div>`;
    };
    const newest = (a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt));
    const parts = [];
    if (seeAllRequests()) parts.push(section("request", vt.filter(t => t.stage === "request").sort(newest), "Requests", STAGE_INFO.request.desc));
    else parts.push(section("request", vt.filter(t => mine(t) && (seeWork() ? t.stage === "request" : true)).sort(newest), "My requests",
        seeWork() ? "Your reports waiting for verification." : "Your open fault reports and where they are in the process."));
    if (seeWork()) parts.push(section("confirmed", vt.filter(t => t.stage === "confirmed").sort(newest), "Confirmed Faulty", STAGE_INFO.confirmed.desc));
    host.innerHTML = parts.join("");
    $("maint-repair").classList.toggle("hidden", !seeWork());
    if (seeWork()) { refreshRepairVendors(); renderRepairRows(); }
}

// ---------- Repairing: vendor / date / search filters ----------
function repairTickets() { return visibleTickets().filter(t => t.stage === "repairing"); }

function refreshRepairVendors() {
    const sel = $("repair-vendor");
    const cur = sel.value;
    const vendors = uniq(repairTickets().map(t => t.vendor)).sort();
    sel.innerHTML = `<option value="ALL">All vendors</option>` + vendors.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
    sel.value = vendors.includes(cur) ? cur : "ALL";
}

function renderRepairRows() {
    const body = $("repair-body");
    if (!body || !profile) return;
    const q = lc($("repair-search").value).trim();
    const vendor = $("repair-vendor").value, from = $("repair-from").value, to = $("repair-to").value, overdueOnly = $("repair-overdue").checked;
    const limit = window.APP_CONFIG.repairOverdueDays || 14;
    const all = repairTickets();
    const list = all.filter(t => {
        const sent = String(t.dateSent || t.sentAt || "").slice(0, 10);
        if (vendor !== "ALL" && t.vendor !== vendor) return false;
        if (from && sent < from) return false;
        if (to && sent > to) return false;
        if (overdueOnly && daysSince(t.dateSent || t.sentAt) <= limit) return false;
        if (!q) return true;
        return [t.assetLabel, t.brand, t.model, t.category, t.serialNo, t.assetNo, t.faultDescription, t.verifyNotes, t.vendor, t.sendNotes, t.sentBy]
            .map(lc).join(" ").includes(q);
    }).sort((a, b) => String(a.dateSent || a.sentAt).localeCompare(String(b.dateSent || b.sentAt)));
    const filtered = list.length !== all.length;
    $("repair-count").textContent = filtered ? `${list.length} of ${all.length}` : all.length;
    $("repair-clear").classList.toggle("hidden", !(q || vendor !== "ALL" || from || to || overdueOnly));
    body.innerHTML = list.length ? list.map(t => {
        const days = daysSince(t.dateSent || t.sentAt);
        const over = days > limit;
        return `<tr data-ticket="${esc(t.id)}">
            <td>${ticketAssetCell(t)}</td>
            <td><div class="desc">${esc(t.faultDescription)}</div></td>
            <td><b>${esc(t.vendor)}</b>${t.sendNotes ? `<div class="muted small">${esc(t.sendNotes)}</div>` : ""}</td>
            <td><div class="who">${fmtDate(t.dateSent)}<span>by ${esc(t.sentBy)}</span>${t.expectedReturn ? `<span>ETA ${fmtDate(t.expectedReturn)}</span>` : ""}</div></td>
            <td><span class="days ${over ? "over" : ""}">${days}d</span></td>
            <td>${canSend() || canFix() ? `${canFix() ? `<button type="button" class="btn btn-ok btn-sm" data-act="resolve" data-id="${esc(t.id)}">Mark Repaired</button>` : ""}
                ${canSend() ? `<button type="button" class="btn btn-sm" data-act="editrepair" data-id="${esc(t.id)}" title="Change the vendor, dates or notes">Edit</button>` : ""}` : `<span class="muted small">At vendor</span>`}</td>
        </tr>`;
    }).join("") : `<tr><td colspan="6" class="empty-cell">${all.length ? "No repair jobs match these filters" : "Nothing at a vendor right now"}</td></tr>`;
}

function clearRepairFilters() {
    $("repair-search").value = ""; $("repair-vendor").value = "ALL"; $("repair-from").value = ""; $("repair-to").value = ""; $("repair-overdue").checked = false;
    renderRepairRows();
}

$("view-maintenance").addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const t = tickets.find(x => x.id === b.dataset.id);
    if (!t) return;
    const act = b.dataset.act;
    if ((act === "verify" || act === "reject") && !canVerify()) return;
    if ((act === "send" || act === "editrepair") && !canSend()) return;
    if (act === "resolve" && !canFix()) return;
    ({ verify: openVerifyModal, reject: rejectTicket, send: openSendRepairModal, resolve: openResolveModal, editrepair: openEditRepairModal })[act](t);
});

// ---------- 1. Log maintenance / report fault ----------
// opts.fromFaulty: opened because someone picked "Faulty" as an asset's condition; Admins / Co-Admins then
// start on "Confirmed Faulty" so the condition changes straight away. opts.onClose runs when the dialog closes.
function openLogMaintenance(preselectId, opts) {
    opts = opts || {};
    if (!can("maintenance", "submit")) return;
    const selected = new Map();
    const faultQtys = new Map();   // general assets: how many units this report is about
    const mgr = canVerify();
    // opened from Today, the open reports may still be on their way: always the list as it is now
    let openList = null, openMap = new Map();
    const openNow = () => { if (openList !== tickets) { openList = tickets; openMap = new Map(tickets.map(t => [t.assetId, t])); } return openMap; };
    const openFor = { has: id => openNow().has(id), get: id => openNow().get(id) };
    let stoppedSig = "";
    const saveKey = "fault-report:" + Date.now();      // B6: a report over many assets that stopped part-way is finished by pressing Submit again
    Combo.register("maintAsset", () => inventory.map(a => ({
        value: assetLabel(a), data: a, disabled: (openFor.has(a.id) && !isGeneral(a)) || selected.has(a.id) || (isGeneral(a) && usableUnits(a) < 1 && !(mgr && looseUnits(a))),
        sub: [`${dv(a.brand)} ${dv(a.model)}`, isGeneral(a) && `${usableUnits(a)} of ${units(a)} available`, canViewCol("assetNo") && a.assetNo, canViewCol("serialNo") && a.serialNo && `S/N ${a.serialNo}`,
            openFor.has(a.id) ? stageLabel(openFor.get(a.id).stage) : selected.has(a.id) ? "selected" : ""].filter(Boolean).join(" · "),
        search: [a.assetNo, a.serialNo, a.code, a.brand, a.model].filter((v, i) => i > 2 || canViewCol(["assetNo", "serialNo", "code"][i])).join(" ")
    })));
    const body = `
        <form id="lm-form" class="form-stack" novalidate>
            <div class="field">
                <label for="lm-search">Select assets for maintenance</label>
                <input type="text" id="lm-search" data-combo="maintAsset" data-combo-strict="1" autocomplete="off"
                    placeholder="Scan or type Asset No, Serial No, AEV / Code, Internal No or model">
                <span class="muted small">Pick from the list (or scan and press Enter). You can add several assets.</span>
            </div>
            <div class="field">
                <label>Selected assets (<span id="lm-count">0</span>) <span class="hint">details filled in from the catalogue</span></label>
                <div id="lm-selected" class="selected-assets"></div>
            </div>
            <div class="form-grid cols-4">
                <div class="field"><label>User</label><input type="text" value="${esc(myName())}" readonly></div>
                <div class="field"><label for="lm-type">Log type</label>
                    <select id="lm-type">${LOG_TYPES.map(t => `<option ${t === "Fault" ? "selected" : ""}>${t}</option>`).join("")}</select></div>
                <div class="field"><label for="lm-cond">Asset status change</label>
                    <select id="lm-cond">${condOptions("Faulty", "No change", ["On Loan"])}</select></div>
                <div class="field"><label for="lm-date">Date</label><input type="date" id="lm-date" value="${today()}" max="${today()}"></div>
            </div>
            <p class="muted small" style="margin:-.4rem 0 0">Assets can only have one status. ${mgr ? "" : "Status and location are applied once an Admin / Co-Admin verifies the report."}</p>
            ${faultTagsHtml()}
            <div class="field"><label for="lm-desc">Fault description / log entry *</label>
                <textarea id="lm-desc" rows="3" placeholder="Anything more to say about it…"></textarea></div>
            <div class="form-grid">${placeFields("lm", "", "", { space: "New item space (optional)", location: "New item location (optional)", ph: "Leave blank to keep current" })}</div>
            ${mgr ? `<div class="field box"><label>Workflow</label>
                <label class="radio-row"><input type="radio" name="lm-mode" value="request" ${opts.fromFaulty ? "" : "checked"}> Submit as a fault request (goes to <b>Requests</b>)</label>
                <label class="radio-row"><input type="radio" name="lm-mode" value="confirm" ${opts.fromFaulty ? "checked" : ""}> I've verified it - file straight to <b>Confirmed Faulty</b></label>
                <label class="radio-row"><input type="radio" name="lm-mode" value="log"> Log only - apply status / location now, no repair needed</label>
            </div>` : ""}
            <p id="lm-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Log Maintenance</button></div>
        </form>`;

    showModal({
        title: "Log Maintenance", size: "lg", body, onClose: opts.onClose, onMount(root) {
            const search = root.querySelector("#lm-search"), tags = bindFaultTags(root);
            // from Today: the stock, your own asset conditions and the open reports are fetched now
            if (typeof needStock === "function") needStock(["tickets"]).then(() => {
                const c = root.querySelector("#lm-cond");
                if (!root.isConnected || !c) return;
                const was = c.value; c.innerHTML = condOptions(was, "No change", ["On Loan"]); c.value = was;
                if (document.activeElement === search && search.value.trim()) search.dispatchEvent(new Event("input", { bubbles: true }));
            });
            const err = m => { const p = root.querySelector("#lm-error"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
            const renderSelected = () => {
                root.querySelector("#lm-count").textContent = selected.size;
                const fields = [["category", "Category"], ["internalAssetNo", "Internal No"], ["assetNo", "Asset No"], ["serialNo", "Serial No"],
                    ["code", "Code / AEV"], ["itemSpace", "Space"], ["itemLocation", "Location"]].filter(([k]) => canViewCol(k));
                root.querySelector("#lm-selected").innerHTML = selected.size ? Array.from(selected.values()).map(a => `
                    <div class="sel-asset">
                        <div class="sel-head"><b>${esc(assetLabel(a))}</b><span>${esc(a.brand)} ${esc(a.model)}</span>
                            ${isGeneral(a)
                                ? `<label class="fault-units">Faulty units <input type="number" min="1" max="${usableUnits(a)}" value="${faultQtys.get(a.id) || 1}" data-fq="${esc(a.id)}"> <span class="muted small">of ${usableUnits(a)} available</span></label>`
                                : `<span class="pill ${condClass(a.condition)}">${esc(a.condition)}</span>`}
                            <button type="button" class="icon-btn" data-remove="${esc(a.id)}" title="Remove" aria-label="Remove">✕</button></div>
                        ${mgr && looseUnits(a) ? `<p class="muted small" style="margin:.2rem 0">${plural(looseUnits(a), "piece")} kept as not usable. To put them back into stock: status <b>Available</b>, enter how many, and choose <b>Log only</b>.</p>` : ""}
                        <div class="sel-grid">${fields.map(([k, l]) => `<div><span>${l}</span>${esc(dv(a[k]) || "—")}</div>`).join("")}</div>
                    </div>`).join("") : `<div class="muted small sel-empty">No assets selected yet - search above.</div>`;
            };
            const add = a => {
                if (!a) return;
                if (openFor.has(a.id) && !isGeneral(a)) return err(`${assetLabel(a)} already has an open ticket (${stageLabel(openFor.get(a.id).stage)}).`);
                if (isGeneral(a) && usableUnits(a) < 1 && !(mgr && looseUnits(a))) return err(`${assetLabel(a)} has no available units left to report.`);
                err("");
                selected.set(a.id, a);
                search.value = "";
                renderSelected();
            };
            search.addEventListener("combo:pick", e => add(e.detail.data));
            root.querySelector("#lm-selected").addEventListener("input", e => {
                const q = e.target.closest("[data-fq]");
                if (q) faultQtys.set(q.dataset.fq, /^\d{1,5}$/.test(q.value.trim()) ? +q.value : q.value.trim() || "nothing");       // (kept as typed: it is judged when sending)
            });
            root.querySelector("#lm-selected").addEventListener("click", e => {
                const r = e.target.closest("[data-remove]");
                if (r) { selected.delete(r.dataset.remove); renderSelected(); }
            });
            root.querySelector("#lm-type").addEventListener("change", e => {
                const c = root.querySelector("#lm-cond");
                if (e.target.value === "Fault" && !c.value) c.value = "Faulty";
                if (["General", "Update", "Preventative maintenance"].includes(e.target.value) && c.value === "Faulty") c.value = "";
            });
            onSubmit(root.querySelector("#lm-form"), async e => {
                e.preventDefault();
                const desc = tags.text(root.querySelector("#lm-desc").value);
                if (!selected.size) return err("Select at least one asset.");
                if (!desc) return err(tags.isFault() ? "Press at least one fault button, or write a note." : "Describe the work done.");
                const mode = mgr ? root.querySelector('input[name="lm-mode"]:checked').value : "request";
                const v = {
                    logType: root.querySelector("#lm-type").value,
                    requestedCondition: root.querySelector("#lm-cond").value,
                    maintDate: root.querySelector("#lm-date").value || today(),
                    newSpace: root.querySelector("#lm-space").value.trim(),
                    newLocation: root.querySelector("#lm-loc").value.trim(),
                    faultDescription: desc
                };
                for (const a of selected.values()) {
                    if (!isGeneral(a)) continue;
                    const n = faultQtys.has(a.id) ? faultQtys.get(a.id) : 1, most = mode === "log" ? Math.max(1, units(a)) : usableUnits(a);
                    if (!Number.isInteger(n) || n < 1 || n > most) return err(`${assetLabel(a)}: you typed ${n}. ${mode === "log" ? "The number of pieces" : "Faulty units"} must be a whole number from 1 to ${most}.`);
                }
                // B6: the last press stopped part-way: the rest is sent as it was then, so the assets must be the same ones.
                const sig = mode + ":" + [...selected.keys()].sort().join(",");
                if (unfinishedSaves.has(saveKey) && sig !== stoppedSig) return err("Part of this report is already saved. Put back the same assets and press it again to finish, or close and report the others on their own.");
                const btn = root.querySelector("button[type=submit]");
                btn.disabled = true;
                try {
                    const ops = [];
                    selected.forEach(a => ops.push(...newTicketOps(a, isGeneral(a) ? { ...v, [mode === "log" ? "backQty" : "faultQty"]: faultQtys.get(a.id) || 1 } : v, mode)));
                    await commitOps(ops, { resume: saveKey });
                    closeDynModal();
                    toast(mode === "request" ? `${isRoutine(v) ? "Report" : "Fault report"} submitted for ${plural(selected.size, "asset")}` : mode === "confirm" ? `${plural(selected.size, "asset")} filed as Confirmed Faulty` : "Maintenance logged");
                    if (currentView !== "maintenance" && mode !== "log" && tabOn("maintenance")) switchView("maintenance");
                } catch (er) { console.error(er); if (er && er.partial) stoppedSig = sig; err(friendlyError(er)); btn.disabled = false; }
            });
            if (preselectId) add(assetById(preselectId));
            renderSelected();
        }
    });
}

// v7.3.2: a step on a ticket goes through only while the ticket is still at the step this screen shows.
const ticketMust = t => ({ must: { stage: t.stage }, mustSay: "This ticket" });
// The ticket's asset isn't on this screen: without this look the ticket moved on while the stock record kept its old condition for good.
// True = go on (it was deleted, so there is nothing to change). Costs one read, only when the asset is missing here.
async function assetGone(t) {
    const no = m => (toast(m, "err", 9000), false), wait = stockNotReady();
    if (wait) return no(wait);
    let there = null;
    if (t.assetId) try { there = await store.getDoc("inventory", t.assetId); }
    catch (er) { if (!er || er.code !== "permission-denied") return no(friendlyError(er)); }       // (refused: not there, or not for this person to see)
    if (there) return no(`${t.assetLabel} is in the database, but not in the list on this screen. Reload the page, then try again.`);
    return seesAllStock() || no(`${t.assetLabel} is in a category you can't see, or was deleted, so its condition can't be changed from here. Ask an Admin to do this step.`);
}
// Pieces of a general asset: always "so many more / fewer than there are now", worked out inside the save, so two people closing two
// repairs at once don't undo each other. more = { faultyQty: +2, faultPendingQty: -1, qty: -1 }.
const pieces = more => (cur, data) => {
    const d = { ...data };
    ["faultyQty", "faultPendingQty", "qty"].forEach(k => { delete d[k]; if (more[k]) d[k] = Math.max(0, rawN(cur[k]) + more[k]); });
    const qty = d.qty === undefined ? units(cur) : d.qty, bad = d.faultyQty === undefined ? rawN(cur.faultyQty) : d.faultyQty;
    const left = usableUnits(cur);
    if (Math.max(more.faultyQty || 0, more.room || 0) > left) throw new Error(`${assetLabel(cur)}: only ${left} usable ${left === 1 ? "piece is" : "pieces are"} left, someone reported more a moment ago. Nothing was saved.`);
    if (bad > qty) d.faultyQty = qty;
    return Object.keys(d).length ? d : null;
};
// A unit reported while it is lent stays on that loan until it is received there: condBefore keeps "On Loan" through verify and repair,
// and a repair closed as fine puts it back to On Loan, never to Available (it could be lent twice). Looked at on the stored asset.
// The open loan on the screen counts too: a report verified before this version has no condBefore left.
const stillLent = cur => cur.condition === "On Loan" || cur.condBefore === "On Loan" || (!cur.condBefore && !isGeneral(cur) && !!openLoanFor(cur.id));
const keepLoan = (cur, d) => d.condition === undefined || RETIRED.includes(d.condition) || !stillLent(cur) ? d
    : ["Faulty", "On Repair", "Missing"].includes(d.condition) ? { ...d, condBefore: "On Loan" } : { ...d, condition: "On Loan", faultStatus: "", condBefore: "" };
function unitOps(a, patch, id, step, check) {
    const asked = Object.fromEntries(["condition", "faultStatus", "condBefore"].filter(k => patch[k] !== undefined).map(k => [k, patch[k]]));
    const m = wfAssetOps(a, a ? keepLoan(a, patch) : patch, "maintenance", id, step, (cur, d) => {
        if (check) check(cur);
        const w = keepLoan(cur, { ...d, ...asked });
        m.stays = w.condition === "On Loan" && asked.condition !== "On Loan";      // for the message afterwards
        return w;
    });
    return m;
}
// Two people reporting the same unit at the same moment: the second one is told, instead of leaving a second ticket behind.
const notReported = cur => { if (cur.faultStatus) throw new Error(`${assetLabel(cur)} was reported by someone else a moment ago. Nothing was saved. Take it off the list if there are others to report.`); };
// Routine work (not a fault): the asset's condition and counts are left alone, unless the person says it is faulty.
const isRoutine = v => !!v.logType && v.logType !== "Fault" && v.requestedCondition !== "Faulty";
const routineTicket = t => isRoutine(t) && !t.faultQty;
// Pieces of a general asset counted as not usable with no open ticket behind them (a repair closed as Faulty, On Repair or Missing).
const looseUnits = a => !isGeneral(a) ? 0 : Math.max(0, faultyUnits(a) - tickets.filter(t => t.assetId === a.id && t.stage !== "closed" && t.stage !== "rejected").reduce((n, t) => n + rawN(t.faultQty), 0));
function newTicketOps(a, v, mode) {
    const id = store.newId("maintenance");
    const stage = mode === "request" ? "request" : mode === "confirm" ? "confirmed" : "closed";
    const now = nowIso();
    const ticket = {
        assetId: a.id, assetLabel: assetLabel(a), category: a.category || "", brand: a.brand || "", model: a.model || "",
        internalAssetNo: dv(a.internalAssetNo), serialNo: dv(a.serialNo), assetNo: dv(a.assetNo),
        ...v, stage,
        requestedBy: myEmail(), requestedByName: myName(), requestedByUid: authUser.uid, requestedAt: now,
        history: [histEntry("request", v.faultDescription)]
    };
    const ops = [{ op: "set", col: "maintenance", id, data: ticket }];
    let changes = [];
    if (mode === "request" && isRoutine(v)) {
        delete ticket.faultQty;            // nothing is faulty: the asset stays as it is until someone verifies the report
    } else if (isGeneral(a) && mode !== "log") {
        // v5.13: a general asset keeps its condition; only the faulty units are counted (the rest stay available).
        const n = v.faultQty;
        const patch = { faultyQty: faultyUnits(a) + n };
        if (mode === "request") patch.faultPendingQty = pendingUnits(a) + n;
        const m = wfAssetOps(a, patch, "maintenance", id, stage, pieces({ faultyQty: n, ...(mode === "request" ? { faultPendingQty: n } : {}) }));
        ops.push(...m.ops);
        if (mode === "confirm") Object.assign(ticket, { verifiedBy: myEmail(), verifiedAt: now, verifyNotes: "Confirmed on submission", confirmedCondition: "Faulty" });
        if (mode === "confirm") ticket.history.push(histEntry(stage));
    } else if (mode === "request") {
        // The asset shows Faulty straight away, marked "awaiting confirmation"; a rejected report puts the old condition back.
        const patch = { faultStatus: "pending" };
        if (a.condition !== "Faulty") { patch.condition = "Faulty"; patch.condBefore = a.condition || "Available"; }
        if (!a.faultStatus) {
            // the condition to go back to is the one stored when the save lands
            const m = wfAssetOps(a, patch, "maintenance", id, "request", cur => (notReported(cur),
                { faultStatus: "pending", ...(cur.condition !== "Faulty" ? { condition: "Faulty", condBefore: cur.condition || "Available" } : {}) }));
            changes = m.changes;
            ops.push(...m.ops);
        }
    } else {
        const patch = {};
        const rc = isGeneral(a) && v.requestedCondition === "Faulty" ? "" : v.requestedCondition;   // a general line is never marked Faulty as a whole
        if (mode === "confirm") { patch.condition = rc || "Faulty"; patch.faultStatus = "confirmed"; patch.condBefore = ""; }
        else if (rc) patch.condition = rc;
        if (v.newSpace) patch.itemSpace = v.newSpace;
        if (v.newLocation) patch.itemLocation = v.newLocation;
        // "Log only" with status Available on a general asset: pieces that were kept as not usable go back into stock
        const back = mode === "log" && rc === "Available" ? Math.min(v.backQty || 0, looseUnits(a)) : 0;
        if (!back) delete ticket.backQty;
        if (back) { delete patch.condition; patch.faultyQty = faultyUnits(a) - back; ticket.backQty = back; }
        // ... and pieces logged as Faulty, On Repair or Missing are counted as not usable, written-off ones leave the total: never the whole line
        const n = mode === "log" && isGeneral(a) ? v.backQty || 0 : 0, off = v.requestedCondition;
        const bad = n && ["Faulty", "On Repair", "Missing"].includes(off) ? { faultyQty: n } : n && n < units(a) && RETIRED.includes(off) ? { qty: -n } : null;
        if (bad) { delete patch.condition; patch[bad.qty ? "qty" : "faultyQty"] = bad.qty ? units(a) - n : faultyUnits(a) + n; ticket.faultQty = n; }
        const m = bad || back ? wfAssetOps(a, patch, "maintenance", id, stage, pieces(bad ? { ...bad, room: n } : { faultyQty: -back })) : unitOps(a, patch, id, stage, mode === "confirm" && !a.faultStatus && notReported);
        changes = m.changes;
        ops.push(...m.ops);
        if (mode === "confirm") Object.assign(ticket, { verifiedBy: myEmail(), verifiedAt: now, verifyNotes: "Confirmed on submission", confirmedCondition: patch.condition });
        if (mode === "log") Object.assign(ticket, { resolvedBy: myEmail(), resolvedAt: now, resolution: "Logged (no repair needed)", finalCondition: bad ? off : patch.condition || a.condition });
        ticket.history.push(histEntry(stage));
    }
    const action = mode === "request" ? "Maintenance request" : mode === "confirm" ? "Maintenance confirmed" : `Maintenance log: ${v.logType}`;
    const unitNote = ticket.backQty ? `${plural(ticket.backQty, "piece")} back in stock · ` : ticket.faultQty ? `${ticket.faultQty} unit${ticket.faultQty === 1 ? "" : "s"} · ` : "";
    ops.push(makeLog(action, a, changes, unitNote + v.faultDescription, { ticketId: id }));
    return ops;
}

// ---------- 2. Verify & confirm ----------
async function openVerifyModal(t) {
    if (!ticketAsset(t) && !(await assetGone(t))) return;
    const a = ticketAsset(t), asked = t.requestedCondition || "";      // ("On Loan" needs a loan behind it: only the loan forms set it)
    showModal({
        title: `Verify &amp; Confirm · ${esc(t.assetLabel)}`, body: `
        <form id="vf-form" novalidate>
            <div class="ticket-summary">
                ${ticketAssetCell(t)}
                <div><span class="muted small">Reported by ${esc(t.requestedByName || t.requestedBy)} · ${fmtDateTime(t.requestedAt)} · <span class="lt ${typeClass(t.logType)}">${esc(t.logType)}</span></span>
                <p class="desc">${esc(t.faultDescription)}</p></div>
            </div>
            <div class="form-grid">
                ${a && isGeneral(a) && t.faultQty
                    ? `<div class="field"><label for="vf-qty">Units confirmed faulty <span class="hint">reported: ${num0(t.faultQty)}</span></label><input type="number" id="vf-qty" min="1" max="${num0(t.faultQty)}" value="${num0(t.faultQty)}"></div>`
                    : `<div class="field"><label for="vf-cond">Confirmed condition</label><select id="vf-cond">${routineTicket(t) ? condOptions(asked === "On Loan" ? "" : asked, "No change (routine work)", ["On Loan"]) : condOptions(asked && asked !== "On Loan" ? asked : "Faulty", "", ["On Loan"])}</select></div>`}
                <div class="field"><label>Current condition · location</label><input type="text" readonly value="${esc(a ? `${a.condition} · ${[dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › ")}` : "—")}"></div>
                ${placeFields("vf", t.newSpace || (a ? dv(a.itemSpace) : ""), t.newLocation || (a ? dv(a.itemLocation) : ""), { space: "Move to item space", location: "Move to item location" })}
                <div class="field span2"><label for="vf-notes">Verification notes *</label>
                    <textarea id="vf-notes" rows="3" placeholder="What did you check? What's the confirmed fault?"></textarea></div>
            </div>
            <p id="vf-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-ok">${routineTicket(t) ? "Confirm" : "Confirm faulty"}</button></div>
        </form>`,
        onMount(root) {
            onSubmit(root.querySelector("#vf-form"), async e => {
                e.preventDefault();
                const notes = root.querySelector("#vf-notes").value.trim();
                const errEl = root.querySelector("#vf-error");
                if (!notes) { errEl.textContent = "Add verification notes."; errEl.classList.remove("hidden"); return; }
                const unit = a && isGeneral(a) && t.faultQty;
                let cond = "Faulty", confirmedQty = 0;
                if (unit) {
                    confirmedQty = parseInt(root.querySelector("#vf-qty").value, 10) || 0;
                    if (confirmedQty < 1 || confirmedQty > t.faultQty) { errEl.textContent = `Confirm 1 to ${num0(t.faultQty)} units (use Reject if none are faulty).`; errEl.classList.remove("hidden"); return; }
                } else cond = root.querySelector("#vf-cond").value;
                const patch = unit
                    // units that were reported but not confirmed go back to available
                    ? { itemSpace: root.querySelector("#vf-space").value.trim(), itemLocation: root.querySelector("#vf-loc").value.trim(),
                        faultyQty: Math.max(0, faultyUnits(a) - (t.faultQty - confirmedQty)), faultPendingQty: Math.max(0, pendingUnits(a) - t.faultQty) }
                    : { condition: cond, itemSpace: root.querySelector("#vf-space").value.trim(), itemLocation: root.querySelector("#vf-loc").value.trim(),
                        faultStatus: cond === "Available" ? "" : "confirmed", condBefore: "" };
                const routine = routineTicket(t), done = routine && !["Faulty", "On Repair", "Missing"].includes(cond);
                if (routine && !cond) { delete patch.condition; delete patch.faultStatus; delete patch.condBefore; }
                const m = unit ? wfAssetOps(a, patch, "maintenance", t.id, "confirmed", pieces({ faultyQty: confirmedQty - t.faultQty, faultPendingQty: -t.faultQty })) : unitOps(a, patch, t.id, done ? "closed" : "confirmed");
                try {
                    await commitOps([
                        { op: "update", col: "maintenance", id: t.id, ...ticketMust(t), data: {
                            stage: done ? "closed" : "confirmed", verifiedBy: myEmail(), verifiedAt: nowIso(), verifyNotes: notes,
                            ...(done ? { resolvedBy: myEmail(), resolvedAt: nowIso(), resolution: "Logged (no repair needed)", finalCondition: cond || (a ? a.condition : "") } : {}),
                            confirmedCondition: cond, ...(unit ? { faultQty: confirmedQty, reportedQty: t.faultQty } : {}),
                            history: [...(t.history || []), histEntry(done ? "closed" : "confirmed", notes)] } },
                        ...m.ops,
                        makeLog("Maintenance verified", a || { label: t.assetLabel }, m.changes, notes, { ticketId: t.id })
                    ]);
                    closeDynModal();
                    toast(done ? `${t.assetLabel}: work logged, nothing to repair` : `${t.assetLabel} moved to Confirmed Faulty`);
                } catch (er) { errEl.textContent = friendlyError(er); errEl.classList.remove("hidden"); }
            });
        }
    });
}

async function rejectTicket(t) {
    if (!ticketAsset(t) && !(await assetGone(t))) return;
    const reason = await uiConfirm({ title: `Reject fault report for ${t.assetLabel}?`, confirmText: "Reject report", danger: true,
        input: { label: "Reason (recorded in the log)", required: true, requiredMsg: "Give a short reason." } });
    if (!reason) return;
    // Put the condition back to what it was before the report, unless it has moved on or another report is still open.
    const a = ticketAsset(t);
    const others = tickets.some(x => x.id !== t.id && x.assetId === t.assetId && x.stage === "request");
    const back = a && isGeneral(a) && t.faultQty
        // general asset: the reported units simply stop counting as faulty
        ? wfAssetOps(a, { faultyQty: Math.max(0, faultyUnits(a) - t.faultQty), faultPendingQty: Math.max(0, pendingUnits(a) - t.faultQty) }, "maintenance", t.id, "rejected", pieces({ faultyQty: -t.faultQty, faultPendingQty: -t.faultQty }))
        : a && !others && a.faultStatus === "pending"
        ? wfAssetOps(a, { condition: a.condition === "Faulty" && a.condBefore ? a.condBefore : a.condition, faultStatus: "", condBefore: "" }, "maintenance", t.id, "rejected",
            // the condition from before the report, as stored now (a loan received meanwhile may have changed it)
            cur => cur.faultStatus !== "pending" ? null : { faultStatus: "", condBefore: "", ...(cur.condition === "Faulty" && cur.condBefore ? { condition: cur.condBefore } : {}) })
        : { ops: [], changes: [] };
    try {
        await commitOps([
            { op: "update", col: "maintenance", id: t.id, ...ticketMust(t), data: {
                stage: "rejected", rejectReason: reason, rejectedBy: myEmail(), rejectedAt: nowIso(),
                history: [...(t.history || []), histEntry("rejected", reason)] } },
            ...back.ops,
            makeLog("Maintenance request rejected", a || { label: t.assetLabel }, back.changes, reason, { ticketId: t.id })
        ]);
        toast("Fault report rejected");
    } catch (er) { toast(friendlyError(er), "err"); }
}

// ---------- 3. Send to repair ----------
async function openSendRepairModal(t) {
    if (!ticketAsset(t) && !(await assetGone(t))) return;
    const a = ticketAsset(t);
    showModal({
        title: `Send to Repair · ${esc(t.assetLabel)}`, size: "sm", body: `
        <form id="sr-form" class="form-stack" novalidate>
            <div class="ticket-summary">${ticketAssetCell(t)}<p class="desc">${esc(t.verifyNotes || t.faultDescription)}</p></div>
            <div class="field"><label for="sr-vendor">Vendor name *</label>
                <input type="text" id="sr-vendor" data-combo="vendor" autocomplete="off" placeholder="e.g. Audio House SG"></div>
            <div class="form-grid">
                <div class="field"><label for="sr-date">Date sent *</label><input type="date" id="sr-date" value="${today()}"></div>
                <div class="field"><label for="sr-eta">Expected return</label><input type="date" id="sr-eta"></div>
            </div>
            <div class="field"><label for="sr-notes">Notes / job reference</label><input type="text" id="sr-notes" placeholder="Optional"></div>
            <p id="sr-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Send to Repair</button></div>
        </form>`,
        onMount(root) {
            onSubmit(root.querySelector("#sr-form"), async e => {
                e.preventDefault();
                const vendor = root.querySelector("#sr-vendor").value.trim();
                const date = root.querySelector("#sr-date").value;
                const errEl = root.querySelector("#sr-error");
                if (!vendor || !date) { errEl.textContent = "Vendor name and date sent are required."; errEl.classList.remove("hidden"); return; }
                const notes = root.querySelector("#sr-notes").value.trim();
                const m = a && isGeneral(a) && t.faultQty ? { ops: [], changes: [] }   // the faulty units stay counted; the rest of the line is untouched
                    : unitOps(a, { condition: "On Repair", faultStatus: "", condBefore: "" }, t.id, "repairing");
                try {
                    await commitOps([
                        { op: "update", col: "maintenance", id: t.id, ...ticketMust(t), data: {
                            stage: "repairing", vendor, dateSent: date, expectedReturn: root.querySelector("#sr-eta").value, sendNotes: notes,
                            sentBy: myEmail(), sentAt: nowIso(), history: [...(t.history || []), histEntry("repairing", `Vendor: ${vendor}`)] } },
                        ...m.ops,
                        makeLog("Sent to repair", a || { label: t.assetLabel }, m.changes, `Vendor: ${vendor}`, { ticketId: t.id })
                    ]);
                    closeDynModal();
                    toast(`${t.assetLabel} sent to ${vendor}`);
                } catch (er) { errEl.textContent = friendlyError(er); errEl.classList.remove("hidden"); }
            });
        }
    });
}

// ---------- 3b. Edit a repair job that is already at the vendor (vendor name, dates, notes) ----------
function openEditRepairModal(t) {
    const a = ticketAsset(t);
    showModal({
        title: `Edit Repair Details · ${esc(t.assetLabel)}`, size: "sm", body: `
        <form id="er-form" class="form-stack" novalidate>
            <div class="field"><label for="er-vendor">Vendor name *</label>
                <input type="text" id="er-vendor" data-combo="vendor" autocomplete="off" value="${esc(t.vendor || "")}"></div>
            <div class="form-grid">
                <div class="field"><label for="er-date">Date sent *</label><input type="date" id="er-date" value="${esc(String(t.dateSent || "").slice(0, 10))}"></div>
                <div class="field"><label for="er-eta">Expected return</label><input type="date" id="er-eta" value="${esc(String(t.expectedReturn || "").slice(0, 10))}"></div>
            </div>
            <div class="field"><label for="er-notes">Notes / job reference</label><input type="text" id="er-notes" value="${esc(t.sendNotes || "")}"></div>
            <p id="er-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Save changes</button></div>
        </form>`,
        onMount(root) {
            onSubmit(root.querySelector("#er-form"), async e => {
                e.preventDefault();
                const errEl = root.querySelector("#er-error");
                const next = { vendor: root.querySelector("#er-vendor").value.trim(), dateSent: root.querySelector("#er-date").value,
                    expectedReturn: root.querySelector("#er-eta").value, sendNotes: root.querySelector("#er-notes").value.trim() };
                if (!next.vendor || !next.dateSent) { errEl.textContent = "Vendor name and date sent are required."; errEl.classList.remove("hidden"); return; }
                const was = { vendor: t.vendor || "", dateSent: String(t.dateSent || "").slice(0, 10), expectedReturn: String(t.expectedReturn || "").slice(0, 10), sendNotes: t.sendNotes || "" };
                const changes = Object.keys(next).filter(k => next[k] !== was[k]).map(k => ({ field: k, from: was[k], to: next[k] }));
                if (!changes.length) { closeDynModal(); return; }
                const summary = changes.map(c => `${c.field}: ${c.from || "-"} → ${c.to || "-"}`).join(" · ");
                try {
                    await commitOps([
                        { op: "update", col: "maintenance", id: t.id, ...ticketMust(t), data: { ...next, history: [...(t.history || []), histEntry("repairing", `Repair details edited - ${summary}`)] } },
                        makeLog("Repair details edited", a || { label: t.assetLabel }, [], summary, { ticketId: t.id })
                    ]);
                    closeDynModal();
                    toast("Repair details updated");
                } catch (er) { errEl.textContent = friendlyError(er); errEl.classList.remove("hidden"); }
            });
        }
    });
}

// ---------- 4. Mark repaired / fixed in-house (returns the asset to the catalogue) ----------
async function openResolveModal(t) {
    if (!ticketAsset(t) && !(await assetGone(t))) return;
    const a = ticketAsset(t);
    const fromVendor = t.stage === "repairing";
    const onLoan = !!a && !(isGeneral(a) && t.faultQty) && stillLent(a), loan = onLoan && openLoanFor(a.id);
    showModal({
        title: `${fromVendor ? "Mark Repaired" : "Fixed In-house"} · ${esc(t.assetLabel)}`, size: "lg", body: `
        <form id="rs-form" novalidate>
            <div class="ticket-summary">${ticketAssetCell(t)}
                <div class="muted small">${fromVendor ? `At <b>${esc(t.vendor)}</b> since ${fmtDate(t.dateSent)} (${daysSince(t.dateSent || t.sentAt)} days)` : `Confirmed by ${esc(t.verifiedBy)}`}
                <p class="desc">${esc(t.verifyNotes || t.faultDescription)}</p></div>
            </div>
            <p class="muted small">Check every field before the asset goes back into the catalogue.</p>
            ${onLoan ? `<p class="warn-text small">This unit is still on loan${loan ? ` to ${esc(loanWho(loan))}` : ""}. With Available it goes back to On Loan; receive it in Equipment Loans when it is really back.</p>` : ""}
            <div class="form-grid cols-3">
                <div class="field"><label for="rs-cond">${a && isGeneral(a) && t.faultQty ? `Condition of the ${num0(t.faultQty)} unit${t.faultQty === 1 ? "" : "s"} *` : "Condition / status *"}</label><select id="rs-cond">${condOptions("Available", "", ["On Loan"])}</select>
                    ${a && isGeneral(a) && t.faultQty ? `<span class="muted small">Available puts them back in stock. Faulty, On Repair or Missing keeps them counted as not usable. A retired condition takes them off the quantity.</span>` : ""}</div>
                ${placeFields("rs", a ? dv(a.itemSpace) : "", a ? dv(a.itemLocation) : "")}
                <div class="field"><label for="rs-serial">Serial no <span class="hint">change if replaced</span></label><input type="text" id="rs-serial" class="mono" value="${esc(a ? dv(a.serialNo) : "")}"></div>
                <div class="field"><label for="rs-date">Date returned</label><input type="date" id="rs-date" value="${today()}"></div>
                <div class="field"><label for="rs-cost">Repair cost <span class="hint">optional</span></label><input type="text" id="rs-cost" inputmode="decimal" placeholder="$"></div>
                <div class="field span-all"><label for="rs-remarks">Asset remarks</label><input type="text" id="rs-remarks" value="${esc(a ? dv(a.remarks) : "")}"></div>
                <div class="field span-all"><label for="rs-notes">Resolution notes <span class="hint">optional</span></label>
                    <textarea id="rs-notes" rows="3" placeholder="What was repaired or replaced?"></textarea></div>
            </div>
            <p id="rs-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-ok">Return to inventory</button></div>
        </form>`,
        onMount(root) {
            onSubmit(root.querySelector("#rs-form"), async e => {
                e.preventDefault();
                const notes = root.querySelector("#rs-notes").value.trim();
                const errEl = root.querySelector("#rs-error");
                const cond = root.querySelector("#rs-cond").value;
                const patch = {
                    condition: cond, itemSpace: root.querySelector("#rs-space").value.trim(), itemLocation: root.querySelector("#rs-loc").value.trim(),
                    serialNo: root.querySelector("#rs-serial").value.trim(), remarks: root.querySelector("#rs-remarks").value.trim() || "-",
                    faultStatus: "", condBefore: ""
                };
                const unit = a && isGeneral(a) && t.faultQty;
                let m;
                if (unit) {
                    // the repaired units go back to available; units that are written off leave the quantity
                    // Faulty, On Repair or Missing: they are still not usable, so they stay counted as that (B30)
                    const gone = RETIRED.includes(cond) ? t.faultQty : 0, still = ["Faulty", "On Repair", "Missing"].includes(cond), was = t.stage === "request" ? -t.faultQty : 0;
                    m = wfAssetOps(a, { itemSpace: patch.itemSpace, itemLocation: patch.itemLocation, remarks: patch.remarks, serialNo: patch.serialNo,
                        // v6.8 (H7): confirming already took these units off "awaiting confirmation" (only a report closed unconfirmed still counts there)
                        ...(still ? {} : { faultyQty: Math.max(0, faultyUnits(a) - t.faultQty) }), ...(t.stage === "request" ? { faultPendingQty: Math.max(0, pendingUnits(a) - t.faultQty) } : {}),
                        ...(gone ? { qty: Math.max(0, units(a) - gone) } : {}) },
                        "maintenance", t.id, "closed", pieces({ faultyQty: still ? 0 : -t.faultQty, faultPendingQty: was, qty: -gone }));
                } else m = unitOps(a, patch, t.id, "closed");
                const cost = root.querySelector("#rs-cost").value.trim();
                const summary = [notes || (fromVendor ? "Repaired" : "Fixed in-house"), cost && `cost ${cost}`, fromVendor && `Vendor: ${t.vendor}`].filter(Boolean).join(" · ");
                try {
                    await commitOps([
                        { op: "update", col: "maintenance", id: t.id, ...ticketMust(t), data: {
                            stage: "closed", resolution: notes, finalCondition: cond, dateReturned: root.querySelector("#rs-date").value,
                            cost, resolvedBy: myEmail(), resolvedAt: nowIso(), history: [...(t.history || []), histEntry("closed", notes)] } },
                        ...m.ops,
                        makeLog(fromVendor ? "Repair completed" : "Fixed in-house", a || { label: t.assetLabel }, m.changes, summary, { ticketId: t.id })
                    ]);
                    closeDynModal();
                    toast(m.stays ? `${t.assetLabel}: repair closed. It is still on loan, so it stays On Loan until it is received in Equipment Loans` : `${t.assetLabel} returned to inventory as ${cond}`, "", m.stays ? 8000 : undefined);
                } catch (er) { errEl.textContent = friendlyError(er); errEl.classList.remove("hidden"); }
            });
        }
    });
}
