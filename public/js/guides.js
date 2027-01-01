// =====================================================================
// v5.27: Guides - PDF manuals kept in one Google Drive folder, read inside the app.
//   The guides script (apps-script/guides/Code.gs) lists the folder and hands out PDFs to signed-in people.
//   The app itself uses NO Firestore reads/writes for guides, apart from the one script address
//   saved in settings/app (already loaded for everyone) and an Admin saving it once.
//   The list and every opened PDF are kept on the device (IndexedDB): the second open is instant,
//   and an open guide still works with no signal. A phone that has not been online for 30 days locks them.
// =====================================================================
const GD_LOCK_DAYS = 30;                 // offline copies stop opening after this long without going online
const GD_FRESH_MS = 10 * 60 * 1000;      // the list is re-checked at most this often while the app stays open
const GD_AUD = { all: "Everyone", co: "Co-Admins and Admins", admin: "Admins only" };
const gd = { list: null, sel: "", open: null, at: 0, tried: 0, loading: false, err: "", locked: false, offline: false, q: "", saved: new Set(), gen: 0, prefetch: "", mgr: null, mgrLoading: false, mgrErr: "", chk: null, busy: false, demo: null, noRoom: false };

const gdUrl = () => String((settings.app && settings.app.guidesUrl) || "").trim();
const gdOn = () => store.mode !== "cloud" || !!gdUrl();
const gdUid = () => (authUser && authUser.uid) || "";
const gdCanManage = () => isAdmin() || (!!profile && can("guides", "manage"));   // v7.3: a Member too, once it is ticked for them
const gdSleep = ms => new Promise(r => setTimeout(r, ms));
const gdKeep = () => { try { return localStorage.getItem("sb_gd_keep_" + gdUid()) === "1"; } catch (e) { return false; } };
const gdLastOk = () => { try { return +localStorage.getItem("sb_gd_ok_" + gdUid()) || 0; } catch (e) { return 0; } };
const gdMarkOk = () => { try { localStorage.setItem("sb_gd_ok_" + gdUid(), String(Date.now())); } catch (e) { /* ignore */ } };
const gdWithinLock = () => Date.now() - gdLastOk() <= GD_LOCK_DAYS * 86400000;
const gdSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";

// ---------- device storage (IndexedDB) ----------
let gdDbP = null;
function gdDb() {
    if (gdDbP) return gdDbP;
    gdDbP = new Promise((res, rej) => {
        if (!window.indexedDB) return rej(new Error("no storage"));
        const r = indexedDB.open("sb_guides_v1", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("kv");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    });
    gdDbP.catch(() => { gdDbP = null; });
    return gdDbP;
}
// fn(store) -> IDBRequest; resolves to that request's result (undefined when storage is blocked)
async function gdKv(mode, fn) {
    try {
        const db = await gdDb();
        return await new Promise((res, rej) => { const t = db.transaction("kv", mode); const rq = fn(t.objectStore("kv")); t.oncomplete = () => res(rq ? rq.result : undefined); t.onerror = t.onabort = () => rej(t.error); });
    } catch (e) { return undefined; }
}
const gdGet = k => gdKv("readonly", s => s.get(k));
const gdPut = (k, v) => gdKv("readwrite", s => s.put(v, k));
const gdDel = k => gdKv("readwrite", s => s.delete(k));
const gdKeys = () => gdKv("readonly", s => s.getAllKeys()).then(k => k || []);
const gdKey = (kind, id) => `${gdUid()}|${kind}|${id}`;
async function gdWipe() {
    gd.saved = new Set();
    try { const db = await gdDb(); db.close(); } catch (e) { /* nothing open */ }
    gdDbP = null;
    try { indexedDB.deleteDatabase("sb_guides_v1"); } catch (e) { /* ignore */ }
    try { Object.keys(localStorage).filter(k => k.startsWith("sb_gd_")).forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
}
function gdReset() { gdPeopleOn = false; const nv = document.getElementById("guides-nav"); if (nv) nv.innerHTML = ""; gd.gen++; Object.assign(gd, { list: null, sel: "", open: null, at: 0, tried: 0, loading: false, err: "", locked: false, offline: false, q: "", saved: new Set(), prefetch: "", mgr: null, mgrLoading: false, mgrErr: "", chk: null, busy: false, demo: null, noRoom: false }); gdCloseReader(); }

// ---------- talking to the guides script ----------
async function gdCall(action, extra, tries) {
    if (store.mode !== "cloud") { await loadPdfMaker(); const r = gdDemoCall(action, extra || {}); gdMarkOk(); return r; }
    const url = gdUrl();
    if (!url) throw new Error("The Guides script address has not been set yet.");
    const idToken = await store.getIdToken();
    if (!idToken) throw new Error("Not signed in");
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), action === "get" ? 90000 : 30000) : null;
    let out;
    try {
        // text/plain body = "simple" request: Apps Script needs no extra browser handshake, so it is faster.
        const res = await fetch(url, { method: "POST", body: JSON.stringify({ idToken, action, ...(extra || {}) }), signal: ctl ? ctl.signal : undefined });
        if (ReadStats.script) ReadStats.script("guides", 1);   // v6.8 R9: the script reads the caller's profile (kept 5 minutes there)
        out = await res.json();
    } catch (e) {
        const err = new Error(e && e.name === "AbortError" ? "The Guides script took too long to answer." : "Couldn't reach the Guides script. Check your connection.");
        err.net = true; throw err;
    } finally { if (timer) clearTimeout(timer); }
    if (!out || !out.ok) {
        if (out && out.busy && (tries || 0) < 2) { await gdSleep(1500); return gdCall(action, extra, (tries || 0) + 1); }
        throw new Error((out && out.error) || "The Guides script said no.");
    }
    gdMarkOk();
    return out;
}
const gdB64 = b64 => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

