// =====================================================================
// v5.23: Software / firmware versions and IP addresses.
//   asset.software  one line per software: "V2.14.1 Console OS" (version, then what it is for)   asset.softwareAt  date the versions last changed
//   asset.ips       one line per address: "192.168.1.20 Control"   asset.ipsAt  date the IPs were last saved/confirmed
//   settings/networks  { list: [{ name, start, end }] }  - the IP ranges, read only when IP Allocation is opened
// Everything on the two pages is worked out from the assets the app already holds, so they add no database reads.
// =====================================================================

// ---------- addresses ----------
const IP_OLD_DAYS = 180;   // not saved or confirmed for this long -> greyed
function ipParts(s) {
    const m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\s*$/.exec(String(s || ""));
    if (!m) return null;
    const p = m.slice(1).map(Number);
    return p.every(n => n >= 0 && n <= 255) ? p : null;
}
const ipNorm = s => { const p = ipParts(s); return p ? p.join(".") : String(s || "").trim(); };
const ipNum = s => { const p = ipParts(s); return p ? ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3] : null; };
const ipFromNum = n => [Math.floor(n / 16777216) % 256, Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join(".");
// "192.168.1.20 Control" lines -> [{ ip, why, ok }]
function parseIps(text) {
    return String(text === undefined || text === null || text === "-" ? "" : text).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        const m = /^(\S+)\s*(.*)$/.exec(l);
        return { ip: ipNorm(m[1]), why: m[2].trim(), ok: !!ipParts(m[1]) };
    });
}
const ipsText = rows => rows.filter(r => r.ip.trim()).map(r => `${ipNorm(r.ip)}${r.why.trim() ? " " + r.why.trim() : ""}`).join("\n");
const ipsToCsv = text => parseIps(text).map(r => `${r.ip}${r.why ? " " + r.why : ""}`).join(" | ");
const ipsFromCsv = text => ipsText(String(text || "").split(/\s*\|\s*|\r?\n/).map(l => l.trim()).filter(Boolean).map(l => { const m = /^(\S+)\s*(.*)$/.exec(l); return { ip: m[1], why: m[2] }; }));

// every (valid or not) address on every asset the person may see: [{ ip, why, ok, num, it }]
function ipEntries() {
    if (!canViewCol("ips")) return [];
    const out = [];
    inventory.forEach(it => { if (it.ips && it.ips !== "-") parseIps(it.ips).forEach(r => out.push({ ...r, num: r.ok ? ipNum(r.ip) : null, it })); });
    return out;
}
function ipClashMap(entries) {   // ip -> number of different assets using it
    const m = new Map();
    entries.forEach(e => { if (!e.ok) return; if (!m.has(e.ip)) m.set(e.ip, new Set()); m.get(e.ip).add(e.it.id); });
    return m;
}
const daysAgo = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? (Date.now() - d.getTime()) / 86400000 : null; };
const sgDate = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString("en-GB", { timeZone: "Asia/Singapore", day: "2-digit", month: "short", year: "numeric" }) : ""; };
const ageText = days => days === null ? "" : days >= 60 ? `${Math.floor(days / 30)} months` : `${Math.max(1, Math.floor(days / 30 * 4))} weeks`;

