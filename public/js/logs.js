// =====================================================================
// Log History: filterable audit trail, PDF export, reset (primary admin only)
// =====================================================================
function logLocalDay(l) { const d = new Date(l.at); return isNaN(d) ? String(l.at).slice(0, 10) : localDate(d); }

function logFilters() {
    return { q: lc($("log-search").value).trim(), act: $("log-action").value, from: $("log-from").value, to: $("log-to").value };
}

function filterLogs(list, f) {
    return list.filter(l => {
        const day = logLocalDay(l);
        if (f.act !== "ALL" && l.action !== f.act) return false;
        if (f.from && day < f.from) return false;
        if (f.to && day > f.to) return false;
        if (!f.q) return true;
        return [l.by, l.byName, l.action, l.assetLabel, l.category, l.note, ...(l.changes || []).map(c => `${c.field} ${c.from} ${c.to}`)].map(lc).join(" ").includes(f.q);
    });
}

// ---------- paging ----------
// Only the newest LOG_PAGE entries are live (1 read each when the app opens). "Load older" reads the next
// LOG_PAGE (1 read each). Entries that slide out of the live page as new ones arrive are kept in `logOlder`.
const LOG_PAGE = 50;
let logLive = [], logOlder = new Map(), logNoMore = false, logLoading = false, logStarted = false, logWatch = null;
function resetLogPages() { logLive = []; logOlder = new Map(); logNoMore = false; logLoading = false; logs = []; logStarted = false; }
// Opening the app costs no log reads, and neither does opening this page: the newest page only starts listening when someone
// presses "Load newest 50 entries" (v5.11), so a stray click can't cost 50 reads.
function startLogs() {
    if (logStarted || !logWatch || !tabOn("logs")) return;
    logStarted = true;
    logWatch();
}
function mergeLogs() {
    const ids = new Set(logLive.map(l => l.id));
    logs = logLive.concat([...logOlder.values()].filter(l => !ids.has(l.id))).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
function onLiveLogs(rows) {
    const oldest = rows.length ? rows[rows.length - 1].at : "";
    const keep = new Set(rows.map(r => r.id));
    // Entries that dropped off the bottom of the live page (pushed out by newer ones) stay on screen.
    logLive.forEach(l => { if (!keep.has(l.id) && oldest && String(l.at) <= String(oldest)) logOlder.set(l.id, l); });
    if (!logOlder.size) logNoMore = rows.length < LOG_PAGE;   // the live page holds everything there is
    logLive = rows;
    mergeLogs();
}
async function loadOlderLogs() {
    if (logLoading || logNoMore || !logs.length) return;
    logLoading = true; renderLogs();
    try {
        // v6.8 (H10): many entries can share one time (a big save writes them together), so ask from that time on (<=)
        // and read past the ones already here: every page so far is the start of the same order, so those are the
        // first `held` of the answer and the rest are up to LOG_PAGE new ones. Nothing is skipped and nothing shows
        // twice. Costs `held` extra reads per press (usually 1).
        const oldest = logs[logs.length - 1].at, held = logs.filter(l => l.at === oldest).length;
        const more = await store.getAll("logs", { where: [["at", "<=", oldest]], orderBy: ["at", "desc"], limit: LOG_PAGE + held });
        const had = new Set(logs.map(l => l.id)), fresh = more.filter(l => !had.has(l.id));
        fresh.forEach(l => logOlder.set(l.id, l));
        if (more.length < LOG_PAGE + held || !fresh.length) logNoMore = true;   // the end, and never a button that finds nothing new
        mergeLogs();
    } catch (err) { toast(friendlyError(err), "err"); }
    logLoading = false;
    renderLogs();
}

// ---------- one asset's history (v7.3) ----------
// Nothing is read until the History button is pressed; then the newest 20 entries of that asset (1 read each).
const ASSET_HIST = 20;
const canSeeHistory = () => can("catalogue", "history") && seesAllStock();
const changesHtml = list => (list || []).filter(c => canViewCol(c.field)).map(c => `<div class="chg"><span>${esc(FIELD_LABEL[c.field] || c.field)}</span> <s>${esc(c.from || "∅")}</s> → <b>${esc(c.to || "∅")}</b></div>`).join("");
function openAssetHistory(id) {
    const a = assetById(id);
    if (!a || !canSeeHistory()) return;
    let rows = [], end = false, busy = false, failed = "";
    const root = showModal({ title: `History · ${esc(assetLabel(a))}`, size: "lg", body: `<div id="ah-list"></div>` });
    const draw = () => {
        const host = root.querySelector("#ah-list");
        if (!host) return;
        host.innerHTML = (rows.length ? `<ol class="hist-list">${rows.map(l => `<li><div><span class="log-action ${actionClass(String(l.action || ""))}">${esc(l.action)}</span> <span class="muted small">${fmtDateTime(l.at)} · ${esc(l.byName || l.by || "")}${l.byName && l.by ? ` (${esc(l.by)})` : ""}</span></div>
                ${changesHtml(l.changes)}${l.note ? `<p class="desc">${esc(l.note)}</p>` : ""}</li>`).join("")}</ol>` : busy ? "" : failed ? "" : `<div class="empty-state">Nothing is recorded for this asset yet.</div>`)
            + (failed ? `<p class="error-msg">${esc(failed)}</p>` : "")
            + (busy ? `<p class="muted">Loading…</p>` : end && !failed ? `<p class="muted small">${rows.length ? `That is everything on record. This asset's history starts on ${fmtDateTime(rows[rows.length - 1].at)}. ` : ""}Condition, location and quantity changes, loans, repairs and check reports are recorded. Small edits such as remarks are not, and an import is recorded once for the whole file.</p>`
                : `<button type="button" class="btn" id="ah-more">${failed ? "Try again" : `Load ${ASSET_HIST} older`}</button>`);
    };
    const load = async () => {
        if (busy) return;
        busy = true; failed = ""; draw();
        try {
            const last = rows.length ? rows[rows.length - 1].at : "", held = rows.filter(l => l.at === last).length;     // several can share one time (see loadOlderLogs)
            const more = await store.getAll("logs", { where: [["assetId", "==", id], ...(last ? [["at", "<=", last]] : [])], orderBy: ["at", "desc"], limit: ASSET_HIST + held });
            const had = new Set(rows.map(l => l.id)), fresh = more.filter(l => !had.has(l.id));
            rows = rows.concat(fresh);
            end = more.length < ASSET_HIST + held || !fresh.length;
        } catch (err) { console.error(err); failed = /index/i.test(String(err && err.message)) ? "The database index for this list isn't ready yet. An Admin adds it once, see the update guide." : friendlyError(err); }
        busy = false; draw();
    };
    root.addEventListener("click", e => { if (e.target.closest("#ah-more")) load(); });
    load();
}

const actionClass = a => /deleted|replaced|reject|reset|disabled|missing|cancel/i.test(a) ? "danger"
    : /^maint|repair|in-house/i.test(a) ? "maint" : /^loan/i.test(a) ? "loan" : /^show/i.test(a) ? "show" : "";

function renderLogs() {
    const body = $("log-list");
    if (!body || !tabOn("logs")) return;
    if (!logStarted) {
        body.innerHTML = `<tr><td colspan="6" class="empty-cell">The history isn't loaded yet, so opening this page costs no reads.<br><button type="button" class="btn btn-primary" id="log-start">Load newest ${LOG_PAGE} entries</button></td></tr>`;
        const more = $("log-more"); if (more) more.classList.add("hidden");
        $("log-footnote").textContent = "";
        return;
    }
    const sel = $("log-action");
    const cur = sel.value;
    const actions = uniq(logs.map(l => l.action)).sort();
    sel.innerHTML = `<option value="ALL">All actions</option>` + actions.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
    sel.value = actions.includes(cur) ? cur : "ALL";

    const list = filterLogs(logs, logFilters());
    const shown = list.slice(0, 1000);        // (was 300: older ones that had been loaded never showed)
    body.innerHTML = shown.length ? shown.map(l => `<tr>
        <td class="nowrap">${fmtDateTime(l.at)}</td>
        <td><div class="who">${esc(l.byName || l.by)}<span>${esc(l.by)}</span></div></td>
        <td><span class="log-action ${actionClass(String(l.action || ""))}">${esc(l.action)}</span></td>
        <td>${l.assetLabel ? `<b>${esc(l.assetLabel)}</b>` : "—"}${l.category ? `<div class="muted small">${esc(l.category)}</div>` : ""}</td>
        <td>${(l.changes || []).length ? l.changes.map(c => `<div class="chg"><span>${esc(FIELD_LABEL[c.field] || c.field)}</span> <s>${esc(c.from || "∅")}</s> → <b>${esc(c.to || "∅")}</b></div>`).join("") : `<span class="muted small">—</span>`}</td>
        <td class="desc">${esc(l.note)}</td>
    </tr>`).join("") : `<tr><td colspan="6" class="empty-cell">No log entries${logs.length ? " match these filters" : " yet"}</td></tr>`;
    const more = $("log-more");
    if (more) {
        more.classList.toggle("hidden", logNoMore || !logs.length);
        more.disabled = logLoading;
        more.textContent = logLoading ? "Loading…" : `Load ${LOG_PAGE} older entries`;
    }
    $("log-footnote").textContent = `Showing ${shown.length} of ${list.length} matching entries · ${logs.length} newest loaded`
        + (logNoMore ? " (that's everything)." : ". Search and filters only look through loaded entries; load older ones to go further back.");
}

document.addEventListener("click", e => { if (e.target.closest("#log-start")) { startLogs(); renderLogs(); } });

// ---------- PDF ----------
// P6: every entry in the PDF is 1 read, so it starts with 30 days and never takes more than a fifth of the day's free reads.
const PDF_DAYS = 30, PDF_MAX = 10000;
function openLogPdf() {
    if (!can("logs", "pdf") || !tabOn("logs")) return;
    const f = logFilters();
    const filtered = f.q || f.act !== "ALL" || f.from || f.to;
    showModal({
        title: "Download Activity Log (PDF)", size: "sm", body: `
        <form id="pdf-form" class="form-stack" novalidate>
            <div class="field"><label>What to include</label>
                <label class="radio-row"><input type="radio" name="pdf-scope" value="filtered" ${filtered ? "checked" : "disabled"}> Current filters${f.from || f.to ? " (reads only the chosen dates)" : ""}</label>
                <label class="radio-row"><input type="radio" name="pdf-scope" value="recent" ${filtered ? "" : "checked"}> The last ${PDF_DAYS} days</label>
                <label class="radio-row"><input type="radio" name="pdf-scope" value="all"> The newest ${PDF_MAX.toLocaleString("en-SG")} entries at most <span id="pdf-count" class="muted small"></span></label>
            </div>
            <p class="muted small">The PDF reads every entry it includes from the database (1 read each), not just the ones on screen.</p>
            <label class="radio-row"><input type="checkbox" id="pdf-changes" checked> Include field changes</label>
            <p id="pdf-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Download PDF</button></div>
        </form>`,
        onMount(root) {
            if (store.count) store.count("logs").then(n => {
                const el = root.querySelector("#pdf-count");
                if (el && n != null) el.textContent = `· ${n.toLocaleString("en-SG")} entries so far, about ${Math.min(n, PDF_MAX).toLocaleString("en-SG")} reads`;
            }).catch(() => {});
            onSubmit(root.querySelector("#pdf-form"), async e => {
                e.preventDefault();
                const btn = root.querySelector("button[type=submit]");
                btn.disabled = true; btn.textContent = "Building…";
                try {
                    const scope = root.querySelector("input[name=pdf-scope]:checked").value;
                    const all = await store.getAll("logs", { ...logPdfQuery(scope === "filtered" ? f : scope === "recent" ? { from: addDays(-PDF_DAYS) } : null), limit: PDF_MAX });
                    const rows = scope === "filtered" ? filterLogs(all, f) : all;
                    if (!rows.length) throw new Error("There are no log entries to export.");
                    await buildLogPdf(rows, { filters: scope === "filtered" ? f : null, changes: root.querySelector("#pdf-changes").checked });
                    closeDynModal();
                    toast(`PDF ready · ${rows.length} entries`);
                } catch (er) {
                    console.error(er);
                    const p = root.querySelector("#pdf-error"); p.textContent = friendlyError(er); p.classList.remove("hidden");
                    btn.disabled = false; btn.textContent = "Download PDF";
                }
            });
        }
    });
}

// With a date filter, read only those days (a day's margin each side: entries are stored in UTC).
function logPdfQuery(f) {
    const where = [];
    const shift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString();
    if (f && f.from) where.push(["at", ">=", shift(f.from, -1)]);
    if (f && f.to) where.push(["at", "<", shift(f.to, 2)]);
    return where.length ? { where, orderBy: ["at", "desc"] } : { orderBy: ["at", "desc"] };
}

async function buildLogPdf(rows, opts) {
    const f = opts.filters;
    const filterText = f ? [f.q && `search "${f.q}"`, f.act !== "ALL" && `action: ${f.act}`, f.from && `from ${f.from}`, f.to && `to ${f.to}`].filter(Boolean).join(", ") : "none (full history)";
    const r = await newReport({ title: "Activity Log report", meta: [
        `${rows.length} entries | ${pdfDate(rows[rows.length - 1].at)} - ${pdfDate(rows[0].at)}`, `Filters: ${filterText}` ] });
    r.table({
        head: [["When", "User", "Action", "Asset", ...(opts.changes ? ["Changes"] : []), "Note"]],
        body: rows.map(l => [
            pdfText(new Date(l.at).toLocaleString("en-GB", { timeZone: SG, day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" })),
            pdfText(`${l.byName || ""}\n${l.by || ""}`),
            pdfText(l.action),
            pdfText([l.assetLabel, l.category].filter(Boolean).join("\n")),
            ...(opts.changes ? [pdfText((l.changes || []).map(c => `${FIELD_LABEL[c.field] || c.field}: ${c.from || "(blank)"} -> ${c.to || "(blank)"}`).join("\n"))] : []),
            pdfText(l.note)
        ]),
        columnStyles: opts.changes
            ? { 0: { cellWidth: 30 }, 1: { cellWidth: 40 }, 2: { cellWidth: 34, fontStyle: "bold" }, 3: { cellWidth: 36 }, 4: { cellWidth: 62 }, 5: { cellWidth: "auto" } }
            : { 0: { cellWidth: 30 }, 1: { cellWidth: 46 }, 2: { cellWidth: 40, fontStyle: "bold" }, 3: { cellWidth: 48 }, 4: { cellWidth: "auto" } }
    });
    return r.save(`Log_History_${today()}.pdf`);
}

const RESET_MAX = 4000;       // a delete is 1 read and 1 write; the free plan has 20,000 writes a day for everyone
async function resetLog() {
    if (!isPrimary()) return;
    let total = null; try { total = await store.count("logs"); } catch (e) { /* not counted */ }
    const n0 = Math.min(total === null ? RESET_MAX : total, RESET_MAX), all = total !== null && total <= RESET_MAX;
    const typed = await uiConfirm({ title: "Reset Activity Log?", danger: true, confirmText: all ? "Delete all log entries" : `Delete the oldest ${n0.toLocaleString("en-SG")}`,
        message: `${all ? "This permanently deletes ALL log history from the app." : `The log has ${total === null ? "many" : total.toLocaleString("en-SG")} entries. To stay inside the free daily allowance, the oldest ${n0.toLocaleString("en-SG")} are deleted now. Press Reset again on another day for more.`} The Google Sheet backup keeps its copy.\nDownload the PDF first if you need it.`,
        input: { label: "Type RESET to confirm", match: "RESET", required: true } });
    if (!typed) return;
    try {
        const old = await store.getAll("logs", { orderBy: ["at", "asc"], limit: RESET_MAX }), n = old.length;
        for (let i = 0; i < n; i += 400) await store.commit(old.slice(i, i + 400).map(d => ({ op: "delete", col: "logs", id: d.id })));
        resetLogPages();
        await commitOps([makeLog("Log reset", null, [], `${n} entries cleared by the primary admin`)]);
        toast(`Log reset · ${n} entries removed`);
    } catch (err) { toast(friendlyError(err), "err"); }
}