// ---------- list: instant from the device, then quietly checked ----------
const gdCacheKey = () => gdKey("list", "r");
async function gdLoad(force) {
    if (gd.loading || !gdOn() || !gdUid()) return;
    gd.loading = true; gd.err = ""; gd.tried = Date.now(); const gen = gd.gen;
    if (!gd.list) {
        const c = await gdGet(gdCacheKey());
        if (gen !== gd.gen) return;
        if (c && c.out && gdWithinLock()) { gd.list = c.out; gd.at = c.at || 0; gd.cached = true; gdPaint(); }
    }
    try {
        const out = await gdCall("list", { have: force ? "" : gd.list && gd.list.ver || "" });
        if (gen !== gd.gen) return;
        if (out.same && gd.list) { gd.list.me = out.me; }
        else gd.list = out;
        gd.at = Date.now(); gdPut(gdCacheKey(), { out: gd.list, at: gd.at });
        gd.cached = false; gd.offline = false; gd.locked = false;
        await gdRefreshSaved(gen);
        if (gen === gd.gen && gdKeep()) gdPrefetch();
    } catch (e) {
        if (gen !== gd.gen) return;
        gd.err = e.message; gd.offline = !!e.net;
        if (e.net && !gd.list && !gdWithinLock() && gdLastOk()) gd.locked = true;
    }
    gd.loading = false;
    gdPaint();
}
window.addEventListener("online", () => { if (gd.locked && appRunning) gdLoad(); });
// On sign-in: draw the menu from this device's saved list at once; ask the script only when that list is over an hour old (or missing).
async function gdBoot() {
    if (!gdOn() || !tabOn("guides") || !gdUid()) return;
    const gen = gd.gen, c = await gdGet(gdCacheKey());
    if (gen !== gd.gen) return;
    if (c && c.out && gdWithinLock()) {
        gd.list = c.out; gd.at = c.at || 0; gdNavRender();
        if (Date.now() - gd.at > 3600000) gdLoad();
    } else gdLoad();
}
// Which guides have an up-to-date copy on this device; forget copies of guides that were removed or hidden.
async function gdRefreshSaved(gen) {
    const keys = await gdKeys();
    if (gen !== gd.gen) return;
    const pre = gdKey("pdf", "");
    const byId = new Map(gdAllGuides(gd.list).map(g => [g.id, g]));
    const saved = new Set();
    for (const k of keys.filter(k => typeof k === "string" && k.startsWith(pre))) {
        const id = k.slice(pre.length), g = byId.get(id);
        if (!g) { gdDel(k); gdDel(gdKey("pdfmeta", id)); continue; }
        const meta = await gdGet(gdKey("pdfmeta", id));
        if (meta && meta.ver === g.ver) saved.add(id);
    }
    gd.saved = saved;
}
const gdAllGuides = l => ((l && l.sections) || []).flatMap(s => s.guides);

// ---------- PDF bytes: from this device if current, else from the script ----------
async function gdBytes(g) {
    const meta = await gdGet(gdKey("pdfmeta", g.id));
    if (meta && meta.ver === g.ver && gdWithinLock()) {
        const b = await gdGet(gdKey("pdf", g.id));
        if (b) return new Uint8Array(b);
    }
    const out = await gdCall("get", { id: g.id });
    const bytes = gdB64(out.b64);
    // v7.3.2: only say "saved" once this device has really kept it (a full or private phone can refuse without a word)
    const kept = await gdPut(gdKey("pdf", g.id), bytes.buffer.slice(0)) !== undefined && await gdPut(gdKey("pdfmeta", g.id), { ver: out.ver || g.ver, at: Date.now() }) !== undefined;
    if (kept) { gd.saved.add(g.id); gd.noRoom = false; } else gd.noRoom = true;
    gdPaint();
    return bytes;
}
let gdPrefetching = false;
async function gdPrefetch(manual) {
    if (gdPrefetching || !gd.list) return;
    gdPrefetching = true; const gen = gd.gen; let failed = 0;
    const todo = gdAllGuides(gd.list).filter(g => !g.tooBig && !gd.saved.has(g.id));
    try {
        for (let i = 0; i < todo.length; i++) {
            if (gen !== gd.gen || !navigator.onLine) break;
            gd.prefetch = `Saving guides to this device… ${i + 1} of ${todo.length}`; gdPaint();
            try { await gdBytes(todo[i]); if (gd.noRoom) { failed = todo.length - i; break; } } catch (e) {
                if (/^Too many requests/.test(e.message)) { failed = todo.length - i; if (manual) toast(`The rest are saved later. ${e.message}`, "err"); break; }      // asking on only uses them up
                failed++; if (manual) toast(`Couldn't save "${todo[i].name}": ${e.message}`, "err"); }
        }
    } finally { gdPrefetching = false; if (gen === gd.gen) { gd.prefetch = ""; gdPaint(); if (gd.noRoom) toast("This device has no room to keep the guides. They still open when you are online.", "err"); else if (manual && !failed) toast("Guides saved on this device"); else if (manual) toast(`${failed} of ${todo.length} guides could not be saved`, "err"); } }
}

// ---------- the menu and the Guides page ----------
const gdPathOf = x => (x.path || [x.name]).join(" › ");
const gdKids = (l, id) => l.sections.filter(x => (x.parent || "") === id);
const gdTotal = (l, x) => x.guides.length + gdKids(l, x.id).reduce((n, k) => n + gdTotal(l, k), 0);
function gdPaint() {
    gdNavRender();
    if (!appRunning) return;
    if (currentView === "guides") renderGuides(); else if (currentView === "guidesmanage") renderGuidesManage();
}
// Side menu: every Drive folder is an item that opens to show its guides and the folders inside it.
function gdNavRender() {
    const box = $("guides-nav"), grp = document.querySelector('.nav-group[data-group="guides"]');
    if (!box) return;
    const l = gd.list;
    if (!l || !l.folderSet || !tabOn("guides")) { box.innerHTML = ""; if (grp) grp.classList.add("hidden"); setBadge("badge-guides", 0); return; }
    if (grp) grp.classList.remove("hidden");
    setBadge("badge-guides", gdCanManage() ? (l.me && l.me.problems) || 0 : 0);
    if (!gd.open) gd.open = new Set();
    const node = (x, depth) => {
        const k = gdKids(l, x.id), op = gd.open.has(x.id);
        const mine = `<button type="button" class="gd-nav-item folder${currentView === "guides" && gd.sel === x.id ? " on" : ""}" style="padding-left:${0.7 + depth * 0.8}rem" data-gdnav="${esc(x.id)}"><span class="gd-caret">${k.length || x.guides.length ? (op ? "▾" : "▸") : ""}</span><span class="gd-nav-name">${esc(x.name)}</span><span class="gd-count">${gdTotal(l, x)}</span></button>`;
        if (!op) return mine;
        return mine + x.guides.map(g => `<button type="button" class="gd-nav-item guide" style="padding-left:${1.6 + depth * 0.8}rem" data-gdopen="${esc(g.id)}">${esc(g.name)}</button>`).join("") + k.map(c => node(c, depth + 1)).join("");
    };
    box.innerHTML = gdKids(l, "").map(x => node(x, 0)).join("");
}
document.addEventListener("click", e => {
    const t = e.target.closest && e.target.closest("[data-gdnav], [data-gdopen]");
    if (!t || !gd.list) return;
    if (t.dataset.gdopen) { const g = gdAllGuides(gd.list).find(x => x.id === t.dataset.gdopen); if (g) { $("app-screen").classList.remove("nav-open"); if (currentView !== "guides") switchView("guides"); gdOpenReader(g); } return; }
    if (!gd.open) gd.open = new Set();
    const id = t.dataset.gdnav;
    if (gd.sel === id && currentView === "guides") gd.open.has(id) ? gd.open.delete(id) : gd.open.add(id);
    else { gd.sel = id; gd.open.add(id); }
    if ($("gd-search")) $("gd-search").value = "";
    if (currentView !== "guides") switchView("guides"); else renderGuides();
    gdNavRender();
});

