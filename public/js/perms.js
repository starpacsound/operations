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
// v7.3 (the 47 controls): on = a tick nobody had before, for something people could already do: a profile without a value for it reads as
// ticked. part = one piece of a bigger tick in the same row group: it counts only while the big one is ticked, so whoever has the big
// one keeps every piece until it is unticked. need = another tick it can't do without. Everything else new starts unticked.
const PERM_MODULES = [
    { key: "catalogue", label: "Asset Catalogue", features: [
        { key: "view", label: "See the tab" },
        { key: "addDetailed", label: "Add detailed assets", srv: true },
        { key: "addGeneral", label: "Add general (bulk) assets", srv: true },
        { key: "import", label: "Import CSV", hint: "Also needs Add detailed assets" },
        { key: "importSheet", label: "Import from Google Sheet", part: "import", on: true, hint: "Works for Co-Admins only: the import script refuses Members" },
        { key: "export", label: "Export CSV" },
        { key: "delete", label: "Delete assets", srv: true },
        { key: "history", label: "See asset history", srv: true, hint: "The History button on an asset. On for Co-Admins unless you untick it. Not for people limited to some categories" }
    ] },
    { key: "rack", label: "Rack Layout", features: [
        { key: "view", label: "See the tab" },
        { key: "arrange", label: "Arrange assets in racks (positions)", srv: true, hint: "On for Co-Admins unless you untick it. Off for Members until you tick it" }
    ] },
    { key: "net", label: "IP Allocation & Software Version", features: [
        { key: "view", label: "See the IP Allocation and Software Version pages", hint: "Needs the IP / Software columns ticked above to see the values" },
        { key: "manage", label: "Edit the Networks list (IP ranges)", srv: true }
    ] },
    // v5.27: Guides (PDF manuals from Drive). Everyone may read by default; Admins pick which Co-Admins may manage them.
    { key: "guides", label: "Guides", features: [
        { key: "view", label: "Read guides" },
        { key: "manage", label: "Manage guides (who sees what, refresh PDFs)", hint: "For a Member too, once the Guides script is pasted again. The Guides script address is set by an Admin" }
    ] },
    { key: "check", label: "Inventory Check", features: [
        { key: "view", label: "See the tab & tick assets", srv: true },
        { key: "report", label: "Report discrepancies", srv: true },
        { key: "rounds", label: "Start / finish check rounds", srv: true },
        { key: "roundStart", label: "Start a round", srv: true, part: "rounds", on: true },
        { key: "roundFinish", label: "Finish a round", srv: true, part: "rounds", on: true },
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
        { key: "repair", label: "Send to repair / mark repaired", srv: true },
        { key: "send", label: "Send to repair", srv: true, part: "repair", on: true },
        { key: "fix", label: "Mark repaired", srv: true, part: "repair", on: true }
    ] },
    { key: "loans", label: "Equipment Loans", features: [
        { key: "view", label: "See the tab" },
        { key: "request", label: "Request loans", srv: true },
        { key: "viewAll", label: "See everyone's loans", srv: true },
        { key: "manage", label: "Approve, assign & receive loans", srv: true },
        { key: "approve", label: "Approve, assign and reject", srv: true, part: "manage", on: true },
        { key: "receive", label: "Receive returns", srv: true, part: "manage", on: true },
        { key: "cancel", label: "Cancel loans and change return dates", srv: true, part: "manage", on: true },
        { key: "catalogue", label: "Set “On Loan” from the catalogue", srv: true },
        { key: "ownCancel", label: "Cancel their own loan request", srv: true, on: true },
        { key: "ownMove", label: "Mark their own loan collected, and start the return", srv: true, on: true },
        { key: "ownDate", label: "Fill in the return date of their own “TBC” loan", srv: true, on: true }
    ] },
    { key: "shows", label: "Show Sign-Out", features: [
        { key: "view", label: "See the tab" },
        { key: "signOut", label: "Sign gear out for a show", srv: true },
        { key: "viewAll", label: "See everyone's shows", srv: true, hint: "Shows who took what, on every show" },
        { key: "others", label: "Sign in, tick and add gear on anyone's show", srv: true, need: "shows.viewAll", hint: "Needs See everyone's shows. The app asks first and records who did it" },
        { key: "shared", label: "Start or add gear to the shared list of a show they're booked on", srv: true, on: true },
        { key: "sharedIn", label: "Sign in the shared list of a show they're booked on", srv: true, on: true },
        { key: "venue", label: "Add a new venue name when signing gear out", srv: true, on: true },
        { key: "older", label: "Load their own older shows (past 60 days)", on: true }
    ] },
    { key: "avail", label: "My Availability", features: [
        { key: "view", label: "See the tab" },
        { key: "edit", label: "Mark own available days", srv: true, hint: "People with this are listed in the Team roster" },
        { key: "viewAll", label: "See everyone's availability", srv: true, hint: "A Member sees bookings of published months only, unless Book people is ticked too" },
        { key: "book", label: "Book people (soft / confirmed)", srv: true, hint: "Also lets them see everyone" },
        { key: "confirm", label: "Confirm bookings (without it: soft book only)", srv: true, part: "book", on: true },
        { key: "jobs", label: "Create and edit shows and maintenance calls", srv: true, part: "book", on: true },
        { key: "jobsDelete", label: "Delete shows and maintenance calls", srv: true, part: "book", on: true },
        { key: "roles", label: "Tick people's crew roles", srv: true, part: "book", on: true },
        { key: "remind", label: "Send “fill in your availability” reminders", srv: true, part: "book", on: true },
        { key: "publish", label: "Publish, hide and lock away months", srv: true, need: "avail.book", hint: "Needs Book people and See everyone's shows" },
        { key: "softAlert", label: "See softbook change alerts (Today page)", srv: true, hint: "When a soft-booked person marks themselves unavailable. Shows who withdrew. Admins always see them; off for everyone else until ticked" },
        { key: "withdraw", label: "Withdraw from a soft booking", srv: true, on: true },
        { key: "push", label: "Turn on phone alerts for themselves", srv: true, on: true }
    ] },
    { key: "events", label: "Show Calendar", features: [
        { key: "view", label: "See the tab", hint: "Untick to hide the Show Calendar tab. Ticked alone: only shows they're booked on" },
        { key: "viewAll", label: "See every show & maintenance call", srv: true },
        { key: "crew", label: "See the other crew on their own shows", on: true },
        { key: "notes", label: "See the notes and gear pre-list on their own shows", on: true }
    ] },
    { key: "logs", label: "Activity Log", features: [
        { key: "view", label: "See the tab", srv: true },
        { key: "pdf", label: "Download Log PDF" }
    ] },
    // v5.4: Admin jobs an Admin can hand to chosen Co-Admins (never Members, except the conditions; off by default).
    { key: "admin", label: "Admin tools", features: [
        { key: "conditions", label: "Edit asset conditions (Settings)", srv: true, hint: "Affects every asset page" },
        { key: "resetPw", label: "Reset other people's passwords", srv: true, hint: "Not Admins' passwords. Needs the v5.4 backup script" },
        { key: "approve", label: "Approve or reject new sign-ups, as Members only", srv: true, hint: "They get the ticks of the Member template" },
        { key: "names", label: "Correct Members' names and Casual IDs", srv: true },
        { key: "disable", label: "Disable a Member and restore them", srv: true },
        { key: "ticks", label: "Change Members' ticks", srv: true, hint: "⚠ They could give a Member more than they have themselves" },
        { key: "mails", label: "Turn booking emails on or off for everyone", srv: true },
        { key: "brand", label: "Change the app name and logo", srv: true },
        { key: "venues", label: "Manage venues: remove them and change their colours", srv: true },
        { key: "colours", label: "Change the roster and Crew Schedule Sheet colours", srv: true },
        { key: "crewRoles", label: "Edit the crew role list", srv: true },
        { key: "idle", label: "Change the auto sign-out time", srv: true },
        { key: "importSource", label: "Change which Google Sheet assets are imported from", srv: true, hint: "⚠ Not the script's address. They can have the import script read any Sheet its owner can open that has an Assets tab" },
        { key: "fullBackup", label: "Run a Full backup", srv: true, hint: "Checked by the backup script" },
        { key: "reads", label: "See the database reads panel" }
    ] }
];
const ROLES = ["Admin", "Co-Admin", "Member"];
// Features a role can never have, whatever the matrix says (also enforced in firestore.rules).
const ROLE_LOCKS = { Member: { avail: ["publish"], admin: PERM_MODULES.find(m => m.key === "admin").features.map(f => f.key).filter(k => k !== "conditions") } };
// v7.3: ticks that were blocked for Members before. An old profile may still hold a forgotten "true" for one, so for a Member they count
// only in a profile saved since then (permV: 2). firestore.rules reads them the same way (opened()).
const PERM_V = 2;
const MEMBER_OPENED = ["shows.viewAll", "shows.others", "rack.arrange", "net.manage", "admin.conditions", "avail.softAlert", "guides.manage"];
const FEATURE = new Map(PERM_MODULES.flatMap(m => m.features.map(f => [m.key + "." + f.key, f])));
// The other tick a tick depends on ("" = none).
const permNeeds = (mod, feat) => { const f = FEATURE.get(mod + "." + feat); return !f ? "" : f.part ? mod + "." + f.part : f.need || ""; };
const isLocked = (role, mod, feat) => !!(ROLE_LOCKS[role] && (ROLE_LOCKS[role][mod] || []).includes(feat));
function applyLocks(role, perm) {
    Object.entries(ROLE_LOCKS[role] || {}).forEach(([m, fs]) => fs.forEach(f => { if (perm[m]) perm[m][f] = false; }));
    return perm;
}
const TEMPLATE_ROLES = ["Co-Admin", "Member"];

