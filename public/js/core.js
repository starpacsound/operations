// =====================================================================
// Core: shared state, helpers, permission checks, dialogs and the write + log pipeline.
// Every module (inventory.js, rack.js, loans.js ...) builds on these globals.
// =====================================================================

// ---------- Domain constants ----------
// Asset conditions. The 9 built-in ones drive workflows (loans, repairs, checks), so their names are fixed;
// Admins can add their own in Branding › Asset conditions (settings/conditions, 1 read). See applyConditions().
const BUILTIN_CONDITIONS = [
    { name: "Available", short: "Avail", color: "ok" }, { name: "Deployed", short: "Deployed", color: "info" },
    { name: "Faulty", short: "Faulty", color: "bad" }, { name: "On Repair", short: "Repair", color: "cyan" },
    { name: "On Loan", short: "Loan", color: "warn" }, { name: "Missing", short: "Missing", color: "rose" },
    { name: "Decommissioned", short: "Decom", color: "neutral", retired: true }, { name: "To Check", short: "To Check", color: "violet" },
    { name: "Sold", short: "Sold", color: "neutral-2", retired: true }
];
// Colours offered for a condition: theme tokens, so they suit light and dark mode.
// 20 colours: the first 9 follow the light / dark theme, the rest (v5.4) are fixed mid-tones that read on both.
const COND_COLORS = { ok: "Green", info: "Blue", bad: "Red", cyan: "Teal", warn: "Amber", rose: "Pink", violet: "Purple", neutral: "Grey", "neutral-2": "Slate",
    orange: "Orange", gold: "Gold", lime: "Lime", mint: "Mint", sky: "Sky blue", indigo: "Indigo", magenta: "Magenta", coral: "Coral", maroon: "Maroon", brown: "Brown", olive: "Olive" };
const COND_HEX = { orange: "#ee8a32", gold: "#d4a40f", lime: "#7dbf3f", mint: "#2fbf9a", sky: "#3aa8e6", indigo: "#6370e0", magenta: "#cf4fbd",
    coral: "#ef6e5c", maroon: "#a8395c", brown: "#a87048", olive: "#8e9a32" };
const condColorCss = k => COND_HEX[k] || `var(--${k})`;
let conditionList = BUILTIN_CONDITIONS.map(c => ({ ...c }));
let CONDITIONS = conditionList.map(c => c.name);
let RETIRED = conditionList.filter(c => c.retired).map(c => c.name);
let COND_SHORT = Object.fromEntries(conditionList.map(c => [c.name, c.short]));
const isBuiltinCondition = name => BUILTIN_CONDITIONS.some(c => c.name === name);
const LOG_TYPES = ["General", "Preventative maintenance", "Fault", "Update", "Repair"];
const DEFAULT_CATEGORIES = ["Wired Mics", "Wireless Mics", "Speakers", "Mixing Consoles", "Cables", "Accessories"];
const LOCATION_KEYS = ["itemSpace", "itemLocation"];
const OPEN_LOAN = ["approved", "collected", "returnRequested"];

const condClass = c => "cond-" + String(c).toLowerCase().replace(/[^a-z0-9]+/g, "-");

// Use the saved condition list (settings/conditions). Built-ins keep their names and retired flag;
// only their short label and colour can change. Missing built-ins are put back.
function applyConditions(doc) {
    const saved = (doc && Array.isArray(doc.list)) ? doc.list.filter(c => c && c.name) : [];
    const list = [];
    saved.forEach(c => {
        const b = BUILTIN_CONDITIONS.find(x => x.name === c.name);
        if (list.some(x => x.name === c.name)) return;
        list.push({ name: c.name, short: String(c.short || (b && b.short) || c.name), color: COND_COLORS[c.color] ? c.color : (b ? b.color : "neutral"),
            retired: b ? !!b.retired : !!c.retired });
    });
    BUILTIN_CONDITIONS.forEach(b => { if (!list.some(x => x.name === b.name)) list.push({ ...b, retired: !!b.retired }); });
    conditionList = list;
    CONDITIONS = list.map(c => c.name);
    RETIRED = list.filter(c => c.retired).map(c => c.name);
    COND_SHORT = Object.fromEntries(list.map(c => [c.name, c.short]));
    let st = document.getElementById("cond-style");
    if (!st) { st = document.createElement("style"); st.id = "cond-style"; document.head.appendChild(st); }
    st.textContent = list.map(c => `.${condClass(c.name)} { --c: ${condColorCss(c.color)}; }`).join("\n");
}
const typeClass = t => "lt-" + String(t).toLowerCase().split(" ")[0];

// ---------- State ----------
const store = createStore();
let authUser = null;
let profile = null;
let inventory = [];
let tickets = [];
let loans = [];
let shows = [];
// v5.11: loan managers keep only open loans live; finished ones (oldLoans) and shows older than SHOWS_LIVE_DAYS (showsOld) load on request.
const LOAN_OPEN_STATUSES = ["requested", "approved", "collected", "returnRequested"];
const SHOWS_LIVE_DAYS = 60;
let liveLoans = [], oldLoans = [], oldLoansAt = 0, showsOld = [], showsOldAt = 0;
let mergeShows = () => {};
const oldKey = name => `old:${(window.APP_CONFIG && APP_CONFIG.firebase && APP_CONFIG.firebase.projectId) || "demo"}:${authUser ? authUser.uid : ""}:${name}`;
let checks = {};          // `${roundId}_${assetId}` -> tick (built from checkTicks while Inventory Check is open)
let audits = [];          // inventory-check rounds (open + history)
let discrepancies = [];
let logs = [];
let users = [];
let softAlerts = [];      // v7.0: recent "soft-booked person marked unavailable" notes (people allowed to see them)
let myPrefs = {};         // v7.0: my own small record (alerts I closed)
let availMine = [];       // my availability docs (all months)
let availGrid = [];
let reminders = [];       // "please fill in your availability" requests (reminders/{id})       // everyone's docs for the month shown in the team grid
let settings = { app: null, roles: null, venues: null, conditions: null, availability: null, rosterLists: null };
// v6.9: the crew role list (SE, ST ...) is edited in Settings and kept in settings/app.crewRoleList (already loaded for everyone: 0 extra reads).
// crewRoleChoices() is what the pickers and grid columns show: once an Admin has saved a list, only that list (old ticks on deleted roles stay in the data but are not shown).
// Until an Admin saves one, the list from config.js is used.
const crewRoles = () => { const l = settings.app && settings.app.crewRoleList; return Array.isArray(l) ? l : ((window.APP_CONFIG && window.APP_CONFIG.crewRoles) || []); };
const crewRoleChoices = () => (settings.app && Array.isArray(settings.app.crewRoleList)) ? crewRoles() : uniq([...crewRoles(), ...Object.values(crewRoleMap).flat()]);
// v7.0: months from Jan 2027 start HIDDEN. Until an Admin presses Publish (Availability > Team), members see no shows and none of their own bookings in that month
// (they can still mark when they are free). Admins and Co-Admins who book always see everything. Earlier months are always visible.
const PUBLISH_FROM = "2027-01";
const monthPublished = m => !m || m < PUBLISH_FROM || ((settings.app && settings.app.publishedMonths) || []).includes(m);
// A Member who may see everyone's availability, but not book, sees the others' bookings in published months only.
const seesHidden = () => typeof can === "function" && (can("avail", "book") || (can("avail", "viewAll") && !(typeof profile === "object" && profile && profile.role === "Member")));
const memberBlind = m => !monthPublished(m) && !seesHidden();

