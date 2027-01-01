// =====================================================================
// Admin: Users & Permissions (approvals + access editor) and Branding
//
// Access editor: pick a person or a role template on the left, tick what they can do on the right,
// then press Save. Nothing is written until Save, so changes can be reviewed and discarded.
// =====================================================================
let accessSel = null;      // "tpl:Member" | user id
let accessDraft = null;    // { role, perm, viewCols, editCols, viewCats, editCats }
let accessBase = "";       // JSON of the saved state the draft started from
let accessQuery = "";
// v7.3 (the 47 controls): Co-Admins given a tick for it do that part of this page, for Members only. An Admin does all of it.
const mayTick = u => isAdmin() || (coTool("ticks") && !!u && u.role === "Member" && u.id !== authUser.uid);
const mayName = u => isAdmin() || (coTool("names") && !!u && u.role === "Member" && u.id !== authUser.uid);
const mayDisable = u => isAdmin() || (coTool("disable") && !!u && u.role === "Member" && u.id !== authUser.uid);
const peopleEditor = () => isAdmin() || ["approve", "names", "disable", "ticks"].some(coTool);

const activeUsers = () => users.filter(u => u.status === "active")
    .sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0) || ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.email.localeCompare(b.email));
const personName = u => u.displayName || u.email.split("@")[0];
const accessDirty = () => !!accessDraft && JSON.stringify(accessDraft) !== accessBase;
const copy = o => JSON.parse(JSON.stringify(o));
const dupCasual = u => !!u.casualId && users.some(x => x.id !== u.id && x.casualId === u.casualId && x.status !== "rejected");

function renderUsers() {
    if (!$("pending-users-list")) return;
    const full = isAdmin(), some = peopleEditor(), part = (id, on) => $(id).classList.toggle("hidden", !on);
    part("users-admin", some);
    part("pw-reset-panel", !some);
    $("users-sub").textContent = full ? "Approve sign-ups and control exactly what each person can see and do."
        : some ? "The parts of this page an Admin gave you, for Members only." : "Give someone a temporary password when they're locked out.";
    if (!some) return renderPwResetPanel();
    part("users-pending", coTool("approve"));
    part("users-access", full || ["names", "disable", "ticks", "resetPw"].some(coTool));
    part("users-inactive", coTool("disable"));
    const pending = users.filter(u => u.status === "pending").sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const inactive = users.filter(u => full ? !["pending", "active"].includes(u.status) : u.status === "disabled" && u.role === "Member");
    const own = ownTemplates();
    const roleOptions = picked => !full ? `<option>Member</option>` : ROLES.slice().reverse().map(r => `<option ${picked === r ? "selected" : ""}>${r}</option>`).join("")
        + (own.length ? `<optgroup label="Your own templates">${own.map(t => `<option value="own:${esc(t.id)}" ${picked === "own:" + t.id ? "selected" : ""}>${esc(t.name)} (${esc(t.role)})</option>`).join("")}</optgroup>` : "");

    $("pending-users-list").innerHTML = pending.length ? pending.map(u => `<tr>
        <td><b>${esc(u.email)}</b><div class="u-sub">${u.emailVerified ? `<span class="ok-tag">✓ email verified</span>` : `<span class="warn-tag" title="They haven't clicked the link in the verification email yet">email not verified yet</span>`}</div></td><td>${esc(u.displayName || "—")}</td>
        <td class="mono nowrap">${u.casualId ? esc(u.casualId) + (dupCasual(u) ? ` <span class="custom-badge" title="Another account uses this Casual ID">duplicate</span>` : "") : `<span class="muted">Full-time</span>`}</td>
        <td class="nowrap">${fmtDateTime(u.createdAt)}</td>
        <td><select class="role-select" data-role-for="${esc(u.id)}" aria-label="Role for ${esc(u.email)}">${roleOptions(pendingRoles.get(u.id))}</select></td>
        <td class="nowrap"><button type="button" class="btn btn-ok btn-sm" data-uact="approve" data-uid="${esc(u.id)}" ${u.emailVerified ? "" : `disabled title="Can be approved once they verify their email"`}>Approve</button>
            <button type="button" class="btn btn-danger btn-sm" data-uact="reject" data-uid="${esc(u.id)}">Reject</button></td>
    </tr>`).join("") : `<tr><td colspan="6" class="empty-cell">No pending sign-ups</td></tr>`;

    renderAccess();

    $("inactive-users-list").innerHTML = inactive.length ? inactive.map(u => `<tr>
        <td><b>${esc(u.email)}</b></td><td><span class="st st-missing">${esc(u.status)}</span></td>
        <td><button type="button" class="btn btn-sm" data-uact="restore" data-uid="${esc(u.id)}">${full ? "Move back to pending" : "Restore"}</button></td></tr>`).join("")
        : `<tr><td colspan="3" class="empty-cell">None</td></tr>`;
}

// B31: a role picked for someone waiting for approval stays picked when the list is drawn again.
const pendingRoles = new Map();
$("view-users").addEventListener("change", e => { const id = e.target.dataset.roleFor; if (id) pendingRoles.set(id, e.target.value); });

// ---------- Access editor ----------
function accessSource(id) {
    if (!id) return null;
    if (id.startsWith("tpl:")) { const role = id.slice(4); return isAdmin() && TEMPLATE_ROLES.includes(role) ? { tpl: true, role } : null; }
    if (id.startsWith("own:")) { const t = isAdmin() && ownTemplates().find(x => x.id === id.slice(4)); return t ? { tpl: true, own: t, role: t.role } : null; }
    const u = accessPeople().find(x => x.id === id);
    return u ? { user: u, role: u.role } : null;
}
// Whom this page may show: everyone active for an Admin, active Members for a Co-Admin.
const accessPeople = () => activeUsers().filter(u => isAdmin() || (u.role === "Member" && u.id !== authUser.uid));
// v7.3: an Admin's own templates, a set of ticks under a name ("Senior crew"), kept with the two standard ones in settings/roles.
const MAX_OWN = 20;
const ownTemplates = () => Object.entries((settings.roles && settings.roles.own) || {}).filter(([, t]) => t && TEMPLATE_ROLES.includes(t.role)).map(([id, t]) => ({ ...t, id, name: String(t.name || "Untitled") })).sort((a, b) => a.name.localeCompare(b.name));
const templateOf = src => src.own ? resolveTemplate(src.role, { [src.role]: src.own }) : roleTemplate(src.role);
function savedState(src) {
    if (src.tpl) { const t = templateOf(src); return { role: src.role, perm: t.perm, viewCols: t.viewCols, editCols: t.editCols, viewCats: t.viewCats, editCats: t.editCats }; }
    const u = src.user;
    return { role: u.role, perm: effectivePerm(u), viewCols: [...(u.viewCols || [])], editCols: [...(u.editCols || [])], viewCats: [...(u.viewCats || [])], editCats: [...(u.editCats || [])], until: u.accessUntil || "" };
}
function loadDraft(id) {
    const src = accessSource(id);
    accessSel = src ? id : null;
    accessDraft = src ? savedState(src) : null;
    accessBase = accessDraft ? JSON.stringify(accessDraft) : "";
}

function accessListItems() {
    const q = lc(accessQuery).trim();
    const tpls = !isAdmin() ? [] : [...TEMPLATE_ROLES.map(role => ({ id: "tpl:" + role, name: `${role} template`, sub: `What new ${role}s get · ${plural(users.filter(u => u.status === "active" && u.role === role).length, "person")}`, tpl: true })),
        ...ownTemplates().map(t => ({ id: "own:" + t.id, name: t.name, sub: `Your own template, for ${t.role}s`, tpl: true }))];
    const people = accessPeople().map(u => ({ id: u.id, name: personName(u), sub: `${u.role} · ${u.casualId || "Full-time"} · ${loginLabel(u.email, u.displayName)}`, user: u,
        custom: u.role !== "Admin" && differsFromTemplate(u, roleTemplate(u.role)) }));
    const match = it => !q || lc(`${it.name} ${it.sub}`).includes(q);
    return { tpls, people: people.filter(match), total: people.length };   // templates always stay in view
}

let accPicked = false;      // on a phone: the list first, then the person
function renderAccess() {
    const host = $("access-editor");
    if (!host) return;
    // Keep an in-progress draft through live updates; otherwise follow the saved data.
    if (accessSel && !accessSource(accessSel)) loadDraft(null);
    if (!accessSel) { if (isAdmin()) loadDraft("tpl:Member"); }
    else if (!accessDirty()) loadDraft(accessSel);

    host.innerHTML = `<div class="acc ${accPicked ? "picked" : ""}">
        <aside class="acc-list panel" aria-label="People and templates">
            <div class="acc-search"><input type="search" id="acc-search" class="filter-input" placeholder="Search people…" value="${esc(accessQuery)}" aria-label="Search people"></div>
            <div class="acc-items" id="acc-items">${accessItemsHtml()}</div>
        </aside>
        <div class="acc-pane panel" id="acc-pane">${accessPaneHtml()}</div>
    </div>`;
    syncAccessPane();
}

function accessItemsHtml() {
    const { tpls, people, total } = accessListItems();
    const item = it => `<button type="button" class="acc-item ${it.id === accessSel ? "on" : ""} ${it.tpl ? "tpl" : ""}" data-acc-pick="${esc(it.id)}" aria-pressed="${it.id === accessSel}">
        <span class="acc-av">${it.tpl ? "⚙" : esc(initials(it.name.replace(/\(.*?\)/g, "")))}</span>
        <span class="acc-txt"><span class="u-name">${esc(it.name)}${it.user && it.user.isPrimary ? " 👑" : ""}${it.custom ? `<span class="custom-badge">custom</span>` : ""}${it.user && it.user.mustChangePassword ? `<span class="custom-badge" title="Has a temporary password and must set a new one at next sign-in">temp password</span>` : ""}${accessEnded(it.user) ? `<span class="custom-badge" title="Their last day of access was ${esc(fmtDate(it.user.accessUntil))}">access ended</span>` : ""}</span><span class="u-sub">${esc(it.sub)}</span></span>
        ${it.id === accessSel && accessDirty() ? `<span class="acc-dot" title="Unsaved changes"></span>` : ""}</button>`;
    return `${tpls.length ? `<p class="acc-group">Role templates</p>${tpls.map(item).join("")}` : ""}
        <p class="acc-group">People <span class="muted">${people.length === total ? total : `${people.length} of ${total}`}</span></p>
        ${people.map(item).join("") || `<p class="muted small acc-none">No one matches “${esc(accessQuery)}”</p>`}`;
}

