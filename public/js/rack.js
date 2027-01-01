// =====================================================================
// Rack Layout + Inventory Check.
// Both views show the same tree:  Space  ›  Location panel  ›  Category accordion  ›  asset rows.
// Inventory Check runs per-venue rounds (one open round per Item Space). Each round has its own ticks;
// finishing a round freezes a summary into History (kept until someone with permission deletes it).
// =====================================================================
const rackState = { rack: new Map(), check: new Map() }; // node key -> open?
let checkTab = "current";
let selectedRound = null;

const openRounds = () => audits.filter(a => a.status === "open").sort((a, b) => String(a.venue).localeCompare(String(b.venue)));
const closedRounds = () => audits.filter(a => a.status === "closed").sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)));

// ---------- Rounds data (R3) ----------
// Only open rounds stay live (shell.js). Finished rounds load when someone opens the History tab: the newest HIST_PAGE,
// then "Load older rounds" for more; they stay until sign-out. `audits` = open rounds + the finished ones loaded.
// If that ordered read fails, History reads every round once, as v6.7 did at opening; if that fails too it says so
// and waits for Try again (a redraw never reads again).
const HIST_PAGE = 20;
let auditsLive = [], roundHist = new Map(), histState = "", histGen = 0;   // "" not loaded · "loading" · "more" (older exist) · "all" · "error"
let prevOpenRoundIds = new Set();
function resetRoundHistory() { roundSeen.clear(); roundHist = new Map(); histState = ""; prevOpenRoundIds = new Set(); histGen++; }
function mergeAudits() {
    const live = new Set(auditsLive.map(a => a.id));
    audits = [...auditsLive, ...[...roundHist.values()].filter(a => !live.has(a.id))];
}
const showingHistory = () => currentView === "check" && checkTab === "history";
// A round finished while the app is open leaves the open list; once History is loaded it is read once and added there.
function keepJustFinished(rows) {
    const now = new Set(rows.map(a => a.id));
    const gone = [...prevOpenRoundIds].filter(id => !now.has(id) && !roundHist.has(id));
    prevOpenRoundIds = now;
    if (!["more", "all"].includes(histState) || !gone.length || gone.length > 10 || !can("check", "history")) return;
    const gen = histGen;
    Promise.all(gone.map(id => store.getDoc("audits", id).catch(() => null))).then(docs => {
        if (gen !== histGen) return;                    // signed out meanwhile
        docs.filter(d => d && d.status === "closed").forEach(d => roundHist.set(d.id, d));
        mergeAudits();
        if (showingHistory()) renderCheckHistory();
    });
}
async function loadRoundHistory(more) {
    if (!can("check", "history") || histState === "loading" || (more ? histState !== "more" : !["", "error"].includes(histState))) return;
    const before = histState, gen = histGen;
    const oldest = more ? [...roundHist.values()].map(r => String(r.closedAt || "")).filter(Boolean).sort()[0] : "";
    histState = "loading";
    if (showingHistory()) renderCheckHistory();
    let rows = null, state = "", err = null;
    try {
        rows = await store.getAll("audits", { ...(oldest ? { where: [["closedAt", "<", oldest]] } : {}), orderBy: ["closedAt", "desc"], limit: HIST_PAGE });
        state = rows.length < HIST_PAGE ? "all" : "more";
    } catch (e1) {
        try { rows = await store.getAll("audits"); state = "all"; }      // v6.7's read (every round), once
        catch (e2) { err = e2; }
    }
    if (gen !== histGen) return;                        // signed out meanwhile
    if (rows) { rows.filter(r => r.status === "closed").forEach(r => roundHist.set(r.id, r)); histState = state; }
    else { histState = more ? before : "error"; toast(`Couldn't load check history: ${friendlyError(err)}`, "err"); }
    mergeAudits();
    if (showingHistory()) renderCheckHistory();
}
function curRound() {
    const open = openRounds();
    if (!open.length) return null;
    return open.find(r => r.id === selectedRound) || open[0];
}
// The round a check report about this asset belongs to. The open rounds are only on this device once Inventory Check was opened; from another
// page they are asked for now (1 read), so the report still counts in its round. No answer: the report goes without a round.
async function roundOf(a) {
    if (listOn.has("audits")) return curRound();
    try { return (await store.getAll("audits", { where: [["status", "==", "open"]] })).find(r => r.scopeType === "item" ? inItemScope(a, r.category, r.model) : inVenue(a, r.venue)) || null; }
    catch (e) { console.warn("Open rounds:", e && e.code); return null; }
}
const inVenue = (a, venue) => (dv(a.itemSpace) || UNASSIGNED) === venue && !RETIRED.includes(a.condition);
// v5.17: a round covers either one venue (Item Space) or one item: a category, or a single model inside it, wherever it is stored.
const inItemScope = (a, cat, model) => a.category === cat && (!model || subKeyOf(a) === model) && !RETIRED.includes(a.condition);
const roundScope = r => !r ? [] : r.scopeType === "item" ? inventory.filter(a => inItemScope(a, r.category, r.model)) : inventory.filter(a => inVenue(a, r.venue));
const itemRoundLabel = (cat, model) => `Item · ${cat}${model ? ` › ${model}` : ""}`;

function rackItems(mode) {
    const q = lc($(`${mode}-search`).value).trim();
    if (mode === "check") {
        const r = curRound();
        const uncheckedOnly = $("check-unchecked").checked;
        return roundScope(r).filter(a => (!q || searchHay(a).includes(q)) && (!uncheckedOnly || !isChecked(a.id)));
    }
    const space = $("rack-space").value, cat = $("rack-category").value, retired = $("rack-retired").checked;
    return inventory.filter(a =>
        (retired || !RETIRED.includes(a.condition)) &&
        (space === "ALL" || dv(a.itemSpace) === space) &&
        (cat === "ALL" || a.category === cat) &&
        (!q || searchHay(a).includes(q)));
}

// Assets with no Item Space / Item Location are grouped under "TBC" (to be confirmed).
const UNASSIGNED = "TBC";
const tbcTag = v => v === UNASSIGNED ? ` <span class="tbc-tag" title="No item space / location recorded yet - to be confirmed">to be confirmed</span>` : "";
// One shared collator: localeCompare with options builds a new one per call, which was slow over thousands of assets.
const numCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byNum = (a, b) => numCollator.compare(a, b);

function buildTree(items) {
    const tree = new Map();
    items.forEach(a => {
        const s = dv(a.itemSpace) || UNASSIGNED, l = dv(a.itemLocation) || UNASSIGNED, c = a.category || "Uncategorised";
        if (!tree.has(s)) tree.set(s, new Map());
        const locs = tree.get(s);
        if (!locs.has(l)) locs.set(l, new Map());
        const cats = locs.get(l);
        if (!cats.has(c)) cats.set(c, []);
        cats.get(c).push(a);
    });
    const sortKeys = m => [...m.keys()].sort((a, b) => (a === UNASSIGNED) - (b === UNASSIGNED) || byNum(a, b));
    return { tree, sortKeys };
}

// Searching opens every matching location and category, but only for a manageable number of matches:
// opening thousands of rows at once froze the page (e.g. typing one letter with 4,000 assets).
const SEARCH_OPEN_MAX = 150;
// Rows drawn per open category until "Show all" is pressed.
const CAT_ROWS = 100;
const showAllCats = { rack: new Set(), check: new Set() };
// Typing waits for a short pause before redrawing.
const debounce = (fn, ms) => { let t = null; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };
const renderRackSoon = debounce(() => renderRack(), 250);
const renderCheckSoon = debounce(() => renderCheck(), 250);

function nodeOpen(mode, key, def) {
    const m = rackState[mode];
    return m.has(key) ? m.get(key) : def;
}

const EXPAND_ALL_MAX = 1000;
function rackExpandAll(mode, open) {
    const items = rackItems(mode);
    // Opening every category of thousands of assets would freeze the page: open the locations only.
    const cats = !open || items.length <= EXPAND_ALL_MAX;
    items.forEach(a => {
        const s = dv(a.itemSpace) || UNASSIGNED, l = dv(a.itemLocation) || UNASSIGNED, c = a.category || "Uncategorised";
        rackState[mode].set(`L|${s}|${l}`, open);
        if (cats) { rackState[mode].set(`C|${s}|${l}|${c}`, open); rackState[mode].set(`S|${s}|${l}|${c}|${subKeyOf(a)}`, open); }
    });
    if (!cats) toast(`${items.length.toLocaleString()} assets are too many to open at once, so only the locations are open. Pick a space or category, or search, then Expand all.`);
    mode === "rack" ? renderRack() : renderCheck();
}

function condMiniBar(items) {
    const c = {};
    items.forEach(a => { c[a.condition] = (c[a.condition] || 0) + units(a); });
    return `<span class="mini-bar" title="${esc(Object.entries(c).map(([k, v]) => `${k}: ${v}`).join(" · "))}">${CONDITIONS.filter(k => c[k]).map(k => `<span class="${condClass(k)}" style="flex:${c[k]}"></span>`).join("")}</span>`;
}
function progressHtml(done, total, cls) { done = num0(done); total = num0(total);
    const pct = total ? Math.round(done * 100 / total) : 0;
    return `<span class="progress ${done === total && total ? "done" : ""} ${cls || ""}"><span class="bar"><span style="width:${pct}%"></span></span>${done}/${total}</span>`;
}

function renderTree(mode) {
    const host = $(`${mode}-container`);
    if (!host || !profile) return;
    if (!invLoaded) { host.innerHTML = `<div class="empty-state">Connecting to database…</div>`; return; }
    const isCheck = mode === "check";
    if (isCheck && !curRound()) { host.innerHTML = ""; return; }
    const items = rackItems(mode);
    if (!items.length) {
        host.innerHTML = `<div class="empty-state">${inventory.length ? "Nothing matches these filters." : "No assets yet."}</div>`;
        return;
    }
    const searchOn = !!$(`${mode}-search`).value.trim();
    const searching = searchOn && items.length <= SEARCH_OPEN_MAX;
    const { tree, sortKeys } = buildTree(items);
    const inline = !isCheck && inlineOn();
    const hasGeneral = items.some(isGeneral);
    if (!isCheck) buildRackNums();
    const cols = visibleColumns(["internalAssetNo", "qty", "serialNo", "designation", "drawer", "condition", "yearOfPurchase", "remarks"], hasGeneral);
    const nameCol = cols.findIndex(c => c.key === "internalAssetNo") + 1;
    const canTick = isCheck && tabOn("check");

    const leafRow = a => {
        const tick = checks[tickId(a.id)];
        const done = isChecked(a.id);
        const cells = cols.map(c => assetCell(a, c, inline));
        cells.splice(nameCol, 0, `<td class="leaf-model">${esc(dv(a.brand) === "Generic" ? "" : dv(a.brand))} <span>${esc(dv(a.model))}</span></td>`);
        const checkCell = isCheck ? `<td class="leaf-check"><input type="checkbox" class="check-box" data-id="${esc(a.id)}" ${done ? "checked" : ""} ${canTick ? "" : "disabled"} aria-label="Verified ${esc(assetLabel(a))}"></td>` : "";
        const by = isCheck ? `<td class="check-by">${done ? `✓ ${esc(tick.byName || tick.by)} · ${fmtDateTime(tick.at)}` : ""}</td>` : "";
        const extra = isCheck && can("check", "report") && !pendingDiscFor(a.id) ? `<button type="button" class="btn btn-sm" data-action="discrepancy" data-id="${esc(a.id)}" title="Report a discrepancy for this asset">⚑ Report</button> ` : "";
        const posCell = isCheck ? "" : selCell(a) + posCellHtml(a);
        return `<tr class="${done && isCheck ? "is-checked" : ""}">${posCell}${checkCell}${cells.join("")}${by}${assetActions(a, extra)}</tr>`;
    };
    const headRow = `<tr>${isCheck ? `<th class="leaf-check">✓</th>` : `${canDrawer() ? '<th class="leaf-sel"><input type="checkbox" class="rack-sel-all" aria-label="Select all rows in this table" title="Select all"></th>' : ""}<th class="leaf-pos" title="Position in the rack: 1 is the top">Pos</th>`}${cols.map((c, i) => (i === nameCol ? `<th>Model</th>` : "") + `<th>${esc(c.label)}</th>`).join("")}${nameCol === cols.length ? "<th>Model</th>" : ""}${isCheck ? "<th>Checked</th>" : ""}<th></th></tr>`;

    const locCount = [...tree.values()].reduce((n, m) => n + m.size, 0);
    // Opening a location or category redraws only that location (locHtml), not the whole tree.
    const ctx = treeCtx[mode] = { mode, isCheck, searching, inline, headRow, leafRow, tree, sortKeys, locDefault: locCount <= LOC_OPEN_MAX };
    const doneOf = list => isCheck ? list.filter(a => isChecked(a.id)).length : 0;
    const hint = searchOn && !searching ? `<div class="av-banner search-hint">${items.length.toLocaleString()} matches. Type more to narrow them down, or open a location or category below to see its matches.</div>` : "";
    host.innerHTML = hint + sortKeys(tree).map(space => {
        const locs = tree.get(space);
        const spaceItems = [...locs.values()].flatMap(m => [...m.values()].flat());
        return `<section class="rack-space">
            <div class="rack-space-head"><h2>${esc(space)}${tbcTag(space)}</h2>
                <span class="meta">${plural(locs.size, "location")} · ${plural(spaceItems.reduce((n, a) => n + units(a), 0), "unit")}</span>
                ${isCheck ? progressHtml(doneOf(spaceItems), spaceItems.length) : ""}</div>
            ${sortKeys(locs).map(loc => locHtml(ctx, space, loc)).join("")}
        </section>`;
    }).join("");
    condWatch(host);
}

