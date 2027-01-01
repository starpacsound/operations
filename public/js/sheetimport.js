// =====================================================================
// v6: Import assets from a Google Sheet (Detailed and General).
// A small Apps Script (apps-script/sheet-import/Code.gs) reads the waiting rows of the Sheet's "Assets" tab. The app
// checks them with the same rules as the CSV importer, adds the good ones (same ids as the CSV importer, so nothing is
// ever added twice), then asks the script to move the finished rows to the Sheet's "Imported" tab.
// Setup (script address + one Sheet link per kind) is saved once in settings/app by an Admin.
// =====================================================================
const SI_CAP = 30;   // problem rows listed on the check screen
const si = { kind: "detailed", step: "setup", err: "", busy: false, plan: null, result: null, gen: 0 };
const siKindLabel = k => (k === "general" ? "General" : "Detailed");
const siUrl = () => String((settings.app && settings.app.sheetImportUrl) || "").trim();
const siSheet = k => String((settings.app && settings.app[k === "general" ? "sheetImportGeneral" : "sheetImportDetailed"]) || "").trim();
const siCan = k => isAdmin() ? true : (!!profile && profile.role === "Co-Admin" && can("catalogue", "importSheet") && can("catalogue", "addDetailed") && (k !== "general" || can("catalogue", "addGeneral")));

const siMaySource = () => isAdmin() || coTool("importSource");

function siSetupDone() { return !!siUrl() && !!siSheet(si.kind); }

async function siCall(action, extra) {
    if (store.mode !== "cloud") return siDemoCall(action, extra || {});
    const url = siUrl();
    if (!url) throw new Error("The Sheet import script address has not been set yet.");
    const idToken = await store.getIdToken();
    if (!idToken) throw new Error("Not signed in");
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 120000) : null;
    let out;
    try {
        const res = await fetch(url, { method: "POST", body: JSON.stringify({ idToken, action, kind: si.kind, sheet: siSheet(si.kind), ...(extra || {}) }), signal: ctl ? ctl.signal : undefined });
        if (ReadStats.script) ReadStats.script("sheetImport", 1);   // v6.8 R9: the script reads the caller's profile
        out = await res.json();
    } catch (e) {
        const err = new Error(e && e.name === "AbortError" ? "The Sheet took too long to answer." : "Couldn't reach the import script. Check the address and your connection.");
        err.net = true; throw err;
    } finally { if (timer) clearTimeout(timer); }
    if (!out || !out.ok) throw new Error((out && out.error) || "The import script said no.");
    return out;
}

function openSheetImport(kind) {
    if (!siCan(kind)) return;
    if (stockNotReady()) return toast(stockNotReady(), "err");   // v6.4: rows are matched against the stock list
    si.kind = kind;
    Object.assign(si, { kind, step: siSetupDone() ? "ready" : "setup", err: "", busy: false, plan: null, result: null, gen: si.gen + 1 });
    showModal({
        title: `Import ${siKindLabel(kind).toLowerCase()} assets from Google Sheet`, size: "md", body: `<div id="si-body"></div>`,
        onMount() { siRender(); },
        onClose() { si.gen++; }
    });
}

