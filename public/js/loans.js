// =====================================================================
// Equipment Loans
//   requested --(approver picks exact units; units -> On Loan)--> approved
//   approved  --(member: Collected)--> collected
//   collected --(member: Return)--> returnRequested --(approver: Receive)--> returned (units restored)
//   requested --> rejected (approver) | cancelled (member);  approved --> cancelled (approver, units restored)
// v7.3 (B29): a general asset is lent by the piece: its unit on the loan says how many ({ lent, qty (still out), lost }), and the
// asset itself keeps the count (core.js loanPieces). Pieces that don't come back keep the loan open (still out) or leave the total (lost).
// A general unit without "lent" was lent the old way (the whole line On Loan) and closes the old way.
// Members only ever see equipment names, never asset numbers or serials.
// =====================================================================
const LOAN_STATUS = {
    requested: "Requested", approved: "Ready to collect", collected: "On loan", returnRequested: "Return pending",
    returned: "Returned", rejected: "Rejected", cancelled: "Cancelled"
};
const LOAN_FLOW = ["requested", "approved", "collected", "returnRequested", "returned"];
const piecesOut = l => (l.assigned || []).reduce((n, u) => n + (u.back ? 0 : u.lent ? rawN(u.qty) : 1), 0);
const cameBackInPart = l => OPEN_LOAN.includes(l.status) && (l.assigned || []).some(u => u.back || (u.lent && rawN(u.qty) < u.lent));
const loanItemsText = l => (l.items || []).map(i => `${i.qty} × ${i.name}`).join(", ") + (cameBackInPart(l) ? ` (${piecesOut(l)} still out)` : "");
const unitPieces = u => !u.lent ? "" : [`${plural(rawN(u.lent), "piece")}`, u.lost && `${u.lost} lost`, !u.back && rawN(u.qty) < u.lent && `${u.qty} still out`].filter(Boolean).join(" · ");
const isLoanOverdue = l => ["collected", "returnRequested"].includes(l.status) && !l.returnTbc && l.returnDate && l.returnDate < today();
// v5.3: return date "TBC" (returnTbc: true, returnDate ""). Never overdue; listed on Today once out over 30 days.
const loanTbc = l => !!l.returnTbc && !l.returnDate;
const loanReturnText = l => loanTbc(l) ? "TBC" : fmtDate(l.returnDate);   // for display
const loanReturnRaw = l => loanTbc(l) ? "TBC" : (l.returnDate || "");      // for logs / messages
const isLoanTbcLong = l => ["collected", "returnRequested"].includes(l.status) && loanTbc(l) && daysBetween(isDay(l.collectedAt || l.collectDate) ? l.collectedAt || l.collectDate : localDate(new Date(l.collectedAt || l.collectDate)), today()) > 30;
// H1: a big save goes in parts, and the loan's own change comes last (B6). A unit already moved by an earlier part that
// stopped (and was lost with a reload) carries this loan in wfRef and the step in wfStep: it is not moved or logged
// again, and a unit set aside by a stopped approval (loan still "requested") can be picked again or released.
const loanStepDone = (a, loanId, step) => !!a && a.wfCol === "loans" && a.wfRef === loanId && String(a.wfStep || "").startsWith(step + ":");
const lentHere = (a, loanId) => rawN(((a || {}).loanOut || {})[loanId]);      // pieces of a general asset out on this loan
const setAsideFor = (a, loanId) => !!a && !!loanId && (lentHere(a, loanId) > 0 || (a.condition === "On Loan" && loanStepDone(a, loanId, "approved")));
const releaseAsideOps = (l, step, keep) => inventory.filter(a => setAsideFor(a, l.id) && !(keep || []).includes(a.id))
    .flatMap(a => lentHere(a, l.id) ? wfAssetOps(a, {}, "loans", l.id, step, loanPieces(l.id, 0)).ops : wfAssetOps(a, { condition: "Available" }, "loans", l.id, step, (cur, d) => setAsideFor(cur, l.id) ? { ...d, condition: "Available" } : null).ops);
// v7.3.2: what coming back from loan l does to one unit, worked out on the asset as stored when the save lands (core.js wfAssetOps).
// Only a unit that is still out on this very loan changes. One that was lent again since, or is already back, is left alone; one
// reported faulty or sent to repair meanwhile keeps that (only its place moves, and a report that is rejected later doesn't put it
// back "On Loan"). data = the fields to change, cond = the condition it should get.
const outOn = (a, l) => !!a && a.condition === "On Loan" && !(a.wfCol === "loans" && a.wfRef !== l.id);
const faultMeanwhile = a => !!a && (!!a.faultStatus || ["Faulty", "On Repair", "Missing"].includes(a.condition));
const unitBack = (l, cond) => (cur, data) => {
    if (outOn(cur, l)) return { ...data, condition: cond, ...(cur.faultStatus || cur.condBefore ? { faultStatus: "", condBefore: "" } : {}) };
    if (!faultMeanwhile(cur) || loanStepDone(cur, l.id, "returned") || (cur.wfCol === "loans" && cur.wfRef !== l.id)) return null;
    const d = { ...data }; ["condition", "faultStatus", "condBefore"].forEach(k => delete d[k]);
    if (cur.condBefore === "On Loan") d.condBefore = cond;
    return Object.keys(d).length ? d : null;
};
// For the check-in windows: why a unit's condition is not asked for.
const unitNotOut = (a, l) => !a || outOn(a, l) ? "" : faultMeanwhile(a) ? `stays ${a.condition}: ${a.faultStatus === "pending" ? "a fault report is waiting" : "it was reported or sent for repair meanwhile"}` : a.condition === "On Loan" ? "is out on a newer loan and is left alone" : `is already back (${a.condition}) and is left alone`;
const loanMust = (l, st) => ({ must: { status: st || l.status }, mustSay: "This loan" });
// The "Return date TBC" tick: clears and disables the date box.
const tbcTickHtml = (id, on) => `<label class="check-inline tbc-tick"><input type="checkbox" id="${id}" ${on ? "checked" : ""}> Return date TBC</label>`;
function bindTbcTick(root, tickSel, dateSel, after) {
    const tick = root.querySelector(tickSel), date = root.querySelector(dateSel);
    let kept = date.value;
    tick.addEventListener("change", () => {
        if (tick.checked) { kept = date.value || kept; date.value = ""; } else date.value = kept;
        date.disabled = tick.checked;
        if (after) after();
    });
}
const loanOpen = new Set();   // loan rows opened to show details
const loanMine = l => authUser && l.requestedByUid === authUser.uid;
// v7.3: the pieces of "Approve, assign & receive loans" (each on for whoever has the big tick, until unticked), and the borrower's own steps.
const loanMay = k => can("loans", k), ownMay = (l, k) => loanMine(l) && can("loans", k);

function loanCard(l, approver) {
    const mine = loanMine(l);
    const overdue = isLoanOverdue(l);
    const nights = l.collectDate && l.returnDate ? daysBetween(l.collectDate, l.returnDate) : 0;
    const canSetDate = loanTbc(l) && ["approved", "collected", "returnRequested"].includes(l.status) && ((approver && loanMay("cancel")) || ownMay(l, "ownDate"));
    const step = LOAN_FLOW.indexOf(l.status);
    const showUnits = approver && (l.assigned || []).length;
    const actions = [];
    if (l.status === "requested") {
        if (approver && loanMay("approve")) actions.push(`<button type="button" class="btn btn-ok btn-sm" data-loan="approve" data-id="${esc(l.id)}">Approve…</button>`,
            `<button type="button" class="btn btn-danger btn-sm" data-loan="reject" data-id="${esc(l.id)}">Reject</button>`);
        if (ownMay(l, "ownCancel") || (mine && approver && (loanMay("cancel") || loanMay("approve")))) actions.push(`<button type="button" class="btn btn-sm" data-loan="cancel" data-id="${esc(l.id)}">Cancel request</button>`);
    } else if (l.status === "approved") {
        if (ownMay(l, "ownMove") || (approver && loanMay("approve"))) actions.push(`<button type="button" class="btn ${mine ? "btn-primary " : ""}btn-sm" data-loan="collected" data-id="${esc(l.id)}">Collected</button>`);
        if (approver && loanMay("cancel")) actions.push(`<button type="button" class="btn btn-sm" data-loan="void" data-id="${esc(l.id)}">Cancel loan</button>`);
    } else if (l.status === "collected") {
        if (ownMay(l, "ownMove") || (mine && approver && loanMay("approve"))) actions.push(`<button type="button" class="btn btn-primary btn-sm" data-loan="return" data-id="${esc(l.id)}">Return</button>`);
        if (approver && loanMay("receive")) actions.push(`<button type="button" class="btn btn-sm" data-loan="receive" data-id="${esc(l.id)}">Receive return…</button>`);
    } else if (l.status === "returnRequested") {
        if (approver && loanMay("receive")) actions.push(`<button type="button" class="btn btn-ok btn-sm" data-loan="receive" data-id="${esc(l.id)}">Receive return…</button>`);
        else if (mine) actions.push(`<span class="muted small">Waiting for the team to check it back in</span>`);
    }
    if (canSetDate) actions.push(`<button type="button" class="btn btn-sm" data-loan="setdate" data-id="${esc(l.id)}">Set return date</button>`);
    const open = loanOpen.has(l.id);
    const when = `Collect ${fmtDate(l.collectDate)} · Return ${loanTbc(l) ? "TBC" : fmtDate(l.returnDate)}`;
    const body = !open ? "" : `<div class="loan-body">${damagedHtml("loans", l)}
        <div class="card-sub">${l.source === "catalogue" ? `Lent from the catalogue by ${esc(l.requestedByName || l.requestedBy)} · ${fmtDateTime(l.requestedAt)}`
            : `${approver || !mine ? `Requested by ${esc(l.requestedByName || l.requestedBy)} · ` : "Requested "}${fmtDateTime(l.requestedAt)}`}</div>
        <dl class="kv">
            <dt>Collect</dt><dd>${fmtDate(l.collectDate)}</dd>
            <dt>Return</dt><dd>${loanTbc(l) ? `<b>TBC</b>${isLoanTbcLong(l) ? ` <span class="warn-text small">out over 30 days</span>` : ""}` : `${fmtDate(l.returnDate)} <span class="muted">(${plural(nights, "day")})</span>`}</dd>
            ${l.reason ? `<dt>Reason</dt><dd>${esc(l.reason)}</dd>` : ""}
            ${l.approveNote ? `<dt>Note</dt><dd>${esc(l.approveNote)}</dd>` : ""}
            ${l.rejectReason ? `<dt>Reason</dt><dd>${esc(l.rejectReason)}</dd>` : ""}
        </dl>
        ${showUnits ? `<div class="unit-list">${l.assigned.map(u => `<div><b>${esc(u.label)}</b>${u.lent ? `<span>${esc(unitPieces(u))}</span>` : u.back ? `<span>Back</span>` : ""}${canViewCol("assetNo") && u.assetNo ? `<span class="mono">${esc(u.assetNo)}</span>` : ""}${canViewCol("serialNo") && u.serialNo ? `<span class="mono">S/N ${esc(u.serialNo)}</span>` : ""}</div>`).join("")}</div>` : ""}
        ${step >= 0 ? `<div class="timeline">${LOAN_FLOW.map((s, i) => `<span class="${i <= step ? "on" : ""}">${esc(LOAN_STATUS[s])}</span>`).join("<span>›</span>")}</div>` : ""}
    </div>`;
    // v5.7: one line per loan (like the Asset Catalogue); click the line for the details, buttons stay on the line.
    return `<div class="asset-group loan-row ${overdue ? "overdue" : ""}">
        <div class="group-head ${open ? "open" : ""}" data-loan-toggle="${esc(l.id)}" role="button" tabindex="0" aria-expanded="${open}">
            <div class="group-title">
                <span class="chev ${open ? "open" : ""}">▶</span>
                <span class="group-name">${esc(loanItemsText(l))}</span>
                <span class="group-desc">For <b>${esc(loanWho(l))}</b></span>
            </div>
            <div class="group-badges"><span class="pill qty loan-when">${esc(when)}</span>
                <span class="st st-${overdue ? "overdue" : esc(l.status)}">${overdue ? "Overdue" : LOAN_STATUS[l.status] || esc(l.status)}</span>
                ${actions.length ? `<span class="loan-acts">${actions.join("")}</span>` : ""}</div>
        </div>
        ${body}
    </div>`;
}