function renderGuides() {
    if (!$("view-guides") || !tabOn("guides")) return;
    const mgr = gdCanManage();
    document.querySelectorAll("#view-guides .gd-manage-only").forEach(b => b.classList.toggle("hidden", !mgr));
    const body = $("gd-body"), st = $("gd-status");
    if (!gdOn()) {
        st.classList.add("hidden");
        body.innerHTML = `<div class="empty-state">${isAdmin() ? `Guides aren't switched on yet. Open <b>Manage guides</b> to connect them.` : `Guides aren't switched on yet. Ask an Admin.`}</div>`;
        return;
    }
    // Load when never tried; re-check a list we already hold every 10 minutes. After a failure with nothing to show, wait for "Try again".
    if (!gd.loading && !gd.locked && (!gd.tried || (gd.list && Date.now() - gd.tried > GD_FRESH_MS))) gdLoad();
    const msgs = [];
    if (gd.locked) msgs.push(`<b>Guides are locked.</b> This device has not been online for ${GD_LOCK_DAYS} days. Connect to the internet once to open them again. <button type="button" class="btn btn-sm" data-do="gdLoad">Try again</button>`);
    else if (gd.err && gd.list) msgs.push(`Showing the saved list. ${esc(gd.err)}`);
    if (gd.prefetch) msgs.push(esc(gd.prefetch));
    st.innerHTML = msgs.join("<br>");
    st.classList.toggle("hidden", !msgs.length);
    st.classList.toggle("warn", !!(gd.locked || gd.err));
    if ($("gd-keep")) $("gd-keep").checked = gdKeep();
    $("gd-foot").classList.toggle("hidden", !gd.list);
    if (gd.locked) { body.innerHTML = ""; $("gd-title").textContent = "Guides"; return; }
    if (!gd.list) {
        $("gd-title").textContent = "Guides";
        body.innerHTML = gd.loading ? `<div class="empty-state">Loading guides…</div>` : `<div class="empty-state">${esc(gd.err || "No guides yet.")}<br><button type="button" class="btn btn-sm" data-do="gdLoad" style="margin-top:.6rem">Try again</button></div>`;
        return;
    }
    Fav.paint("guide");
    const l = gd.list, secs = l.sections, byId = new Map(secs.map(x => [x.id, x]));
    if (!l.folderSet) { $("gd-title").textContent = "Guides"; body.innerHTML = `<div class="empty-state">No guides folder has been chosen yet.${mgr ? " Open Manage guides." : " Ask an Admin."}</div>`; return; }
    if (!secs.some(x => x.guides.length)) { $("gd-title").textContent = "Guides"; body.innerHTML = `<div class="empty-state">No guides have been shared with you yet.</div>`; return; }
    const q = lc(($("gd-search").value || "").trim());
    const card = (g, x) => `
        <button type="button" class="gd-card" data-gd="${esc(g.id)}"${g.tooBig ? " disabled" : ""}>
            <span class="gd-pdf" aria-hidden="true">${g.doc ? "DOC" : "PDF"}</span>
            <span class="gd-card-main"><span class="gd-name">${esc(g.name)}${g.tooBig ? ` <span class="gd-chip bad">too big to open</span>` : ""}${mgr && g.overdue ? ` <span class="gd-chip warn">review due</span>` : ""}</span>
            <span class="gd-meta">${x ? esc(gdPathOf(x)) + " · " : ""}${g.doc ? "Google Doc" : gdSize(g.size)} · Updated ${esc(sgDate(new Date(g.updated).toISOString()))}${gd.saved.has(g.id) ? ` · <span class="gd-saved">saved on this device</span>` : ""}</span></span>
            ${mgr ? gdPill(g.lbl) : ""}
        </button>`;
    if (q) {                      // searching: one flat list across every folder
        $("gd-title").textContent = "Search results"; $("gd-sub").textContent = "";
        const hits = secs.flatMap(x => x.guides.filter(g => lc(g.name + " " + gdPathOf(x)).includes(q)).map(g => [g, x]));
        body.innerHTML = hits.length ? `<div class="gd-cards">${hits.map(([g, x]) => card(g, x)).join("")}</div>` : `<div class="empty-state">Nothing matches.</div>`;
        return;
    }
    if (!gd.sel || !byId.has(gd.sel)) gd.sel = (secs.find(x => !x.parent && gdTotal(l, x)) || secs[0]).id;
    const cur = byId.get(gd.sel), ck = gdKids(l, cur.id);
    $("gd-title").textContent = cur.name;
    $("gd-sub").textContent = (cur.path && cur.path.length > 1 ? gdPathOf(cur) + ". " : "") + (mgr ? "Editors also see hidden and restricted guides, marked on the right." : "Tap a guide to read it here. Opened guides are kept on this device.");
    // This folder's own guides, then every folder inside it as a headed group with its guides (any depth).
    const group = (x, depth) => {
        const k = gdKids(l, x.id);
        return k.map(c => `<div class="gd-grp" style="margin-top:1.2rem"><h3 class="gd-grp-h" data-gdnav="${esc(c.id)}" style="margin:0 0 .5rem;font-size:${depth ? 0.95 : 1.05}rem;cursor:pointer">${esc(c.name)} <span class="muted small">(${gdTotal(l, c)})</span></h3>${c.guides.length ? `<div class="gd-cards">${c.guides.map(g => card(g)).join("")}</div>` : ""}${group(c, depth + 1)}</div>`).join("");
    };
    body.innerHTML = (cur.guides.length ? `<div class="gd-cards">${cur.guides.map(g => card(g)).join("")}</div>` : (ck.length ? "" : `<div class="empty-state">No guides directly in here.</div>`)) + group(cur, 0);
}
const gdPill = lbl => `<span class="gd-pill${lbl === "Everyone" ? "" : lbl === "Hidden" || lbl === "Not shared yet" ? " hid" : " lock"}">${lbl === "Everyone" ? "" : lbl === "Hidden" || lbl === "Not shared yet" ? "◌ " : "🔒︎ "}${esc(lbl || "")}</span>`;
document.addEventListener("click", e => {
    const row = e.target.closest && e.target.closest("#gd-body [data-gd]");
    if (!row || !gd.list) return;
    const g = gdAllGuides(gd.list).find(x => x.id === row.dataset.gd);
    if (g) gdOpenReader(g);
});
function gdKeepChanged(on) { try { localStorage.setItem("sb_gd_keep_" + gdUid(), on ? "1" : "0"); } catch (e) { /* ignore */ } if (on) gdPrefetch(true); }
async function gdRemoveSaved() {
    if (!await uiConfirm({ title: "Remove saved guides?", message: "The guides stored on this device are deleted. They download again the next time you open them.", confirmText: "Remove" })) return;
    const keys = await gdKeys();
    for (const k of keys.filter(k => typeof k === "string" && k.startsWith(gdUid() + "|pdf"))) await gdDel(k);
    gd.saved = new Set(); try { localStorage.setItem("sb_gd_keep_" + gdUid(), "0"); } catch (e) { /* ignore */ }
    toast("Saved guides removed from this device"); renderGuides();
}