// ---------- software version: always starts with a V; the last 10 versions / purposes are offered as a list ----------
function swNorm(v) {
    const t = String(v || "").trim();
    if (!t) return "";
    if (/^v\s*\d/i.test(t)) return "V" + t.slice(1).trim();
    return /^\d/.test(t) ? "V" + t : t;
}
// "V2.14.1 Console OS" lines -> [{ ver, why }]  (the first word is the version, the rest says what it is for)
function parseSw(text) {
    return String(text === undefined || text === null || text === "-" ? "" : text).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        const m = /^(\S+)\s*(.*)$/.exec(l);
        return { ver: swNorm(m[1]), why: m[2].trim() };
    });
}
const swText = rows => rows.filter(r => r.ver.trim()).map(r => `${swNorm(r.ver.replace(/\s+/g, ""))}${r.why.trim() ? " " + r.why.trim() : ""}`).join("\n");
const swToCsv = text => parseSw(text).map(r => `${r.ver}${r.why ? " " + r.why : ""}`).join(" | ");
const swFromCsv = text => swText(String(text || "").split(/\s*\|\s*|\r?\n/).map(l => l.trim()).filter(Boolean).map(l => { const m = /^(\S+)\s*(.*)$/.exec(l); return { ver: m[1], why: m[2] }; }));
document.addEventListener("input", e => {
    const el = e.target;
    if (el && el.matches && el.matches("#sw-rows [data-k=ver]") && /^\d/.test(el.value)) el.value = "V" + el.value;   // typing 2.14 shows V2.14
});
// the 10 most recently saved distinct values (shared by everyone, taken from the assets already loaded: no reads)
function recentValues(pairs, n) {   // pairs: [[value, isoDate]]
    const seen = new Map();
    pairs.forEach(([v, at]) => { const k = lc(v); const e = seen.get(k); if (!e) seen.set(k, { v, at: at || "", n: 1 }); else { e.n++; if ((at || "") > e.at) { e.at = at || ""; e.v = v; } } });
    return [...seen.values()].sort((a, b) => b.at.localeCompare(a.at) || a.v.localeCompare(b.v)).slice(0, n);
}
const swPairs = () => { const out = []; inventory.forEach(a => { if (dv(a.software).trim()) parseSw(a.software).forEach(r => out.push([r, a.softwareAt])); }); return out; };
Combo.register("swver", () => recentValues(swPairs().map(([r, at]) => [r.ver, at]), 10).map(e => ({ value: e.v, sub: plural(e.n, "entry").replace("entrys", "entries"), group: "Recent versions" })));
Combo.register("swwhy", () => recentValues(swPairs().filter(([r]) => r.why).map(([r, at]) => [r.why, at]), 10).map(e => ({ value: e.v, sub: plural(e.n, "entry").replace("entrys", "entries"), group: "Recent" })));
Combo.register("ipwhy", () => {
    const pairs = [];
    inventory.forEach(a => { if (a.ips && a.ips !== "-") parseIps(a.ips).forEach(r => { if (r.why) pairs.push([r.why, a.ipsAt]); }); });
    return recentValues(pairs, 10).map(e => ({ value: e.v, sub: plural(e.n, "IP"), group: "Recent" }));
});