// v5.7: identical loans (same equipment, borrower, status and dates) share one line; click it to see each loan.
const loanGroupKey = l => [l.status, loanItemsText(l), loanWho(l), l.collectDate || "", loanTbc(l) ? "TBC" : l.returnDate || "", isLoanOverdue(l) ? "late" : ""].join("|").toLowerCase();
function loanGroups(list) {
    const map = new Map();
    list.forEach(l => { const k = loanGroupKey(l); if (!map.has(k)) map.set(k, []); map.get(k).push(l); });
    return [...map.values()];
}
function loanGroup(g, approver) {
    const l = g[0], key = "grp:" + loanGroupKey(l), open = loanOpen.has(key), overdue = isLoanOverdue(l);
    const when = `Collect ${fmtDate(l.collectDate)} · Return ${loanTbc(l) ? "TBC" : fmtDate(l.returnDate)}`;
    // whole-group buttons (v5.7): the borrower returns them all at once; a loan manager receives them all at once
    const acts = [], gk = esc(loanGroupKey(l));
    if (l.status === "collected" && g.every(loanMine) && (loanMay("ownMove") || (approver && loanMay("approve")))) acts.push(`<button type="button" class="btn btn-primary btn-sm" data-loan-group="${gk}" data-gact="return">Return all (${g.length})</button>`);
    if (approver && loanMay("receive") && ["collected", "returnRequested"].includes(l.status)) acts.push(`<button type="button" class="btn btn-ok btn-sm" data-loan-group="${gk}" data-gact="receive">Receive all (${g.length})…</button>`);
    return `<div class="asset-group loan-row loan-group ${overdue ? "overdue" : ""}">
        <div class="group-head ${open ? "open" : ""}" data-loan-toggle="${esc(key)}" role="button" tabindex="0" aria-expanded="${open}">
            <div class="group-title">
                <span class="chev ${open ? "open" : ""}">▶</span>
                <span class="group-name">${esc(loanItemsText(l))}</span>
                <span class="tag">${g.length} loans</span>
                <span class="group-desc">For <b>${esc(loanWho(l))}</b></span>
            </div>
            <div class="group-badges"><span class="pill qty loan-when">${esc(when)}</span>
                <span class="st st-${overdue ? "overdue" : esc(l.status)}">${overdue ? "Overdue" : LOAN_STATUS[l.status] || esc(l.status)}</span>
                ${acts.length ? `<span class="loan-acts">${acts.join("")}</span>` : ""}</div>
        </div>
        ${open ? `<div class="loan-group-body">${g.map(x => loanCard(x, approver)).join("")}</div>` : ""}
    </div>`;
}

function renderLoans() {
    const host = $("loans-container");
    if (!host || !profile) return;
    const approver = can("loans", "manage");
    const seeAll = approver || can("loans", "viewAll");
    $("loans-sub").textContent = approver ? "Review requests, hand out the exact units, and check gear back in." : seeAll ? "Every loan, live. Only loan managers can approve or receive." : "Borrow gear for rehearsals and events. Requests need at least 2 days' notice.";
    const byDate = (a, b) => String(a.collectDate || a.requestedAt).localeCompare(String(b.collectDate || b.requestedAt));
    // v5.7: search + status filter (the bar at the top of the page)
    const q = lc(($("loan-search") || {}).value || "").trim(), stF = ($("loan-status") || {}).value || "ALL";
    const filtering = !!q || stF !== "ALL";
    paintHandoverBtn();
    if (loanHandover) { host.innerHTML = handoversHtml(); return; }
    const passes = l => (stF === "ALL" || (stF === "overdue" ? isLoanOverdue(l) : stF === "history" ? ["returned", "rejected", "cancelled"].includes(l.status) : l.status === stF))
        && (!q || lc([loanItemsText(l), loanWho(l), l.requestedByName, l.requestedBy, l.reason, l.approveNote, LOAN_STATUS[l.status], (l.assigned || []).map(u => `${u.label} ${u.assetNo || ""}`).join(" ")].join(" ")).includes(q));
    const section = (title, desc, list, emptyText) => filtering && !list.length ? "" : !list.length && seeAll ? `<div class="none-fold"><h3>${title}</h3><span class="muted small">${emptyText}</span></div>` : `<section class="board-section">
        <div class="board-head"><h3>${title}</h3><span class="count">${list.length}</span>${desc ? `<p class="muted small">${desc}</p>` : ""}</div>
        ${list.length ? `<div class="loan-list">${loanGroups(list).map(g => g.length > 1 ? loanGroup(g, approver) : loanCard(g[0], approver)).join("")}</div>` : `<div class="empty-state">${emptyText}</div>`}
    </section>`;
    const oldLoansBar = () => oldLoansAt
        ? `<p class="muted small old-bar">Finished loans ${oldFrom ? `requested since ${esc(fmtDate(oldFrom))}, ` : ""}loaded ${esc(fmtDateTime(new Date(oldLoansAt).toISOString()))}. <button type="button" class="link-btn" data-old-loans="refresh">Refresh</button>${oldFrom ? ` · <button type="button" class="btn btn-sm" data-old-loans="earlier" ${oldLoading ? "disabled" : ""}>${oldLoading ? "Loading…" : "Load earlier"}</button>` : ""}</p>`
        : `<p class="muted small old-bar">${oldLoading ? "Loading finished loans…" : `Only loans finished since you opened the app are listed. <button type="button" class="btn btn-sm" data-old-loans="load">Load finished loans</button>`}</p>`;
    if (!oldLoansAt && !oldLoading && Date.now() - oldFailedAt > 30000 && (stF === "history" || q)) setTimeout(loadFinishedLoans, 0);   // looking for a past loan: fetch them (R4: borrowers too)
    const none = `<div class="empty-state">No loans match${q ? ` “${esc(q)}”` : ""}. <button type="button" class="link-btn" data-do="clearLoanFilters">Clear search</button></div>`;
    let html;
    if (seeAll) {
        const st = s => loans.filter(l => l.status === s && passes(l)).sort(byDate);
        const finished = loans.filter(l => ["returned", "rejected", "cancelled"].includes(l.status) && passes(l))
            .sort((a, b) => String(b.returnedAt || b.rejectedAt || b.cancelledAt || b.requestedAt).localeCompare(String(a.returnedAt || a.rejectedAt || a.cancelledAt || a.requestedAt)));
        const history = filtering ? finished.slice(0, 100) : finished.slice(0, oldLoansAt ? 300 : 12);
        html =
            section("Requests", "Approve to assign exact units - they switch to On Loan in the catalogue.", st("requested"), "No new requests") +
            section("Returns to receive", "The borrower says it's back. Check each unit in.", st("returnRequested"), "Nothing waiting") +
            section("Ready for collection", "Approved and waiting for the borrower to pick up.", st("approved"), "Nothing waiting") +
            section("On loan", "", st("collected"), "Nothing out on loan") +
            section("Recent history", "", history, "No finished loans yet");
    } else {
        const mine = loans.filter(l => loanMine(l) && passes(l));
        const active = mine.filter(l => ["requested", ...OPEN_LOAN].includes(l.status)).sort(byDate);
        const past = mine.filter(l => !active.includes(l)).sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt))).slice(0, filtering ? 100 : oldLoansAt ? 300 : 10);
        html = section("My active loans", "", active, `No active loans. Use <b>+ Request Loan</b> to borrow gear.`) +
            (past.length ? section("Past loans", "", past, "") : "");
    }
    host.innerHTML = filtering && !html ? none : html + oldLoansBar();
}
// ---------- v5.11: finished loans load on request (loan managers only keep open loans live) ----------
let prevLiveLoanIds = new Set(), oldLoading = false, oldFailedAt = 0, oldFrom = "";
function mergeLoans() {
    const live = new Set(liveLoans.map(l => l.id));
    loans = [...liveLoans, ...oldLoans.filter(l => !live.has(l.id))];
    dataChanged();
}
// A loan that just left the live list (returned, rejected, cancelled) is read once and added to the finished ones.
function keepJustClosed(rows) {
    const now = new Set(rows.map(l => l.id));
    const gone = [...prevLiveLoanIds].filter(id => !now.has(id) && !oldLoans.some(l => l.id === id));
    prevLiveLoanIds = now;
    if (!gone.length) return;
    // Codex 43: many closed at once (a big group): each still shows in Recent history. A few at a time, 1 read each.
    // One that can't be read now is asked for again with the next change.
    Bundles.inGroups(gone, id => store.getDoc("loans", id).catch(() => { prevLiveLoanIds.add(id); return null; })).then(docs => {
        docs.filter(d => d && !["requested", ...OPEN_LOAN].includes(d.status)).forEach(d => { if (!oldLoans.some(l => l.id === d.id)) oldLoans.push(d); });
        mergeLoans();
    });
}
// P6: people who see everyone's loans get the last 3 months first and 3 more with each "Load earlier"; a borrower's own are few and come at once.
const OLD_STEP = 92, FINISHED = ["returned", "rejected", "cancelled"];
async function loadFinishedLoans(force, earlier) {
    if (oldLoading) return;
    oldLoading = true;
    try {
        // R4: borrowers' own finished loans load the same way (their live list holds only open ones now).
        const seeAll = can("loans", "manage") || can("loans", "viewAll"), mine = seeAll ? [] : [["requestedByUid", "==", authUser.uid]];
        const upTo = seeAll && earlier ? oldFrom : "", from = !seeAll ? "" : addDays(-OLD_STEP, upTo ? new Date(upTo + "T00:00:00Z") : new Date());
        const r = await Bundles.cachedList(store, oldKey("loans" + (from ? ":" + from : "")), !seeAll
            ? () => store.getAll("loans", { where: [...mine, ["status", "in", FINISHED]] })
            : async () => (await store.getAll("loans", { where: [["requestedAt", ">=", from], ...(upTo ? [["requestedAt", "<", upTo]] : [])] })).filter(l => FINISHED.includes(l.status)), force);
        const byId = new Map(r.rows.map(l => [l.id, l]));
        oldLoans.forEach(l => byId.set(l.id, l));                 // what closed while the app was open is fresher
        oldLoans = [...byId.values()]; oldLoansAt = r.at; oldFrom = from;
        mergeLoans(); oldFailedAt = 0;
    } catch (err) { oldFailedAt = Date.now(); toast(friendlyError(err), "err"); }      // asked for again by the button, or after 30 s
    oldLoading = false;
    renderLoans();
}