function siRender() {
    const box = $("si-body"); if (!box) return;
    const k = si.kind, L = siKindLabel(k);
    const err = si.err ? `<p class="error-msg">${esc(si.err)}</p>` : "";
    if (si.step === "setup") {
        // v7.3: a Co-Admin with "Change which Google Sheet" may change the Sheet's link; the script's address stays with Admins.
        const admin = isAdmin();
        box.innerHTML = siMaySource() ? `
            ${admin ? `<p class="muted small" style="margin:0 0 .6rem">One-time setup. The script address is shared by both imports; each kind has its own Sheet. See <b>docs/how-sheet-import-works.md</b> for the steps.</p>
            <div class="field"><label for="si-url">Import script address <span class="hint">from Deploy &gt; Manage deployments, ends in /exec</span></label><input type="text" id="si-url" value="${esc(siUrl())}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" ${isPrimary() ? "" : "disabled title=\"Only the Primary Admin can change this\""}></div>` : `<p class="muted small" style="margin:0 0 .6rem">Which Google Sheet ${L.toLowerCase()} assets are imported from, for everyone.</p>`}
            <div class="field"><label for="si-sheet">${L} assets Sheet link</label><input type="text" id="si-sheet" value="${esc(siSheet(k))}" placeholder="https://docs.google.com/spreadsheets/d/…/edit" autocomplete="off"></div>
            ${err}<div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary" id="si-save">Save and check the Sheet</button></div>`
            : `<div class="empty-state">Import from Google Sheet has not been set up yet. Ask an Admin.</div>`;
        const b = $("si-save"); if (b) b.onclick = siSaveSetup;
        return;
    }
    if (si.step === "ready") {
        box.innerHTML = `
            <p class="muted small" style="margin:0 0 .6rem">Fill the <b>Assets</b> tab of your ${esc(L)} Sheet using the import template, then press <b>Check the Sheet</b>. Nothing is added until you press Add on the next screen.</p>
            <p class="small">Sheet: <span class="mono">${esc(siSheet(k).replace(/^https:\/\/docs\.google\.com\/spreadsheets\/d\//, "…/").replace(/\/edit.*$/, ""))}</span> ${siMaySource() ? `<button type="button" class="link-btn" id="si-edit">Change</button>` : ""}</p>
            ${err}<div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary" id="si-check">Check the Sheet</button></div>`;
        $("si-check").onclick = siCheck;
        const e = $("si-edit"); if (e) e.onclick = () => { si.step = "setup"; si.err = ""; siRender(); };
        return;
    }
    if (si.step === "checking" || si.step === "adding") {
        box.innerHTML = `<div class="empty-state"><div class="gd-spin"></div>${si.step === "checking" ? "Reading the Sheet…" : esc(si.progress || "Adding…") + "<br><span class=\"small\">Keep this page open.</span>"}</div>`;
        return;
    }
    if (si.step === "preview") {
        const p = si.plan;
        const rowsHtml = p.notes.slice(0, SI_CAP).map(n => `<tr><td>${n.n}</td><td>${esc(n.text)}</td><td><span class="gd-pill ${n.skip ? "hid" : "lock"}">${n.skip ? "skipped" : "added with warning"}</span></td></tr>`).join("");
        box.innerHTML = `
            <h4 style="margin:0 0 .4rem">${esc(L)} Sheet checked: ${p.total} row${p.total === 1 ? "" : "s"}${p.truncated ? " (first 5,000 only)" : ""}</h4>
            <div class="si-counts"><div><b>${p.add.length}</b><span class="gd-pill upd">new, will be added</span></div><div><b>${p.there.length}</b><span class="gd-pill hid">already in the app, skipped</span></div><div><b>${p.problems.length}</b><span class="gd-pill lock">need fixing</span></div></div>
            ${p.notes.length ? `<div class="table-scroll"><table class="data-table"><thead><tr><th>Row</th><th>Note</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table></div>${p.notes.length > SI_CAP ? `<p class="muted small">…and ${p.notes.length - SI_CAP} more.</p>` : ""}` : ""}
            <p class="muted small">Adds ${plural(p.add.length, "asset")}, one save each. Rows already in the app and the rows you add are moved to the Sheet's Imported tab afterwards; rows with problems stay in Assets.</p>
            ${err}<div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary" id="si-add"${p.add.length || p.there.length ? "" : " disabled"}>${p.add.length ? `Add ${plural(p.add.length, "asset")}` : "Move the skipped rows"}</button></div>`;
        $("si-add").onclick = siAdd;
        return;
    }
    if (si.step === "done") {
        const r = si.result;
        box.innerHTML = `
            <h4 style="margin:0 0 .4rem">✓ Done: ${plural(r.added, "asset")} added</h4>
            <p class="small">${r.there} skipped (already in the app), ${r.problems} had problems and stay in the Assets tab.${r.moveFailed ? `<br><b class="warn">The rows could not be moved to the Imported tab (${esc(r.moveFailed)}). The next check will show them as already in the app, so nothing is added twice.</b>` : ` Finished rows are now in the Imported tab.`}${r.kept ? `<br><b class="warn">${plural(r.kept, "finished row")} changed in the Sheet while this was running, so ${r.kept === 1 ? "it stays" : "they stay"} in the Assets tab. Check the Sheet again to see ${r.kept === 1 ? "it" : "them"}.</b>` : ""}</p>
            <div class="form-actions">${r.problemText ? `<button type="button" class="btn" id="si-copy">Copy the ${r.problems} problem row${r.problems === 1 ? "" : "s"}</button>` : ""}<button type="button" class="btn btn-primary" data-close>Close</button></div>`;
        const c = $("si-copy"); if (c) c.onclick = async () => { try { await navigator.clipboard.writeText(r.problemText); toast("Copied"); } catch (e) { toast("Couldn't copy", "err"); } };
    }
}