// ---------- the IP boxes in the Edit window ----------
let ipRows = [], ipFormId = "", ipFormOff = false;
function ipFormLoad(value, disabled, id) {
    ipRows = parseIps(value).map(r => ({ ip: r.ip, why: r.why }));
    if (!ipRows.length) ipRows.push({ ip: "", why: "" });
    ipFormId = id || ""; ipFormOff = !!disabled;
    ipFormDraw();
    ipFormSync();
}
function ipFormDraw() {
    const box = $("ip-rows");
    if (!box) return;
    box.innerHTML = ipRows.map((r, i) => `<div class="ip-row">
        <input type="text" class="ip-in mono" data-ipi="${i}" data-k="ip" value="${esc(r.ip)}" placeholder="192.168.1.20" inputmode="decimal" maxlength="15" autocomplete="off" aria-label="IP address ${i + 1}" ${ipFormOff ? "disabled" : ""}>
        <input type="text" class="ip-why" data-combo="ipwhy" data-ipi="${i}" data-k="why" value="${esc(r.why)}" placeholder="What it is for" maxlength="40" autocomplete="off" aria-label="What IP ${i + 1} is for" ${ipFormOff ? "disabled" : ""}>
        <button type="button" class="btn btn-sm ip-del" data-do="ipDelRow" data-i="${i}" title="Remove this IP" aria-label="Remove IP ${i + 1}" ${ipFormOff ? "disabled" : ""}>✕</button>
    </div>`).join("");
    const add = $("ip-add");
    if (add) add.classList.toggle("hidden", ipFormOff);
}
const netStartBtn = () => canOpenView("catalogue") ? `<button type="button" class="btn btn-sm btn-primary" data-tab="catalogue">Open Asset Catalogue</button>` : "";
function ipAddRow() {
    if (ipFormOff) return;
    ipRows.push({ ip: "", why: "" });
    ipFormDraw();
    const last = document.querySelector("#ip-rows .ip-row:last-child .ip-in");
    if (last) last.focus();
}
function ipDelRow(i) {
    if (ipFormOff) return;
    ipRows.splice(i, 1);
    if (!ipRows.length) ipRows.push({ ip: "", why: "" });
    ipFormDraw();
    ipFormSync();
}
// what the Edit window currently says is wrong (bad format) and what only deserves a warning (already used elsewhere)
function ipFormCheck() {
    const bad = [], clash = [], seen = new Set();
    const others = new Map();
    inventory.forEach(a => { if (a.id !== ipFormId && a.ips) parseIps(a.ips).forEach(r => { if (r.ok) others.set(r.ip, { a, why: r.why }); }); });
    ipRows.forEach(r => {
        const t = r.ip.trim();
        if (!t) return;
        if (!ipParts(t)) { bad.push(t); return; }
        const n = ipNorm(t);
        if (seen.has(n)) clash.push(`${n} is entered twice here`); else seen.add(n);
        const o = others.get(n);
        if (o) clash.push(`${n} is already used by “${assetLabel(o.a)}”${dv(o.a.itemLocation) ? `, ${dv(o.a.itemLocation)}` : ""}${o.why ? ` (${o.why})` : ""}`);
    });
    return { bad, clash };
}
function ipFormSync() {
    const h = $("form-ips");
    if (h) h.value = ipsText(ipRows);
    const w = $("ip-warn");
    if (!w) return;
    const c = ipFormCheck();
    const msgs = [...c.bad.map(b => `“${b}” is not a valid address. Use four numbers from 0 to 255, like 192.168.1.20.`), ...c.clash.map(x => "⚠ " + x + ". You can still save.")];
    w.innerHTML = msgs.map(esc).join("<br>");
    w.classList.toggle("hidden", !msgs.length);
    w.classList.toggle("bad", !!c.bad.length);
}
// Save is only stopped by a badly typed address; a clash is a warning.
function ipFormProblem() {
    const c = ipFormCheck();
    return c.bad.length ? `“${c.bad[0]}” is not a valid IP address. Use four numbers from 0 to 255, like 192.168.1.20.` : "";
}
document.addEventListener("input", e => {
    const el = e.target;
    if (!el.matches || !el.matches("#ip-rows [data-ipi]")) return;
    const r = ipRows[+el.dataset.ipi];
    if (r) { r[el.dataset.k] = el.value; ipFormSync(); }
});

// ---------- the Software boxes in the Edit window (same idea as the IP boxes) ----------
let swRows = [], swFormOff = false;
function swFormLoad(value, disabled) {
    swRows = parseSw(value).map(r => ({ ver: r.ver, why: r.why }));
    if (!swRows.length) swRows.push({ ver: "", why: "" });
    swFormOff = !!disabled;
    swFormDraw(); swFormSync();
}
function swFormDraw() {
    const box = $("sw-rows");
    if (!box) return;
    box.innerHTML = swRows.map((r, i) => `<div class="ip-row">
        <input type="text" class="ip-in mono" data-combo="swver" data-swi="${i}" data-k="ver" value="${esc(r.ver)}" placeholder="V2.14.1" maxlength="30" autocomplete="off" aria-label="Software version ${i + 1}" ${swFormOff ? "disabled" : ""}>
        <input type="text" class="ip-why" data-combo="swwhy" data-swi="${i}" data-k="why" value="${esc(r.why)}" placeholder="What it is for (Console OS)" maxlength="40" autocomplete="off" aria-label="What software ${i + 1} is for" ${swFormOff ? "disabled" : ""}>
        <button type="button" class="btn btn-sm ip-del" data-do="swDelRow" data-i="${i}" title="Remove this one" aria-label="Remove software ${i + 1}" ${swFormOff ? "disabled" : ""}>✕</button>
    </div>`).join("");
    const add = $("sw-add");
    if (add) add.classList.toggle("hidden", swFormOff);
}
function swAddRow() {
    if (swFormOff) return;
    swRows.push({ ver: "", why: "" });
    swFormDraw();
    const last = document.querySelector("#sw-rows .ip-row:last-child .ip-in");
    if (last) last.focus();
}
function swDelRow(i) {
    if (swFormOff) return;
    swRows.splice(i, 1);
    if (!swRows.length) swRows.push({ ver: "", why: "" });
    swFormDraw(); swFormSync();
}
function swFormSync() { const h = $("form-software"); if (h) h.value = swText(swRows); }
document.addEventListener("input", e => {
    const el = e.target;
    if (!el.matches || !el.matches("#sw-rows [data-swi]")) return;
    const r = swRows[+el.dataset.swi];
    if (r) { r[el.dataset.k] = el.value; swFormSync(); }
});