function clearLoanFilters() {
    if ($("loan-search")) $("loan-search").value = "";
    if ($("loan-status")) $("loan-status").value = "ALL";
    renderLoans();
}

$("loans-container").addEventListener("click", e => {
    const ob = e.target.closest("[data-old-loans]");
    if (ob) return loadFinishedLoans(ob.dataset.oldLoans === "refresh", ob.dataset.oldLoans === "earlier");
    const gb = e.target.closest("[data-loan-group]");
    if (gb) {
        const list = loans.filter(l => loanGroupKey(l) === gb.dataset.loanGroup);
        if (list.some(loanBlocked)) return toast(damagedSay("loan", "changed"), "err", 8000);
        return list.length ? (gb.dataset.gact === "return" ? requestReturnMany(list) : openLoanReceiveMany(list)) : undefined;
    }
    const fix = e.target.closest("[data-fix-lines]");
    if (fix) return fixDamagedLines("loans", loans.find(x => x.id === fix.dataset.fixLines));
    const b = e.target.closest("[data-loan]");
    if (!b) {
        const t = e.target.closest("[data-loan-toggle]");
        if (t) { const id = t.dataset.loanToggle; if (loanOpen.has(id)) loanOpen.delete(id); else loanOpen.add(id); renderLoans(); }
        return;
    }
    const l = loans.find(x => x.id === b.dataset.id);
    if (!l) return;
    if (["approve", "collected", "return", "receive", "void"].includes(b.dataset.loan) && loanBlocked(l)) return toast(damagedSay("loan", "changed"), "err", 8000);
    ({ approve: openLoanApprove, reject: rejectLoan, cancel: cancelLoanRequest, collected: markCollected,
        return: requestReturn, receive: openLoanReceive, void: voidLoan, setdate: setLoanReturnDate })[b.dataset.loan](l);
});

// A damaged line stops everyone until it is put right; a damaged unit only an Admin can look at and go on with.
const loanBlocked = l => damagedLines(l).length > 0 || (damagedUnits(l) > 0 && !isAdmin());
const loanHist = (l, status, note) => [...(l.history || []), { status, at: nowIso(), by: myEmail(), note: note || "" }];