const permAll = val => Object.fromEntries(PERM_MODULES.map(m => [m.key, Object.fromEntries(m.features.map(f => [f.key, val]))]));
const permNone = () => Object.fromEntries(PERM_MODULES.map(m => [m.key, Object.fromEntries(m.features.map(f => [f.key, !!f.on]))]));      // what a profile without a word on it means
const newPowersOff = { shows: { others: false }, avail: { softAlert: false, publish: false }, admin: Object.fromEntries(PERM_MODULES.find(m => m.key === "admin").features.map(f => [f.key, false])) };
const permWith = (base, overrides) => {
    const p = JSON.parse(JSON.stringify(base));
    Object.entries(overrides).forEach(([m, fs]) => Object.assign(p[m], fs));
    return p;
};

const BUILTIN_TEMPLATES = {
    "Co-Admin": {
        perm: permWith(permAll(true), { catalogue: { delete: false }, net: { manage: false }, guides: { manage: false }, ...newPowersOff }),
        viewCols: [...ROW_KEYS], editCols: [...ALL_FIELD_KEYS], viewCats: [], editCats: []
    },
    "Member": {
        perm: permWith(permNone(), {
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

const closedOnes = (role, src, p) => {
    if (role === "Member" && !(src.permV >= PERM_V)) MEMBER_OPENED.forEach(k => { const [m, f] = k.split("."); p[m][f] = false; });
    return p;
};

// Merge a stored template over the built-in one (so new features get sane defaults).
function resolveTemplate(role, stored) {
    if (role === "Admin") return { perm: permAll(true), permV: PERM_V, viewCols: [...ROW_KEYS], editCols: [...ALL_FIELD_KEYS], viewCats: [], editCats: [] };
    const base = BUILTIN_TEMPLATES[role] || BUILTIN_TEMPLATES.Member;
    const s = (stored && stored[role]) || {};
    const list = (k) => Array.isArray(s[k]) ? [...s[k]] : [...base[k]];
    return { perm: applyLocks(role, closedOnes(role, s, mergePerm(base.perm, s.perm))), permV: PERM_V, viewCols: list("viewCols"), editCols: list("editCols"), viewCats: list("viewCats"), editCats: list("editCats") };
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
// v7.3: "See asset history" works the same way (on for Co-Admins who have no value for it yet), and so do the ticks marked on, for everyone.
const rulesDefault = (role, mod, feat) => !!FEATURE.get(mod + "." + feat).on || role === "Co-Admin" && ((mod === "rack" && feat === "arrange") || (mod === "catalogue" && feat === "history"));
// Ticks the rules read that are not marked srv (they only open a read): "See Confirmed & Repairing lists".
const rulesRead = (mod, feat) => mod === "maintenance" && feat === "viewWork";
// Ticks the rules enforce (srv, and rulesRead) follow the rules exactly: the profile's own perm value if it has one (only true
// counts, like `== true` in the rules), otherwise rulesDefault. The v3 translation and the Calendar / Networks /
// Guides fill-ins only fill the rest (screen-only ticks), so the screen never offers more than the rules allow.
// The filled-in srv values kept: events.viewAll (equals avail viewAll / book, which already lets the rules show
// every show) and net.manage (always false, like the rules).
function effectivePerm(u) {
    const filled = withGuidesDefault(withNetDefault(withEventsDefault(u.perm), u.role));
    const p = mergePerm(permNone(), filled || ((u.tabs || u.can) ? permFromV3(u) : {}));
    const own = u.perm && typeof u.perm === "object" ? u.perm : null;
    PERM_MODULES.forEach(m => m.features.forEach(f => {
        if (!f.srv && !rulesRead(m.key, f.key)) return;
        let v = own && own[m.key] && typeof own[m.key] === "object" ? own[m.key][f.key] : undefined;
        if (v === undefined && filled && filled[m.key] && filled[m.key] !== (own && own[m.key])) v = filled[m.key][f.key];
        p[m.key][f.key] = v === undefined ? rulesDefault(u.role, m.key, f.key) : v === true;
    }));
    return applyLocks(u.role, closedOnes(u.role, u, p));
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
