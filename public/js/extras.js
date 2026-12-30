// =====================================================================
// Equipment kits and venue cards (v7.3).
// Kits: saved lists such as "Basic vocal kit" that fill a gear list in one press. A kit never reserves or deducts stock.
//   One record, settings/kits: { kits: { id: "name \n qty \t item \n …" }, updatedAt, updatedBy }. Read only when somebody presses the button.
// Venue cards: loading bay, lift, meeting point … of a venue, one small record each (venueCards/{id}). Read the first time a card is
//   opened on this device that day (1 read), then kept here until tomorrow or Refresh.
// Admins write both; everyone with an approved account can read them (the database checks this).
// =====================================================================
const NOT_ON_YET = "Not switched on yet. The new database rules have to be published first.";
const offYet = err => err && err.code === "permission-denied" ? new Error(NOT_ON_YET) : err;

const Kits = (() => {
    const MAX = 30, MAX_KIT_LINES = 40;
    const parse = (id, text) => { const [name, ...rows] = String(text).split("\n"); return { id, name, lines: rows.map(r => { const i = r.indexOf("\t"); return { qty: lineQty(r.slice(0, i)), name: r.slice(i + 1) }; }).filter(l => l.name) }; };
    const flat = t => String(t || "").replace(/[\t\n\r]+/g, " ").trim();
    const text = k => [flat(k.name).slice(0, 60), ...k.lines.slice(0, MAX_KIT_LINES).map(l => `${lineQty(l.qty)}\t${flat(l.name).slice(0, 80)}`)].join("\n");
    const listOf = d => Object.entries((d && d.kits) || {}).map(([id, t]) => parse(id, t)).sort((a, b) => byNum(a.name, b.name));
    let list = null, busy = null;      // loaded once, and again after a change here or with Refresh
    function load(again) {
        if (list && !again) return Promise.resolve(list);
        if (!busy) busy = store.getDoc("settings", "kits").then(d => { busy = null; return list = listOf(d); }, err => { busy = null; throw offYet(err); });
        return busy;
    }
    async function save(kit) {       // kit.id "" = a new one
        const id = kit.id || store.newId("kits");
        let now;
        await commitOps([{ op: "read", reads: [["settings", "kits"]], build: ([d]) => {
            const kits = { ...((d && d.kits) || {}) };
            if (kit.id && !kits[id]) throw new Error("Someone else removed this kit a moment ago.");
            if (!kit.id && Object.keys(kits).length >= MAX) throw new Error(`There are ${MAX} kits already. Remove one first.`);
            if (listOf({ kits }).some(k => k.id !== id && lc(k.name) === lc(flat(kit.name)))) throw new Error(`There is already a kit called ${flat(kit.name)}.`);
            kits[id] = text(kit); now = kits;
            return [{ op: "set", col: "settings", id: "kits", data: { kits, updatedAt: nowIso(), updatedBy: myEmail() } }];
        } }, makeLog(kit.id ? "Equipment kit changed" : "Equipment kit added", { label: flat(kit.name) }, [], kit.lines.map(l => `${lineQty(l.qty)}× ${l.name}`).join(", ").slice(0, 900))]);
        list = now ? listOf({ kits: now }) : null;      // (null: read again when next needed)
    }
    async function remove(kit) {
        let now;
        await commitOps([{ op: "read", reads: [["settings", "kits"]], build: ([d]) => {
            const kits = { ...((d && d.kits) || {}) }; delete kits[kit.id]; now = kits;
            return [{ op: "set", col: "settings", id: "kits", data: { kits, updatedAt: nowIso(), updatedBy: myEmail() } }];
        } }, makeLog("Equipment kit removed", { label: kit.name }, [], "")]);
        list = now ? listOf({ kits: now }) : null;      // (null: read again when next needed)
    }
    return { load, save, remove, parse, text, MAX, MAX_KIT_LINES, get list() { return list; }, forget() { list = null; } };
})();

