// =====================================================================
// Asset Catalogue: grouped table, condition / year mix, inline editing, detailed + general asset forms, CSV.
// The row renderer + event handlers here are shared by Rack Layout and Inventory Check.
// =====================================================================

// ---------- Shared asset row pieces ----------
// v6.8 F3: ready-made maps (first match, as find() gave), rebuilt only when their list changes (core.js › lookupOn).
function openTicketFor(id) { return (typeof ticketByAsset === "function" ? ticketByAsset(tickets).get(id) : tickets.find(t => t.assetId === id)) || null; }
function openLoanFor(id) { return (typeof loanByAsset === "function" ? loanByAsset(loans).get(id) : loans.find(l => OPEN_LOAN.includes(l.status) && (l.assigned || []).some(a => a.assetId === id))) || null; }
function pendingDiscFor(id) { return (typeof discByAsset === "function" ? discByAsset(discrepancies).get(id) : discrepancies.find(d => d.assetId === id && d.status === "pending")) || null; }
const loanWho = l => l.borrowerName || l.requestedByName || l.requestedBy || "";
// v6.4: people who may see only their own tickets (or loans) don't hold everyone's. For them the asset's own marks show
// paperwork someone else has open: a fault flag, or a repair / loan step still under way. A finished loan or ticket
// leaves wfRef behind too, but with a closing step (returned, cancelled, closed …) and, mostly, another condition.
const seesAllTickets = () => can("maintenance", "viewAll") || can("maintenance", "viewWork") || can("maintenance", "verify") || can("maintenance", "repair");
const seesAllLoans = () => can("loans", "manage") || can("loans", "viewAll");
function hiddenPaperwork(it) {
    if (!it || isGeneral(it)) return "";      // a bulk line's condition isn't moved by its tickets or loans
    const step = String(it.wfStep || "");
    if (!seesAllTickets() && !openTicketFor(it.id) && (it.faultStatus || (it.condition === "On Repair" && it.wfCol === "maintenance" && step.startsWith("repairing:")))) return "ticket";
    if (!seesAllLoans() && !openLoanFor(it.id) && it.condition === "On Loan" && (it.wfCol === "maintenance" || (it.wfCol === "loans" && /^(approved|lent):/.test(step)))) return "loan";   // (a repair or a rejected report put it back On Loan)
    return "";
}
const hiddenPaperworkText = (it, kind) => kind === "loan"
    ? `${assetLabel(it)} is on a loan you can't see. Ask someone who runs Equipment Loans to change it.`
    : `${assetLabel(it)} has a repair ticket you can't see. Ask someone who runs Maintenance to change it.`;

function assetTags(it) {
    const t = openTicketFor(it.id), d = pendingDiscFor(it.id), pcs = loanedUnits(it), l = !pcs && openLoanFor(it.id);
    return [
        t ? `<button type="button" class="ticket-tag stage-${esc(t.stage)}" data-action="goto" data-view="maintenance" title="Open maintenance ticket">${esc(stageLabel(t.stage))}</button>` : "",
        l ? `<button type="button" class="ticket-tag loan" data-action="goto" data-view="loans" title="On loan to ${esc(loanWho(l))} - due ${esc(loanReturnRaw(l))}">📦 ${esc(loanWho(l).split(" ")[0])}</button>` : "",
        pcs ? `<button type="button" class="ticket-tag loan" data-action="goto" data-view="loans" title="${pcs} of ${units(it)} pieces are on loan">📦 ${pcs} on loan</button>` : "",
        d ? `<button type="button" class="ticket-tag disc" data-action="goto" data-view="check" title="Discrepancy waiting for review">Reported</button>` : "",
        needsFinance(it) ? `<span class="ticket-tag finance" title="Bought ${esc(it.yearOfPurchase)} - no finance code yet">Needs code</span>` : ""
    ].join("");
}

// One editable cell. Condition ignores the edit toggle; everything else (Year of Purchase included) needs it.
function condFill(sel) {
    if (!sel || !sel.hasAttribute("data-fill")) return;
    sel.removeAttribute("data-fill");
    const cur = sel.value;
    const list = CONDITIONS.includes(cur) ? CONDITIONS : [...CONDITIONS, cur];
    sel.innerHTML = list.map(o => `<option value="${esc(o)}" ${cur === o ? "selected" : ""}>${esc(o)}</option>`).join("");
}
const condNear = "IntersectionObserver" in window ? new IntersectionObserver(list => list.forEach(x => { if (x.isIntersecting) { condNear.unobserve(x.target); condFill(x.target); } }), { rootMargin: "500px" }) : null;
// After a list is drawn: its rows are watched (without that browser feature they are filled at once). A key or a press fills one at once too.
function condWatch(host) { if (host) host.querySelectorAll("select[data-fill]").forEach(s => condNear ? condNear.observe(s) : condFill(s)); }
["pointerdown", "focusin", "touchstart"].forEach(ev => document.addEventListener(ev, e => { if (e.target.matches && e.target.matches("select[data-fill]")) condFill(e.target); }, { capture: true, passive: true }));

function assetCell(it, col, inline) {
    if (col.key === "condition") {
        const editable = canEditCell(it, "condition");
        // v7.3 (P1): a row is drawn with its own condition only; the other choices are added when the row comes near the screen (condFill).
        return `<td><select class="cond-select ${condClass(it.condition)}" ${editable ? "data-fill" : "disabled"} data-id="${esc(it.id)}" aria-label="Condition of ${esc(assetLabel(it))}">
            <option value="${esc(it.condition)}" selected>${esc(it.condition)}</option></select>${faultTag(it)}</td>`;
    }
    const editable = inline && canEditCell(it, col.key);
    if (col.key === "yearOfPurchase") {
        return `<td><select class="year-select ${inline && !editable ? "locked" : ""} ${dv(it.yearOfPurchase) ? "" : "unset"}" data-id="${esc(it.id)}" ${editable ? "" : "disabled"} aria-label="Year of purchase of ${esc(assetLabel(it))}">
            ${yearOptions(dv(it.yearOfPurchase), "—")}</select></td>`;
    }
    if (col.key === "qty") {
        if (!isGeneral(it)) return `<td class="qty-cell muted">1</td>`;
        return `<td class="qty-cell"><input type="number" min="0" class="cell-input qty-input ${inline && !editable ? "locked" : ""}" data-id="${esc(it.id)}" data-field="qty"
            value="${esc(it.qty)}" aria-label="Quantity" ${editable ? "" : "readonly tabindex=\"-1\""}>${unitsNote(it)}</td>`;
    }
    const cls = ["cell-input", col.strong ? "strong" : "", col.mono ? "mono" : "", inline && !editable ? "locked" : ""].join(" ");
    // v5.7: long values (asset no, serial) widen their column, so the table scrolls sideways instead of cutting them off
    const w = String(dv(it[col.key])).length;
    return `<td><input class="${cls}" data-id="${esc(it.id)}" data-field="${col.key}" value="${esc(dv(it[col.key]))}" ${w > 9 ? `style="min-width:calc(${w}ch + 1rem)"` : ""}
        ${col.combo && editable ? `data-combo="${col.combo}" autocomplete="off"` : ""}
        placeholder="${editable ? esc(col.ph || "") : ""}" aria-label="${esc(col.label)}" ${editable ? "" : "readonly tabindex=\"-1\""}></td>`;
}

function assetActions(it, extra) {
    const t = openTicketFor(it.id);
    return `<td class="actions-cell">${assetTags(it)}${extra || ""}
        ${canEditAny() && canEditRow(it) ? `<button type="button" class="icon-btn" data-action="edit" data-id="${esc(it.id)}" title="Edit asset" aria-label="Edit">✎</button>` : ""}
        ${canSeeHistory() ? `<button type="button" class="icon-btn" data-action="history" data-id="${esc(it.id)}" title="Asset history" aria-label="History">🕘</button>` : ""}
        ${(!t || isGeneral(it)) && can("maintenance", "submit") ? `<button type="button" class="icon-btn" data-action="report" data-id="${esc(it.id)}" title="Log maintenance / report a fault" aria-label="Report fault">⚠</button>` : ""}
        ${can("catalogue", "delete") ? `<button type="button" class="icon-btn danger" data-action="delete" data-id="${esc(it.id)}" title="Delete asset" aria-label="Delete">🗑</button>` : ""}
    </td>`;
}

// keys: limit to these columns; withQty: include the Qty column (only when general items are shown)
const visibleColumns = (keys, withQty) => ROW_COLUMNS.filter(c => (!keys || keys.includes(c.key)) && (c.key !== "qty" || withQty) && canViewCol(c.key));

// ---------- Filters ----------
function fillSelect(id, allLabel, values, extra) {
    const el = $(id);
    if (!el) return;
    const cur = el.value;
    el.innerHTML = `<option value="ALL">${esc(allLabel)}</option>` + (extra || "") + values.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
    el.value = Array.from(el.options).some(o => o.value === cur) ? cur : "ALL";
}
const allCategories = () => uniq(inventory.map(i => i.category)).sort();
const allSpaces = () => uniq(inventory.map(i => dv(i.itemSpace))).sort();
const usedYears = () => uniq(inventory.map(i => dv(i.yearOfPurchase))).sort().reverse();

function refreshDynamicDropdowns() {
    fillSelect("filter-category", "All categories", allCategories());
    fillSelect("rack-category", "All categories", allCategories());
    fillSelect("rack-space", "All spaces", allSpaces());
    fillSelect("filter-year", "All purchase years", usedYears(), `<option value="FINANCE">Needs finance code</option><option value="NOCODE">No code</option><option value="NONE">Year not set</option>`);
    const spaces = new Set();
    inventory.forEach(it => {
        const sp = canViewCol("itemSpace") ? dv(it.itemSpace) : "", lo = canViewCol("itemLocation") ? dv(it.itemLocation) : "";
        if (sp) spaces.add(sp);
        if (lo) spaces.add(lo);
        if (sp && lo) spaces.add(`${sp} (${lo})`);
    });
    fillSelect("filter-location", "All spaces / locations", Array.from(spaces).sort());
}

// The searchable text of a row is built once and kept until the data changes, so each keystroke only does a text match.
let hayCache = new WeakMap();
function searchHay(it) {
    let h = hayCache.get(it);
    if (h === undefined) { h = ["category", "brand", "model", "description", ...ROW_KEYS].filter(canViewCol).map(k => lc(it[k])).join("\u0001"); hayCache.set(it, h); }
    return h;
}
const resetSearchCache = () => { hayCache = new WeakMap(); };

const yearMatch = (it, y) => y === "ALL" || (y === "NONE" ? !dv(it.yearOfPurchase) : y === "FINANCE" ? needsFinance(it) : y === "NOCODE" ? noCode(it) : dv(it.yearOfPurchase) === y);

