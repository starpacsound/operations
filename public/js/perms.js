// =====================================================================
// Permission model - shared by the UI, the demo store and (in spirit) firestore.rules.
//
// Each user profile carries its own effective permissions:
//   perm      { module: { feature: true/false } }       - see PERM_MODULES below
//   viewCols  [row columns they can see]        viewCats [categories they can see; [] = all]
//   editCols  [fields they can edit]            editCats [categories they can edit; [] = all]
// Role templates (settings/roles) are copied onto a user when they're approved or change role.
// Admins bypass all of this and always have full access.
// =====================================================================

const GROUP_FIELDS = [
    { key: "category", label: "Category" }, { key: "brand", label: "Brand" },
    { key: "model", label: "Model" }, { key: "description", label: "Description" }
];
const ROW_COLUMNS = [
    { key: "internalAssetNo", label: "Internal Asset No", ph: "Internal No", strong: true, mono: true },
    { key: "qty", label: "Qty", ph: "Qty", general: true },
    { key: "assetNo", label: "Asset No", ph: "Asset No", mono: true },
    { key: "serialNo", label: "Serial No", ph: "Serial No", mono: true },
    { key: "code", label: "Code / AEV", ph: "Code", mono: true },
    { key: "itemSpace", label: "Item Space", ph: "Space", combo: "space" },
    { key: "itemLocation", label: "Item Location", ph: "Location", combo: "location" },
    { key: "designation", label: "Designation", ph: "Designation" },   // v5.19: what the unit is for (e.g. "BD 19", "Room A2"); optional
    { key: "condition", label: "Condition" },
    { key: "yearOfPurchase", label: "Year of Purchase" },
    { key: "remarks", label: "Remarks", ph: "Remarks" },
    // v5.19: the drawer an asset sits in inside a rack (optional).
    { key: "drawer", label: "Drawer", ph: "Drawer" },
    // v5.23: current software / firmware version, and IP addresses (one per line: "192.168.1.20 Control"). Both optional.
    { key: "software", label: "Software version", ph: "Version" },
    { key: "ips", label: "IP addresses", ph: "IP addresses" }
];
const ALL_FIELDS = [...GROUP_FIELDS, ...ROW_COLUMNS];
const ALL_FIELD_KEYS = ALL_FIELDS.map(f => f.key);
const ROW_KEYS = ROW_COLUMNS.map(f => f.key);
const FIELD_LABEL = Object.fromEntries(ALL_FIELDS.map(f => [f.key, f.label]));