// Locations start open when there are only a few; with hundreds the page lists them closed.
const LOC_OPEN_MAX = 40;
const treeCtx = { rack: null, check: null };
function locHtml(ctx, space, loc) {
    const { mode, isCheck, searching, inline, headRow, leafRow, sortKeys } = ctx;
    const cats = ctx.tree.get(space).get(loc);
    const doneOf = list => isCheck ? list.filter(a => isChecked(a.id)).length : 0;
    const locItems = [...cats.values()].flat();
    const lKey = `L|${space}|${loc}`;
    const lOpen = searching || nodeOpen(mode, lKey, ctx.locDefault);
    return `<div class="rack-loc" data-space="${esc(space)}" data-loc="${esc(loc)}">
        <button type="button" class="rack-loc-head" data-node="${esc(lKey)}" aria-expanded="${lOpen}">
            <span class="chev ${lOpen ? "open" : ""}">▶</span>
            <span class="loc-name"><span class="crumb">${esc(space)} ›</span> ${esc(loc)}${tbcTag(loc)}</span>
            <span class="loc-meta">${plural(locItems.length, "item")} · ${plural(cats.size, "type")}</span>
            <span class="loc-right">${isCheck ? progressHtml(doneOf(locItems), locItems.length) : condMiniBar(locItems)}</span>
        </button>
        ${lOpen && !isCheck && rackPicture ? `<div class="rack-loc-body">${viewBarHtml(true)}${rackPicHtml(space, loc, locItems)}</div>`
        : lOpen ? `<div class="rack-loc-body">${isCheck ? "" : viewBarHtml(false)}${sortKeys(cats).map(cat => {
            const cKey = `C|${space}|${loc}|${cat}`;
            const cOpen = searching || nodeOpen(mode, cKey, isCheck);
            // Only an open category needs its rows in order.
            const list = cOpen ? cats.get(cat).map(a => [assetLabel(a), a]).sort((x, y) => byNum(x[0], y[0])).map(x => x[1]) : cats.get(cat);
            const cc = {};
            list.forEach(a => { cc[a.condition] = (cc[a.condition] || 0) + units(a); });
            const all = showAllCats[mode].has(cKey);
            return `<div class="rack-cat">
                <button type="button" class="rack-cat-head" data-node="${esc(cKey)}" aria-expanded="${cOpen}">
                    <span class="chev ${cOpen ? "open" : ""}">▶</span>${esc(cat)} <span class="count">(${list.reduce((n, a) => n + units(a), 0)})</span>
                    <span class="pills">${isCheck ? progressHtml(doneOf(list), list.length) : Object.entries(cc).map(([k, v]) => `<span class="pill ${condClass(k)}">${v} ${esc(COND_SHORT[k] || k)}</span>`).join("")}</span>
                </button>
                ${cOpen ? `<div class="rack-cat-body">${subsOf(list) ? subsHtml(ctx, mode, cKey, list) : tableHtml(ctx, mode, cKey, list)}</div>` : ""}
            </div>`;
        }).join("")}</div>` : ""}
    </div>`;
}
// ---------- v5.18: rack positions (1 = top). List is the default view; "Rack picture" shows the order like the real rack. ----------
// v5.19: assets with the same Drawer name (in the same location) are one block in the rack: the block has one position, all its items share it.
let rackPicture = false;         // the switch at the top of the page: the list, or the rack picture, for every open location
const drawerOpen = new Set();    // "space|loc|drawer" blocks opened in the picture
const rackSel = new Set();       // asset ids ticked in the list (for "Move to drawer")
const fineMouse = () => !!(window.matchMedia && matchMedia("(pointer: fine)").matches);
const locOf = a => [dv(a.itemSpace) || UNASSIGNED, dv(a.itemLocation) || UNASSIGNED];
// F6: a rack move shows at once. rackOpt holds the numbers this browser is saving (asset id -> { pos, tok, done, seen }).
// An entry gives way as soon as the stored asset has that number, when the save fails, or once the save has come back and
// the asset in memory is no longer the copy seen when the move was made (its updatedAt differs: never compared with a
// device clock, which may be wrong), or 15 s later with a redraw, so what is shown always ends up being what is stored.
const OPT_KEEP_MS = 15000;      // the longest a saved change is shown from memory (shows.js uses it too)
const rackOpt = new Map();
const rackPosOf = a => {
    const o = rackOpt.get(a.id);
    if (o && ((Number(a.rackPos) || 0) === o.pos || (o.done && (String(a.updatedAt || "") !== o.seen || Date.now() - o.done > OPT_KEEP_MS)))) rackOpt.delete(a.id);
    const n = Number(rackOpt.has(a.id) ? rackOpt.get(a.id).pos : a.rackPos);
    return n > 0 ? n : 0;
};
// The save of these entries came back: a newer copy of the asset ends them from now on. The backstop ends what is left
// after 15 s, and redraws the page only if one of them was still showing a number the database does not have.
const rackOptDone = list => {
    list.forEach(([, o]) => { o.done = Date.now(); });
    if (list.length) setTimeout(() => {
        let wrong = false;
        list.forEach(([id, o]) => { if (rackOpt.get(id) !== o) return; const a = assetById(id); if (!a || (Number(a.rackPos) || 0) !== o.pos) wrong = true; rackOpt.delete(id); });
        if (wrong) requestRender();
    }, OPT_KEEP_MS + 100);
};
const drawerOf = a => dv(a.drawer).trim();
const entKey = a => drawerOf(a) ? "D:" + lc(drawerOf(a)) : "A:" + a.id;
const byLabel = (x, y) => byNum(assetLabel(x), assetLabel(y));
// Every non-retired asset of one location, as entities: a lone asset, or a drawer with its items.
function entitiesFor(space, loc) {
    const m = new Map();
    inventory.forEach(a => {
        if (RETIRED.includes(a.condition)) return;
        const [s, l] = locOf(a);
        if (s !== space || l !== loc) return;
        const k = entKey(a);
        let e = m.get(k);
        if (!e) { e = { key: k, name: drawerOf(a), items: [] }; m.set(k, e); }
        e.items.push(a);
    });
    m.forEach(finishEnt);
    return [...m.values()];
}
// An entity's stored number is the lowest of its items' (they normally all share it).
function finishEnt(e) {
    const ps = e.items.map(rackPosOf).filter(Boolean);
    e.pos = ps.length ? Math.min(...ps) : 0;
    e.items.sort(byLabel);
    e.label = e.name || assetLabel(e.items[0]);
}
const byRackPos = (x, y) => x.pos - y.pos || byNum(x.label, y.label);
const placedEnts = (space, loc) => entitiesFor(space, loc).filter(e => e.pos > 0).sort(byRackPos);
const unplacedEnts = (space, loc) => entitiesFor(space, loc).filter(e => !e.pos).sort((x, y) => byNum(x.label, y.label));
// R6: the position people see is the place in the order (1 = top), never the stored number, which has gaps.
// rackNums: "space|loc|entity key" -> 1, 2, 3... for every placed asset or drawer (one pass over the inventory).
let rackNums = new Map();
function buildRackNums() {
    const locs = new Map();
    inventory.forEach(a => {
        if (RETIRED.includes(a.condition)) return;
        const lk = locOf(a).join("|"), k = entKey(a);
        let m = locs.get(lk);
        if (!m) locs.set(lk, m = new Map());
        let e = m.get(k);
        if (!e) m.set(k, e = { key: k, name: drawerOf(a), items: [] });
        e.items.push(a);
    });
    rackNums = new Map();
    locs.forEach((m, lk) => {
        m.forEach(finishEnt);
        [...m.values()].filter(e => e.pos > 0).sort(byRackPos).forEach((e, i) => rackNums.set(lk + "|" + e.key, i + 1));
    });
}
// Position shown in the list: a drawer's items all show the drawer's position. 0 = not placed (or retired).
const shownPos = a => RETIRED.includes(a.condition) ? 0 : (rackNums.get(locOf(a).join("|") + "|" + entKey(a)) || 0);