function getFiltered() {
    const q = $("search-input").value.trim().toLowerCase();
    const cat = $("filter-category").value, loc = $("filter-location").value, cond = $("filter-condition").value, year = $("filter-year").value;
    return inventory.filter(it => {
        const combined = `${it.itemSpace || ""} (${it.itemLocation || ""})`;
        return (!q || searchHay(it).includes(q)) &&
            (cat === "ALL" || it.category === cat) &&
            (loc === "ALL" || it.itemSpace === loc || it.itemLocation === loc || combined === loc) &&
            (cond === "ALL" || it.condition === cond) &&
            yearMatch(it, year);
    });
}
const filtersActive = () => !!$("search-input").value.trim() || ["filter-category", "filter-location", "filter-condition", "filter-year"].some(id => $(id).value !== "ALL");

// Space / location sorts: the models line up by the first space (or location) they sit in, and the rows inside a model by space then location.
const PLACE_SORT = { space: ["itemSpace", "itemLocation"], location: ["itemLocation", "itemSpace"] };
const placeText = (it, f) => { const v = dv(it[f]).trim(); return v === "N/A" ? "" : v; };
function placeCompare(a, b, [first, second], d = 1) {
    const A = placeText(a, first), B = placeText(b, first);
    if (!A !== !B) return A ? -1 : 1;       // blanks last, either way round
    return (sortCollator.compare(A, B) || sortCollator.compare(placeText(a, second), placeText(b, second))) * d;
}

function sortItems(items, sortKey) {
    const place = PLACE_SORT[sortKey.split("_")[0]];
    if (place) { const d = sortKey.endsWith("_desc") ? -1 : 1; return items.slice().sort((a, b) => placeCompare(a, b, place, d)); }
    const field = sortKey.startsWith("code") ? "code" : sortKey.startsWith("asset") ? "assetNo" : sortKey.startsWith("serial") ? "serialNo" : sortKey.startsWith("year") ? "yearOfPurchase" : "internalAssetNo";
    const desc = sortKey.endsWith("_desc");
    return items.slice().sort((a, b) => {
        const A = dv(a[field]).trim() === "N/A" ? "" : dv(a[field]).trim();
        const B = dv(b[field]).trim() === "N/A" ? "" : dv(b[field]).trim();
        if (!A && !B) return 0;
        if (!A) return 1;
        if (!B) return -1;
        const nA = Number(A), nB = Number(B);
        const cmp = (!isNaN(nA) && !isNaN(nB)) ? nA - nB : A.localeCompare(B, undefined, { numeric: true, sensitivity: "base" });
        return desc ? -cmp : cmp;
    });
}

// ---------- Condition / Year mix + action tiles ----------
let mixTab = "condition";

function renderOpsStrip() {
    const el = $("ops-mix"), tilesEl = $("ops-tiles");
    if (!el || !tilesEl || !profile) return;
    const totalUnits = inventory.reduce((n, a) => n + units(a), 0) || 1;
    const shown = getFiltered().reduce((n, a) => n + units(a), 0);
    let bar, legend, hint;
    if (mixTab === "condition") {
        const counts = Object.fromEntries(CONDITIONS.map(c => [c, 0]));
        inventory.forEach(i => { if (counts[i.condition] !== undefined) counts[i.condition] += units(i); });
        const active = $("filter-condition").value;
        bar = CONDITIONS.filter(c => counts[c]).map(c =>
            `<button type="button" class="seg ${condClass(c)}" style="flex:${counts[c]}" title="${esc(c)}: ${counts[c]} (${Math.round(counts[c] * 100 / totalUnits)}%)" data-cond="${esc(c)}" aria-label="Filter ${esc(c)}"></button>`).join("");
        legend = CONDITIONS.map(c =>
            `<button type="button" class="chip ${condClass(c)} ${active === c ? "active" : ""} ${counts[c] ? "" : "zero"}" data-cond="${esc(c)}"><b>${counts[c]}</b>${esc(c)}</button>`).join("");
        hint = "Tap a condition to filter";
    } else {
        const counts = {};
        inventory.forEach(i => { const y = dv(i.yearOfPurchase) || "NONE"; counts[y] = (counts[y] || 0) + units(i); });
        const years = Object.keys(counts).filter(y => y !== "NONE").sort().reverse();
        const fin = inventory.filter(needsFinance).reduce((n, a) => n + units(a), 0);
        const nocode = inventory.filter(noCode).reduce((n, a) => n + units(a), 0);
        const active = $("filter-year").value;
        const shade = i => `--c: color-mix(in srgb, var(--accent) ${Math.max(35, 100 - i * 12)}%, var(--surface-3))`;
        bar = [...years.map((y, i) => `<button type="button" class="seg" style="flex:${counts[y]};${shade(i)}" title="${esc(y)}: ${counts[y]}" data-year="${esc(y)}" aria-label="Filter ${esc(y)}"></button>`),
            counts.NONE ? `<button type="button" class="seg cond-decommissioned" style="flex:${counts.NONE}" title="Year not set: ${counts.NONE}" data-year="NONE" aria-label="Year not set"></button>` : ""].join("");
        legend = `<button type="button" class="chip finance-chip ${active === "FINANCE" ? "active" : ""} ${fin ? "" : "zero"}" data-year="FINANCE"><b>${fin}</b>Needs finance code</button>` +
            `<button type="button" class="chip nocode-chip ${active === "NOCODE" ? "active" : ""} ${nocode ? "" : "zero"}" data-year="NOCODE" title="In use, no Code / AEV (any year)"><b>${nocode}</b>No code</button>` +
            years.map((y, i) => `<button type="button" class="chip year-chip ${active === y ? "active" : ""}" style="${shade(i)}" data-year="${esc(y)}"><b>${counts[y]}</b>${esc(y)}</button>`).join("") +
            `<button type="button" class="chip cond-decommissioned ${active === "NONE" ? "active" : ""} ${counts.NONE ? "" : "zero"}" data-year="NONE"><b>${counts.NONE || 0}</b>Year not set</button>`;
        hint = "Year set but no Code = send to finance · No code = any asset in use without a Code / AEV";
    }

    const tiles = [];
    const overdueDays = window.APP_CONFIG.repairOverdueDays || 14;
    if (can("maintenance", "verify")) {
        const req = tickets.filter(t => t.stage === "request").length;
        tiles.push(`<button type="button" class="ops-tile ${req ? "hot" : ""}" data-goto="maintenance"><span class="n">${req}</span><span class="l">Fault reports to verify</span></button>`);
    }
    if (can("maintenance", "repair") || can("maintenance", "viewWork")) {
        const rep = tickets.filter(t => t.stage === "repairing");
        const overdue = rep.filter(t => daysSince(t.dateSent || t.sentAt) > overdueDays).length;
        tiles.push(`<button type="button" class="ops-tile ${overdue ? "warn" : ""}" data-goto="maintenance"><span class="n">${rep.length}</span><span class="l">At repair vendor${overdue ? ` · <b>${overdue} overdue</b>` : ""}</span></button>`);
    } else if (tabOn("maintenance")) {
        const mine = tickets.filter(t => t.requestedByUid === authUser.uid).length;
        tiles.push(`<button type="button" class="ops-tile" data-goto="maintenance"><span class="n">${mine}</span><span class="l">My open fault reports</span></button>`);
    }
    if (can("loans", "manage")) {
        const req = loans.filter(l => l.status === "requested" || l.status === "returnRequested").length;
        tiles.push(`<button type="button" class="ops-tile ${req ? "hot" : ""}" data-goto="loans"><span class="n">${req}</span><span class="l">Loan requests &amp; returns</span></button>`);
    } else if (tabOn("loans")) {
        const mine = loans.filter(l => l.requestedByUid === authUser.uid && ["requested", ...OPEN_LOAN].includes(l.status)).length;
        tiles.push(`<button type="button" class="ops-tile" data-goto="loans"><span class="n">${mine}</span><span class="l">My active loans</span></button>`);
    }
    if (can("check", "review")) {
        const n = discrepancies.filter(d => d.status === "pending").length;
        tiles.push(`<button type="button" class="ops-tile ${n ? "hot" : ""}" data-goto="check"><span class="n">${n}</span><span class="l">Check discrepancies to review</span></button>`);
    }
    const fin = inventory.filter(needsFinance).length;
    if (tiles.length < 4 && fin && canViewCol("code")) tiles.push(`<button type="button" class="ops-tile warn" data-finance><span class="n">${fin}</span><span class="l">Need a finance code</span></button>`);
    if (tiles.length < 4 && can("maintenance", "submit")) tiles.push(`<button type="button" class="ops-tile action" data-action="report"><span class="n">⚠</span><span class="l">Report a faulty item</span></button>`);
    if (tiles.length < 4 && can("loans", "request")) tiles.push(`<button type="button" class="ops-tile action" data-goto-act="loan"><span class="n">⇄</span><span class="l">Request a loan</span></button>`);

    tilesEl.innerHTML = tiles.slice(0, 4).join("");
    el.innerHTML = `
        <div class="ops-mix">
            <div class="ops-mix-head">
                <div class="mix-tabs" role="tablist">
                    <button type="button" class="mix-tab ${mixTab === "condition" ? "active" : ""}" data-mix="condition" role="tab" aria-selected="${mixTab === "condition"}">Condition</button>
                    <button type="button" class="mix-tab ${mixTab === "year" ? "active" : ""}" data-mix="year" role="tab" aria-selected="${mixTab === "year"}">Year of purchase</button>
                </div>
                <span class="right"><span class="muted small">${shown === totalUnits ? `${totalUnits} units` : `${shown} of ${totalUnits} units shown`} · ${hint}</span>
                <button type="button" class="btn btn-sm chip-clear" data-clear ${filtersActive() ? "" : "disabled"}>Clear all</button></span>
            </div>
            <div class="cond-bar">${bar || `<span class="seg" style="flex:1"></span>`}</div>
            <div class="chip-row">${legend}</div>
        </div>`;
}

// ---------- Catalogue table ----------
const openDrawers = new Set();
// Models drawn at once: drawing all ~500 model groups of 4,000 assets on every change made the site sluggish.
const GROUP_PAGE = 100;
let groupsShown = GROUP_PAGE, groupsKey = "";
const sortCollator = new Intl.Collator(undefined, { sensitivity: "base" });