// ---------- networks (the IP ranges) ----------
let netWatching = false;
function netReset() { netWatching = false; settings.networks = null; }
function ensureNetworksWatch() {
    if (netWatching || !tabOn("net")) return;
    netWatching = true;
    dataUnsubs.push(store.watchDoc("settings", "networks", d => { settings.networks = d; if (currentView === "ip" && appRunning) renderIp(); }, () => { /* no access yet: show the page without ranges */ }));
}
const netList = () => ((settings.networks && settings.networks.list) || []).map(n => ({ name: n.name || "", start: n.start, end: n.end, s: ipNum(n.start), e: ipNum(n.end) })).filter(n => n.s !== null && n.e !== null && n.s <= n.e);
const canManageNets = () => isAdmin() || can("net", "manage");

function openNetworks() {
    if (!canManageNets()) return;
    let rows = ((settings.networks && settings.networks.list) || []).map(n => ({ name: n.name || "", start: n.start || "", end: n.end || "" }));
    if (!rows.length) rows.push({ name: "", start: "", end: "" });
    showModal({
        title: "Networks (IP ranges)", size: "sm", body: `
        <p class="muted small" style="margin:0 0 8px">Give each network a name and its first and last address, e.g. Control 192.168.1.0 to 192.168.1.255. Used to group the list and suggest free addresses.</p>
        <div id="nw-rows" class="nw-rows"></div>
        <button type="button" class="link-btn" id="nw-add">+ Add network</button>
        <p id="nw-err" class="error-msg hidden"></p>
        <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary" id="nw-save">Save networks</button></div>`,
        onMount(root) {
            const box = root.querySelector("#nw-rows");
            const draw = () => {
                box.innerHTML = rows.map((r, i) => `<div class="nw-row">
                    <input type="text" data-i="${i}" data-k="name" value="${esc(r.name)}" placeholder="Name (Control)" maxlength="30" aria-label="Network name">
                    <input type="text" class="mono" data-i="${i}" data-k="start" value="${esc(r.start)}" placeholder="192.168.1.0" inputmode="decimal" maxlength="15" aria-label="First address">
                    <input type="text" class="mono" data-i="${i}" data-k="end" value="${esc(r.end)}" placeholder="192.168.1.255" inputmode="decimal" maxlength="15" aria-label="Last address">
                    <button type="button" class="btn btn-sm" data-del="${i}" aria-label="Remove network">✕</button></div>`).join("");
            };
            draw();
            root.addEventListener("input", e => { const t = e.target; if (t.dataset && t.dataset.i !== undefined) rows[+t.dataset.i][t.dataset.k] = t.value; });
            root.addEventListener("click", e => {
                const d = e.target.closest("[data-del]");
                if (d) { rows.splice(+d.dataset.del, 1); if (!rows.length) rows.push({ name: "", start: "", end: "" }); draw(); }
            });
            root.querySelector("#nw-add").onclick = () => { rows.push({ name: "", start: "", end: "" }); draw(); };
            root.querySelector("#nw-save").onclick = async () => {
                const err = m => { const p = root.querySelector("#nw-err"); p.textContent = m; p.classList.remove("hidden"); };
                const list = [];
                for (const r of rows) {
                    if (!r.name.trim() && !r.start.trim() && !r.end.trim()) continue;
                    if (!r.name.trim()) return err("Every network needs a name.");
                    if (!ipParts(r.start) || !ipParts(r.end)) return err(`“${r.name.trim()}”: the first and last address must each be four numbers from 0 to 255.`);
                    if (ipNum(r.start) > ipNum(r.end)) return err(`“${r.name.trim()}”: the first address must come before the last.`);
                    list.push({ name: r.name.trim(), start: ipNorm(r.start), end: ipNorm(r.end) });
                }
                if (new Set(list.map(n => n.name.toLowerCase())).size !== list.length) return err("Two networks have the same name.");
                try {
                    await commitOps([{ op: "set", col: "settings", id: "networks", data: { list, updatedAt: nowIso(), updatedBy: myEmail() } }, makeLog("Networks changed", { label: "IP networks" }, [], `${list.length} network${list.length === 1 ? "" : "s"}`)]);
                    closeDynModal(); toast("Networks saved");
                } catch (e) { console.error(e); err("Couldn't save: " + friendlyError(e)); }
            };
        }
    });
}