// In "New show sign-out" and "Add gear": the button, and the list of kits it opens inside the same window.
const kitPickHtml = () => `<div class="kit-pick"><button type="button" class="btn btn-sm" data-kit-open>Use a kit</button>${isAdmin() ? ` <button type="button" class="btn btn-sm btn-ghost" data-kit-keep>Save this list as a kit</button>` : ""}<div class="kit-list hidden" role="group" aria-label="Equipment kits"></div></div>`;
// add(lines) puts the kit's lines on the form; current() gives the form's lines.
function bindKitPick(root, add, current) {
    const wrap = root.querySelector(".kit-pick"), box = wrap.querySelector(".kit-list");
    const show = async again => {
        box.classList.remove("hidden"); box.innerHTML = `<span class="muted small">Loading kits…</span>`;
        try {
            const kits = await Kits.load(again);
            box.innerHTML = kits.length ? `${kits.map(k => `<button type="button" class="find-row" data-kit="${esc(k.id)}"><b>${esc(k.name)}</b><span class="muted small">${k.lines.map(l => `${num0(l.qty)}× ${esc(l.name)}`).join(", ")}</span></button>`).join("")}<p class="muted small">Filling a kit in changes nothing in the stock. Change any quantity before you save. <button type="button" class="link-btn" data-kit-again>Refresh</button></p>`
                : `<span class="muted small">No kits yet.${isAdmin() ? " Fill in a list and press Save this list as a kit, or add one in Settings › Equipment kits." : " An Admin can add them in Settings."}</span>`;
        } catch (err) { box.innerHTML = `<span class="warn-text small">${esc(friendlyError(err))}</span>`; }
    };
    wrap.addEventListener("click", async e => {
        if (e.target.closest("[data-kit-again]")) return show(true);
        if (e.target.closest("[data-kit-open]")) return box.classList.contains("hidden") ? show() : box.classList.add("hidden");
        const b = e.target.closest("[data-kit]");
        if (b) {
            const k = (await Kits.load()).find(x => x.id === b.dataset.kit);
            if (k) { add(k.lines); box.classList.add("hidden"); const m = wrap.closest(".modal-backdrop"); if (m) m.dataset.typed = "1"; toast(`${k.name} filled in. Check the quantities.`); }
            return;
        }
        if (!e.target.closest("[data-kit-keep]")) return;
        const lines = current();
        if (!lines.length) return toast("Put the gear on the list first.", "err");
        if (lines.length > Kits.MAX_KIT_LINES) return toast(`A kit holds up to ${Kits.MAX_KIT_LINES} lines.`, "err");
        const name = await uiConfirm({ title: "Save as a kit", confirmText: "Save kit", input: { label: "Kit name", placeholder: "e.g. Basic vocal kit", required: true } });
        if (!name) return;
        try { await Kits.save({ id: "", name, lines }); toast(`Kit saved: ${name}`); } catch (err) { toast(friendlyError(offYet(err)), "err"); }
    });
}

// ---------- Settings › Equipment kits (Admins) ----------
const kitsPanelHtml = () => `<h2 class="section-title">Equipment kits</h2>
    <div class="panel form-stack kits-panel">
        <p class="muted small">A kit fills in a gear list in one press, e.g. "Basic vocal kit". People can change every quantity before saving, and a kit never reserves stock. Up to ${Kits.MAX} kits of ${Kits.MAX_KIT_LINES} lines.</p>
        <div id="kits-body">${kitsBodyHtml()}</div>
    </div>`;