function renderCatalogue() {
    renderOpsStrip();
    const container = $("inventory-container");
    if (invError) { container.innerHTML = `<div class="empty-state">Couldn't reach the database. Check your connection and Firestore rules, then reload.</div>`; return; }
    if (!invLoaded) { container.innerHTML = `<div class="empty-state">Connecting to database…</div>`; return; }
    if (!inventory.length) { container.innerHTML = `<div class="empty-state">No assets yet.${can("catalogue", "addDetailed") || can("catalogue", "addGeneral") ? " Use <b>+ Add Asset</b> or <b>Import</b> to get started." : ""}</div>`; return; }
    Fav.paint("cat");
    const filtered = getFiltered();
    if (!filtered.length) { container.innerHTML = `<div class="empty-state">No assets match your search or filters. <a href="#" data-do="clearAllFilters">Clear all filters</a></div>`; return; }

    const sortVal = $("sort-order").value;
    const groups = {};
    filtered.forEach(it => { const k = groupKeyOf(it); (groups[k] = groups[k] || []).push(it); });
    // P13: each model's first place is found once, before the models are put in order
    const place = PLACE_SORT[sortVal.split("_")[0]], placeDir = sortVal.endsWith("_desc") ? -1 : 1;
    const firsts = place && new Map(Object.keys(groups).map(g => [g, groups[g].reduce((m, x) => placeCompare(x, m, place, placeDir) < 0 ? x : m)]));
    const keys = Object.keys(groups).sort((a, b) => {
        if (sortVal.startsWith("brand")) {
            const cmp = sortCollator.compare(String(groups[a][0].brand || "").trim(), String(groups[b][0].brand || "").trim());
            if (cmp !== 0) return sortVal.endsWith("_desc") ? -cmp : cmp;
        }
        if (place) {
            const cmp = placeCompare(firsts.get(a), firsts.get(b), place, placeDir);
            if (cmp !== 0) return cmp;
        }
        return sortCollator.compare(a, b);
    });
    // A new search / filter / sort starts again from the first page of models.
    const fKey = [$("search-input").value, $("filter-category").value, $("filter-location").value, $("filter-condition").value, $("filter-year").value, sortVal].join("|");
    if (fKey !== groupsKey) { groupsKey = fKey; groupsShown = GROUP_PAGE; }
    const shownKeys = keys.slice(0, Math.max(groupsShown, ...keys.map((k, i) => openDrawers.has(k) ? i + 1 : 0)));

    const inline = inlineOn();
    const more = keys.length - shownKeys.length;
    container.innerHTML = shownKeys.map(key => {
        const items = groups[key];
        const first = items[0];
        const open = openDrawers.has(key);
        const hasGeneral = items.some(isGeneral);
        const cols = visibleColumns(null, hasGeneral).filter(c => c.key !== "drawer" && c.key !== "software" && c.key !== "ips"); // drawer: Rack Layout; software + IPs: their own pages and the Edit window, so this table stays slim
        const condCounts = {};
        items.forEach(it => { condCounts[it.condition] = (condCounts[it.condition] || 0) + units(it); });
        const badges = Object.keys(condCounts).map(c =>
            `<span class="pill ${condClass(c)}"><span>${condCounts[c]}</span><span>${esc(COND_SHORT[c] || c)}</span></span>`).join("");
        const total = items.reduce((n, a) => n + units(a), 0);
        const table = open ? `<div class="table-scroll"><table class="asset-table ${inline ? "inline-on" : ""}">
                <thead><tr>${cols.map(c => `<th>${esc(c.label)}</th>`).join("")}<th></th></tr></thead>
                <tbody>${sortItems(items, sortVal).map(it => `<tr>${cols.map(c => assetCell(it, c, inline)).join("")}${assetActions(it)}</tr>`).join("")}</tbody>
            </table></div>` : "";
        return `<div class="asset-group">
            <div class="group-head ${open ? "open" : ""}" data-group="${esc(key)}" role="button" tabindex="0" aria-expanded="${open}">
                <div class="group-title">
                    <span class="chev ${open ? "open" : ""}">▶</span>
                    <span class="group-name">${first.brand && first.brand !== "Generic" ? `<span class="brand">${esc(first.brand)}</span>` : ""}${esc(first.model || "Unknown Model")}</span>
                    ${first.description ? `<span class="group-desc">${esc(first.description)}</span>` : ""}
                    <span class="tag">${esc(first.category || "General")}</span>
                    ${hasGeneral ? `<span class="tag bulk">Bulk</span>` : ""}
                </div>
                <div class="group-badges"><span class="pill qty">Total Qty: ${total}</span>${badges}</div>
            </div>
            ${table}
        </div>`;
    }).join("") + (more > 0 ? `<div class="group-more"><span class="muted small">Showing ${shownKeys.length} of ${keys.length} models. Search or filter to find one faster.</span>
        <button type="button" class="btn btn-sm" data-groups-more="${GROUP_PAGE}">Show ${Math.min(GROUP_PAGE, more)} more</button>
        <button type="button" class="btn btn-ghost btn-sm" data-groups-more="all">Show all</button></div>` : "");
    condWatch(container);
}
document.addEventListener("click", e => {
    const b = e.target.closest("[data-groups-more]");
    if (!b) return;
    groupsShown = b.dataset.groupsMore === "all" ? Infinity : groupsShown + GROUP_PAGE;
    renderCatalogue();
});

function handleSearch() { requestRender(true); }
// Typing waits a moment after the last key, so a fast typist redraws the list once, not once per letter.
let searchTimer = 0;
function handleSearchTyping() { clearTimeout(searchTimer); searchTimer = setTimeout(handleSearch, 250); }

function clearAllFilters() {
    $("search-input").value = "";
    ["filter-category", "filter-location", "filter-condition", "filter-year"].forEach(id => { $(id).value = "ALL"; });
    handleSearch();
}

// ---------- Edit mode ----------
function toggleEditMode() {
    if (!canEditNonCondition() && !canArrange()) return;
    editMode = !editMode;
    try { localStorage.setItem("sb_edit_" + authUser.uid, editMode ? "1" : "0"); } catch (e) { /* ignore */ }
    renderEditToggle();
    requestRender(true);
    toast(editMode ? "Edit mode on - table cells are editable" : "Edit mode off - only Condition stays editable");
}

function renderEditToggle() {
    const on = editToggleOn();
    document.querySelectorAll(".edit-toggle").forEach(b => {
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
        b.querySelector(".edit-toggle-label").textContent = `Edit: ${on ? "On" : "Off"}`;
    });
    document.querySelectorAll(".edit-banner").forEach(b => b.classList.toggle("hidden", !on));
}

// ---------- Condition changes (with the On Loan hand-off) ----------
// Picking "Faulty" opens the same fault report as the ⚠ button, so a maintenance ticket is made too.
// (Not when the asset already has an open ticket, or the person can't report faults.)
const faultTag = it => { const f = faultNote(it); return f ? `<span class="fault-tag ${f}">${f === "pending" ? "Awaiting confirmation" : "Confirmed faulty"}</span>` : ""; };
// A general (bulk) asset can have several reports at once; each names how many units are faulty.
const unitsNote = it => {
    const f = faultyUnits(it), p = pendingUnits(it), o = loanedUnits(it);
    return f || o ? `<div class="units-note"><span>${usableUnits(it)} available${o ? ` · <b>${o} on loan</b>` : ""}${f ? ` · <b>${f} faulty</b>` : ""}</span>${p ? `<span class="fault-tag pending">${p} awaiting confirmation</span>` : ""}</div>` : "";
};
const faultReportFirst = it => it && it.condition !== "Faulty" && can("maintenance", "submit") && (isGeneral(it) ? usableUnits(it) > 0 : !tickets.some(t => t.assetId === it.id) && !hiddenPaperwork(it));
function openFaultFor(it) {
    openLogMaintenance(it.id, { fromFaulty: true, onClose: () => requestRender(true) });
}

// v6.8 (B10, H3): a condition changed by hand while a loan or repair ticket on the asset is still open leaves that
// paperwork out of step (the loan stays open, the fault flag stays). Say so, point to the page that closes it, and let
// the person choose. Someone else's paperwork this device doesn't hold (hiddenPaperwork) is not changed from here at all.
// A bulk line's condition isn't moved by its tickets or loans, so it gets no warning (as before).
async function condPaperworkOk(it, next) {
    const hidden = hiddenPaperwork(it);
    if (hidden) { await uiConfirm({ title: `${assetLabel(it)} can't be changed here`, message: hiddenPaperworkText(it, hidden), confirmText: "OK", cancelText: "Close" }); return false; }
    if (isGeneral(it)) return !loanedUnits(it) || !RETIRED.includes(next) ? true : uiConfirm({ title: `Change to ${next} anyway?`, confirmText: "Change anyway", cancelText: "Keep it",
        message: `${plural(loanedUnits(it), "piece")} of ${assetLabel(it)} ${loanedUnits(it) === 1 ? "is" : "are"} still on loan. Receive the loan in Equipment Loans first, or the pieces come back to a retired item.` });
    const loan = openLoanFor(it.id), t = openTicketFor(it.id);
    if (!loan && !t) return true;
    // a change that matches the open paperwork needs no warning
    if (loan ? next === "On Loan" : (next === "Faulty" || next === "On Repair")) return true;
    const msg = loan
        ? `${assetLabel(it)} is on loan to ${loanWho(loan) || "someone"}. Changing the condition here doesn't close the loan: receive it in Equipment Loans instead.`
        : `${assetLabel(it)} has an open repair ticket (${stageLabel(t.stage)}). Changing the condition here doesn't move the ticket: confirm, repair or close it in Maintenance instead.`;
    return uiConfirm({ title: `Change to ${next} anyway?`, message: msg, confirmText: "Change anyway", cancelText: "Keep it" });
}

async function changeCondition(sel) {
    const it = assetById(sel.dataset.id);
    if (!it) return;
    const next = sel.value;
    if (next === it.condition) return;
    if (next === "Faulty" && faultReportFirst(it)) return openFaultFor(it);
    // Lending from the catalogue: capture the loan details first.
    if (next === "On Loan") {
        if (!can("loans", "catalogue")) {
            toast("To lend an item, use Equipment Loans - you can't set On Loan here", "err");
            sel.value = it.condition;
            return;
        }
        if (!(await condPaperworkOk(it, next))) { sel.value = it.condition; return; }   // v6.8 (H3): an open repair ticket first
        if (isGeneral(it)) sel.value = it.condition;                                      // B29: only pieces are lent, the line keeps its condition
        return openCatalogueLoan(it, () => { sel.value = it.condition; requestRender(true); });
    }
    // Coming back from On Loan with an open loan: offer to close it.
    const loan = it.condition === "On Loan" && openLoanFor(it.id);
    if (loan && can("loans", "receive")) {
        const close = await uiConfirm({ title: `Close the loan to ${loanWho(loan)}?`, confirmText: "Close loan & update", otherText: "Only change condition", cancelText: "Leave it as it is",
            message: `${assetLabel(it)} is on loan (due ${loanReturnText(loan)}). Closing records it as returned in Equipment Loans.` });
        if (!close) { sel.value = it.condition; return requestRender(true); }   // B14: Escape changes nothing
        if (close === true) return closeLoanFromCatalogue(it, loan, next);
    } else if (!(await condPaperworkOk(it, next))) { sel.value = it.condition; return; }
    updateAsset(it.id, { condition: next });
}

