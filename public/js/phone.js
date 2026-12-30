// =====================================================================
// Phone and touch screens (v7.3): the bar at the bottom, tables drawn as cards, one Filters button, sections that fold.
// Looks only: nothing here reads or saves data. The sizes and colours are in css/phone.css.
// =====================================================================
const PHONE_MAX = "(max-width: 700px)";
const isPhone = () => !!(window.matchMedia && window.matchMedia(PHONE_MAX).matches);

// ---------- the bar at the bottom: the four pages used most, and More for the full menu ----------
const TAB_VIEWS = [["today", "☀", "Today"], ["availability", "▦", "My Availability"], ["shows", "♪", "Show Sign-Out"], ["catalogue", "▤", "Asset Catalogue"]];
function paintTabbar() {
    const bar = $("tabbar");
    if (!bar || !profile) return;
    const badge = { availability: "badge-avail", shows: "badge-shows" };
    const n = id => { const b = $(id); return b && !b.classList.contains("hidden") ? +b.textContent || 0 : 0; };
    const shown = TAB_VIEWS.filter(([v]) => canOpenView(v)), others = ["badge-check", "badge-maintenance", "badge-loans", "badge-guides", "badge-users"].reduce((t, id) => t + n(id), 0);
    const dot = k => k ? `<span class="tab-n">${num0(k)}</span>` : "";
    const h = shown.map(([v, i, t]) => `<button type="button" data-tab="${v}" ${currentView === v ? 'class="on" aria-current="page"' : ""}><span class="ni" aria-hidden="true">${i}</span><span>${t}</span>${dot(n(badge[v]))}</button>`).join("")
        + `<button type="button" data-tab="more" ${shown.some(([v]) => v === currentView) ? "" : 'class="on"'} aria-label="More: open the full menu"><span class="ni" aria-hidden="true">☰</span><span>More</span>${dot(others)}</button>`;
    if (bar._h !== h) { bar._h = h; bar.innerHTML = h; }
}

// ---------- lists as cards ----------
// Each cell learns its column's name (shown above it on a card); the status goes to the card's top right corner, buttons to its foot.
const CARD_TABLES = "#main table.asset-table, #main table.data-table:not(.plan-table):not(.no-cards)";
function cardTables() {
    if (!isPhone()) return;
    document.querySelectorAll(CARD_TABLES).forEach(t => {
        const heads = [...t.querySelectorAll("thead th")].map(h => h.textContent.trim());
        if (!heads.length) return;
        t.classList.add("as-cards");
        [...t.tBodies].forEach(b => [...b.rows].forEach(r => {
            if (r.dataset.card === "1" && r.cells.length === +r.dataset.n) return;
            r.dataset.card = "1"; r.dataset.n = r.cells.length;
            let title = false, status = false;
            [...r.cells].forEach((c, i) => {
                if (c.colSpan > 1) { c.classList.add("c-wide"); return; }
                const tick = c.matches(".leaf-check, .leaf-sel, .leaf-pos"), text = c.textContent.trim(), has = c.querySelector("button, input, select, textarea, a");
                if (tick) { c.classList.add("c-tick"); return; }
                const f = has && c.querySelectorAll("button, input, select, textarea, a");
                if (f && f.length === 1 && f[0].readOnly && !text && (!f[0].value || f[0].value === "—")) { c.classList.add("c-none"); return; }
                if (!has && (!text || text === "—" || text === "-")) { c.classList.add("c-none"); return; }
                if (!heads[i] && c.querySelector("button")) { c.classList.add("c-acts"); return; }
                if (!title) { title = true; c.classList.add("c-title"); return; }
                if (!status && c.querySelector(".cond-select, .pill, .st, .chip")) { status = true; c.classList.add("c-status"); return; }
                if (heads[i]) c.dataset.l = heads[i];
                // a long asset number or serial gets the whole width of the card, so it can't run over the value beside it
                if (text.length > 34 || (f && f.length === 1 && f[0].matches("input.cell-input") && f[0].value.length > 12)) c.classList.add("c-wide");
            });
        }));
    });
}

// ---------- one Filters button ----------
function filterButtons() {
    if (!isPhone()) return;
    document.querySelectorAll("#main .filter-bar").forEach(bar => {
        const fields = [...bar.querySelectorAll("select, input[type=checkbox], input[type=date]")].filter(x => !x.classList.contains("hidden") && !x.closest(".hidden, .fb-skip"));
        let b = bar.querySelector(":scope > .filters-btn");
        if (fields.length < 2) { if (b) b.remove(); bar.classList.remove("folds"); return; }
        if (!b) {
            b = document.createElement("button"); b.type = "button"; b.className = "btn filters-btn"; b.setAttribute("aria-expanded", "false");
            const s = bar.querySelector(".filter-input"); s ? s.after(b) : bar.prepend(b);
            bar.classList.add("folds");
        }
        const on = fields.filter(x => x.type === "checkbox" ? x.checked : x.type === "date" ? !!x.value : x.selectedIndex > 0 && !/sort/i.test(x.id)).length, t = on ? `Filters (${on})` : "Filters";
        if (b.textContent !== t) b.textContent = t;
    });
}