function accessPaneHtml() {
    const src = accessSource(accessSel);
    if (!src) return `<p class="empty-cell">Pick a person${isAdmin() ? " or template" : ""} on the left.</p>`;
    const d = accessDraft, u = src.user;
    const self = u && u.id === authUser.uid;
    const roleLocked = u && (u.isPrimary || self);
    const isAdm = d.role === "Admin";
    const title = src.own ? esc(src.own.name) : src.tpl ? `${esc(src.role)} template` : esc(personName(u));
    const sub = src.own ? `Your own template, for ${esc(src.role)}s. Nobody gets it by itself: press “Give to people”, or pick it when you approve a sign-up. Changing it later doesn't change the people who already have it.` : src.tpl ? `Copied onto people when they're approved as ${esc(src.role)} or moved to this role. Use “Apply” to push changes to existing ${esc(src.role)}s.`
        : `${esc(loginLabel(u.email, u.displayName))} · ${u.casualId ? `Casual ID <b class="mono">${esc(u.casualId)}</b>` : `<b>Full-time</b> (no Casual ID)`}${dupCasual(u) ? ` <span class="custom-badge">duplicate</span>` : ""}
            ${mayName(u) ? `<button type="button" class="link-btn" data-acc-act="casual">Edit name or ID</button>` : ""}${(crewRoleMap[u.id] || []).length ? ` · Crew roles <b>${(crewRoleMap[u.id]).map(esc).join(" ")}</b> <span class="muted">(ticked in My Availability › Team)</span>` : ""} · <span title="Refreshed about once a day, to keep database reads low">last seen ${u.lastSeen ? fmtDateTime(u.lastSeen) : "never"}</span>`;

    const head = `<button type="button" class="btn btn-sm acc-back" data-acc-back>‹ People</button><div class="acc-head">
        <div><h3>${title}</h3><p class="muted small">${sub}</p></div>
        ${u && isAdmin() ? `<div class="field acc-role"><label for="acc-role">Role</label>
            <select id="acc-role" class="role-select" ${roleLocked ? "disabled" : ""}>${ROLES.map(r => `<option ${d.role === r ? "selected" : ""}>${r}</option>`).join("")}</select>
            ${roleLocked ? `<span class="u-sub">${u.isPrimary ? "Primary admin" : "Your own role"} can't be changed</span>` : ""}</div>` : ""}
    </div>
    ${u && d.role !== "Admin" && (isAdmin() || u.accessUntil) ? `<div class="acc-until">${isAdmin() ? `<label for="acc-until">Last day of access</label> <input type="date" id="acc-until" min="2020-01-01" max="2099-12-31" value="${esc(d.until || "")}">
        <span class="muted small">Empty = no end. After this day (Singapore time) the database shuts them out. Bookings they still have stay until someone takes them off.</span>`
        : `<span class="muted small">Last day of access: <b>${esc(fmtDate(u.accessUntil))}</b> (set by an Admin)</span>`}</div>` : ""}`;

    if (isAdm) return `${head}<div class="acc-admin"><b>Full access.</b> Admins can use every feature, see every row and column, and manage users and branding.</div>${accessBar(src)}`;
    if (!src.tpl && !mayTick(u)) return `${head}<p class="muted small acc-admin">What ${title} may do is set by an Admin.</p>${accessBar(src)}`;

    const tools = `<div class="acc-tools">
        <input type="search" id="acc-feat-search" class="filter-input" placeholder="Filter features…" aria-label="Filter features">
        <button type="button" class="btn btn-sm" data-acc-bulk="all">Tick everything</button>
        <button type="button" class="btn btn-sm" data-acc-bulk="none">Clear everything</button>
        ${u ? `<button type="button" class="btn btn-sm" data-acc-bulk="template">Reset to ${esc(d.role)} template</button>` : ""}
        ${isAdmin() && u && ownTemplates().some(t => t.role === d.role) ? `<select id="acc-own" class="filter-input" aria-label="Load one of your own templates"><option value="">Load your own template…</option>${ownTemplates().filter(t => t.role === d.role).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select>` : ""}
        ${isAdmin() ? `<button type="button" class="btn btn-sm" data-acc-act="saveas" title="Keep these ticks under a name, to give to other people">Save as a template…</button>` : ""}
    </div>`;

    const mods = PERM_MODULES.map(m => `<fieldset class="acc-mod" data-acc-mod="${m.key}">
        <legend><label class="acc-all"><input type="checkbox" data-acc-mall="${m.key}"> <b>${esc(m.label)}</b></label><span class="u-sub" data-acc-count="${m.key}"></span></legend>
        ${m.features.map(f => {
            // only Admins newly give these three. A Co-Admin who may set ticks can leave them on, or take them away.
            const big = BIG_TICKS.includes(m.key + "." + f.key) && !isAdmin() && !(u && ((u.perm || {})[m.key] || {})[f.key] === true);
            const locked = big || isLocked(d.role, m.key, f.key);
            const need = permNeeds(m.key, f.key);
            return `<label class="acc-feat ${locked ? "locked" : ""} ${f.part ? "acc-part" : ""}" ${need ? `data-acc-need="${need}"` : ""} data-acc-text="${esc(lc(m.label + " " + f.label))}">
                <input type="checkbox" data-acc-f="${m.key}.${f.key}" ${d.perm[m.key][f.key] ? "checked" : ""} ${locked ? "disabled" : ""}>
                <span><span>${esc(f.label)}${f.srv ? ` <span class="srv" title="Enforced by the server">●</span>` : ""}</span>
                ${big ? `<span class="u-sub">Only an Admin can give this</span>` : locked ? `<span class="u-sub">Not allowed for ${esc(d.role)}s</span>` : f.hint ? `<span class="u-sub">${esc(f.hint)}</span>` : ""}</span></label>`;
        }).join("")}</fieldset>`).join("");

    const has = (list, k) => (d[list] || []).includes(k);
    const fieldRows = ALL_FIELDS.map(f => {
        const isGroup = !ROW_KEYS.includes(f.key);
        return `<tr><td>${esc(f.label)}${isGroup ? ` <span class="muted small">(always visible)</span>` : ""}</td>
            <td class="c"><input type="checkbox" data-acc-view="${f.key}" ${isGroup || has("viewCols", f.key) ? "checked" : ""} ${isGroup ? "disabled" : ""} aria-label="See ${esc(f.label)}"></td>
            <td class="c"><input type="checkbox" data-acc-edit="${f.key}" ${has("editCols", f.key) ? "checked" : ""} aria-label="Edit ${esc(f.label)}"></td></tr>`;
    }).join("");
    const cats = uniq([...allCategories(), ...(d.viewCats || []), ...(d.editCats || [])]).sort();
    const catBoxes = (attr, list) => cats.map(c => `<label class="cat-box"><input type="checkbox" data-${attr}="${esc(c)}" ${has(list, c) ? "checked" : ""}> ${esc(c)}</label>`).join("") || `<span class="muted small">No categories yet</span>`;

    const scope = `<details class="acc-scope" ${accessScopeOpen ? "open" : ""} id="acc-scope">
        <summary><b>Rows &amp; columns</b> <span class="u-sub" id="acc-scope-sum"></span></summary>
        <div class="access-grid">
            <div>
                <p class="muted small">See = shown in tables and exports. Edit = can change it (Condition stays editable even with the edit lock on). Edit implies see. Unticking See hides a column on screen and in downloads made here; it is not a lock, because the app still receives the whole record. Keep anything truly private out of the asset fields.</p>
                <table class="perm-table"><thead><tr><th>Field</th><th class="c">See</th><th class="c">Edit</th></tr></thead><tbody>${fieldRows}</tbody></table>
                <div class="toolbar" style="margin-top:.5rem">
                    <button type="button" class="btn btn-sm" data-acc-bulk="view-all">See all</button>
                    <button type="button" class="btn btn-sm" data-acc-bulk="edit-none">No edit</button>
                    <button type="button" class="btn btn-sm" data-acc-bulk="edit-cond">Condition only</button>
                    <button type="button" class="btn btn-sm" data-acc-bulk="edit-all">Edit all</button>
                </div>
            </div>
            <div class="form-stack">
                <p class="muted small">Leave all unticked for <b>every</b> category. Category visibility is enforced by the server.</p>
                <div class="field"><label>Can see categories</label><div class="cat-list">${catBoxes("acc-vcat", "viewCats")}</div></div>
                <div class="field"><label>Can edit categories</label><div class="cat-list">${catBoxes("acc-ecat", "editCats")}</div></div>
            </div>
        </div>
    </details>`;

    return `${head}${tools}<div class="acc-mods">${mods}</div>${scope}${accessBar(src)}`;
}
let accessScopeOpen = false;

function accessBar(src) {
    const n = src.tpl && !src.own ? users.filter(u => u.status === "active" && u.role === src.role).length : 0;
    const u = src.user;
    return `<div class="acc-bar">
        <span class="acc-state" id="acc-state"></span>
        ${src.own ? `<button type="button" class="btn btn-sm" data-acc-act="give">Give to people…</button>
            <button type="button" class="btn btn-sm" data-acc-act="renameown">Rename</button><button type="button" class="btn btn-danger btn-sm" data-acc-act="dropown">Delete</button>` : src.tpl ? `<button type="button" class="btn btn-sm" data-acc-act="apply" ${n ? "" : "disabled"} title="Overwrite these people's access with the saved template">Apply to ${plural(n, src.role)}…</button>` : ""}
        ${u && coTool("resetPw") ? `<button type="button" class="btn btn-sm" data-acc-act="resetpw" ${u.isPrimary || u.id === authUser.uid ? `disabled title="${u.isPrimary ? "The primary admin's password can't be reset by others" : "Use Change password (sidebar) for your own account"}"` : ""}>Reset password…</button>` : ""}
        ${u && mayDisable(u) ? `<button type="button" class="btn btn-danger btn-sm" data-uact="disable" data-uid="${esc(u.id)}" ${u.isPrimary || u.id === authUser.uid ? "disabled" : ""}>Disable account</button>` : ""}
        <span class="acc-spacer"></span>
        ${src.tpl || mayTick(u) ? `<button type="button" class="btn btn-ghost" data-acc-act="discard">Discard</button>
        <button type="button" class="btn btn-primary" data-acc-act="save" id="acc-save">Save changes</button>` : ""}
    </div>`;
}

// Refresh the bits that depend on the draft without rebuilding the pane (keeps focus and scroll).
function syncAccessPane() {
    const pane = $("acc-pane");
    if (!pane || !accessDraft) return;
    const d = accessDraft;
    PERM_MODULES.forEach(m => {
        const all = pane.querySelector(`[data-acc-mall="${m.key}"]`);
        if (!all) return;
        const open = m.features.filter(f => !isLocked(d.role, m.key, f.key));
        const on = open.filter(f => d.perm[m.key][f.key]).length;
        all.checked = on === open.length && on > 0;
        all.indeterminate = on > 0 && on < open.length;
        pane.querySelector(`[data-acc-count="${m.key}"]`).textContent = `${on} of ${open.length}`;
    });
    // a tick that depends on another one is greyed while that one is off (it keeps its own value)
    pane.querySelectorAll("[data-acc-need]").forEach(l => { const [m, f] = l.dataset.accNeed.split("."); l.classList.toggle("waits", !(d.perm[m] || {})[f]); });
    const sum = $("acc-scope-sum");
    if (sum) sum.textContent = `· see ${d.viewCols.length}/${ROW_KEYS.length} columns, ${d.viewCats.length ? plural(d.viewCats.length, "category") : "all categories"} · edit ${d.editCols.length ? `${d.editCols.length} fields` : "nothing"}`;
    const dirty = accessDirty();
    const st = $("acc-state");
    if (st && !pane.querySelector("#acc-save")) st.textContent = "";
    else if (st) { st.textContent = dirty ? `● ${plural(accessChanges().length, "unsaved change")}` : "✓ All changes saved"; st.classList.toggle("dirty", dirty); }
    pane.querySelectorAll("[data-acc-act='save'], [data-acc-act='discard']").forEach(b => { b.disabled = !dirty; });
    const items = $("acc-items");
    if (items) items.innerHTML = accessItemsHtml();
}

// Human-readable list of what the draft changes.
function accessChanges() {
    if (!accessDraft) return [];
    const b = JSON.parse(accessBase), d = accessDraft, out = [];
    if (b.role !== d.role) out.push(`Role ${b.role} → ${d.role}`);
    if ((b.until || "") !== (d.until || "") && d.role !== "Admin") out.push(d.until ? `Last day of access ${d.until}` : "No last day of access");
    if (d.role !== "Admin") {
        PERM_MODULES.forEach(m => m.features.forEach(f => {
            if (!!b.perm[m.key][f.key] !== !!d.perm[m.key][f.key]) out.push(`${m.label}: ${f.label} ${d.perm[m.key][f.key] ? "on" : "off"}`);
        }));
        const same = (x = [], y = []) => x.length === y.length && x.every(v => y.includes(v));
        if (!same(b.viewCols, d.viewCols) || !same(b.editCols, d.editCols)) out.push(`Columns: see ${d.viewCols.length}, edit ${d.editCols.length}`);
        if (!same(b.viewCats, d.viewCats) || !same(b.editCats, d.editCats)) out.push(`Categories: ${d.viewCats.length ? d.viewCats.join("/") : "all"}`);
    }
    return out;
}

async function confirmLeaveAccess() {
    if (!accessDirty()) return true;
    return uiConfirm({ title: "Discard unsaved changes?", danger: true, confirmText: "Discard",
        message: `You have ${plural(accessChanges().length, "unsaved change")} for ${accessTitle()}.` });
}
const accessTitle = () => { const s = accessSource(accessSel); return !s ? "" : s.own ? `the template “${s.own.name}”` : s.tpl ? `the ${s.role} template` : personName(s.user); };

async function pickAccess(id) {
    if (id === accessSel) return;
    if (!(await confirmLeaveAccess())) return;
    loadDraft(id);
    accPicked = true;
    renderAccess();
    const pane = $("acc-pane");
    if (pane && window.innerWidth < 900) pane.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function saveAccess() {
    const src = accessSource(accessSel);
    if (!src || !accessDirty()) return;
    const d = accessDraft;
    if (d.viewCats.length > 30) return toast("Pick 30 categories or fewer (or none for all).", "err");
    if (d.viewCats.length) d.editCats = d.editCats.filter(c => d.viewCats.includes(c));
    // a mistyped year would shut them out at once (0002) or never (20277)
    if (src.user && d.role !== "Admin" && d.until && d.until !== (src.user.accessUntil || "")) {
        if (!/^20[2-9]\d-\d{2}-\d{2}$/.test(d.until)) return toast("Check the year of the last day of access.", "err");
        if (d.until < today() && !(await uiConfirm({ title: "That day has passed", danger: true, confirmText: "Shut them out now", message: `${personName(src.user)} can't use the app once you save.` }))) return;
    }
    const changes = accessChanges();
    const note = changes.slice(0, 6).join("; ") + (changes.length > 6 ? `; +${changes.length - 6} more` : "");
    const btn = $("acc-save");
    if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    let ok;
    if (!isAdmin() && src.user) BIG_TICKS.forEach(t => { const [m, f] = t.split("."); if (((src.user.perm || {})[m] || {})[f] !== true && d.perm[m]) d.perm[m][f] = false; });
    const set = { perm: applyLocks(d.role, copy(d.perm)), permV: PERM_V, viewCols: d.viewCols, editCols: d.editCols, viewCats: d.viewCats, editCats: d.editCats };
    if (src.own) ok = await saveOwnTemplate(src.own.id, { ...set, name: src.own.name, role: src.role }, "Own template changed", src.own.name, note);
    else if (src.tpl) ok = await saveTemplate(src.role, set, note);
    else {
        const patch = !isAdmin() ? set : d.role === "Admin" ? { role: "Admin", ...roleTemplate("Admin"), accessUntil: "" } : { role: d.role, ...set, ...((d.until || "") !== (src.user.accessUntil || "") ? { accessUntil: d.until || "" } : {}) };
        ok = await saveUser(src.user, patch, d.role !== src.user.role ? "Role changed" : "Access changed", note);
    }
    if (ok && isAdmin() && d.role === "Co-Admin" && d.perm.admin.approve) await keepMemberTemplate();
    if (ok) {
        toast(`Saved ${accessTitle()} · ${plural(changes.length, "change")}`);
        accessBase = JSON.stringify(accessDraft);  // the live snapshot will refresh the draft too
        renderAccess();
    } else if (btn) { btn.disabled = false; btn.textContent = "Save changes"; }
}

function accessToggleView(key, on) {
    const d = accessDraft;
    if (on) { if (ROW_KEYS.includes(key) && !d.viewCols.includes(key)) d.viewCols.push(key); }
    else { d.viewCols = d.viewCols.filter(k => k !== key); d.editCols = d.editCols.filter(k => k !== key); }
}

function accessBulk(kind) {
    const d = accessDraft, pane = $("acc-pane");
    const setAllFeatures = val => PERM_MODULES.forEach(m => m.features.forEach(f => { d.perm[m.key][f.key] = val && !isLocked(d.role, m.key, f.key); }));
    if (kind === "all") setAllFeatures(true);
    else if (kind === "none") setAllFeatures(false);
    else if (kind === "template") { const t = roleTemplate(d.role); Object.assign(d, { perm: copy(t.perm), viewCols: [...t.viewCols], editCols: [...t.editCols], viewCats: [...t.viewCats], editCats: [...t.editCats] }); }
    else if (kind === "view-all") d.viewCols = [...ROW_KEYS];
    else if (kind === "edit-none") d.editCols = [];
    else if (kind === "edit-cond") { d.editCols = ["condition"]; if (!d.viewCols.includes("condition")) d.viewCols.push("condition"); }
    else if (kind === "edit-all") { d.editCols = [...ALL_FIELD_KEYS]; d.viewCols = [...ROW_KEYS]; }
    accessScopeOpen = !!(($("acc-scope") || {}).open);
    pane.innerHTML = accessPaneHtml();
    syncAccessPane();
}

async function applyTemplateTo(role) {
    if (accessDirty() && !(await uiConfirm({ title: "Save the template first?", message: "Apply uses the saved template. Your unsaved ticks would be ignored.", confirmText: "Save then apply" }))) return;
    if (accessDirty()) { await saveAccess(); if (accessDirty()) return; }       // B28: not saved = not applied (saveAccess said why)
    const targets = users.filter(u => u.status === "active" && u.role === role && u.id !== authUser.uid);
    if (!(await uiConfirm({ title: `Apply the ${role} template?`, confirmText: `Apply to ${plural(targets.length, "person")}`,
        message: `Overwrites features, rows and columns for:\n${targets.map(u => "• " + u.email).join("\n")}` }))) return;
    const tpl = roleTemplate(role);
    try {
        await commitOps([...targets.map(u => ({ op: "update", col: "users", id: u.id, data: tpl })),
            makeLog("Role template applied", { label: `${role} template` }, [], `${targets.length} people reset to the template`)]);
        toast(`Template applied to ${plural(targets.length, "person")}`);
    } catch (err) { toast(friendlyError(err), "err"); }
}

// A Co-Admin who approves sign-ups gives exactly the ticks stored as the Member template (the database compares them), so the whole
// template has to be stored once, with the ticks added by this version.
async function keepMemberTemplate() {
    const t = settings.roles && settings.roles.Member;
    if (t && t.permV === PERM_V && PERM_MODULES.every(m => m.features.every(f => typeof ((t.perm || {})[m.key] || {})[f.key] === "boolean"))) return;
    try { await store.commitPlain([{ op: "merge", col: "settings", id: "roles", data: { Member: roleTemplate("Member") } }]); } catch (err) { toast(friendlyError(err), "err"); }
}

// ---------- An Admin's own templates (v7.3) ----------
async function saveOwnTemplate(id, data, action, name, note) {
    try { await commitOps([{ op: "merge", col: "settings", id: "roles", data: { own: { [id]: data } } }, makeLog(action, { label: name }, [], note || "")]); return true; }
    catch (err) { toast(friendlyError(err), "err"); return false; }
}
const ownNameProblem = (v, id) => { const n = v.trim(); return !n ? "Give it a name." : n.length > 40 ? "Keep it to 40 characters or fewer." : ownTemplates().some(t => t.id !== id && lc(t.name) === lc(n)) ? "You already have a template with this name." : ""; };
async function saveAsTemplate() {
    if (ownTemplates().length >= MAX_OWN) return toast(`${MAX_OWN} own templates at most. Delete one first.`, "err");
    const d = accessDraft, name = await uiConfirm({ title: "Save these ticks as a template", confirmText: "Save template",
        message: `Keeps the ticks, columns and categories shown now, for ${d.role}s. Nobody's access changes until you give it to them.`, input: { label: "Name", placeholder: "e.g. Senior crew", validate: v => ownNameProblem(v) } });
    if (typeof name !== "string") return;
    const id = "t" + nowMs().toString(36), n = name.trim();
    if (await saveOwnTemplate(id, { name: n, role: d.role, perm: applyLocks(d.role, copy(d.perm)), permV: PERM_V, viewCols: d.viewCols, editCols: d.editCols, viewCats: d.viewCats, editCats: d.editCats }, "Own template added", n)) toast(`Template “${n}” saved`);
}
async function renameOwn(t) {
    const name = await uiConfirm({ title: "Rename template", confirmText: "Rename", input: { label: "Name", value: t.name, validate: v => ownNameProblem(v, t.id) } });
    if (typeof name === "string" && name.trim() !== t.name && await saveOwnTemplate(t.id, { name: name.trim() }, "Own template changed", name.trim(), `Renamed from ${t.name}`)) toast("Renamed");
}
async function dropOwn(t) {
    if (!(await uiConfirm({ title: `Delete “${t.name}”?`, danger: true, confirmText: "Delete", message: "People who already have these ticks keep them." }))) return;
    try {
        await commitOps([{ op: "merge", col: "settings", id: "roles", data: { own: { [t.id]: Fv.drop() } } }, makeLog("Own template deleted", { label: t.name }, [], "")]);
        loadDraft(null); renderAccess(); toast(`“${t.name}” deleted`);
    } catch (err) { toast(friendlyError(err), "err"); }
}
async function giveOwn(t) {
    if (accessDirty()) return toast("Save or discard your changes to this template first.", "err");
    const list = accessPeople().filter(u => u.role === t.role && u.id !== authUser.uid);
    if (!list.length) return toast(`There are no other active ${t.role}s.`, "err");
    showModal({ title: `Give “${esc(t.name)}” to people`, size: "sm", body: `<form id="ow-form" class="form-stack" novalidate>
            <p class="muted small">Replaces what each ticked person may do, see and edit with this template.</p>
            <input type="search" id="ow-search" class="filter-input" placeholder="Search people…" aria-label="Search people">
            <div class="ow-list">${list.map(u => `<label class="check-inline" data-ow="${esc(lc(`${personName(u)} ${u.casualId || ""}`))}"><input type="checkbox" value="${esc(u.id)}"> ${esc(personName(u))} <span class="muted small">${esc(u.casualId || "Full-time")}</span></label>`).join("")}</div>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Give to ticked people</button></div></form>`,
        onMount(root) {
            root.querySelector("#ow-search").addEventListener("input", e => { const q = lc(e.target.value).trim(); root.querySelectorAll("[data-ow]").forEach(l => l.classList.toggle("hidden", !!q && !l.dataset.ow.includes(q))); });
            onSubmit(root.querySelector("#ow-form"), async e => {
                e.preventDefault();
                const ids = [...root.querySelectorAll(".ow-list input:checked")].map(x => x.value), tpl = templateOf({ own: t, role: t.role });
                if (!ids.length) return toast("Tick at least one person.", "err");
                try {
                    await commitOps([...ids.map(id => ({ op: "update", col: "users", id, data: tpl })), makeLog("Own template given", { label: t.name }, [], ids.map(id => personName(users.find(u => u.id === id))).slice(0, 20).join(", ") + (ids.length > 20 ? ` +${ids.length - 20} more` : ""))]);
                    closeDynModal(); toast(`Given to ${plural(ids.length, "person")}`);
                } catch (err) { toast(friendlyError(err), "err"); }
            });
        } });
}

// ---------- Temporary password ----------
function makeTempPassword() {
    const chars = "abcdefghjkmnpqrstuvwxyz23456789";  // no 0/o, 1/l/i
    const r = new Uint32Array(12);
    crypto.getRandomValues(r);
    const s = Array.from(r, n => chars[n % chars.length]).join("");
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

// v5.4: Co-Admins an Admin trusts with "Reset other people's passwords" get this list instead of the Admin page.
let pwQuery = "";
const pwResetTargets = () => users.filter(u => u.status === "active" && (isAdmin() ? u.role !== "Admin" : u.role === "Member") && !u.isPrimary && u.id !== authUser.uid)
    .sort((a, b) => personName(a).localeCompare(personName(b)));
function renderPwResetPanel() {
    const host = $("pw-reset-panel");
    if (!coTool("resetPw")) { host.innerHTML = ""; return; }
    const q = lc(pwQuery).trim();
    const list = pwResetTargets().filter(u => !q || lc(`${personName(u)} ${u.email} ${u.casualId || ""}`).includes(q));
    const had = document.activeElement && document.activeElement.id === "pw-search";
    host.innerHTML = `<div class="panel form-stack pw-panel">
        <p class="muted small">Pick the person, then <b>Reset password</b>. You get a temporary password to give them privately; at their next sign-in they must choose their own. Admins' passwords can only be reset by the Primary Admin; the Primary Admin's own password only by the host, from the backup Sheet.</p>
        <input type="search" id="pw-search" class="filter-input" placeholder="Search name, email or Casual ID…" value="${esc(pwQuery)}" aria-label="Search people">
        <div class="table-scroll"><table class="data-table compact"><thead><tr><th>Person</th><th>Role</th><th></th></tr></thead><tbody>
        ${list.slice(0, 100).map(u => `<tr><td><b>${esc(personName(u))}</b> <span class="u-sub">${esc(u.email)} · ${esc(u.casualId || "Full-time")}</span>${u.mustChangePassword ? ` <span class="custom-badge">temp password</span>` : ""}</td>
            <td>${esc(u.role)}</td><td class="nowrap"><button type="button" class="btn btn-sm" data-pw-reset="${esc(u.id)}">Reset password…</button></td></tr>`).join("")
            || `<tr><td colspan="3" class="empty-cell">${users.length ? "Nobody matches" : "Loading people…"}</td></tr>`}
        </tbody></table></div>
        ${list.length > 100 ? `<p class="muted small">Showing the first 100 - search to narrow it down.</p>` : ""}
    </div>`;
    if (had) { const i = $("pw-search"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
}
$("pw-reset-panel").addEventListener("input", e => { if (e.target.id === "pw-search") { pwQuery = e.target.value; renderPwResetPanel(); } });
$("pw-reset-panel").addEventListener("click", e => { const b = e.target.closest("[data-pw-reset]"); if (b) resetPasswordFor(users.find(u => u.id === b.dataset.pwReset)); });

async function resetPasswordFor(u) {
    if (!u || u.isPrimary || u.id === authUser.uid) return;
    if (u.role === "Admin" && !isPrimary()) return toast(ADMIN_ONLY_PRIMARY, "err");
    if (!isAdmin() && !(coTool("resetPw") && u.role === "Member" && u.status === "active")) return;
    const val = await uiConfirm({ title: `Reset password · ${personName(u)}`, confirmText: "Set temporary password",
        message: `${u.email} won't be able to use their old password. With the temporary one they sign in once, then must choose their own before they can use the app.`,
        input: { label: "Temporary password (you can type your own)", value: makeTempPassword(),
            validate: v => v.length < 8 ? "Use at least 8 characters." : v.length > 64 ? "Use 64 characters or fewer." : "" } });
    if (typeof val !== "string") return;
    if (!(await sameAccount(u))) return;
    const flag = { op: "update", col: "users", id: u.id, data: { mustChangePassword: true, tempPasswordSetAt: nowIso(), tempPasswordSetBy: myEmail() } };
    try {
        await store.commit([flag]);                 // flag first: the server only resets flagged accounts
        let done = null;
        try { done = await store.adminSetPassword(u.id, val); }
        catch (err) {
            const back = { op: "update", col: "users", id: u.id, data: { mustChangePassword: !!u.mustChangePassword } };
            try { await store.commit([back]); }
            catch (e) { throw new Error(`${friendlyError(err)} Their old password still works, but they may be asked to choose a new one. Try again when you have a signal.`); }
            throw err;
        }
        if (!(done && done.logged)) await commitOps([makeLog("Password reset", { label: u.email }, [], "Temporary password issued - must set a new one at next sign-in")]).catch(() => {});
    } catch (err) { return toast(friendlyError(err), "err"); }

    showModal({
        title: "Temporary password set", size: "sm", body: `
        <div class="form-stack">
            <p>Give this to <b>${esc(personName(u))}</b> (${esc(u.email)}) privately. It's shown only now.</p>
            <div class="temp-pw"><code id="tp-code">${esc(val)}</code><button type="button" class="btn btn-sm" id="tp-copy">Copy</button></div>
            <p class="muted small">At their next sign-in they enter it once, then pick a new password of their own.</p>
            <div class="form-actions"><button type="button" class="btn btn-primary" data-close>Done</button></div>
        </div>`,
        onMount(root) {
            root.querySelector("#tp-copy").addEventListener("click", async e => {
                try { await navigator.clipboard.writeText(val); e.target.textContent = "Copied ✓"; }
                catch (er) { e.target.textContent = "Select & copy"; }
            });
        }
    });
}

function editCasualId(u) {
    if (!mayName(u)) return;
    showModal({ title: `Name and Casual ID · ${esc(personName(u))}`, size: "sm", body: `<form id="nm-form" class="form-stack" novalidate>
            <div class="field"><label for="nm-name">Full name</label><input type="text" id="nm-name" maxlength="60" autocomplete="off" value="${esc(u.displayName || "")}"></div>
            <div class="field"><label for="nm-id">Casual ID (empty = full-time, no Casual ID)</label><input type="text" id="nm-id" maxlength="30" autocomplete="off" placeholder="e.g. C20417, or leave empty" value="${esc(u.casualId || "")}"></div>
            <p class="muted small">Shows and gear lists already saved keep the name they were saved with.</p>
            <p id="nm-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Save</button></div></form>`,
        onMount(root) {
            onSubmit(root.querySelector("#nm-form"), async e => {
                e.preventDefault();
                const name = root.querySelector("#nm-name").value.trim().replace(/\s+/g, " "), n = normCasualId(root.querySelector("#nm-id").value), bad = root.querySelector("#nm-error");
                const why = !name ? "Type their name." : n && !CASUAL_ID_RE.test(n) ? "Casual ID: letters, numbers, - and / only (up to 30)." : "";
                bad.textContent = why; bad.classList.toggle("hidden", !why);
                if (why) return;
                const patch = { ...(name !== (u.displayName || "") ? { displayName: name } : {}), ...(n !== (u.casualId || "") ? { casualId: n } : {}) };
                if (!Object.keys(patch).length) return closeDynModal();
                const note = [patch.displayName !== undefined ? `Name ${u.displayName || "(none)"} → ${name}` : "", patch.casualId !== undefined ? `Casual ID ${u.casualId || "(full-time)"} → ${n || "(full-time)"}` : ""].filter(Boolean).join("; ");
                if (await saveUser(u, patch, "Access changed", note)) { closeDynModal(); toast(`Saved for ${name}`); }
            });
        } });
}

// The database refuses these too: an Admin account can only be made, changed or reset by the primary Admin.
const BIG_TICKS = ["avail.book", "catalogue.delete", "logs.view"];
const ADMIN_ONLY_PRIMARY = "Only the primary Admin can make, change or reset an Admin account.";
// The people list on screen may come from a saved copy. Before a password, a role or access is changed, the account itself is read
// (1 read) and must be who the screen says it is.
async function sameAccount(u, patch) {
    let live = null;
    try { live = await store.getDoc("users", u.id); } catch (err) { toast(friendlyError(err), "err"); return false; }
    if (!live) { toast("That account doesn't exist any more. Nothing was changed.", "err"); return false; }
    const off = ["role", "email", "displayName"].filter(k => lc(live[k] || "") !== lc(u[k] || ""));
    if (off.length || !!live.isPrimary !== !!u.isPrimary) {
        Object.assign(u, live);
        if (accessDraft && accessSel === u.id) loadDraft(accessSel);      // what was chosen for the person on screen is not for this one
        requestRender(); if (currentView === "users") renderAccess();
        toast(`Nothing was changed. The list on this screen was not up to date: this account is ${personName(live)}, ${live.email || "no email"}, ${live.role}. Check it and try again.`, "err", 12000);
        return false;
    }
    if (patch && patch.role === "Admin" && live.role !== "Admin" && live.mustChangePassword) {
        toast(`${personName(live)} still has a temporary password that someone else knows. Make them an Admin after they have signed in and chosen their own.`, "err", 12000);
        return false;
    }
    return true;
}
async function saveUser(u, patch, logAction, note) {
    if (!isPrimary() && (u.role === "Admin" || patch.role === "Admin")) { toast(ADMIN_ONLY_PRIMARY, "err"); return false; }
    if (!(await sameAccount(u, patch))) return false;
    try {
        await commitOps([{ op: "update", col: "users", id: u.id, data: patch }, makeLog(logAction, { label: u.email }, [], note || "")]);
        return true;
    } catch (err) { toast(friendlyError(err), "err"); return false; }
}
async function saveTemplate(role, patch, note) {
    try {
        // Replace the role's template wholesale so unticked features are stored as false.
        await commitOps([{ op: "merge", col: "settings", id: "roles", data: { [role]: patch } }, makeLog("Role template changed", { label: `${role} template` }, [], note)]);
        return true;
    } catch (err) { toast(friendlyError(err), "err"); return false; }
}

// Leaving the page with unsaved access changes
window.addEventListener("beforeunload", e => { if (currentView === "users" && accessDirty()) { e.preventDefault(); e.returnValue = ""; } });

$("view-users").addEventListener("input", e => {
    if (e.target.id === "acc-search") { accessQuery = e.target.value; $("acc-items").innerHTML = accessItemsHtml(); return; }
    if (e.target.id === "acc-feat-search") {
        const q = lc(e.target.value).trim();
        document.querySelectorAll("#acc-pane .acc-mod").forEach(fs => {
            let any = false;
            fs.querySelectorAll(".acc-feat").forEach(l => { const hit = !q || l.dataset.accText.includes(q); l.classList.toggle("hidden", !hit); any = any || hit; });
            fs.classList.toggle("hidden", !any);
        });
    }
});

$("view-users").addEventListener("click", async e => {
    const pick = e.target.closest("[data-acc-pick]");
    if (pick) return pickAccess(pick.dataset.accPick);
    if (e.target.closest("[data-acc-back]")) { if (await confirmLeaveAccess()) { accPicked = false; loadDraft(accessSel); renderAccess(); } return; }
    const bulk = e.target.closest("[data-acc-bulk]");
    if (bulk && accessDraft) return accessBulk(bulk.dataset.accBulk);
    const act = e.target.closest("[data-acc-act]");
    if (act && accessDraft) {
        const k = act.dataset.accAct;
        if (k === "save") return saveAccess();
        if (k === "discard") { accessScopeOpen = !!(($("acc-scope") || {}).open); loadDraft(accessSel); return renderAccess(); }
        if (k === "saveas") return saveAsTemplate();
        const src = accessSource(accessSel);
        if (src && src.own && k === "give") return giveOwn(src.own);
        if (src && src.own && k === "renameown") return renameOwn(src.own);
        if (src && src.own && k === "dropown") return dropOwn(src.own);
        if (k === "apply") return applyTemplateTo(accessSource(accessSel).role);
        if (k === "casual") return editCasualId(accessSource(accessSel).user);
        if (k === "resetpw") return resetPasswordFor(accessSource(accessSel).user);
    }
    const b = e.target.closest("[data-uact]");
    if (!b) return;
    const u = users.find(x => x.id === b.dataset.uid);
    if (!u) return;
    const a = b.dataset.uact;
    if (!(a === "approve" || a === "reject" ? coTool("approve") : mayDisable(u))) return;
    if (a === "approve" && !isAdmin()) {
        // exactly what the Admins stored as the Member template; the database compares the two
        const t = settings.roles && settings.roles.Member;
        if (!t || t.permV !== PERM_V) return toast("The Member template isn't stored yet. Ask an Admin to open People & Access › Member template, change a tick and save it.", "err");
        if (await saveUser(u, { status: "active", perm: t.perm, permV: t.permV, viewCols: t.viewCols, editCols: t.editCols, viewCats: t.viewCats, editCats: t.editCats, approvedBy: myEmail(), approvedAt: nowIso() }, "User approved", "Role: Member")) toast(`${u.email} approved as Member`);
    } else if (a === "approve") {
        const picked = document.querySelector(`[data-role-for="${CSS.escape(u.id)}"]`).value;
        const own = picked.startsWith("own:") && ownTemplates().find(t => "own:" + t.id === picked), role = own ? own.role : picked;
        if (!ROLES.includes(role)) return toast("That template is gone. Pick another.", "err");
        if (await saveUser(u, { ...(own ? templateOf({ own, role }) : roleTemplate(role)), role, status: "active", approvedBy: myEmail(), approvedAt: nowIso() }, "User approved", `Role: ${role}${own ? `, template ${own.name}` : ""}`))
            toast(`${u.email} approved as ${own ? own.name : role}`);
    } else if (a === "reject") {
        if (await uiConfirm({ title: `Reject ${u.email}?`, danger: true, confirmText: "Reject sign-up" }) && await saveUser(u, { status: "rejected" }, "User rejected"))
            toast(`${u.email} rejected`);
    } else if (a === "disable") {
        // Codex 38: what they are still booked on (1 read per show). The bookings stay until someone takes them off.
        let ahead = [];
        try { ahead = (await store.getAll("jobs", { where: [["crewUids", "array-contains", u.id], ["month", "in", Array.from({ length: 14 }, (_, i) => addMonths(thisMonth(), i))]] })).filter(j => j.date >= today()).sort((x, y) => x.date.localeCompare(y.date)); } catch (er) { console.warn("Future bookings:", er); }
        const booked = ahead.length ? `\n\nThey are still booked on ${plural(ahead.length, "show")} or calls. Take them off in Availability › Shows & manpower, or restore the account:\n${ahead.slice(0, 12).map(j => `• ${fmtDay(j.month, jobDay(j))} · ${j.title}`).join("\n")}${ahead.length > 12 ? `\n+${ahead.length - 12} more` : ""}` : "";
        if (await uiConfirm({ title: `Disable ${u.email}?`, danger: true, confirmText: "Disable", message: `They lose access immediately. You can restore them later.${booked}` })
            && await saveUser(u, { status: "disabled" }, "User disabled")) { if (accessSel === u.id) loadDraft(null); toast(`${u.email} disabled`); }
    } else if (a === "restore" && !isAdmin()) {
        if (await saveUser(u, { status: "active" }, "User restored")) toast(`${u.email} can use the app again`);
    } else if (a === "restore") {
        if (await saveUser(u, { status: "pending" }, "User moved to pending")) toast(`${u.email} is pending again`);
    }
});

$("view-users").addEventListener("change", e => {
    const src = accessDraft && accessSource(accessSel);
    if (!src || (!src.tpl && !mayTick(src.user))) return;
    const t = e.target, d = accessDraft;
    if (t.id === "acc-until") { if (isAdmin()) d.until = t.value; return syncAccessPane(); }
    if (t.id === "acc-own") {
        const own = ownTemplates().find(x => x.id === t.value);
        if (!own) return;
        const tpl = templateOf({ own, role: d.role });
        Object.assign(d, { perm: copy(tpl.perm), viewCols: [...tpl.viewCols], editCols: [...tpl.editCols], viewCats: [...tpl.viewCats], editCats: [...tpl.editCats] });
        toast(`Loaded “${own.name}”. Adjust if needed, then Save.`);
        $("acc-pane").innerHTML = accessPaneHtml();
        return syncAccessPane();
    }
    if (t.id === "acc-role") {
        if (!isAdmin()) return;
        const role = t.value;
        if (role === "Admin") d.role = "Admin";
        else { const tpl = roleTemplate(role); Object.assign(d, { role, perm: copy(tpl.perm), viewCols: [...tpl.viewCols], editCols: [...tpl.editCols], viewCats: [...tpl.viewCats], editCats: [...tpl.editCats] }); }
        toast(role === "Admin" ? "Admins get full access - press Save to confirm" : `Loaded the ${role} template - adjust if needed, then Save`);
        accessScopeOpen = !!(($("acc-scope") || {}).open);
        $("acc-pane").innerHTML = accessPaneHtml();
        return syncAccessPane();
    }
    if (t.dataset.accF) { const [m, f] = t.dataset.accF.split("."); d.perm[m][f] = t.checked; }
    else if (t.dataset.accMall) {
        const m = PERM_MODULES.find(x => x.key === t.dataset.accMall);
        m.features.forEach(f => { if (!isLocked(d.role, m.key, f.key)) d.perm[m.key][f.key] = t.checked; });
        $("acc-pane").querySelectorAll(`[data-acc-f^="${m.key}."]`).forEach(cb => { const f = cb.dataset.accF.split(".")[1]; cb.checked = !!d.perm[m.key][f]; });
    }
    else if (t.dataset.accView) { accessToggleView(t.dataset.accView, t.checked); if (!t.checked) { const ed = document.querySelector(`[data-acc-edit="${t.dataset.accView}"]`); if (ed) ed.checked = false; } }
    else if (t.dataset.accEdit) {
        const k = t.dataset.accEdit;
        d.editCols = t.checked ? uniq([...d.editCols, k]) : d.editCols.filter(x => x !== k);
        if (t.checked) { accessToggleView(k, true); const v = document.querySelector(`[data-acc-view="${k}"]`); if (v) v.checked = true; }
    }
    else if (t.dataset.accVcat !== undefined) d.viewCats = t.checked ? uniq([...d.viewCats, t.dataset.accVcat]) : d.viewCats.filter(x => x !== t.dataset.accVcat);
    else if (t.dataset.accEcat !== undefined) d.editCats = t.checked ? uniq([...d.editCats, t.dataset.accEcat]) : d.editCats.filter(x => x !== t.dataset.accEcat);
    else return;
    syncAccessPane();
});

// =====================================================================
// BRANDING
// =====================================================================
let brandDraft = null;

// The version this device is running (public/js/version.js is the one place it is written).
const appVersionHtml = () => `<p class="muted small app-version">Showbase version ${esc(typeof APP_VERSION === "string" ? APP_VERSION : "unknown")}</p>`;

const SETTINGS_TICKS = ["brand", "idle", "crewRoles", "colours", "venues", "conditions", "reads"];
const settingsParts = () => SETTINGS_TICKS.filter(k => k === "conditions" ? can("admin", k) : coTool(k));
function renderBranding() {
    const host = $("branding-form");
    if (!host) return;
    // v7.3: an Admin sees all of it, anyone else the parts they were given a tick for.
    const parts = settingsParts(), on = p => parts.includes(p);
    $("branding-sub").textContent = isAdmin() ? "Name and logo (sidebar, sign-in screen, browser tab, PDF exports), venues, asset conditions and inventory bundles." : parts.join() === "conditions" ? "The conditions an asset can have." : "The parts of Settings an Admin gave you.";
    if (!parts.length) { host.innerHTML = ""; return; }
    if (!brandDraft) brandDraft = { appName: appName(), logo: (settings.app && settings.app.logo) || "" };
    const mark = (cls) => `<div class="brand-mark ${cls || ""} ${brandDraft.logo ? "has-logo" : ""}">${brandDraft.logo ? `<img src="${esc(brandDraft.logo)}" alt="">` : esc(initials(brandDraft.appName))}</div>`;
    host.innerHTML = `${on("brand") ? `<div class="brand-editor">
        <form class="panel form-stack" id="br-form" novalidate>
            <div class="field"><label for="br-name">App name</label><input type="text" id="br-name" maxlength="40" value="${esc(brandDraft.appName)}"></div>
            <div class="field"><label>Logo</label>
                <div class="logo-drop" id="br-drop" tabindex="0" role="button" aria-label="Upload logo">
                    ${mark()}
                    <div><b>Choose or drop an image</b><div class="muted small">PNG, JPG, SVG or WebP. Resized to 256 px or less and kept small, as everyone downloads it.</div></div>
                </div>
                <input type="file" id="br-file" accept="image/*" hidden>
                ${brandDraft.logo ? `<button type="button" class="link-btn" id="br-remove">Remove logo (use initials)</button>` : ""}
                ${logoSizeHtml()}
            </div>
            <p id="br-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" id="br-reset">Discard changes</button><button type="submit" class="btn btn-primary">Save branding</button></div>
        </form>
        <div>
            <p class="preview-label">Sidebar</p>
            <div class="preview-side">${mark()}<div class="brand-text"><span class="brand-name-text">${esc(brandDraft.appName || "Untitled")}</span><span class="brand-sub">Gear, Shows &amp; Crew</span></div></div>
            <p class="preview-label">Sign-in screen</p>
            <div class="preview-login">${mark("lg")}<b>${esc(brandDraft.appName || "Untitled")}</b><span class="muted small">Gear, Shows &amp; Crew</span></div>
        </div></div>` : ""}
        ${isAdmin() ? Upkeep.panelHtml() + Release.panelHtml() : ""}
        ${isAdmin() ? backPanelHtml() : ""}
        ${on("idle") ? idlePanelHtml() : ""}
        ${on("crewRoles") ? crewRolesPanelHtml() : ""}
        ${isAdmin() ? sheetPanelHtml() : ""}
        ${on("colours") ? coloursPanelHtml() : ""}
        ${on("venues") ? venuesPanelHtml() : ""}
        ${isAdmin() ? kitsPanelHtml() : ""}
        ${on("conditions") ? conditionsPanelHtml() : ""}
        ${isAdmin() ? bundlesPanelHtml() : ""}
        ${on("reads") ? readsPanelHtml() : ""}
        ${appVersionHtml()}`;
    if (parts.length > 1) foldSections();
    if (isAdmin()) { Upkeep.bindPanel(); Release.bindPanel(); bindSheetPanel(); bindBackPanel(); $("bd-build").addEventListener("click", buildBundles); }
    if (on("venues")) bindVenuesPanel();
    if (on("conditions")) bindConditionsPanel();
    if (on("crewRoles")) bindCrewRolesPanel();
    if (on("colours")) bindColoursPanel();
    if (on("reads")) $("rd-refresh").addEventListener("click", () => { $("rd-body").innerHTML = readsTableHtml(); });
    if (on("idle")) $("br-idle").addEventListener("change", async e => {
        const m = +e.target.value;
        try {
            await commitOps([
                { op: "merge", col: "settings", id: "app", data: { idleMinutes: m, updatedBy: myEmail(), updatedAt: nowIso() } },
                makeLog("Auto sign-out changed", null, [], m ? `After ${m} minutes idle` : "Off")
            ]);
            toast(m ? `Everyone is now signed out after ${m} minutes with no activity` : "Auto sign-out is off");
        } catch (er) { toast(friendlyError(er), "err"); }
    });
    if (!on("brand")) return;

    const err = m => { const p = $("br-error"); p.textContent = m || ""; p.classList.toggle("hidden", !m); };
    $("br-name").addEventListener("input", e => { brandDraft.appName = e.target.value; document.querySelectorAll(".brand-editor .brand-name-text, .preview-login b").forEach(el => { el.textContent = e.target.value || "Untitled"; }); if (!brandDraft.logo) document.querySelectorAll(".brand-editor .brand-mark").forEach(el => { el.textContent = initials(e.target.value); }); });
    const drop = $("br-drop");
    drop.addEventListener("click", () => $("br-file").click());
    drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("br-file").click(); } });
    drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("drag"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
    drop.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("drag"); if (e.dataTransfer.files[0]) loadLogo(e.dataTransfer.files[0]); });
    $("br-file").addEventListener("change", e => { if (e.target.files[0]) loadLogo(e.target.files[0]); });
    if ($("br-remove")) $("br-remove").addEventListener("click", () => { brandDraft.logo = ""; renderBranding(); });
    $("br-reset").addEventListener("click", () => { brandDraft = null; renderBranding(); });
    onSubmit($("br-form"), async e => {
        e.preventDefault();
        const name = brandDraft.appName.trim();
        if (!name) return err("Give the app a name.");
        try {
            await commitOps([
                { op: "merge", col: "settings", id: "app", data: { appName: name, logo: brandDraft.logo || "", updatedBy: myEmail(), updatedAt: nowIso() } },
                makeLog("Branding updated", { label: name }, [], brandDraft.logo ? "Name and logo saved" : "Name saved, no logo")
            ]);
            brandDraft = null;
            toast("Branding saved - everyone sees it now");
        } catch (er) { err(friendlyError(er)); }
    });

    function loadLogo(file) {
        if (!/^image\//.test(file.type)) return err("That file isn't an image.");
        if (file.size > 5 * 1024 * 1024) return err("Use an image under 5 MB.");
        const reader = new FileReader();
        reader.onload = () => shrinkLogo(reader.result).then(url => {
            if (!url) return err("That image is too detailed to store. Try a simpler logo.");
            brandDraft.logo = url;
            err("");
            renderBranding();
        }, () => err("Couldn't read that image."));
        reader.readAsDataURL(file);
    }
    // v6.8 (R8): a logo saved before this (up to 300 KB) is kept as it is until an Admin presses Make it smaller.
    const small = $("br-shrink");
    if (small) small.addEventListener("click", async () => {
        small.disabled = true;
        try {
            const cur = (settings.app && settings.app.logo) || "";
            const url = cur ? await shrinkLogo(cur) : "";
            if (!url || url.length >= cur.length) { small.disabled = false; return err("Couldn't make this logo smaller. Upload a simpler image instead."); }
            if (((settings.app && settings.app.logo) || "") !== cur) { small.disabled = false; return err("The logo was changed meanwhile. Check it, then try again."); }
            await commitOps([
                { op: "merge", col: "settings", id: "app", data: { logo: url, updatedBy: myEmail(), updatedAt: nowIso() } },
                makeLog("Branding updated", { label: appName() }, [], `Logo made smaller (${logoKb(cur)} KB to ${logoKb(url)} KB)`)
            ]);
            if (brandDraft && brandDraft.logo === cur) brandDraft.logo = url;   // keep any other unsaved edits
            toast(`Logo made smaller: now ${logoKb(url)} KB`);
        } catch (er) { small.disabled = false; err(friendlyError(er)); }
    });
}

// ---------- Logo size (v6.8, R8) ----------
// The logo lives inside settings/app, which every visitor downloads before signing in, so it is kept small:
// scaled down and re-encoded until it fits LOGO_CAP characters (PNG first, then WebP; both keep transparency).
const LOGO_CAP = 40000;
const logoKb = url => Math.max(1, Math.ceil(String(url || "").length / 1024));
function shrinkLogo(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => { try {
            const big = Math.max(img.width, img.height) || 256;
            for (const max of [256, 192, 128, 96, 64]) {
                const s = Math.min(1, max / big);
                const c = document.createElement("canvas");
                c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
                c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
                const tries = [c.toDataURL("image/png"), ...[0.9, 0.8, 0.65].map(q => c.toDataURL("image/webp", q))];
                const fit = tries.find(u => u.length <= LOGO_CAP);
                if (fit) return resolve(fit);
            }
            resolve("");
        } catch (e) { reject(e); } };      // a canvas that can't be read (an image from another site) is an error, not a hang
        img.onerror = reject;
        img.src = src;
    });
}
function logoSizeHtml() {
    const cur = (settings.app && settings.app.logo) || "";
    if (!cur) return "";
    const over = cur.length > LOGO_CAP;
    return `<p class="small ${over ? "warn-text" : "muted"}" id="br-size">Saved logo: ${logoKb(cur)} KB${over ? `. Everyone downloads it each time they open the app, so keep it under ${logoKb(LOGO_CAP)} KB.
        <button type="button" class="btn btn-sm" id="br-shrink">Make it smaller</button>` : ""}</p>`;
}