// v7.3.2 (B35, B29): a quantity is 1 or more, and not less than the pieces that are faulty or on loan. "" = fine.
const tiedUnits = it => faultyUnits(it) + loanedUnits(it);
function qtyProblem(it, v) {
    const n = /^\d+$/.test(String(v).trim()) ? +v : NaN;
    if (!(n >= 1)) return "Enter a quantity of 1 or more. If there are none left, set the condition to Decommissioned instead.";
    if (n > 99999) return "Enter a quantity of 99,999 or less.";
    if (it && n < tiedUnits(it) && loanedUnits(it)) return `${plural(loanedUnits(it), "piece")} of this item ${loanedUnits(it) === 1 ? "is" : "are"} on loan${faultyUnits(it) ? ` and ${faultyUnits(it)} faulty` : ""}, so the quantity can't be less than ${tiedUnits(it)}. The quantity counts every piece, also those on loan.`;
    if (it && n < faultyUnits(it)) return `${plural(faultyUnits(it), "piece")} of this item ${faultyUnits(it) === 1 ? "is" : "are"} counted as faulty, so the quantity can't be less than that. Close the repair in Maintenance first.`;
    return "";
}
// The same look on the asset as stored when the save lands: pieces may have been lent or reported since this screen was drawn.
function qtyFits(cur, v) {
    const bad = v === undefined || !isGeneral(cur) ? "" : qtyProblem(cur, v);
    if (bad) throw new Error(`${assetLabel(cur)}: ${bad} Nothing was saved.`);
}
async function changeQty(inp, v) {
    const it = assetById(inp.dataset.id);
    if (!it) return;
    const back = () => { inp.dataset.sent = ""; inp.value = dv(it.qty); };
    if (v === "0" && !tiedUnits(it) && canEditCell(it, "condition") && !RETIRED.includes(it.condition)) {
        back();
        if (await uiConfirm({ title: `None of ${assetLabel(it)} left?`, message: "A quantity can't be 0. Set the condition to Decommissioned instead? The item stays in the catalogue's history.", confirmText: "Set to Decommissioned" })
            && await condPaperworkOk(it, "Decommissioned")) updateAsset(it.id, { condition: "Decommissioned" });
        return;
    }
    const bad = qtyProblem(it, v);
    if (bad) { back(); return toast(bad, "err"); }
    updateAsset(it.id, { qty: +v });
}

// ---------- Shared event handling for every .asset-zone (catalogue, rack, check) ----------
document.addEventListener("click", e => {
    const zone = e.target.closest(".asset-zone");
    if (!zone) return;
    const act = e.target.closest("[data-action]");
    if (act) {
        const a = act.dataset.action, id = act.dataset.id;
        if (a === "edit") editAsset(id);
        else if (a === "history") openAssetHistory(id);
        else if (a === "delete") deleteAsset(id);
        else if (a === "report") openLogMaintenance(id);
        else if (a === "goto") switchView(act.dataset.view);
        else if (a === "discrepancy") openDiscrepancy(id);
        return;
    }
    const head = e.target.closest(".group-head");
    if (head && head.dataset.group !== undefined) toggleDrawer(head.dataset.group);
});

document.addEventListener("keydown", e => {
    const t = e.target;
    if (t.classList && t.classList.contains("group-head") && t.dataset.group !== undefined && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleDrawer(t.dataset.group); }
    if (!t.closest || !t.closest(".asset-zone") || !t.classList.contains("cell-input")) return;
    if (e.key === "Enter") t.blur();
    if (e.key === "Escape") { const it = assetById(t.dataset.id); if (it) t.value = dv(it[t.dataset.field]); t.blur(); }
});

document.addEventListener("change", e => {
    const t = e.target;
    if (!t.closest || !t.closest(".asset-zone")) return;
    if (t.classList.contains("cond-select") && !t.disabled) {
        changeCondition(t);
    } else if (t.classList.contains("year-select") && !t.disabled && inlineOn()) {
        queueYear(t);
    } else if (t.classList.contains("cell-input") && !t.readOnly && inlineOn()) {
        if (t.dataset.sent === t.value) return; // the combo-box and blur can both fire "change"
        t.dataset.sent = t.value;
        const v = t.value.trim();
        if (t.dataset.field === "qty") { changeQty(t, v); return; }
        updateAsset(t.dataset.id, { [t.dataset.field]: v });
    } else if (t.classList.contains("check-box")) {
        toggleCheck(t.dataset.id, t.checked);
    }
});

// Typing a year on the keyboard changes the dropdown once per digit (2 -> 20 -> 202 -> 2025). Save the year the typist lands on, not each step,
// and keep the list from redrawing under their fingers meanwhile (shell.js requestRender holds while a year dropdown has focus).
const yearTimers = new Map();
function queueYear(sel) {
    const id = sel.dataset.id;
    clearTimeout(yearTimers.get(id));
    yearTimers.set(id, setTimeout(() => saveYear(sel), 700));
}
function saveYear(sel) {
    const id = sel.dataset.id;
    if (!yearTimers.has(id)) return;
    clearTimeout(yearTimers.get(id)); yearTimers.delete(id);
    const it = assetById(id);
    if (it && dv(it.yearOfPurchase) === sel.value) return;
    updateAsset(id, { yearOfPurchase: sel.value });
}

document.addEventListener("focusout", e => {
    if (e.target.classList && e.target.classList.contains("year-select")) saveYear(e.target);
    if (!pendingRender || !e.target.closest || !e.target.closest(".asset-zone")) return;
    setTimeout(() => { if (pendingRender) requestRender(); }, 0);
});

$("ops-strip").addEventListener("click", e => {
    if (e.target.closest("[data-clear]")) return clearAllFilters();
    const tab = e.target.closest("[data-mix]");
    if (tab) { mixTab = tab.dataset.mix; return renderOpsStrip(); }
    const cond = e.target.closest("[data-cond]");
    if (cond) {
        const sel = $("filter-condition");
        sel.value = sel.value === cond.dataset.cond ? "ALL" : cond.dataset.cond;
        return handleSearch();
    }
    const yr = e.target.closest("[data-year]");
    if (yr) {
        const sel = $("filter-year");
        sel.value = sel.value === yr.dataset.year ? "ALL" : yr.dataset.year;
        return handleSearch();
    }
    if (e.target.closest("[data-finance]")) { mixTab = "year"; $("filter-year").value = "FINANCE"; return handleSearch(); }
    const go = e.target.closest("[data-goto]");
    if (go) return switchView(go.dataset.goto);
    if (e.target.closest("[data-action='report']")) return openLogMaintenance();
    if (e.target.closest("[data-goto-act='loan']")) { switchView("loans"); openLoanRequest(); }
});

function toggleDrawer(key) {
    if (openDrawers.has(key)) openDrawers.delete(key);
    else { openDrawers.add(key); const a = inventory.find(x => groupKeyOf(x) === key); if (a) Fav.used("cat", key, equipName(a)); }
    renderCatalogue();
}

// ---------- Add Asset menu (Detailed / General) ----------
function toggleAddMenu(force) {
    const m = $("add-menu");
    const open = force !== undefined ? force : m.classList.contains("hidden");
    m.classList.toggle("hidden", !open);
    $("add-asset-btn").setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
        m.querySelector("[data-add=detailed]").classList.toggle("hidden", !can("catalogue", "addDetailed"));
        m.querySelector("[data-add=general]").classList.toggle("hidden", !can("catalogue", "addGeneral"));
    }
}
document.addEventListener("click", e => {
    const m = $("add-menu");
    if (!m || m.classList.contains("hidden")) return;
    const pick = e.target.closest("[data-add]");
    if (pick) { toggleAddMenu(false); return pick.dataset.add === "general" ? openAddGeneralModal() : openAddItemModal(); }
    if (!e.target.closest("#add-asset-wrap")) toggleAddMenu(false);
});

// ---------- v6.1: Import menu (from device / Detailed Sheet / General Sheet) ----------
function toggleImportMenu(force) {
    const m = $("import-menu");
    const open = force !== undefined ? force : m.classList.contains("hidden");
    m.classList.toggle("hidden", !open);
    $("import-btn").setAttribute("aria-expanded", open ? "true" : "false");
}
document.addEventListener("click", e => {
    const m = $("import-menu");
    if (!m || m.classList.contains("hidden")) return;
    const pick = e.target.closest("[data-imp]");
    if (pick) { toggleImportMenu(false); const k = pick.dataset.imp; return k === "device" ? openImportModal() : openSheetImport(k); }
    if (!e.target.closest("#import-wrap")) toggleImportMenu(false);
});

// ---------- Detailed add / edit ----------
const FORM_IDS = {
    category: "form-category", brand: "form-brand", model: "form-model", description: "form-description",
    internalAssetNo: "form-internal-no", assetNo: "form-asset-no", serialNo: "form-serial-no", code: "form-code",
    itemSpace: "form-item-space", itemLocation: "form-item-location", condition: "form-condition",
    yearOfPurchase: "form-year", qty: "form-qty", remarks: "form-remarks", designation: "form-designation", drawer: "form-drawer",
    software: "form-software", ips: "form-ips"
};
const assetErr = m => { $("asset-error").textContent = m || ""; $("asset-error").classList.toggle("hidden", !m); };

function openAddItemModal() {
    if (!can("catalogue", "addDetailed")) return;
    $("modal-title").textContent = "Add detailed asset";
    $("asset-form").reset();
    $("asset-id").value = "";
    Object.values(FORM_IDS).forEach(id => { $(id).disabled = false; $(id).closest(".field").classList.remove("hidden"); });
    $("form-qty").closest(".field").classList.add("hidden");
    $("form-condition").value = "Available";
    $("form-year").innerHTML = yearOptions("");
    $("asset-perm-note").classList.add("hidden");
    showLastEdit(null);
    ipFormLoad("", false, "");
    swFormLoad("", false);
    assetErr("");
    noteOpener(); $("asset-modal").classList.remove("hidden");
    focusSoon($("form-category"), 40);
}