// ---------- Venue colours: one fixed colour per show venue, used on every page ----------
// Stored in settings/venues.colors { venue: "#rrggbb" } so it never shifts when venues are added
// or removed. Yellow is kept for maintenance calls and red for Sundays, so they're not in here.
const VENUE_PALETTE = ["#4e9be6", "#9b6bdf", "#3fbf7f", "#e46fb0", "#2bb5b5", "#7a83f0", "#94c447", "#c98a5a", "#d65fd6", "#5b8fa8", "#e0707a", "#6fcf9f"];
const venueHash = v => { let h = 0; for (const ch of lc(v)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
function venueColorMap(extra) {   // stored colours + a free palette colour for any venue without one
    const stored = (settings.venues && settings.venues.colors) || {};
    const map = {}, used = new Set();
    Object.keys(stored).forEach(k => { if (/^#[0-9a-f]{6}$/i.test(stored[k])) { map[lc(k)] = stored[k]; used.add(stored[k].toLowerCase()); } });
    const names = [...((settings.venues && settings.venues.list) || []), ...(extra || [])];
    names.forEach(v => {
        if (!v || map[lc(v)]) return;
        const free = VENUE_PALETTE.find(c => !used.has(c));
        map[lc(v)] = free || VENUE_PALETTE[venueHash(v) % VENUE_PALETTE.length];
        used.add(map[lc(v)]);
    });
    return map;
}
// v5.4: a show can have several venues. `venues` keeps the list; `venue` keeps the combined text ("Studio 1-3, 5")
// so every page, the Sheets and older records keep working with the one string.
const venueNum = v => { const m = /^(.*\S)\s+(\d+)$/.exec(String(v).trim()); return m ? { name: m[1], n: +m[2] } : null; };
function fmtVenues(list) {
    const groups = [];                                   // [{ name, nums: [] }] or [{ plain }], in the order first picked
    uniq((list || []).map(v => String(v).trim()).filter(Boolean)).forEach(v => {
        const x = venueNum(v);
        if (!x) return groups.push({ plain: v });
        const g = groups.find(g => g.name && lc(g.name) === lc(x.name));
        if (g) g.nums.push(x.n); else groups.push({ name: x.name, nums: [x.n] });
    });
    return groups.map(g => {
        if (g.plain) return g.plain;
        const ns = uniq(g.nums).sort((a, b) => a - b), parts = [];
        for (let i = 0; i < ns.length;) {
            let k = i;
            while (k + 1 < ns.length && ns[k + 1] === ns[k] + 1) k++;
            if (k - i >= 2) parts.push(`${ns[i]}-${ns[k]}`);          // 3 or more in a row: 1-3
            else for (let n = i; n <= k; n++) parts.push(String(ns[n]));
            i = k + 1;
        }
        return `${g.name} ${parts.join(", ")}`;
    }).join(", ");
}
const jobVenueList = j => j && Array.isArray(j.venues) && j.venues.length ? j.venues : (j && j.venue ? [j.venue] : []);
// A combined text ("Studio 1-3, 5") takes the colour of its first venue ("Studio 1").
const venueBase = v => { const m = /^(.*?\S)\s+(\d+)(?:-\d+)?(?:,|$)/.exec(String(v)); return m ? `${m[1]} ${m[2]}` : String(v).split(", ")[0]; };
const venueColor = v => {
    if (!v) return "";
    const k = venueColorMap()[lc(v)] ? v : venueBase(v);
    return venueColorMap([k])[lc(k)] || VENUE_PALETTE[venueHash(k) % VENUE_PALETTE.length];
};
// colours to save alongside the list (keeps existing ones, gives new venues a free colour)
function venueColorsFor(list) {
    const map = venueColorMap(list), out = {};
    list.forEach(v => { out[v] = map[lc(v)]; });
    return out;
}
const venueTag = v => v ? `<span class="vn-tag"><i class="vn-dot" style="--vc:${venueColor(v)}"></i>${esc(v)}</span>` : "";
const venueStyle = j => j && j.kind === "show" && j.venue ? ` style="--vc:${venueColor(j.venue)}"` : "";
let invLoaded = false, invShort = "";     // invShort: the list on this device isn't whole ("part" | "count"), see bundles.js
let bundlesLegacy = false;   // true until an Admin builds the inventory bundles (Branding › Inventory bundles)
let invError = false;
let editMode = false;
let currentView = "today";

// ---------- Helpers ----------
const $ = id => document.getElementById(id);
const esc = s => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num0 = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const dv = v => (v === undefined || v === null || v === "-") ? "" : String(v);
const lc = v => String(v === undefined || v === null ? "" : v).toLowerCase();
const uniq = arr => Array.from(new Set(arr.filter(Boolean)));
const clockOff = () => { const c = typeof Bundles !== "undefined" && Bundles.clock; return c && typeof c.off === "number" ? c.off : 0; };
const nowMs = () => Date.now() + clockOff();      // put right when the device's clock is wrong
const nowIso = () => new Date(nowMs()).toISOString();
// v7.2: every date and time in the app is Singapore time (UTC+8, no summer time), whatever the phone or laptop is set to.
const SG_MS = 8 * 3600000, SG = "Asia/Singapore";
const localDate = (d = new Date(nowMs())) => isNaN(+d) ? "" : new Date(+d + SG_MS).toISOString().slice(0, 10); // YYYY-MM-DD in Singapore
const dayMs = ymd => Date.parse(ymd + "T00:00:00Z");                                  // a calendar day, for sums and names of days only
const isDay = v => String(v).length === 10;
const msToMidnight = () => 86400000 - ((nowMs() + SG_MS) % 86400000);              // until the next Singapore midnight
const today = () => localDate();
const addDays = (n, from = new Date(nowMs())) => { return localDate(new Date(+new Date(from) + n * 86400000)); };
const fmtDateTime = iso => { if (!iso) return "—"; const d = new Date(iso); return isNaN(d) ? esc(iso) : d.toLocaleString("en-GB", { timeZone: SG, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); };
const fmtDate = iso => { if (!iso) return "—"; const d = new Date(isDay(iso) ? dayMs(iso) : iso); return isNaN(d) ? esc(iso) : d.toLocaleDateString("en-GB", { timeZone: isDay(iso) ? "UTC" : SG, weekday: "short", day: "2-digit", month: "short", year: "numeric" }); };
const daysSince = iso => iso ? Math.floor((nowMs() - new Date(iso).getTime()) / 86400000) : 0;      // R20: the corrected clock, as the saves use
const daysBetween = (a, b) => Math.round((dayMs(b) - dayMs(a)) / 86400000);
const groupKeyOf = it => `${it.category || "Unassigned"} - ${it.brand || "Generic"} - ${it.model || "Unknown Model"}`;
const assetLabel = a => dv(a.internalAssetNo) || `${dv(a.brand)} ${dv(a.model)}`.trim() || "Unnamed asset";
const equipName = a => `${dv(a.brand) === "Generic" ? "" : dv(a.brand)} ${dv(a.model)}`.trim();
const myEmail = () => (profile && profile.email) || (authUser && authUser.email) || "";
// ---------- Username logins (host) ----------
const usernameDomain = () => String((window.APP_CONFIG && window.APP_CONFIG.usernameDomain) || "showbase.local").toLowerCase();
const usernameToEmail = name => String(name).trim().toLowerCase().replace(/\s+/g, ".").replace(/[^a-z0-9._-]/g, "") + "@" + usernameDomain();
const loginToEmail = input => { const v = String(input || "").trim(); return v.includes("@") ? v.toLowerCase() : usernameToEmail(v); };
const isUsernameEmail = email => String(email || "").toLowerCase().endsWith("@" + usernameDomain());
// What to show instead of the hidden technical address of a username account.
const loginLabel = (email, name) => isUsernameEmail(email) ? `Username: ${name || String(email).split("@")[0]}` : String(email || "");
const myName = () => (profile && profile.displayName) || myEmail().split("@")[0];
const appName = () => (settings.app && settings.app.appName) || (settings.brand && settings.brand.appName) || window.APP_CONFIG.appName || "Showbase";
// F3: ready-made look-ups, rebuilt only when their list changes. Every list is replaced (never changed in place) when
// new data arrives, so "same array" means "same data".
const lookupOn = build => { let src = null, map = null; return list => { if (list !== src) { src = list; map = build(list); } return map; }; };
const firstBy = (list, keysOf) => { const m = new Map(); list.forEach(x => keysOf(x).forEach(k => { if (!m.has(k)) m.set(k, x); })); return m; };
const invById = lookupOn(list => firstBy(list, a => [a.id]));
const assetById = id => invById(inventory).get(id) || null;
// open ticket / loan / check report per asset (inventory.js openTicketFor, openLoanFor, pendingDiscFor use these)
const ticketByAsset = lookupOn(list => firstBy(list, t => [t.assetId]));
const loanByAsset = lookupOn(list => firstBy(list, l => OPEN_LOAN.includes(l.status) ? (l.assigned || []).filter(u => !u.back).map(a => a.assetId) : []));
const discByAsset = lookupOn(list => firstBy(list, d => d.status === "pending" ? [d.assetId] : []));

// ms: how long it stays (optional; most toasts use the default 3.4 s). ms = Infinity: it stays until the person clicks it or its
// close button, and is not pushed out by newer toasts (only the 4 newest timed ones are kept). Used for warnings that may
// arrive while the app is in the background (P3).
function toast(msg, kind, ms) {
    let stack = $("toast-stack");
    if (!stack) { stack = document.createElement("div"); stack.id = "toast-stack"; document.body.appendChild(stack); }
    const t = document.createElement("div");
    const stay = ms === Infinity;
    t.className = "toast" + (kind ? " " + kind : "") + (stay ? " stay" : "");
    t.setAttribute("role", stay ? "alert" : "status");
    if (stay) {
        const m = document.createElement("span");
        m.textContent = msg;
        t.appendChild(m);
        const x = document.createElement("button");
        x.type = "button"; x.className = "toast-x"; x.setAttribute("aria-label", "Dismiss"); x.textContent = "×";
        t.appendChild(x);
        t.title = "Tap to dismiss";
        t.addEventListener("click", () => t.remove());
    } else t.textContent = msg;
    stack.appendChild(t);
    const timed = [...stack.children].filter(x => !x.classList.contains("stay"));
    timed.slice(0, Math.max(0, timed.length - 4)).forEach(x => x.remove());
    if (!stay) setTimeout(() => t.remove(), ms > 0 ? ms : 3400);
}

// ---------- Free-plan limit ----------
// Firestore's free plan stops reads / saves for the rest of the day once its daily allowance is used
// (it comes back at midnight US Pacific time). Instead of failing quietly, show a banner with that time
// in Singapore time, keep what's on screen, and check every 5 minutes whether it's back.
const isQuotaError = err => !!err && (err.code === "resource-exhausted" || /quota exceeded|resource[_ -]exhausted/i.test(String(err.message || "")));
function quotaResetTime(now = new Date()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23",
        year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(now).map(x => [x.type, x.value]));
    const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(now.getTime() / 1000) * 1000;
    return new Date(Date.UTC(+p.year, +p.month - 1, +p.day + 1) - offset);   // next Pacific midnight
}
// Always shown in Singapore time (SGT), whatever time zone the device is set to.
const quotaResetText = () => quotaResetTime().toLocaleString("en-SG", { timeZone: "Asia/Singapore", weekday: "short", hour: "numeric", minute: "2-digit" }) + " SGT";
// Codex 27: one import never uses up the day's saves for everyone. The free plan has 20,000 a day; an import takes at most this
// many (per device and day), stops there by itself and goes on where it stopped when the same file is imported again.
const IMPORT_DAY = 12000, IMPORT_DAY_KEY = "sb_import_day";
function importRoom() {
    if (store.mode !== "cloud") return Infinity;
    let v = null;
    try { v = JSON.parse(localStorage.getItem(IMPORT_DAY_KEY) || "null"); } catch (e) { /* storage blocked: counts from zero */ }
    return Math.max(0, IMPORT_DAY - (v && v.until === quotaResetTime().toISOString() ? +v.n || 0 : 0));
}
function importUsed(n) {
    if (store.mode !== "cloud") return;
    try { localStorage.setItem(IMPORT_DAY_KEY, JSON.stringify({ until: quotaResetTime().toISOString(), n: IMPORT_DAY - importRoom() + importCost(n) })); } catch (e) { /* storage blocked */ }
}
// Everyone but an Admin saves stock 4 at a time (the rules look each one up), with 2 more saves for the copies: 1.5 saves for each asset.
const importCost = n => isAdmin() ? n : Math.ceil(n * 1.5);
// the allowance is one for the whole team, kept in the record work/imports, and taken before the save starts, so two people importing at
// once share it and an import that stops part-way still counts. Older rules don't know that record: then it is counted per device, as before.
const IMPORT_TAKEN = "Someone else is importing too, and together it would be too much for today. Nothing was saved. Try again to see how many can still go in.";
async function importTeam(change) {           // change(used today) => the new number; answers the number now, or null without that record
    const until = quotaResetTime().toISOString(); let now = 0;
    try {
        await store.commitPlain([{ op: "read", reads: [["work", "imports"]], build: ([d]) => {
            const used = d && d.until === until ? Math.max(0, +d.n || 0) : 0; now = Math.max(0, change(used));
            return now === used ? [] : [{ op: "set", col: "work", id: "imports", data: { until, n: now, by: myEmail(), at: nowIso() } }];
        } }]);
        return now;
    } catch (err) { if (err && err.code === "permission-denied") return null; throw err; }
}
const importTake = n => store.mode !== "cloud" ? null : importTeam(used => { if (used + importCost(n) > IMPORT_DAY) throw new Error(IMPORT_TAKEN); return used + importCost(n); });
const importGiveBack = n => { if (store.mode === "cloud" && n > 0) importTeam(used => used - importCost(n)).catch(() => { /* counted too high until tomorrow */ }); };
// Ask before a part import. Answers how many to save now (0 = none).
async function importShare(total) {
    let room = importRoom();
    if (store.mode === "cloud") { const used = await importTeam(x => x); if (used !== null) room = Math.min(room, Math.max(0, IMPORT_DAY - used)); }
    if (importCost(total) <= room) return total;
    room = isAdmin() ? room : Math.floor(room / 1.5);        // from saves to assets
    if (room < 100) { toast(`Today's room for imports is used up (${IMPORT_DAY.toLocaleString()} assets a day, so everyone else can keep working). Import the same rows again after ${quotaResetText()}.`, "err", Infinity); return 0; }
    return await uiConfirm({ title: "This import takes more than one day", confirmText: `Import ${room.toLocaleString()} now`,
        message: `The free plan has 20,000 saves a day for everyone together. To leave room for normal work, ${room.toLocaleString()} of these ${total.toLocaleString()} assets are saved now.\n\nAfter ${quotaResetText()}, run the same import again. It goes on where it stopped, without duplicates.` }) ? room : 0;
}
let quotaTimer = null;
function showQuotaBanner() {
    const el = $("quota-banner");
    if (el) {
        el.innerHTML = `<b>Daily limit reached.</b> The database's free daily allowance is used up, so saving (and live updates) will work again at about <b>${esc(quotaResetText())}</b>. `
            + `You can still look at what's on screen, but it isn't live, and anything you tried to save was <b>not saved</b>. `
            + `<span class="muted">If it isn't back by then, the monthly data allowance may be used up; that resets on the 1st.</span>`;
        el.classList.remove("hidden");
    }
    if (typeof setSync === "function") setSync("quota");
    if (!quotaTimer) quotaTimer = setInterval(quotaProbe, 5 * 60 * 1000);
}
// v7.3 (B22): reading and saving have separate daily limits, so an answer to a read doesn't prove that saving works. The probe saves a
// tiny change (this person's own "last seen") and only then says so. Everything that stopped on the error is then started again:
// the person's own record, the settings, the page's lists and its month.
async function quotaProbe() {
    try {
        await store.getDoc("settings", "brand");
        if (typeof appRunning !== "undefined" && appRunning) await store.commit([{ op: "update", col: "users", id: authUser.uid, data: { lastSeen: nowIso() } }]);
    } catch (err) { if (isQuotaError(err)) return false; }
    clearInterval(quotaTimer); quotaTimer = null;
    const el = $("quota-banner"); if (el) el.classList.add("hidden");
    if (typeof restartLive === "function") restartLive();
    toast("Back to normal: the daily limit has reset and saving works again.");
    return true;
}

function friendlyError(err) {
    const msg = plainError(err);
    // B6: a big save that stopped part-way. The parts already sent are saved, each whole (assets with their paperwork).
    const p = err && err.partial;
    if (!p || !p.say) return msg;
    if (err.unsure) return `Saved ${p.done} of ${p.total} assets for certain. The connection was lost before the answer for the next ones came. ` + (p.say === "resume" ? "Press the same button again: the app checks first, so nothing is saved twice." : "Check them before trying again.");
    const why = String(msg).replace(/^Not saved: /, "").replace(/[.\s]+$/, "");
    return `Saved ${p.done} of ${p.total} assets, then stopped (${why}).` + (p.say === "resume" ? " Nothing is lost: press the same button again to save the rest." : "");
}
function plainError(err) {
    const code = err && err.code;
    if (isQuotaError(err)) {
        showQuotaBanner();
        return `Not saved: the daily limit is reached. Try again after ${quotaResetText()}.`;
    }
    if (err && err.unsure) return UNSURE;
    const map = {
        "permission-denied": "Permission denied - your account isn't allowed to make that change.",
        "deadline-exceeded": NO_CONNECTION, "internal": NO_CONNECTION, "unknown": NO_CONNECTION, "cancelled": NO_CONNECTION,
        "unavailable": NO_CONNECTION,   // v6.5: a booking that reads the stored record needs a connection
        "auth/invalid-credential": "Invalid email or password.",
        "auth/wrong-password": "Invalid email or password.",
        "auth/user-not-found": "Invalid email or password.",
        "auth/email-already-in-use": "That email already has an account. Try signing in.",
        "auth/weak-password": "Password must be at least 8 characters.",   // R18: the app asks for 8 before it gets here (PW_MIN)
        "auth/invalid-email": "That email address doesn't look right.",
        "auth/too-many-requests": "Too many attempts. Wait a moment and try again.",
        "auth/configuration-not-found": "Sign-in isn't set up yet: in the Firebase console open Authentication → Get started, then enable Email/Password.",
        "auth/operation-not-allowed": "Email/Password sign-in is switched off in the Firebase console (Authentication → Sign-in method)."
    };
    return map[code] || (err && err.message) || String(err);
}

// Save a generated file. The preview build can override this via window.__saveFileHook.
async function saveFile(name, blob) {
    if (typeof window.__saveFileHook === "function") return window.__saveFileHook(name, blob);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------- Permissions (UI side - firestore.rules enforces the same thing server-side) ----------
const accessEnded = u => !!u && !!u.accessUntil && u.role !== "Admin" && today() > u.accessUntil;       // v7.3: their last day has passed
const isActive = () => !!profile && profile.status === "active" && !accessEnded(profile);
const isAdmin = () => isActive() && profile.role === "Admin";
const isPrimary = () => isAdmin() && !!profile.isPrimary;
// v7.3: how many months back Members and Co-Admins see (Settings; -1 = no limit, 0 = this month only). Admins see everything.
const BACK_OPTIONS = [0, 1, 2, 3, 6, 12, -1];
const backLimit = () => {
    const v = profile && profile.role !== "Admin" && settings.app ? settings.app[profile.role === "Co-Admin" ? "backCo" : "backMember"] : -1;
    return Number.isInteger(v) && v >= 0 ? v : -1;
};
const firstMonthSeen = () => backLimit() < 0 ? "" : addMonths(thisMonth(), -backLimit());        // "" = no limit
const tooOld = m => String(m || "").slice(0, 7) < firstMonthSeen();
let permCache = { src: null, perm: null };
function myPerm() {
    if (permCache.src !== profile) permCache = { src: profile, perm: profile ? effectivePerm(profile) : permAll(false) };
    return permCache.perm;
}
// can("maintenance", "verify") - feature-level permission check. Admins can do everything.
const MAX_QTY = 999, MAX_LINES = 200;        // per line and per list (S10; the database refuses more)
// a number above what one line holds is said, and the box shows what is kept (before, it was cut without a word).
document.addEventListener("change", e => {
    const b = e.target;
    if (!b || !b.matches || !b.matches("input[type=number][max='999']") || !(+b.value > MAX_QTY)) return;
    toast(`One line holds up to ${MAX_QTY}. ${b.value} was changed to ${MAX_QTY}: put the rest on a second line.`, "err", 8000);
    b.value = MAX_QTY; b.dispatchEvent(new Event("input", { bubbles: true }));
});
const lineQty = v => Math.min(MAX_QTY, Math.max(1, parseInt(v, 10) || 1));
const can = (mod, feat) => {
    if (isAdmin()) return true;
    if (!isActive() || !(myPerm()[mod] || {})[feat]) return false;
    const need = permNeeds(mod, feat);
    return !need || can(...need.split("."));
};
const tabOn = k => can(k, "view");
// v5.4: Admin tools an Admin can hand to a Co-Admin (People & Access › Admin tools). Never Members.
const coTool = feat => isAdmin() || (!!profile && profile.role === "Co-Admin" && can("admin", feat));
const pList = k => (profile && Array.isArray(profile[k])) ? profile[k] : [];
const canViewCol = key => isAdmin() || !ROW_KEYS.includes(key) || pList("viewCols").includes(key);
const canEditCol = key => isAdmin() || pList("editCols").includes(key);
const canEditRow = it => isAdmin() || !pList("editCats").length || pList("editCats").includes(it.category);
const canEditCell = (it, key) => canEditCol(key) && canEditRow(it);
const canEditAny = () => isAdmin() || pList("editCols").length > 0;
const canEditNonCondition = () => isAdmin() || pList("editCols").some(k => k !== "condition");
const units = a => a && a.kind === "general" ? Math.max(0, parseInt(a.qty, 10) || 0) : 1;   // general records carry a quantity
const isGeneral = a => !!a && a.kind === "general";
// Year of Purchase: next year back to 2010
const YEARS = (() => { const y = +today().slice(0, 4) + 1; return Array.from({ length: y - 2009 }, (_, i) => String(y - i)); })();
const yearOptions = (sel, blank) => `<option value="">${blank || "Not set"}</option>` + uniq([...(sel && !YEARS.includes(String(sel)) ? [String(sel)] : []), ...YEARS])
    .map(y => `<option value="${esc(y)}" ${String(sel) === y ? "selected" : ""}>${esc(y)}</option>`).join("");
// Bought (year set) but no finance asset code yet -> send to finance
const needsFinance = a => !!dv(a.yearOfPurchase) && !dv(a.code) && !RETIRED.includes(a.condition);
// Any asset still in use without a Code / AEV, whatever its purchase year.
const noCode = a => !dv(a.code) && !RETIRED.includes(a.condition);
const inlineOn = () => editMode && canEditNonCondition();
// v5.18: rack positions. Admins always; a Co-Admin unless "Arrange assets in racks" is unticked for them; a Member once it is ticked (same rule in firestore.rules).
const canArrange = () => can("rack", "arrange");
const arrangeOn = () => editMode && canArrange();
const editToggleOn = () => editMode && (canEditNonCondition() || canArrange());
const roleTemplate = role => resolveTemplate(role, settings.roles);

// =====================================================================
// DIALOGS (in-app replacements for confirm/prompt, plus a generic modal host)
// =====================================================================
// onClose runs once when this dialog goes away (saved, cancelled or replaced).
let dynOnClose = null;
// When a window closes, the keyboard goes back to the button that opened it (if that button is still there).
let modalOpener = null;
const modalOpen = () => !!($("dyn-modal") || !$("asset-modal").classList.contains("hidden"));
const noteOpener = () => { if (!modalOpen()) { const a = document.activeElement; modalOpener = a && a.matches("button, a, select, [tabindex]") ? a : null; } };
function backToOpener() {
    setTimeout(() => {
        if (modalOpen()) return;
        const a = document.activeElement, o = modalOpener; modalOpener = null;
        if (o && o.isConnected && (!a || a === document.body)) o.focus({ preventScroll: true });
    }, 0);
}
// Tab goes round inside the window on top, so the keyboard never reaches the page behind it.
const topWindow = () => { const d = $("dialog-host"), p = $("packdown"), a = $("asset-modal"), i = $("import-modal"); return (d && d.firstElementChild) || $("dyn-modal") || p || (a && !a.classList.contains("hidden") ? a : null) || (i && !i.classList.contains("hidden") ? i : null); };
document.addEventListener("keydown", e => {
    if (e.key !== "Tab" || e.defaultPrevented) return;
    const box = topWindow();
    if (!box) return;
    const seen = Array.from(box.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]")).filter(x => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length
        && (x.type !== "radio" || x.checked || !box.querySelector(`input[type=radio][name="${x.name}"]:checked`)));
    if (!seen.length) return e.preventDefault();
    const a = document.activeElement, first = seen[0], last = seen[seen.length - 1];
    if (!box.contains(a) || (e.shiftKey ? a === first : a === last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
});
function showModal({ title, body, size, onMount, onClose }) {
    noteOpener();
    closeDynModal();
    dynOnClose = onClose || null;
    const host = $("modal-host");
    host.innerHTML = `<div class="modal-backdrop" id="dyn-modal">
        <div class="modal ${size || ""}" role="dialog" aria-modal="true">
            <div class="modal-head"><h3>${title}</h3><button type="button" class="icon-btn" data-close title="Close" aria-label="Close">✕</button></div>
            <div class="modal-body">${body}</div>
        </div></div>`;
    const root = $("dyn-modal");
    root.addEventListener("click", e => { const x = e.target.closest("[data-close]"); if (x) x.classList.contains("icon-btn") ? leaveModal() : closeDynModal(); });
    watchTyping(root);
    if (onMount) onMount(root);
    const first = root.querySelector("[autofocus]") || root.querySelector("input:not([type=hidden]):not([type=checkbox]):not([disabled]):not([readonly]), textarea, select");
    if (first) focusSoon(first, 40);
    return root;
}
// Focus a field shortly after a dialog opens - unless the person has already clicked or typed
// into something in that dialog (fast typists / taps would otherwise have their cursor yanked away).
function focusSoon(el, ms) {
    setTimeout(() => {
        if (!el || !el.isConnected) return;
        const box = el.closest(".modal, .modal-overlay, form, .auth-card") || document.body;
        const a = document.activeElement;
        if (a && a !== document.body && a !== el && box.contains(a)) return;
        el.focus();
    }, ms || 30);
}
// v7.3 (B38): ✕ and Escape on a form with something typed in it ask first. Cancel is a clear choice and doesn't.
// Only what the person typed or picked counts (not what the app filled in), and a search box doesn't.
function watchTyping(box) {
    ["input", "change"].forEach(t => box.addEventListener(t, e => {
        const el = e.target;
        if (e.isTrusted && el.matches && el.matches("input, textarea, select") && el.type !== "search" && !/search|find/i.test((el.id || "") + (el.placeholder || ""))) box.dataset.typed = "1";
    }));
    // R15: a value picked from a list (combo.js dispatches untrusted events) counts as typed too
    box.addEventListener("combo:pick", e => { if (e.target && e.target.type !== "search") box.dataset.typed = "1"; });
}
const formTyped = box => !!(box && box.dataset.typed && box.querySelector("form"));
let leaveAsking = false;
async function leaveModal(box, close) {
    box = box || $("dyn-modal"); close = close || closeDynModal;
    if (leaveAsking || !box) return;
    if (box.querySelector("form[data-busy]")) return toast("Still saving. One moment.");
    if (formTyped(box)) {
        leaveAsking = true;
        const ok = await uiConfirm({ title: "Discard what you typed?", message: "It isn't saved yet.", confirmText: "Discard", cancelText: "Keep editing", danger: true }).finally(() => { leaveAsking = false; });
        if (!ok || !box.isConnected) return;
    }
    delete box.dataset.typed;
    close();
}

// v7.3 (R1): the one way a form is saved. A second press while the first is still going does nothing, and the button that was pressed
// says "Saving…" for as long as the save takes (commitOps below). fn(e) may return early (something missing) or ask a question.
let busyForm = null;
function onSubmit(form, fn) {
    if (!form) return;
    form.addEventListener("submit", e => { e.preventDefault(); submitOnce(form, e, fn); });
}
async function submitOnce(form, e, fn) {
    if (form.dataset.busy) return;
    form.dataset.busy = "1";
    const mine = busyForm = { form, btn: (e && e.submitter) || form.querySelector("button[type=submit], button:not([type])") };
    try { await fn(e); }
    finally { delete form.dataset.busy; if (busyForm === mine) busyForm = null; }
}
// A new record keeps the number it was first given while its form is open. Should the answer to a save get lost, pressing the button again
// finds the record already there instead of making a second one (B2). saved(col) is asked before a second try only: 1 read.
const formId = col => { const f = busyForm && busyForm.form; return f ? f.dataset["new" + col] || (f.dataset["new" + col] = store.newId(col)) : store.newId(col); };
async function alreadySaved(col) {
    const f = busyForm && busyForm.form, id = f && f.dataset["new" + col];
    if (!id || !f.dataset.tried || f._unsure) return false;      // (an unanswered save is looked up in commitOps)
    try { return !!(await store.getDoc(col, id)); } catch (e) { return false; }      // not readable or no answer: just save again
}
// While a save is on its way: the pressed button waits, and after 8 seconds the person is told that nothing is saved yet.
const SLOW_SAVE_MS = 8000;
let slowSaves = 0;
function showSaving() {
    const b = busyForm && busyForm.btn && busyForm.btn.isConnected && !busyForm.btn.dataset.saving ? busyForm.btn : null;
    const was = b && { html: b.innerHTML, off: b.disabled };
    if (b) { b.dataset.saving = "1"; b.disabled = true; b.textContent = "Saving…"; }
    let told = false;
    const timer = setTimeout(() => { told = true; slowSaves++; slowNote(); }, SLOW_SAVE_MS);
    return () => {
        clearTimeout(timer);
        if (told) { slowSaves--; slowNote(); }
        if (b) { delete b.dataset.saving; b.disabled = was.off; b.innerHTML = was.html; }
    };
}
function slowNote() {
    let el = $("slow-save");
    if (!slowSaves) { if (el) el.remove(); return; }
    if (el) return;
    el = document.createElement("div"); el.id = "slow-save"; el.className = "idle-warn"; el.setAttribute("role", "status");
    el.innerHTML = `<span><b>Not saved yet.</b> The connection is slow or gone. Keep this page open: it saves as soon as the signal is back.</span>`;
    document.body.appendChild(el);
}
function closeDynModal() {
    Combo.close();
    const h = $("modal-host");
    if (h && h.innerHTML) { h.innerHTML = ""; backToOpener(); }
    const cb = dynOnClose; dynOnClose = null;
    if (cb) cb();
}

// uiConfirm({ title, message, confirmText, danger, input: { label, placeholder, required, value, multiline, match } })
// Resolves to false (cancelled), true (confirmed), or the typed string when an input is requested.
// damaged lines of a gear list or a loan (bundles.js mend). What was on them can't be known, so nothing is signed in, approved or received
// until an Admin has typed it.
const damagedLines = r => ((r && r.items) || []).map((it, i) => it && it.damaged ? i : -1).filter(i => i >= 0);
const damagedUnits = r => ((r && r.assigned) || []).filter(u => u && u.damaged).length;
const damagedSay = (what, done) => `This ${what} has a damaged line, so it can't be ${done} yet. ${isAdmin() ? "Open it and press “Put it right”." : "Ask an Admin to put it right."}`;
function damagedHtml(col, r) {
    const n = damagedLines(r).length, u = damagedUnits(r);
    return !n && !u ? "" : `<p class="warn-tag">⚠ ${n ? `${plural(n, "line")} of this list ${n === 1 ? "is" : "are"} damaged, so the counts here are not complete.` : `${plural(u, "unit")} of this loan ${u === 1 ? "is" : "are"} damaged.`} ${n && isAdmin() ? `<button type="button" class="btn btn-sm" data-fix-lines="${esc(r.id)}">Put it right</button>` : "Ask an Admin to check it."}</p>`;
}
// An Admin types what was on each damaged line. The line keeps its place, so nobody's ticks move.
async function fixDamagedLines(col, r) {
    if (!r || !isAdmin()) return;
    const typed = {};
    for (const i of damagedLines(r)) {
        const v = await uiConfirm({ title: `Line ${i + 1} is damaged`, message: "Type what was on it, with the number in front, for example: 2 x SM58. Type 0 if there was nothing on it.", confirmText: "Save line",
            input: { label: "What was on this line", required: true, requiredMsg: "Type a number and a name, or 0." } });
        if (!v) return;
        const m = /^\s*(\d{1,5})\s*[x×]?\s*(.*)$/i.exec(v), qty = m ? +m[1] : 0, name = m ? m[2].trim().slice(0, 200) : "";
        if (!m || (qty && !name)) return toast("Type a number and a name, for example: 2 x SM58. Nothing was saved.", "err");
        typed[i] = qty ? { name, qty } : { name: "(empty line)", qty: 0, ...(col === "shows" ? { accounted: true } : {}) };
    }
    try {
        await commitOps([{ op: "read", reads: [[col, r.id]], build: ([d]) => {
            if (!d) throw new Error("This list was deleted.");
            if (JSON.stringify(damagedLines(d)) !== JSON.stringify(Object.keys(typed).map(Number))) throw new Error("The list changed a moment ago, so nothing was saved. Try again.");
            return [{ op: "update", col, id: r.id, data: { items: d.items.map((it, i) => typed[i] || it), ...meta() } }];
        } }, makeLog("Damaged line put right", { label: r.title || r.requestedByName || "" }, [], Object.keys(typed).map(i => `Line ${+i + 1}: ${typed[i].qty} × ${typed[i].name}`).join("; "))]);
        toast("Saved");
    } catch (er) { toast(friendlyError(er), "err"); }
}
let dlgLeave = null;      // R22: the question on screen; a new one answers the old one "no" first, so no caller waits for ever
function uiConfirm(opts) {
    return new Promise(resolve => {
        if (dlgLeave) dlgLeave(false);
        const host = $("dialog-host");
        const inp = opts.input;
        host.innerHTML = `<div class="modal-backdrop dialog-layer"><div class="modal sm" role="alertdialog" aria-modal="true">
            <div class="modal-head"><h3>${esc(opts.title || "Are you sure?")}</h3></div>
            <form class="modal-body" id="dlg-form" novalidate>
                ${opts.message ? `<p class="dlg-msg">${opts.html ? opts.message : esc(opts.message)}</p>` : ""}
                ${inp ? `<div class="field"><label for="dlg-input">${esc(inp.label || "")}</label>
                    ${inp.multiline ? `<textarea id="dlg-input" rows="3" placeholder="${esc(inp.placeholder || "")}">${esc(inp.value || "")}</textarea>`
                        : `<input type="text" id="dlg-input" placeholder="${esc(inp.placeholder || "")}" value="${esc(inp.value || "")}" autocomplete="off">`}</div>` : ""}
                <p class="error-msg hidden" id="dlg-err"></p>
                <div class="form-actions">
                    ${opts.otherText ? `<button type="button" class="btn" id="dlg-other">${esc(opts.otherText)}</button>` : ""}
                    <button type="button" class="btn btn-ghost" id="dlg-cancel">${esc(opts.cancelText || "Cancel")}</button>
                    <button type="submit" class="btn ${opts.danger ? "btn-danger-solid" : "btn-primary"}" id="dlg-ok">${esc(opts.confirmText || "Confirm")}</button>
                </div>
            </form></div></div>`;
        const done = v => { if (dlgLeave === done) dlgLeave = null; host.innerHTML = ""; document.removeEventListener("keydown", onKey, true); resolve(v); };
        dlgLeave = done;
        const onKey = e => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(false); } };
        document.addEventListener("keydown", onKey, true);
        $("dlg-cancel").addEventListener("click", () => done(false));
        if (opts.otherText) $("dlg-other").addEventListener("click", () => done("other"));   // a third way (v7.3); Escape is always "leave it"
        $("dlg-form").addEventListener("submit", e => {
            e.preventDefault();
            if (!inp) return done(true);
            const v = $("dlg-input").value.trim();
            const err = m => { $("dlg-err").textContent = m; $("dlg-err").classList.remove("hidden"); };
            if (inp.required && !v) return err(inp.requiredMsg || "This field is required.");
            if (inp.match && v !== inp.match) return err(`Type ${inp.match} exactly to confirm.`);
            if (inp.validate) { const m = inp.validate(v); if (m) return err(m); }
            done(v);
        });
        focusSoon(inp ? $("dlg-input") : $("dlg-ok"), 30);
    });
}

const condOptions = (sel, extra, without) => (extra ? `<option value="">${extra}</option>` : "") +
    CONDITIONS.filter(c => !(without || []).includes(c)).map(c => `<option value="${esc(c)}" ${c === sel ? "selected" : ""}>${esc(c)}</option>`).join("");

// Space + location combo pair used by many forms. ids: `${prefix}-space`, `${prefix}-loc`
function placeFields(prefix, space, location, labels) {
    const l = labels || {};
    return `<div class="field"><label for="${prefix}-space">${l.space || "Item space"}</label>
            <input type="text" id="${prefix}-space" data-combo="space" autocomplete="off" value="${esc(space || "")}" placeholder="${l.ph || "Type or select a space"}"></div>
        <div class="field"><label for="${prefix}-loc">${l.location || "Item location"}</label>
            <input type="text" id="${prefix}-loc" data-combo="location" data-combo-space="${prefix}-space" autocomplete="off" value="${esc(location || "")}" placeholder="${l.ph || "Type or select a location"}"></div>`;
}

// =====================================================================
// WRITES: every change = one atomic commit (doc changes + audit log) + Sheets backup
// =====================================================================
function cacheLookup(col, id) {
    const src = { inventory, maintenance: tickets, loans, shows, discrepancies, audits }[col];
    return src ? src.find(x => x.id === id) || null : null;
}

// Log History keeps only what answers "who did what to our equipment or accounts".
// In-between steps, and things already recorded elsewhere (crew bookings live in the roster / Shows Sheets),
// are not logged. Anything not listed here is logged.
const LOG_SKIP_BOOKINGS = ["Soft booked", "Booking confirmed", "Booking cleared", "Soft booking withdrawn", "Removed from show",
    "Availability reminder sent", "Show created", "Show deleted", "Show details changed", "Maintenance call created", "Maintenance call deleted",
    "Show repeated", "Maintenance call repeated"];
const LOG_SKIP = new Set([...LOG_SKIP_BOOKINGS,
    "Loan requested", "Loan request cancelled", "Loan return started", "Discrepancy reported", "Check round started",
    "Password changed", "Branding updated", "Venue added", "Venue removed", "Venue colour changed", "Condition added", "Condition changed", "Condition removed",
    "Inventory bundles built", "Inventory bundles rebuilt", "Booking emails turned on", "Booking emails turned off",
    // v5.11 (MY's pick): asset detail edits (only condition / location changes are logged), show lists, crew ticks, templates, finished rounds
    "Asset updated", "Show signed out", "Show signed in", "Show gear added", "Crew roles changed", "Role template changed", "Auto sign-out changed", "Check round finished"]);
const logWanted = action => !LOG_SKIP.has(String(action || ""));
// (a read step has no col, so it always stays; log lines are plain "set" ops in the list, never built inside a read step)
const keepUsefulLogs = ops => ops.filter(o => o.col !== "logs" || o.op !== "set" || logWanted(o.data && o.data.action));

// v6.5: field changes the database works out from what is stored when the save lands (bundles.js), for bookings.
// H11b: an older bundles.js from the browser's cache has none: then any attempt to make one is refused plainly.
var CORE_KNOWS_FV = true;
const Fv = (typeof Bundles !== "undefined" && Bundles.Fv) || (() => {
    const no = () => { throw new Error("The app is updating on this device. Reload the page and try again."); };
    return { add: no, union: no, remove: no, ready: () => false, is: () => false };
})();

// v6.5: a save with a read step has to reach the database (other saves wait on the device until it is back).
const NO_CONNECTION = "No connection, so nothing was saved. Check your signal and try again. What you typed is still here.";
// the save was sent, but no answer came back, and the database can't be asked now either.
const UNSURE = "The connection was lost before the answer came, so it is not known yet if this was saved. Keep this open and press the button again when you have signal: the app checks first and never saves it twice.";
const plainlyOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

// opts.onProgress(doneAssets, totalAssets): called after each saved chunk of a big inventory save (imports).
//   Without it, a save that needs several parts shows "Saving… 8 of 24 assets done" (B6).
// opts.resume: a name for the button (e.g. "loan-approve:<id>"). If the last save under that name stopped part-way,
//   pressing it again sends exactly what was left (B6), so nothing is saved or logged twice. Kept in this tab's memory
//   only, and dropped at sign-out; after a reload the workflow itself sees what is done (H1, fault reports).
// A save that stops part-way throws an error with .partial; friendlyError() says what was saved.
// An op may be a read step (store.js); it needs this load's store.js to know it, or the rest would be saved without it (H11b).
// With the device plainly offline every save is refused at once and what was typed stays on screen (v7.3, B24): before, some saves
// waited unseen on the device and were lost when the app was closed.
// opts.fullBackup (big imports by an Admin): the assets go to the backup Sheet by one Full backup at the end instead of a
// row each. Removed assets (Replace all) still go row by row, because that is what writes the Deleted Inventory tab.
const notAssetRow = i => i.kind !== "asset" || i.op === "delete";
const unfinishedSaves = new Map();
// a save whose answer got lost is remembered (this tab, until the next sign-in). The same save pressed again is looked up in the
// database first: there already = done, not there = saved now. If the form was changed in between, the person is told instead.
const unsureSaves = new Map();       // what was sent (sameSave) -> { probes }
// A save worked out inside the database (a tick, a status) can't be told from another one by what it reads: without a form it is only
// remembered when it says itself what it is (once). Doing those again changes nothing anyway: they set, they don't add.
const sameSave = (ops, form) => !form && ops.some(o => o.op === "read" && !o.key) ? "" : JSON.stringify([form ? [...form.querySelectorAll("input,select,textarea")].map(x => /^(checkbox|radio)$/.test(x.type) ? x.checked : x.value) : 0,
    ops.map(o => o.col === "logs" ? [o.data.action, o.data.assetId, o.data.assetLabel, o.data.note, form ? 0 : o.data.changes]
        : o.op === "read" ? [o.key || 0, o.reads] : [o.op, o.col, o.op === "set" ? 0 : o.id, form || !o.data ? 0 : o.data])], (k, v) => ["at", "updatedAt", "createdAt", "requestedAt", "startedAt"].includes(k) || (typeof v === "string" && Bundles.isFresh(v)) ? 0 : v);
async function commitOps(ops, opts) {
    const done = showSaving(), form = busyForm && busyForm.form;
    if (form) form.dataset.tried = "1";
    try {
        const key = sameSave(ops, form), before = (key && unsureSaves.get(key)) || (form && form._unsure);
        if (before && !(opts && opts.onProgress)) {
            const r = await store.arrived(before.probes);
            if (r === "offline") throw Object.assign(new Error(UNSURE), { code: "unavailable", unsure: before });
            const same = unsureSaves.has(key);
            const again = !!(form && form._unsure);
            unsureSaves.delete(before.key); if (form) delete form._unsure;
            // Typed again in a form opened later: nobody can know whether that is the same thing or one more. The person decides.
            if (r === true && opts && opts.resume) unfinishedSaves.delete(opts.resume);      // its last part is there: nothing is left to send
            if (r === true && same && form && !again) throw new Error("This was already saved: your earlier try, whose answer got lost, went through. Close this if that is all. To add the same once more, press the button again.");
            if (r === true && same) return { built: [], arrived: true };
            if (r === true) throw new Error("Your first try was saved after all, as you typed it then. Close this and look at it, then make your change there.");
            if (r === null) throw new Error("It can't be told if your first try was saved, because someone changed the same record since. Look at it first. If yours is missing, press the button again and it is saved now.");
        }
        try {
            const out = await sendOps(ops, opts), here = new Set(ops.map(o => `${o.col}/${o.id}`));
            // The same record was saved again since: an earlier try without an answer says nothing any more (Publish, Hide, Publish: the last one is a new save).
            // (One that made or removed a record can still be looked up by that record: it is kept, or the same report typed again would be doubled.)
            unsureSaves.forEach((u, k) => { if (!u.probes.some(p => p.made || p.gone) && u.probes.some(p => here.has(`${p.col}/${p.id}`))) unsureSaves.delete(k); });
            return out;
        } catch (err) {
            if (err && err.unsure && !err.partial && err.unsure.of === 1) { err.unsure.key = key; if (key) unsureSaves.set(key, err.unsure); if (form) form._unsure = err.unsure; }
            throw err;
        }
    } finally { done(); }
}
// Saves on their way: closing the page now would lose their row in the backup Sheet, so those are queued at once (the script reads the
// records from the database itself, so a row too many does no harm).
const onTheWay = new Set();
if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("pagehide", () => { const all = [...onTheWay].flat(); if (all.length) Backup.push(all); });
async function sendOps(ops, opts) {
    opts = opts || {};
    let left = opts.resume && unfinishedSaves.get(opts.resume);
    if (left && left.unsure) {           // the part that got no answer last time: is it there?
        const u = left.unsure, r = await store.arrived(u.probes);
        if (r === "offline") throw Object.assign(new Error(UNSURE), { code: "unavailable", unsure: u });
        if (r === null) { delete left.unsure; throw new Error("It can't be told if the last part was saved, because someone changed the same record since. Look at these assets first. If the change is missing, press the button again."); }
        left = r === true ? left.slice(u.n) : left.slice();
        unfinishedSaves.set(opts.resume, left);
        if (!left.length) { unfinishedSaves.delete(opts.resume); return { built: [], arrived: true }; }
    }
    if (left) unfinishedSaves.delete(opts.resume);
    ops = left || keepUsefulLogs(ops);
    if (!ops.length) return;
    if (store.mode === "cloud" && plainlyOffline()) { if (left) unfinishedSaves.set(opts.resume, left); throw Object.assign(new Error(NO_CONNECTION), { code: "unavailable" }); }
    for (const m of uniq(ops.filter(o => o.book).map(o => o.book))) await booksChecked(m);      // not from a list the database has not confirmed yet
    if (ops.some(o => o.book || o.sched)) await Release.guard();   // v7.3: no booking, and no new, repeated or deleted show, while booking is paused or the rules or the Shows script belong to another version
    if (ops.some(o => o.book)) ops = await Hidden.split(ops);   // v7.3: bookings of a hidden month go to their own place (availability.js)
    const keep = () => { if (left) unfinishedSaves.set(opts.resume, left); };
    if (ops.some(o => o.op === "read") && !Fv.ready()) { keep(); throw new Error("The app is updating on this device. Reload the page and try again."); }
    const items = ops.map(o => o.make ? [] : Backup.fromOps([o])); // (an asset worked out inside the save is sent as it was written, below)
    // built before the snapshot listener replaces the cache
    const progress = opts.onProgress || ((done, total, part, parts) => { if (parts > 1 && part < parts) toast(`Saving… ${done} of ${total} assets done`); });
    let res;
    if (opts.fullBackup) Backup.snapshotDue(true);   // should the app be closed part-way, the next opening asks for it
    await Release.stampReady(ops);
    const mine = opts.fullBackup ? [] : items.flat();
    onTheWay.add(mine);
    try {
        try { res = await store.commit(ops, { ...opts, onProgress: progress }); }
        catch (err) { if (err && !err.partial && await Release.stampRefused(err)) res = await store.commit(ops, { ...opts, onProgress: progress }); else throw err; }
    }
    catch (err) {
        if (err && err.partial) {
            const saved = new Set(err.partial.saved);
            const reached = [...items.filter((x, i) => saved.has(ops[i])).flat(), ...Backup.fromOps(err.made || [])];   // what did reach the database
            if (opts.fullBackup) { Backup.push(reached.filter(notAssetRow)); Backup.snapshot(); }
            else Backup.push(reached);
            if (opts.resume) unfinishedSaves.set(opts.resume, Object.assign(err.partial.rest.slice(), err.unsure ? { unsure: err.unsure } : {}));
            if (err.unsure && !opts.fullBackup) Backup.push([...mine, ...Backup.fromOps(err.unsure.built || [])]);
            err.partial.say = opts.resume ? "resume" : opts.onProgress ? "" : "count";   // imports say it their own way
        } else if (err && err.unsure) {        // it may be there: the Sheets are told (their scripts read the database before they write or email)
            if (opts.fullBackup) Backup.snapshot(); else Backup.push([...mine, ...Backup.fromOps(err.unsure.built || [])]);
            ops.filter(o => o.book || o.sched).forEach(o => { (o.notes || []).forEach(n => Roster.note(n)); });
            uniq(ops.map(o => o.book || (o.sched && o.data && o.data.month)).filter(Boolean)).forEach(m => Roster.push(m));
            keep();
        } else { if (opts.fullBackup) Backup.snapshotDue(false); keep(); }   // nothing of the rest went through: keep it for the next press
        throw err;
    } finally { onTheWay.delete(mine); }
    if (opts.fullBackup) { Backup.push(items.flat().filter(notAssetRow)); Backup.snapshot(); }
    else Backup.push(items.flat());
    if (res && res.built && res.built.length) Backup.push(Backup.fromOps(res.built));   // writes built inside the save (e.g. a show's sign-out crew)
}

function makeLog(action, asset, changes, note, extra) {
    const a = asset || {};
    return {
        op: "set", col: "logs", id: store.newId("logs"),
        data: {
            at: nowIso(), by: myEmail(), byName: myName(), byUid: authUser.uid,
            action, assetId: a.id || "", assetLabel: a.id ? assetLabel(a) : (a.label || ""), category: a.category || "",
            changes: changes || [], note: note || "", ticketId: "", ...(extra || {})
        }
    };
}

function diffFields(asset, patch) {
    return Object.keys(patch)
        .filter(k => dv(asset[k]).trim() !== dv(patch[k]).trim())
        .map(k => ({ field: k, from: dv(asset[k]), to: dv(patch[k]) }));
}

function classifyChange(changes) {
    const f = changes.map(c => c.field);
    if (f.includes("qty")) return "Quantity change";        // v7.3 (Codex 40): a stock movement, so it is kept in the history
    if (f.includes("condition") && f.some(x => LOCATION_KEYS.includes(x))) return "Condition + location change";
    if (f.includes("condition")) return "Condition change";
    if (f.every(x => LOCATION_KEYS.includes(x))) return "Location change";
    return "Asset updated";
}

const meta = () => ({ updatedAt: nowIso(), updatedBy: myEmail() });

// v7.3 (B6): saved only while the stored asset still holds, in the fields being changed, what this person was looking at (seen =
// the asset as it was when they opened it). If someone changed the same field meanwhile, they are asked. No extra reads.
async function updateAsset(id, patch, note, seen, force, guard) {
    const it = assetById(id);
    if (!it) return false;
    const blocked = Object.keys(patch).filter(k => !canEditCell(it, k));
    if (blocked.length) { toast(`You don't have permission to edit ${blocked.map(k => FIELD_LABEL[k] || k).join(", ")}`, "err"); return false; }
    const changes = diffFields(it, patch);
    if (!changes.length) return true;
    const clean = Object.fromEntries(changes.map(c => [c.field, c.field === "remarks" && !dv(patch.remarks) ? "-" : patch[c.field]]));
    if (clean.software !== undefined) clean.softwareAt = nowIso();   // v5.23: "version updated" date; not part of the change log line
    if (clean.ips !== undefined) clean.ipsAt = nowIso();
    if (clean.condition !== undefined && isAdmin() && (it.faultStatus || it.condBefore)) { clean.faultStatus = ""; clean.condBefore = ""; }
    const was = seen || it, fields = changes.map(c => c.field);
    const clash = cur => fields.filter(k => dv(cur[k]).trim() !== dv(was[k]).trim() && dv(cur[k]).trim() !== dv(clean[k]).trim());
    let theirs = null;
    try {
        await commitOps([
            { op: "update", col: "inventory", id, data: { ...clean, ...meta() }, make: cur => {
                if (guard) guard(cur);          // (throws: nothing is saved)
                const c = force ? [] : clash(cur);
                if (c.length) { theirs = { cur, c }; throw Object.assign(new Error("Changed by someone else."), { code: "changed-meanwhile" }); }
                if (typeof qtyFits === "function") qtyFits(cur, clean.qty);
                return { ...clean, ...meta() };
            } },
            makeLog(classifyChange(changes), it, changes, note)
        ]);
        toast(changes.length === 1 ? `${FIELD_LABEL[changes[0].field]} updated` : "Asset updated");
        return true;
    } catch (err) {
        if (theirs) {
            const show = v => dv(v).trim() || "(blank)";
            const ok = await uiConfirm({ title: `${assetLabel(it)} was changed by someone else`, confirmText: "Save mine", cancelText: "Keep theirs",
                message: `${theirs.c.map(k => `${FIELD_LABEL[k] || k}: they saved ${show(theirs.cur[k])}, you entered ${show(clean[k])}`).join("\n")}\n\nNothing is saved yet.` });
            if (ok) return updateAsset(id, patch, note, seen, true, guard);
            requestRender(true);
            return false;
        }
        console.error(err);
        toast(friendlyError(err), "err");
        requestRender(true); // put the stored value back in the cell
        return false;
    }
}

// Workflow writes (maintenance / loans / discrepancies) may move an asset even when the person has no
// column edit rights. They're limited to these fields and tagged with the workflow doc, which
// firestore.rules checks exists in the same commit.
// faultStatus ("pending" = reported, waiting for a Co-Admin; "confirmed") and condBefore (the condition to go back to if the report is rejected)
// are kept by the fault workflow only; they aren't shown as columns.
// v5.13: general (bulk) assets keep how many units are faulty (faultyQty) and how many of those still await a Co-Admin (faultPendingQty);
// their condition stays as it is, so the rest of the line remains available.
const WF_FIELDS = ["condition", "qty", "itemSpace", "itemLocation", "serialNo", "remarks", "faultStatus", "condBefore", "faultyQty", "faultPendingQty", "loanQty", "loanOut"];
const faultyUnits = a => isGeneral(a) ? Math.min(units(a), Math.max(0, parseInt(a.faultyQty, 10) || 0)) : 0;
const pendingUnits = a => isGeneral(a) ? Math.min(faultyUnits(a), Math.max(0, parseInt(a.faultPendingQty, 10) || 0)) : 0;
// v7.3 (B29): general assets are lent by the piece. loanOut = { loan id: pieces out on it }, loanQty = all of them together; the line
// itself stays as it is and several loans can share it. Detailed assets still go On Loan one unit at a time.
const loanedUnits = a => isGeneral(a) ? Math.min(units(a), Math.max(0, parseInt(a.loanQty, 10) || 0)) : 0;
const usableUnits = a => Math.max(0, units(a) - faultyUnits(a) - loanedUnits(a));
const faultNote = a => a && a.condition === "Faulty" ? (a.faultStatus === "pending" ? "pending" : a.faultStatus === "confirmed" ? "confirmed" : "") : "";
// live (v7.3, R3) = (stored asset, the fields to change) => the fields to write, or null to leave it alone; worked out inside the save.
const rawN = v => Math.max(0, parseInt(v, 10) || 0);
function wfAssetOps(asset, patch, col, ref, step, live) {
    if (!asset) return { ops: [], changes: [] };
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => WF_FIELDS.includes(k)));
    // Any other step that changes the condition (a loan, a repair, a check) ends the fault flag.
    if (clean.condition !== undefined && clean.condition !== asset.condition && clean.faultStatus === undefined && (asset.faultStatus || asset.condBefore)) { clean.faultStatus = ""; clean.condBefore = ""; }
    const QUIET = ["faultStatus", "condBefore", "faultyQty", "faultPendingQty", "loanQty", "loanOut"];
    const changes = diffFields(asset, clean).filter(c => !QUIET.includes(c.field));
    const data = Object.fromEntries(changes.map(c => [c.field, c.field === "remarks" && !c.to ? "-" : clean[c.field]]));
    ["faultStatus", "condBefore"].forEach(k => { if (clean[k] !== undefined && dv(asset[k]).trim() !== dv(clean[k]).trim()) data[k] = clean[k]; });
    ["faultyQty", "faultPendingQty"].forEach(k => { if (clean[k] !== undefined && (parseInt(asset[k], 10) || 0) !== clean[k]) data[k] = clean[k]; });
    const stamp = { wfCol: col, wfRef: ref, wfStep: `${step}:${Date.now()}`, ...meta() };
    const op = { op: "update", col: "inventory", id: asset.id, data: { ...data, ...stamp } };
    if (live) op.make = cur => { const d = live(cur, { ...data }); return d ? { ...d, ...stamp } : null; };
    return { changes, ops: [op] };
}
// Pieces of a general asset that are out on one loan: "this loan now has n of them", worked out inside the save on the stored asset,
// so pressing twice, or a save that stopped half way, never counts them twice. lost = pieces that won't come back (off the total).
const loanPieces = (loanId, n, lost) => cur => {
    const out = { ...(cur.loanOut || {}) }, had = rawN(out[loanId]), free = usableUnits(cur);
    if (n === had) return null;
    if (n > had && n - had > free) throw new Error(`${assetLabel(cur)}: only ${plural(free, "piece")} left to lend, someone was a moment faster. Nothing was saved.`);
    if (n > 0) out[loanId] = n; else delete out[loanId];
    return { loanOut: out, loanQty: Object.values(out).reduce((s, x) => s + rawN(x), 0), ...(lost ? { qty: Math.max(0, units(cur) - lost) } : {}) };
};
const histEntry = (stage, note) => ({ stage, at: nowIso(), by: myEmail(), note: note || "" });

// =====================================================================
// COMBO-BOX SOURCES
// =====================================================================
const countBy = (arr, fn) => arr.reduce((m, x) => { const k = fn(x); if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
const plural = (n, w) => `${n} ${n === 1 ? w : w === "person" ? "people" : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + "ies" : /(s|x|ch|sh)$/.test(w) ? w + "es" : w + "s"}`;

function spaceFor(inp) {
    if (inp.dataset.comboSpace) { const el = $(inp.dataset.comboSpace); return el ? el.value.trim() : ""; }
    if (inp.dataset.id) { const a = assetById(inp.dataset.id); return a ? dv(a.itemSpace) : ""; }
    return "";
}

// v6.8 (F4, Y3): each stock-built list is reused until the stock list, the person (their profile) or the other values it
// reads change, instead of being rebuilt from every asset at each opening and each letter typed.
const stockStamp = () => Combo.ver(inventory) + "|" + Combo.ver(profile);
const inputVal = id => { const el = id && $(id); return el ? el.value.trim().toLowerCase() : ""; };
function registerComboSources() {
    Combo.register("category", () => {
        const c = countBy(inventory, a => a.category);
        return uniq([...Object.keys(c), ...DEFAULT_CATEGORIES]).sort().map(v => ({ value: v, sub: c[v] ? plural(c[v], "asset") : "" }));
    }, { stamp: stockStamp });
    Combo.register("brand", () => {
        const c = countBy(inventory, a => a.brand);
        return Object.keys(c).sort().map(v => ({ value: v, sub: plural(c[v], "asset") }));
    }, { stamp: stockStamp });
    Combo.register("model", inp => {
        const brandEl = inp.dataset.comboBrand && $(inp.dataset.comboBrand);
        const brand = brandEl ? brandEl.value.trim().toLowerCase() : "";
        const models = {};
        inventory.forEach(a => { if (a.model) { const k = a.model; models[k] = models[k] || { n: 0, brand: a.brand, desc: a.description }; models[k].n += units(a); } });
        const all = Object.entries(models).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
        const mine = brand ? all.filter(([, m]) => lc(m.brand) === brand) : [];
        const rest = brand ? all.filter(([, m]) => lc(m.brand) !== brand) : all;
        const opt = (g) => ([k, m]) => ({ value: k, sub: `${m.brand || ""} · ${plural(m.n, "unit")}`, group: g });
        return [...(mine.length ? mine.map(opt(`${brandEl.value.trim()} models`)) : []), ...rest.map(opt(mine.length ? "Other models" : ""))];
    }, { stamp: inp => stockStamp() + "|" + (inp.dataset.comboBrand && $(inp.dataset.comboBrand) ? $(inp.dataset.comboBrand).value.trim() : "") });
    Combo.register("space", () => {
        const c = countBy(inventory, a => dv(a.itemSpace));
        return Object.keys(c).sort().map(v => ({ value: v, sub: plural(c[v], "item") }));
    }, { stamp: stockStamp });
    Combo.register("location", inp => {
        const space = spaceFor(inp).toLowerCase();
        const locs = {};
        inventory.forEach(a => {
            const l = dv(a.itemLocation); if (!l) return;
            const k = l; locs[k] = locs[k] || { n: 0, spaces: new Set() }; locs[k].n++; locs[k].spaces.add(dv(a.itemSpace));
        });
        const all = Object.entries(locs).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
        const inSpace = space ? all.filter(([, v]) => [...v.spaces].some(s => s.toLowerCase() === space)) : [];
        const other = space ? all.filter(([, v]) => ![...v.spaces].some(s => s.toLowerCase() === space)) : all;
        const label = spaceFor(inp);
        return [
            ...inSpace.map(([k, v]) => ({ value: k, sub: plural(v.n, "item"), group: `In ${label}` })),
            ...other.map(([k, v]) => ({ value: k, sub: [...v.spaces].filter(Boolean).join(", "), group: inSpace.length ? "Other locations" : "" }))
        ];
    }, { stamp: inp => stockStamp() + "|" + spaceFor(inp) });
    // v5.19: drawers already named. Ones in the same space + location come first, then drawers in other racks.
    Combo.register("drawer", inp => {
        const val = id => { const el = id && $(id); return el ? lc(el.value).trim() : ""; };
        const sp = val(inp.dataset.comboSpace), lo = val(inp.dataset.comboLoc);
        const here = new Map(), other = new Map();
        inventory.forEach(a => {
            const d = dv(a.drawer).trim(); if (!d) return;
            const same = (!sp || lc(dv(a.itemSpace)) === sp) && (!lo || lc(dv(a.itemLocation)) === lo);
            const m = same ? here : other, k = same ? lc(d) : lc(d) + "|" + lc(dv(a.itemLocation));
            const e = m.get(k) || { name: d, n: 0, loc: dv(a.itemLocation) }; e.n++; m.set(k, e);
        });
        const byName = (x, y) => x.name.localeCompare(y.name, undefined, { numeric: true });
        return [
            ...[...here.values()].sort(byName).map(e => ({ value: e.name, sub: plural(e.n, "item"), group: lo ? "In this rack" : "" })),
            ...[...other.values()].sort(byName).map(e => ({ value: e.name, sub: [e.loc, plural(e.n, "item")].filter(Boolean).join(" · "), group: here.size ? "Other racks" : "" }))
        ];
    }, { stamp: inp => stockStamp() + "|" + inputVal(inp.dataset.comboSpace) + "|" + inputVal(inp.dataset.comboLoc) });
    Combo.register("borrower", () => uniq([...loans.map(l => l.borrowerName), ...loans.map(l => l.requestedByName), ...users.filter(u => u.status === "active").map(u => u.displayName)]).sort());
    Combo.register("vendor", () => uniq([...tickets.map(t => t.vendor),
        ...logs.map(l => (String(l.note || "").match(/Vendor: ([^·]+)/) || [])[1]).map(v => v && v.trim())]).sort());
    // Equipment names only - no asset numbers or serials (used by loans and show sign-out)
    Combo.register("equipment", () => equipmentList().map(e => ({
        value: e.name, sub: [e.description, e.loanable ? `${e.available} available` : null].filter(Boolean).join(" · "),
        search: `${e.category} ${e.model} ${e.brand}`, data: e
    })), { stamp: () => stockStamp() + "|" + Combo.ver(loans) + "|" + RETIRED.join() });   // Y5: the retired set too
    // Exact units for loan fulfilment (strict)
    Combo.register("loanAsset", inp => {
        const [brand, model] = (inp.dataset.model || "|").split("|");
        const taken = new Set(Array.from(document.querySelectorAll("input[data-combo='loanAsset']"))
            .filter(x => x !== inp && x.dataset.assetId).map(x => x.dataset.assetId));
        const busy = unitsOut();
        const opt = (a, group) => ({
            value: assetLabel(a), group, data: a, disabled: (taken.has(a.id) && !isGeneral(a)) || (usableUnits(a) < 1 && !aside(a)),
            sub: [isGeneral(a) && (usableUnits(a) < units(a) ? `Bulk, ${usableUnits(a)} of ${units(a)} free` : `Bulk ×${a.qty}`), a.assetNo && `Asset ${a.assetNo}`, a.serialNo && `S/N ${a.serialNo}`, [dv(a.itemSpace), dv(a.itemLocation)].filter(Boolean).join(" / ")].filter(Boolean).join(" · ") + (taken.has(a.id) ? " · picked" : ""),
            search: `${a.assetNo} ${a.serialNo} ${a.code} ${a.brand} ${a.model}`
        });
        // H1: or already set aside for this loan by an approval that stopped part-way (loans.js; absent in an older cached copy)
        const aside = a => typeof setAsideFor === "function" && setAsideFor(a, inp.dataset.loan);
        const avail = inventory.filter(a => (a.condition === "Available" && !busy.has(a.id)) || aside(a));
        const same = avail.filter(a => lc(a.model) === lc(model) && (!brand || lc(a.brand) === lc(brand)));
        const others = avail.filter(a => !same.includes(a));
        return [...same.map(a => opt(a, `Available ${model || "units"}`)), ...others.map(a => opt(a, same.length ? "Other available units" : "Available units"))];
    }, { stamp: inp => stockStamp() + "|" + Combo.ver(loans) + "|" + (inp.dataset.model || "")
        + "|" + Array.from(document.querySelectorAll("input[data-combo='loanAsset']")).filter(x => x !== inp && x.dataset.assetId).map(x => x.dataset.assetId).sort().join(",") });
}

// Units out on an open loan. A general asset lent by the piece is not among them: what is left of it can still be lent.
const unitsOut = () => new Set(loans.filter(l => OPEN_LOAN.includes(l.status)).flatMap(l => (l.assigned || []).filter(u => !u.lent && !u.back).map(u => u.assetId)));

// Distinct equipment by brand + model, with how many units are free to lend.
function equipmentList() {
    const busy = unitsOut();
    const map = {};
    inventory.forEach(a => {
        if (RETIRED.includes(a.condition)) return;
        const name = equipName(a);
        if (!name) return;
        const e = map[name] || (map[name] = { name, brand: a.brand || "", model: a.model || "", category: a.category || "", description: a.description || "", total: 0, available: 0, loanable: true });
        e.total += units(a);
        if (a.condition === "Available" && !busy.has(a.id)) e.available += usableUnits(a);      // Codex 14, B29: faulty pieces and pieces on loan can't be promised
    });
    return Object.values(map).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