async function siSaveSetup() {
    if (!siMaySource() || si.busy) return;
    const admin = isPrimary(), url = admin ? ($("si-url").value || "").trim() : siUrl(), sheet = ($("si-sheet").value || "").trim();
    si.err = "";
    if (!url && !admin) { si.err = "The import script has not been set up yet. Ask the Primary Admin."; return siRender(); }
    if (admin && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { si.err = "The script address should look like https://script.google.com/macros/s/…/exec"; return siRender(); }
    if (!/\/spreadsheets\/d\/[\w-]{20,}/.test(sheet)) { si.err = "That does not look like a Google Sheet link."; return siRender(); }
    si.busy = true;
    try {
        await commitOps([{ op: "merge", col: "settings", id: "app", data: { ...(admin ? { sheetImportUrl: url } : {}), [si.kind === "general" ? "sheetImportGeneral" : "sheetImportDetailed"]: sheet, updatedBy: myEmail(), updatedAt: nowIso() } }, makeLog("Sheet import setup changed", null, [], `${siKindLabel(si.kind)} Sheet`)]);
        if (!settings.app) settings.app = {};
        if (admin) settings.app.sheetImportUrl = url;
        settings.app[si.kind === "general" ? "sheetImportGeneral" : "sheetImportDetailed"] = sheet;
        si.busy = false; si.step = "ready"; siRender();
        siCheck();
    } catch (e) { si.busy = false; si.err = friendlyError(e); siRender(); }
}

// Turn the rows the script read into a plan: which to add, which are already in, which need fixing.
function siBuildPlan(kind, headers, rows, truncated) {
    const label = siKindLabel(kind), hdr = [...headers, "Type"];
    const yearCol = headers.findIndex(h => HEADER_ALIASES[String(h).toLowerCase().replace(/[^a-z]/g, "")] === "yearOfPurchase");
    const catLimit = !isAdmin() && pList("editCats").length ? pList("editCats") : null;
    const seeLimit = seesAllStock() ? null : pList("viewCats");   // v6.4: assets in other categories aren't held here, so can't be matched
    const have = new Set(inventory.map(a => `${lc(dv(a.brand))}|${lc(dv(a.model))}|${lc(dv(a.serialNo))}`));
    const haveGen = new Set(inventory.filter(isGeneral).map(a => `${lc(dv(a.brand))}|${lc(dv(a.model))}|${lc(dv(a.itemSpace))}|${lc(dv(a.itemLocation))}`));
    const plan = { total: rows.length, truncated, add: [], there: [], problems: [], notes: [] };
    const good = [];
    const seenSerial = new Map();
    rows.forEach(r => {
        const conv = csvRowsToItems([hdr, [...r.c, label]]);
        const note = (text, skip) => plan.notes.push({ n: r.n, text, skip });
        if (!conv.items.length) { plan.problems.push(r); return note("No brand or model", true); }
        const item = conv.items[0];
        if (catLimit && !catLimit.includes(item.category)) { plan.problems.push(r); return note(`You can't add to the category “${item.category}”`, true); }
        if (seeLimit && !seeLimit.includes(item.category)) { plan.problems.push(r); return note(`You can't see the category “${item.category}”. Ask an Admin to import this row`, true); }
        if (kind === "detailed" && item.serialNo) {
            const k = `${lc(item.brand)}|${lc(item.model)}|${lc(item.serialNo)}`;
            if (seenSerial.has(k)) { plan.problems.push(r); return note(`Same serial as row ${seenSerial.get(k)} (${item.brand} ${item.model})`, true); }
            seenSerial.set(k, r.n);
        }
        const warn = [], typed = (importNote.get(item) || {}).qty;
        if (kind === "general" && typed && !(parseInt(typed, 10) >= 1)) { plan.problems.push(r); return note(`Quantity ${typed}: enter 1 or more, or leave the row out if there are none`, true); }
        if (NEEDS_FORM.includes(item.condition)) { warn.push(`says ${item.condition}, added as To Check (use a ${item.condition === "Faulty" ? "fault report" : "loan"} for that)`); }
        if (conv.fixedCondition) warn.push("condition not recognised, set to To Check");
        if (yearCol >= 0 && String(r.c[yearCol] || "").trim() && !/^\d{4}$/.test(String(r.c[yearCol]).trim())) warn.push(`year “${String(r.c[yearCol]).trim()}” is not a year, left blank`);
        if (kind === "general" && haveGen.has(`${lc(item.brand)}|${lc(item.model)}|${lc(item.itemSpace)}|${lc(item.itemLocation)}`)) warn.push("an item with the same brand, model and place already exists (this is added as another entry)");
        good.push({ r, item, warn });
    });
    const ids = importIds(good.map(g => g.item));
    const idSet = new Set(inventory.map(a => a.id));
    good.forEach((g, i) => {
        g.id = ids[i];
        const dupSerial = kind === "detailed" && g.item.serialNo && have.has(`${lc(g.item.brand)}|${lc(g.item.model)}|${lc(g.item.serialNo)}`);
        if (idSet.has(g.id) || dupSerial) {
            plan.there.push(g.r);
            if (kind === "general") plan.notes.push({ n: g.r.n, text: "already in the catalogue, not added. If this is a second delivery, raise the item's quantity instead", skip: false });
            return;
        }
        if (NEEDS_FORM.includes(g.item.condition)) g.item = { ...g.item, condition: "To Check" };
        plan.add.push(g);
        if (g.warn.length) plan.notes.push({ n: g.r.n, text: g.warn.join("; "), skip: false });
    });
    plan.notes.sort((a, b) => a.n - b.n);
    return plan;
}

async function siCheck() {
    if (si.busy) return;
    if (stockNotReady()) { si.err = stockNotReady(); return siRender(); }   // v6.4: an empty stock list would show every row as new
    si.busy = true; si.step = "checking"; si.err = ""; siRender(); const gen = si.gen;
    try {
        const out = await siCall("read");
        if (gen !== si.gen) return;
        if (!out.rows.length) { si.busy = false; si.step = "ready"; si.err = "No rows are waiting in the Assets tab."; return siRender(); }
        si.plan = siBuildPlan(si.kind, out.headers, out.rows, out.truncated);
        si.step = "preview";
    } catch (e) { if (gen !== si.gen) return; si.step = siSetupDone() ? "ready" : "setup"; si.err = e.message; }
    si.busy = false; siRender();
}

async function siAdd() {
    if (si.busy || !si.plan) return;
    const p = si.plan, k = si.kind;
    if (!siCan(k)) return;
    if (stockNotReady()) { si.err = stockNotReady(); return siRender(); }
    const all = p.add.length;
    let share = 0;
    try { share = all ? await importShare(all) : 0; } catch (e) { si.err = friendlyError(e); return siRender(); }
    if (all && !share) return;
    if (share < all) { p.add = p.add.slice(0, share); p.later = all - share; }      // the rest stays in the Sheet for the next day
    let saving = 0;       // taken from today's allowance, not saved yet
    si.busy = true; si.step = "adding"; si.err = ""; si.progress = `Adding 0 of ${p.add.length}…`; siRender(); const gen = si.gen;
    try {
        if (p.add.length) {
            const stamp = meta();
            const ops = p.add.map(g => ({ op: "set", col: "inventory", id: g.id, data: { ...g.item, ...(g.item.software ? { softwareAt: nowIso() } : {}), ...(g.item.ips ? { ipsAt: nowIso() } : {}), ...stamp } }));
            ops.push(makeLog("Assets imported", { label: `Google Sheet (${siKindLabel(k)})` }, [], `${p.add.length} rows from a Google Sheet`));
            const big = Backup.bigImport(p.add.length);
            await importTake(p.add.length); saving = p.add.length;
            await commitOps(ops, { fullBackup: big === "full", onProgress: (done, all) => { saving = all - done; si.progress = `Adding ${done.toLocaleString()} of ${all.toLocaleString()}…`; if (gen === si.gen) siRender(); } });
            saving = 0; importUsed(p.add.length);
            bigImportToast(big, p.add.length);
            if (p.later) toast(`${p.later.toLocaleString()} rows are left in the Sheet. Check the Sheet again after ${quotaResetText()} to add them.`, "", Infinity);
        }
        let moveFailed = "", kept = 0;
        try {
            const mv = await siCall("done", { rows: [...p.add.map(g => ({ n: g.r.n, sig: g.r.sig, result: g.warn.length ? "Added with warning" : "Added" })), ...p.there.map(r => ({ n: r.n, sig: r.sig, result: "Already there" }))] });
            kept = (mv && +mv.kept) || 0;
        } catch (e) { moveFailed = e.message; }
        if (gen !== si.gen) { toast(`Imported ${p.add.length} assets`); return; }
        si.result = { added: p.add.length, there: p.there.length, problems: p.problems.length, moveFailed, kept,
            problemText: p.notes.filter(n => n.skip).map(n => `Row ${n.n}: ${n.text}`).join("\n") };
        si.step = "done";
    } catch (e) {
        console.error(e);
        if (saving > 0 && !e.unsure) importGiveBack(saving);
        si.step = "preview"; si.err = `Stopped: ${friendlyError(e)} Nothing is added twice, so check the Sheet again to finish.`;
    }
    si.busy = false; siRender();
}

// ---------- demo mode: a fake Sheet so the screens can be tried and tested without Google ----------
const siDemoSheets = {};
function siDemoCall(action, x) {
    const k = x.kind || si.kind;
    const D = siDemoSheets[k] || (siDemoSheets[k] = {
        headers: k === "general" ? ["Category", "Brand", "Model", "Qty", "Item space", "Condition"] : ["Category", "Brand", "Model", "Serial No.", "Item space", "Condition", "Year of Purchase"],
        rows: (k === "general"
            ? [["Cables", "Neutrik", "XLR 5m", "40", "Cable Store", "Available"], ["Cables", "Canare", "Speakon 10m", "12", "Cable Store", ""], ["Clamps", "", "", "25", "Rigging", ""]]
            : [["Mics", "Shure", "SM58", "SN-1001", "Sound Store", "Available", "2022"], ["Mics", "Shure", "SM58", "SN-1002", "Sound Store", "Brokn", "20233"], ["Mics", "Shure", "SM58", "SN-1002", "Sound Store", "", ""], ["", "", "", "", "", "", ""], ["Mics", "", "", "SN-9", "", "", ""]]).map((c, i) => ({ n: i + 2, c })),
        moved: []
    });
    const sg = r => r.c.join("\u0001");
    switch (action) {
        case "read": return { ok: true, title: "Demo Sheet", headers: D.headers, rows: D.rows.filter(r => r.c.some(v => String(v).trim())).map(r => ({ n: r.n, c: r.c, sig: sg(r) })), truncated: false };
        case "done": { const ns = new Set((x.rows || []).map(r => r.n)); D.moved.push(...D.rows.filter(r => ns.has(r.n))); D.rows = D.rows.filter(r => !ns.has(r.n)); return { ok: true, moved: ns.size, kept: 0 }; }
        default: throw new Error("Unknown action");
    }
}