let editSeen = null;      // the asset as it was when the Edit window opened: only what is changed in the window is saved (B6)
function editAsset(id) {
    const it = assetById(id);
    if (!it || !canEditAny() || !canEditRow(it)) return;
    editSeen = it;
    $("modal-title").textContent = `Edit ${isGeneral(it) ? "general" : ""} asset · ${assetLabel(it)}`;
    $("asset-id").value = it.id;
    $("form-year").innerHTML = yearOptions(dv(it.yearOfPurchase));
    let locked = 0;
    Object.entries(FORM_IDS).forEach(([field, elId]) => {
        const el = $(elId);
        el.value = field === "condition" ? (it.condition || "Available") : field === "qty" ? (it.qty === undefined ? 1 : units(it))
            : (["category", "brand", "model", "description"].includes(field) ? (it[field] || "") : dv(it[field]));
        el.disabled = !canEditCell(it, field);
        if (el.disabled) locked++;
        const hide = !canViewCol(field) || (field === "qty" && !isGeneral(it));
        el.closest(".field").classList.toggle("hidden", hide);
    });
    $("asset-perm-note").classList.toggle("hidden", !locked);
    ipFormLoad(dv(it.ips), $(FORM_IDS.ips).disabled, it.id);
    swFormLoad(dv(it.software), $(FORM_IDS.software).disabled);
    showLastEdit(it);
    assetErr("");
    noteOpener(); $("asset-modal").classList.remove("hidden");
}
// v5.20: when the asset was last saved (Singapore time) and by whom. Shown only inside the Edit window.
// It also moves when a rack position or drawer changes, since those are saved on the asset too.
function lastEditText(it) {
    const d = it && it.updatedAt ? new Date(it.updatedAt) : null;
    if (!d || isNaN(d)) return "";
    const when = d.toLocaleString("en-GB", { timeZone: "Asia/Singapore", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " SGT";
    const u = users.find(x => x.email === it.updatedBy);
    const who = u ? (u.displayName || String(u.email).split("@")[0]) : (it.updatedBy || "");
    return `Last updated ${when}${who ? ` · by ${who}` : ""}`;
}
function showLastEdit(it) {
    const el = $("asset-last-edit"), t = it ? lastEditText(it) : "";
    el.textContent = t;
    el.classList.toggle("hidden", !t);
}

function closeModal() { Combo.close(); backToOpener(); const m = $("asset-modal"); m.classList.add("hidden"); delete m.dataset.typed; delete $("asset-form").dataset.newinventory; delete $("asset-form").dataset.tried; }
function leaveAsset() { return leaveModal($("asset-modal"), closeModal); }      // ✕: asks first when something was typed

function saveAsset(e) { e.preventDefault(); return submitOnce($("asset-form"), e, saveAssetNow); }
async function saveAssetNow() {
    const id = $("asset-id").value;
    swFormSync();
    const read = field => $(FORM_IDS[field]).value.trim();
    try {
        if (!id) {
            if (!can("catalogue", "addDetailed")) return;
            const data = Object.fromEntries(ALL_FIELD_KEYS.filter(k => k !== "qty").map(k => [k, read(k)]));
            data.category = data.category || "General";
            data.remarks = data.remarks || "-";
            data.kind = "detailed";
            if (data.software) data.softwareAt = nowIso();   // v5.23: when the version was set
            if (data.ips) data.ipsAt = nowIso();
            if (!data.brand || !data.model) return assetErr("Brand and model name are required.");
            const ipBad = ipFormProblem(); if (ipBad) return assetErr(ipBad);
            if (!isAdmin() && pList("editCats").length && !pList("editCats").includes(data.category))
                return assetErr(`You can only add assets in: ${pList("editCats").join(", ")}.`);
            if (await alreadySaved("inventory")) { toast("New asset created"); return closeModal(); }
            const newId = formId("inventory");
            const next = paperworkAfter(data);
            if (next.problem) return assetErr(next.problem);
            const created = { ...data, ...meta() };
            openDrawers.add(groupKeyOf(created));
            await commitOps([
                { op: "set", col: "inventory", id: newId, data: created },
                makeLog("Asset created", { id: newId, ...created }, [], `${data.category} · ${data.brand} ${data.model}`)
            ]);
            toast("New asset created");
            closeModal();
            next.open({ id: newId, ...created });
        } else {
            const it = assetById(id);
            if (!it) return assetErr("This asset was deleted meanwhile. Close this window.");
            const seen = editSeen && editSeen.id === id ? editSeen : it;
            const patch = {};
            let qtyBad = "";
            ALL_FIELD_KEYS.forEach(k => {
                if (!canEditCell(it, k) || !canViewCol(k)) return;
                if (k === "qty") { if (isGeneral(it) && read("qty") !== String(seen.qty === undefined ? 1 : units(seen))) { qtyBad = qtyProblem(it, read("qty")); patch.qty = +read("qty"); } return; }
                const v = read(k), had = k === "condition" ? (seen.condition || "Available") : ["category", "brand", "model", "description"].includes(k) ? (seen[k] || "") : dv(seen[k]);
                if (v !== String(had).trim()) patch[k] = v;       // boxes left as they were are not saved, so nobody's newer change is undone
            });
            if (qtyBad) return assetErr(qtyBad);
            if (patch.category === "") patch.category = "General";
            if (patch.ips !== undefined) { const ipBad = ipFormProblem(); if (ipBad) return assetErr(ipBad); }
            // Changed to Faulty: save the other edits, then open the fault report (it sets the condition).
            const fault = patch.condition === "Faulty" && faultReportFirst(it);
            if (fault) delete patch.condition;
            // Changed to On Loan: the same, with the loan form.
            const lend = patch.condition === "On Loan" && it.condition !== "On Loan";
            if (lend) {
                if (!can("loans", "catalogue")) return assetErr("To lend an item, use Equipment Loans - you can't set On Loan here.");
                if (!(await condPaperworkOk(it, "On Loan"))) return;
                delete patch.condition;
            }
            const then = () => { const now = assetById(id) || it; if (fault) openFaultFor(now); else if (lend) openCatalogueLoan(now, () => requestRender(true)); };
            if (!diffFields(it, patch).length) { closeModal(); if (fault || lend) return then(); return toast("No changes to save"); }
            if (patch.condition !== undefined && patch.condition !== it.condition && !(await condPaperworkOk(it, patch.condition))) return;   // v6.8 (B10)
            const ok = await updateAsset(id, patch, "Edited via asset form", seen);
            if (ok) { openDrawers.add(groupKeyOf({ ...it, ...patch })); closeModal(); then(); }
        }
    } catch (err) {
        console.error(err);
        assetErr("Couldn't save: " + friendlyError(err));
    }
}

// v7.3.2 (B11): a new asset is never saved as On Loan or Faulty without its paperwork: it is saved as Available, then the loan or
// fault form opens for it. Changes data.condition; returns { problem } or { open(asset) }.
function paperworkAfter(data) {
    const want = data.condition;
    if (want !== "On Loan" && want !== "Faulty") return { open() {} };
    if (want === "On Loan" && !can("loans", "catalogue")) return { problem: "Save it as Available, then lend it from Equipment Loans." };
    if (want === "Faulty" && !can("maintenance", "submit")) return { problem: "Save it as Available, then ask someone who can report faults." };
    data.condition = "Available";
    return { async open(a) {
        for (let i = 0; i < 20 && !assetById(a.id); i++) await new Promise(r => setTimeout(r, 150));     // until it is in this device's list
        if (want === "Faulty") openFaultFor(assetById(a.id) || a);
        else openCatalogueLoan(assetById(a.id) || a, () => requestRender(true));
    } };
}

// ---------- General (bulk) asset: one record + quantity ----------
function openAddGeneralModal() {
    if (!can("catalogue", "addGeneral")) return;
    showModal({
        title: "Add general asset", size: "sm", body: `
        <form id="ga-form" class="form-stack" novalidate>
            <p class="muted small" style="margin:0">For bulk items like cables, tape or stands. They're stored as one record with a quantity - no serial or asset numbers.</p>
            <div class="form-grid">
                <div class="field"><label for="ga-name">Item name *</label><input type="text" id="ga-name" data-combo="model" autocomplete="off" placeholder="e.g. XLR 3m patch"></div>
                <div class="field"><label for="ga-cat">Category *</label><input type="text" id="ga-cat" data-combo="category" autocomplete="off" placeholder="e.g. Cables"></div>
                <div class="field span2"><label for="ga-desc">Description *</label><input type="text" id="ga-desc" placeholder="e.g. 3 m XLR male-female patch cables, black"></div>
                ${placeFields("ga", "", "", { space: "Item space *", location: "Item location *" })}
                <div class="field"><label for="ga-cond">Condition</label><select id="ga-cond">${condOptions("Available")}</select></div>
                <div class="field"><label for="ga-qty">Total count / quantity *</label><input type="number" id="ga-qty" min="1" value="1"></div>
                <div class="field span2"><label for="ga-year">Year of purchase <span class="hint">optional</span></label><select id="ga-year">${yearOptions("")}</select></div>
            </div>
            <p id="ga-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Add general asset</button></div>
        </form>`,
        onMount(root) {
            const v = id => root.querySelector(id).value.trim();
            root.querySelector("#ga-name").addEventListener("combo:pick", () => {
                const m = inventory.find(a => lc(a.model) === lc(v("#ga-name")));
                if (m && !v("#ga-cat")) root.querySelector("#ga-cat").value = m.category || "";
                if (m && !v("#ga-desc")) root.querySelector("#ga-desc").value = m.description || "";
            });
            onSubmit(root.querySelector("#ga-form"), async e => {
                e.preventDefault();
                const err = m => { const p = root.querySelector("#ga-error"); p.textContent = m; p.classList.remove("hidden"); };
                const qty = parseInt(v("#ga-qty"), 10);
                const data = {
                    kind: "general", category: v("#ga-cat"), brand: "Generic", model: v("#ga-name"), description: v("#ga-desc"),
                    qty, internalAssetNo: `${v("#ga-name")} · bulk`, assetNo: "", serialNo: "", code: "",
                    itemSpace: v("#ga-space"), itemLocation: v("#ga-loc"), condition: v("#ga-cond"), yearOfPurchase: v("#ga-year"), remarks: "-"
                };
                if (!data.model || !data.category) return err("Item name and category are required.");
                if (!data.description) return err("Add a short description so people can tell what the item is.");
                if (!data.itemSpace || !data.itemLocation) return err("Item space and location are required.");
                if (qtyProblem(null, v("#ga-qty"))) return err("Quantity must be a whole number of 1 or more.");
                if (!isAdmin() && pList("editCats").length && !pList("editCats").includes(data.category))
                    return err(`You can only add assets in: ${pList("editCats").join(", ")}.`);
                if (await alreadySaved("inventory")) { closeDynModal(); return toast(`Added ${qty} × ${data.model}`); }
                const id = formId("inventory");
                const next = paperworkAfter(data);
                if (next.problem) return err(next.problem);
                const created = { ...data, ...meta() };
                openDrawers.add(groupKeyOf(created));
                try {
                    await commitOps([
                        { op: "set", col: "inventory", id, data: created },
                        makeLog("General asset created", { id, ...created }, [], `${qty} × ${data.model} · ${data.itemSpace} › ${data.itemLocation}`)
                    ]);
                    closeDynModal();
                    toast(`Added ${qty} × ${data.model}`);
                    next.open({ id, ...created });
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
}

// What a delete goes by: changed, lent or reported since it was shown = another text.
const asSeen = a => JSON.stringify(["updatedAt", "wfStep", "condition", "qty", "loanQty", "faultyQty", "faultStatus"].map(k => dv(a[k])));
async function deleteAsset(id) {
    if (!can("catalogue", "delete")) return;
    const it = assetById(id);
    if (!it) return;
    // v6.8 (B9): not while a loan, ticket or check report on it is still open (it would point at an asset that's gone).
    // Uses only what this device already holds, so it costs no reads.
    const open = openPaperwork([it]);
    if (open.length) return uiConfirm({ title: `${assetLabel(it)} can't be deleted yet`, confirmText: "OK", cancelText: "Close",
        message: `It still has open paperwork:\n${paperworkText(open)}\nClose it there first, then delete the asset.` });
    const ok = await uiConfirm({ title: `Delete ${assetLabel(it)}?`, danger: true, confirmText: "Delete asset",
        message: `${it.brand} ${it.model}${isGeneral(it) ? ` · ${it.qty} pcs` : ` · S/N ${dv(it.serialNo) || "-"}`}\n\nThis can't be undone. The Sheets backup keeps a copy marked as deleted.` });
    if (!ok) return;
    // the window may have been open for a while: lent, reported or changed meanwhile = not deleted (looked at on the stored asset, 1 read)
    const late = openPaperwork([assetById(id) || it]), was = asSeen(it);
    if (late.length) return toast(`Not deleted. ${late[0]}.`, "err", 8000);
    try {
        await commitOps([
            { op: "delete", col: "inventory", id, data: {}, make: cur => {
                if (asSeen(cur) !== was) throw new Error(`${assetLabel(cur)} was changed by someone else a moment ago. Nothing was deleted; look at it again first.`);
                return true;
            } },
            makeLog("Asset deleted", it, [], `${it.category} · ${it.brand} ${it.model}${isGeneral(it) ? ` · ${it.qty} pcs` : ` · S/N ${dv(it.serialNo) || "-"}`}`)
        ]);
        toast("Asset deleted");
    } catch (err) { toast(friendlyError(err), "err"); }
}

function autoSuggestInternalNo() {
    if ($("asset-id").value) return;
    const model = $("form-model").value.trim();
    if (!model) { $("form-internal-no").value = ""; return; }
    let max = 0;
    inventory.filter(it => lc(it.model) === model.toLowerCase()).forEach(it => {
        const m = String(it.internalAssetNo || "").match(/#(\d+)/);
        if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    $("form-internal-no").value = `${model} #${max + 1}`;
}
$("form-model").addEventListener("input", autoSuggestInternalNo);
// picking a known model fills brand / category / description when they're still empty
$("form-model").addEventListener("combo:pick", () => {
    if ($("asset-id").value) return;
    const m = inventory.find(a => lc(a.model) === lc($("form-model").value.trim()));
    if (!m) return;
    [["form-brand", "brand"], ["form-category", "category"], ["form-description", "description"]].forEach(([id, k]) => { if (!$(id).value.trim()) $(id).value = m[k] || ""; });
});

// =====================================================================
// CSV: export, import
// =====================================================================
const CSV_HEADERS = ["Type", "Category", "Brand", "Model", "Description", "Code", "Serial No.", "Asset No.", "Internal Asset No.", "Quantity", "Item Space", "Item Location", "Condition", "Year of Purchase", "Remarks", "Designation", "Drawer", "Software Version", "IP addresses", "Asset ID"];
const CSV_FIELDS = ["kind", "category", "brand", "model", "description", "code", "serialNo", "assetNo", "internalAssetNo", "qty", "itemSpace", "itemLocation", "condition", "yearOfPurchase", "remarks", "designation", "drawer", "software", "ips", "assetId"];
const HEADER_ALIASES = {
    assetid: "assetId",
    type: "kind", kind: "kind", category: "category", brand: "brand", model: "model", modelname: "model", description: "description",
    code: "code", aev: "code", codeaev: "code", serialno: "serialNo", serial: "serialNo", assetno: "assetNo",
    internalassetno: "internalAssetNo", quantity: "qty", qty: "qty", totalqty: "qty", itemspace: "itemSpace", itemlocation: "itemLocation",
    condition: "condition", yearofpurchase: "yearOfPurchase", year: "yearOfPurchase", purchaseyear: "yearOfPurchase", remarks: "remarks", designation: "designation", drawer: "drawer", software: "software", softwareversion: "software", softwarefirmware: "software", version: "software", ipaddresses: "ips", ipaddress: "ips", ips: "ips"
};
// v6.4: a cell starting with = + - @ (or a tab / return) would run as a formula in Excel or Sheets, so it gets a
// leading ' and stays text (much like cell_ in apps-script/Code.gs). Plain numbers such as -5 and a lone
// "-" are left alone. Import takes the ' off again (csvUnguard), so an exported file re-imports unchanged; a file
// exported before the guard has no such ' and reads exactly as it did.
const CSV_FORMULA_RE = /^'*[=+\-@\t\r]/;
const csvPlain = s => s === "-" || /^-\d+(\.\d+)?$/.test(s);
const csvGuard = s => CSV_FORMULA_RE.test(s) && !csvPlain(s) ? "'" + s : s;
const csvUnguard = s => s[0] === "'" && CSV_FORMULA_RE.test(s.slice(1)) && !csvPlain(s.slice(1)) ? s.slice(1) : s;
const csvCell = v => `"${csvGuard(String(v === undefined || v === null ? "" : v)).replace(/"/g, '""')}"`;
const csvBlob = text => new Blob(["﻿" + text], { type: "text/csv;charset=utf-8;" });

// v6.4: while stock is loading (or failed to load) `inventory` is empty or out of date, so anything matched against
// it (import rows) or meant for every asset (export) must wait. People limited to some categories hold only those.
const stockNotReady = () => invError ? "The stock list couldn't be loaded. Check your connection, then reload the page."
    : !invLoaded ? "Stock is still loading. Try again in a moment."
    : invShort === "part" ? "Part of the stock list couldn't be loaded, so this has to wait. It is asked for again every 30 seconds."
    : invShort === "damaged" ? "The stock list on the server is damaged. What you see is the last good copy, so this has to wait. An Admin can repair it: Settings › Inventory bundles › Rebuild. No asset is lost."
    : invShort === "count" ? "This device's stock list is shorter than it should be, so this has to wait. Reload the page; if it stays, ask an Admin to press Rebuild bundles in Settings." : "";
const seesAllStock = () => isAdmin() || !pList("viewCats").length;

function exportDataCSV() {
    if (!can("catalogue", "export")) return;
    if (stockNotReady()) return toast(stockNotReady(), "err");
    if (!inventory.length) return toast("No data to export");
    const idx = CSV_FIELDS.map((f, i) => (f === "kind" || f === "assetId" || canViewCol(f)) ? i : -1).filter(i => i >= 0);
    const head = idx.map(i => csvCell(CSV_HEADERS[i])).join(",");
    // v7.3.2 (B13): the last column is the asset's own ID, so an exported file finds the same assets again on import, whatever was
    // edited in it. A filtered export says "part" in its name: Replace all refuses it (it would delete everything else).
    const list = getFiltered(), part = list.length < inventory.length || !seesAllStock();
    const rows = list.map(it => idx.map(i => {
        const f = CSV_FIELDS[i];
        if (f === "assetId") return csvCell(it.id);
        if (f === "kind") return csvCell(isGeneral(it) ? "General" : "Detailed");
        if (f === "qty") return csvCell(units(it));
        if (f === "ips") return csvCell(ipsToCsv(it.ips));
        if (f === "software") return csvCell(swToCsv(it.software));
        return csvCell(f === "condition" ? (it.condition || "Available") : dv(it[f]));
    }).join(","));
    saveFile(`Inventory_Export_${part ? "part_" : ""}${today()}.csv`, csvBlob([head, ...rows].join("\n")));
    toast(part ? `Exported ${rows.length} of ${inventory.length} assets (current filters)` : `Exported all ${rows.length} assets`);
}

function parseCSV(text) {
    text = String(text).replace(/^﻿/, "");
    const rows = [];
    let row = [], field = "", inQ = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inQ) {
            if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
            else field += c;
        } else if (c === '"') inQ = true;
        else if (c === ",") { row.push(field); field = ""; }
        else if (c === "\n" || c === "\r") {
            if (c === "\r" && text[i + 1] === "\n") i++;
            row.push(field); field = ""; rows.push(row); row = [];
        } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(c => c.trim() !== ""));
}

// What a row said beyond the asset's own fields: { id (Asset ID column), line, qty (as typed), condBlank }. Kept apart, so it is never saved.
const importNote = new WeakMap();
const NEEDS_FORM = ["On Loan", "Faulty"];       // a condition that needs a loan or a fault report behind it (B11)
function csvRowsToItems(rows) {
    const header = rows[0].map(h => /\d/.test(String(h)) ? null : (HEADER_ALIASES[String(h).toLowerCase().replace(/[^a-z]/g, "")] || null));   // v6.2: helper columns like "Software 1" / "IP 2" are never read; the grey joined columns are
    // No header we know: the built-in column order, but only as far as the rows go, so an old 15 or 17 column file
    // doesn't count as having (blank) Designation, Drawer, Software or IP columns.
    const guessed = header.filter(Boolean).length < 3;
    const fields = !guessed ? header : CSV_FIELDS.slice(0, rows.reduce((n, r) => Math.max(n, r.length), 0));
    const cols = new Set(fields.filter(Boolean));       // v6.4: the columns this file has (a repeat import updates only these)
    const items = [];
    let skipped = 0, fixedCondition = 0;
    rows.slice(1).forEach((cells, at) => {
        const rec = {};
        fields.forEach((f, i) => { if (f) rec[f] = csvUnguard((cells[i] || "").trim()); });
        if (!rec.model && !rec.brand) { skipped++; return; }
        // Any condition on the list (built-in or added by an Admin), by name or short label; unknown ones become To Check.
        const want = lc(rec.condition).trim();
        let cond = conditionList.find(c => lc(c.name) === want) || conditionList.find(c => lc(c.short) === want);
        cond = cond && cond.name;
        if (!cond) { cond = rec.condition ? "To Check" : "Available"; if (rec.condition) fixedCondition++; }
        const qty = parseInt(rec.qty, 10);
        const general = /^gen/i.test(rec.kind || "") || (qty > 1 && !rec.serialNo && !rec.assetNo);
        const year = /^\d{4}$/.test(rec.yearOfPurchase || "") ? rec.yearOfPurchase : "";
        items.push({
            kind: general ? "general" : "detailed",
            category: rec.category || "Unassigned", brand: rec.brand || (general ? "Generic" : ""), model: rec.model || "Unassigned Model",
            description: rec.description || "", code: rec.code || "", serialNo: rec.serialNo || "", assetNo: rec.assetNo || "",
            internalAssetNo: rec.internalAssetNo || (general ? `${rec.model} · bulk` : ""), itemSpace: rec.itemSpace || "", itemLocation: rec.itemLocation || "",
            condition: cond, yearOfPurchase: year, remarks: rec.remarks || "-", designation: rec.designation || "", drawer: rec.drawer || "", software: swFromCsv(rec.software), ips: ipsFromCsv(rec.ips), ...(general ? { qty: qty > 0 ? qty : 1 } : {})
        });
        importNote.set(items[items.length - 1], { id: String(rec.assetId || "").trim(), line: at + 2, qty: String(rec.qty || "").trim(), condBlank: !rec.condition });
    });
    return { items, skipped, fixedCondition, cols, guessed, fields };
}

// v6.4: what is still open on these assets, in plain words with the page that closes it. Loans, tickets and check
// reports are already loaded for anyone who may replace the stock (Admins), so this costs no reads.
function openPaperwork(list) {
    const out = [];
    list.forEach(a => {
        const pcs = loanedUnits(a), l = !pcs && openLoanFor(a.id), t = openTicketFor(a.id), d = pendingDiscFor(a.id), h = hiddenPaperwork(a);
        if (pcs) out.push(`${assetLabel(a)}: ${plural(pcs, "piece")} on loan - receive ${pcs === 1 ? "it" : "them"} in Equipment Loans`);
        if (h) out.push(`${assetLabel(a)}: ${h === "loan" ? "on a loan you can't see - ask someone who runs Equipment Loans" : "repair ticket you can't see - ask someone who runs Maintenance"}`);
        if (l) out.push(`${assetLabel(a)}: on loan to ${loanWho(l) || "someone"} - close the loan in Equipment Loans`);
        if (t) out.push(`${assetLabel(a)}: repair ticket (${stageLabel(t.stage)}) - finish or reject it in Maintenance`);
        if (d) out.push(`${assetLabel(a)}: check report waiting for review - approve or reject it in Inventory Check`);
    });
    return out;
}
const paperworkText = (lines, max) => lines.slice(0, max || 8).map(x => "• " + x).join("\n") + (lines.length > (max || 8) ? `\n…and ${lines.length - (max || 8)} more` : "");

// v6.4: what an import would do to the assets already here. A row imported before updates only the columns in the
// file, and only where they differ, so the rest of the asset (rack position, fault flags and counts, Designation /
// Drawer / Software / IPs and their dates when the file has no such column) stays. A condition is left alone while
// the asset has an open loan or ticket (that page owns it), and non-Admins change only the columns they may edit.
// An unchanged row costs nothing. Software and IPs are compared in their stored form (one entry per line).
const importSame = (it, r, k) => k === "qty" ? (parseInt(it.qty, 10) || 0) === r.qty
    : k === "software" ? swFromCsv(dv(it.software)) === r.software
    : k === "ips" ? ipsFromCsv(dv(it.ips)) === r.ips
    : dv(it[k]).trim() === dv(r[k]).trim();
function importPlan(items, ids, cols) {
    const byId = new Map(inventory.map(a => [a.id, a]));
    const plan = { add: [], change: [], same: 0, keptCond: 0, notMine: 0, forms: [], badQty: [], again: 0 };
    items.forEach((r, i) => {
        const it = byId.get(ids[i]), said = importNote.get(r) || { qty: "", line: i + 2 };
        const zero = isGeneral(r) && said.qty !== "" && !(parseInt(said.qty, 10) >= 1);      // B35: 0 is not 1
        if (!it) {
            if (zero) plan.badQty.push(`Row ${said.line}: ${dv(r.model)} has quantity ${said.qty}`);
            if (NEEDS_FORM.includes(r.condition)) { plan.forms.push(`Row ${said.line}: ${dv(r.internalAssetNo) || dv(r.model)} says ${r.condition}, added as To Check`); r = { ...r, condition: "To Check" }; }
            return void plan.add.push([ids[i], r]);
        }
        const patch = {};
        [...cols].forEach(k => {
            if (k === "kind" || !(k in r)) return;              // an asset doesn't change kind on import
            if (k === "qty" && (!isGeneral(it) || said.qty === "")) return;
            if (k === "condition" && said.condBlank) return;    // an empty box in the file says nothing about an asset that is here already
            if (k === "qty" && zero) { if (units(it) !== 0) plan.badQty.push(`Row ${said.line}: ${assetLabel(it)} has quantity ${said.qty}`); return; }
            if (importSame(it, r, k)) return;
            if (k === "qty" && r.qty < tiedUnits(it)) return void plan.badQty.push(`Row ${said.line}: ${assetLabel(it)} has ${[loanedUnits(it) && `${plural(loanedUnits(it), "piece")} on loan`, faultyUnits(it) && plural(faultyUnits(it), "faulty piece")].filter(Boolean).join(" and ")}, so its quantity can't be ${r.qty}`);
            if (k === "condition" && NEEDS_FORM.includes(r.condition)) return void plan.forms.push(`Row ${said.line}: ${assetLabel(it)} stays ${it.condition || "Available"} (the file says ${r.condition})`);
            if (k === "condition" && (openLoanFor(it.id) || openTicketFor(it.id) || hiddenPaperwork(it))) return void plan.keptCond++;
            if (!isAdmin() && !canEditCell(it, k)) return void plan.notMine++;
            patch[k] = r[k];
        });
        if (Object.keys(patch).length) plan.change.push([it.id, patch]);
        else { plan.same++; if (isGeneral(it) && !said.id) plan.again++; }
    });
    return plan;
}

// v6.4: rows are matched by their whole content, so a row exported and edited (or an asset added in the app and then
// exported) comes back as new. New rows with the serial no, asset no or internal no of an asset that stays, as text.
function importLookalikes(add, gone) {
    const left = new Set(gone.map(a => a.id)), keep = inventory.filter(a => !left.has(a.id));   // Replace all removes the rest
    const keys = [["serialNo", "serial no"], ["assetNo", "asset no"], ["internalAssetNo", "internal no"]];
    const norm = v => dv(v).trim().toLowerCase();
    const have = keys.map(([k]) => new Map(keep.map(a => [norm(a[k]), a]).filter(([v]) => v)));
    const out = [];
    add.forEach(([, r]) => {
        const j = keys.findIndex(([k], i) => norm(r[k]) && have[i].has(norm(r[k])));
        if (j >= 0) out.push(`${dv(r.internalAssetNo) || dv(r.model)}: same ${keys[j][1]} (${dv(r[keys[j][0]]).trim()}) as ${assetLabel(have[j].get(norm(r[keys[j][0]])))}`);
    });
    return out;
}

const importErr = m => { $("import-error").textContent = m || ""; $("import-error").classList.toggle("hidden", !m); };
function openImportModal() {
    if (!can("catalogue", "import") || !can("catalogue", "addDetailed")) return;
    if (stockNotReady()) return toast(stockNotReady(), "err");
    $("csv-file-input").value = "";
    $("file-input-label").textContent = "Choose a CSV file";
    document.querySelector('input[name="importMode"][value="append"]').checked = true;
    document.querySelector('input[name="importMode"][value="replace"]').disabled = !isAdmin();
    importErr(""); importProgress("");
    $("import-modal").classList.remove("hidden");
}
function closeImportModal(force) { if (importRunning && !force) return; $("import-modal").classList.add("hidden"); }
function handleFileSelect(e) { const f = e.target.files[0]; if (f) $("file-input-label").textContent = f.name; }

// Each imported row gets an id made from its content (and how many identical rows came before it in the file),
// so importing the same file again finds those assets instead of adding duplicates (v6.4: and saves only what
// differs, see importPlan). That makes a stopped import safe to finish: just import the same file again.
function importRowId(r, nth) {
    const key = ["kind", "category", "brand", "model", "description", "code", "serialNo", "assetNo", "internalAssetNo", "itemSpace", "itemLocation", "condition", "yearOfPurchase", "remarks", "qty"]
        .map(k => String(r[k] === undefined ? "" : r[k]).trim().toLowerCase()).join("\u0001");
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < key.length; i++) {
        const c = key.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    }
    return `imp-${h1.toString(36)}${h2.toString(36)}-${nth}`;
}
// v7.3.2 (B13): a row that carries an Asset ID of an asset that is here is that asset.
function importIds(items) {
    const seen = new Map(), here = new Set(inventory.map(a => a.id));
    return items.map(r => {
        const own = (importNote.get(r) || {}).id;
        if (own && here.has(own)) return own;
        const base = importRowId(r, 0);
        const n = seen.get(base) || 0;
        seen.set(base, n + 1);
        return n ? importRowId(r, n) : base;
    });
}

let importRunning = false;
const importProgress = m => { const p = $("import-progress"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
function setImportBusy(on) {
    importRunning = on;
    $("import-go").disabled = on;
    $("import-go").textContent = on ? "Importing…" : "Import";
    $("import-cancel").disabled = on;
    document.querySelectorAll('#import-modal input, #import-modal .icon-btn').forEach(el => { el.disabled = on; });
    if (!on) document.querySelector('input[name="importMode"][value="replace"]').disabled = !isAdmin();
}
// Leaving or reloading the page stops an import part-way: ask first.
window.addEventListener("beforeunload", e => { if (importRunning) { e.preventDefault(); e.returnValue = ""; } });

// v7.1.1: how a big import reaches the backup Sheet (Backup.bigImport): "full" = one Full backup, "ask" = row by row (Co-Admin).
function bigImportToast(big, n) {
    if (big === "full") toast(`${n.toLocaleString()} assets imported: one Full backup was asked for instead of ${n.toLocaleString()} backup rows.`, "", 8000);
    if (big === "ask") toast(`${n.toLocaleString()} assets is a big import. Please ask an Admin to press Full backup, so the backup Sheet is sure to have them all.`, "err", Infinity);
}
async function parseCSVAndImport() {
    if (importRunning) return;                 // a second click while saving would run the import twice
    if (!can("catalogue", "import") || !can("catalogue", "addDetailed")) return;
    const file = $("csv-file-input").files[0];
    if (!file) return importErr("Choose a CSV file first.");
    const replace = document.querySelector('input[name="importMode"]:checked').value === "replace";
    if (replace && !isAdmin()) return importErr("Only an Admin can replace the whole database.");
    let saving = 0;       // taken from today's allowance, not saved yet
    setImportBusy(true);
    importErr(""); importProgress("Reading the file…");
    try {
        // v6.4: matching rows to assets needs the whole, current stock list: an empty one would save every row as new
        // over the asset already there (rack position, fault flags, Software and IPs lost).
        if (stockNotReady()) return importErr(stockNotReady());
        let text;
        try { text = await file.text(); } catch (err) { return importErr("Couldn't read that file."); }
        const rows = parseCSV(text);
        if (rows.length < 2) return importErr("The CSV is empty or has no data rows.");
        const { items, skipped, fixedCondition, cols, guessed, fields } = csvRowsToItems(rows);
        if (!items.length) return importErr("No valid rows found (each row needs at least a brand or model).");
        // no headings we know: the columns are only guessed by their place, so the person looks at a row first
        if (guessed && !(await uiConfirm({ title: "The column headings were not recognised", confirmText: "It is right, go on", cancelText: "Cancel",
            message: `The first row (${rows[0].filter(Boolean).slice(0, 4).join(", ").slice(0, 80)}) is left out as headings, and the columns are taken in the app's own order. The next row would become:\n`
                + `${fields.map((f, i) => [f, String(rows[1][i] || "").trim()]).filter(([, v]) => v).slice(0, 10).map(([f, v]) => `• ${CSV_HEADERS[CSV_FIELDS.indexOf(f)] || f}: ${v.slice(0, 60)}`).join("\n")}\n\nIf that is wrong, cancel and use the headings of an exported file.` }))) return;
        if (items.some(isGeneral) && !can("catalogue", "addGeneral")) return importErr("This file has general (bulk) rows, and you can't add general assets.");
        if (!isAdmin() && pList("editCats").length) {
            const bad = items.filter(i => !pList("editCats").includes(i.category));
            if (bad.length) return importErr(`${bad.length} row(s) are in categories you can't add to (e.g. "${bad[0].category}").`);
        }
        // v6.4: this page holds only the categories this person may see, so a row in another category can't be matched
        // with the asset that may already be there. Refuse rather than guess.
        if (!seesAllStock()) {
            const bad = items.filter(i => !pList("viewCats").includes(i.category));
            if (bad.length) return importErr(`${bad.length} row(s) are in categories you can't see (e.g. "${bad[0].category}"). Ask an Admin to import those.`);
        }
        const ids = importIds(items);
        const idSet = new Set(ids);
        if (idSet.size < ids.length) {
            const twice = items.filter((r, i) => ids.indexOf(ids[i]) !== i).slice(0, 5).map(r => `row ${(importNote.get(r) || {}).line}`);
            return importErr(`Nothing was imported. These rows carry the same Asset ID as an earlier row: ${twice.join(", ")}. For a new asset, clear its Asset ID box.`);
        }
        if (replace && /_part_/i.test(file.name)) return importErr("Nothing was imported. This file is a filtered export (its name says “part”), so Replace all would delete every other asset. Clear the filters, export again, or use Add / update.");
        const gone = replace ? inventory.filter(a => !idSet.has(a.id)) : [];
        const plan = importPlan(items, ids, cols);
        importProgress("");
        if (plan.badQty.length) return importErr(`Nothing was imported. A quantity must be 1 or more; for an item that is all gone, set its condition to Decommissioned. ${plan.badQty.slice(0, 5).join("; ")}${plan.badQty.length > 5 ? `; and ${plan.badQty.length - 5} more` : ""}.`);
        // v6.4: Replace all can't delete an asset that still has an open loan, ticket or check report.
        const open = openPaperwork(gone);
        if (open.length) return importErr(`Nothing was imported. Replace all would delete assets that still have open paperwork: ${open.slice(0, 5).join("; ")}${open.length > 5 ? `; and ${open.length - 5} more` : ""}. Close these first, then run Replace all again.`);
        // v6.4: new rows that look like assets already here would be added next to them: say so first.
        const alike = importLookalikes(plan.add, gone);
        if (alike.length && !(await uiConfirm({ title: "Some rows look like assets already here", confirmText: "Import anyway", cancelText: "Cancel",
            message: `${plural(alike.length, "new row")} ${alike.length === 1 ? "has" : "have"} the same serial no, asset no or internal no as an asset already in the catalogue, for example:\n`
                + `${paperworkText(alike, 3)}\nImporting adds ${alike.length === 1 ? "it" : "them"} as new assets next to the old ones. To change an asset that's already here, edit it in the catalogue.` }))) return;
        // v6.4: show what will change before anything existing is touched (a first import of new rows just goes ahead).
        if (plan.change.length || plan.same || gone.length || plan.forms.length) {
            const notes = [plan.keptCond && `${plural(plan.keptCond, "condition")} left as they are, because the asset is on an open loan or repair ticket.`,
                plan.notMine && `${plural(plan.notMine, "value")} in columns you can't edit left as they are.`,
                plan.again && `${plural(plan.again, "general row")} already here. If this is a second delivery of the same item, raise its quantity instead.`,
                plan.forms.length && `On Loan and Faulty need a loan or a fault report, so an import doesn't set them:\n${paperworkText(plan.forms, 5)}`].filter(Boolean);
            const lots = replace && gone.length > Math.max(20, inventory.length / 5);
            const nothing = !plan.add.length && !plan.change.length && !gone.length;
            const ok = await uiConfirm({ title: replace ? "Replace all inventory?" : "Check before importing", danger: replace && gone.length > 0,
                confirmText: nothing ? "OK" : replace ? "Replace" : "Import",
                ...(lots && !nothing ? { input: { label: `This deletes ${gone.length.toLocaleString()} of ${inventory.length.toLocaleString()} assets. Type DELETE to go on.`, required: true, match: "DELETE" } } : {}),
                message: [`New: ${plan.add.length}`, `Changed: ${plan.change.length} (only the columns in this file; rack positions, fault flags and other columns stay)`,
                    `Unchanged: ${plan.same} (not saved again)`, ...(replace ? [`Removed: ${gone.length} (not in this file)`] : []), ...notes,
                    nothing ? "Nothing to save. Every row is already in." : "If it stops part-way, run the same import again: it finishes the job without duplicates."].join("\n") });
            if (!ok) return;
            if (nothing) { closeImportModal(true); return toast("Nothing to import. Every row is already in."); }
            // while the window was open someone may have lent or reported one of them
            const late = openPaperwork(gone);
            if (late.length) return importErr(`Nothing was imported. Meanwhile paperwork was opened on: ${late.slice(0, 5).join("; ")}. Close it first, then run Replace all again.`);
        }

        // Software / IP dates: set when the value is set or really changes (as the asset form and the Sheet import do).
        const stamp = meta();
        let newer = 0;
        const tight = new Set();
        const dates = d => ({ ...d, ...(d.software ? { softwareAt: stamp.updatedAt } : {}), ...(d.ips ? { ipsAt: stamp.updatedAt } : {}) });
        const ops = [...plan.add.map(([id, r]) => ({ op: "set", col: "inventory", id, data: { ...dates(r), ...stamp } })),
            ...plan.change.map(([id, patch]) => {
                const was = assetById(id) || {}, full = p => ({ ...p, ...("software" in p ? { softwareAt: stamp.updatedAt } : {}), ...("ips" in p ? { ipsAt: stamp.updatedAt } : {}), ...stamp });
                // a box someone changed after this list was shown keeps their value (looked at inside the save, no extra reads)
                return { op: "update", col: "inventory", id, data: full(patch), make: cur => {
                    const p = Object.fromEntries(Object.entries(patch).filter(([k]) => dv(cur[k]).trim() === dv(was[k]).trim()));
                    newer += Object.keys(patch).length - Object.keys(p).length;
                    if (p.qty !== undefined && isGeneral(cur) && qtyProblem(cur, p.qty)) { delete p.qty; tight.add(id); }       // fewer than are lent or faulty by now
                    return Object.keys(p).length ? full(p) : null;
                } };
            })];
        // an asset someone changed, lent or reported after this list was shown is not deleted unseen (looked at inside the save: 1 read each)
        const kept = new Set();       // left alone: changed since the check
        gone.forEach(it => { const was = asSeen(it); ops.push({ op: "delete", col: "inventory", id: it.id, data: {}, make: cur => asSeen(cur) === was || !kept.add(it.id) }); });
        const all = ops.length, share = await importShare(all);
        if (!share) return;
        ops.length = share;
        ops.push(makeLog(replace ? "Inventory replaced (import)" : "Assets imported", { label: file.name }, [],
            `${items.length} rows from ${file.name}: ${plan.add.length} new, ${plan.change.length} changed, ${plan.same} unchanged${replace ? `, ${gone.length} old assets removed` : ""}${share < all ? ` (first ${share} of ${all} today)` : ""}`));
        const total = ops.filter(o => o.col === "inventory").length;
        importProgress(`Saving 0 of ${total.toLocaleString()}… Keep this page open.`);
        const big = Backup.bigImport(total);
        await importTake(total);
        saving = total;
        await commitOps(ops, { fullBackup: big === "full", onProgress: (done, all) => { saving = total - done; importProgress(`Saving ${done.toLocaleString()} of ${all.toLocaleString()}… Keep this page open.`); } });
        saving = 0;
        importUsed(total);
        importProgress("");
        closeImportModal(true);
        if (share < all) { bigImportToast(big, total); return toast(`${share.toLocaleString()} of ${all.toLocaleString()} saved. Import the same file again after ${quotaResetText()} to finish.`, "", Infinity); }
        let msg = `Imported ${items.length} rows (${plan.add.length} new, ${plan.change.length} changed)`;
        const spared = kept.size;
        if (replace && gone.length > spared) msg += `, removed ${gone.length - spared} old`;
        if (skipped) msg += `, skipped ${skipped} blank`;
        if (spared) msg += `, ${plural(spared, "asset")} not removed because someone changed ${spared === 1 ? "it" : "them"} meanwhile (import the file again to look at ${spared === 1 ? "it" : "them"})`;
        if (newer) msg += `, ${plural(newer, "value")} left because someone changed ${newer === 1 ? "it" : "them"} meanwhile`;
        if (tight.size) msg += `, ${plural(tight.size, "quantity")} left because more pieces are on loan or faulty by now than the file says there are`;
        if (fixedCondition) msg += `, ${fixedCondition} unknown condition(s) set to To Check`;
        toast(msg);
        bigImportToast(big, total);
    } catch (err) {
        console.error(err);
        const p = $("import-progress").textContent.match(/Saving ([\d,]+) of ([\d,]+)/);
        importProgress("");
        if (saving > 0 && !err.unsure) importGiveBack(saving);
        importErr(`Import stopped${p ? ` after ${p[1]} of ${p[2]}` : ""}: ${friendlyError(err)} Nothing is duplicated if you import the same file again, so run it again to finish.`);
    } finally {
        setImportBusy(false);
    }
}