// ---------- Show venues (the searchable list on Show Sign-Out) ----------
const savedVenues = () => ((settings.venues && settings.venues.list) || []).slice().sort((a, b) => a.localeCompare(b));
// v5.4: auto sign-out after no activity (shell.js does the timing).
function idlePanelHtml() {
    const cur = idleMinutes();
    return `<h2 class="section-title">Auto sign-out</h2>
    <div class="panel form-stack">
        <p class="muted small">Signs a person out when the app has had no taps, clicks or typing for this long, so nobody else can use a phone or computer left signed in. A warning shows 1 minute before, with a button to stay signed in. Applies to everyone, Admins too.</p>
        <div class="field"><label for="br-idle">Sign out after</label>
            <select id="br-idle">${IDLE_OPTIONS.map(m => `<option value="${m}" ${m === cur ? "selected" : ""}>${m ? m + " minutes idle" : "Never (off)"}</option>`).join("")}</select></div>
    </div>`;
}
// v7.3: how far back Members and Co-Admins see. The database holds it for shows and gear lists.
const backLabel = n => n < 0 ? "No limit" : n === 0 ? "This month only" : `${plural(n, "month")} back`;
function backPanelHtml() {
    const cur = k => { const v = (settings.app || {})[k]; return Number.isInteger(v) && v >= 0 ? v : -1; };
    const pick = (k, label) => `<div class="field"><label for="bk-${k}">${label}</label><select id="bk-${k}" data-back="${k}">${BACK_OPTIONS.map(n => `<option value="${n}" ${n === cur(k) ? "selected" : ""}>${backLabel(n)}</option>`).join("")}</select></div>`;
    return `<h2 class="section-title">How far back people can see</h2>
    <div class="panel form-stack" id="back-panel">
        <p class="muted small">Past months in Show Calendar, My Availability and Show Sign-Out. Gear still signed out stays visible however old the show is, so it can be signed in. Admins always see everything.</p>
        <div class="form-grid">${pick("backMember", "Members")}${pick("backCo", "Co-Admins")}</div>
    </div>`;
}
function bindBackPanel() {
    $("back-panel").addEventListener("change", async e => {
        const k = e.target.dataset.back, n = +e.target.value;
        if (!k) return;
        const who = k === "backCo" ? "Co-Admins" : "Members";
        try {
            await commitOps([{ op: "merge", col: "settings", id: "app", data: { [k]: n, updatedBy: myEmail(), updatedAt: nowIso() } }, makeLog("How far back people see changed", null, [], `${who}: ${backLabel(n)}`)]);
            toast(`${who}: ${backLabel(n).toLowerCase()}`);
        } catch (er) { toast(friendlyError(er), "err"); }
    });
}
// v6.9: the crew roles (SE, ST ...) are an Admin-edited list in settings/app.crewRoleList; saved only when Save is pressed.
function crewRolesPanelHtml() {
    return `<h2 class="section-title">Crew roles</h2>
    <div class="panel form-stack">
        <p class="muted small">The roles you tick under Availability &gt; Team, pick when booking, and set per Guide. One role per line, for example SE. Removing a role hides it from these lists; shows already booked keep the role they were saved with.</p>
        <div class="field"><label for="cr-list">Roles (one per line)</label><textarea id="cr-list" rows="6" maxlength="400" spellcheck="false">${esc(crewRoles().join("\n"))}</textarea></div>
        <p id="cr-error" class="error-msg hidden"></p>
        <div class="form-actions"><button type="button" class="btn btn-primary" id="cr-save">Save roles</button></div>
    </div>`;
}
function bindCrewRolesPanel() {
    $("cr-save").addEventListener("click", async () => {
        const raw = $("cr-list").value.split("\n").map(x => x.trim().replace(/\s+/g, " ")).filter(Boolean);
        const list = uniq(raw);
        const bad = $("cr-error"), fail = m => { bad.textContent = m; bad.classList.remove("hidden"); };
        bad.classList.add("hidden");
        if (list.some(x => x.length > 12)) return fail("Keep each role to 12 characters or fewer.");
        if (list.length > 20) return fail("20 roles at most.");
        if (list.join("|") === crewRoles().join("|")) return toast("Nothing changed");
        try {
            await commitOps([
                { op: "merge", col: "settings", id: "app", data: { crewRoleList: list, updatedBy: myEmail(), updatedAt: nowIso() } },
                makeLog("Crew roles list changed", null, [{ field: "crewRoleList", from: crewRoles().join(" "), to: list.join(" ") }], "")
            ]);
            toast("Crew roles saved");
        } catch (er) { toast(friendlyError(er), "err"); }
    });
}
// v7.0: which Google Sheet the Shows script writes the crew schedule to (settings/app.showsSheetId). Blank = the Sheet the script is attached to.
const sheetIdOf = v => { const t = String(v || "").trim(); const m = /\/d\/([A-Za-z0-9_-]{20,100})/.exec(t); const id = m ? m[1] : t; return /^[A-Za-z0-9_-]{20,100}$/.test(id) ? id : ""; };
function sheetPanelHtml() {
    const id = (settings.app && settings.app.showsSheetId) || "";
    return `<h2 class="section-title">Shows Google Sheet</h2>
    <div class="panel form-stack">
        <p class="muted small">The Google Sheet the crew schedule is written to (new month tabs from Jan 2027; existing tabs are never touched). Paste its link. The Google account that owns the Shows script needs edit access to it. Leave empty to use the Sheet the script is attached to.</p>
        <div class="field"><label for="shs-url">Sheet link</label><input type="text" id="shs-url" class="mono" autocomplete="off" placeholder="https://docs.google.com/spreadsheets/d/…/edit" value="${id ? esc("https://docs.google.com/spreadsheets/d/" + id + "/edit") : ""}" ${isPrimary() ? "" : "disabled"}></div>
        <p id="shs-error" class="error-msg hidden"></p>
        <div class="form-actions">${isPrimary() ? "" : `<span class="muted small">Only the Primary Admin can change this.</span>`}<button type="button" class="btn btn-primary" id="shs-save" ${isPrimary() ? "" : "disabled"}>Save Sheet</button></div>
    </div>`;
}
function bindSheetPanel() {
    $("shs-save").addEventListener("click", async () => {
        const raw = $("shs-url").value.trim(), id = raw ? sheetIdOf(raw) : "", bad = $("shs-error");
        bad.classList.add("hidden");
        if (raw && !id) { bad.textContent = "That doesn't look like a Google Sheet link."; bad.classList.remove("hidden"); return; }
        try {
            await commitOps([{ op: "merge", col: "settings", id: "app", data: { showsSheetId: id, updatedBy: myEmail(), updatedAt: nowIso() } }, makeLog("Shows Sheet changed", null, [], id ? "A different Google Sheet" : "Back to the script's own Sheet")]);
            toast(id ? "Saved. The next month sent goes to that Sheet." : "Saved. Using the script's own Sheet.");
        } catch (er) { toast(friendlyError(er), "err"); }
    });
}
// v7.0: colours an Admin can change: the roster in the app, and the Shows Google Sheet. Saved only when Save colours is pressed.
const APP_COLOUR_KEYS = [["A", "Free (available)", "#3fbf6f"], ["S", "Soft booked", "#f08a24"], ["C", "Confirmed", "#e5484d"]];
// Shows Sheet colours: per venue a faint Background band (always there), the Show block and its Text; then the crew names and TBC text.
const SHEET_VENUES = [["THT", "Theatre", "#e06666", "#f4cccc"], ["TERRACE", "Terrace", "#f6b26b", "#fce5cd"], ["LOFT", "Loft", "#93c47d", "#d9ead3"], ["GAL/STU", "Gallery / Studio", "#6d9eeb", "#c9daf8"], ["OTHER", "Other venues", "#b4a7d6", "#d9d2e9"], ["MAINT", "Maintenance", "#ffffff", "#ffffff"]];
const SHEET_CREW_KEYS = [["CONFIRMED", "Confirmed: cell", "#00ffff"], ["CONFIRMED_TX", "Confirmed: text", "#000000"], ["SOFT", "Soft booked: cell", "#ffff00"], ["SOFT_TX", "Soft booked: text", "#000000"], ["TBC_TX", "TBC lines: text", "#ffff00"]];
const colourHex = (v, d) => /^#[0-9a-fA-F]{6}$/.test(v || "") ? v : d;
function coloursPanelHtml() {
    const ac = (settings.app && settings.app.appColors) || {}, sc = (settings.app && settings.app.sheetColors) || {};
    const pick = (grp, k, label, dflt, cur) => `<label class="colour-pick"><input type="color" data-col-grp="${grp}" data-col-key="${esc(k)}" value="${colourHex(cur[k], dflt)}"> <span>${esc(label)}</span></label>`;
    const card = ([k, label, block, band]) => `<div class="col-card" data-col-card="${esc(k)}"><h5>${esc(label)}</h5>
        <div class="col-prev" style="background:${colourHex(sc[k + "_BG"], band)}"><span style="background:${colourHex(sc[k], block)};color:${colourHex(sc[k + "_TX"], "#000000")}">Show name 1900 - 2200</span></div>
        <div class="cat-list">${pick("sheet", k + "_BG", "Background band", band, sc)}${pick("sheet", k, "Show block", block, sc)}${pick("sheet", k + "_TX", "Text", "#000000", sc)}</div></div>`;
    return `<h2 class="section-title">Colours</h2>
    <div class="panel form-stack" id="col-panel">
        <p class="muted small">The roster colours in the app, and the colours in the Shows Google Sheet. Pick, then press Save colours: the Sheet is redrawn for every published month right away.</p>
        <h4 class="dm-h">App roster</h4><div class="cat-list">${APP_COLOUR_KEYS.map(([k, label, d]) => pick("app", k, label, d, ac)).join("")}</div>
        <h4 class="dm-h">Shows Google Sheet: venues</h4><div class="col-cards">${SHEET_VENUES.map(card).join("")}</div>
        <h4 class="dm-h">Shows Google Sheet: crew names and TBC</h4><div class="col-card"><div class="cat-list">${SHEET_CREW_KEYS.map(([k, label, d]) => pick("sheet", k, label, d, sc)).join("")}</div></div>
        <div class="form-actions"><button type="button" class="btn" id="col-reset">Back to the standard colours</button><button type="button" class="btn btn-primary" id="col-save">Save colours</button></div>
    </div>`;
}
function bindColoursPanel() {
    const read = grp => { const o = {}; document.querySelectorAll(`#col-panel [data-col-grp="${grp}"]`).forEach(i => { o[i.dataset.colKey] = i.value.toLowerCase(); }); return o; };
    // the little preview on each venue card follows the three colour boxes
    document.querySelectorAll("#col-panel [data-col-card]").forEach(card => {
        const k = card.dataset.colCard, v = key => card.querySelector(`[data-col-key="${key}"]`).value;
        const upd = () => { const prev = card.querySelector(".col-prev"); prev.style.background = v(k + "_BG"); const sp = prev.firstElementChild; sp.style.background = v(k); sp.style.color = v(k + "_TX"); };
        card.addEventListener("input", upd);
    });
    const save = async (appColors, sheetColors, msg) => {
        try {
            await commitOps([{ op: "update", col: "settings", id: "app", data: { appColors, sheetColors, updatedBy: myEmail(), updatedAt: nowIso() } }, makeLog("Colours changed", null, [], "Roster and Shows Sheet colours")]);
            // the Sheet is redrawn for every published month from Jan 2027 on, so the new colours show at once
            const months = !canBook() ? [] : ((settings.app && settings.app.publishedMonths) || []).filter(m => /^\d{4}-\d{2}$/.test(m) && m >= PUBLISH_FROM);
            months.forEach(m => Roster.push(m));
            toast(msg + (months.length ? ` The Shows Sheet is updating (${months.length} ${months.length === 1 ? "month" : "months"}).` : ""));
        } catch (er) { toast(friendlyError(er), "err"); }
    };
    $("col-save").addEventListener("click", () => save(read("app"), read("sheet"), "Colours saved."));
    $("col-reset").addEventListener("click", () => save({}, {}, "Standard colours restored."));
}
function venuesPanelHtml() {
    const list = savedVenues();
    return `<h2 class="section-title">Show venues</h2>
    <div class="panel form-stack venue-panel">
        <p class="muted small">The venue list people search when signing gear out for a show. Venues typed at sign-out are added automatically; remove typos here. Each venue keeps one colour on every page - tap the dot to change it. <b>Card</b> holds its loading bay, service lift, meeting point, MRT, parking, map link and reminders: people see it when they tap the venue's name on Today or in Show Calendar.</p>
        <form id="vn-form" class="vn-add" novalidate><input type="text" id="vn-new" maxlength="60" placeholder="Add a venue, e.g. LT3" aria-label="New venue"><button type="submit" class="btn btn-sm">Add venue</button></form>
        <div class="cat-list" id="vn-list">${list.map(v => `<span class="cat-box"><label class="vn-pick" title="Colour for ${esc(v)}"><i class="vn-dot" style="--vc:${venueColor(v)}"></i><input type="color" data-vn-color="${esc(v)}" value="${venueColor(v)}" aria-label="Colour for ${esc(v)}"></label>${esc(v)} ${isAdmin() ? `<button type="button" class="link-btn" data-venue-edit="${esc(v)}" title="Loading bay, lift, meeting point, map…">Card</button>` : ""} <button type="button" class="icon-btn" data-vn-rm="${esc(v)}" aria-label="Remove ${esc(v)}">✕</button></span>`).join("") || `<span class="muted small">No venues yet</span>`}</div>
    </div>`;
}
// change(list) works on the list as it is stored at that moment, so two people changing venues at once both keep theirs.
async function saveVenues(change, action, label, colors) {
    try {
        await commitOps([{ op: "read", reads: [["settings", "venues"]], build: ([d]) => {
            const list = change((d && d.list) || savedVenues());
            // keep colours of removed venues too, so past shows don't change colour
            return [{ op: "set", col: "settings", id: "venues", data: { list, colors: { ...((d && d.colors) || {}), ...(colors ? {} : venueColorsFor(list)), ...(colors || {}) } } }];
        } }, makeLog(action, { label }, [], "Show venue list")]);
        return true;
    } catch (er) { toast(friendlyError(er), "err"); return false; }
}
function bindVenuesPanel() {
    onSubmit($("vn-form"), async e => {
        e.preventDefault();
        const v = $("vn-new").value.trim();
        if (!v) { $("vn-new").focus(); return toast("Type the venue's name first.", "err"); }
        if (savedVenues().some(x => lc(x) === lc(v))) return toast(`${v} is already on the list`, "err");
        if (await saveVenues(list => list.some(x => lc(x) === lc(v)) ? list : [...list, v], "Venue added", v)) toast(`Added ${v}`);
    });
    $("vn-list").addEventListener("change", async e => {
        const c = e.target.closest("[data-vn-color]");
        if (!c) return;
        const v = c.dataset.vnColor, hex = c.value.toLowerCase();
        const colors = { ...venueColorsFor(savedVenues()), [v]: hex };
        if (await saveVenues(list => list, "Venue colour changed", v, colors)) toast(`${v} colour updated`);
    });
    $("vn-list").addEventListener("click", async e => {
        const b = e.target.closest("[data-vn-rm]");
        if (!b) return;
        const v = b.dataset.vnRm;
        if (await saveVenues(list => list.filter(x => x !== v), "Venue removed", v)) toast(`Removed ${v} - past shows keep their venue`);
    });
}