// ---------- Request ----------
function openLoanRequest() {
    if (!can("loans", "request")) return;
    const notice = window.APP_CONFIG.loanNoticeDays || 2;
    let earliest = addDays(notice);
    const lines = [];
    showModal({
        title: "Request a loan", body: `
        <form id="ln-form" class="form-stack" novalidate>
            <div class="field"><label for="ln-search">Equipment</label>
                <input type="text" id="ln-search" data-combo="equipment" autocomplete="off" placeholder="Type an equipment name, e.g. SM58, wireless, speaker">
                <span class="muted small">Pick from the list. Not listed? Type its name and press Enter. Add as many as you need.</span><div data-fav-strip="gear"></div></div>
            <div class="line-list" id="ln-lines"></div>
            <div class="field"><label for="ln-who">Borrower name *</label>
                <input type="text" id="ln-who" data-combo="borrower" autocomplete="off" value="${esc(myName())}" placeholder="Who is taking the gear?">
                <span class="muted small">Change it if you're borrowing for someone else or a group, e.g. “Choir CCA - Wei Ling”.</span></div>
            <div class="form-grid">
                <div class="field"><label for="ln-collect">Collection date *</label><input type="date" id="ln-collect" min="${earliest}" value="${earliest}"></div>
                <div class="field"><label for="ln-return">Return date *</label><input type="date" id="ln-return" min="${earliest}" value="${addDays(notice + 2)}">${tbcTickHtml("ln-tbc")}</div>
            </div>
            <p class="date-note" id="ln-dates"></p>
            <div class="field"><label for="ln-reason">Reason for loan <span class="hint">optional</span></label><textarea id="ln-reason" rows="2" placeholder="e.g. CCA rehearsal at LT1"></textarea></div>
            <p id="ln-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Submit request</button></div>
        </form>`,
        onMount(root) {
            const search = root.querySelector("#ln-search");
            const err = m => { const p = root.querySelector("#ln-error"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
            const renderLines = () => {
                root.querySelector("#ln-lines").innerHTML = lines.length ? lines.map((l, i) => `<div class="line-item">
                    <div class="name">${esc(l.name)}<span>${esc(l.category || "Custom item")}${l.available !== undefined ? ` · ${l.available} available now` : ""}</span></div>
                    <label class="muted small" for="ln-q-${i}">Qty</label><input type="number" id="ln-q-${i}" min="1" max="999" value="${l.qty}" data-qty="${i}">
                    <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove">✕</button></div>`).join("")
                    : `<div class="muted small sel-empty">No equipment added yet.</div>`;
            };
            const addLine = (name, data) => {
                name = String(name || "").trim();
                if (!name) return;
                const ex = lines.find(l => lc(l.name) === lc(name));
                if (!ex && lines.length >= 100) return err("A request holds up to 100 lines.");
                if (ex) ex.qty = lineQty(ex.qty + 1);
                else lines.push({ name, brand: data ? data.brand : "", model: data ? data.model : "", category: data ? data.category : "", qty: 1, available: data ? data.available : undefined });
                search.value = "";
                err("");
                renderLines();
            };
            const dateNote = () => {
                const c = root.querySelector("#ln-collect"), r = root.querySelector("#ln-return");
                r.min = c.value || earliest;
                const n = c.value && r.value ? daysBetween(c.value, r.value) : 0;
                if (root.querySelector("#ln-tbc").checked) return void (root.querySelector("#ln-dates").textContent = `Earliest collection: ${fmtDate(earliest)} (${notice} days' notice). Return date to be confirmed - set it later on the loan.`);
                root.querySelector("#ln-dates").textContent = `Earliest collection: ${fmtDate(earliest)} (${notice} days' notice).` + (c.value && r.value && n >= 0 ? ` Loan length: ${plural(n, "day")}.` : "");
            };
            search.addEventListener("combo:pick", e => addLine(e.detail.value, e.detail.data));
            search.addEventListener("combo:commit", () => addLine(search.value));
            search.addEventListener("keydown", e => { if (e.key === "Enter" && search.value.trim() && !e.defaultPrevented) { e.preventDefault(); addLine(search.value); } });
            root.querySelector("#ln-lines").addEventListener("input", e => { const q = e.target.dataset.qty; if (q !== undefined) lines[+q].qty = lineQty(e.target.value); });
            root.querySelector("#ln-lines").addEventListener("click", e => { const r = e.target.closest("[data-rm]"); if (r) { lines.splice(+r.dataset.rm, 1); renderLines(); } });
            root.querySelector("#ln-collect").addEventListener("change", dateNote);
            root.querySelector("#ln-return").addEventListener("change", dateNote);
            bindTbcTick(root, "#ln-tbc", "#ln-return", dateNote);
            onSubmit(root.querySelector("#ln-form"), async e => {
                e.preventDefault();
                if (search.value.trim()) addLine(search.value);
                const tbc = root.querySelector("#ln-tbc").checked;
                const collect = root.querySelector("#ln-collect").value, ret = tbc ? "" : root.querySelector("#ln-return").value;
                if (!lines.length) return err("Add at least one piece of equipment.");
                // worked out again now: the form may have been open since yesterday
                if (addDays(notice) !== earliest) { earliest = addDays(notice); root.querySelector("#ln-collect").min = earliest; dateNote(); }
                if (!collect || collect < earliest) return err(`Collection date must be ${fmtDate(earliest)} or later (${notice} days' notice).`);
                if (!tbc && (!ret || ret < collect)) return err("Return date must be on or after the collection date, or tick Return date TBC.");
                if (await alreadySaved("loans")) { closeDynModal(); return toast("Loan request sent"); }
                const id = formId("loans");
                const reason = root.querySelector("#ln-reason").value.trim();
                const who = root.querySelector("#ln-who").value.trim();
                if (!who) return err("Enter the borrower's name.");
                const items = lines.map(l => ({ name: l.name, brand: l.brand || "", model: l.model || "", category: l.category || "", qty: l.qty }));
                try {
                    await commitOps([
                        { op: "set", col: "loans", id, data: {
                            requestedByUid: authUser.uid, requestedBy: myEmail(), requestedByName: myName(), requestedAt: nowIso(),
                            borrowerName: who, source: "request",
                            items, collectDate: collect, returnDate: ret, returnTbc: tbc, reason, status: "requested", assigned: [],
                            history: [{ status: "requested", at: nowIso(), by: myEmail(), note: "" }] } },
                        makeLog("Loan requested", { label: items.map(i => `${i.qty}× ${i.name}`).join(", ") }, [], `For ${who} · ${collect} → ${ret || "TBC"}${reason ? ` · ${reason}` : ""}`, { ticketId: id })
                    ]);
                    items.slice().reverse().forEach(i => Fav.used("gear", lc(i.name), i.name));
                    closeDynModal();
                    toast("Loan request sent");
                    if (currentView !== "loans") switchView("loans");
                } catch (er) { err(friendlyError(er)); }
            });
            renderLines();
            dateNote();
            needStock().then(() => { if (root.isConnected) Fav.paint("gear"); });
        }
    });
}

// ---------- Approve: pick exact units ----------
function openLoanApprove(l) {
    if (!loanMay("approve")) return;
    const saveKey = "loan-approve:" + l.id;
    const eq = new Map(equipmentList().map(e => [e.name, e]));
    // a general asset fills a line by the piece, so such a line starts with one box; "+ Another unit" adds more
    const bulkFor = it => it.model ? inventory.filter(a => isGeneral(a) && lc(a.model) === lc(it.model) && (!it.brand || lc(a.brand) === lc(it.brand)) && a.condition === "Available" && usableUnits(a) > 0) : [];
    const slotHtml = (it, li, k) => `<div class="slot" data-slot="${li}-${k}">
            <input type="text" data-combo="loanAsset" data-combo-strict="1" data-model="${esc((it.brand || "") + "|" + (it.model || ""))}" data-line="${li}" data-loan="${esc(l.id)}" autocomplete="off"
                placeholder="Type or scan Equipment ID: Asset No, Serial, Internal No" aria-label="Unit ${k + 1} for ${esc(it.name)}">
            <label class="slot-qty hidden">Pieces <input type="number" min="1" max="99999" inputmode="numeric" data-pieces aria-label="How many pieces for ${esc(it.name)}"></label>
            <button type="button" class="icon-btn" data-clear-slot title="Leave this unit out" aria-label="Clear">✕</button>
            <div class="unit-card hidden"></div></div>`;
    const linesHtml = (l.items || []).map((it, li) => `<div class="fulfil-line" data-line-box="${li}">
        <h4>${esc(it.qty)} × ${esc(it.name)} ${it.model ? `<span class="muted small">${eq.has(it.name) ? `${eq.get(it.name).available} available` : ""}</span>` : `<span class="muted small">custom item - pick any unit</span>`}</h4>
        ${Array.from({ length: bulkFor(it).length ? 1 : lineQty(it.qty) }, (_, k) => slotHtml(it, li, k)).join("")}
        <button type="button" class="link-btn" data-more-slot="${li}">+ Another unit</button>
    </div>`).join("");
    const aside = inventory.filter(a => setAsideFor(a, l.id));
    showModal({
        title: "Approve loan", size: "lg", body: `
        <form id="la-form" class="form-stack" novalidate>
            <div class="ticket-summary"><div class="asset-cell"><b>${esc(l.requestedByName || l.requestedBy)}</b><span>${esc(l.requestedBy)}</span></div>
                <div><span class="muted small">${fmtDate(l.collectDate)} → ${loanReturnText(l)}</span><p class="desc">${esc(l.reason || "No reason given")}</p></div></div>
            <p class="muted small" style="margin:0">Assign the exact unit for each item. Details fill in automatically, and the units are set to <b>On Loan</b> when you approve. For a general asset, type how many pieces: the rest stays available.</p>
            ${aside.length ? `<p class="muted small" style="margin:0">${plural(aside.length, "unit")} already set aside for this loan by an approval that stopped part-way ${aside.length === 1 ? "is" : "are"} picked below.</p>` : ""}
            ${linesHtml}
            <div class="field"><label for="la-note">Note to borrower <span class="hint">optional</span></label><input type="text" id="la-note" placeholder="e.g. Collect from the Mic Store after 2pm"></div>
            <p id="la-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-ok">Approve &amp; set On Loan</button></div>
        </form>`,
        onMount(root) {
            const boxes = () => Array.from(root.querySelectorAll("input[data-combo='loanAsset']")), piecesBox = inp => inp.parentElement.querySelector("[data-pieces]");
            const freeOf = a => usableUnits(a) + lentHere(a, l.id);
            const fill = (inp, a, n) => {
                const card = inp.parentElement.querySelector(".unit-card"), qty = piecesBox(inp), bulk = !!a && isGeneral(a);
                inp.dataset.assetId = a ? a.id : "";
                card.classList.toggle("hidden", !a);
                qty.parentElement.classList.toggle("hidden", !bulk);
                qty.value = "";
                if (bulk) {
                    const line = l.items[+inp.dataset.line], got = boxes().filter(i => i !== inp && i.dataset.line === inp.dataset.line && i.dataset.assetId).reduce((s, i) => s + (rawN(piecesBox(i).value) || 1), 0);
                    qty.max = freeOf(a);
                    qty.value = n || Math.max(1, Math.min(freeOf(a), lineQty(line.qty) - got));
                    const on = showsWith(equipName(a));
                    card.innerHTML = [["Item", equipName(a)], ["Available", `${freeOf(a)} of ${units(a)}`], ["Location", [dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › ")]].map(([k, v]) => `<div><span>${k}</span>${esc(v || "—")}</div>`).join("")
                        + (on.length ? `<p class="warn-text small slot-note">${freeOf(a)} available, ${on.reduce((s, x) => s + x.n, 0)} of these ${on.length === 1 && on[0].n === 1 ? "is" : "are"} out on ${esc(on.slice(0, 3).map(x => x.title).join(", "))}${on.length > 3 ? ` and ${on.length - 3} more` : ""}</p>` : "");
                } else if (a) card.innerHTML = [["Internal No", a.internalAssetNo], ["Asset No", a.assetNo], ["Serial No", a.serialNo], ["Code / AEV", a.code],
                    ["Model", `${a.brand} ${a.model}`], ["Location", [dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › ")], ["Condition", a.condition]]
                    .map(([k, v]) => `<div><span>${k}</span>${esc(dv(v) || "—")}</div>`).join("");
            };
            root.addEventListener("combo:pick", e => { if (e.target.dataset.combo === "loanAsset") fill(e.target, e.detail.data); });
            root.addEventListener("input", e => { if (e.target.dataset.combo === "loanAsset" && e.target.dataset.assetId) fill(e.target, null); });
            root.addEventListener("click", e => {
                const more = e.target.closest("[data-more-slot]");
                if (!more) return;
                const li = +more.dataset.moreSlot;
                more.insertAdjacentHTML("beforebegin", slotHtml(l.items[li], li, more.parentElement.querySelectorAll(".slot").length));
                more.previousElementSibling.querySelector("input").focus();
            });
            root.addEventListener("click", e => { const c = e.target.closest("[data-clear-slot]"); if (c) { const inp = c.parentElement.querySelector("input"); inp.value = ""; fill(inp, null); } });
            aside.forEach(a => {
                const free = Array.from(root.querySelectorAll("input[data-combo='loanAsset']")).filter(i => !i.dataset.assetId);
                const inp = free.find(i => lc(i.dataset.model) === lc(`${a.brand || ""}|${a.model || ""}`)) || free.find(i => lc(i.dataset.model.split("|")[1]) === lc(a.model)) || free[0];
                if (inp) { inp.value = assetLabel(a); fill(inp, a, lentHere(a, l.id)); }
            });
            // one general line fits and nothing else does: it is filled in, only the number needs a look
            (l.items || []).forEach((it, li) => {
                const inp = boxes().find(i => +i.dataset.line === li), fits = bulkFor(it);
                if (inp && !inp.dataset.assetId && fits.length === 1 && !inventory.some(a => !isGeneral(a) && a.condition === "Available" && lc(a.model) === lc(it.model))) { inp.value = assetLabel(fits[0]); fill(inp, fits[0]); }
            });
            onSubmit(root.querySelector("#la-form"), async e => {
                e.preventDefault();
                const err = m => { const p = root.querySelector("#la-error"); p.textContent = m; p.classList.remove("hidden"); };
                // B6: the last press stopped part-way (some units are already On Loan): send just the rest.
                if (unfinishedSaves.has(saveKey)) {
                    try { await commitOps([], { resume: saveKey }); closeDynModal(); toast("Approved · all units set to On Loan"); } catch (er) { err(friendlyError(er)); }
                    return;
                }
                const picked = Array.from(root.querySelectorAll("input[data-combo='loanAsset']")).filter(i => i.dataset.assetId);
                const typedButNotPicked = Array.from(root.querySelectorAll("input[data-combo='loanAsset']")).filter(i => i.value.trim() && !i.dataset.assetId);
                if (typedButNotPicked.length) return err("Choose each unit from the suggestions list (or clear it with ✕).");
                if (!picked.length) return err("Assign at least one unit.");
                const pieceOf = new Map();                       // general asset id -> pieces, over all the lines
                for (const i of picked) {
                    const a = assetById(i.dataset.assetId);
                    if (!a || !isGeneral(a)) continue;
                    const v = piecesBox(i).value.trim();
                    if (!/^[1-9]\d{0,4}$/.test(v)) return err(`Type how many pieces of ${assetLabel(a)} (1 or more).`);
                    pieceOf.set(a.id, (pieceOf.get(a.id) || 0) + +v);
                    if (pieceOf.get(a.id) > freeOf(a)) return err(`${assetLabel(a)}: only ${plural(freeOf(a), "piece")} available.`);
                }
                const unique = picked.filter((i, k) => !pieceOf.has(i.dataset.assetId) || picked.findIndex(x => x.dataset.assetId === i.dataset.assetId) === k);
                const ids = unique.map(i => i.dataset.assetId);
                if (new Set(ids).size !== ids.length) return err("The same unit is assigned twice.");
                const unitsUnavailable = ids.map(assetById).filter(a => !a || (a.condition !== "Available" && !setAsideFor(a, l.id)));
                if (unitsUnavailable.length) return err(`${unitsUnavailable.map(a => a ? assetLabel(a) : "A unit").join(", ")} is no longer Available.`);
                const note = root.querySelector("#la-note").value.trim();
                const assigned = unique.map(i => { const a = assetById(i.dataset.assetId), n = pieceOf.get(a.id); return {
                    assetId: a.id, label: assetLabel(a), brand: a.brand || "", model: a.model || "", category: a.category || "",
                    serialNo: dv(a.serialNo), assetNo: dv(a.assetNo), internalAssetNo: dv(a.internalAssetNo), prevCondition: setAsideFor(a, l.id) ? "Available" : a.condition, line: +i.dataset.line, ...(n ? { lent: n, qty: n } : {}) }; });
                // v7.3: "still Available" (and the request still open) is checked again on the stored records inside the save
                const ops = [{ op: "update", col: "loans", id: l.id, must: { status: "requested" }, mustSay: "This loan request", data: {
                    status: "approved", assigned, assetIds: assigned.map(u => u.assetId), approvedBy: myEmail(), approvedAt: nowIso(), approveNote: note, history: loanHist(l, "approved", note) } }];
                assigned.forEach(u => {
                    const a = assetById(u.assetId);
                    if (u.lent) {
                        if (lentHere(a, l.id) === u.lent) return;
                        const m = wfAssetOps(a, {}, "loans", l.id, "approved", loanPieces(l.id, u.lent));
                        m.ops.forEach(o => { o.must = { condition: "Available" }; o.mustSay = assetLabel(a); });
                        ops.push(...m.ops, makeLog("Loan approved", a, [], `${plural(u.lent, "piece")} · ${l.requestedByName || l.requestedBy} · return ${loanReturnRaw(l)}`, { ticketId: l.id }));
                        return;
                    }
                    if (setAsideFor(a, l.id)) return;            // H1: already On Loan for this loan (and logged)
                    const m = wfAssetOps(a, { condition: "On Loan" }, "loans", l.id, "approved");
                    m.ops.forEach(o => { o.must = { condition: "Available" }; o.mustSay = assetLabel(a); });
                    ops.push(...m.ops, makeLog("Loan approved", a, m.changes, `${l.requestedByName || l.requestedBy} · return ${loanReturnRaw(l)}`, { ticketId: l.id }));
                });
                ops.push(...releaseAsideOps(l, "released", ids));   // set aside earlier but left out now: back on the shelf
                const short = (l.items || []).reduce((s, x) => s + x.qty, 0) - assigned.reduce((s, u) => s + (u.lent || 1), 0);
                try {
                    await commitOps(ops, { resume: saveKey });
                    closeDynModal();
                    const pcs = assigned.reduce((s, u) => s + rawN(u.lent), 0), whole = assigned.filter(u => !u.lent).length;
                    toast(`Approved · ${[whole && `${plural(whole, "unit")} set to On Loan`, pcs && `${plural(pcs, "piece")} lent`].filter(Boolean).join(", ")}${short > 0 ? ` (${short} not assigned)` : ""}`);
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
}

async function rejectLoan(l) {
    const reason = await uiConfirm({ title: "Reject this loan request?", confirmText: "Reject", danger: true,
        message: loanItemsText(l), input: { label: "Reason (the borrower sees this)", required: true, requiredMsg: "Give a short reason." } });
    if (!reason) return;
    try {
        await commitOps([
            { op: "update", col: "loans", id: l.id, ...loanMust(l, "requested"), data: { status: "rejected", rejectReason: reason, rejectedBy: myEmail(), rejectedAt: nowIso(), history: loanHist(l, "rejected", reason) } },
            makeLog("Loan rejected", { label: loanItemsText(l) }, [], `${l.requestedByName || l.requestedBy}: ${reason}`, { ticketId: l.id }),
            ...releaseAsideOps(l, "rejected")                // H1: units set aside by an approval that stopped part-way
        ], { resume: "loan-reject:" + l.id });
        toast("Loan request rejected");
    } catch (er) { toast(friendlyError(er), "err"); }
}

async function cancelLoanRequest(l) {
    // H1: only a loan manager can put units set aside by a stopped approval back (the borrower's cancel can't move assets).
    const manage = loanMay("approve") || loanMay("cancel");
    if (!manage && inventory.some(a => setAsideFor(a, l.id))) return toast("Some units were already set aside for this request. Ask a loan manager to reject it, so they go back on the shelf.", "err");
    if (!(await uiConfirm({ title: "Cancel this request?", message: loanItemsText(l), confirmText: "Cancel request", cancelText: "Keep it" }))) return;
    try {
        await commitOps([
            { op: "update", col: "loans", id: l.id, ...loanMust(l, "requested"), data: { status: "cancelled", cancelledAt: nowIso(), history: loanHist(l, "cancelled") } },
            makeLog("Loan request cancelled", { label: loanItemsText(l) }, [], "Cancelled by borrower", { ticketId: l.id }),
            ...(manage ? releaseAsideOps(l, "cancelled") : [])
        ], { resume: "loan-cancel:" + l.id });
        toast("Request cancelled");
    } catch (er) { toast(friendlyError(er), "err"); }
}

async function markCollected(l) {
    if (!(await uiConfirm({ title: "Mark as collected?", message: `${loanMine(l) ? "Confirm you've picked up" : `Confirm ${loanWho(l)} has picked up`}: ${loanItemsText(l)}.\n${loanTbc(l) ? "Return date: TBC. Set it on the loan once you know." : `Please return it by ${fmtDate(l.returnDate)}.`}`, confirmText: loanMine(l) ? "I've collected it" : "Collected" }))) return;
    try {
        await commitOps([
            { op: "update", col: "loans", id: l.id, ...loanMust(l, "approved"), data: { status: "collected", collectedAt: nowIso(), history: loanHist(l, "collected") } },
            makeLog("Loan collected", { label: loanItemsText(l) }, [], `${myName()} · due back ${loanReturnRaw(l)}`, { ticketId: l.id })
        ]);
        toast("Marked as collected");
    } catch (er) { toast(friendlyError(er), "err"); }
}

async function requestReturn(l) {
    const note = await uiConfirm({ title: "Return this equipment?", confirmText: "Start return",
        message: `${loanItemsText(l)}\nHand it back to the team. They'll check each item in.`,
        input: { label: "Anything to flag? (optional)", placeholder: "e.g. One cable is frayed" } });
    if (note === false) return;
    try {
        await commitOps([
            { op: "update", col: "loans", id: l.id, ...loanMust(l, "collected"), data: { status: "returnRequested", returnRequestedAt: nowIso(), returnNote: note || "", history: loanHist(l, "returnRequested", note) } },
            makeLog("Loan return started", { label: loanItemsText(l) }, [], note || "", { ticketId: l.id })
        ]);
        toast("Return started - the team will check it in");
    } catch (er) { toast(friendlyError(er), "err"); }
}

// Several identical loans at once (the group buttons).
async function requestReturnMany(list) {
    const note = await uiConfirm({ title: `Return all ${list.length} loans?`, confirmText: "Start return",
        message: `${loanItemsText(list[0])} · ${plural(list.length, "loan")} for ${loanWho(list[0])}\nHand them back to the team. They'll check each item in.`,
        input: { label: "Anything to flag? (optional)", placeholder: "e.g. One cable is frayed" } });
    if (note === false) return;
    const ops = list.map(l => ({ op: "update", col: "loans", id: l.id, ...loanMust(l, "collected"), data: { status: "returnRequested", returnRequestedAt: nowIso(), returnNote: note || "", history: loanHist(l, "returnRequested", note) } }));
    ops.push(makeLog("Loan return started", { label: `${loanItemsText(list[0])} × ${list.length} loans` }, [], note || "", { ticketId: list[0].id }));
    try { await commitOps(ops); toast(`Return started for ${plural(list.length, "loan")} - the team will check them in`); } catch (er) { toast(friendlyError(er), "err"); }
}
function openLoanReceiveMany(list) {
    if (!loanMay("receive")) return;
    let n = 0;
    const first = [];                                    // each loan's first row number
    const rows = list.map((l, li) => {
        first.push(n);
        return `<h4 class="loan-recv-h">${esc(loanItemsText(l))} · ${esc(loanWho(l))} <span class="muted small">(${li + 1} of ${list.length})</span></h4>`
            + ((l.assigned || []).map(u => receiveRow(l, u, n++, "rm", li)).join("") || `<p class="muted small">No units were assigned.</p>`);
    }).join("");
    showModal({
        title: `Receive ${list.length} returned loans`, size: "lg", body: `
        <form id="rm-form" class="form-stack" novalidate>
            <p class="muted">${esc(loanItemsText(list[0]))} · ${plural(list.length, "loan")} for <b>${esc(loanWho(list[0]))}</b>. Check each unit's condition and place, then close them all.</p>
            ${rows}
            <div class="field"><label for="rm-note">Check-in notes <span class="hint">optional, applies to all</span></label><input type="text" id="rm-note" placeholder="e.g. All good, cables coiled"></div>
            <p id="rm-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-ok">Check in &amp; close ${list.length} loans</button></div>
        </form>`,
        onMount(root) {
            bindPieceRows(root);
            onSubmit(root.querySelector("#rm-form"), async e => {
                e.preventDefault();
                const note = root.querySelector("#rm-note").value.trim(), ops = [];
                const fail = m => { const p = root.querySelector("#rm-error"); p.textContent = m; p.classList.remove("hidden"); };
                try {
                    if (await finishReceive("loan-receive:" + list.map(l => l.id).join(","))) return;
                    const gone = await missingUnits(list, fail);
                    if (!gone) return;
                    const done = list.map((l, li) => receiveOps(root, l, first[li], "rm", note, gone));
                    done.forEach(d => ops.push(...d.ops));
                    if (!ops.length) throw new Error("Type how many pieces came back.");
                    await commitOps(ops, { resume: "loan-receive:" + list.map(l => l.id).join(",") });
                    closeDynModal();
                    const open = done.filter(d => d.out).length, left = done.reduce((s, d) => s + d.out, 0);
                    toast(open ? `Checked in · ${plural(left, "piece")} still out, so ${plural(open, "loan")} ${open === 1 ? "stays" : "stay"} open` : `${plural(list.length, "loan")} closed - units are back in the catalogue`);
                } catch (er) { const p = root.querySelector("#rm-error"); p.textContent = friendlyError(er); p.classList.remove("hidden"); }
            });
        }
    });
}

// ---------- Return date TBC -> a real date (manager or borrower) ----------
function setLoanReturnDate(l) {
    if (!loanTbc(l) || !(loanMay("cancel") || ownMay(l, "ownDate"))) return;
    const from = String(l.collectDate || today()).slice(0, 10);
    showModal({
        title: "Set return date", size: "sm", body: `
        <form id="sd-form" class="form-stack" novalidate>
            <p class="muted">${esc(loanItemsText(l))} · for <b>${esc(loanWho(l))}</b> · collected ${fmtDate(from)}</p>
            <div class="field"><label for="sd-date">Return date *</label><input type="date" id="sd-date" min="${from}" value="${today() > from ? today() : from}"></div>
            <p id="sd-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Save date</button></div>
        </form>`,
        onMount(root) {
            onSubmit(root.querySelector("#sd-form"), async e => {
                e.preventDefault();
                const err = m => { const p = root.querySelector("#sd-error"); p.textContent = m; p.classList.remove("hidden"); };
                const d = root.querySelector("#sd-date").value;
                if (!d || d < from) return err("Pick a date on or after the collection date.");
                try {
                    await commitOps([
                        { op: "update", col: "loans", id: l.id, ...loanMust(l), data: { returnDate: d, returnTbc: false, history: loanHist(l, l.status, `Return date set: ${d}`) } },
                        makeLog("Loan return date set", { label: loanItemsText(l) }, [{ field: "returnDate", from: "TBC", to: d }], loanWho(l), { ticketId: l.id })
                    ]);
                    closeDynModal();
                    toast(`Return date set: ${fmtDate(d)}`);
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
}

// ---------- Receive: restore each unit ----------
// v7.3.5: pieces still out on this loan as the asset itself has it. Lower than the loan says: a check-in was saved for the asset but stopped before the
// loan. Counting from the loan's number again would take lost pieces off the total twice.
const leftOn = (u, l, a) => a ? Math.min(rawN(u.qty), lentHere(a, l.id)) : rawN(u.qty);
const stoppedNote = (u, l, a) => leftOn(u, l, a) < rawN(u.qty) ? `<p class="warn-text small">An earlier check-in was saved for this item, but the loan was not finished: ${plural(leftOn(u, l, a), "piece")} of ${rawN(u.qty)} still out. Count only what came back since.</p>` : "";
// Units of these loans whose asset isn't on this screen. Before (v7.3.4), the loan was closed while the stock record never changed.
// Answers null (stop, the person was told) or a Map: unit -> why an Admin closes it without a stock record.
async function missingUnits(list, fail) {
    const out = new Map();
    for (const l of list) for (const u of l.assigned || []) {
        const here = assetById(u.assetId);
        if (u.back) continue;
        // fewer pieces out than the loan says: an earlier check-in, or this screen's stock is behind. The record itself is looked at.
        if (here && u.lent && leftOn(u, l, here) !== rawN(u.qty)) {
            let d = null;
            try { d = await store.getDoc("inventory", u.assetId); } catch (er) { return void fail(friendlyError(er)) || null; }
            if (d && leftOn(u, l, { id: u.assetId, ...d }) !== leftOn(u, l, here)) return void fail(`The stock list on this screen is behind for ${u.label || "one item"}. Wait a moment or reload the page, then check it in. Nothing was saved.`) || null;
        }
        if (here) continue;
        const wait = stockNotReady();
        if (wait) return void fail(wait) || null;
        let there = null;
        if (u.assetId) try { there = await store.getDoc("inventory", u.assetId); }
        catch (er) { if (!er || er.code !== "permission-denied") return void fail(friendlyError(er)) || null; }      // (refused: not there, or not for this person to see)
        const name = u.label || "One item";
        if (there) return void fail(`${name} is in the database, but not in the list on this screen${seesAllStock() ? ". Reload the page, then check it in" : ", because it is in a category you can't see. Ask an Admin to check it in"}. Nothing was saved.`) || null;
        if (!isAdmin()) return void fail(`${name} is not in the inventory you can see (it was deleted, or its category is not shown to you), so its return can't be recorded. An Admin has to check this loan in. Nothing was saved.`) || null;
        const why = await uiConfirm({ title: `${name} is not in the inventory`, danger: true, confirmText: "Close it anyway",
            message: `It was deleted, or its record is damaged, so no stock number changes. Only go on if you know where ${u.lent ? "these pieces are" : "this unit is"}.${u.lent ? ` The loan says ${plural(rawN(u.qty), "piece")}.` : ""}`,
            input: { label: "What happened to it?", required: true, requiredMsg: "Write a short reason." } });
        if (!why) return null;
        out.set(u, why);
    }
    return out;
}
// One unit in the check-in windows (p = "rc" for one loan, "rm" for several; i = its row number). Pieces of a general asset are
// received by number: back, lost, and the rest is still out and keeps the loan open.
function receiveRow(l, u, i, p, li) {
    if (u.back) return "";                               // came back at an earlier check-in
    const a = assetById(u.assetId), notOut = u.lent ? "" : unitNotOut(a, l), had = leftOn(u, l, a);
    return `<div class="fulfil-line" ${li === undefined ? "" : `data-li="${li}" `}data-unit="${i}">
            <h4>${esc(u.label)} <span class="muted small">${esc(u.brand)} ${esc(u.model)}${u.serialNo ? ` · S/N ${esc(u.serialNo)}` : ""}${u.lent ? ` · ${esc(plural(had, "piece"))} out` : ""}</span>${a ? "" : `<span class="warn-text">no longer in inventory</span>`}${notOut ? `<span class="warn-text small">${esc(notOut)}</span>` : ""}</h4>
            ${u.lent ? `${stoppedNote(u, l, a)}<div class="form-grid cols-3" data-piece-row="${had}">
                <div class="field"><label for="${p}-back-${i}">Pieces back</label><input type="number" id="${p}-back-${i}" data-back min="0" max="${had}" inputmode="numeric" value="${had}"></div>
                <div class="field"><label for="${p}-lost-${i}">Lost <span class="hint">comes off the total</span></label><input type="number" id="${p}-lost-${i}" data-lost min="0" max="${had}" inputmode="numeric" value="0"></div>
                <div class="field"><span class="field-label">Still out</span><b data-left>0</b></div></div>`
            : `<div class="form-grid cols-3">
                <div class="field"><label for="${p}-cond-${i}">Condition</label><select id="${p}-cond-${i}" ${a && !notOut ? "" : "disabled"}>${condOptions(u.prevCondition && u.prevCondition !== "On Loan" ? u.prevCondition : "Available", "", ["On Loan"])}</select></div>
                ${placeFields(`${p}${i}`, a ? dv(a.itemSpace) : "", a ? dv(a.itemLocation) : "")}
            </div>`}</div>`;
}
const pieceRow = (root, sel) => { const v = root.querySelector(sel).value.trim(); return /^\d{1,5}$/.test(v) ? +v : NaN; };
// "Still out" follows what is typed, and the button says whether the loan closes.
function bindPieceRows(root) {
    const btn = root.querySelector("button[type=submit]"), closing = btn.textContent;
    root.addEventListener("input", e => {
        if (!e.target.closest("[data-piece-row]")) return;
        let left = 0;
        root.querySelectorAll("[data-piece-row]").forEach(r => {
            const n = +r.dataset.pieceRow - rawN(r.querySelector("[data-back]").value) - rawN(r.querySelector("[data-lost]").value), el = r.querySelector("[data-left]");
            el.textContent = n < 0 ? "Too many" : n; el.classList.toggle("warn-text", n !== 0); left += Math.max(0, n);
        });
        btn.textContent = left ? "Check in, the rest is still out" : closing;
    });
}
// B6: the last press stopped part-way: the rest is sent as it was typed then, whatever the boxes say now.
async function finishReceive(key) {
    if (!unfinishedSaves.has(key)) return false;
    await commitOps([], { resume: key });
    closeDynModal(); toast("The check-in that had stopped is finished, with the numbers typed the first time", "", 8000);
    return true;
}
// The save for one loan's check-in: { ops, out: pieces still out }. The loan closes only when nothing is out any more.
function receiveOps(root, l, first, p, note, gone) {
    const moves = [], who = l.requestedByName || l.requestedBy;
    let out = 0, moved = false, back = 0, lost = 0;
    const assigned = (l.assigned || []).map((u, k) => {
        const i = first + k, a = assetById(u.assetId);
        if (u.back) return u;
        if (!a) moves.push(makeLog("Loan returned", { label: u.label || "" }, [], [who, "not in the inventory any more, no stock changed", gone && gone.get(u), note].filter(Boolean).join(" · "), { ticketId: l.id }));
        if (u.lent) {
            const had = leftOn(u, l, a), b = pieceRow(root, `#${p}-back-${i}`), x = pieceRow(root, `#${p}-lost-${i}`), left = had - b - x;
            if (!(left >= 0)) throw new Error(`${u.label}: type how many pieces are back and how many are lost, together ${had} at most.`);
            out += left; back += b; lost += x;
            if (left === had && had === rawN(u.qty)) return u;
            moved = true;
            if (a && left !== had) moves.push(...wfAssetOps(a, {}, "loans", l.id, "returned", loanPieces(l.id, left, x)).ops,
                makeLog("Loan returned", a, x ? [{ field: "qty", from: units(a), to: Math.max(0, units(a) - x) }] : [], [who, `${b} back`, x && `${x} lost`, left && `${left} still out`, note].filter(Boolean).join(" · "), { ticketId: l.id }));
            return { ...u, qty: left, lost: rawN(u.lost) + x, ...(left ? {} : { back: true }) };
        }
        moved = true;
        if (a && !loanStepDone(a, l.id, "returned")) {   // H1: done by a save that stopped part-way
            const cond = root.querySelector(`#${p}-cond-${i}`).value;
            const m = wfAssetOps(a, { condition: cond, itemSpace: root.querySelector(`#${p}${i}-space`).value.trim(), itemLocation: root.querySelector(`#${p}${i}-loc`).value.trim() }, "loans", l.id, "returned", unitBack(l, cond));
            moves.push(...m.ops);
            if (!unitNotOut(a, l)) moves.push(makeLog("Loan returned", a, m.changes, [who, note].filter(Boolean).join(" · "), { ticketId: l.id }));
        }
        return { ...u, back: true };
    });
    if (out && !moved) return { ops: [], out };
    const byPiece = assigned.some(u => u.lent), must = loanMust(l, ["collected", "returnRequested"]);
    if (byPiece) must.must.recv = l.recv === undefined ? "" : l.recv;       // two people checking the same loan in: the second one is told
    const said = [back && `${back} back`, lost && `${lost} lost`, out && `${out} still out`, note].filter(Boolean).join(" · ");
    const data = out
        ? { status: "collected", assigned, recv: rawN(l.recv) + 1, history: loanHist(l, "collected", said) }
        : { status: "returned", returnedAt: nowIso(), receivedBy: myEmail(), receiveNote: note, ...(byPiece ? { assigned, recv: rawN(l.recv) + 1 } : {}), history: loanHist(l, "returned", byPiece ? said : note) };
    return { ops: [{ op: "update", col: "loans", id: l.id, ...must, data }, ...moves], out };
}

function openLoanReceive(l) {
    if (!loanMay("receive")) return;
    const units = (l.assigned || []).map((u, i) => receiveRow(l, u, i, "rc")).join("");
    showModal({
        title: "Receive returned equipment", size: "lg", body: `
        <form id="rc-form" class="form-stack" novalidate>
            <div class="ticket-summary"><div class="asset-cell"><b>${esc(l.requestedByName || l.requestedBy)}</b><span>${esc(loanItemsText(l))}</span></div>
                <div class="muted small">Due ${loanReturnText(l)}${isLoanOverdue(l) ? ` · <b class="warn-text">overdue</b>` : ""}${l.returnNote ? `<p class="desc">“${esc(l.returnNote)}”</p>` : ""}</div></div>
            ${units || `<p class="muted">No units were assigned.</p>`}
            <div class="field"><label for="rc-note">Check-in notes <span class="hint">optional</span></label><input type="text" id="rc-note" placeholder="e.g. All good, cables coiled"></div>
            <p id="rc-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-ok">Check in &amp; close loan</button></div>
        </form>`,
        onMount(root) {
            bindPieceRows(root);
            onSubmit(root.querySelector("#rc-form"), async e => {
                e.preventDefault();
                const note = root.querySelector("#rc-note").value.trim();
                const fail = m => { const p = root.querySelector("#rc-error"); p.textContent = m; p.classList.remove("hidden"); };
                try {
                    if (await finishReceive("loan-receive:" + l.id)) return;
                    const gone = await missingUnits([l], fail);
                    if (!gone) return;
                    const { ops, out } = receiveOps(root, l, 0, "rc", note, gone);
                    if (!ops.length) throw new Error("Type how many pieces came back.");
                    await commitOps(ops, { resume: "loan-receive:" + l.id });
                    closeDynModal();
                    toast(out ? `Checked in · ${plural(out, "piece")} still out, so the loan stays open` : "Loan closed - units are back in the catalogue");
                } catch (er) { const p = root.querySelector("#rc-error"); p.textContent = friendlyError(er); p.classList.remove("hidden"); }
            });
        }
    });
}

async function voidLoan(l) {
    const reason = await uiConfirm({ title: "Cancel this approved loan?", confirmText: "Cancel loan", danger: true,
        message: "Assigned units go back to the condition they had before approval, and pieces count as available again.", input: { label: "Reason", required: true } });
    if (!reason) return;
    // a unit this screen doesn't hold would stay On Loan for good: stop, or let an Admin say what happened to it (as for a return)
    const gone = await missingUnits([l], m => toast(m, "err", 9000));
    if (!gone) return;
    const ops = [{ op: "update", col: "loans", id: l.id, ...loanMust(l, "approved"), data: { status: "cancelled", cancelledAt: nowIso(), cancelledBy: myEmail(), rejectReason: reason, history: loanHist(l, "cancelled", reason) } }];
    (l.assigned || []).forEach(u => {
        const a = assetById(u.assetId);
        if (a && u.lent) return void (lentHere(a, l.id) && ops.push(...wfAssetOps(a, {}, "loans", l.id, "cancelled", loanPieces(l.id, 0)).ops, makeLog("Approved loan cancelled", a, [], `${plural(u.lent, "piece")} · ${reason}`, { ticketId: l.id })));
        if (!a) return void ops.push(makeLog("Approved loan cancelled", { label: u.label || "" }, [], ["not in the inventory any more, no stock changed", gone.get(u), reason].filter(Boolean).join(" · "), { ticketId: l.id }));
        if (loanStepDone(a, l.id, "cancelled")) return;   // H1: done by a save that stopped part-way
        const m = wfAssetOps(a, { condition: u.prevCondition || "Available" }, "loans", l.id, "cancelled", unitBack(l, u.prevCondition || "Available"));
        if (unitNotOut(a, l)) { ops.push(...m.ops); return; }
        ops.push(...m.ops, makeLog("Approved loan cancelled", a, m.changes, reason, { ticketId: l.id }));
    });
    try { await commitOps(ops, { resume: "loan-void:" + l.id }); toast("Loan cancelled - units released"); } catch (er) { toast(friendlyError(er), "err"); }
}

// =====================================================================
// Lending straight from the catalogue (condition set to "On Loan")
// Creates a linked loan that's already out ("On loan"), so it shows in Equipment Loans.
// =====================================================================
// One unit is on one loan at a time. "On Loan" picked for a unit whose loan is still open (its condition was changed by hand, or it was
// reported faulty meanwhile) never makes a second loan: it goes back On Loan on the loan it has, or Maintenance has to finish first.
async function backOnLoan(a, l) {
    const t = openTicketFor(a.id), who = loanWho(l) || "someone";
    if (t || a.condition === "On Loan") return toast(`${assetLabel(a)} is already on loan to ${who}. ${t ? "Close its repair ticket in Maintenance, then it is On Loan again" : "Receive it in Equipment Loans before lending it again"}.`, "err", 8000);
    if (await uiConfirm({ title: `${assetLabel(a)} is still on loan to ${who}`, confirmText: "Set back to On Loan", message: "That loan is still open, so no new one is made. To lend it to someone else, receive it in Equipment Loans first." }))
    {
        // received or voided while the question was on the screen: the loan here says so, or else the stored unit does
        const gone = `${assetLabel(a)} was just taken off that loan by someone else, so nothing was saved. Close this and check again.`;
        if ((openLoanFor(a.id) || {}).id !== l.id) return toast(gone, "err", 8000);
        await updateAsset(a.id, { condition: "On Loan" }, undefined, undefined, false, cur => {
            if (loanStepDone(cur, l.id, "returned") || loanStepDone(cur, l.id, "cancelled")) throw new Error(gone);
        });
    }
}
function openCatalogueLoan(a, onCancel) {
    if (!can("loans", "catalogue")) return onCancel && onCancel();
    const bulk = isGeneral(a), free = usableUnits(a);
    const had = !bulk && openLoanFor(a.id);
    if (had) return void backOnLoan(a, had).finally(() => onCancel && onCancel());
    if (bulk && free < 1) { toast(`${assetLabel(a)} has no pieces left to lend`, "err"); return onCancel && onCancel(); }
    let done = false;
    const root = showModal({
        title: `Lend ${esc(assetLabel(a))}`, body: `
        <form id="cl-form" class="form-stack" novalidate>
            <div class="ticket-summary"><div class="asset-cell"><b>${esc(assetLabel(a))}</b><span>${esc(equipName(a))} · ${esc(a.category)}${isGeneral(a) ? ` · ${num0(a.qty)} pcs` : ""}</span>
                ${[canViewCol("assetNo") && dv(a.assetNo), canViewCol("serialNo") && dv(a.serialNo) && `S/N ${dv(a.serialNo)}`].filter(Boolean).length ? `<span class="ids">${esc([canViewCol("assetNo") && dv(a.assetNo), canViewCol("serialNo") && dv(a.serialNo) && `S/N ${dv(a.serialNo)}`].filter(Boolean).join(" · "))}</span>` : ""}</div>
                <div class="muted small">${bulk ? "This creates a loan in Equipment Loans. The rest stays available." : "Setting this to <b>On Loan</b> creates a loan in Equipment Loans."}</div></div>
            ${bulk ? `<div class="field"><label for="cl-qty">How many pieces? * <span class="hint">${free} available</span></label><input type="number" id="cl-qty" min="1" max="${free}" inputmode="numeric" placeholder="1 to ${free}"></div>` : ""}
            <div class="field"><label for="cl-who">Borrower name *</label>
                <input type="text" id="cl-who" data-combo="borrower" autocomplete="off" placeholder="Who is taking it? e.g. Wei Ling (Drama Club)"></div>
            <div class="form-grid">
                <div class="field"><label for="cl-collect">Collection date *</label><input type="date" id="cl-collect" value="${today()}"></div>
                <div class="field"><label for="cl-return">Return date *</label><input type="date" id="cl-return" min="${today()}" value="${addDays(3)}">${tbcTickHtml("cl-tbc")}</div>
            </div>
            <div class="field"><label for="cl-reason">Reason for loan <span class="hint">optional</span></label><textarea id="cl-reason" rows="2" placeholder="e.g. Production week"></textarea></div>
            <p id="cl-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">${bulk ? "Lend" : "Lend &amp; set On Loan"}</button></div>
        </form>`,
        onMount(r) {
            r.querySelector("#cl-collect").addEventListener("change", e => { r.querySelector("#cl-return").min = e.target.value || today(); });
            bindTbcTick(r, "#cl-tbc", "#cl-return");
            onSubmit(r.querySelector("#cl-form"), async e => {
                e.preventDefault();
                const err = m => { const p = r.querySelector("#cl-error"); p.textContent = m; p.classList.remove("hidden"); };
                const who = r.querySelector("#cl-who").value.trim();
                const tbc = r.querySelector("#cl-tbc").checked;
                const collect = r.querySelector("#cl-collect").value, ret = tbc ? "" : r.querySelector("#cl-return").value;
                const n = bulk ? +r.querySelector("#cl-qty").value : 0;
                if (bulk && !(Number.isInteger(n) && n >= 1 && n <= free)) return err(`Type how many pieces, 1 to ${free}.`);
                if (!who) return err("Enter the borrower's name.");
                if (!collect) return err("Pick the collection date.");
                if (!tbc && (!ret || ret < collect)) return err("Return date must be on or after the collection date, or tick Return date TBC.");
                const reason = r.querySelector("#cl-reason").value.trim();
                if (await alreadySaved("loans")) { done = true; closeDynModal(); return toast(`${assetLabel(a)} is on loan to ${who}`); }
                const id = formId("loans"), said = bulk ? `${plural(n, "piece")} of ${assetLabel(a)} ${n === 1 ? "is" : "are"} on loan to ${who}` : `${assetLabel(a)} is on loan to ${who}`;
                const now = nowIso();
                const unit = { assetId: a.id, label: assetLabel(a), brand: a.brand || "", model: a.model || "", category: a.category || "",
                    serialNo: dv(a.serialNo), assetNo: dv(a.assetNo), internalAssetNo: dv(a.internalAssetNo), prevCondition: a.condition, line: 0, ...(bulk ? { lent: n, qty: n } : {}) };
                const m = bulk ? wfAssetOps(a, {}, "loans", id, "lent", loanPieces(id, n)) : wfAssetOps(a, { condition: "On Loan" }, "loans", id, "lent");
                m.ops.forEach(o => { o.must = { condition: a.condition || "" }; o.mustSay = assetLabel(a); });   // v7.3: nobody else lent it meanwhile
                try {
                    await commitOps([
                        { op: "set", col: "loans", id, data: {
                            source: "catalogue", status: "collected", borrowerName: who,
                            requestedByUid: authUser.uid, requestedBy: myEmail(), requestedByName: myName(), requestedAt: now,
                            items: [{ name: equipName(a), brand: a.brand || "", model: a.model || "", category: a.category || "", qty: bulk ? n : 1 }],
                            collectDate: collect, returnDate: ret, returnTbc: tbc, reason, assigned: [unit], assetIds: [unit.assetId],
                            approvedBy: myEmail(), approvedAt: now, collectedAt: now,
                            history: [{ status: "collected", at: now, by: myEmail(), note: "Lent from the catalogue" }] } },
                        ...m.ops,
                        makeLog("Loan created from catalogue", a, m.changes, `${bulk ? `${plural(n, "piece")} · ` : ""}${who} · return ${ret || "TBC"}${reason ? ` · ${reason}` : ""}`, { ticketId: id })
                    ]);
                    done = true;
                    closeDynModal();
                    toast(said);
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
    // Escape closes the modal without a click - treat it as cancel too
    const obs = new MutationObserver(() => { if (!document.body.contains(root)) { obs.disconnect(); if (!done) { done = true; onCancel && onCancel(); } } });
    obs.observe($("modal-host"), { childList: true });
}

// Condition changed away from On Loan in the catalogue: close the linked loan as returned.
async function closeLoanFromCatalogue(a, l, nextCondition) {
    // What else is still out: also a unit reported faulty while it is lent, and one this screen doesn't hold. (Units closed from the
    // catalogue before this mark was kept carry no "back" mark: their asset says so.)
    const isOut = x => !x || (x.condBefore ? x.condBefore === "On Loan" : x.condition === "On Loan" ? outOn(x, l) : faultMeanwhile(x));
    const others = (l.assigned || []).filter(u => u.assetId !== a.id && !u.back && (u.lent || isOut(assetById(u.assetId))));
    // This unit is marked back on the loan, and each check-in counts one up: of two people closing two units at once, the second is told.
    const must = loanMust(l, OPEN_LOAN), back = { assigned: (l.assigned || []).map(u => u.assetId === a.id ? { ...u, back: true } : u), ...(loanMay("receive") || !others.length ? { recv: rawN(l.recv) + 1 } : {}) };
    must.must.recv = l.recv === undefined ? "" : l.recv;
    const m = wfAssetOps(a, { condition: nextCondition }, "loans", l.id, "returned");
    m.ops.forEach(o => { o.must = { condition: "On Loan" }; o.mustSay = assetLabel(a); });
    const ops = [...m.ops, makeLog("Loan returned", a, m.changes, `${loanWho(l)} · closed from the catalogue`, { ticketId: l.id })];
    if (!others.length) ops.unshift({ op: "update", col: "loans", id: l.id, ...must, data: {
        ...back, status: "returned", returnedAt: nowIso(), receivedBy: myEmail(), receiveNote: "Closed from the catalogue", history: loanHist(l, "returned", "Closed from the catalogue") } });
    else ops.unshift({ op: "update", col: "loans", id: l.id, ...must, data: { ...back, history: loanHist(l, l.status, `${assetLabel(a)} returned via the catalogue`) } });
    try {
        await commitOps(ops);
        toast(others.length ? `${assetLabel(a)} returned - ${plural(others.length, "unit")} still out on this loan` : `Loan to ${loanWho(l)} closed`);
    } catch (er) { toast(friendlyError(er), "err"); requestRender(true); }
}

$("loans-container").addEventListener("keydown", e => {
    const t = e.target.closest && e.target.closest("[data-loan-toggle]");
    if (t && t === e.target && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); t.click(); }
});