// ---------- sections that fold (Settings) ----------
const foldOpen = new Map();      // title -> open? (until the page is closed)
function foldSections() {
    const host = $("branding-form");
    if (!host || host.dataset.folds === "1" && host.querySelector(".fold-h")) return;
    [...host.querySelectorAll("h2.section-title")].forEach(h => {
        if (h.classList.contains("fold-h") || h.closest(".fold-body")) return;
        const name = h.textContent.trim(), body = document.createElement("div");
        body.className = "fold-body";
        let n = h.nextElementSibling;
        while (n && !n.matches("h2.section-title, .app-version")) { const x = n.nextElementSibling; body.appendChild(n); n = x; }
        h.after(body);
        h.classList.add("fold-h"); h.setAttribute("role", "button"); h.tabIndex = 0;
        const set = open => { h.setAttribute("aria-expanded", String(open)); body.classList.toggle("hidden", !open); };
        set(foldOpen.has(name) ? foldOpen.get(name) : !isPhone());
        const flip = () => { const open = h.getAttribute("aria-expanded") !== "true"; foldOpen.set(name, open); set(open); };
        h.addEventListener("click", flip);
        h.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
    });
    host.dataset.folds = "1";
}

// The pages are redrawn often, so these follow whatever was drawn last, once per frame.
let phoneTimer = 0;
function phonePaint() {
    phoneTimer = 0;
    if (currentView === "branding") foldSections();
    paintTabbar(); cardTables(); filterButtons();
}
const phoneSoon = () => { if (!phoneTimer) phoneTimer = requestAnimationFrame(phonePaint); };
if (window.MutationObserver && $("main")) new MutationObserver(phoneSoon).observe($("main"), { childList: true, subtree: true });
if (window.matchMedia) { const q = window.matchMedia(PHONE_MAX); if (q.addEventListener) q.addEventListener("change", phoneSoon); }
document.addEventListener("change", e => { if (e.target.closest && e.target.closest(".filter-bar")) phoneSoon(); });
document.addEventListener("click", e => {
    const c = q => e.target.closest && e.target.closest(q);
    const tab = c("[data-tab]");
    if (tab) return tab.dataset.tab === "more" ? $("app-screen").classList.add("nav-open") : switchView(tab.dataset.tab);
    const f = c(".filters-btn");
    if (f) { const on = f.parentElement.classList.toggle("open"); f.setAttribute("aria-expanded", String(on)); return; }
    const m = c("[data-more-tools]");
    if (m) { const on = m.parentElement.classList.toggle("tools-open"); m.setAttribute("aria-expanded", String(on)); }
});
// The CSV box works from the keyboard too.
document.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".dropzone[role=button], .logo-drop[role=button]")) { e.preventDefault(); e.target.click(); } });

// Black or white words on a colour, whichever reads better. It follows the colours chosen in Settings.
function inkOn(hex) {
    const v = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4), l = .2126 * v[0] + .7152 * v[1] + .0722 * v[2];
    return (l + .05) / .0575 >= 1.05 / (l + .05) ? "#14181e" : "#ffffff";
}

// ---------- the phone's Back button (v7.3.6) ----------
// While something lies on top of the page (a pop-up, a question, the pack-down list, the menu), the browser's history holds one extra step.
// Back takes that step away and closes the top one, instead of leaving the app with what was typed. When it is closed another way, the extra
// step is taken away again, so Back never seems to do nothing.
const PhoneBack = (() => {
    let held = false, dropping = false, untouched = false, timer = 0;
    const open = () => !!($("dialog-host").innerHTML || $("dyn-modal") || Pack.isOpen() || !$("asset-modal").classList.contains("hidden") || !$("import-modal").classList.contains("hidden")
        || $("app-screen").classList.contains("nav-open"));
    const hold = () => { try { history.pushState({ layer: 1 }, "", location.href); held = true; } catch (e) { /* not allowed here: Back works as before */ } };
    function sync() {
        clearTimeout(timer); timer = 0;
        if (dropping) return;
        if (open()) { if (!held) hold(); return; }
        // one pop-up often follows another at once: wait a moment before the step is taken away
        if (held) timer = setTimeout(() => {
            if (open() || !held || dropping) return;
            held = false;
            if (!(history.state && history.state.layer)) return;     // another page or the guide reader is on top by now
            dropping = true; history.back();
            setTimeout(() => { if (dropping) { dropping = false; sync(); } }, 1000);
        }, 250);
    }
    // the address says the page that is open now, whatever it was when the step was made (none on the sign-in screen)
    function putPage() {
        const to = appRunning && currentView ? "#" + currentView : "";
        if (!to && $("login-screen").classList.contains("hidden")) return;      // still opening: the address says which page is asked for
        if (location.hash !== to) history.replaceState(history.state, "", to || location.pathname + location.search);
    }
    function onPop(e) {
        if (dropping) {
            dropping = false; e.stopImmediatePropagation();
            putPage();
            return sync();
        }
        if (!held) return;
        held = false;
        if (!open()) return;
        e.stopImmediatePropagation();
        putPage(); untouched = true;
        closeTop();
        setTimeout(sync, 0);      // still something open (a question, or the form that stays): Back works once more
    }
    function start() {
        window.addEventListener("popstate", onPop);
        // Back twice without touching the screen in between: some browsers skip the second extra step and leave. Then they ask first.
        ["pointerdown", "keydown"].forEach(t => window.addEventListener(t, () => { untouched = false; }, true));
        window.addEventListener("beforeunload", e => { if (untouched && open() && (formTyped($("dyn-modal")) || formTyped($("asset-modal")))) { e.preventDefault(); e.returnValue = ""; } });
        // reloaded with something open: its step is still there
        if (history.state && history.state.layer) { held = true; setTimeout(sync, 0); }
        if (!window.MutationObserver) return;
        const mo = new MutationObserver(sync);
        ["modal-host", "dialog-host"].forEach(id => mo.observe($(id), { childList: true }));
        ["asset-modal", "import-modal", "app-screen"].forEach(id => mo.observe($(id), { attributes: true, attributeFilter: ["class"] }));
        mo.observe(document.body, { childList: true });      // the pack-down list
    }
    return { start, sync };
})();