function posCellHtml(a) {
    const n = shownPos(a);
    if (arrangeOn()) return `<td class="leaf-pos"><input type="number" class="rack-pos-in" min="0" max="999" inputmode="numeric" value="${n || ""}" placeholder="-" data-rack-pos="${esc(a.id)}" aria-label="Rack position of ${esc(assetLabel(a))}"></td>`;
    return `<td class="leaf-pos">${n || '<span class="muted">-</span>'}</td>`;
}
const canDrawer = () => editMode && canEditCol("drawer");
const selCell = a => canDrawer() ? `<td class="leaf-sel"><input type="checkbox" class="rack-sel" data-rack-sel="${esc(a.id)}" ${rackSel.has(a.id) ? "checked" : ""} aria-label="Select ${esc(assetLabel(a))}"></td>` : "";
function selBarHtml() {
    const n = rackSel.size;
    return `<span class="rack-selbar ${n && canDrawer() ? "" : "hidden"}"><b>${n}</b> selected
        <button type="button" class="btn btn-sm btn-primary" data-rackact="todrawer">Move to drawer…</button>
        <button type="button" class="btn btn-sm" data-rackact="outdrawer">Take out of drawer</button>
        <button type="button" class="btn btn-sm btn-ghost" data-rackact="selclear">Clear</button></span>`;
}
function refreshSelBars() {
    document.querySelectorAll(".rack-selbar").forEach(el => { el.outerHTML = selBarHtml(); });
}
function viewBarHtml(pic) {
    if (pic && arrangeOn()) return "";
    return `<div class="rack-viewbar">
        ${pic && !arrangeOn() ? `<span class="muted small">Front view. Turn on Edit mode to change the order.</span>` : ""}${pic ? "" : selBarHtml()}</div>`;
}
function rackPicHtml(space, loc, shown) {
    const ids = new Set(shown.map(a => a.id));
    const seen = e => e.items.some(a => ids.has(a.id));
    const all = placedEnts(space, loc), num = new Map(all.map((e, i) => [e.key, i + 1]));   // 1 = top, counted over the whole rack
    const placed = all.filter(seen), unplaced = unplacedEnts(space, loc).filter(seen);
    const arr = arrangeOn(), drag = arr && fineMouse();
    const pill = a => `<span class="pill ${condClass(a.condition)}">${esc(COND_SHORT[a.condition] || a.condition)}</span>`;
    const itemLine = a => `<div class="u-item"><b>${esc(assetLabel(a))}</b> <span class="u-model">${esc(subKeyOf(a))}</span>${dv(a.designation) ? ` <span class="u-des">${esc(dv(a.designation))}</span>` : ""}${dv(a.description) ? ` <span class="u-desc">${esc(dv(a.description))}</span>` : ""} ${pill(a)}</div>`;
    const mainOf = e => {
        if (!e.name) {
            const a = e.items[0], desc = dv(a.description);
            return `<b>${esc(assetLabel(a))}</b> <span class="u-model">${esc(subKeyOf(a))}</span>${dv(a.designation) ? ` <span class="u-des">${esc(dv(a.designation))}</span>` : ""}${desc ? ` <span class="u-desc">${esc(desc)}</span>` : ""}`;
        }
        const ok = [space, loc, lc(e.name)].join("|"), open = drawerOpen.has(ok);
        return `<button type="button" class="u-drawer-btn" data-drawer-toggle="${esc(ok)}" aria-expanded="${open}"><span class="chev ${open ? "open" : ""}">▶</span> <b>${esc(e.name)}</b> <span class="u-model">${plural(e.items.length, "item")}</span></button> <span class="u-tag u-tag-d">Drawer</span>`;
    };
    const condOf = e => e.name ? [...new Set(e.items.map(a => a.condition))].map(c => `<span class="pill ${condClass(c)}">${esc(COND_SHORT[c] || c)}</span>`).join("") : pill(e.items[0]);
    const row = (e, i) => {
        const tag = i === 0 ? "Top" : i === placed.length - 1 && placed.length > 1 ? "Bottom" : "";
        const open = e.name && drawerOpen.has([space, loc, lc(e.name)].join("|"));
        return `<div class="rack-u ${e.name ? "is-drawer" : ""}" data-ek="${esc(e.key)}" ${drag ? 'draggable="true"' : ""}>
            <span class="u-pos">${num.get(e.key)}</span>
            <span class="u-main">${mainOf(e)}${tag ? ` <span class="u-tag">${tag}</span>` : ""}</span>
            ${condOf(e)}
            ${arr ? `<span class="u-acts">
                <button type="button" class="btn btn-sm" data-rackact="up" data-ek="${esc(e.key)}" ${i === 0 ? "disabled" : ""} aria-label="Move up" title="Move up">▲</button>
                <button type="button" class="btn btn-sm" data-rackact="down" data-ek="${esc(e.key)}" ${i === placed.length - 1 ? "disabled" : ""} aria-label="Move down" title="Move down">▼</button>
                <button type="button" class="btn btn-sm" data-rackact="below" data-ek="${esc(e.key)}" title="Place another asset or drawer below this one">+ Below</button>
                <button type="button" class="btn btn-sm" data-rackact="remove" data-ek="${esc(e.key)}" aria-label="Take out of the rack picture" title="Take out (back to Unplaced)">✕</button></span>` : ""}
            ${open ? `<div class="u-items">${e.items.map(itemLine).join("")}</div>` : ""}
        </div>`;
    };
    const usel = e => !e.name && canDrawer() ? `<input type="checkbox" class="rack-sel" data-rack-sel="${esc(e.items[0].id)}" ${rackSel.has(e.items[0].id) ? "checked" : ""} aria-label="Select ${esc(assetLabel(e.items[0]))}">` : "";
    const urow = e => `<div class="rack-u is-un ${e.name ? "is-drawer" : ""}" data-ek="${esc(e.key)}" ${drag ? 'draggable="true"' : ""}>
            ${usel(e)}<span class="u-pos">-</span><span class="u-main">${mainOf(e)}</span>${condOf(e)}
            ${arr ? `<span class="u-acts"><button type="button" class="btn btn-sm btn-primary" data-rackact="place" data-ek="${esc(e.key)}">Place…</button></span>` : ""}
            ${e.name && drawerOpen.has([space, loc, lc(e.name)].join("|")) ? `<div class="u-items">${e.items.map(itemLine).join("")}</div>` : ""}</div>`;
    return `<div class="rack-pic" data-space="${esc(space)}" data-loc="${esc(loc)}">
        <div class="rack-frame">${placed.length ? placed.map(row).join("") : `<div class="empty-state">Nothing placed yet.${arr ? " Use Place… on an asset below, or Number in order." : ""}</div>`}</div>
        ${unplaced.length ? `<div class="rack-unplaced" data-drop-remove="1"><div class="rack-un-head"><b>Unplaced</b> <span class="muted small">(${unplaced.length})${drag ? " - drag one into the rack above, or drop a rack row here to take it out" : ""}</span>
            ${arr ? `<button type="button" class="btn btn-sm" data-rackact="number" title="Give every unplaced asset or drawer the next numbers, in name order">Number in order</button>` : ""}
            ${canDrawer() && unplaced.some(e => !e.name) ? `<label class="check-inline"><input type="checkbox" class="rack-sel-all" aria-label="Select all unplaced assets"> Select all</label>${selBarHtml()}` : ""}</div>
            ${unplaced.map(urow).join("")}</div>` : ""}
    </div>`;
}
// R6: stored numbers have gaps (10, 20, 30...), so a move normally saves just the one asset (or the items of one drawer):
// it takes a free number between its new neighbours. Only when there is none are some neighbours renumbered, the fewest
// that make room. Racks saved before gaps (1, 2, 3...) work as they are and get gaps the first time a move needs room.
// The rules allow whole numbers 0 to 999 (firestore.rules isRackArrange); 0 = not placed.
const RACK_MAX = 999, RACK_STEP = 10;
// cur[i]: stored number of the i-th entity of the wanted order (0 = not placed yet); keep[i]: items saved if it keeps cur[i];
// size[i]: its items. Returns the new numbers, choosing the cheapest plan (in asset saves) that leaves room for later moves.
function planRackPos(cur, keep, size) {
    const n = cur.length;
    if (n > RACK_MAX) return cur.map((_, i) => i + 1);          // more than the rules can number: one per place, as before
    const P = (i, c) => i < 0 ? 0 : i >= n ? RACK_MAX + 1 : c[i];
    // Keep as many as possible where they are (in saves); between kept ones there must be room for the others,
    // at least `gap` apart. Then spread the others evenly in their gap (10 apart below the last kept one).
    const plan = (c, gap) => {
        const fits = (a, b) => { const m = b - a - 1, d = P(b, c) - P(a, c); return m ? d >= gap * (m + 1) : d >= 1; };
        const best = new Array(n + 1).fill(-1), from = new Array(n + 1).fill(-1);
        for (let b = 0; b <= n; b++) {
            if (b < n && !(c[b] >= 1 && c[b] <= RACK_MAX && Number.isInteger(c[b]))) continue;
            let bs = fits(-1, b) ? 0 : -1, bf = -1;
            for (let a = 0; a < b; a++) if (best[a] > bs && fits(a, b)) { bs = best[a]; bf = a; }
            if (bs >= 0) { best[b] = bs + (b < n ? keep[b] : 0); from[b] = bf; }
        }
        if (best[n] < 0) return null;
        const kept = [];
        for (let b = from[n]; b >= 0; b = from[b]) kept.unshift(b);
        const next = c.slice(), edges = [-1, ...kept, n];
        for (let k = 1; k < edges.length; k++) {
            const a = edges[k - 1], b = edges[k], m = b - a - 1, lo = P(a, c), hi = P(b, c);
            const step = b === n ? Math.min(RACK_STEP, Math.floor((RACK_MAX - lo) / Math.max(1, m))) : 0;
            for (let j = 1; j <= m; j++) next[a + j] = step ? lo + step * j : lo + Math.floor(j * (hi - lo) / (m + 1));
        }
        return next;
    };
    const cost = next => next ? next.reduce((t, p, i) => t + (p === cur[i] ? size[i] - keep[i] : size[i]), 0) : Infinity;
    const tight = plan(cur, 1), c1 = cost(tight);                // fewest saves (always possible up to 999 places)
    if (c1 <= 1) return tight;
    // A renumber is needed: up to twice the fewest saves may be spent when that leaves wider gaps (the whole rack 10 apart,
    // or the moved ones at least 10, 5, 3, 2 apart), so the next moves cost one save again; but never more than numbering
    // 1, 2, 3 would (what this app did before gaps).
    const allow = Math.min(2 * c1, cost(cur.map((_, i) => i + 1)));
    const roomier = [plan(cur.map(() => 0), 1), ...[10, 5, 3, 2].map(g => plan(cur, g))];
    return roomier.find(p => cost(p) <= allow) || tight;
}
// Write the order of one location: only assets whose number changed are saved. Not logged (it is layout, not a stock change).
// A drawer's items all get the drawer's number. The new order shows at once (rackOpt) and goes back if the save fails.
// A very big save goes in parts (store.js: 400 assets a part). The ops are in an order such that a save that stops part-way keeps
// every other asset in its order (assets shifting down go bottom first, those shifting up top first) and the moved asset or
// drawer (`moved`, sent last) somewhere between its old and new place. Pressing the same move again then finishes it.
async function applyRackOrder(order, removed, moved) {
    const next = planRackPos(order.map(e => e.pos), order.map(e => e.items.filter(a => rackPosOf(a) === e.pos).length), order.map(e => e.items.length));
    const steps = order.map((e, i) => ({ e, n: next[i] })).filter(x => x.e.items.some(a => rackPosOf(a) !== x.n));
    const rank = x => x.e.key === moved ? 2 : x.n > x.e.pos ? 0 : 1;
    steps.sort((x, y) => rank(x) - rank(y) || (rank(x) === 0 ? y.n - x.n : x.n - y.n));
    (removed || []).forEach(e => steps.push({ e, n: 0 }));
    const ops = [], m = meta(), tok = {};
    steps.forEach(({ e, n }) => e.items.forEach(a => {
        if (rackPosOf(a) === n) return;
        ops.push({ op: "update", col: "inventory", id: a.id, data: { rackPos: n, ...m } });
        rackOpt.set(a.id, { pos: n, tok, done: 0, seen: String(a.updatedAt || "") });
    }));
    if (!ops.length) return;
    renderRack();
    const mine = () => [...rackOpt].filter(([, o]) => o.tok === tok);
    try { await commitOps(ops); rackOptDone(mine()); }
    catch (er) {
        // What was saved stays shown (it is stored); the rest goes back.
        const saved = new Set(er && er.partial ? er.partial.saved.filter(o => o.col === "inventory").map(o => o.id) : []);
        mine().forEach(([id]) => { if (!saved.has(id)) rackOpt.delete(id); });
        rackOptDone(mine());
        toast(friendlyError(er), "err"); renderRack();
    }
}
function rackMoveEnt(space, loc, key, toIndex) { // toIndex: 0-based place in the rack, or -1 to take out
    const all = entitiesFor(space, loc), e = all.find(x => x.key === key);
    if (!e) return;
    const order = all.filter(x => x.pos > 0 && x.key !== key).sort(byRackPos);
    if (toIndex < 0) return applyRackOrder(order, [e]);
    order.splice(Math.min(toIndex, order.length), 0, e);
    return applyRackOrder(order, null, key);
}
function openPlaceModal(space, loc, ekey, afterKey) {
    const placed = placedEnts(space, loc), un = unplacedEnts(space, loc);
    if (!un.length) return toast("Everything here is already placed.");
    const lab = e => e.name ? `${e.name} (drawer, ${plural(e.items.length, "item")})` : `${assetLabel(e.items[0])} · ${subKeyOf(e.items[0])}`;
    const posOpts = [`<option value="0">At the top</option>`].concat(placed.map((e, i) => `<option value="${i + 1}" ${e.key === afterKey ? "selected" : ""}>After ${i + 1} · ${esc(e.label)}</option>`));
    // v5.19: a loose asset can also go straight into a drawer that already exists here (placed or not).
    const drawers = canEditCol("drawer") ? entitiesFor(space, loc).filter(e => e.name) : [];
    if (drawers.length) posOpts.push(`<optgroup label="Or put it inside a drawer" id="pl-dr">${drawers.map(e => `<option value="in:${esc(e.name)}">Inside ${esc(e.name)} (${plural(e.items.length, "item")})</option>`).join("")}</optgroup>`);
    showModal({ title: "Place in rack", size: "sm", body: `
        <form id="pl-form" class="form-stack" novalidate>
            <div class="field"><label for="pl-asset">Asset or drawer</label><select id="pl-asset">${un.map(e => `<option value="${esc(e.key)}" ${e.key === ekey ? "selected" : ""}>${esc(lab(e))}</option>`).join("")}</select></div>
            <div class="field"><label for="pl-pos">Position</label><select id="pl-pos">${posOpts.join("")}</select></div>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Place</button></div>
        </form>`,
        onMount(root) {
            const pos = root.querySelector("#pl-pos"), pick = root.querySelector("#pl-asset"), grp = root.querySelector("#pl-dr");
            if (!afterKey) pos.value = String(placed.length);   // default: bottom
            // Drawers hold loose assets only, not other drawers.
            const syncDr = () => { if (!grp) return; const dr = pick.value.startsWith("D:"); grp.disabled = dr; if (dr && pos.value.startsWith("in:")) pos.value = String(placed.length); };
            pick.addEventListener("change", syncDr); syncDr();
            root.querySelector("#pl-form").addEventListener("submit", e => {
                e.preventDefault();
                const key = root.querySelector("#pl-asset").value;
                if (pos.value.startsWith("in:")) {
                    const ent = un.find(x => x.key === key);
                    closeDynModal();
                    if (ent && !ent.name) setDrawer(ent.items, pos.value.slice(3));
                    return;
                }
                const idx = Number(pos.value);
                closeDynModal();
                rackMoveEnt(space, loc, key, idx);   // "after N" means index N (0 = top)
            });
        } });
}
// Move the ticked assets into a drawer (or out of it). A normal edit of the Drawer field, so it needs the right to edit that column.
function openDrawerModal() {
    const picked = inventory.filter(a => rackSel.has(a.id));
    if (!picked.length) return;
    const names = [...new Set(inventory.filter(a => picked.some(p => locOf(p).join("|") === locOf(a).join("|")) && drawerOf(a)).map(drawerOf))].sort(byNum);
    showModal({ title: `Move ${plural(picked.length, "item")} to a drawer`, size: "sm", body: `
        <form id="dr-form" class="form-stack" novalidate>
            <div class="field"><label for="dr-name">Drawer name</label><input type="text" id="dr-name" list="dr-names" maxlength="60" autocomplete="off" placeholder="e.g. Drawer 1">
                <datalist id="dr-names">${names.map(n => `<option value="${esc(n)}">`).join("")}</datalist></div>
            <p class="muted small">Items with the same drawer name (in the same rack) show as one drawer in the rack picture.</p>
            <p id="dr-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Move</button></div>
        </form>`,
        onMount(root) {
            root.querySelector("#dr-form").addEventListener("submit", e => {
                e.preventDefault();
                const name = root.querySelector("#dr-name").value.trim();
                if (!name) { const er = root.querySelector("#dr-error"); er.textContent = "Type a drawer name."; er.classList.remove("hidden"); return; }
                closeDynModal(); setDrawer(picked, name);
            });
        } });
}
async function setDrawer(list, name) {
    const ops = list.filter(a => drawerOf(a) !== name).map(a => ({ op: "update", col: "inventory", id: a.id, data: { drawer: name, ...meta() } }));
    if (!ops.length) return;
    try { await commitOps(ops); rackSel.clear(); toast(name ? `${plural(ops.length, "item")} moved to ${name}` : `${plural(ops.length, "item")} taken out of their drawer`); renderRack(); }
    catch (er) { toast(friendlyError(er), "err"); }
}
document.addEventListener("click", e => {
    const v = e.target.closest("[data-rackview]");
    if (v) {
        rackPicture = v.dataset.rackview === "pic";
        return renderRack();
    }
    const dt = e.target.closest("[data-drawer-toggle]");
    if (dt) { const k = dt.dataset.drawerToggle; drawerOpen.has(k) ? drawerOpen.delete(k) : drawerOpen.add(k); redrawLoc("rack", dt); return; }
    const b = e.target.closest("[data-rackact]");
    if (!b) return;
    const act = b.dataset.rackact, pic = b.closest(".rack-pic"), space = pic && pic.dataset.space, loc = pic && pic.dataset.loc, ek = b.dataset.ek;
    // The selection bar follows the Drawer column right (canDrawer), not the arrange right, so its buttons do too.
    if (["todrawer", "outdrawer", "selclear"].includes(act)) {
        if (!canDrawer()) return;
        if (act === "todrawer") return openDrawerModal();
        if (act === "outdrawer") return setDrawer(inventory.filter(a => rackSel.has(a.id)), "");
        rackSel.clear(); document.querySelectorAll(".rack-sel").forEach(c => { c.checked = false; }); return refreshSelBars();
    }
    if (!arrangeOn() || !pic) return;
    if (act === "number") { applyRackOrder([...placedEnts(space, loc), ...unplacedEnts(space, loc)]); return; }
    const idx = placedEnts(space, loc).findIndex(x => x.key === ek);
    if (act === "up" && idx > 0) rackMoveEnt(space, loc, ek, idx - 1);
    else if (act === "down") rackMoveEnt(space, loc, ek, idx + 1);
    else if (act === "remove") rackMoveEnt(space, loc, ek, -1);
    else if (act === "place") openPlaceModal(space, loc, ek, null);
    else if (act === "below") openPlaceModal(space, loc, null, ek);
});
// Typing a number in the Pos column moves the asset (or its drawer) there; blank / 0 takes it out. Ticking a row selects it.
document.addEventListener("change", e => {
    const all = e.target.closest && e.target.closest(".rack-sel-all");
    if (all) {
        const box = all.closest("table, .rack-unplaced");
        if (box) box.querySelectorAll(".rack-sel").forEach(c => { c.checked = all.checked; all.checked ? rackSel.add(c.dataset.rackSel) : rackSel.delete(c.dataset.rackSel); });
        refreshSelBars();
        return;
    }
    const sel = e.target.closest && e.target.closest("[data-rack-sel]");
    if (sel) { sel.checked ? rackSel.add(sel.dataset.rackSel) : rackSel.delete(sel.dataset.rackSel); refreshSelBars(); return; }
    const i = e.target.closest && e.target.closest("[data-rack-pos]");
    if (!i || !arrangeOn()) return;
    const a = inventory.find(x => x.id === i.dataset.rackPos);
    if (!a) return;
    const n = parseInt(i.value, 10), [space, loc] = locOf(a);
    rackMoveEnt(space, loc, entKey(a), n > 0 ? n - 1 : -1);
});
// Drag and drop (laptop / mouse only): drop on a rack row to insert before or after it; drop on Unplaced to take out.
let dragEk = null, dragPic = null;
const dropSide = (el, ev) => { const r = el.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 ? "before" : "after"; };
const clearOver = () => document.querySelectorAll(".rack-u.over-before,.rack-u.over-after,.rack-unplaced.over").forEach(x => x.classList.remove("over-before", "over-after", "over"));
document.addEventListener("dragstart", e => { const r = e.target.closest && e.target.closest(".rack-u[draggable]"); if (!r || !arrangeOn()) return; dragEk = r.dataset.ek; dragPic = r.closest(".rack-pic"); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", dragEk); } catch (_) {} });
document.addEventListener("dragend", () => { dragEk = null; dragPic = null; clearOver(); });
document.addEventListener("dragover", e => {
    if (!dragEk) return;
    const row = e.target.closest(".rack-u:not(.is-un)"), zone = e.target.closest(".rack-unplaced");
    if ((!row && !zone) || (row || zone).closest(".rack-pic") !== dragPic) return;
    e.preventDefault(); clearOver();
    if (row) row.classList.add("over-" + dropSide(row, e)); else zone.classList.add("over");
});
document.addEventListener("drop", e => {
    if (!dragEk) return;
    const row = e.target.closest(".rack-u:not(.is-un)"), zone = e.target.closest(".rack-unplaced");
    if (!(row || zone)) return;
    const pic = (row || zone).closest(".rack-pic");
    if (pic !== dragPic) { dragEk = null; clearOver(); return toast("That one is stored in a different location."); }
    e.preventDefault();
    const key = dragEk, side = row ? dropSide(row, e) : "", space = pic.dataset.space, loc = pic.dataset.loc;
    dragEk = null; dragPic = null; clearOver();
    if (zone && !row) return rackMoveEnt(space, loc, key, -1);
    if (row.dataset.ek === key) return;
    const order = placedEnts(space, loc).filter(x => x.key !== key);
    const ti = order.findIndex(x => x.key === row.dataset.ek);
    rackMoveEnt(space, loc, key, side === "before" ? ti : ti + 1);
});

// v5.14: a long category splits into one sub-group per model (e.g. Wireless -> Shure ADX 2, Sennheiser EW-DX SKM-S), each opened on its own.
const SUB_MIN = 8;
const subKeyOf = a => `${dv(a.brand) === "Generic" ? "" : dv(a.brand)} ${dv(a.model)}`.trim() || "No model";
function subsOf(list) {
    if (list.length <= SUB_MIN) return null;
    const m = new Map();
    list.forEach(a => { const k = subKeyOf(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); });
    return m.size >= 2 ? m : null;
}
function tableHtml(ctx, mode, key, list) {
    const all = showAllCats[mode].has(key);
    return `<div class="table-scroll"><table class="asset-table leaf-table ${ctx.inline ? "inline-on" : ""}">
        <thead>${ctx.headRow}</thead><tbody>${(all ? list : list.slice(0, CAT_ROWS)).map(ctx.leafRow).join("")}</tbody></table></div>
        ${list.length > CAT_ROWS && !all ? `<div class="cat-more"><button type="button" class="btn btn-sm" data-cat-all="${esc(key)}">Show all ${list.length.toLocaleString()}</button> <span class="muted small">Showing the first ${CAT_ROWS}</span></div>` : ""}`;
}
function subsHtml(ctx, mode, cKey, list) {
    const { isCheck, searching } = ctx;
    const subs = subsOf(list);
    const doneOf = l => isCheck ? l.filter(a => isChecked(a.id)).length : 0;
    return [...subs.keys()].sort((x, y) => byNum(x, y)).map(name => {
        const items = subs.get(name);
        const sKey = `S|${cKey.slice(2)}|${name}`;
        const sOpen = searching || nodeOpen(mode, sKey, false);
        const cc = {};
        items.forEach(a => { cc[a.condition] = (cc[a.condition] || 0) + units(a); });
        const desc = dv((items.find(a => dv(a.description)) || {}).description);
        const rows = sOpen ? items.map(a => [assetLabel(a), a]).sort((x, y) => byNum(x[0], y[0])).map(x => x[1]) : items;
        return `<div class="rack-sub">
            <button type="button" class="rack-sub-head" data-node="${esc(sKey)}" aria-expanded="${sOpen}">
                <span class="chev ${sOpen ? "open" : ""}">▶</span><b>${esc(name)}</b> <span class="count">(${items.reduce((n, a) => n + units(a), 0)})</span>
                ${desc ? `<span class="sub-desc">${esc(desc)}</span>` : ""}
                <span class="pills">${isCheck ? progressHtml(doneOf(items), items.length) : Object.entries(cc).map(([k, v]) => `<span class="pill ${condClass(k)}">${v} ${esc(COND_SHORT[k] || k)}</span>`).join("")}</span>
            </button>
            ${sOpen ? `<div class="rack-sub-body">${tableHtml(ctx, mode, sKey, rows)}</div>` : ""}
        </div>`;
    }).join("");
}

// Redraw just the location an open/close or "Show all" happened in.
function redrawLoc(mode, el) {
    const box = el.closest(".rack-loc"), ctx = treeCtx[mode];
    const locs = ctx && box && ctx.tree.get(box.dataset.space);
    if (!locs || !locs.has(box.dataset.loc)) return renderTree(mode);
    const at = [box.dataset.space, box.dataset.loc];
    box.outerHTML = locHtml(ctx, ...at);
    condWatch($(`${ctx.mode}-container`));
}

function renderRack() {
    document.querySelectorAll("#rack-view [data-rackview]").forEach(b => { const on = (b.dataset.rackview === "pic") === rackPicture; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    renderTree("rack");
}

document.addEventListener("click", e => {
    const more = e.target.closest("[data-cat-all]");
    if (more) {
        const mode = more.closest("#check-container") ? "check" : "rack";
        showAllCats[mode].add(more.dataset.catAll);
        redrawLoc(mode, more);
        return;
    }
    const node = e.target.closest("[data-node]");
    if (!node) return;
    const mode = node.closest("#check-container") ? "check" : node.closest("#rack-container") ? "rack" : null;
    if (!mode) return;
    rackState[mode].set(node.dataset.node, node.getAttribute("aria-expanded") !== "true");
    redrawLoc(mode, node);
});

// =====================================================================
// Inventory Check: rounds per venue
// =====================================================================
const tickId = assetId => { const r = curRound(); return r ? `${r.id}_${assetId}` : `none_${assetId}`; };
// A round's ticks are saved in a few shared records, checkTicks/{roundId}_{n} (about 200 assets each),
// so opening Inventory Check reads one record per 200 assets instead of one per tick.
// The number of records is fixed when the round starts (audit.shards).
// v7.3.5: assets that lie together share a record (same place, category and model, by about 50 numbers), so ticks made one after another along a shelf go
// into one save instead of one each. The same asset may end up in two records (it was moved, or an older app ticked it): the newer tick counts (tickMap).
const tickHome = a => [a.itemSpace, a.itemLocation, a.category, a.model, Math.floor((parseInt((/(\d+)\D*$/.exec(dv(a.internalAssetNo)) || [])[1], 10) || 0) / 50)].join("|");
const TICKS_PER_RECORD = 200;
const tickRecords = n => Math.max(1, Math.ceil(n / TICKS_PER_RECORD));
function tickShard(assetId, n) {
    const a = assetById(assetId);
    let h = 0;
    for (const ch of a ? tickHome(a) : String(assetId)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return h % Math.max(1, n || 1);
}
function isChecked(id) { const c = checks[tickId(id)]; return !!(c && c.checked); }

function renderCheck() {
    syncTicks();      // the round on screen may have changed (started, finished, chosen): follow its ticks
    document.querySelectorAll("[data-check-tab]").forEach(b => b.classList.toggle("active", b.dataset.checkTab === checkTab));
    $("check-current").classList.toggle("hidden", checkTab !== "current");
    $("check-history").classList.toggle("hidden", checkTab !== "history");
    if (checkTab === "history") return renderCheckHistory();
    renderRoundPicker(); renderRoundBanner(); renderReview(); renderTree("check"); paintCheckGo();
    $("check-filters").classList.toggle("hidden", !curRound());
}

document.addEventListener("click", e => {
    const t = e.target.closest("[data-check-tab]");
    if (t) { checkTab = t.dataset.checkTab; renderCheck(); return; }
    const r = e.target.closest("[data-round]");
    if (r) { flushTicks(); selectedRound = r.dataset.round; syncTicks(); renderCheck(); }
});

// v7.2: only the round on screen is followed (shell.js syncTicks). The other rounds' buttons show their progress as last
// seen here, or none until they are opened.
const roundSeen = new Map();   // round id -> records verified when last on screen

function renderRoundPicker() {
    const el = $("check-rounds");
    const open = openRounds();
    const cur = curRound();
    if (!open.length) {
        el.innerHTML = `<div class="empty-state">No check round is running.${can("check", "roundStart") ? ` Use <b>Start new round</b> and pick a venue or an item to check.` : " Ask an Admin / Co-Admin to start one for your venue."}</div>`;
        return;
    }
    el.innerHTML = `<span class="muted small">Open rounds</span>` + open.map(r => {
        const scope = roundScope(r);
        const here = ticksReady(r.id);
        if (here) roundSeen.set(r.id, scope.filter(a => checks[`${r.id}_${a.id}`] && checks[`${r.id}_${a.id}`].checked).length);
        const done = roundSeen.get(r.id);
        return `<button type="button" class="round-chip ${cur && cur.id === r.id ? "active" : ""}" data-round="${esc(r.id)}">
            <b>${esc(r.venue)}</b><span>${esc(r.name)}</span>${stockNotReady() || done === undefined ? "" : `<span${here ? "" : ` title="As last seen on this device"`}>${progressHtml(done, scope.length)}</span>`}</button>`;
    }).join("");
}

function renderRoundBanner() {
    const el = $("check-round");
    const r = curRound();
    el.classList.toggle("hidden", !r);
    if (!r) { el.innerHTML = ""; return; }
    const head = `<div class="stat"><span>${r.scopeType === "item" ? "Item" : "Venue"}</span><span class="round-name">${esc(r.venue)} · ${esc(r.name)}</span>
            <span>Started ${fmtDateTime(r.startedAt)} by ${esc(r.startedByName || r.startedBy)}</span></div>`;
    // P6: no counts from an empty list while the stock is loading (and no Finish button: a finish would save 0 of 0)
    if (stockNotReady()) { el.innerHTML = head + `<div class="stat"><span class="muted">${invError ? "Stock list not loaded" : "Loading stock…"}</span></div>`; return; }
    if (!ticksReady(r.id)) { el.innerHTML = head + `<div class="stat"><span class="muted">Loading ticks…</span></div>`; return; }   // v7.2: no counts before this round's ticks are here
    const scope = roundScope(r);
    const done = scope.filter(x => isChecked(x.id)).length;
    const pending = discrepancies.filter(d => d.status === "pending" && scope.some(a => a.id === d.assetId)).length;
    el.innerHTML = `
        ${head}
        <div class="stat"><b>${done} / ${scope.length}</b><span>records verified</span></div>
        ${progressHtml(done, scope.length)}
        <div class="stat"><b>${scope.length - done}</b><span>still to check</span></div>
        <div class="stat"><b>${pending}</b><span>discrepancies pending</span></div>
        ${can("check", "roundFinish") ? `<button type="button" class="btn btn-ok btn-sm" data-do="finishRound" ${seesAllStock() ? "" : `disabled title="${esc(allStockOnly())}"`}>Finish round</button>` : ""}`;
}

async function toggleCheck(id, on) {
    const r = curRound();
    if (!tabOn("check") || !r) return;
    if (roundClosing(r)) { toast(`${r.closingBy || "Someone"} is finishing this round, so no more ticks.`, "err"); return paintTicks([id]); }
    // v7.2: the tick shows at once and is saved with the others made in the same moment (flushTicks).
    const key = `${r.id}_${id}`, t = { checked: !!on, at: nowIso(), by: myEmail(), byName: myName(), byUid: authUser.uid };
    tickWaiting.set(key, { r: { id: r.id, shards: r.shards }, id, t });
    checks[key] = { roundId: r.id, assetId: id, ...t };
    paintTicks([id]);
    clearTimeout(tickTimer);
    if (!tickFirst) tickFirst = Date.now();
    tickTimer = setTimeout(flushTicks, Math.max(0, Math.min(TICK_WAIT, tickFirst + TICK_MAX_WAIT - Date.now())));
}
// v7.3.5: Finish first marks the round as closing. Every open page then sends the ticks it still holds at once and takes no new ones, and the results are
// worked out a few seconds later. A mark older than 2 minutes is a Finish that was cut off: the round goes on.
const CLOSING_MS = 120000;
let CLOSING_WAIT = 4000;
const roundClosing = r => { const t = r && r.closing ? nowMs() - Date.parse(r.closing) : -1; return t >= -60000 && t < CLOSING_MS && !!r.closing; };
let closingSeen = "";
function followClosing() {                       // called when the open rounds change (shell.js)
    const r = curRound();
    if (r && roundClosing(r) && closingSeen !== r.id + r.closing) { closingSeen = r.id + r.closing; if (tickWaiting.size) flushTicks(); if (currentView === "check") renderCheck(); setTimeout(() => { if (currentView === "check") renderCheck(); }, CLOSING_MS + 1000); }
}
// v7.2: ticks made within a moment of each other are saved together: one write per tick record (about 200 assets) instead
// of one per tick, so everyone else on the page gets one update instead of ten. Each write is a merge that touches only the
// ticks it names, so people ticking the same record at once don't clash. The database rules before v7.3 accept one tick per
// write: a refused group is saved tick by tick, as before.
const TICK_WAIT = 700, TICK_MAX_WAIT = 2500, TICK_GROUP = 6;     // the rules take up to 10; 6 stays well inside their work limit per save
const TICK_SLOW = 6000;
const tickWaiting = new Map();   // `${roundId}_${assetId}` -> a tick not saved yet
const tickSaving = new Map();    // ... being saved now
const ticksUnsaved = () => new Set([...tickWaiting.keys(), ...tickSaving.keys()]).size;
let tickTimer = 0, tickFirst = 0, tickRefused = 0, tickBusy = Promise.resolve(null);
const tickOp = (r, shard, list) => ({ op: "merge", col: "checkTicks", id: `${r.id}_${shard}`, data: { roundId: r.id, shard, last: list[list.length - 1].id,
    ...(list.length > 1 ? { many: list.map(x => x.id) } : {}), ticks: Object.fromEntries(list.map(x => [x.id, x.t])) } });
// A tick that came after the round was finished is named, so it can be told to whoever finished it.
function lateTicks(err, list) {
    const over = list.filter(([, x]) => !openRounds().some(r => r.id === x.r.id));
    if (!(err && err.code === "permission-denied" && over.length)) return friendlyError(err);
    const names = over.map(([, x]) => assetLabel(assetById(x.id) || { id: x.id })).slice(0, 6);
    return `The round was finished before ${plural(over.length, "tick")} of yours arrived: ${names.join(", ")}${over.length > 6 ? ` and ${over.length - 6} more` : ""}. Tell whoever finished it.`;
}
function flushTicks() {
    clearTimeout(tickTimer); tickTimer = 0; tickFirst = 0;
    const list = [...tickWaiting.entries()];
    if (!list.length) return tickBusy;                 // (still saving the ones before: the same answer)
    tickWaiting.clear();
    list.forEach(([k, x]) => tickSaving.set(k, x));
    const shards = new Map();
    list.forEach(([, x]) => { const n = tickShard(x.id, x.r.shards), k = `${x.r.id}_${n}`; if (!shards.has(k)) shards.set(k, { r: x.r, n, list: [] }); shards.get(k).list.push(x); });
    const save = async (r, n, part) => {
        if (part.length > 1 && tickRefused < 2) {
            try { await store.commit([tickOp(r, n, part)]); return; }
            catch (err) { if (!err || err.code !== "permission-denied") throw err; tickRefused++; }
        }
        for (const x of part) {
            try { await store.commit([tickOp(r, n, [x])]); }
            catch (err) {
                // renamed by an Admin while this tick waited for a signal: the database takes only the current name, so it is sent once more with that
                if (!err || err.code !== "permission-denied" || x.t.byName === myName()) throw err;
                await store.commit([tickOp(r, n, [{ ...x, t: { ...x.t, by: myEmail(), byName: myName() } }])]);
            }
        }
    };
    const go = async () => {
        let failed = null;       // the answer: null when every tick was saved, else the reason
        // without a signal the save doesn't fail, it waits, and only as long as this page stays open: say so once
        const slow = setTimeout(() => toast(`No answer from the database yet: ${plural(ticksUnsaved(), "tick")} ${ticksUnsaved() === 1 ? "is" : "are"} not saved. Keep this page open; they are sent as soon as the signal is back.`, "err", 15000), TICK_SLOW);
        for (const g of shards.values()) for (let i = 0; i < g.list.length; i += TICK_GROUP) {
            try { await save(g.r, g.n, g.list.slice(i, i + TICK_GROUP)); } catch (err) { failed = err; }
        }
        clearTimeout(slow);
        list.forEach(([k, x]) => { if (tickSaving.get(k) === x) tickSaving.delete(k); });
        if (failed) { toast(lateTicks(failed, list), "err", 12000); if (typeof reloadTicks === "function") reloadTicks(); }   // show what is really stored
        return failed;
    };
    // one after another, so an untick can never be overtaken by the tick before it
    return tickBusy = tickBusy.then(go);
}
document.addEventListener("visibilitychange", () => { if (document.hidden) flushTicks(); });
if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("pagehide", () => flushTicks());
    window.addEventListener("beforeunload", e => { if (tickSaving.size) { e.preventDefault(); e.returnValue = ""; } });      // (still waiting for a signal: closing now loses them)
}

// v7.2: ticks that came in (own or others'): only those rows and the progress bars around them are redrawn.
const PAINT_MAX = 60;
function paintTicks(ids) {
    const ctx = treeCtx.check, host = $("check-container");
    if (currentView !== "check" || checkTab !== "current" || !host) return;
    if (!ctx || !curRound() || ids.length > PAINT_MAX || $("check-unchecked").checked || !host.querySelector(".rack-loc")) return renderCheck();
    const want = new Set(ids), locs = new Map();
    inventory.forEach(a => {
        if (!want.has(a.id)) return;
        const s = dv(a.itemSpace) || UNASSIGNED, l = dv(a.itemLocation) || UNASSIGNED;
        locs.set(JSON.stringify([s, l]), [s, l]);
    });
    host.querySelectorAll(".check-box").forEach(box => {
        if (!want.has(box.dataset.id)) return;
        const t = checks[tickId(box.dataset.id)], done = !!(t && t.checked), tr = box.closest("tr"), by = tr.querySelector(".check-by");
        box.checked = done;
        tr.classList.toggle("is-checked", done);
        if (by) by.textContent = done ? `✓ ${t.byName || t.by} · ${fmtDateTime(t.at)}` : "";
    });
    const bar = (el, list) => { const p = el && el.querySelector(".progress"); if (p) p.outerHTML = progressHtml(list.filter(a => isChecked(a.id)).length, list.length); };
    host.querySelectorAll(".rack-loc").forEach(box => {
        const s = box.dataset.space, l = box.dataset.loc;
        if (!locs.has(JSON.stringify([s, l]))) return;
        const cats = ctx.tree.has(s) && ctx.tree.get(s).get(l);
        if (!cats) return;
        bar(box.querySelector(".rack-loc-head"), [...cats.values()].flat());
        box.querySelectorAll(".rack-cat-head").forEach(h => {
            const cat = [...cats.keys()].find(c => h.dataset.node === `C|${s}|${l}|${c}`);
            if (cat === undefined) return;
            bar(h, cats.get(cat));
            const subs = subsOf(cats.get(cat));
            if (subs) h.parentElement.querySelectorAll(".rack-sub-head").forEach(sh => {
                const k = [...subs.keys()].find(n => sh.dataset.node === `S|${s}|${l}|${cat}|${n}`);
                if (k !== undefined) bar(sh, subs.get(k));
            });
        });
        const sec = box.closest(".rack-space");
        if (sec) bar(sec.querySelector(".rack-space-head"), [...ctx.tree.get(s).values()].flatMap(m => [...m.values()].flat()));
    });
    renderRoundPicker(); renderRoundBanner();
}

// v7.3.2 (B9): someone who only sees some categories would start and finish a round over those alone, and History would keep just that.
const allStockOnly = () => seesAllStock() ? "" : "Only people who see every category can start or finish a check round, or the results would leave out the rest. Ask an Admin.";
// The assets a round began with (Codex 20), kept in the round as one line of text: moves during the count are then told apart from
// things that weren't found. A round over more than SCOPE_MAX assets (its list would not fit in one record) can't be started: split it by item.
const SCOPE_MAX = 25000, SCOPE_BYTES = 700000;
function startCheckRound() {
    if (!can("check", "roundStart")) return;
    if (allStockOnly()) return toast(allStockOnly(), "err", 8000);
    const spaces = allSpaces();
    const openBy = new Map(openRounds().map(r => [r.venue, r])), had = new Set(openRounds().map(r => r.id));
    const count = s => inventory.filter(a => inVenue(a, s)).length;
    const cats = uniq(inventory.filter(a => !RETIRED.includes(a.condition)).map(a => a.category).filter(Boolean)).sort((x, y) => byNum(x, y));
    const itemCount = (c, m) => inventory.filter(a => inItemScope(a, c, m)).length;
    const month = new Date().toLocaleDateString("en-GB", { timeZone: SG, month: "long", year: "numeric" });
    showModal({
        title: "Start a new check round", size: "sm", body: `
        <form id="nr-form" class="form-stack" novalidate>
            <div class="field"><label>Check by</label>
                <label class="radio-row"><input type="radio" name="nr-by" value="venue" checked> A venue (Item Space) - everything stored there</label>
                <label class="radio-row"><input type="radio" name="nr-by" value="item"> An item - a category or one model, wherever it is stored</label></div>
            <div class="field nr-item hidden"><label for="nr-cat">Category *</label>
                <select id="nr-cat"><option value="">Choose a category…</option>${cats.map(c => `<option value="${esc(c)}">${esc(c)} - ${plural(itemCount(c, ""), "record")}</option>`).join("")}</select></div>
            <div class="field nr-item hidden"><label for="nr-model">Model <span class="hint">optional - leave on All to check the whole category</span></label>
                <select id="nr-model"><option value="">All models</option></select></div>
            <div class="field nr-venue"><label for="nr-venue">Venue (Item Space) *</label>
                <select id="nr-venue"><option value="">Choose a venue…</option>${spaces.map(s => `<option value="${esc(s)}">${esc(s)} - ${plural(count(s), "record")}${openBy.has(s) ? " (round open)" : ""}</option>`).join("")}</select></div>
            <div class="field"><label for="nr-name">Round name *</label><input type="text" id="nr-name" value="${esc(month)} stock take"></div>
            <p class="muted small" id="nr-note" style="margin:0">Only assets in this venue are counted. Other venues can run their own rounds at the same time.</p>
            <p id="nr-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Start round</button></div>
        </form>`,
        onMount(root) {
            const venue = root.querySelector("#nr-venue"), cat = root.querySelector("#nr-cat"), model = root.querySelector("#nr-model");
            const byItem = () => root.querySelector("input[name=nr-by]:checked").value === "item";
            const note = () => {
                if (!byItem()) { venue.dispatchEvent(new Event("change")); return; }
                const label = itemRoundLabel(cat.value || "…", model.value), r = openBy.get(label);
                root.querySelector("#nr-note").innerHTML = r ? `<b>${esc(label)}</b> already has “${esc(r.name)}” open. Starting a new round finishes that one first and saves it to History.`
                    : "Counts that item in every venue where it is stored. A venue round and an item round can run at the same time.";
            };
            root.querySelectorAll("input[name=nr-by]").forEach(i => i.addEventListener("change", () => {
                root.querySelectorAll(".nr-item").forEach(el => el.classList.toggle("hidden", !byItem()));
                root.querySelector(".nr-venue").classList.toggle("hidden", byItem());
                note();
            }));
            cat.addEventListener("change", () => {
                const models = uniq(inventory.filter(a => inItemScope(a, cat.value, "")).map(subKeyOf)).sort((x, y) => byNum(x, y));
                model.innerHTML = `<option value="">All models</option>` + models.map(m => `<option value="${esc(m)}">${esc(m)} - ${plural(itemCount(cat.value, m), "record")}</option>`).join("");
                note();
            });
            model.addEventListener("change", note);
            venue.addEventListener("change", () => {
                const r = openBy.get(venue.value);
                root.querySelector("#nr-note").innerHTML = r ? `<b>${esc(venue.value)}</b> already has “${esc(r.name)}” open. Starting a new round finishes that one first and saves it to History.`
                    : "Only assets in this venue are counted. Other venues can run their own rounds at the same time.";
            });
            onSubmit(root.querySelector("#nr-form"), async e => {
                e.preventDefault();
                const err = m => { const p = root.querySelector("#nr-error"); p.textContent = m; p.classList.remove("hidden"); };
                const item = byItem();
                const v = item ? (cat.value ? itemRoundLabel(cat.value, model.value) : "") : venue.value, name = root.querySelector("#nr-name").value.trim();
                if (!v) return err(item ? "Choose the category to check." : "Choose the venue to check.");
                if (!name) return err("Give the round a name.");
                if (stockNotReady()) return err(stockNotReady());   // P6: the round's size and the one it replaces come from the stock list
                const mine = inventory.filter(a => item ? inItemScope(a, cat.value, model.value) : inVenue(a, v)), total = mine.length;
                const scopeIds = mine.map(a => a.id).join(",");
                if (total > SCOPE_MAX || scopeIds.length > SCOPE_BYTES) return err(`That is ${total.toLocaleString()} records, too many for one round. Split it: check by item, or one venue at a time.`);
                // someone may have started one while this window was open (this person's own, after a lost answer, is recognised by the save itself)
                const prev = openBy.get(v), still = prev && openRounds().some(r => r.id === prev.id), now = openRounds().find(r => r.venue === v && !had.has(r.id));
                if (now && !(now.startedBy === myEmail() && now.name === name)) return err(`${now.startedByName || now.startedBy || "Someone"} has just started “${now.name}” for ${v}. Close this window and use that round.`);
                if (still && !can("check", "roundFinish")) return err(`“${prev.name}” is still open for ${v}, and only someone who may finish rounds can replace it. Ask them to finish it first.`);
                try {
                    const id = store.newId("audits"), start = [
                        { op: "set", col: "audits", id, data: { name, venue: v, ...(item ? { scopeType: "item", category: cat.value, model: model.value } : {}), status: "open", shards: tickRecords(total), ...(total ? { scopeIds } : {}), startedBy: myEmail(), startedByName: myName(), startedAt: nowIso() } },
                        makeLog("Check round started", { label: `${v} · ${name}` }, [], `${plural(total, "record")} to check`)
                    ];
                    // the old round closes and the new one opens in one save, so a venue is never left without its round
                    if (!still || !(await finishRound(prev, true, start))) await commitOps(start);
                    selectedRound = id;
                    checkTab = "current";
                    closeDynModal();
                    if (currentView === "check") renderCheck();
                    toast(`Round started for ${v}`);
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
}

// ---------- A finished round's item lines (B5) ----------
// One record holds at most 1 MiB, about 4,000 lines. A round whose lines fit (ROUND_LINES.inlineMax of JSON) keeps them
// inside its own record as before (summary.items). A bigger one keeps them in part records beside it:
// auditLines/{roundId}_{n} = { roundId, part, items }, and the round keeps the totals plus summary.parts.
// Parts are cut by size, not by count (labels and locations vary). roundLines reads both kinds, a round once per session.
const ROUND_LINES = { inlineMax: 600000, partBytes: 600000, oldMax: 1000000 };   // bytes of JSON; well under 1 MiB (Firestore adds a little per field). oldMax: what may still fit the v6.7 way
const jsonBytes = v => new TextEncoder().encode(JSON.stringify(v)).length;
const roundLinesRead = new Map();  // round id -> Promise of its lines
function splitLines(items) {
    const parts = [[]];
    let size = 0;
    items.forEach(i => {
        const b = jsonBytes(i) + 1;
        if (size + b > ROUND_LINES.partBytes && parts[parts.length - 1].length) { parts.push([]); size = 0; }
        parts[parts.length - 1].push(i);
        size += b;
    });
    return parts;
}
const linePartIds = r => Array.from({ length: Math.max(0, Math.floor(+((r && r.summary && r.summary.parts) || 0))) }, (_, n) => `${r.id}_${n}`);
async function roundLines(r) {
    const s = (r && r.summary) || {};
    if (Array.isArray(s.items)) return s.items.slice();          // lines inside the round (every round before v6.8, and small ones)
    const ids = linePartIds(r);
    if (!ids.length) return [];
    if (!roundLinesRead.has(r.id)) {
        const p = Promise.all(ids.map(id => store.getDoc("auditLines", id))).then(docs => {
            if (docs.some(d => !d)) throw new Error("Part of this round's list could not be found.");
            return [].concat(...docs.map(d => d.items || []));
        });
        roundLinesRead.set(r.id, p);
        p.catch(() => roundLinesRead.delete(r.id));            // try again next time
    }
    return (await roundLinesRead.get(r.id)).slice();
}

// What a round comes to with these ticks: { items (counted), done, moved (began in the round, somewhere else or retired now, not ticked),
// arrived (came in after it started, not ticked: a number) }.
function roundResult(r, ticks) {
    const now = roundScope(r), here = new Set(now.map(a => a.id));
    const began = r.scopeIds ? new Set(r.scopeIds.split(",")) : null;
    const tick = a => { const t = ticks[`${r.id}_${a.id}`]; return t && t.checked ? t : null; };
    const line = (a, extra) => { const t = tick(a); return { id: a.id, label: assetLabel(a), model: equipName(a), category: a.category || "", location: dv(a.itemLocation), condition: a.condition,
        qty: units(a), checked: !!t, by: t ? (t.byName || t.by) : "", at: t ? t.at : "", ...(extra || {}) }; };
    const order = (x, y) => byNum(x.location, y.location) || byNum(x.label, y.label);
    const gone = began ? inventory.filter(a => began.has(a.id) && !here.has(a.id)) : [];
    const items = [...now.filter(a => !began || began.has(a.id) || tick(a)), ...gone.filter(tick)].map(a => line(a)).sort(order);
    return { items, done: items.filter(i => i.checked).length, arrived: began ? now.filter(a => !began.has(a.id) && !tick(a)).length : 0,
        moved: gone.filter(a => !tick(a)).map(a => line(a, { moved: RETIRED.includes(a.condition) ? a.condition : `now in ${dv(a.itemSpace) || UNASSIGNED}` })).sort(order) };
}
// Freeze the round's results into its audit record (History), then clear its ticks.
// also = more to write in the very same save (the round that takes its place). Answers true when that save went through.
async function finishRound(round, silent, also) {
    const r = round || curRound();
    if (!r || !can("check", "roundFinish")) return;
    // P6: before the stock list has loaded (or when it failed to load) the round's scope is empty: a finish would freeze
    // it as 0 of 0 and delete every tick.
    const wait = stockNotReady();
    if (wait) { if (silent) throw new Error(wait); toast(wait, "err"); return; }
    if (allStockOnly()) { if (silent) throw new Error(allStockOnly()); toast(allStockOnly(), "err", 8000); return; }
    // v7.2: waiting ticks are saved first, and a round that isn't the one on screen has its ticks read now.
    let ticks = checks;
    try {
        const bad = await flushTicks();
        if (bad) throw bad;                  // Codex 21: a tick that couldn't be saved must not end up as "not found"
        if (!ticksReady(r.id)) ticks = tickMap(await store.getAll("checkTicks", { where: [["roundId", "==", r.id]] }));
    } catch (er) { const m = `Some ticks couldn't be saved or loaded, so nothing was finished: ${friendlyError(er)}`; if (silent) throw new Error(m); toast(m, "err"); return; }
    if (ticks === checks) ticks = { ...checks };
    const seen = roundResult(r, ticks), left = seen.items.length - seen.done;
    if (!silent && !(await uiConfirm({ title: `Finish “${r.name}” for ${r.venue}?`, confirmText: "Finish & save to History",
        message: `${seen.done} of ${seen.items.length} records verified. ${left ? `${left} will be recorded as not found.` : "Everything was found."}${seen.moved.length ? `\n${plural(seen.moved.length, "record")} moved away or retired during the check, listed on their own, not as not found.` : ""}${seen.arrived ? `\n${plural(seen.arrived, "record")} came in after the round started and ${seen.arrived === 1 ? "is" : "are"} not counted.` : ""}\nTicks made until you press Finish still count. The summary is saved to History and can be downloaded as a PDF.` }))) return;
    // Only pending reports stay live now, so count this round's reports (any status) with one read of just those.
    let roundDisc = discrepancies;
    try { roundDisc = await store.getAll("discrepancies", { where: [["at", ">=", String(r.startedAt)]] }); } catch (e) { /* not allowed to list them: use what's loaded */ }
    const disc = roundDisc.filter(d => d.roundId === r.id).length;       // v7.3.5: this round's own reports, not another round's on the same assets
    // B5: a round whose lines fit in its own record is finished as before (one record, readable by every app version).
    // A bigger one keeps the totals in the round and its lines in part records beside it, in the same batch (all or
    // nothing): those need the auditLines database rules (v6.8).
    // v7.3.5: everyone's pages hear that the round is closing, send what they still hold, and get a few seconds for it to arrive.
    if (!r.closing || !roundClosing(r)) try {
        if (!silent) toast("Collecting the last ticks…");
        await store.commitPlain([{ op: "read", reads: [["audits", r.id]], build: ([d]) => d && d.status === "open" ? [{ op: "update", col: "audits", id: r.id, data: { closing: nowIso(), closingBy: myName() } }] : [] }]);
        if (store.mode !== "demo") await new Promise(ok => setTimeout(ok, CLOSING_WAIT));
    } catch (er) { if (silent) throw er; toast(friendlyError(er), "err", 8000); return; }
    const reopen = () => store.commitPlain([{ op: "read", reads: [["audits", r.id]], build: ([d]) => d && d.status === "open" && d.closing ? [{ op: "update", col: "audits", id: r.id, data: { closing: "" } }] : [] }]).catch(() => { /* it opens by itself after 2 minutes */ });
    const closing = { status: "closed", closing: "", closedBy: myEmail(), closedByName: myName(), closedAt: nowIso(), updatedAt: nowIso(), updatedBy: myEmail() };
    const tail = [makeLog("Check round finished", { label: `${r.venue} · ${r.name}` }, [], `${seen.done}/${seen.items.length} verified${left ? `, ${left} not found` : ""}`), ...(also || [])];
    const tickIds = Array.from({ length: r.shards || 1 }, (_, n) => `${r.id}_${n}`);
    // Codex 21: the round and its ticks are read inside the save that closes it, so a tick that lands while this window is open is
    // counted, and one that comes later is refused, never lost in between. 1 read for the round and 1 per 200 assets.
    let inline = true, last = null;
    const finish = oldWay => ({ op: "read", reads: [["audits", r.id], ...tickIds.map(id => ["checkTicks", id])], build: ([round, ...docs]) => {
        if (!round || round.status !== "open") throw Object.assign(new Error("This round is not open any more."), { code: "permission-denied" });   // told apart below, as when the rules refuse it
        const { items, done, moved, arrived } = last = roundResult(r, tickMap(docs.filter(Boolean)));
        const summary = { total: items.length, checked: done, discrepancies: disc, ...(moved.length ? { moved: moved.length } : {}), ...(arrived ? { arrived } : {}) };
        const lines = items.concat(moved), size = jsonBytes(lines);
        inline = size <= ROUND_LINES.inlineMax; last.size = size;
        const parts = inline || oldWay ? [] : splitLines(lines), close = { ...closing, ...(round.scopeIds ? { scopeIds: "" } : {}) };
        return [{ op: "update", col: "audits", id: r.id, data: { ...close, summary: { ...summary, ...(parts.length ? { parts: parts.length } : { items: lines }) } } },
            ...parts.map((p, n) => ({ op: "set", col: "auditLines", id: `${r.id}_${n}`, data: { roundId: r.id, part: n, items: p } })),
            ...tickIds.map(id => ({ op: "delete", col: "checkTicks", id }))];
    } });
    const saved = () => { if (!silent) toast(`Round finished: ${last ? `${last.done} of ${last.items.length} verified, ` : ""}saved to History`); };
    try {
        try { await commitOps([finish(false), ...tail]); }
        catch (er) {
            if (!(er && er.code === "permission-denied")) throw er;
            // P5: refused also when someone else finished this round meanwhile (the rules only let an open round close):
            // read it once (this error path only) and say so, rather than blaming the rules.
            let now = null;
            try { now = await store.getDoc("audits", r.id); }
            catch (e) {
                // Without History access only open rounds can be read, so a refusal means it is closed; otherwise we can't tell
                now = e && e.code === "permission-denied" && can("check", "view") && !can("check", "history") ? { status: "closed" } : undefined;
            }
            if (now === null || (now && now.status !== "open")) {
                const by = now && (now.closedByName || now.closedBy);
                if (silent) return;                       // starting a new round: the old one is closed already, which is all it needs
                toast(now ? `“${r.name}” was already finished${by ? ` by ${by}` : " by someone else"}.${can("check", "history") ? " Its results are in History." : ""}`
                    : `“${r.name}” is no longer open (someone else finished or deleted it).`, "err", 10000);
                return;
            }
            // B5: the round is still open, so the database rules from before v6.8 refused the part records. Nothing was saved.
            // Lines that may still fit one record are saved the v6.7 way (one more try, this path only).
            if (!inline && last && last.size <= ROUND_LINES.oldMax) {
                try { await commitOps([finish(true), ...tail]); saved(); return true; }
                catch (e2) { /* too big for one record after all: say what to do */ }
            }
            if (!inline) throw new Error("This round is too big to save until the new database rules are published. Ask the Admin to publish them, then finish the round again. Nothing is lost: the ticks are kept.");
            throw er;
        }
        saved(); return true;
    } catch (er) { reopen(); if (silent) throw er; toast(friendlyError(er), "err", 10000); }
}

// ---------- History ----------
function renderCheckHistory() {
    const el = $("check-history");
    if (!can("check", "history")) { el.innerHTML = `<div class="empty-state">You don't have access to check history.</div>`; return; }
    if (!histState) { setTimeout(() => loadRoundHistory(false), 0); el.innerHTML = `<div class="empty-state">Loading check history…</div>`; return; }
    if (histState === "loading" && !roundHist.size) { el.innerHTML = `<div class="empty-state">Loading check history…</div>`; return; }
    if (histState === "error" && !roundHist.size) { el.innerHTML = `<div class="empty-state">Couldn't load check history. <button type="button" class="btn btn-sm" data-hist-retry>Try again</button></div>`; return; }
    const list = closedRounds();
    el.innerHTML = `<div class="panel"><div class="table-scroll"><table class="data-table">
        <thead><tr><th>Round</th><th>Venue / item</th><th>Started</th><th>Finished</th><th>Verified</th><th>Not found</th><th>Discrepancies</th><th></th></tr></thead>
        <tbody>${list.length ? list.map(r => {
            const s = r.summary || { total: 0, checked: 0, discrepancies: 0 };
            const pct = s.total ? Math.round(s.checked * 100 / s.total) : 0;
            return `<tr>
                <td><b>${esc(r.name)}</b></td><td>${esc(r.venue)}</td>
                <td><div class="who">${fmtDate(r.startedAt)}<span>${esc(r.startedByName || r.startedBy)}</span></div></td>
                <td><div class="who">${fmtDate(r.closedAt)}<span>${esc(r.closedByName || r.closedBy)}</span></div></td>
                <td>${progressHtml(s.checked, s.total)} <span class="muted small">${pct}%</span></td>
                <td>${s.total - s.checked ? `<span class="st st-missing">${s.total - s.checked}</span>` : `<span class="st st-ok">0</span>`}</td>
                <td>${num0(s.discrepancies)}</td>
                <td class="nowrap"><button type="button" class="btn btn-sm" data-hist="view" data-id="${esc(r.id)}">View</button>
                    <button type="button" class="btn btn-sm" data-hist="pdf" data-id="${esc(r.id)}">PDF</button>
                    ${can("check", "deleteHistory") ? `<button type="button" class="btn btn-danger btn-sm" data-hist="delete" data-id="${esc(r.id)}">Delete</button>` : ""}</td>
            </tr>`;
        }).join("") : `<tr><td colspan="8" class="empty-cell">No finished rounds yet. Finished rounds are kept here until someone deletes them.</td></tr>`}</tbody>
    </table></div></div>
    ${histState === "more" || (histState === "loading" && roundHist.size) ? `<p class="muted small">${histState === "loading" ? "Loading older rounds…" : `Showing the newest ${list.length} finished rounds. <button type="button" class="btn btn-sm" data-hist-older>Load older rounds</button>`}</p>` : ""}`;
}

$("check-history").addEventListener("click", async e => {
    if (e.target.closest("[data-hist-older]")) return loadRoundHistory(true);
    if (e.target.closest("[data-hist-retry]")) return loadRoundHistory(false);
    const b = e.target.closest("[data-hist]");
    if (!b) return;
    const r = audits.find(x => x.id === b.dataset.id);
    if (!r) return;
    if (b.dataset.hist === "view") return viewRound(r);
    if (b.dataset.hist === "pdf") {
        b.disabled = true;
        try { await buildAuditPdf(r); toast("PDF ready"); } catch (er) { toast(friendlyError(er), "err"); }
        b.disabled = false;
        return;
    }
    if (b.dataset.hist === "delete" && can("check", "deleteHistory")) {
        const ok = await uiConfirm({ title: `Delete “${r.name}” (${r.venue})?`, danger: true, confirmText: "Delete record",
            message: "The check summary is removed from History for everyone. Download the PDF first if you need a copy." });
        if (!ok) return;
        try {
            await commitOps([{ op: "delete", col: "audits", id: r.id }, ...linePartIds(r).map(id => ({ op: "delete", col: "auditLines", id })),
                makeLog("Check history deleted", { label: `${r.venue} · ${r.name}` }, [], `${(r.summary || {}).checked || 0}/${(r.summary || {}).total || 0} verified`)]);
            roundLinesRead.delete(r.id);
            roundHist.delete(r.id); mergeAudits(); renderCheckHistory();   // R3: history isn't a live list
            toast("History record deleted");
        } catch (er) { toast(friendlyError(er), "err"); }
    }
});

async function viewRound(r) {
    const s = r.summary || { items: [] };
    let lines;
    try { lines = await roundLines(r); } catch (er) { toast(`Couldn't open the round: ${friendlyError(er)}`, "err"); return; }
    const byLoc = {};
    lines.forEach(i => { (byLoc[i.location || UNASSIGNED] = byLoc[i.location || UNASSIGNED] || []).push(i); });
    showModal({
        title: `${esc(r.venue)} · ${esc(r.name)}`, size: "lg", body: `
        <div class="round-banner flat">
            <div class="stat"><b>${num0(s.checked)} / ${num0(s.total)}</b><span>verified</span></div>
            ${progressHtml(s.checked, s.total)}
            <div class="stat"><b>${s.total - s.checked}</b><span>not found</span></div>
            <div class="stat"><b>${num0(s.discrepancies)}</b><span>discrepancies</span></div>
            ${s.moved ? `<div class="stat"><b>${num0(s.moved)}</b><span>moved during the check</span></div>` : ""}${s.arrived ? `<div class="stat"><b>${num0(s.arrived)}</b><span>came in after it started, not counted</span></div>` : ""}
            <div class="stat"><span>Started ${fmtDateTime(r.startedAt)} · ${esc(r.startedByName || r.startedBy)}</span><span>Finished ${fmtDateTime(r.closedAt)} · ${esc(r.closedByName || r.closedBy)}</span></div>
        </div>
        ${Object.keys(byLoc).sort(byNum).map(loc => `<h4 class="hist-loc">${esc(loc)}</h4>
            <div class="panel"><div class="table-scroll"><table class="data-table">
            <thead><tr><th>Asset</th><th>Model</th><th>Condition</th><th>Result</th><th>Checked by</th></tr></thead>
            <tbody>${byLoc[loc].map(i => `<tr><td><b>${esc(i.label)}</b>${i.qty > 1 ? ` <span class="muted small">× ${i.qty}</span>` : ""}</td><td>${esc(i.model)}</td>
                <td><span class="pill ${condClass(i.condition)}">${esc(i.condition)}</span></td>
                <td>${i.checked ? `<span class="st st-ok">Verified</span>` : i.moved ? `<span class="st">Moved: ${esc(i.moved)}</span>` : `<span class="st st-missing">Not found</span>`}</td>
                <td class="muted small">${i.checked ? `${esc(i.by)} · ${fmtDateTime(i.at)}` : "—"}</td></tr>`).join("")}</tbody></table></div></div>`).join("")}
        <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Close</button><button type="button" class="btn btn-primary" id="vr-pdf">Download PDF</button></div>`,
        onMount(root) { root.querySelector("#vr-pdf").addEventListener("click", async () => { try { await buildAuditPdf(r); toast("PDF ready"); } catch (er) { toast(friendlyError(er), "err"); } }); }
    });
}

async function buildAuditPdf(r) {
    const s = r.summary || { items: [], total: 0, checked: 0 };
    const rep = await newReport({ title: `Inventory Check · ${r.venue}`, orientation: "portrait", meta: [
        `Round: ${r.name}`, `${pdfDate(r.startedAt)} - ${pdfDate(r.closedAt)}` ] });
    const pct = s.total ? Math.round(s.checked * 100 / s.total) : 0;
    rep.facts([[r.scopeType === "item" ? "Item" : "Venue", r.venue], ["Verified", `${num0(s.checked)} / ${num0(s.total)}`], ["Completion", `${pct}%`], ["Not found", String(s.total - s.checked)], ["Discrepancies", String(s.discrepancies || 0)], ...(s.moved ? [["Moved during the check", String(num0(s.moved))]] : []),
        ["Started", pdfDate(r.startedAt, true)], ["Started by", r.startedByName || r.startedBy], ["Finished", pdfDate(r.closedAt, true)], ["Finished by", r.closedByName || r.closedBy]]);
    const lines = await roundLines(r);
    const missing = lines.filter(i => !i.checked && !i.moved);
    if (missing.length) {
        rep.heading(`Not found (${missing.length})`);
        rep.table({ head: [["Location", "Asset", "Model", "Category", "Condition", "Qty"]],
            body: missing.map(i => [i.location, i.label, i.model, i.category, i.condition, String(i.qty || 1)].map(pdfText)),
            headStyles: { fillColor: [201, 54, 54], textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7.8 } });
    }
    rep.heading(`All records (${lines.length})`);
    rep.table({ head: [["Location", "Asset", "Model", "Condition", "Result", "Checked by", "When"]],
        body: lines.map(i => [i.location, i.label + (i.qty > 1 ? ` (x${i.qty})` : ""), i.model, i.condition, i.checked ? "Verified" : i.moved ? `Moved: ${i.moved}` : "NOT FOUND", i.by || "-", i.at ? pdfDate(i.at, true) : "-"].map(pdfText)),
        didParseCell: d => { if (d.section === "body" && d.column.index === 4 && d.cell.raw === "NOT FOUND") { d.cell.styles.textColor = [201, 54, 54]; d.cell.styles.fontStyle = "bold"; } },
        columnStyles: { 0: { cellWidth: 26 }, 1: { cellWidth: 34, fontStyle: "bold" }, 4: { cellWidth: 22 }, 6: { cellWidth: 30 } } });
    return rep.save(`Inventory_Check_${String(r.venue).replace(/[^A-Za-z0-9]+/g, "_")}_${String(r.closedAt || r.startedAt).slice(0, 10)}.pdf`);
}

// =====================================================================
// Discrepancies
// =====================================================================
const DISC_FIELDS = ["condition", "qty", "itemSpace", "itemLocation", "serialNo", "remarks"];

function openDiscrepancy(id) {
    const a = assetById(id);
    if (!a || !can("check", "report")) return;
    if (pendingDiscFor(id)) return toast("This asset already has a report waiting for review");
    const onLoan = loanedUnits(a);              // B29: pieces lent out are not on the shelf, and not missing either
    showModal({
        title: `Report discrepancy · ${esc(assetLabel(a))}`, body: `
        <form id="dc-form" class="form-stack" novalidate>
            <div class="ticket-summary"><div class="asset-cell"><b>${esc(assetLabel(a))}</b><span>${esc(a.brand)} ${esc(a.model)} · ${esc(a.category)}${isGeneral(a) ? ` · ${num0(a.qty)} pcs` : ""}</span>
                <span>Recorded at ${esc([dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › ") || "no location")} · ${esc(a.condition)}</span></div></div>
            <label class="radio-row box"><input type="checkbox" id="dc-missing"> <span><b>I can't find this asset</b> - mark it as Missing</span></label>
            <p class="muted small" style="margin:0">Otherwise, change whatever is different from what you see. Only changed fields are sent for review.</p>
            <div class="form-grid" id="dc-fields">
                <div class="field"><label for="dc-cond">Condition</label><select id="dc-cond">${condOptions(a.condition, "", NEEDS_FORM.filter(c => c !== a.condition))}</select><span class="muted small">Broken? Use “Report a faulty item” instead.</span></div>
                ${isGeneral(a) ? `<div class="field"><label for="dc-qty">Counted quantity</label><input type="number" id="dc-qty" min="${onLoan ? 0 : 1}" value="${esc(units(a) - onLoan)}">${onLoan ? `<span class="muted small">Count what is here. The ${onLoan} on loan ${onLoan === 1 ? "is" : "are"} added for you.</span>` : ""}</div>`
                    : canViewCol("serialNo") ? `<div class="field"><label for="dc-serial">Serial no</label><input type="text" id="dc-serial" class="mono" value="${esc(dv(a.serialNo))}"></div>` : `<div></div>`}
                ${placeFields("dc", dv(a.itemSpace), dv(a.itemLocation), { space: "Found in space", location: "Found at location" })}
                <div class="field span2"><label for="dc-remarks">Remarks</label><input type="text" id="dc-remarks" value="${esc(dv(a.remarks))}"></div>
            </div>
            <div class="field"><label for="dc-note">What did you notice? *</label><textarea id="dc-note" rows="2" placeholder="e.g. Found on the wrong shelf, label peeling, serial doesn't match, only 18 of 24 cables"></textarea></div>
            <p id="dc-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Send for review</button></div>
        </form>`,
        onMount(root) {
            const missing = root.querySelector("#dc-missing");
            missing.addEventListener("change", () => root.querySelectorAll("#dc-fields input, #dc-fields select").forEach(el => { el.disabled = missing.checked; }));
            onSubmit(root.querySelector("#dc-form"), async e => {
                e.preventDefault();
                const err = m => { const p = root.querySelector("#dc-error"); p.textContent = m; p.classList.remove("hidden"); };
                const note = root.querySelector("#dc-note").value.trim();
                if (!note) return err("Describe what you noticed.");
                const val = id => { const el = root.querySelector(id); return el ? el.value.trim() : undefined; };
                const isMissing = missing.checked;
                const proposed = {};
                if (isMissing) proposed.condition = "Missing";
                else {
                    const vals = { condition: val("#dc-cond"), qty: val("#dc-qty"), itemSpace: val("#dc-space"), itemLocation: val("#dc-loc"), serialNo: val("#dc-serial"), remarks: val("#dc-remarks") };
                    // B34: an empty or zero count is asked about, never read as "none left"
                    if (vals.qty !== undefined && !(onLoan ? /^\d{1,5}$/ : /^[1-9]\d{0,4}$/).test(vals.qty)) return err("Type the number you counted (1 or more). If there are none at all, tick “I can't find this asset”.");
                    if (vals.qty !== undefined) vals.qty = +vals.qty + onLoan;
                    DISC_FIELDS.forEach(k => { if (vals[k] !== undefined && (k === "qty" ? +vals.qty !== units(a) : dv(vals[k]) !== dv(a[k]))) proposed[k] = k === "qty" ? +vals.qty : vals[k]; });
                }
                if (!Object.keys(proposed).length) return err("Change at least one field, or tick “I can't find this asset”.");
                const id = store.newId("discrepancies");
                const r = await roundOf(a);
                try {
                    await commitOps([
                        { op: "set", col: "discrepancies", id, data: {
                            assetId: a.id, assetLabel: assetLabel(a), category: a.category || "", brand: a.brand || "", model: a.model || "",
                            current: Object.fromEntries(DISC_FIELDS.map(k => [k, dv(a[k])])), proposed, missing: isMissing, note,
                            roundId: r ? r.id : "", status: "pending", by: myEmail(), byName: myName(), byUid: authUser.uid, at: nowIso() } },
                        makeLog("Discrepancy reported", a, Object.entries(proposed).map(([k, v]) => ({ field: k, from: dv(a[k]), to: v })), note, { ticketId: id })
                    ]);
                    closeDynModal();
                    toast("Report sent - an Admin / Co-Admin will review it");
                } catch (er) { err(friendlyError(er)); }
            });
        }
    });
}

// S8, B34, Codex 18: what a report would really do to the stored asset. A report names an asset and carries what its writer saw;
// the reviewer sees the real asset, its values now, and is told where the two differ or paperwork is open.
function discCheck(d, a) {
    const p = Object.fromEntries(Object.entries(d.proposed || {}).filter(([k]) => DISC_FIELDS.includes(k)));
    if (p.qty !== undefined) p.qty = +p.qty;
    const warn = [], stop = [];
    if (!a) return { p, warn, stop: ["This asset is no longer in the inventory. Reject the report instead."] };
    if (d.assetLabel && lc(d.assetLabel) !== lc(assetLabel(a))) warn.push(`The report calls it “${d.assetLabel}”, but it would change ${assetLabel(a)} (${[a.brand, a.model].filter(Boolean).join(" ")}).`);
    Object.keys(p).forEach(k => { const was = dv((d.current || {})[k]).trim(), now = dv(a[k]).trim(); if (d.current && was !== now) warn.push(`${FIELD_LABEL[k] || k} was ${was || "blank"} when reported and is ${now || "blank"} now.`); });
    const l = openLoanFor(a.id), t = openTicketFor(a.id);
    if (loanedUnits(a)) { if (p.qty !== undefined) warn.push(`${plural(loanedUnits(a), "piece")} of it ${loanedUnits(a) === 1 ? "is" : "are"} on loan now. The number above counts them too.`); }
    else if (l) warn.push(`It is on an open loan to ${loanWho(l)}.`);
    if (t) warn.push(`It has an open fault report (${stageLabel(t.stage)}).`);
    if (p.qty !== undefined) { if (!isGeneral(a)) delete p.qty; else { const bad = qtyProblem(a, p.qty); if (bad) stop.push(bad); } }
    if (p.condition !== undefined && p.condition !== a.condition) {
        if (NEEDS_FORM.includes(p.condition)) stop.push(`${p.condition} needs its own form (a loan or a fault report), so it can't be set from here.`);
        else if (!CONDITIONS.includes(p.condition)) stop.push(`“${p.condition}” is not a condition in use.`);
    }
    return { p, warn, stop };
}

function diffList(d) {
    return Object.entries(d.proposed || {}).map(([k, v]) =>
        `<div class="diff"><span>${esc(FIELD_LABEL[k] || k)}</span> <s>${esc((d.current || {})[k] || "∅")}</s> → <b>${esc(v || "∅")}</b></div>`).join("");
}

function renderReview() {
    const el = $("check-review");
    if (!el) return;
    if (can("check", "review")) {
        const list = discrepancies.filter(d => d.status === "pending").sort((a, b) => String(a.at).localeCompare(String(b.at)));
        el.innerHTML = list.length ? `<div class="review-panel"><h3>Discrepancies to review <span class="count">${list.length}</span></h3>
            <div class="panel"><div class="table-scroll"><table class="data-table">
                <thead><tr><th>Asset</th><th>Reported</th><th>Suggested change</th><th>Note</th><th></th></tr></thead>
                <tbody>${list.map(d => { const a = assetById(d.assetId), ck = discCheck(d, a); return `<tr>
                    <td><div class="asset-cell"><b>${esc(a ? assetLabel(a) : d.assetLabel)}</b><span>${a ? `${esc(a.brand)} ${esc(a.model)} · ${esc(a.category)}` : `${esc(d.brand)} ${esc(d.model)} · ${esc(d.category)}`}</span>${a ? `<span>Now: ${esc([a.condition, isGeneral(a) && `${num0(a.qty)} pcs`, [dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › ")].filter(Boolean).join(" · "))}</span>` : ""}${[...ck.warn, ...ck.stop].map(w => `<span class="warn-text">${esc(w)}</span>`).join("")}</div></td>
                    <td><div class="who">${esc(d.byName || d.by)}<span>${fmtDateTime(d.at)}</span></div></td>
                    <td>${d.missing ? `<span class="st st-missing">Reported missing</span>` : ""}${diffList(d)}</td>
                    <td class="desc">${esc(d.note)}</td>
                    <td class="nowrap"><button type="button" class="btn btn-ok btn-sm" data-disc="approve" data-id="${esc(d.id)}">Approve</button>
                        <button type="button" class="btn btn-danger btn-sm" data-disc="reject" data-id="${esc(d.id)}">Reject</button></td>
                </tr>`; }).join("")}</tbody>
            </table></div></div></div>` : "";
    } else {
        const mine = discrepancies.filter(d => d.byUid === authUser.uid).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 6);
        el.innerHTML = mine.length ? `<div class="review-panel"><h3>My reports</h3><div class="panel"><div class="table-scroll"><table class="data-table">
            <thead><tr><th>Asset</th><th>Sent</th><th>Suggested change</th><th>Status</th></tr></thead>
            <tbody>${mine.map(d => `<tr><td><b>${esc(d.assetLabel)}</b></td><td class="nowrap">${fmtDateTime(d.at)}</td>
                <td>${d.missing ? `<span class="st st-missing">Missing</span>` : diffList(d)}</td>
                <td><span class="st st-${d.status === "pending" ? "pending" : d.status === "approved" ? "ok" : "rejected"}">${esc(d.status)}</span>${d.reviewNote ? `<div class="muted small">${esc(d.reviewNote)}</div>` : ""}</td></tr>`).join("")}</tbody>
        </table></div></div></div>` : "";
    }
}

$("check-review").addEventListener("click", async e => {
    const b = e.target.closest("[data-disc]");
    if (!b || !can("check", "review")) return;
    const d = discrepancies.find(x => x.id === b.dataset.id);
    if (!d) return;
    const a = assetById(d.assetId);
    if (b.dataset.disc === "approve") {
        const ck = discCheck(d, a);
        if (ck.stop.length) return toast(ck.stop[0], "err", 8000);
        const seen = { ...a };
        const note = await uiConfirm({ title: `Apply change to ${assetLabel(a)}?`, confirmText: "Approve & apply", html: true,
            message: `${ck.warn.map(w => `<p class="warn-text">⚠ ${esc(w)}</p>`).join("")}${d.missing ? "Asset will be marked <b>Missing</b>." : ""}${diffList({ current: seen, proposed: ck.p })}`,
            input: { label: "Note (optional)", placeholder: "e.g. Confirmed on site" } });
        if (note === false) return;
        const m = wfAssetOps(assetById(d.assetId) || seen, ck.p, "discrepancies", d.id, "approved");
        // saved only while the asset still holds what the reviewer was shown, and while nobody else has answered this report
        m.ops.forEach(o => { o.must = Object.fromEntries(Object.keys(ck.p).map(k => [k, seen[k] === undefined ? "" : seen[k]])); o.mustSay = assetLabel(seen); o.make = cur => (qtyFits(cur, ck.p.qty), o.data); });
        try {
            await commitOps([
                { op: "update", col: "discrepancies", id: d.id, must: { status: "pending" }, mustSay: "This report", data: { status: "approved", reviewedBy: myEmail(), reviewedAt: nowIso(), reviewNote: note || "" } },
                ...m.ops,
                makeLog("Discrepancy approved", a, m.changes, [d.note, note].filter(Boolean).join(" · "), { ticketId: d.id })
            ]);
            toast(`${assetLabel(seen)} updated`);
        } catch (er) { toast(friendlyError(er), "err"); }
    } else {
        const reason = await uiConfirm({ title: `Reject report on ${d.assetLabel}?`, confirmText: "Reject", danger: true,
            input: { label: "Reason (shown to the reporter)", required: true, requiredMsg: "Give a short reason." } });
        if (!reason) return;
        try {
            await commitOps([
                { op: "update", col: "discrepancies", id: d.id, must: { status: "pending" }, mustSay: "This report", data: { status: "rejected", reviewedBy: myEmail(), reviewedAt: nowIso(), reviewNote: reason } },
                makeLog("Discrepancy rejected", a || { label: d.assetLabel }, [], reason, { ticketId: d.id })
            ]);
            toast("Report rejected");
        } catch (er) { toast(friendlyError(er), "err"); }
    }
});