// Feature-level permissions, grouped by module. srv = enforced by firestore.rules (others hide UI only).
const PERM_MODULES = [
    { key: "catalogue", label: "Asset Catalogue", features: [
        { key: "view", label: "See the tab" },
        { key: "addDetailed", label: "Add detailed assets", srv: true },
        { key: "addGeneral", label: "Add general (bulk) assets", srv: true },
        { key: "import", label: "Import CSV", hint: "Also needs Add detailed assets" },
        { key: "export", label: "Export CSV" },
        { key: "delete", label: "Delete assets", srv: true }
    ] },
    { key: "rack", label: "Rack Layout", features: [
        { key: "view", label: "See the tab" },
        { key: "arrange", label: "Arrange assets in racks (positions)", srv: true, hint: "On for Co-Admins unless you untick it" }
    ] },
    { key: "net", label: "IP Allocation & Software Version", features: [
        { key: "view", label: "See the IP Allocation and Software Version pages", hint: "Needs the IP / Software columns ticked above to see the values" },
        { key: "manage", label: "Edit the Networks list (IP ranges)", srv: true }
    ] },
    // v5.27: Guides (PDF manuals from Drive). Everyone may read by default; Admins pick which Co-Admins may manage them.
    { key: "guides", label: "Guides", features: [
        { key: "view", label: "Read guides" },
        { key: "manage", label: "Manage guides (who sees what, refresh PDFs)", hint: "Co-Admins only. The Guides script address is set by an Admin" }
    ] },
    { key: "check", label: "Inventory Check", features: [
        { key: "view", label: "See the tab & tick assets", srv: true },
        { key: "report", label: "Report discrepancies", srv: true },
        { key: "rounds", label: "Start / finish check rounds", srv: true },
        { key: "review", label: "Approve / reject discrepancies", srv: true },
        { key: "history", label: "See check history & download PDF", srv: true },
        { key: "deleteHistory", label: "Delete check history records", srv: true }
    ] },
    { key: "maintenance", label: "Faults & Repairs", features: [
        { key: "view", label: "See the tab" },
        { key: "submit", label: "Submit fault requests", srv: true },
        { key: "viewAll", label: "See everyone's requests (not just own)", srv: true },
        { key: "viewWork", label: "See Confirmed & Repairing lists" },
        { key: "verify", label: "Verify / reject requests", srv: true },
        { key: "repair", label: "Send to repair / mark repaired", srv: true }
    ] },
    { key: "loans", label: "Equipment Loans", features: [
        { key: "view", label: "See the tab" },
        { key: "request", label: "Request loans", srv: true },
        { key: "viewAll", label: "See everyone's loans", srv: true },
        { key: "manage", label: "Approve, assign & receive loans", srv: true },
        { key: "catalogue", label: "Set “On Loan” from the catalogue", srv: true }
    ] },
    { key: "shows", label: "Show Sign-Out", features: [
        { key: "view", label: "See the tab" },
        { key: "signOut", label: "Sign gear out for a show", srv: true },
        { key: "viewAll", label: "See everyone's shows", srv: true }
    ] },
    { key: "avail", label: "My Availability", features: [
        { key: "view", label: "See the tab" },
        { key: "edit", label: "Mark own available days", srv: true, hint: "People with this are listed in the Team roster" },
        { key: "viewAll", label: "See everyone's availability", srv: true },
        { key: "book", label: "Book people (soft / confirmed)", srv: true, hint: "Also lets them see everyone" },
        { key: "softAlert", label: "See softbook change alerts (Today page)", srv: true, hint: "When a soft-booked person marks themselves unavailable. Admins always see them; off for Co-Admins until ticked" }
    ] },
    { key: "events", label: "Show Calendar", features: [
        { key: "view", label: "See the tab", hint: "Untick to hide the Show Calendar tab. Ticked alone: only shows they're booked on" },
        { key: "viewAll", label: "See every show & maintenance call", srv: true }
    ] },
    { key: "logs", label: "Activity Log", features: [
        { key: "view", label: "See the tab", srv: true },
        { key: "pdf", label: "Download Log PDF" }
    ] },
    // v5.4: Admin jobs an Admin can hand to chosen Co-Admins (never Members; off by default).
    { key: "admin", label: "Admin tools (Co-Admins only)", features: [
        { key: "conditions", label: "Edit asset conditions (Settings)", srv: true },
        { key: "resetPw", label: "Reset other people's passwords", srv: true, hint: "Not Admins' passwords. Needs the v5.4 backup script" }
    ] }
];
const ROLES = ["Admin", "Co-Admin", "Member"];
// Features a role can never have, whatever the matrix says (also enforced in firestore.rules).
const ROLE_LOCKS = { Member: { shows: ["viewAll"], avail: ["softAlert"], admin: ["conditions", "resetPw"], guides: ["manage"] } };
const isLocked = (role, mod, feat) => !!(ROLE_LOCKS[role] && (ROLE_LOCKS[role][mod] || []).includes(feat));
function applyLocks(role, perm) {
    Object.entries(ROLE_LOCKS[role] || {}).forEach(([m, fs]) => fs.forEach(f => { if (perm[m]) perm[m][f] = false; }));
    return perm;
}
const TEMPLATE_ROLES = ["Co-Admin", "Member"];

const permAll = val => Object.fromEntries(PERM_MODULES.map(m => [m.key, Object.fromEntries(m.features.map(f => [f.key, val]))]));
const permWith = (base, overrides) => {
    const p = JSON.parse(JSON.stringify(base));
    Object.entries(overrides).forEach(([m, fs]) => Object.assign(p[m], fs));
    return p;
};

const BUILTIN_TEMPLATES = {
    "Co-Admin": {
        perm: permWith(permAll(true), { catalogue: { delete: false }, net: { manage: false }, guides: { manage: false }, avail: { softAlert: false }, admin: { conditions: false, resetPw: false } }),
        viewCols: [...ROW_KEYS], editCols: [...ALL_FIELD_KEYS], viewCats: [], editCats: []
    },
    "Member": {
        perm: permWith(permAll(false), {
            catalogue: { view: true }, rack: { view: true }, check: { view: true, report: true },
            maintenance: { view: true, submit: true }, loans: { view: true, request: true },
            shows: { view: true, signOut: true }, avail: { view: true, edit: true }, events: { view: true }, guides: { view: true }
        }),
        viewCols: [...ROW_KEYS], editCols: [], viewCats: [], editCats: []
    }
};

function mergePerm(base, stored) {
    const p = JSON.parse(JSON.stringify(base));
    Object.entries(stored || {}).forEach(([m, fs]) => { if (p[m] && fs) Object.entries(fs).forEach(([f, v]) => { if (f in p[m]) p[m][f] = !!v; }); });
    return p;
}

// Merge a stored template over the built-in one (so new features get sane defaults).
function resolveTemplate(role, stored) {
    if (role === "Admin") return { perm: permAll(true), viewCols: [...ROW_KEYS], editCols: [...ALL_FIELD_KEYS], viewCats: [], editCats: [] };
    const base = BUILTIN_TEMPLATES[role] || BUILTIN_TEMPLATES.Member;
    const s = (stored && stored[role]) || {};
    const list = (k) => Array.isArray(s[k]) ? [...s[k]] : [...base[k]];
    return { perm: applyLocks(role, mergePerm(base.perm, s.perm)), viewCols: list("viewCols"), editCols: list("editCols"), viewCats: list("viewCats"), editCats: list("editCats") };
}