function kitsBodyHtml() {
    const kits = Kits.list;
    return !kits ? `<button type="button" class="btn btn-sm" data-kits-load>Show the kits</button>` : `${kits.map(k => `<div class="kit-row"><span><b>${esc(k.name)}</b><span class="u-sub">${plural(k.lines.length, "line")}, ${plural(k.lines.reduce((n, l) => n + l.qty, 0), "piece")}</span></span>
            <span class="toolbar"><button type="button" class="btn btn-sm" data-kit-edit="${esc(k.id)}">Edit</button><button type="button" class="btn btn-sm btn-danger" data-kit-rm="${esc(k.id)}">Remove</button></span></div>`).join("") || `<p class="muted small">No kits yet.</p>`}
            <button type="button" class="btn btn-sm btn-primary" data-kit-edit="">+ Add kit</button>`;
}
async function paintKits(again) {
    let bad = "";
    if ($("kits-body")) $("kits-body").innerHTML = `<span class="muted small">Loading…</span>`;
    try { await Kits.load(again); } catch (err) { bad = `<p class="warn-text small">${esc(friendlyError(err))}</p>`; }
    if ($("kits-body")) $("kits-body").innerHTML = bad || kitsBodyHtml();       // Settings may have been drawn again meanwhile
}
function openKitEditor(kit) {
    const lines = kit ? kit.lines.map(l => ({ ...l })) : [];
    showModal({
        title: kit ? "Edit kit" : "Add kit", body: `<form id="kit-form" class="form-stack" novalidate>
            <div class="field"><label for="kit-name">Kit name *</label><input type="text" id="kit-name" maxlength="60" value="${esc(kit ? kit.name : "")}" placeholder="e.g. Basic vocal kit" autofocus></div>
            <div class="field"><label for="kit-item">Add gear</label><input type="text" id="kit-item" data-combo="equipment" autocomplete="off" placeholder="Type an item name, then Enter"></div>
            <div class="line-list" id="kit-lines"></div><p id="kit-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Save kit</button></div></form>`,
        onMount(root) {
            const item = root.querySelector("#kit-item"), err = t => { const p = root.querySelector("#kit-error"); p.textContent = t || ""; p.classList.toggle("hidden", !t); };
            const paint = () => { root.querySelector("#kit-lines").innerHTML = lines.map((l, i) => `<div class="line-item"><div class="name">${esc(l.name)}</div><label class="muted small" for="kit-q-${i}">Qty</label><input type="number" id="kit-q-${i}" min="1" max="${MAX_QTY}" value="${num0(l.qty)}" data-qty="${i}"><button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove">✕</button></div>`).join("") || `<div class="muted small sel-empty">No gear in this kit yet.</div>`; };
            const add = name => {
                name = String(name || "").trim(); if (!name) return;
                const ex = lines.find(l => lc(l.name) === lc(name));
                if (!ex && lines.length >= Kits.MAX_KIT_LINES) return err(`A kit holds up to ${Kits.MAX_KIT_LINES} lines.`);
                ex ? ex.qty = lineQty(ex.qty + 1) : lines.push({ name, qty: 1 }); item.value = ""; err(""); paint();
            };
            item.addEventListener("combo:pick", e => add(e.detail.value)); item.addEventListener("combo:commit", () => add(item.value));
            item.addEventListener("keydown", e => { if (e.key === "Enter" && item.value.trim() && !e.defaultPrevented) { e.preventDefault(); add(item.value); } });
            root.querySelector("#kit-lines").addEventListener("input", e => { if (e.target.dataset.qty !== undefined) lines[+e.target.dataset.qty].qty = lineQty(e.target.value); });
            root.querySelector("#kit-lines").addEventListener("click", e => { const r = e.target.closest("[data-rm]"); if (r) { lines.splice(+r.dataset.rm, 1); paint(); } });
            onSubmit(root.querySelector("#kit-form"), async e => {
                e.preventDefault(); if (item.value.trim()) add(item.value);
                const name = root.querySelector("#kit-name").value.trim();
                if (!name) return err("Give the kit a name.");
                if (!lines.length) return err("Add at least one item.");
                try { await Kits.save({ id: kit ? kit.id : "", name, lines }); closeDynModal(); toast(`Kit saved: ${name}`); paintKits(); } catch (er) { err(friendlyError(offYet(er))); }
            });
            paint(); needStock();
        }
    });
}