// ---------- Asset conditions (settings/conditions; built-ins can't be renamed or removed) ----------
const condUse = name => inventory.filter(a => a.condition === name).length;
// Colour picker: a swatch beside a list of the 20 colours (the swatch follows the choice).
const condColorSelect = (c, attrs) => `<span class="cd-color"><i class="cd-swatch" style="background:${condColorCss(c)}"></i><select ${attrs}>${Object.entries(COND_COLORS).map(([k, v]) => `<option value="${k}" ${c === k ? "selected" : ""}>${v}</option>`).join("")}</select></span>`;
function conditionsPanelHtml() {
    return `<h2 class="section-title">Asset conditions</h2>
    <div class="panel form-stack cond-panel">
        <p class="muted small">The conditions an asset can have, each with one of 20 colours. The 9 built-in ones are used by loans, repairs and checks, so their names are fixed, but you can change their short label and colour. Add your own (e.g. <b>Upgraded</b>) for anything else. <b>Counts as retired</b> hides the asset from Inventory Check rounds and the location tree, like Sold and Decommissioned. Imports match a condition by its name or short label.</p>
        <div class="table-scroll"><table class="data-table cond-table">
            <thead><tr><th>Condition</th><th>Short label</th><th>Colour</th><th>Counts as retired</th><th>Assets</th><th></th></tr></thead>
            <tbody id="cd-list">${conditionList.map(c => {
                const b = isBuiltinCondition(c.name), n = condUse(c.name);
                return `<tr data-cd="${esc(c.name)}">
                    <td><span class="pill ${condClass(c.name)}">${esc(c.name)}</span>${b ? ` <span class="muted small">built-in</span>` : ""}</td>
                    <td><input type="text" maxlength="12" value="${esc(c.short)}" data-cd-short aria-label="Short label for ${esc(c.name)}"></td>
                    <td>${condColorSelect(c.color, `data-cd-color aria-label="Colour for ${esc(c.name)}"`)}</td>
                    <td><input type="checkbox" data-cd-retired ${c.retired ? "checked" : ""} ${b ? "disabled" : ""} aria-label="${esc(c.name)} counts as retired"></td>
                    <td>${n}</td>
                    <td class="nowrap">${b ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-cd-rename>Rename</button> <button type="button" class="icon-btn" data-cd-rm aria-label="Remove ${esc(c.name)}">✕</button>`}</td></tr>`;
            }).join("")}</tbody></table></div>
        <form id="cd-form" class="cd-add" novalidate>
            <input type="text" id="cd-name" maxlength="30" placeholder="New condition, e.g. Upgraded" aria-label="New condition">
            <input type="text" id="cd-short" maxlength="12" placeholder="Short label" aria-label="Short label">
            ${condColorSelect("warn", `id="cd-color" aria-label="Colour"`)}
            <label class="check-inline"><input type="checkbox" id="cd-retired"> Counts as retired</label>
            <button type="submit" class="btn btn-sm">Add condition</button>
        </form>
    </div>`;
}
const condRow = c => ({ name: c.name, short: c.short, color: c.color, retired: !!c.retired });
function condNameProblem(name, except) {
    if (!name) return "Type a name.";
    if (name.length > 30) return "Keep it under 30 characters.";
    const slug = condClass(name);
    if (slug === "cond-") return "Use letters or numbers.";
    if (conditionList.some(c => c.name !== except && (lc(c.name) === lc(name) || condClass(c.name) === slug))) return `${name} is already on the list.`;
    return "";
}
async function saveConditions(list, action, label, extraOps) {
    try {
        await commitOps([...(extraOps || []), { op: "set", col: "settings", id: "conditions", data: { list: list.map(condRow), updatedAt: nowIso(), updatedBy: myEmail() } },
            makeLog(action, { label }, [], "Asset conditions")]);
        return true;
    } catch (er) { toast(friendlyError(er), "err"); return false; }
}
function bindConditionsPanel() {
    onSubmit($("cd-form"), async e => {
        e.preventDefault();
        const name = $("cd-name").value.trim().replace(/\s+/g, " ");
        const bad = condNameProblem(name);
        if (bad) return toast(bad, "err");
        const c = { name, short: $("cd-short").value.trim() || name, color: $("cd-color").value, retired: $("cd-retired").checked };
        if (await saveConditions([...conditionList, c], "Condition added", name)) toast(`Added ${name}`);
    });
    $("view-branding").querySelectorAll(".cond-panel select").forEach(sel => sel.addEventListener("change", () => {
        const sw = sel.parentElement.querySelector(".cd-swatch"); if (sw) sw.style.background = condColorCss(sel.value); }));
    $("cd-list").addEventListener("change", async e => {
        const tr = e.target.closest("[data-cd]");
        if (!tr) return;
        const name = tr.dataset.cd;
        const list = conditionList.map(c => c.name !== name ? c : {
            ...c, short: tr.querySelector("[data-cd-short]").value.trim() || c.name, color: tr.querySelector("[data-cd-color]").value,
            retired: isBuiltinCondition(name) ? c.retired : tr.querySelector("[data-cd-retired]").checked });
        if (await saveConditions(list, "Condition changed", name)) toast(`${name} updated`);
    });
    $("cd-list").addEventListener("click", async e => {
        const tr = e.target.closest("[data-cd]");
        if (!tr || isBuiltinCondition(tr.dataset.cd)) return;
        const name = tr.dataset.cd, n = condUse(name);
        // v6.8 (H5): "in use" and the assets to rename come from this device's stock, so it must hold all of it and be
        // able to change each one (otherwise hidden assets keep the old name, or the save stops part-way).
        if (e.target.closest("[data-cd-rm], [data-cd-rename]")) {
            const why = stockNotReady() || (!seesAllStock() || inventory.some(a => a.condition === name && !canEditCell(a, "condition"))
                ? "Some assets are in categories you can't see or change. Ask an Admin to rename or remove this condition." : "");
            if (why) return toast(why, "err");
        }
        if (e.target.closest("[data-cd-rm]")) {
            if (n) return toast(`${plural(n, "asset")} still ${n === 1 ? "has" : "have"} ${name}. Change ${n === 1 ? "it" : "them"} to another condition first.`, "err");
            if (!(await uiConfirm({ title: `Remove ${name}?`, confirmText: "Remove", message: "No asset has this condition. Past records that mention it keep the text." }))) return;
            if (await saveConditions(conditionList.filter(c => c.name !== name), "Condition removed", name)) toast(`Removed ${name}`);
            return;
        }
        if (e.target.closest("[data-cd-rename]")) {
            const next = await uiConfirm({ title: `Rename ${name}`, confirmText: "Rename",
                message: n ? `${plural(n, "asset")} with ${name} will change to the new name too.` : "",
                input: { label: "New name", value: name, required: true, validate: v => v === name ? "Type a different name." : condNameProblem(v.replace(/\s+/g, " "), name) } });
            if (!next) return;
            const to = next.replace(/\s+/g, " ");
            const assetOps = inventory.filter(a => a.condition === name).map(a => ({ op: "update", col: "inventory", id: a.id, data: { condition: to } }));
            const list = conditionList.map(c => c.name !== name ? c : { ...c, name: to, short: c.short === name ? to : c.short });
            if (await saveConditions(list, "Condition renamed", `${name} → ${to}`, assetOps)) toast(`Renamed to ${to}${n ? ` on ${plural(n, "asset")}` : ""}`);
        }
    });
}

// ---------- Inventory bundles (read-saving copies, see bundles.js) ----------
function bundlesPanelHtml() {
    const st = Bundles.stats;
    const status = bundlesLegacy
        ? `<p class="av-banner warn">Not built yet. Every time someone opens the app it reads each asset separately (${inventory.length} reads). Build the bundles once before you import your full inventory, or straight after.</p>`
        : `<p class="muted small"><b>Built.</b> ${plural(st.bundles, "bundle")} for ${plural(inventory.length, "asset")} you can see. This session: ${plural(st.reads, "read")} for inventory (${st.bundleDownloads} bundle downloads, ${st.assetReads} single assets), ${st.fromCache} bundles used from this browser's copy.</p>`;
    return `<h2 class="section-title">Inventory bundles</h2>
    <div class="panel form-stack" id="bd-panel">
        <p class="muted small">Assets are also stored in a few large records grouped by category (up to ${Bundles.MAX_ASSETS.toLocaleString()} each), and each browser keeps a copy. Opening the app then costs a few reads instead of one per asset. Saves keep the bundles up to date automatically.</p>
        ${status}
        <div><button type="button" class="btn btn-sm" id="bd-build">${bundlesLegacy ? "Build bundles" : "Rebuild bundles"}</button></div>
        <p class="muted small">Building reads every asset once (one read each) and takes a few seconds. Rebuild only if something looks out of step, or after stock was restored from the backup; everyone's app then downloads fresh bundles once. One Admin at a time. Not on the same day as a large import or a restore.</p>
    </div>`;
}
// ---------- Database reads on this device (estimate, since the app was opened) ----------
// R9: below the lists, estimates of reads Firebase also bills but this browser never receives.
const READ_EST_LABEL = {
    rules: "Security rules checking who you are (estimate)",
    guides: "Guides script, checking who you are (estimate)",
    sheetImport: "Sheet import script, checking who you are (estimate)",
    backup: "Backup Sheet script, for changes sent from here (estimate)",
    shows: "Shows Sheet script, for redraws asked from here (estimate)"
};
function readsTableHtml() {
    const rows = Object.entries(ReadStats.by).sort((a, b) => b[1] - a[1]);
    const est = Object.entries(ReadStats.est || {}).filter(([, n]) => n > 0);
    if (!rows.length && !est.length) return `<p class="muted small">Nothing read yet.</p>`;
    const tr = (label, n, b) => `<tr><td>${b ? `<b>${esc(label)}</b>` : esc(label)}</td><td class="num">${b ? `<b>${n.toLocaleString()}</b>` : n.toLocaleString()}</td></tr>`;
    return `<table class="data-table" id="rd-table"><thead><tr><th>List</th><th class="num">Reads</th></tr></thead><tbody>${rows.map(([c, n]) => tr(c, n)).join("")}
        ${tr("Total", ReadStats.total(), true)}
        ${est.length ? `<tr class="rd-est-head"><td colspan="2" class="muted small">Not read by this browser, but billed by Firebase (rough estimates):</td></tr>${est.map(([k, n]) => tr(READ_EST_LABEL[k] || k, n)).join("")}
        ${tr("Total with estimates", ReadStats.total() + ReadStats.estTotal(), true)}` : ""}</tbody></table>`;
}
function readsPanelHtml() {
    return `<h2 class="section-title">Database reads on this device</h2>
    <div class="panel form-stack">
        <p class="muted small">An estimate of the records this browser has read since you opened the app, by list. The free plan allows 50,000 reads a day across everyone, so this shows what a single open costs. Older loans and shows only count once someone loads them. The estimates below the total (security rules, the Sheets, Guides and Sheet import scripts) are rough: compare the grand total with the Firebase usage page.</p>
        <div id="rd-body">${readsTableHtml()}</div>
        <div><button type="button" class="btn btn-sm" id="rd-refresh">Refresh</button></div>
    </div>`;
}
// one rebuild at a time for the whole team (the record work/rebuild), its groups under names nobody else uses, and the stock is read once:
// what changed meanwhile is fetched asset by asset. Groups in use are never deleted.
const REBUILD_KEEP = 20 * 60 * 1000;          // a rebuild that has not ended after this long was cut off
async function rebuildLock(id, build) {       // build(record, now) => the record to write; false = the rules don't know this record yet (an older set)
    try { await store.commitPlain([{ op: "read", reads: [["work", "rebuild"]], build: ([d]) => [{ op: "set", col: "work", id: "rebuild", data: build(d || {}, nowMs()) }] }]); return true; }
    catch (err) { if (err && err.code === "permission-denied") return false; throw err; }
}
async function buildBundles() {
    if (!isAdmin()) return;
    const first = bundlesLegacy, n = inventory.length, st = Bundles.stats;
    let last = null;
    try { last = await store.getDoc("work", "rebuild"); } catch (err) { /* older rules, or no answer: asked again below */ }
    // A restore from the backup reads a lot too: both on one day could use up everybody's reads
    let used = 0;
    try { const r = await store.getDoc("work", "restore"); if (r && Date.parse(r.until || "") > nowMs()) used = +r.reads || 0; } catch (err) { /* older rules */ }
    const much = used > 0 && used + n > 20000;
    const today0 = quotaResetTime().toISOString(), again = !!last && last.done === true && last.day === today0;
    const ok = await uiConfirm({ title: first ? "Build inventory bundles?" : again ? "Rebuild a second time today?" : "Rebuild inventory bundles?", danger: again || much, confirmText: first ? "Build" : much ? "Rebuild today anyway" : "Rebuild",
        message: `${again ? `${last.name || "Someone"} already rebuilt them today. A second time is only needed if the stock list still looks wrong.\n\n` : ""}${much ? `A restore from the backup already used about ${used.toLocaleString()} reads today. Better wait until after ${quotaResetText()}, so that everyone can keep working.\n\n` : ""}This reads every asset once: about ${n.toLocaleString()} of today's 50,000 reads.${first ? "" : ` Each phone and computer then downloads the new list the next time it opens the stock, about ${Math.max(1, st.bundles || 0).toLocaleString()} reads each.`} Best done in a quiet hour.\n\nEveryone keeps the present list until the new one is complete, and stock can be changed meanwhile.` });
    if (!ok) return;
    const btn = $("bd-build"), id = `${nowMs().toString(36)}${Math.random().toString(36).slice(2, 5)}`, tag = "r" + id;
    if (btn) { btn.disabled = true; btn.textContent = "Building…"; }
    let locked = false, bundles = {}, on = false;
    const written = new Set(), seqOf = new Map();       // groups sent, and the change number each was sent with
    // Leaves alone whatever the record in use names, looked at in the same save.
    const drop = async ids => { for (let i = 0; i < ids.length; i += 200) await store.commitPlain([{ op: "read", reads: [["invMeta", "changes"]], build: ([now]) =>
        ids.slice(i, i + 200).filter(bid => !(now && now.bundles && now.bundles[bid])).map(bid => ({ op: "delete", col: "invBundles", id: bid })) }]); };
    try {
        locked = await rebuildLock(id, (d, now) => {
            if (d.id && d.id !== id && !d.done && now - Date.parse(d.at || 0) < REBUILD_KEEP) throw new Error(`${d.name || "Another Admin"} is rebuilding them right now. Wait until that is done.`);
            return { id, name: myName(), by: myEmail(), at: nowIso(), day: today0, done: false };
        });
        // The change number is read before the stock and compared again when the new copy is switched on (Codex 13).
        const prev = await store.getDoc("invMeta", "changes"), all = new Map((await store.getAll("inventory")).map(a => [a.id, a]));
        const known = prev ? Math.max(Object.values(prev.bundles || {}).reduce((x, b) => x + ((b && +b.n) || 0), 0), Bundles.readMeta(prev).broken ? inventory.length : 0) : inventory.length;
        if (all.size < known * 0.9 && known - all.size > 5 && !(await uiConfirm({ title: "Far fewer assets than expected", danger: true, confirmText: "Rebuild anyway",
            message: `The database answered with ${all.size.toLocaleString()} assets, but the list in use has ${known.toLocaleString()}. Rebuilding would show everyone the shorter list. Only go on if you know those assets were deleted.` }))) return;
        let seq = prev ? prev.seq : 0, sent = {};
        for (let left = 6; !on; left--) {
            const next = Bundles.build([...all.values()], seq, prev ? tag : "");
            bundles = next.bundles;
            // Big records: send a few per batch (Firestore caps one request at about 10 MB). Only the groups that differ from what was sent before.
            let group = [], size = 0;
            const flush = async () => { if (group.length) await store.commitPlain(group); group = []; size = 0; };
            for (const [bid, b] of Object.entries(bundles)) {
                const what = JSON.stringify([b.cat, b.items]);
                if (sent[bid] === what) { b.v = next.meta.bundles[bid].v = seqOf.get(bid); continue; }
                if (size + what.length > 4000000) await flush();
                sent[bid] = what; written.add(bid); seqOf.set(bid, b.v);
                group.push({ op: "set", col: "invBundles", id: bid, data: b }); size += what.length;
            }
            await flush();
            let now = null, sent1 = false;
            await store.commitPlain([{ op: "read", reads: [["invMeta", "changes"]], build: ([m]) => {
                now = m || null; sent1 = false;
                if ((m ? m.seq : 0) !== seq) return [];
                sent1 = true;
                return [{ op: "set", col: "invMeta", id: "changes", data: next.meta }];
            } }]);
            on = sent1;             // only once the database has said yes
            if (on) break;
            // Someone changed stock: fetch just those assets and try again.
            const ids = now ? Bundles.changedSince(now, seq) : null;
            if (!ids || !left || ids.length > 500) throw new Error("A lot of stock was changed while this ran, so the list in use was kept. Try again at a quieter time.");
            if (btn) btn.textContent = `${plural(ids.length, "asset")} changed, catching up…`;
            for (const a of ids) { const d = await store.getDoc("inventory", a); if (d) all.set(a, d); else all.delete(a); }
            seq = now.seq;
        }
        const old = prev ? Object.keys(prev.bundles || {}).filter(bid => !bundles[bid]) : [];
        await drop([...new Set([...old, ...written])]).catch(err => console.warn("Old groups not removed (harmless):", err));
        toast(`Bundles ready: ${all.size} assets in ${Object.keys(bundles).length} bundles`);
    } catch (err) {
        console.error(err);
        if (!on && written.size) await drop([...written]).catch(() => {});
        toast("Couldn't build the bundles: " + friendlyError(err), "err", 10000);
    } finally {
        if (locked) rebuildLock(id, d => d.id === id ? { ...d, done: on, id: on ? id : "" } : d).catch(() => {});
        if (currentView === "branding") renderBranding();
    }
}

function initials(name) {
    const w = String(name || "").trim().split(/\s+/).filter(Boolean);
    return ((w[0] || "S")[0] + (w[1] ? w[1][0] : (w[0] || "SB")[1] || "")).toUpperCase();
}