// v3 profiles stored tabs{} + can{}; translate them so nobody loses access in the app after upgrading.
function permFromV3(u) {
    const t = u.tabs || {}, c = u.can || {};
    return {
        catalogue: { view: !!t.catalogue, addDetailed: !!c.addAssets, addGeneral: !!c.addAssets, import: !!c.importAssets, export: !!c.exportData, delete: !!c.deleteAssets },
        rack: { view: !!t.rack },
        check: { view: !!t.check, report: !!t.check, rounds: !!c.manageChecks, review: !!c.manageChecks, history: !!c.manageChecks, deleteHistory: !!c.manageChecks },
        maintenance: { view: !!t.maintenance, submit: true, viewAll: !!c.manageMaintenance, viewWork: !!c.manageMaintenance, verify: !!c.manageMaintenance, repair: !!c.manageMaintenance },
        loans: { view: !!t.loans, request: !!t.loans, viewAll: !!c.approveLoans, manage: !!c.approveLoans, catalogue: !!c.approveLoans },
        shows: { view: !!t.shows, signOut: !!t.shows, viewAll: !!c.viewAllShows },
        avail: { view: true, edit: true, viewAll: false, book: false },
        events: { view: true, viewAll: false },
        logs: { view: !!t.logs, pdf: !!c.downloadLogs }
    };
}
// Profiles saved before Calendar had its own row: give them the tab, and "see every event" if they could already see everyone's availability.
function withEventsDefault(stored) {
    if (!stored || stored.events) return stored;
    const a = stored.avail || {};
    return { ...stored, events: { view: a.view !== false, viewAll: !!(a.viewAll || a.book) } };
}
// v5.23: profiles saved before IP Allocation existed: Co-Admins can see the pages (not edit the Networks list); everyone else cannot.
function withNetDefault(stored, role) {
    if (!stored || stored.net) return stored;
    return { ...stored, net: { view: role === "Co-Admin", manage: false } };
}
// v5.27: profiles saved before Guides existed: everyone may read, nobody manages.
function withGuidesDefault(stored) {
    if (!stored || stored.guides || !Object.keys(stored).length) return stored;
    return { ...stored, guides: { view: true, manage: false } };
}
// v6.8 (B1): what firestore.rules does with a tick the profile has no value for (older profiles lack ticks added
// later): can() reads it as off, except "Arrange assets in racks", which the rules treat as on for Co-Admins (v5.18).
const rulesDefault = (role, mod, feat) => mod === "rack" && feat === "arrange" && role === "Co-Admin";
// Ticks the rules read that are not marked srv (they only open a read): "See Confirmed & Repairing lists".
const rulesRead = (mod, feat) => mod === "maintenance" && feat === "viewWork";
// Ticks the rules enforce (srv, and rulesRead) follow the rules exactly: the profile's own perm value if it has one (only true
// counts, like `== true` in the rules), otherwise rulesDefault. The v3 translation and the Calendar / Networks /
// Guides fill-ins only fill the rest (screen-only ticks), so the screen never offers more than the rules allow.
// The filled-in srv values kept: events.viewAll (equals avail viewAll / book, which already lets the rules show
// every show) and net.manage (always false, like the rules).
function effectivePerm(u) {
    const filled = withGuidesDefault(withNetDefault(withEventsDefault(u.perm), u.role));
    const p = mergePerm(permAll(false), filled || ((u.tabs || u.can) ? permFromV3(u) : {}));
    const own = u.perm && typeof u.perm === "object" ? u.perm : null;
    PERM_MODULES.forEach(m => m.features.forEach(f => {
        if (!f.srv && !rulesRead(m.key, f.key)) return;
        let v = own && own[m.key] && typeof own[m.key] === "object" ? own[m.key][f.key] : undefined;
        if (v === undefined && filled && filled[m.key] && filled[m.key] !== (own && own[m.key])) v = filled[m.key][f.key];
        p[m.key][f.key] = v === undefined ? rulesDefault(u.role, m.key, f.key) : v === true;
    }));
    return applyLocks(u.role, p);
}

// True when a user's permissions differ from their role template.
function differsFromTemplate(u, tpl) {
    const p = effectivePerm(u);
    const sameList = (a = [], b = []) => a.length === b.length && a.every(x => b.includes(x));
    const samePerm = PERM_MODULES.every(m => m.features.every(f => !!p[m.key][f.key] === !!tpl.perm[m.key][f.key]));
    return !(samePerm && sameList(u.viewCols, tpl.viewCols) && sameList(u.editCols, tpl.editCols) &&
        sameList(u.viewCats, tpl.viewCats) && sameList(u.editCats, tpl.editCats));
}

// Casual ID: staff ID typed at sign-up (stored upper-case, no spaces).
const CASUAL_ID_RE = /^[A-Z0-9][A-Z0-9\-\/]{0,29}$/;
const normCasualId = s => String(s || "").trim().toUpperCase().replace(/\s+/g, "");

function newPendingProfile(email, name, casualId) {
    return {
        email: String(email || "").toLowerCase(),
        displayName: name || "",
        casualId: normCasualId(casualId),
        role: "Member",
        status: "pending",
        isPrimary: false,
        perm: {},
        viewCols: [], editCols: [], viewCats: [], editCats: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()      // so the people list's "changed since" picks up new sign-ups
    };
}