// ---------- Venue cards ----------
const CARD_FIELDS = [["bay", "Loading bay"], ["lift", "Service lift"], ["meet", "Meeting point"], ["mrt", "Nearest MRT"], ["park", "Parking"], ["map", "Map link"], ["note", "Reminders"]];
const cardId = v => encodeURIComponent(lc(String(v).trim())).slice(0, 300);
const VenueCards = (() => {
    const KEY = "venue";       // in this device's own memory: { day, cards: { id: card or null } }
    const kept = () => { const v = dayStore.get(dayStore.key(KEY)); return v && v.day === today() ? v : { day: today(), cards: {} }; };
    const keep = (id, card) => { const v = kept(); v.cards[id] = card; dayStore.set(dayStore.key(KEY), v); };
    async function get(venue, again) {
        const id = cardId(venue), v = kept();
        if (!again && id in v.cards) return v.cards[id];
        let d;
        try { d = await store.getDoc("venueCards", id); } catch (err) { throw offYet(err); }
        const card = d ? Object.fromEntries(CARD_FIELDS.map(([k]) => [k, String(d[k] || "")])) : null;
        keep(id, card); return card;
    }
    async function save(venue, card) {
        const id = cardId(venue), data = Object.fromEntries(CARD_FIELDS.map(([k]) => [k, String(card[k] || "").trim()])), empty = CARD_FIELDS.every(([k]) => !data[k]);
        await commitOps([empty ? { op: "delete", col: "venueCards", id } : { op: "set", col: "venueCards", id, data: { name: String(venue).slice(0, 60), ...data, updatedAt: nowIso(), updatedBy: myEmail() } },
            makeLog(empty ? "Venue card cleared" : "Venue card changed", { label: venue }, [], CARD_FIELDS.filter(([k]) => data[k]).map(([, t]) => t).join(", "))]);
        keep(id, empty ? null : data);
    }
    return { get, save, clear() { dayStore.set(dayStore.key(KEY), null); } };
})();
const safeMap = u => /^https:\/\/[^\s"'<>]+$/i.test(u || "") ? u : "";
// A venue's name that opens its card. Several venues on one show: one card under the other.
const venueCardLink = j => `<button type="button" class="link-btn vn-link" data-venue-card="${esc(jobVenueList(j).join("\n"))}" title="Loading bay, lift, meeting point, map…">${venueTag(j.venue)}</button>`;
const venueCardHtml = (v, c, err) => `<section class="vn-card"><h4>${venueTag(v)}</h4>${err ? `<p class="warn-text small">${esc(err)}</p>` : !c ? `<p class="muted small">Nothing filled in yet.${isAdmin() ? "" : " An Admin can add it in Settings › Show venues."}</p>`
    : `<dl class="kv">${CARD_FIELDS.filter(([k]) => c[k]).map(([k, t]) => `<dt>${t}</dt><dd>${k === "map" ? safeMap(c.map) ? `<a href="${esc(safeMap(c.map))}" target="_blank" rel="noopener noreferrer">Open the map ↗</a>` : esc(c.map) : esc(c[k]).replace(/\n/g, "<br>")}</dd>`).join("")}</dl>`}
    ${isAdmin() && !err ? `<button type="button" class="btn btn-sm" data-venue-edit="${esc(v)}">Edit this card</button>` : ""}</section>`;
async function openVenueCards(names, again) {
    const root = showModal({ title: names.length > 1 ? "Venues" : "Venue", size: "sm", body: `<div id="vn-cards">Loading…</div><div class="form-actions"><button type="button" class="btn btn-ghost" data-venue-again>Refresh</button><button type="button" class="btn btn-primary" data-close>Close</button></div>` });
    root.querySelector("[data-venue-again]").addEventListener("click", () => openVenueCards(names, true));
    const html = await Promise.all(names.slice(0, 12).map(async v => { try { return venueCardHtml(v, await VenueCards.get(v, again)); } catch (err) { return venueCardHtml(v, null, friendlyError(err)); } }));
    const box = root.querySelector("#vn-cards"); if (box) box.innerHTML = html.join("");
}
async function openVenueEditor(venue) {
    let c;
    try { c = await VenueCards.get(venue, true) || {}; } catch (err) { return toast(friendlyError(err), "err"); }
    showModal({
        title: `${esc(venue)} · venue card`, body: `<form id="vc-form" class="form-stack" novalidate>
            <p class="muted small">Everyone with an approved account can read this. <b>Please don't write door codes, passwords or anyone's private number here.</b></p>
            ${CARD_FIELDS.map(([k, t]) => `<div class="field"><label for="vc-${k}">${t}</label>${k === "note" ? `<textarea id="vc-${k}" rows="3" maxlength="600">${esc(c[k] || "")}</textarea>` : `<input type="text" ${k === "map" ? `inputmode="url"` : ""} id="vc-${k}" maxlength="${k === "map" ? 500 : 200}" value="${esc(c[k] || "")}" ${k === "map" ? `placeholder="https://maps.app.goo.gl/…"` : ""}>`}</div>`).join("")}
            <p id="vc-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Save card</button></div></form>`,
        onMount(root) {
            onSubmit(root.querySelector("#vc-form"), async e => {
                e.preventDefault();
                const err = t => { const p = root.querySelector("#vc-error"); p.textContent = t; p.classList.toggle("hidden", !t); };
                const card = Object.fromEntries(CARD_FIELDS.map(([k]) => [k, root.querySelector("#vc-" + k).value.trim()]));
                if (card.map && !safeMap(card.map)) return err("The map link must start with https:// (in Google Maps: Share, then Copy link).");
                try { await VenueCards.save(venue, card); closeDynModal(); toast(`${venue}: card saved`); } catch (er) { err(friendlyError(offYet(er))); }
            });
        }
    });
}

document.addEventListener("click", async e => {
    const t = e.target.closest && e.target.closest("[data-venue-card],[data-venue-edit],[data-kits-load],[data-kit-edit],[data-kit-rm]");
    if (!t) return;
    if (t.dataset.venueCard !== undefined) return openVenueCards(t.dataset.venueCard.split("\n").filter(Boolean));
    if (t.dataset.venueEdit) return isAdmin() && openVenueEditor(t.dataset.venueEdit);
    if (t.dataset.kitsLoad !== undefined) return paintKits();
    if (!isAdmin()) return;
    let kits;
    try { kits = await Kits.load(); } catch (err) { return toast(friendlyError(err), "err"); }
    if (t.dataset.kitEdit !== undefined) return openKitEditor(kits.find(k => k.id === t.dataset.kitEdit));
    const k = kits.find(x => x.id === t.dataset.kitRm);
    if (k && await uiConfirm({ title: `Remove ${k.name}?`, message: "Lists already made with it stay as they are.", confirmText: "Remove", danger: true })) {
        try { await Kits.remove(k); toast(`${k.name} removed`); paintKits(); } catch (err) { toast(friendlyError(err), "err"); }
    }
});