// ---------- IP Allocation page ----------
function renderIp() {
    if (!$("view-ip") || !tabOn("net")) return;
    ensureNetworksWatch();
    const nets = netList();
    document.querySelectorAll("#view-ip .net-manage-only").forEach(b => b.classList.toggle("hidden", !canManageNets()));
    const sel = $("ip-net");
    const want = sel.value || "ALL";
    sel.innerHTML = `<option value="ALL">All networks</option>` + nets.map((n, i) => `<option value="${i}">${esc(n.name)} · ${esc(ipFromNum(n.s))} – ${esc(ipFromNum(n.e))}</option>`).join("") + (nets.length ? `<option value="NONE">Not in any network</option>` : "");
    sel.value = [...sel.options].some(o => o.value === want) ? want : "ALL";
    const all = ipEntries();
    const clashes = ipClashMap(all);
    const q = lc($("ip-search").value.trim()), st = $("ip-status").value, nv = sel.value;
    const inNet = (e, n) => e.num !== null && e.num >= n.s && e.num <= n.e;
    const row = e => {
        const n = clashes.get(e.ip) ? clashes.get(e.ip).size : 0;
        const age = daysAgo(e.it.ipsAt || e.it.updatedAt);
        return { ...e, clash: n > 1, retired: RETIRED.includes(e.it.condition), old: age !== null && age > IP_OLD_DAYS, age };
    };
    let rows = all.map(row).filter(e => {
        if (nv !== "ALL" && nv !== "NONE" && !inNet(e, nets[+nv])) return false;
        if (nv === "NONE" && nets.some(n => inNet(e, n))) return false;
        if (st === "CLASH" && !e.clash) return false;
        if (st === "OLD" && !e.old) return false;
        if (st === "RETIRED" && !e.retired) return false;
        return !q || lc(`${e.ip} ${e.why} ${assetLabel(e.it)} ${e.it.brand} ${e.it.model} ${e.it.itemSpace} ${e.it.itemLocation} ${e.it.designation}`).includes(q);
    });
    rows.sort((a, b) => (a.num === null) - (b.num === null) || a.num - b.num || assetLabel(a.it).localeCompare(assetLabel(b.it)));
    // next free addresses of the chosen network (skips the network and broadcast ends of a /24-style range)
    const free = $("ip-free");
    if (nv !== "ALL" && nv !== "NONE") {
        const n = nets[+nv], used = new Set(all.map(e => e.num).filter(x => x !== null)), pick = [];
        for (let x = n.s, steps = 0; x <= n.e && pick.length < 5 && steps < 70000; x++, steps++) {
            if (n.e - n.s >= 3 && (x === n.s && x % 256 === 0 || x === n.e && x % 256 === 255)) continue;
            if (!used.has(x)) pick.push(ipFromNum(x));
        }
        const bad = new Set(); clashes.forEach((s, ip) => { if (s.size > 1) { const k = ipNum(ip); if (k >= n.s && k <= n.e) bad.add(ip); } });
        free.innerHTML = `Next free in ${esc(n.name)}: <b>${pick.length ? pick.map(esc).join(", ") : "none left"}</b>${bad.size ? ` &nbsp;·&nbsp; ${bad.size} clash${bad.size === 1 ? "" : "es"} to fix` : ""}`;
        free.classList.remove("hidden");
    } else if (!nets.length) {
        free.innerHTML = canManageNets() ? `No networks yet. Press <b>Networks…</b> and add your IP ranges to see the next free addresses.` : `No networks have been set up yet.`;
        free.classList.remove("hidden");
    } else free.classList.add("hidden");
    const body = $("ip-body");
    if (!all.length) { body.innerHTML = `<div class="empty-state">No IP addresses yet. Open an asset, press Edit and fill in its IP addresses. ${netStartBtn()}</div>`; return; }
    if (!rows.length) { body.innerHTML = `<div class="empty-state">Nothing matches.</div>`; return; }
    // One row per device: its addresses sit together and the device, place and status are shown once.
    const groups = [], gmap = new Map();
    rows.forEach(e => { let g = gmap.get(e.it.id); if (!g) { g = { it: e.it, lines: [] }; gmap.set(e.it.id, g); groups.push(g); } g.lines.push(e); });
    groups.forEach(g => { g.clash = g.lines.some(l => l.clash); g.retired = g.lines[0].retired; g.old = g.lines.every(l => l.old); g.age = g.lines[0].age; });
    const anyEdit = groups.some(g => canEditCell(g.it, "ips"));
    body.innerHTML = `<div class="panel"><div class="table-scroll"><table class="data-table ip-table"><thead><tr><th>Device</th><th>Model</th><th>Location</th><th>IP address</th><th>For</th><th>Status</th>${anyEdit ? "<th></th>" : ""}</tr></thead><tbody>${groups.map(g => {
        const canEdit = canEditCell(g.it, "ips");
        const status = g.retired ? `Reserved (${esc(g.it.condition)})` : g.old ? `Not checked in ${ageText(g.age)}${canEdit ? ` · <button type="button" class="link-btn" data-ipconfirm="${esc(g.it.id)}">Confirm</button>` : ""}` : "In use";
        return `<tr class="${g.clash ? "ip-clash-any" : ""} ${g.old || g.retired ? "ip-old" : ""}"><td>${esc(assetLabel(g.it))}</td><td>${esc(`${dv(g.it.brand)} ${dv(g.it.model)}`.trim())}</td><td>${esc([dv(g.it.itemSpace), dv(g.it.itemLocation)].filter(Boolean).join(" › "))}${dv(g.it.designation) ? ` · ${esc(dv(g.it.designation))}` : ""}</td><td class="mono ip-addr">${g.lines.map(l => `<div class="${l.clash ? "ip-clash-line" : ""}">${esc(l.ip)}${l.ok ? "" : ` <span class="ip-tag">check format</span>`}${l.clash ? ` <span class="ip-tag">clash</span>` : ""}</div>`).join("")}</td><td>${g.lines.map(l => `<div>${esc(l.why) || "&nbsp;"}</div>`).join("")}</td><td>${status}</td>${anyEdit ? `<td>${canEdit ? pencilBtn(g.it.id, "Edit IP addresses") : ""}</td>` : ""}</tr>`;
    }).join("")}</tbody></table></div></div>`;
}
const pencilBtn = (id, tip) => `<button type="button" class="icon-btn ip-pencil" data-ipedit="${esc(id)}" title="${tip}" aria-label="${tip}">✎</button>`;
document.addEventListener("click", async e => {
    const c = e.target.closest("[data-ipconfirm]");
    if (c) {   // one small write: "these addresses are still right"
        const it = assetById(c.dataset.ipconfirm);
        if (!it || !canEditCell(it, "ips")) return;
        try { await commitOps([{ op: "update", col: "inventory", id: it.id, data: { ipsAt: nowIso(), ...meta() } }]); toast("Confirmed"); } catch (err) { console.error(err); toast(friendlyError(err), "err"); }
        return;
    }
    const pen = e.target.closest("[data-ipedit]");
    if (pen) editAsset(pen.dataset.ipedit);   // only the pencil opens the editor: a stray tap on a row does nothing
});