// ---------- the reader ----------
let gdR = null;     // { doc, pages:[{el,ratio,canvas,task,on}], zoom, obs }
let gdPdfJs = null;
function gdLoadPdfJs() {
    if (window.pdfjsLib) { window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdfjs/pdf.worker.min.js"; return Promise.resolve(); }
    return gdPdfJs || (gdPdfJs = new Promise((res, rej) => {
        const s = document.createElement("script");
        s.src = "vendor/pdfjs/pdf.min.js";
        s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdfjs/pdf.worker.min.js"; res(); };
        s.onerror = () => { gdPdfJs = null; rej(new Error("Couldn't load the PDF viewer. Check your connection.")); };
        document.head.appendChild(s);
    }));
}
function gdReaderEl() {
    let el = $("gd-reader");
    if (el) return el;
    el = document.createElement("div");
    el.id = "gd-reader"; el.className = "gd-reader hidden"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true");
    el.innerHTML = `<div class="gd-bar">
        <button type="button" class="btn btn-sm" id="gd-close">← Back</button>
        <span class="gd-title" id="gd-rtitle"></span><span class="gd-metas" id="gd-rmeta"></span>
        <span class="gd-pg muted" id="gd-pg"></span>
        <span class="gd-tools"><button type="button" class="btn btn-sm" id="gd-zout" aria-label="Smaller">−</button><button type="button" class="btn btn-sm" id="gd-zin" aria-label="Bigger">+</button><button type="button" class="btn btn-sm" id="gd-dl" title="Save this guide as a PDF">⇩ Download</button><button type="button" class="btn btn-sm" id="gd-full">⤢ Full screen</button></span>
    </div>
    <div class="gd-pages" id="gd-pages"></div>
    <div class="gd-msg hidden" id="gd-msg"></div>
    <button type="button" class="btn btn-sm gd-exit hidden" id="gd-exit">✕ Exit full screen</button>`;
    (document.getElementById("gd-reader-mount") || document.body).appendChild(el);
    $("gd-dl").onclick = () => gdDownload();
    $("gd-close").onclick = () => gdCloseReader(true);
    $("gd-zin").onclick = () => gdZoom(0.25);
    $("gd-zout").onclick = () => gdZoom(-0.25);
    $("gd-full").onclick = () => gdFull(true);
    $("gd-exit").onclick = () => gdFull(false);
    $("gd-pages").addEventListener("scroll", gdPageNo, { passive: true });
    document.addEventListener("keydown", e => { if (gdR && !el.classList.contains("hidden")) { if (e.key === "Escape") { if (el.classList.contains("full")) gdFull(false); else gdCloseReader(true); } else if (e.key === "+" || e.key === "=") gdZoom(0.25); else if (e.key === "-") gdZoom(-0.25); } });
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && el.classList.contains("full")) gdFull(false); });
    window.addEventListener("popstate", () => { if (gdR && gdR.pushed) { gdR.pushed = false; gdCloseReader(false); } });
    return el;
}
function gdMsg(html) { const m = $("gd-msg"); if (!m) return; m.innerHTML = html || ""; m.classList.toggle("hidden", !html); }
async function gdOpenReader(g) {
    const el = gdReaderEl();
    gdCloseReader();
    gdR = { g, doc: null, pages: [], zoom: 1, obs: null, pushed: false, gen: gd.gen };
    el.classList.remove("hidden", "full"); $("gd-exit").classList.add("hidden");
    const sec = gd.list && gd.list.sections.find(x => x.guides.some(y => y.id === g.id));
    if (sec) gd.sel = sec.id;
    Fav.used("guide", g.id, g.name);
    $("view-guides").classList.add("gd-reading");
    $("gd-close").textContent = "← " + (sec ? sec.name : "Guides");
    $("gd-rtitle").textContent = g.name; $("gd-pg").textContent = ""; $("gd-pages").innerHTML = "";
    $("gd-rmeta").innerHTML = (gdCanManage() && g.lbl ? gdPill(g.lbl) : "") + `<span class="gd-pill upd">Updated ${esc(sgDate(new Date(g.updated).toISOString()))}</span>`;
    window.scrollTo(0, 0);
    try { history[history.state && history.state.layer ? "replaceState" : "pushState"]({ gd: 1 }, "", location.href); gdR.pushed = true; } catch (e) { /* ignore */ }
    const me = gdR;
    gdMsg(`<div class="gd-spin"></div>Opening “${esc(g.name)}”…`);
    try {
        const bytes = await gdBytes(g);
        await gdLoadPdfJs();
        if (gdR !== me) return;
        me.doc = await window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
        if (gdR !== me) { me.doc.destroy(); return; }
        const n = me.doc.numPages;
        const sizes = await Promise.all(Array.from({ length: n }, async (_, i) => { const p = await me.doc.getPage(i + 1); const v = p.getViewport({ scale: 1 }); return v.height / v.width; }));
        if (gdR !== me) return;
        me.pages = sizes.map(r => ({ ratio: r, on: false }));
        gdMsg("");
        gdLayout();
        gdPageNo();
    } catch (e) {
        if (gdR !== me) return;
        console.warn("Guide failed to open:", e);
        const lockHit = !navigator.onLine && !gdWithinLock();
        gdMsg(`<p>${esc(lockHit ? `This device has not been online for ${GD_LOCK_DAYS} days, so saved guides are locked. Connect to the internet once.` : (e && e.message) || "Couldn't open this guide.")}</p><button type="button" class="btn btn-sm" id="gd-retry">Try again</button>`);
        const rb = $("gd-retry"); if (rb) rb.onclick = () => gdOpenReader(g);
    }
}
// Save the guide as a PDF file (anyone who can open it can keep a copy).
async function gdDownload() {
    const me = gdR; if (!me) return;
    try {
        const bytes = await gdBytes(me.g);
        const name = (me.g.name || "guide").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().replace(/\.pdf$/i, "") + ".pdf";
        await saveFile(name, new Blob([bytes], { type: "application/pdf" }));
        toast("Saved " + name);
    } catch (e) { toast((e && e.message) || "Couldn't save the file", "err"); }
}
function gdBaseWidth() { const w = $("gd-pages").clientWidth - 16; return Math.max(240, Math.min(w, 900)); }
function gdLayout() {
    const me = gdR; if (!me || !me.doc) return;
    const box = $("gd-pages"), keepTop = box.scrollTop / Math.max(1, box.scrollHeight);
    if (me.obs) me.obs.disconnect();
    const W = Math.round(gdBaseWidth() * me.zoom);
    box.innerHTML = "";
    me.pages.forEach((p, i) => {
        p.on = false; p.canvas = null; if (p.task) { try { p.task.cancel(); } catch (e) { /* ignore */ } p.task = null; }
        const d = document.createElement("div"); d.className = "gd-page"; d.dataset.i = i;
        d.style.width = W + "px"; d.style.height = Math.round(W * p.ratio) + "px";
        p.el = d; box.appendChild(d);
    });
    me.obs = new IntersectionObserver(es => es.forEach(en => { const p = me.pages[+en.target.dataset.i]; if (en.isIntersecting) gdRenderPage(me, +en.target.dataset.i, W); else gdFreePage(p); }), { root: box, rootMargin: "1500px 0px" });
    me.pages.forEach(p => me.obs.observe(p.el));
    box.scrollTop = keepTop * box.scrollHeight;
}
async function gdRenderPage(me, i, W) {
    const p = me.pages[i];
    if (!p || p.on) return;
    p.on = true;
    try {
        const page = await me.doc.getPage(i + 1);
        if (gdR !== me || !p.on) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale: (W / page.getViewport({ scale: 1 }).width) * dpr });
        const c = document.createElement("canvas");
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        c.style.width = W + "px"; c.style.height = Math.round(W * p.ratio) + "px";
        const ctx = c.getContext("2d");
        p.task = page.render({ canvasContext: ctx, viewport: vp });
        await p.task.promise;
        p.task = null;
        if (gdR !== me || !p.on) return;
        p.canvas = c; p.el.innerHTML = ""; p.el.appendChild(c);
    } catch (e) { if (!(e && e.name === "RenderingCancelledException")) { p.on = false; } }
}
function gdFreePage(p) {
    if (!p || !p.on) return;
    p.on = false;
    if (p.task) { try { p.task.cancel(); } catch (e) { /* ignore */ } p.task = null; }
    if (p.canvas) { p.canvas.width = 0; p.canvas = null; }
    if (p.el) p.el.innerHTML = "";
}
function gdZoom(d) {
    if (!gdR || !gdR.doc) return;
    gdR.zoom = Math.max(0.5, Math.min(3, Math.round((gdR.zoom + d) * 100) / 100));
    gdLayout();
}
function gdPageNo() {
    const me = gdR; if (!me || !me.pages.length) return;
    const box = $("gd-pages"), mid = box.scrollTop + box.clientHeight * 0.35;
    let cur = 0;
    for (let i = 0; i < me.pages.length; i++) { if (me.pages[i].el && me.pages[i].el.offsetTop <= mid) cur = i; else break; }
    $("gd-pg").textContent = `Page ${cur + 1} of ${me.pages.length}`;
}
function gdFull(on) {
    const el = $("gd-reader"); if (!el) return;
    el.classList.toggle("full", on); $("gd-exit").classList.toggle("hidden", !on);
    document.documentElement.classList.toggle("gd-lock", on);
    try { if (on && el.requestFullscreen) el.requestFullscreen().catch(() => {}); else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (e) { /* not available (e.g. iPhone) */ }
    if (gdR && gdR.doc) setTimeout(gdLayout, 60);
}
function gdCloseReader(user) {
    const el = $("gd-reader");
    const me = gdR; gdR = null;
    if (me) {
        if (me.obs) me.obs.disconnect();
        me.pages.forEach(p => { if (p.task) { try { p.task.cancel(); } catch (e) { /* ignore */ } } });
        if (me.doc) { try { me.doc.destroy(); } catch (e) { /* ignore */ } }
        if (me.pushed && user) { me.pushed = false; try { history.back(); } catch (e) { /* ignore */ } }
    }
    if (el) { el.classList.add("hidden"); el.classList.remove("full"); const p = $("gd-pages"); if (p) p.innerHTML = ""; }
    document.documentElement.classList.remove("gd-lock");
    const vg = $("view-guides"); if (vg) vg.classList.remove("gd-reading");
    try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (e) { /* ignore */ }
}

// ---------- Manage guides ----------
async function gdMgrLoad() {
    if (gd.mgrLoading || !gdOn()) return;
    gd.mgrLoading = true; gd.mgrErr = ""; const gen = gd.gen;
    try {
        gd.chk = await gdCall("check");
        if (!gd.list || gd.tried === 0) { gd.loading = false; await gdLoad(true); }
    } catch (e) { if (gen === gd.gen) gd.mgrErr = e.message; }
    gd.mgrLoading = false;
    gdPaint();
}
const gdOpen = new Set();        // guides whose settings are open for editing
function renderGuidesManage() {
    if (!$("view-guidesmanage") || !gdCanManage()) return;
    document.querySelectorAll("#view-guidesmanage .gd-admin-only").forEach(b => b.classList.toggle("hidden", !isAdmin()));
    if ($("gdm-url") && document.activeElement !== $("gdm-url")) $("gdm-url").value = gdUrl();
    // the database lets only the Primary Admin change the script's address
    if ($("gdm-url")) { const u = $("gdm-url"); u.disabled = u.nextElementSibling.disabled = !isPrimary(); u.title = isPrimary() ? "" : "Only the Primary Admin can change this."; }
    const body = $("gdm-body");
    if (!gdOn()) { $("gdm-health").innerHTML = ""; body.innerHTML = `<div class="empty-state">Paste the Guides script address above and press Save to begin.</div>`; return; }
    if (!gd.chk && !gd.mgrLoading && !gd.mgrErr) gdMgrLoad();
    const c = gd.chk;
    $("gdm-health").innerHTML = gd.mgrLoading && !c ? "Checking…" : gd.mgrErr ? `<span class="bad">✗ ${esc(gd.mgrErr)}</span>` : c ? [
        `<span class="ok">✓ Script connected</span>`,
        c.folderSet ? (c.folderError ? `<span class="bad">✗ ${esc(c.folderError)}</span>` : `<span class="ok">✓ Folder “${esc(c.folderName || "")}”: ${c.count} guide${c.count === 1 ? "" : "s"}</span>`) : `<span class="bad">✗ No folder chosen yet</span>`,
        c.scanned ? `Last checked ${esc(fmtDateTime(new Date(c.scanned).toISOString()))}` : "",
        c.trigger ? `<span class="ok">✓ Refreshes every hour</span>` : `<span class="warn">! Not refreshing by itself: run <b>setupTriggers</b> once in the script</span>`,
        c.left && c.left.folders ? `<span class="bad">✗ Some folders are not shown: at most 150 folders, 5 levels deep</span>` : "",
        c.left && c.left.files && c.left.files.length ? `<span class="bad">✗ Only the first 300 files are shown in: ${esc(c.left.files.join(", "))}</span>` : "",
        c.kept && isAdmin() ? `Who-can-see settings kept for ${c.kept} folder${c.kept === 1 ? " or guide" : "s and guides"} not in the folder now <button type="button" class="link-btn" data-do="gdForget">Remove them</button>` : ""
    ].filter(Boolean).join(" · ") : "";
    const l = gd.list;
    if (!l) { body.innerHTML = gd.mgrLoading || gd.loading ? `<div class="empty-state">Loading…</div>` : ""; return; }
    const all = gdAllGuides(l);
    const hid = all.filter(g => g.hidden).length;
    const probs = all.filter(g => g.tooBig || g.overdue);
    body.innerHTML = `<div class="gd-sum"><span><b>${all.length}</b> guides</span><span><b>${hid}</b> hidden or not shared yet</span><span class="${probs.length ? "bad" : ""}"><b>${probs.length}</b> need attention</span></div>`
    + (l.sections.length ? l.sections.map(s => `<div class="gd-sec" style="margin-left:${Math.max(0, (s.path || [1]).length - 1) * 1.1}rem"><div class="gd-sec-head"><h3>${esc(gdPathOf(s))}</h3>
        <span class="gd-vis">${gdMv("s", s.id, l.sections.filter(x => (x.parent || "") === (s.parent || "")))}${gdPill(s.lbl)} <button type="button" class="link-btn" data-gdvis="s:${esc(s.id)}">Change</button></span></div>
        ${s.guides.length ? `<div class="panel"><div class="gd-list">${s.guides.map(g => `<div class="gd-mrow">
            <div class="gd-mtop"><div class="gd-name">${esc(g.name)}${g.doc ? ` <span class="gd-chip">Google Doc</span>` : ""}${g.tooBig ? ` <span class="gd-chip bad">too big to open</span>` : ""}${g.overdue ? ` <span class="gd-chip bad">review due</span>` : ""}</div>
            <span class="gd-vis">${gdPill(g.lbl)} <button type="button" class="btn btn-sm" data-gdedit="${esc(g.id)}" aria-expanded="${gdOpen.has(g.id)}">${gdOpen.has(g.id) ? "Done" : "Edit"}</button></span></div>
            <div class="gd-meta">Updated ${esc(sgDate(new Date(g.updated).toISOString()))}${g.reviewed ? ` · reviewed ${esc(sgDate(new Date(g.reviewed).toISOString()))}` : ""} · next review ${esc(sgDate(new Date(g.due).toISOString()))}</div>
            <div class="gd-ctl ${gdOpen.has(g.id) ? "" : "hidden"}">
                ${gdMv("g", g.id, s.guides)}
                <button type="button" class="btn btn-sm" data-gdvis="g:${esc(g.id)}">Who can see it</button>
                <label>Review every <select data-gdg="${esc(g.id)}" data-f="months">${[3, 6, 12, 24].map(m => `<option value="${m}"${g.months === m ? " selected" : ""}>${m} months</option>`).join("")}</select></label>
                <button type="button" class="btn btn-sm" data-gdrev="${esc(g.id)}">Mark as reviewed</button>
            </div></div>`).join("")}</div></div>` : ""}</div>`).join("")
        : `<div class="empty-state">No PDF files or Google Docs were found in the folder yet. Add some (in the folder or in sub-folders), then press Refresh.</div>`);
}
const gdMv = (k, id, sibs) => `<span class="gd-mv"><button type="button" class="btn btn-sm"${sibs && sibs[0] && sibs[0].id === id ? " disabled" : ""} data-gdmv="${k}:${esc(id)}:-1" title="Move up" aria-label="Move up">▲</button><button type="button" class="btn btn-sm"${sibs && sibs.length && sibs[sibs.length - 1].id === id ? " disabled" : ""} data-gdmv="${k}:${esc(id)}:1" title="Move down" aria-label="Move down">▼</button></span> `;
// Move a folder or guide up or down among the ones beside it; the new order of all of them is saved in the script.
async function gdMove(kind, id, dir) {
    const l = gd.list; if (!l) return;
    let sibs;
    if (kind === "s") { const me = l.sections.find(x => x.id === id); if (!me) return; sibs = l.sections.filter(x => (x.parent || "") === (me.parent || "")); }
    else { const sec = l.sections.find(x => x.guides.some(g => g.id === id)); if (!sec) return; sibs = sec.guides; }
    const i = sibs.findIndex(x => x.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= sibs.length) return;
    const ids = sibs.map(x => x.id); [ids[i], ids[j]] = [ids[j], ids[i]];
    await gdMgrSave(ids.map((x, n) => ({ t: kind, id: x, ord: n })), true);
}
async function gdMgrSave(items, quiet) {
    if (gd.busy) return false; gd.busy = true;
    let ok = true;
    try { gd.list = await gdCall("save", { items }); gd.at = Date.now(); gd.tried = Date.now(); gdPut(gdCacheKey(), { out: gd.list, at: gd.at }); if (!quiet) toast("Saved"); }
    catch (e) { toast(e.message, "err"); ok = false; }
    gd.busy = false; gdPaint(); return ok;
}
document.addEventListener("change", e => {
    const t = e.target;
    if (!t.closest || !t.closest("#view-guidesmanage")) return;
    if (t.dataset.gdg !== undefined && t.dataset.f === "months") gdMgrSave([{ t: "g", id: t.dataset.gdg, months: +t.value }]);
});
document.addEventListener("click", async e => {
    const rv = e.target.closest && e.target.closest("#view-guidesmanage [data-gdrev]");
    if (rv) {
        rv.disabled = true;
        try { await gdCall("reviewed", { id: rv.dataset.gdrev }); gd.list = await gdCall("list", { have: "" }); gd.at = Date.now(); gdPut(gdCacheKey(), { out: gd.list, at: gd.at }); toast("Marked as reviewed"); }
        catch (er) { toast(er.message, "err"); }
        gdPaint(); return;
    }
    const ed = e.target.closest && e.target.closest("#view-guidesmanage [data-gdedit]");
    if (ed) { const id = ed.dataset.gdedit; gdOpen.has(id) ? gdOpen.delete(id) : gdOpen.add(id); return renderGuidesManage(); }
    const mv = e.target.closest && e.target.closest("#view-guidesmanage [data-gdmv]");
    if (mv) { const [k, id, d] = mv.dataset.gdmv.split(":"); gdMove(k, id, +d); return; }
    const ch = e.target.closest && e.target.closest("#view-guidesmanage [data-gdvis]");
    if (ch) { const [kind, id] = ch.dataset.gdvis.split(":"); gdVisEditor(kind, id); }
});
// The people picker: Admins already have the list; a ticked Co-Admin loads the active people once (the saved copy, 1 read).
let gdPeopleOn = false;
function gdPeopleReset() { gdPeopleOn = false; }
function gdPeople() {
    if (!gdPeopleOn && !(typeof users !== "undefined" && users.length)) { gdPeopleOn = true; dataUnsubs.push(People.watch(store, { all: false }, rows => { users = rows; dataChanged(); }, () => {})); }
    return (typeof users !== "undefined" ? users : []).filter(u => u.status === "active").sort((a, b) => (a.displayName || a.email || "").localeCompare(b.displayName || b.email || ""));
}
function gdVisEditor(kind, id) {
    const l = gd.list; if (!l) return;
    const isSec = kind === "s";
    const obj = isSec ? l.sections.find(x => x.id === id) : gdAllGuides(l).find(x => x.id === id);
    if (!obj) return;
    const roles = crewRoleChoices();
    const cur = obj.vis || null, mode = cur ? cur.mode : "";
    const hasParent = isSec ? !!obj.parent : true;
    const people = gdPeople();
    const radio = (m, label, hint) => `<label class="opt"><input type="radio" name="gdv-mode" value="${m}"${mode === m ? " checked" : ""}> <span><b>${label}</b><span class="g-meta">${hint}</span></span></label>`;
    showModal({
        title: `Who can see ${isSec ? "the folder" : ""} “${esc(isSec ? gdPathOf(obj) : obj.name)}”`, size: "sm", body: `
        <p class="muted small" style="margin:0 0 .6rem">${isSec ? "Applies to everything inside this folder. A guide or folder inside can narrow it further." : "Editors always see every guide."}</p>
        <div class="gd-opts">
            ${hasParent || !isSec ? radio("", isSec ? "Same as the folder above" : "Same as its folder", "No setting of its own") : ""}
            ${radio("all", "Everyone", "All approved staff")}
            ${radio("roles", "By crew role", "Uses the role ticks from Availability > Team")}
            <div class="gd-sub-opts" id="gdv-roles">${roles.map(r => `<label class="chk"><input type="checkbox" data-role="${esc(r)}"${cur && cur.roles && cur.roles.includes(r) ? " checked" : ""}> ${esc(r)}</label>`).join("")}</div>
            ${radio("people", "Chosen people", "Pick names from the staff list")}
            <div class="gd-sub-opts" id="gdv-people" data-for="people except">${people.length ? people.map(u => `<label class="chk"><input type="checkbox" data-person="${esc(u.id)}"${cur && cur.people && cur.people.includes(u.id) ? " checked" : ""}> ${esc(u.displayName || u.email)} <span class="g-meta">(${esc(u.role)})</span></label>`).join("") : `<span class="muted small">Loading the staff list…</span>`}</div>
            ${radio("except", "Everyone except chosen people", "Tick the people who must NOT see it")}
            ${radio("hidden", "Hidden", "Drafts and old guides. Only editors see it")}
        </div>
        <div class="gd-who"><button type="button" class="link-btn" id="gdv-whobtn">Show who can see this now (as saved)</button><div id="gdv-who" class="small" style="margin-top:.4rem"></div></div>
        <p id="gdv-err" class="error-msg hidden"></p>
        <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary" id="gdv-save">Save</button></div>`,
        onMount(root) {
            const sync = () => { const m = (root.querySelector("[name=gdv-mode]:checked") || {}).value; $("gdv-roles").hidden = m !== "roles"; $("gdv-people").hidden = m !== "people" && m !== "except"; };
            root.addEventListener("change", sync); sync();
            // R21: redraw only once, when the staff list has arrived and nothing was picked yet (a redraw wipes the picks, and each
            // redraw used to start another one while the list stayed empty)
            if (!people.length) setTimeout(() => {
                if (!$("gdv-people") || !document.body.contains(root) || !gdPeople().length) return;
                if (root.querySelector("[data-person]:checked, [data-role]:checked")) return;
                gdVisEditor(kind, id);
            }, 1500);
            $("gdv-whobtn").onclick = async () => {
                const box = $("gdv-who"); box.textContent = "Checking…";
                try {
                    const ppl = gdPeople();
                    // R45: the same test as manageOk_ in apps-script/guides/Code.gs, so a Member with Manage guides is listed as able to see
                    const ed = u => u.role === "Admin" || ((u.role === "Co-Admin" || (u.role === "Member" && u.permV >= 2)) && !!(u.perm && u.perm.guides && u.perm.guides.manage === true));
                    const r = await gdCall("who", { kind, id, people: ppl.map(u => ({ id: u.id, ed: ed(u) })) });
                    const nm = u => esc(u.displayName || u.email || u.id);
                    const yes = ppl.filter(u => r.can[u.id]), no = ppl.filter(u => !r.can[u.id]);
                    box.innerHTML = (r.shared ? "" : `<p class="muted">Not shared yet: only editors can see it.</p>`)
                        + `<p style="margin:.2rem 0"><b>✓ Can see (${yes.length})</b></p><p class="muted" style="margin:0 0 .4rem">${yes.map(nm).join(", ") || "Nobody"}</p>`
                        + `<p style="margin:.2rem 0"><b>✗ Cannot see (${no.length})</b></p><p class="muted" style="margin:0">${no.map(nm).join(", ") || "Nobody"}</p>`;
                } catch (e) { box.textContent = e.message; }
            };
            $("gdv-save").onclick = async () => {
                const m = (root.querySelector("[name=gdv-mode]:checked") || {}).value;
                if (m === undefined) { const p = $("gdv-err"); p.textContent = "Pick one."; p.classList.remove("hidden"); return; }
                let vis = null;
                if (m) {
                    vis = { mode: m };
                    if (m === "roles") vis.roles = [...root.querySelectorAll("[data-role]:checked")].map(x => x.dataset.role);
                    if (m === "people" || m === "except") vis.people = [...root.querySelectorAll("[data-person]:checked")].map(x => x.dataset.person);
                    if ((m === "roles" && !vis.roles.length) || (m === "people" && !vis.people.length)) { const p = $("gdv-err"); p.textContent = m === "roles" ? "Tick at least one role." : "Tick at least one person."; p.classList.remove("hidden"); return; }
                }
                if (await gdMgrSave([{ t: kind, id, vis }])) closeDynModal();
            };
        }
    });
}
async function gdMgrRefresh() {
    const btn = $("gdm-refresh"); btn.disabled = true; btn.textContent = "Refreshing…";
    try { await gdCall("refresh"); gd.chk = await gdCall("check"); gd.loading = false; await gdLoad(true); toast("PDFs refreshed"); }
    catch (e) { toast(e.message, "err"); }
    btn.disabled = false; btn.textContent = "⟳ Refresh PDFs now"; gdPaint();
}
// Settings of folders and guides that are gone stay until an Admin says so: a folder may only look empty for a moment.
async function gdForget() {
    if (!isAdmin() || !await uiConfirm({ title: "Remove the kept settings?", message: "If one of those folders or guides comes back, it starts as “Not shared yet”.", confirmText: "Remove", danger: true })) return;
    try { gd.chk = await gdCall("forget"); toast("Removed"); } catch (e) { toast(e.message, "err"); }
    gdPaint();
}
async function gdSaveUrl() {
    const v = ($("gdm-url").value || "").trim();
    const bad = m => { const p = $("gdm-err"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
    if (v && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(v)) return bad("That should look like https://script.google.com/macros/s/…/exec");
    bad("");
    try {
        await commitOps([{ op: "merge", col: "settings", id: "app", data: { guidesUrl: v, updatedBy: myEmail(), updatedAt: nowIso() } }, makeLog("Guides script address changed", null, [], v ? "Set" : "Cleared")]);
        gd.chk = null; gd.mgrErr = ""; gd.list = null; gd.tried = 0;
        toast(v ? "Saved. Checking…" : "Guides switched off");
    } catch (e) { bad(friendlyError(e)); }
}
async function gdSaveFolder() {
    const v = ($("gdm-folder").value || "").trim();
    const bad = m => { const p = $("gdm-ferr"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
    if (!v) return bad("Paste the folder's link first.");
    bad(""); const btn = $("gdm-fsave"); btn.disabled = true;
    try { gd.chk = await gdCall("setFolder", { folder: v }); gd.loading = false; await gdLoad(true); toast("Folder connected"); $("gdm-folder").value = ""; }
    catch (e) { bad(e.message); }
    btn.disabled = false; gdPaint();
}

// ---------- demo mode (no script): a few made-up guides so the pages can be tried ----------
function gdDemoPdf(title, pages) {
    const J = window.jspdf && window.jspdf.jsPDF; if (!J) throw new Error("PDF maker not loaded");
    const d = new J({ unit: "pt", format: "a4" });
    for (let i = 1; i <= pages; i++) { if (i > 1) d.addPage(); d.setFontSize(22); d.text(title, 50, 80); d.setFontSize(13); d.text(`Page ${i} of ${pages}`, 50, 110); for (let l = 0; l < 30; l++) d.text(`Step ${l + 1}: example line of a guide.`, 50, 150 + l * 20); }
    return d.output("datauristring").split(",")[1];
}
function gdDemoCall(action, x) {
    const now = Date.now(), DAY = 86400000;
    const G = (id, name, ageDays, size, pages) => ({ id, name, updated: now - ageDays * DAY, size, pages, doc: false });
    const D = gd.demo || (gd.demo = { folder: true, scanned: now, cfg: { s: {}, g: {} }, crew: null, secs: [
        { id: "s1", path: ["Mixers"], parent: "", guides: [G("g1", "Digital mixer quick start", 40, 52000, 4), G("g2", "Stage box wiring", 300, 31000, 2)] },
        { id: "s2", path: ["Wireless"], parent: "", guides: [G("g3", "Radio mic frequencies", 10, 24000, 2)] },
        { id: "t1", path: ["Theatre"], parent: "", guides: [] },
        { id: "t2", path: ["Theatre", "Front of House"], parent: "t1", guides: [{ ...G("g4", "FOH desk set-up", 5, 0, 3), doc: true }] },
        { id: "t3", path: ["Theatre", "Backstage"], parent: "t1", guides: [G("g5", "Cue light guide", 20, 18000, 2)] },
        { id: "t4", path: ["Theatre", "Front of House", "Rigging"], parent: "t2", guides: [G("g6", "Rig safety checks", 60, 40000, 2)] }] });
    const mgr = gdCanManage(), byId = Object.fromEntries(D.secs.map(q => [q.id, q]));
    const crew = D.crew || crewRoleMap[gdUid()] || [];
    const chain = (sec, g) => { const out = []; const o = g && D.cfg.g[g.id] && D.cfg.g[g.id].vis; if (o) out.push(o); for (let c = sec, n = 0; c && n++ < 10; c = byId[c.parent]) { const v = D.cfg.s[c.id] && D.cfg.s[c.id].vis; if (v) out.push(v); } return out; };
    const okFor = (v, uid, cr) => v.mode === "all" || (v.mode === "roles" && (v.roles || []).some(r => cr.includes(r))) || (v.mode === "people" && (v.people || []).includes(uid)) || (v.mode === "except" && !(v.people || []).includes(uid));
    const ok = v => okFor(v, gdUid(), crew);
    const lbl = c => { if (!c.length) return "Not shared yet"; if (c.some(v => v.mode === "hidden")) return "Hidden"; const r = c.find(v => v.mode !== "all"); if (!r) return "Everyone"; if (r.mode === "except") return "All except " + (r.people || []).length; return r.mode === "roles" ? ((r.roles || []).join(", ") + " only") : ((r.people || []).length + ((r.people || []).length === 1 ? " person" : " people")); };
    const view = () => {
        let problems = 0;
        const all = D.secs.map(sec => ({ id: sec.id, name: sec.path[sec.path.length - 1], path: sec.path, parent: sec.parent, vis: (D.cfg.s[sec.id] && D.cfg.s[sec.id].vis) || null, lbl: lbl(chain(sec)), guides: sec.guides.filter(g => { const c = chain(sec, g); return mgr || (c.length && c.every(ok)); }).map(g => {
            const c = D.cfg.g[g.id] || {}, months = +c.months || 6, due = new Date(Math.max(g.updated, c.rev || 0)); due.setMonth(due.getMonth() + months);
            const o = { id: g.id, name: g.name, updated: g.updated, size: g.size, ver: g.updated + ":" + g.size, doc: g.doc, tooBig: false, due: due.getTime(), overdue: due.getTime() < now };
            if (mgr) { const ch = chain(sec, g); Object.assign(o, { lbl: lbl(ch), hidden: !ch.length || ch.some(v => v.mode === "hidden"), vis: c.vis || null, months, reviewed: c.rev || 0, isNew: !ch.length }); if (o.overdue) problems++; }
            return o;
        }) }));
        const keep = new Set();
        if (mgr) all.forEach(q => keep.add(q.id));
        else all.forEach(q => { if (q.guides.length) for (let c = q, n = 0; c && n++ < 10; c = all.find(z => z.id === c.parent)) keep.add(c.id); });
        const oOf = q => (D.cfg.s[q.id] && D.cfg.s[q.id].ord !== undefined) ? D.cfg.s[q.id].ord : 1e9, gOf = g => (D.cfg.g[g.id] && D.cfg.g[g.id].ord !== undefined) ? D.cfg.g[g.id].ord : 1e9;
        all.forEach(q => q.guides.sort((a, b) => gOf(a) - gOf(b) || a.name.localeCompare(b.name)));
        const kept = all.filter(q => keep.has(q.id)), sections = [];
        (function walk(par, d) { kept.filter(q => (q.parent || "") === par).sort((a, b) => oOf(a) - oOf(b) || a.name.localeCompare(b.name)).forEach(q => { sections.push(q); if (d < 12) walk(q.id, d + 1); }); })("", 0);
        const me = { manage: mgr, problems };
        return { ok: true, folderSet: D.folder, me, scanned: D.scanned, sections, ver: JSON.stringify([sections.map(q => [q.id, q.lbl, q.guides.map(g => g.id + g.ver + (g.lbl || ""))]), me]) };
    };
    switch (action) {
        case "list": { const v = view(); return x.have && x.have === v.ver ? { ok: true, same: true, ver: v.ver, me: v.me, folderSet: true } : v; }
        case "get": { const g = D.secs.flatMap(q => q.guides).find(q => q.id === x.id); if (!g) throw new Error("That guide is no longer there"); return { ok: true, id: g.id, ver: g.updated + ":" + g.size, b64: gdDemoPdf(g.name, g.pages) }; }
        case "check": return { ok: true, folderSet: D.folder, folderName: "Guides (demo)", count: D.secs.reduce((n, q) => n + q.guides.length, 0), scanned: D.scanned, trigger: true };
        case "who": { const sec = D.secs.find(q => q.id === x.id) || D.secs.find(q => q.guides.some(g => g.id === x.id)); const g = x.kind === "g" ? sec.guides.find(q => q.id === x.id) : null; const ch = chain(sec, g); const can = {}; (x.people || []).forEach(p => { can[p.id] = !!p.ed || (ch.length > 0 && ch.every(v => okFor(v, p.id, crewRoleMap[p.id] || []))); }); return { ok: true, shared: ch.length > 0, can }; }
        case "save": (x.items || []).forEach(it => { const bag = it.t === "s" ? D.cfg.s : D.cfg.g; const c = bag[it.id] || (bag[it.id] = {}); if ("ord" in it) c.ord = it.ord; if ("vis" in it) { if (it.vis === null) delete c.vis; else c.vis = it.vis; } if ("months" in it) c.months = it.months; }); return view();
        case "reviewed": (D.cfg.g[x.id] || (D.cfg.g[x.id] = {})).rev = now; return { ok: true };
        case "forget": return gdDemoCall("check");
        case "refresh": D.scanned = now; return view();
        case "setFolder": D.folder = true; return gdDemoCall("check");
        default: throw new Error("Unknown action");
    }
}