// ---------- Software page ----------
function renderSoftware() {
    if (!$("view-sw") || !tabOn("net")) return;
    const all = canViewCol("software") ? inventory.filter(a => dv(a.software).trim()) : [];
    const locSel = $("sw-loc"), want = locSel.value || "ALL";
    const locs = [...new Set(all.map(a => dv(a.itemLocation)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    locSel.innerHTML = `<option value="ALL">All locations</option>` + locs.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join("");
    locSel.value = [...locSel.options].some(o => o.value === want) ? want : "ALL";
    const cmp = $("sw-compare"); cmp.setAttribute("aria-pressed", String(swComparing)); cmp.textContent = swComparing ? "Show every device" : "Compare matching models";
    ["sw-loc", "sw-sort"].forEach(id => $(id).classList.toggle("hidden", swComparing));
    if (swComparing && all.length) { $("sw-body").innerHTML = swCompareHtml(lc($("sw-search").value.trim())); return; }
    const q = lc($("sw-search").value.trim()), loc = locSel.value, sort = $("sw-sort").value;
    const when = a => a.softwareAt || "";
    let rows = all.filter(a => (loc === "ALL" || dv(a.itemLocation) === loc) && (!q || lc(`${assetLabel(a)} ${a.brand} ${a.model} ${parseSw(a.software).map(r => r.ver + " " + r.why).join(" ")} ${a.itemLocation} ${a.designation}`).includes(q)));
    rows.sort((a, b) => sort === "NAME" ? assetLabel(a).localeCompare(assetLabel(b))
        : sort === "NEW" ? when(b).localeCompare(when(a)) : (when(a) || "0").localeCompare(when(b) || "0") || assetLabel(a).localeCompare(assetLabel(b)));
    const body = $("sw-body");
    if (!all.length) { body.innerHTML = `<div class="empty-state">No software versions yet. Open an asset, press Edit and fill in its software. ${netStartBtn()}</div>`; return; }
    if (!rows.length) { body.innerHTML = `<div class="empty-state">Nothing matches.</div>`; return; }
    const anyEdit = rows.some(a => canEditCell(a, "software"));
    body.innerHTML = `<div class="panel"><div class="table-scroll"><table class="data-table"><thead><tr><th>Device</th><th>Model</th><th>Location</th><th>Software version</th><th>For</th><th>Version updated</th>${anyEdit ? "<th></th>" : ""}</tr></thead><tbody>${rows.map(a => {
        const age = daysAgo(a.softwareAt), old = age !== null && age > IP_OLD_DAYS;
        return `<tr class="${old || age === null ? "ip-old" : ""}"><td>${esc(assetLabel(a))}</td><td>${esc(`${dv(a.brand)} ${dv(a.model)}`.trim())}</td><td>${esc([dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" › "))}${dv(a.designation) ? ` · ${esc(dv(a.designation))}` : ""}</td><td class="sw-ver">${parseSw(a.software).map(r => `<div><b>${esc(r.ver)}</b></div>`).join("")}</td><td>${parseSw(a.software).map(r => `<div>${esc(r.why) || "&nbsp;"}</div>`).join("")}</td><td>${age === null ? "Date not recorded" : esc(sgDate(a.softwareAt)) + (old ? ` · ${ageText(age)} ago` : "")}</td>${anyEdit ? `<td>${canEditCell(a, "software") ? pencilBtn(a.id, "Edit software version") : ""}</td>` : ""}</tr>`;
    }).join("")}</tbody></table></div></div>`;
}
