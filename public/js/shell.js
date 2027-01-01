// =====================================================================
// Shell: sign-in flow, routing, live data subscriptions, branding, badges, boot.
// Loaded last, after every module has defined its render functions.
// =====================================================================

// =====================================================================
// v6.8 (H11c, Y4): START-UP THAT FAILS. Right after an upload a file can be missing or still the old one. If start-up
// fails (one of the app's files is missing, or an error from the app's own files before a usable screen is up), say
// "The app is updating" with a Reload button instead of "Loading" for ever. Set up first, so an error further down this
// file is caught too. Once the sign-in screen is up, errors are left as they are (a stray error must not hide it); a
// sign-in that has never drawn a page watches again, so a mix-up that only shows after signing in is still caught. A lost
// connection is not a mix-up. It never reloads by itself.
// =====================================================================
const StartWatch = (() => {
    let started = false, everStarted = false, shown = false;
    const ours = s => !!s && String(s).indexOf(location.origin) >= 0 && /\/(js|vendor)\//.test(String(s));
    const bad = e => !!e && (e instanceof ReferenceError || e instanceof TypeError || e instanceof SyntaxError)
        && !/failed to fetch|load failed|networkerror|network/i.test(String(e.message || ""));
    function show() {
        if (started || shown) return;
        const el = document.getElementById("loading-screen");
        if (!el) return;
        shown = true;
        ["login", "gate", "pwchange", "app"].forEach(n => { const x = document.getElementById(n + "-screen"); if (x) x.classList.add("hidden"); });
        el.classList.remove("hidden");
        el.innerHTML = `<div class="auth-card gate-card" id="update-card"><h2>The app is updating</h2><p class="muted">A new version was just uploaded. Reload to finish.</p>
            <button type="button" class="btn btn-primary btn-block" id="update-reload">Reload</button></div>`;
        document.getElementById("update-reload").addEventListener("click", () => location.reload());
    }
    window.addEventListener("error", e => { if (bad(e.error) && (ours(e.filename) || ours(e.error.stack))) show(); });
    window.addEventListener("unhandledrejection", e => { if (bad(e.reason) && ours(e.reason.stack)) show(); });
    // One long-standing name from each of the app's files (not the PDF tools or config): one missing = that file did not load.
    const NEEDED = { "version.js": () => typeof APP_VERSION, "perms.js": () => typeof effectivePerm, "bundles.js": () => typeof Bundles,
        "people.js": () => typeof People, "store.js": () => typeof createStore, "backup.js": () => typeof Backup, "combo.js": () => typeof Combo,
        "core.js": () => typeof can, "inventory.js": () => typeof renderCatalogue, "rack.js": () => typeof renderRack, "net.js": () => typeof renderIp,
        "guides.js": () => typeof renderGuides, "sheetimport.js": () => typeof openSheetImport, "maintenance.js": () => typeof renderMaintenance,
        "loans.js": () => typeof renderLoans, "shows.js": () => typeof renderShows, "availability.js": () => typeof renderAvailability,
        "jobs.js": () => typeof jobDay, "events.js": () => typeof renderEvents, "today.js": () => typeof renderToday, "logs.js": () => typeof renderLogs,
        "admin.js": () => typeof renderUsers, "release.js": () => typeof Release };
    const missing = () => Object.keys(NEEDED).filter(f => { try { return NEEDED[f]() === "undefined"; } catch (e) { return true; } });
    if (missing().length) show();
    return {
        started(full) { started = true; if (full) everStarted = true; },     // a usable screen is up (full: a page was drawn)
        starting() { if (!everStarted && !shown) started = false; },        // a sign-in on a tab that never drew a page
        missing, show, shown: () => shown
    };
})();

let dataUnsubs = [];
let profileUnsub = null;
let appRunning = false;
let permKey = "";
let pendingRender = false;
let authTab = "signin";
let verifySynced = false;

const VIEWS = {
    today: { always: true, render: renderToday },
    catalogue: { tab: "catalogue", render: renderCatalogue },
    rack: { tab: "rack", render: renderRack },
    check: { tab: "check", render: renderCheck },
    ip: { tab: "net", render: renderIp },
    sw: { tab: "net", render: renderSoftware },
    guides: { tab: "guides", render: renderGuides },
    guidesmanage: { admin: true, also: () => gdCanManage(), render: renderGuidesManage },
    maintenance: { tab: "maintenance", render: renderMaintenance },
    loans: { tab: "loans", render: renderLoans },
    shows: { tab: "shows", render: renderShows },
    availability: { tab: "avail", render: renderAvailability },
    logs: { tab: "logs", render: renderLogs },
    // Admin pages; Co-Admins given an Admin tool see just that part (v5.4).
    users: { admin: true, also: () => coTool("resetPw") || peopleEditor(), render: renderUsers },
    branding: { admin: true, also: () => settingsParts().length > 0, render: renderBranding },
    events: { tab: "events", render: renderEvents }
};
const canOpenView = v => { const d = VIEWS[v]; return !!d && (d.placeholder || d.always ? true : d.admin ? isAdmin() || !!(d.also && d.also()) : tabOn(d.tab)); };
const firstView = () => Object.keys(VIEWS).find(v => !VIEWS[v].placeholder && canOpenView(v)) || "events";

// =====================================================================
// AUTH
// =====================================================================
function showScreen(name) {
    if (StartWatch.shown()) return;     // v6.8 (H11c): the "app is updating" notice stays until Reload
    ["login", "gate", "pwchange", "loading", "app"].forEach(s => $(`${s}-screen`).classList.toggle("hidden", s !== name));
    // v6.8 (H11c): a screen someone can use is up; the loading screen of a sign-in watches start-up again
    if (["login", "gate", "pwchange"].includes(name)) StartWatch.started();
    if (name === "loading") StartWatch.starting();
}

function setAuthTab(tab) {
    authTab = tab;
    document.querySelectorAll(".seg-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
    document.querySelectorAll(".signup-only").forEach(el => el.classList.toggle("hidden", tab !== "signup"));
    document.querySelectorAll(".signin-only").forEach(el => el.classList.toggle("hidden", tab !== "signin"));
    $("auth-submit").textContent = tab === "signup" ? "Create account" : "Sign in";
    $("auth-email-label").textContent = tab === "signup" ? "Email address *" : "Email or username";
    $("auth-password").placeholder = tab === "signup" ? "At least 8 characters" : "••••••••";
    $("auth-email").placeholder = tab === "signup" ? "name@company.com" : "name@company.com or username";
    $("auth-password").autocomplete = tab === "signup" ? "new-password" : "current-password";
    authMsg("", "");
}

function authMsg(err, info) {
    $("auth-error").textContent = err || "";
    $("auth-error").classList.toggle("hidden", !err);
    $("auth-info").textContent = info || "";
    $("auth-info").classList.toggle("hidden", !info);
}

const fullTimeSignup = () => !!($("auth-fulltime") && $("auth-fulltime").checked);
function syncFullTimeTick() {
    const on = fullTimeSignup(), box = $("auth-casual");
    if (on) box.value = "";
    box.disabled = on;
    box.placeholder = on ? "Not needed for full-time staff" : "Your casual staff ID";
    const lab = document.querySelector("label[for=auth-casual]");
    if (lab) lab.textContent = on ? "Casual ID" : "Casual ID *";
}

async function handleAuthSubmit(e) {
    e.preventDefault();
    const typed = $("auth-email").value.trim();
    const pw = $("auth-password").value;
    if (authTab === "signup") {
        // Every sign-up field is compulsory; check them top to bottom so the first gap is named.
        const name = $("auth-name").value.trim();
        if (!name) return authMsg("Enter your full name.");
        if (!fullTimeSignup() && !normCasualId($("auth-casual").value)) return authMsg("Enter your Casual ID, or tick \"I'm full-time staff\".");
        if (!typed) return authMsg("Enter your email address.");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) return authMsg(typed.includes("@") ? "That email address doesn't look right." : "Use your email address to create an account.");
        if (!pw) return authMsg("Choose a password.");
        if (pw.length < 8) return authMsg("Password must be at least 8 characters.");
        if (!$("auth-password2").value) return authMsg("Type the password again to confirm it.");
    }
    if (!typed || !pw) return authMsg(authTab === "signup" ? "Enter your email and password." : "Enter your email (or username) and password.");
    if (authTab === "signup" && !typed.includes("@")) return authMsg("Use your email address to create an account.");
    if (authTab === "signup" && isUsernameEmail(typed)) return authMsg("That address is reserved. Use your own email address.");
    const email = loginToEmail(typed);
    const btn = $("auth-submit");
    btn.disabled = true;
    try {
        if (authTab === "signup") {
            // Full-time staff have no Casual ID: it's saved blank and shows as "Full-time".
            const casualId = fullTimeSignup() ? "" : normCasualId($("auth-casual").value);
            if (!casualId && !fullTimeSignup()) throw new Error("Enter your Casual ID.");
            if (casualId && !CASUAL_ID_RE.test(casualId)) throw new Error("Casual ID can only use letters, numbers, - and / (up to 30 characters).");
            if (pw !== $("auth-password2").value) throw new Error("Passwords don't match.");
            if (pw.length < 8) throw new Error("Password must be at least 8 characters.");
            await store.signUp(email, pw, $("auth-name").value.trim(), casualId);
        } else {
            await store.signIn(email, pw);
        }
        authMsg("", "");
    } catch (err) {
        authMsg(friendlyError(err));
    } finally {
        btn.disabled = false;
    }
}

async function handleForgot(e) {
    e.preventDefault();
    const email = $("auth-email").value.trim();
    if (!email) return authMsg("Type your email above first, then click “Forgot password?”.");
    if (!email.includes("@") || isUsernameEmail(email))
        return authMsg("", "Username accounts can't get reset emails. The host resets it from the backup Google Sheet (menu “Showbase admin”); anyone else, ask an Admin for a temporary password.");
    try { await store.resetPassword(email); authMsg("", "If that email has an account, a reset link is on its way."); }
    catch (err) { authMsg(friendlyError(err)); }
}

// v6.6: a booking saved a moment ago may still be waiting to go to the Shows Sheet (with its email). It is sent before
// signing out, waiting at most 2.5 s for the answer. What is still on its way then finishes by itself, and what could
// not be sent stays in this person's copy on the device for their next sign-in here (Roster in availability.js).
// v7.3 (S9): what stays on a device after someone signs out. On a shared computer only the stock copy: the people copies, older loans and
// shows, guide PDFs, what was typed in the search boxes, and phone alerts. On their own phone (ticked on the sign-in screen) the copies
// stay, so the next opening is quick. The same clean-up runs for Sign out, the automatic sign-out and a sign-out in another tab.
const OWN_KEY = "sb_own_device", LAST_KEY = "sb_last_uid";
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } };
const ownDevice = () => lsGet(OWN_KEY) === "1";
// The stock copy (gear only) stays for the same person's next sign-in, or every automatic sign-out would cost a full download of the
// stock. It goes when someone else signs in here.
async function wipeDevice(keepStock) {
    await Promise.all([gdWipe(), Bundles.wipe(!!store && store.mode === "cloud", keepStock)].map(p => Promise.resolve(p).catch(() => {})));
}
// Before the sign-out itself: alerts for this person stop coming to this phone (1 write, only if they were on).
async function leaveDevice() {
    if (ownDevice() || !authUser || !pushOn()) return;
    lsSet(pushKey(), null);
    try { await Promise.race([store.commitPlain([{ op: "merge", col: "prefs", id: authUser.uid, data: { pushToken: "", pushAt: nowIso() } }]), new Promise(r => setTimeout(r, 2500))]); } catch (e) { /* offline: the address goes stale */ }
}
async function doSignOut() {
    try { await Promise.race([Promise.all([flushTicks(), flushShowTicks(), Roster.flush(true)]), new Promise(r => setTimeout(r, 2500))]); } catch (e) { /* kept on the device */ }
    const n = ticksUnsaved();
    if (n && !(await uiConfirm({ title: "Sign out now?", confirmText: "Sign out anyway", cancelText: "Stay signed in", danger: true,
        message: `${plural(n, "tick")} on the check round ${n === 1 ? "is" : "are"} not saved yet (no signal). Signing out now loses ${n === 1 ? "it" : "them"}.` }))) return;
    Fav.clear(); VenueCards.clear(); Kits.forget(); idleForget(); await leaveDevice(); store.signOut();      // the clean-up follows in boot() › onAuth
}

// ---------- auto sign-out when idle (v5.4) ----------
// Last activity sits in localStorage, so every open tab shares it (busy in one tab = active in all).
// The Admin picks the time in Settings (settings/app idleMinutes: 0 = off, default 15).
const IDLE_KEY = "sb_last_active", IDLE_WARN_MS = 60 * 1000, IDLE_OPTIONS = [0, 10, 15, 30, 60];
let idleMem = Date.now(), idleWrote = 0, idleTick = null;
const idleMinutes = () => { const m = (settings.app || settings.brand || {}).idleMinutes; return m === 0 ? 0 : (+m > 0 ? +m : 15); };
function idleLast() {
    let v = 0;
    try { v = +localStorage.getItem(IDLE_KEY) || 0; } catch (e) { /* private mode */ }
    return Math.max(v, idleMem);
}
function markActive(force) {
    const now = Date.now();
    idleMem = now;
    if (force || now - idleWrote > 5000) { idleWrote = now; try { localStorage.setItem(IDLE_KEY, String(now)); } catch (e) { /* ignore */ } }
    if ($("idle-warn")) checkIdle();
}
function idleForget() { try { localStorage.removeItem(IDLE_KEY); } catch (e) { /* ignore */ } idleMem = Date.now(); }
function checkIdle() {
    const mins = idleMinutes();
    if (appRunning && accessEnded(profile)) return onProfile(profile);      // their last day ended while the app was open
    if (!appRunning || !mins || (typeof importRunning !== "undefined" && importRunning)) return idleWarn(0);
    let left = mins * 60000 - (Date.now() - idleLast());
    // R13: a form with typed text is not thrown away at the idle limit. It waits up to IDLE_TYPED_MS more, with the warning on screen
    // (Stay signed in keeps it); then the normal sign-out happens.
    if (left <= 0 && (formTyped($("dyn-modal")) || formTyped($("asset-modal")))) {
        if (!idleHoldUntil) idleHoldUntil = Date.now() + IDLE_TYPED_MS;
        if (Date.now() < idleHoldUntil) { left = idleHoldUntil - Date.now(); return idleWarn(left); }
    }
    idleHoldUntil = 0;
    if (left <= 0) return idleSignOut(mins);
    idleWarn(left <= IDLE_WARN_MS ? left : 0);
}
let idleHoldUntil = 0;
const IDLE_TYPED_MS = 10 * 60 * 1000;
function idleWarn(left) {
    let el = $("idle-warn");
    if (!left) { if (el) el.remove(); return; }
    if (!el) {
        el = document.createElement("div");
        el.id = "idle-warn"; el.className = "idle-warn"; el.setAttribute("role", "alert");
        el.innerHTML = `<span>No activity for a while. You'll be signed out in <b id="idle-left"></b>.</span><button type="button" class="btn btn-primary btn-sm" id="idle-stay">Stay signed in</button>`;
        document.body.appendChild(el);
        $("idle-stay").addEventListener("click", () => markActive(true));
    }
    $("idle-left").textContent = Math.ceil(left / 1000) + " s";
}
let idleLeaving = false;
async function idleSignOut(mins) {
    if (idleLeaving) return;
    idleLeaving = true; idleWarn(0); idleForget();
    // ticks still on their way are waited for (at most 5 s), or the sign-out would cut them off
    try { await Promise.race([Promise.all([flushTicks(), flushShowTicks()]), new Promise(r => setTimeout(r, 5000))]); } catch (e) { /* nothing more to do */ }
    idleLeaving = false;
    await leaveDevice();
    store.signOut();
    authMsg("", `You were signed out after ${mins} minutes with no activity, to keep your account safe. Sign in again to carry on.`);
}
// A tab left closed past the limit counts as idle too: checked once when the app opens.
function idleOnStart() {
    let v = 0;
    try { v = +localStorage.getItem(IDLE_KEY) || 0; } catch (e) { /* ignore */ }
    const mins = idleMinutes();
    if (mins && v && Date.now() - v > mins * 60000) { idleSignOut(mins); return false; }
    markActive(true);
    return true;
}
["mousemove", "mousedown", "keydown", "touchstart", "scroll", "wheel"].forEach(t => window.addEventListener(t, () => markActive(), { passive: true, capture: true }));
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkIdle(); });
idleTick = setInterval(checkIdle, 5000);

function teardown() {
    Upkeep.clear();
    stopData();
    Pack.close(); loanHandover = false; swComparing = false;
    if (profileUnsub) { profileUnsub(); profileUnsub = null; }
    profile = null; inventory = []; tickets = []; loans = []; liveLoans = []; oldLoans = []; oldLoansAt = 0; shows = []; showsOld = []; showsOldAt = 0; oldFrom = ""; showsOldFrom = ""; pendingRoles.clear(); availMine = []; softAlerts = []; bookingBannerShown = false; { const bb = document.getElementById("booking-bar"); if (bb) bb.remove(); } myPrefs = {}; reminders = []; askToastShown = false; availMonth = ""; availTab = "mine"; crewRoleMap = {}; myJobs = []; showOpen.clear(); stopAvailGrid(); stopMonthJobs(); settings.rosterLists = null; settings.availability = null; checks = {}; audits = []; discrepancies = []; logs = []; users = [];
    settings.roles = null; settings.venues = null; settings.conditions = null; netReset(); gdReset(); applyConditions(null); selectedRound = null;
    auditsLive = []; resetRoundHistory();   // R3 (rack.js): the finished rounds loaded for History are this person's
    Roster.reset();   // H4: the Shows Sheet queue in memory is this person's; their copy on the device waits for their next sign-in
    Release.reset();
    unfinishedSaves.clear(); unsureSaves.clear();   // B6 (v5.26 H4): the rest of a stopped save is this person's; it never carries over to the next sign-in
    Object.keys(viewScroll).forEach(k => delete viewScroll[k]);
    appRunning = false; permKey = ""; invLoaded = false; editMode = false; brandDraft = null;
    openDrawers.clear();
    closeModal(); closeImportModal(); closeDynModal();
    $("dialog-host").innerHTML = "";
    const ts = $("toast-stack"); if (ts) ts.innerHTML = "";
    $("auth-password").value = "";
    // what was searched for stays with this person
    document.querySelectorAll("#app-screen input[type=search], #app-screen input[type=text], #app-screen input[type=date]").forEach(el => { if (fixedFields.has(el)) el.value = el.defaultValue; });
    if (appUnsub) { try { appUnsub(); } catch (e) { /* ignore */ } appUnsub = null; }
    settings.app = null; publishedKey = "";
}

// ---------- Email verification ----------
const needsVerify = () => !!authUser && !authUser.emailVerified && !isUsernameEmail(authUser.email);
function showVerifyGate(p) {
    showGate("✉️", "Verify your email", `We sent a link to ${p.email}. Open it (check spam / junk too), then come back and press “I've clicked the link”.`, true);
    $("verify-demo").classList.toggle("hidden", store.mode !== "demo");
}
const gateMsg = (m, bad) => { const el = $("gate-msg"); el.textContent = m; el.className = bad ? "error-msg" : "info-msg"; };
async function checkVerified() {
    const btn = $("verify-check");
    btn.disabled = true;
    try {
        if (!(await store.refreshVerification())) return gateMsg("Not verified yet - open the link in the email first. It can take a minute to arrive.", true);
        authUser.emailVerified = true;
        // Record it on the profile so Admins can see it (the rules only allow this once the email really is verified).
        await store.commit([{ op: "update", col: "users", id: authUser.uid, data: { emailVerified: true, emailVerifiedAt: nowIso() } }]).catch(() => {});
        gateMsg("Email verified ✓");
        if (profile) onProfile(profile);
    } catch (err) { gateMsg(friendlyError(err), true); }
    finally { btn.disabled = false; }
}
async function resendVerification() {
    try { await store.sendVerification(); gateMsg("Sent again. It can take a minute - check spam / junk too."); }
    catch (err) { gateMsg(err && err.code === "auth/too-many-requests" ? "Too many emails sent. Wait a few minutes, then try again." : friendlyError(err), true); }
}

// ---------- Passwords: forced change after an Admin reset, and voluntary change ----------
const PW_MIN = 8;
function pwProblem(cur, next, again) {
    if (!cur) return "Enter your current password.";
    if (next.length < PW_MIN) return `New password must be at least ${PW_MIN} characters.`;
    if (next === cur) return "Choose a password different from the current one.";
    if (next !== again) return "The new passwords don't match.";
    return "";
}
const pwError = err => ["auth/wrong-password", "auth/invalid-credential", "auth/invalid-login-credentials"].includes(err && err.code)
    ? "That current password isn't right." : err && err.code === "auth/requires-recent-login" ? "Sign out, sign in again, then retry." : friendlyError(err);

async function changeMyPassword(cur, next, forced) {
    // A new password that was saved while the last step failed is not asked for again (also after closing the app).
    const key = "sb_pwset_" + authUser.uid, was = () => { try { return localStorage.getItem(key) === "1"; } catch (e) { return false; } };
    if (!forced || !was()) await store.changePassword(cur, next);
    if (forced) {
        try { localStorage.setItem(key, "1"); } catch (e) { /* storage blocked */ }
        try { await store.passwordChanged(); }
        catch (err) { if (/own password first/i.test(String(err && err.message))) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } } throw err; }
        try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
    }
    if (!forced) await commitOps([makeLog("Password changed", { label: myEmail() }, [], "Changed by the user")]).catch(() => {});
}

function showPwChange() {
    const f = $("pwc-form");
    f.reset();
    $("pwc-error").classList.add("hidden");
    $("pwc-email").textContent = (profile && profile.email) || "";
    showScreen("pwchange");
    focusSoon($("pwc-temp"), 30);
    // Their own password is already set, only the last step is missing: finish it without asking for anything.
    let set = false; try { set = localStorage.getItem("sb_pwset_" + authUser.uid) === "1"; } catch (e) { /* storage blocked */ }
    if (set) store.passwordChanged().then(() => { try { localStorage.removeItem("sb_pwset_" + authUser.uid); } catch (e) { /* ignore */ } })
        .catch(err => { if (/own password first/i.test(String(err && err.message))) try { localStorage.removeItem("sb_pwset_" + authUser.uid); } catch (e) { /* ignore */ } });
}
async function handlePwChange(e) {
    e.preventDefault();
    const err = m => { $("pwc-error").textContent = m; $("pwc-error").classList.toggle("hidden", !m); };
    const cur = $("pwc-temp").value, next = $("pwc-new").value, again = $("pwc-new2").value;
    const bad = pwProblem(cur, next, again);
    if (bad) return err(bad);
    const btn = $("pwc-submit");
    btn.disabled = true;
    try {
        await changeMyPassword(cur, next, true);
        err("");
        toast("New password saved - welcome back");
        // The profile listener sees mustChangePassword = false and opens the app.
        commitOps([makeLog("Password changed", { label: myEmail() }, [], "Set own password after an Admin reset")]).catch(() => {});
    } catch (er) { err(pwError(er)); }
    finally { btn.disabled = false; }
}

function openChangePassword() {
    showModal({
        title: "Change password", size: "sm", body: `
        <form id="cp-form" class="form-stack" novalidate>
            <div class="field"><label for="cp-cur">Current password</label><input type="password" id="cp-cur" autocomplete="current-password"></div>
            <div class="field"><label for="cp-new">New password</label><input type="password" id="cp-new" autocomplete="new-password" placeholder="At least ${PW_MIN} characters"></div>
            <div class="field"><label for="cp-new2">Confirm new password</label><input type="password" id="cp-new2" autocomplete="new-password"></div>
            <p id="cp-error" class="error-msg hidden"></p>
            <div class="form-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">Save password</button></div>
        </form>`,
        onMount(root) {
            onSubmit(root.querySelector("#cp-form"), async e => {
                e.preventDefault();
                const err = m => { const p = root.querySelector("#cp-error"); p.textContent = m; p.classList.toggle("hidden", !m); };
                const cur = root.querySelector("#cp-cur").value, next = root.querySelector("#cp-new").value, again = root.querySelector("#cp-new2").value;
                const bad = pwProblem(cur, next, again);
                if (bad) return err(bad);
                try { await changeMyPassword(cur, next, false); closeDynModal(); toast("Password changed"); }
                catch (er) { err(pwError(er)); }
            });
            focusSoon(root.querySelector("#cp-cur"), 30);
        }
    });
}

function showGate(icon, title, text, actions) {
    $("gate-actions").classList.toggle("hidden", !actions);
    $("gate-msg").classList.add("hidden");
    $("gate-icon").textContent = icon;
    $("gate-title").textContent = title;
    $("gate-text").textContent = text;
    showScreen("gate");
}

// v6.9: the sign-in wait shows real steps with a percentage (signed in, account, opening).
function loadStep(pct, label) {
    const a = $("loading-pct"), b = $("loading-step"), c = $("loading-fill");
    if (a) a.textContent = pct + "%"; if (b) b.textContent = label; if (c) c.style.width = pct + "%";
}
// v6.9: the profile is listened to straight away (the old extra "does it exist" read, and its wait, are gone).
// Only when the very first answer says there is none is one created, which the same listener then picks up.
function watchProfile(user) {
    let profileMade = false;
    if (profileUnsub) try { profileUnsub(); } catch (e) { /* ended */ }
    profileUnsub = store.watchDoc("users", user.uid, p => {
        if (!p && !profileMade) { profileMade = true; loadStep(40, "Setting up your account"); store.ensureProfile(user).catch(err => console.error(err)); return; }
        loadStep(70, "Opening the app");
        onProfile(p);
        loadStep(100, "Ready");
    }, err => {
        console.error(err);
        if (appRunning && isQuotaError(err)) return showQuotaBanner();       // the page stays; restartLive() brings it back
        showGate("⚠️", "Couldn't load your profile", "Check your connection, or ask an Admin whether your account exists.");
    });
}
// B22: listeners stop for good on an error such as the daily limit. All of them are started again, on the page that is open.
function restartLive() {
    if (!authUser) return;
    if (appUnsub) { try { appUnsub(); } catch (e) { /* ended */ } appUnsub = null; }
    if (brandUnsub) watchBrand();
    if (appRunning) { stopData(); permKey = ""; }
    watchProfile(authUser);
}
// The site's own clock against this device's, once at opening (one small file, no database read). More than 90 seconds apart = the device is wrong.
async function checkClock() {
    if (store.mode !== "cloud") return;
    try {
        const t0 = Date.now(), r = await fetch("js/version.js?clock", { method: "HEAD", cache: "no-store" }), at = Date.parse(r.headers.get("date") || "");
        if (!r.ok || !at) return;
        const off = at + (+r.headers.get("age") || 0) * 1000 - (t0 + Date.now()) / 2;
        Bundles.clock.off = Math.abs(off) > 90000 ? Math.round(off) : 0; Bundles.clock.sure = Number.isFinite(off);
        if (Bundles.clock.off && appRunning) requestRender();
    } catch (e) { /* offline: the device's clock is used */ }
}
function onProfile(p) {
    profile = p;
    if (!p) return showGate("⚠️", "No profile found", "Sign out and sign in again. If this keeps happening, contact your Admin.");
    // Email must be verified first (username logins like the host have no mailbox and are exempt).
    if (needsVerify() && p.status !== "rejected" && p.status !== "disabled") {
        stopData(); appRunning = false;
        return showVerifyGate(p);
    }
    // Verified in Firebase but the profile still says not verified (e.g. they clicked the email link,
    // then signed in again instead of pressing "I've clicked the link"): record it so Admins can approve.
    if (authUser && authUser.emailVerified && !p.emailVerified && !isUsernameEmail(authUser.email) && !verifySynced) {
        verifySynced = true;
        store.refreshVerification()
            .then(ok => ok && store.commit([{ op: "update", col: "users", id: authUser.uid, data: { emailVerified: true, emailVerifiedAt: nowIso() } }]))
            .catch(() => { verifySynced = false; });
    }
    if (p.status === "pending") {
        stopData(); appRunning = false;
        return showGate("⏳", "Awaiting approval", `Your account (${p.email}) has been created. An Admin needs to approve it and assign your role. This page updates by itself once you're approved.`);
    }
    if (accessEnded(p)) {
        stopData(); appRunning = false;
        return showGate("⏳", "Your access has ended", `Your last day was ${fmtDate(p.accessUntil)}. Ask an Admin if you still need the app.`);
    }
    if (p.status !== "active") {
        stopData(); appRunning = false;
        return showGate("⛔", p.status === "rejected" ? "Sign-up not approved" : "Account disabled", "Contact your System Admin if you think this is a mistake.");
    }
    if (p.mustChangePassword) {
        stopData(); appRunning = false;
        return showPwChange();
    }
    watchAppSettings(openApp);
}
function openApp() {
    const p = profile;
    if (!p || p.status !== "active" || accessEnded(p) || p.mustChangePassword || (needsVerify())) return;
    // Restart subscriptions only when something that changes *what we query* changes.
    const key = JSON.stringify([p.role, p.viewCats || [], effectivePerm(p), backLimit()]);
    if (!appRunning || key !== permKey) { permKey = key; startApp(); }
    else { applyRoleVisibility(); renderAll(); }
    Upkeep.sync();
}
// v7.3 (S14): the settings (Sheet, import and guide addresses, published months, crew roles) are for approved people only, so they are
// asked for after signing in, before the lists (which depend on the published months). The sign-in screen reads settings/brand: just the
// name, the logo, the colours and the automatic sign-out time.
let appUnsub = null, appAnswered = false;
function watchAppSettings(then) {
    if (appUnsub) return appAnswered ? then() : undefined;
    appAnswered = false;
    const go = () => { if (appAnswered) return; appAnswered = true; then(); };
    appUnsub = store.watchDoc("settings", "app", d => {
        settings.app = d; publishedChanged(); if (appRunning) ListCrew.again(); applyBranding(); if (d) { keepBrand(brandOf(d)); if (!brandUnsub) settings.brand = brandOf(d); }
        if (!brandUnsub && ["brand", "colours", "idle"].some(coTool)) watchBrand(); else shareBrand();
        if (appRunning && profile) openApp();       // how far back this person may see was changed: the lists are asked for again
        Upkeep.sync();
        if (currentView === "branding" && appRunning) renderBranding();
        go();
    }, err => { console.error("settings", err); applyBranding(); go(); });
    setTimeout(go, 5000);        // no answer (no signal): the app opens with what it has
}
const BRAND_KEYS = ["appName", "logo", "appColors", "idleMinutes"];
const brandOf = d => Object.fromEntries(BRAND_KEYS.filter(k => d && d[k] !== undefined && d[k] !== null).map(k => [k, d[k]]));
// An Admin's app keeps the public part in step: written the first time after the upload, and when the name, logo, colours or time change.
let brandBusy = false;
async function shareBrand() {
    if (brandBusy || !settings.app || !["brand", "colours", "idle"].some(coTool) || !brandRead) return;
    // a Co-Admin with one of the ticks shares only the part that tick covers
    const mine = k => coTool({ appName: "brand", logo: "brand", appColors: "colours", idleMinutes: "idle" }[k]), has = settings.brand || {};
    const want = brandOf(Object.fromEntries(BRAND_KEYS.map(k => [k, (mine(k) ? settings.app : has)[k]])));
    if (JSON.stringify(want, Object.keys(want).sort()) === JSON.stringify(brandOf(settings.brand), Object.keys(brandOf(settings.brand)).sort()) && JSON.stringify(want.appColors || {}) === JSON.stringify((settings.brand || {}).appColors || {})) return;
    brandBusy = true;
    try { await store.commitPlain([{ op: "set", col: "settings", id: "brand", data: want }]); } catch (err) { console.warn("Sign-in screen settings:", err && err.code); }
    brandBusy = false;
}
let brandRead = false, brandUnsub = null;     // brandRead: the database rules know the record
// The sign-in screen's name, logo and colours are kept on this device for a day (nothing private: everybody sees them before signing
// in). Once signed in, the settings themselves count, and they put the copy right for free.
const BRAND_KEPT = "sb_brand", BRAND_MS = 24 * 3600 * 1000;
function keepBrand(d) { if (store.mode === "cloud") try { localStorage.setItem(BRAND_KEPT, JSON.stringify({ at: Date.now(), d })); } catch (e) { /* full or blocked: read again next time */ } }
function startBrand() {
    let c = null;
    if (store.mode === "cloud") try { c = JSON.parse(localStorage.getItem(BRAND_KEPT) || "null"); } catch (e) { /* damaged: read again */ }
    const age = c && c.d && typeof c.d === "object" ? Date.now() - c.at : NaN;
    if (!(age >= 0 && age < BRAND_MS)) return watchBrand();
    settings.brand = brandOf(c.d);
}
function watchBrand() {
    if (brandUnsub) try { brandUnsub(); } catch (e) { /* ignore */ }
    brandUnsub = store.watchDoc("settings", "brand", d => { brandRead = true; settings.brand = d; if (d && !settings.app) keepBrand(brandOf(d)); applyBranding(); shareBrand(); }, () => {
        // the rules before this version: the sign-in screen reads the settings as it did
        brandUnsub = null;
        if (!settings.app) store.getDoc("settings", "app").then(d => { if (d && !settings.app) { settings.brand = brandOf(d); applyBranding(); } }, () => {});
        applyBranding();
    });
}

function startApp() {
    if (!appRunning && !idleOnStart()) return;
    appRunning = true;
    showScreen("app");
    editMode = false; // v5.12: Edit always starts off, so a forgotten Edit button can't cause accidental changes
    try { localStorage.removeItem("sb_edit_" + authUser.uid); } catch (e) { /* ignore */ }
    applyRoleVisibility();
    startData();
    gdBoot();
    Release.start();  // v7.3: do the published database rules and scripts belong to this app?
    ListCrew.again(); // the gear lists of a month hidden or published last time, if that was cut off
    Roster.resume();  // R1: send any Shows Sheet redraw or booking email still waiting from this person's last visit
    Backup.flush();   // v6.7: send what this person still has waiting from an earlier visit (their own list)
    // P9: "last seen" once in 12 hours, not at every opening
    if (!(nowMs() - Date.parse(profile.lastSeen || 0) < 12 * 3600000)) store.commit([{ op: "update", col: "users", id: authUser.uid, data: { lastSeen: nowIso() } }]).catch(() => {});
    const want = (location.hash || "").replace("#", "");
    switchView(canOpenView(want) ? want : firstView(), true);
}

function applyRoleVisibility() {
    $("user-display-tag").innerHTML = `<b>${esc(myName())}</b><br>${esc(loginLabel(myEmail(), profile.displayName))}<br>${esc(profile.role)}${profile.isPrimary ? " · primary admin 👑" : ""}`;
    const show = (sel, on) => document.querySelectorAll(sel).forEach(el => el.classList.toggle("hidden", !on));
    show(".primary-only", isPrimary());
    show(".editor-only", canEditNonCondition() || canArrange());
    show(".adder-only", can("catalogue", "addDetailed") || can("catalogue", "addGeneral"));
    show(".importer-only", can("catalogue", "import") && can("catalogue", "addDetailed"));
    show(".sheetimport-only", siCan("detailed"));
    show(".sheetimport-only-general", siCan("general"));
    show(".exporter-only", can("catalogue", "export"));
    show(".logpdf-only", can("logs", "pdf"));
    show(".rounds-only", can("check", "roundStart"));
    show(".history-only", can("check", "history"));
    show(".shows-all-only", can("shows", "viewAll"));
    show(".maint-submit-only", can("maintenance", "submit"));
    show(".loan-request-only", can("loans", "request"));
    show(".show-signout-only", can("shows", "signOut"));
    document.querySelectorAll(".nav-item").forEach(a => a.classList.toggle("hidden", !canOpenView(a.dataset.view)));
    document.querySelectorAll(".nav-group").forEach(g => g.classList.toggle("hidden", !g.querySelector(".nav-item:not(.hidden), .gd-nav-item")));
    $("backup-now").classList.toggle("hidden", !(coTool("fullBackup") && Backup.enabled()));
    renderEditToggle();
}

// =====================================================================
// LIVE DATA
// =====================================================================
function setSync(state) {
    const map = { ok: ["Live sync", "ok"], demo: ["Demo data (offline)", "warn"], connecting: ["Connecting…", "warn"], error: ["Sync error", "err"], quota: ["Not live: daily limit", "err"] };
    $("sync-badge").textContent = map[state][0];
    $("sync-badge").className = "status-dot " + map[state][1];
}

let bundleTipShown = false;
function startData() {
    stopData();
    invLoaded = false; invError = false; invShort = "";
    setSync(store.mode === "cloud" ? "connecting" : "demo");
    const onErr = what => err => { console.error(what, err); toast(`Couldn't load ${what}: ${friendlyError(err)}`, "err"); };
    const sub = (col, q, cb, what) => dataUnsubs.push(store.watchCol(col, q, cb, onErr(what)));
    const uid = authUser.uid;
    // The first answer from the database itself (not this device's memory) says the connection is live, whichever list it is.
    const heard = fromCache => { if (!fromCache && !invError && store.mode === "cloud" && !syncOk) { syncOk = true; setSync("ok"); } };
    let syncOk = false;
    // R2: most lists below are only declared here (lazy), under the same conditions as before, so a list is never
    // started for someone the rules refuse. Its listener starts the first time a page that shows it (VIEW_LISTS) or the
    // menu badges need it, and then stays on until sign-out. A page waits with "Loading…" for its lists' first answer.
    const lazy = (name, start) => { listStart[name] = start; };
    // oldQ (R4): the query used before the list was bounded, kept as the fallback while its new index is missing.
    const live = (name, col, q, cb, what, oldQ, onOld) => {
        const done = listPart(name);
        // H13: an empty answer from this device's own memory (offline, never loaded here) keeps "Loading…"; one with rows,
        // a server answer or an error ends it.
        dataUnsubs.push(watchBounded(col, q, oldQ, (rows, fromCache) => { heard(fromCache); cb(rows); if (!fromCache || rows.length) done(); }, err => { onErr(what)(err); done(); }, onOld));
    };
    const doc = (name, id, cb) => {
        const done = listPart(name);
        dataUnsubs.push(store.watchDoc("settings", id, d => { cb(d); done(); }, () => done()));
    };
    // Lists that only change now and then are kept on this device between openings (bundles.js watchKept, P7), for people whose rules let
    // them read the whole list. keep(row) is the same question as q, asked of one record.
    const projectKey = (window.APP_CONFIG && APP_CONFIG.firebase && APP_CONFIG.firebase.projectId) || "";
    const kept = (name, col, q, keep, cb, what) => {
        const done = listPart(name);
        dataUnsubs.push(Bundles.watchKept(store, { col, q, keep, on: Release.copiesOn, key: `list:${projectKey}:${uid}:${name}:${JSON.stringify((q.where || []).map(w => [w[0], w[1]]))}` },
            (rows, fromCache) => { heard(fromCache); cb(rows); if (!fromCache || rows.length) done(); }, err => { onErr(what)(err); done(); }));
    };
    const people = (all, what) => () => {
        const done = listPart("users"), extra = isAdmin() ? (all ? ["pending"] : []) : [...(coTool("approve") ? ["pending"] : []), ...(coTool("disable") ? ["disabled"] : [])];
        dataUnsubs.push(People.watch(store, { all, extra }, rows => { users = rows; dataChanged("users"); done(); }, err => { onErr(what)(err); done(); }));   // H12
    };

    // Row-level visibility: restricted users only subscribe to their categories (the rules require it).
    const cats = pList("viewCats");
    // Inventory comes from the bundles + this browser's saved copy (bundles.js); restricted people only get their categories.
    // v7.3 (P5): it starts with the first page that shows stock, or when a gear list is made (needStock), not on Today or in the calendar.
    Bundles.setTrusted(() => isAdmin());
    // H9: stock is a waited list too: pages that show it say "Loading…" until its first answer (or error), never an empty page.
    lazy("inventory", () => {
    const invDone = listPart("inventory");
    dataUnsubs.push(Bundles.watchInventory(store, { uid, cats: isAdmin() ? [] : cats, projectKey }, (rows, info) => {
        inventory = rows; invLoaded = true; invError = false; invShort = (info && info.short) || ""; bundlesLegacy = !!(info && info.legacy);
        if (!(info && info.fromCache && !rows.length)) invDone();   // H13, as for the lists below
        if (bundlesLegacy && isAdmin() && !bundleTipShown) { bundleTipShown = true; toast("One step is left: press Build in Settings › Inventory bundles. Until then the app uses more of the free daily limit."); }
        if (store.mode === "cloud") setSync("ok");
        refreshDynamicDropdowns();
        stockReady();
        if (viewUses(currentView, "inventory")) requestRender();   // F1: pages that show no stock are left alone
    }, err => { invError = true; invDone(); setSync("error"); onErr("inventory")(err); stockWaiters.splice(0).forEach(f => f()); requestRender(); }));
    });

    lazy("settings.roles", () => doc("settings.roles", "roles", d => { settings.roles = d; if (currentView === "users") requestRender(); }));
    lazy("settings.venues", () => doc("settings.venues", "venues", d => { settings.venues = d; if (currentView === "branding") requestRender(); }));
    // Asset conditions: built-ins + the Admins' own (1 read), with the first page or window that shows stock.
    lazy("settings.conditions", () => doc("settings.conditions", "conditions", d => { settings.conditions = d; applyConditions(d); fillConditionSelects(); requestRender(); setTimeout(stockReady, 0); }));
    // Maintenance: people who only submit see their own open tickets (the rules enforce this; R4: closed ones aren't fetched).
    const OPEN_STAGES = ["request", "confirmed", "repairing"];
    const allMaint = can("maintenance", "viewAll") || can("maintenance", "viewWork") || can("maintenance", "verify") || can("maintenance", "repair");
    if (tabOn("maintenance") || can("maintenance", "submit"))
        lazy("tickets", () => {
            const got = rows => { tickets = rows.filter(t => OPEN_STAGES.includes(t.stage)); dataChanged("tickets"); };
            if (allMaint) return kept("tickets", "maintenance", { where: [["stage", "in", OPEN_STAGES]] }, t => OPEN_STAGES.includes(t.stage), got, "maintenance");
            live("tickets", "maintenance", { where: [["requestedByUid", "==", uid], ["stage", "in", OPEN_STAGES]] }, got, "maintenance", { where: [["requestedByUid", "==", uid]] });
        });
    if (tabOn("check")) {
        // Rounds: only open ones stay live (R3). Finished ones (history) load when the History tab opens (rack.js › loadRoundHistory).
        // They start with the first look at Inventory Check, the only page that shows them.
        lazy("audits", () => live("audits", "audits", { where: [["status", "==", "open"]] }, rows => { auditsLive = rows; keepJustFinished(rows); mergeAudits(); syncTicks(); followClosing(); dataChanged(); }, "check rounds"));
        // Reporters keep their own reports of the last 90 days live (R4): pending ones mark the asset, the newest show under "My reports".
        lazy("discrepancies", () => can("check", "review")
            ? kept("discrepancies", "discrepancies", { where: [["status", "==", "pending"]] }, d => d.status === "pending", rows => { discrepancies = rows; dataChanged("discrepancies"); }, "discrepancy reports")
            : live("discrepancies", "discrepancies", { where: [["byUid", "==", uid], ["at", ">=", addDays(-MY_REPORTS_DAYS)]] }, rows => { discrepancies = rows; dataChanged("discrepancies"); }, "discrepancy reports",
                { where: [["byUid", "==", uid]] }));
    }
    const allLoans = can("loans", "manage") || can("loans", "viewAll");
    // Only open loans stay live. Finished ones (returned / rejected / cancelled) are fetched when asked for and
    // kept in this browser for 3 hours (loans.js › loadFinishedLoans); one that closes while the app is open is added on the spot.
    // Borrowers work the same way since R4, for their own loans.
    const liveLoan = rows => { liveLoans = rows; keepJustClosed(rows); mergeLoans(); };
    prevLiveLoanIds = new Set();   // the last person's open loans on this device are not "just closed" for the next one
    if (allLoans) lazy("loans", () => kept("loans", "loans", { where: [["status", "in", LOAN_OPEN_STATUSES]] }, l => LOAN_OPEN_STATUSES.includes(l.status), liveLoan, "loans"));
    else if (tabOn("loans")) lazy("loans", () => live("loans", "loans", { where: [["requestedByUid", "==", uid], ["status", "in", LOAN_OPEN_STATUSES]] }, liveLoan, "loans",
        { where: [["requestedByUid", "==", uid]] }));
    // Shows: own sign-outs (or all, for full-timers), plus the shared lists of jobs I'm booked on (last 60 days on).
    // Full-timers see the last 60 days plus anything still signed out; older lists load on request (shows.js › loadOlderShows, kept 3 hours).
    let showsOwn = [], showsCrew = [], showsOut = [];
    // H8: the live lists win over the older-shows copy (up to 3 hours old), like mergeLoans.
    // v7.3 (P3): someone who sees everyone's sign-outs starts with only what is still out and the lists of their own next shows;
    // the last 60 days load when Show Sign-Out or the Show Calendar opens. Members' lists are small and load as before.
    const seesAllShows = can("shows", "viewAll");
    const back = (d => { const f = firstMonthSeen(); return f && f + "-01" > d ? f + "-01" : d; })(addDays(-SHOWS_LIVE_DAYS));      // 60 days, or less where Settings says so
    mergeShows = () => { const m = new Map(); [...showsOld, ...showsOwn, ...showsOut, ...showsCrew].forEach(s => m.set(s.id, s)); shows = [...m.values()]; dataChanged("shows"); if (seesAllShows) dataChanged("showsOut"); };
    // every gear list says its month ("" = an ordinary sign-out), and the database shows the list of a hidden month to nobody who may not
    // see hidden months. So they ask for the months they may see; a Publish or Hide asks again (publishedChanged). Bookers, and staff who see
    // everyone's lists, ask as before.
    const limited = limitedLists(), monthsFrom = from => Array.from({ length: 26 }, (_, i) => addMonths(from, i)).filter(m => m <= addMonths(thisMonth(), 13) && !memberBlind(m));
    const monthly = (name, make) => {
        const done = listPart(name);
        let subs = [], key = null, told = false;
        const start = () => {
            const now = `${gearMonthsOn()}|${((settings.app && settings.app.publishedMonths) || []).slice().sort().join()}`;
            if (now === key) return;
            key = now; subs.forEach(u => { try { u(); } catch (e) { /* ended */ } }); subs = [];
            const parts = make(gearMonthsOn()), left = new Set(parts.keys());
            const answered = i => { left.delete(i); if (!left.size && !told) { told = true; done(); } };
            if (!parts.length) answered(-1);
            // p.then: a second question that waits for the answer to the first (not needed when the first had to ask for everything, p.old)
            const ask = (p, i) => {
                let whole = false, went = false;
                const next = () => { if (p.then && !whole && !went) { went = true; ask(p.then, -1); } };
                subs.push(watchBounded("shows", p.q, p.old || null, (rows, fromCache) => { if (key !== now) return; heard(fromCache); p.set(rows); mergeShows(); if (!fromCache || rows.length) { answered(i); next(); } }, err => {
                    if (key !== now) return;
                    if (gearMonthsOn() || !err || err.code !== "permission-denied") onErr("gear lists")(err);
                    else gearMonthsNote();
                    answered(i);
                }, () => { whole = true; }));
            };
            parts.forEach(ask);
        };
        dataUnsubs.push(() => { key = "off"; subs.forEach(u => { try { u(); } catch (e) { /* ended */ } }); subs = []; });
        listRestarts.push(start); start();
    };
    const crewLists = ["array-contains", uid], own = ["createdByUid", "==", uid];
    if (limited && seesAllShows) {
        lazy("showsOut", () => monthly("showsOut", on => { const ms = monthsFrom(addMonths(thisMonth(), -12)), soon = ms.filter(m => m >= thisMonth()); showsOut = []; showsCrew = []; return !on
            ? [{ q: { where: [["status", "==", "out"]] }, set: rows => { showsOut = rows; } }]
            : [{ q: { where: [["status", "==", "out"], ["month", "in", ["", ...ms]]] }, set: rows => { showsOut = rows; } },
                ...(soon.length ? [{ q: { where: [["crewUids", ...crewLists], ["month", "in", soon]] }, set: rows => { showsCrew = rows; } }] : [])]; }));
        lazy("shows", () => { let plain = [], jobs = []; const got = () => { showsOwn = [...plain, ...jobs]; };
            monthly("shows", on => { const ms = monthsFrom(back.slice(0, 7)); plain = []; jobs = []; showsOwn = []; return !on ? [{ q: { where: [["showDate", ">=", back]] }, set: rows => { showsOwn = rows; } }]
                : [{ q: { where: [["month", "==", ""], ["showDate", ">=", back]] }, set: rows => { plain = rows; got(); } }, ...(ms.length ? [{ q: { where: [["month", "in", ms]] }, set: rows => { jobs = rows; got(); } }] : [])]; }); });
    } else if (limited) lazy("shows", () => { let crewOld = [], crewNew = []; const got = () => { showsCrew = [...crewOld, ...crewNew]; };
        monthly("shows", on => {
            const ms = monthsFrom(back.slice(0, 7)), before = monthsFrom(addMonths(back.slice(0, 7), -12)).filter(m => m < back.slice(0, 7)), older = firstMonthSeen() ? before : [];
            crewOld = []; crewNew = []; showsCrew = [];
            // their own sign-outs, and shared lists they started (also after they were taken off the show: they can still sign those in)
            const mine = on ? [["month", "in", ["", ...ms, ...older]]] : [], stillOut = on ? [["month", "in", ["", ...ms, ...before]]] : [];      // (at most 30 values: 16 months, the 12 before, and none)
            return [...(!tabOn("shows") ? [] : [
                { q: { where: [own, ...mine, ["showDate", ">=", back]] }, old: { where: [own, ...mine] }, set: rows => { showsOwn = rows; },
                    then: { q: { where: [own, ...stillOut, ["status", "==", "out"]] }, set: rows => { showsOut = rows; } } }]),
            ...(!on ? [{ q: { where: [["crewUids", ...crewLists], ["showDate", ">=", back]] }, set: rows => { crewNew = rows; got(); } }]
                : [...(ms.length ? [{ q: { where: [["crewUids", ...crewLists], ["month", "in", ms]] }, set: rows => { crewNew = rows; got(); } }] : []),
                    // a shorter look back: shared lists that are still out stay visible
                    ...(older.length ? [{ q: { where: [["crewUids", ...crewLists], ["status", "==", "out"], ["month", "in", older]] }, set: rows => { crewOld = rows; got(); } }] : [])])];
        }); });
    if (!limited && seesAllShows) lazy("showsOut", () => {
        kept("showsOut", "shows", { where: [["status", "==", "out"]] }, s => s.status === "out", rows => { showsOut = rows; mergeShows(); }, "shows signed out");
        live("showsOut", "shows", { where: [["crewUids", "array-contains", uid], ["showDate", ">=", today()]] }, rows => { showsCrew = rows; mergeShows(); }, "your shows' gear lists");
    });
    if (!limited) lazy("shows", () => {
        if (seesAllShows) {
            const from = back;
            kept("shows", "shows", { where: [["showDate", ">=", from]] }, s => s.showDate >= from, rows => { showsOwn = rows; mergeShows(); }, "shows");
        } else if (tabOn("shows")) {
            // R4: own sign-outs of the last 60 days, plus own ones still signed out (that one starts with the first answer, so
            // while the index is missing the old query, which holds them all, runs alone); older ones load on request.
            let outOn = false;
            const outList = () => { if (outOn) return; outOn = true; live("shows", "shows", { where: [["createdByUid", "==", uid], ["status", "==", "out"]] }, rows => { showsOut = rows; mergeShows(); }, "shows signed out"); };
            live("shows", "shows", { where: [["createdByUid", "==", uid], ["showDate", ">=", back]] }, rows => { outList(); showsOwn = rows; mergeShows(); }, "shows",
                { where: [["createdByUid", "==", uid]] }, () => { outOn = true; });
        }
        if (!seesAllShows) {
            let crewOld = [], crewNew = [];
            const crewGot = () => { showsCrew = [...crewOld, ...crewNew]; mergeShows(); };
            live("shows", "shows", { where: [["crewUids", "array-contains", uid], ["showDate", ">=", back]] }, rows => { crewNew = rows; crewGot(); }, "your shows' gear lists");
            // a shorter look back: shared lists that are still out stay visible
            if (firstMonthSeen()) dataUnsubs.push(store.watchCol("shows", { where: [["crewUids", "array-contains", uid], ["status", "==", "out"]] }, rows => { crewOld = rows; crewGot(); }, err => console.warn("Older shared lists:", err && err.code)));
        }
    });
    if (tabOn("avail")) {
        lazy("settings.availability", () => doc("settings.availability", "availability", d => { settings.availability = d; if (currentView === "availability") requestRender(); }));
        if (can("avail", "edit")) lazy("availMine", () => live("availMine", "avail", { where: [["uid", "==", uid], ["month", "in", myMonths()]] }, rows => { myAvailLive = rows; startMyBooks(); mergeMine(); dataChanged("availMine"); maybeAskToast(); maybeBookingBanner(); }, "your availability", { where: [["uid", "==", uid]] }));
        // Availability reminders: bookers see all (to track who was reminded); members only their own.
        // Reminders for past months are done with: last month's and later are enough (was the newest 500 of all time).
        if (canBook()) lazy("reminders", () => kept("reminders", "reminders", { where: [["month", ">=", addMonths(thisMonth(), -1)]] }, (from => r => r.month >= from)(addMonths(thisMonth(), -1)), rows => { reminders = rows; dataChanged("reminders"); maybeAskToast(); }, "reminders"));
        // R4: members only need this month's and later ones (pendingAsks).
        else if (can("avail", "edit")) lazy("reminders", () => live("reminders", "reminders", { where: [["uids", "array-contains", uid], ["month", ">=", thisMonth()]] }, rows => { reminders = rows; dataChanged("reminders"); maybeAskToast(); }, "reminders",
            { where: [["uids", "array-contains", uid]] }));
        // Bookers who aren't Admin need the active people list to see who hasn't filled in yet.
        if (canBook() && !isAdmin()) lazy("users", people(false, "people"));
    }
    // v7.0: softbook change alerts (a soft-booked person marked themselves unavailable): only for people allowed to see them (Admins, or Co-Admins ticked
    // for it), last 14 days. The alerts they closed are one small record of their own.
    if (can("avail", "softAlert")) {
        lazy("softAlerts", () => live("softAlerts", "alerts", { where: [["at", ">=", addDays(-14)]] }, rows => { softAlerts = rows; if (currentView === "today") requestRender(); }, "softbook alerts"));
        lazy("prefs", () => { const done = listPart("prefs"); dataUnsubs.push(store.watchDoc("prefs", uid, d => { myPrefs = d || {}; if (currentView === "today") requestRender(); done(); }, () => done())); });
    }
    // Shows / maintenance calls I'm booked on (with teammates): Availability, Calendar and the Today card.
    lazy("myJobs", startMyJobs);
    // Crew role ticks: Admins / Co-Admins only (the rules refuse everyone else).
    if (canBook()) lazy("settings.rosterLists", () => doc("settings.rosterLists", "rosterLists", d => { settings.rosterLists = d; }));
    if (canSeeAll()) {
        // All crew role ticks are one record (1 read per open, 1 per change).
        lazy("crewRoleMap", () => {
            const done = listPart("crewRoleMap");
            dataUnsubs.push(store.watchDoc("crewRoles", "all", d => { crewRoleMap = (d && d.roles) || {}; if (["availability", "users"].includes(currentView)) requestRender(); done(); }, err => { onErr("crew roles")(err); done(); }));
        });
    }
    // Log History loads the first time its page is opened (logs.js › startLogs), newest 50 only.
    resetLogPages();
    logWatch = () => sub("logs", { orderBy: ["at", "desc"], limit: LOG_PAGE }, rows => { onLiveLogs(rows); if (currentView === "logs") renderLogs(); }, "log history");
    // People: one saved copy + only the profiles changed since (people.js).
    People.setCanFix(() => isAdmin() || coTool("disable"));
    if (isAdmin()) lazy("users", people(true, "users"));
    // Co-Admins who may do something for other people need the active people list (unless booking already loads it).
    else if ((coTool("resetPw") || peopleEditor()) && !(tabOn("avail") && canBook())) lazy("users", people(false, "people"));

    // What every page and the menu badges need starts now; the rest when its page first opens (switchView).
    needLists("app");
    needLists("nav");
}

// may this person only see the gear lists of months that are not hidden from them? (the same question as seesLists and listOpen in firestore.rules)
const limitedLists = () => !seesHidden() && !(can("shows", "viewAll") && profile.role !== "Member");
// Have the older gear lists got their month yet (Settings > Release check > Prepare gear lists, once)? Until then they are asked for as before.
const gearMonthsOn = () => store.mode !== "cloud" || !!(settings.app && settings.app.gearMonths);
let gearNoteShown = false, listRestarts = [];
function gearMonthsNote() { if (gearNoteShown) return; gearNoteShown = true; toast("The app is being updated. Gear lists are back in a few minutes."); }

// ---------- v7.2: my own shows and month records, from last month on ----------
// Older months are read when someone goes back to them in the Show Calendar (loadMyOldMonth), kept until sign-out.
let myAvailLive = [], myJobsLive = [], myOld = new Map();   // month -> "loading" | "error" | { avail, jobs }
let myJobsUnsubs = [], myJobsKey = "", myJobsDone = null;
const myFirstMonth = () => { const m = addMonths(thisMonth(), -1), f = firstMonthSeen(); return f > m ? f : m; };
const myMonths = () => Array.from({ length: 14 }, (_, i) => addMonths(myFirstMonth(), i));
function mergeMine() {
    const old = [...myOld.values()].filter(x => x && x.jobs), byId = list => [...new Map(list.map(x => [x.id, x])).values()];
    const books = new Map([...old.flatMap(x => x.books || []), ...myBooksLive.values()].filter(Boolean).map(d => [d.id, d]));
    const own = new Map(byId([...old.flatMap(x => x.avail), ...myAvailLive]).map(d => [d.id, d]));
    availMine = availMineSeen = uniq([...own.keys(), ...books.keys()]).map(id => id.slice(-7) >= PUBLISH_FROM ? Hidden.join(own.get(id) || null, books.get(id) || null, id) : own.get(id)).filter(Boolean);
    myJobs = byId([...old.flatMap(x => x.jobs), ...myJobsLive]).filter(j => !memberBlind(j.month));
}
// My bookings from January 2027 on have their own record per month (availability.js › Hidden). A member's are asked for one by one and
// only for published months (the database refuses the others); someone who may see everyone's asks for all of theirs at once.
let myBooksLive = new Map(), myBooksUnsubs = [], myBooksKey = null;
function startMyBooks() {
    if (!settings.app) return;
    const uid = authUser.uid, all = seesHidden();
    const months = all ? ["all"] : myMonths().filter(m => m >= PUBLISH_FROM && monthPublished(m)), key = months.join();
    if (key === myBooksKey) return;
    stopMyBooks(); myBooksKey = key;
    const got = () => { if (key !== myBooksKey) return; mergeMine(); dataChanged("availMine"); maybeBookingBanner(); };
    const refused = err => console.warn("Your bookings:", err && err.code);      // the rules before this version do not know the place yet
    if (all) return void myBooksUnsubs.push(store.watchCol(Hidden.COL, { where: [["uid", "==", uid]] }, rows => { myBooksLive = new Map(rows.map(d => [d.id, d])); got(); }, refused));
    const each = () => months.forEach(m => { const id = `${uid}_${m}`; myBooksUnsubs.push(store.watchDoc(Hidden.COL, id, d => { myBooksLive.set(id, d ? { ...d, id } : null); got(); }, refused)); });
    if (months.length < 2) return each();
    // Several published months are one question instead of one per month. It names the published months, so the database can allow it.
    // Refused (rules from before, or a month was hidden this very moment): each month is asked for on its own, as before.
    myBooksUnsubs.push(store.watchCol(Hidden.COL, { where: [["uid", "==", uid], ["month", "in", months]] }, rows => { if (key !== myBooksKey) return; myBooksLive = new Map(rows.map(d => [d.id, d])); got(); },
        err => { refused(err); if (key === myBooksKey) { myBooksLive = new Map(); each(); } }));
}
function stopMyBooks() {
    myBooksUnsubs.forEach(u => { try { u(); } catch (e) { /* ignore */ } });
    myBooksUnsubs = []; myBooksKey = null; myBooksLive = new Map();
}
function startMyJobs() {
    myJobsDone = myJobsDone || listPart("myJobs");
    const months = myMonths().filter(m => !memberBlind(m)), uid = authUser.uid, key = months.join();
    if (key === myJobsKey) return;
    stopMyJobs(); myJobsKey = key;
    const done = myJobsDone, parts = new Map();
    if (!months.length) { myJobsLive = []; mergeMine(); return done(); }      // no month is open to them: an empty question is an error
    const show = () => {
        if (key !== myJobsKey) return;
        myJobsLive = [...parts.values()].flat(); mergeMine();
        if (["availability", "events", "today", "shows"].includes(currentView)) requestRender();
    };
    const watch = (name, monthWhere, onErr) => myJobsUnsubs.push(watchBounded("jobs", { where: [["crewUids", "array-contains", uid], monthWhere] }, seesHidden() ? { where: [["crewUids", "array-contains", uid]] } : null,
        (rows, fromCache) => { if (key !== myJobsKey) return; parts.set(name, rows); show(); if (!fromCache || rows.length) done(); }, onErr));
    // The database rules let a member read their shows only in months that are published, so only those months are asked for.
    // Should the one combined question be refused, each month is asked for on its own.
    watch("all", ["month", "in", months], err => {
        if (key !== myJobsKey) return;
        console.warn("Your shows:", err && err.code);
        if (!err || err.code !== "permission-denied") { toast(`Couldn't load your shows: ${friendlyError(err)}`, "err"); return done(); }
        parts.clear();
        months.forEach(m => watch(m, ["month", "==", m], e => { console.warn("Your shows", m, e && e.code); done(); }));
    });
}
function stopMyJobs() {
    myJobsUnsubs.forEach(u => { try { u(); } catch (e) { /* ignore */ } });
    myJobsUnsubs = []; myJobsKey = "";
}
// An Admin published or hid a month while the app is open: the list is asked for again with the months now allowed.
let publishedKey = "";
function publishedChanged() {
    const key = ((settings.app && settings.app.publishedMonths) || []).slice().sort().join();
    if (appRunning) listRestarts.forEach(f => f());        // gear lists: also when they have just got their months
    if (key === publishedKey) return;
    publishedKey = key;
    if (!appRunning) return;
    publishArrived();
    if (listOn.has("myJobs")) startMyJobs();
    if (listOn.has("availMine")) startMyBooks();
    mergeMine();
    // Who sees hidden months anyway keeps the lists that are open: a Publish or Hide changes nothing in them. For everybody else they
    // are stopped at once and asked for again with the months now allowed.
    if (!seesHidden()) {
        if (availGridUnsub) stopAvailGrid();
        stopMonthJobs(); stopToday(); syncToday();
    }
    requestRender();
}
function loadMyOldMonth(m) {
    if (m >= myFirstMonth() || tooOld(m) || myOld.has(m)) return;
    const uid = authUser.uid, gen = listGen;
    myOld.set(m, "loading");
    Promise.all([
        store.getAll("jobs", { where: [["crewUids", "array-contains", uid], ["month", "==", m]] }),
        can("avail", "edit") ? store.getAll("avail", { where: [["uid", "==", uid], ["month", "==", m]] }) : [],
        can("avail", "edit") && m >= PUBLISH_FROM && !memberBlind(m) ? store.getDoc(Hidden.COL, `${uid}_${m}`).then(d => d ? [{ ...d, id: `${uid}_${m}` }] : [], () => []) : []
    ]).then(([jobs, avail, books]) => { if (gen === listGen) { myOld.set(m, { jobs, avail, books }); mergeMine(); } },
        err => { console.error(err); if (gen === listGen) myOld.set(m, "error"); })
        .then(() => { if (gen === listGen && currentView === "events") requestRender(); });
}

// ---------- R2: which page shows which lists ----------
// The one table of who reads what. A list is named after the variable it fills (tickets, loans, settings.venues …).
// A page lists everything it draws from, including what its pop-ups read (open tickets, loans and reports mark asset
// rows everywhere; Today and the Calendar open a show's gear list). "app" = every page; "nav" = the menu badges.
// Stock ("inventory") listed here says the page shows stock (R5, H9): it starts with the first such page. When unsure, list it.
const STOCK_LISTS = ["settings.conditions", "inventory", "tickets", "loans", "discrepancies", "users"];
const VIEW_LISTS = {
    app: ["settings.venues"],
    nav: ["tickets", "loans", "discrepancies", "shows", "showsOut", "availMine", "reminders", "users"],
    today: ["myJobs", "availMine", "shows", "showsOut", "loans", "tickets", "users", "crewRoleMap", "softAlerts", "prefs"],
    catalogue: STOCK_LISTS,
    rack: STOCK_LISTS,
    check: [...STOCK_LISTS, "audits"],
    ip: STOCK_LISTS,
    sw: STOCK_LISTS,
    guides: ["users"],
    guidesmanage: ["users"],
    maintenance: STOCK_LISTS,
    loans: STOCK_LISTS,
    shows: [...STOCK_LISTS, "shows", "showsOut", "myJobs"],
    availability: ["availMine", "reminders", "myJobs", "shows", "showsOut", "users", "crewRoleMap", "settings.rosterLists", "settings.availability"],
    events: ["myJobs", "availMine", "shows", "showsOut", "crewRoleMap", "settings.rosterLists", "users"],
    logs: [],
    users: ["settings.conditions", "inventory", "users", "settings.roles", "crewRoleMap"],
    branding: ["settings.conditions", "inventory", "loans", "shows", "showsOut"]
};
// A few uses depend on what the viewer may do (the badges and Today list fault reports only for verifiers, for example).
const VIEW_LIST_IF = {
    "nav:tickets": () => can("maintenance", "verify"),
    "nav:shows": () => !can("shows", "viewAll"),            // = showsOut is enough (P3)
    "today:shows": () => !can("shows", "viewAll"),
    "availability:shows": () => !can("shows", "viewAll"),
    "branding:shows": () => !can("shows", "viewAll"),
    "nav:discrepancies": () => can("check", "review"),
    "nav:availMine": () => can("avail", "edit"),
    "nav:reminders": () => can("avail", "edit") && !isAdmin() && !!profile && profile.role !== "Co-Admin",   // = pendingAsks()
    "nav:users": () => coTool("approve"),
    "today:tickets": () => can("maintenance", "verify"),
    "today:users": () => canBook(),
    "today:softAlerts": () => can("avail", "softAlert"),
    "today:prefs": () => can("avail", "softAlert")
};
// Does this view (or "app" / "nav") use this list?
const viewUses = (view, list) => (VIEW_LISTS.app.includes(list) && view !== "nav") || ((VIEW_LISTS[view] || []).includes(list) && (!VIEW_LIST_IF[view + ":" + list] || VIEW_LIST_IF[view + ":" + list]()));
const viewLists = view => uniq([...VIEW_LISTS.app, ...(VIEW_LISTS[view] || [])]).filter(n => viewUses(view, n));

let listStart = {};            // list name -> start(), only for lists this person may read
const listOn = new Set();      // lists started this session
let listWaiting = {};          // list name -> listeners still waiting for their first answer
let listGen = 0;               // bumped at sign-out, so a late answer from the last session is ignored
function listPart(name) {
    listWaiting[name] = (listWaiting[name] || 0) + 1;
    const gen = listGen;
    let done = false;
    return () => {
        if (done || gen !== listGen) return;
        done = true;
        const was = viewWaiting(currentView);
        listWaiting[name]--;
        if (!was) return;
        if (viewWaiting(currentView)) paintListsWait(currentView); else requestRender();
    };
}
function needLists(view) {
    viewLists(view).forEach(n => { if (listStart[n] && !listOn.has(n)) { listOn.add(n); listStart[n](); } });
}
// R5: other people's stock edits are fetched only while a page that shows stock is open (bundles.js holds the latest
// change notice otherwise). Opening such a page fetches them first and the page says "Loading…" until that is done,
// so it never draws an asset as it was. When unsure a page counts as showing stock (VIEW_LISTS lists "inventory").
function followStock(view) {
    if (typeof Bundles.setInterest !== "function") return;
    if (!listOn.has("inventory")) return;          // not started yet: needLists() does that
    const caught = Bundles.setInterest(viewUses(view, "inventory") || stockHeld > 0);
    if (caught) { const done = listPart("inventory"); caught.then(done, done); }
}
// A window that needs the stock on a page that doesn't show it (a gear list opened from Today): it is loaded, and followed until the window
// closes. Answers when the stock is here, or after 8 seconds.
let stockWaiters = [], stockHeld = 0;
const stockHere = () => invLoaded && !(listWaiting["settings.conditions"] > 0);
function stockReady() { if (stockWaiters.length && stockHere()) stockWaiters.splice(0).forEach(f => f()); }
function needStock(more) {
    if (!stockHeld) {
        stockHeld = 1;
        const host = $("modal-host"), mo = new MutationObserver(() => { if (host.firstChild) return; mo.disconnect(); stockHeld = 0; followStock(currentView); });
        mo.observe(host, { childList: true });
    }
    const had = listOn.has("inventory");
    ["settings.conditions", "inventory", ...(more || [])].forEach(n => { if (!listOn.has(n) && listStart[n]) { listOn.add(n); listStart[n](); } });
    if (had) followStock(currentView);
    if (stockHere()) return Promise.resolve();
    return new Promise(ok => { stockWaiters.push(ok); setTimeout(ok, 8000); });
}
// The equipment pick list in a window on a page without stock (the gear pre-list in the calendar): the stock is fetched at the first tap.
document.addEventListener("focusin", e => {
    const t = e.target;
    if (!appRunning || invLoaded || !t.dataset || t.dataset.combo !== "equipment" || !t.closest("#modal-host")) return;
    needStock().then(() => { if (document.activeElement === t && t.value.trim()) t.dispatchEvent(new Event("input", { bubbles: true })); });
});
const viewWaiting = view => viewLists(view).some(n => listOn.has(n) && listWaiting[n] > 0);
function resetLists() { listStart = {}; listRestarts = []; gearNoteShown = false; listOn.clear(); listWaiting = {}; listGen++; }
// A page waiting for its lists shows a short "Loading…" and hides its content, rather than drawing as if they were empty
// (which also keeps the last person's page out of sight right after a sign-in on a shared device).
function showListsWait(view, on) {
    const sec = $(`view-${view}`);
    if (!sec) return;
    sec.classList.toggle("lists-wait", on);
    let note = sec.querySelector(":scope > .lists-wait-note");
    if (on && !note) { note = document.createElement("div"); note.className = "lists-wait-note empty-state"; sec.appendChild(note); }
    if (on) paintListsWait(view);
    if (!on && note) note.remove();
}
// v7.2: the percentage is how many of the lists this page waits for have really answered.
function listsProgress(view) {
    const need = viewLists(view).filter(n => listOn.has(n));
    return { done: need.filter(n => !(listWaiting[n] > 0)).length, total: need.length };
}
function paintListsWait(view) {
    const note = document.querySelector(`#view-${view} > .lists-wait-note`);
    if (!note) return;
    const { done, total } = listsProgress(view), pct = total ? Math.floor(done * 100 / total) : 0;
    note.innerHTML = `<div>Loading… ${pct}%</div><div class="progress" style="justify-content:center;margin-top:.5rem"><span class="bar"><span style="width:${pct}%"></span></span></div><div class="muted small">${done} of ${total} lists ready</div>`;
}
Object.entries(VIEWS).forEach(([v, d]) => {
    const draw = d.render;
    d.render = () => { const wait = viewWaiting(v); showListsWait(v, wait); if (!wait) draw(); };
});

// ---------- R4: bounded queries ----------
// A person's own lists are bounded to recent and open records. A bounded query that needs a new composite index
// (firestore.indexes.json) falls back to the old, unbounded one while that index is missing or still building
// (Firestore answers failed-precondition): once per query shape, for the rest of this page's life, so an upload made
// before the owner creates the indexes costs what v6.7 cost and never loops or shows staff a raw error.
const MY_REPORTS_DAYS = 90;
const indexMissing = new Set();
const boundKey = (col, q) => col + JSON.stringify(((q && q.where) || []).map(w => [w[0], w[1]]));
const missingIndex = (col, q, err) => {
    if (!err || err.code !== "failed-precondition") return false;
    const key = boundKey(col, q);
    if (!indexMissing.has(key)) { indexMissing.add(key); console.warn(`Index for ${col} not ready yet; using the older, larger query.`); }
    return true;
};
// onOld: called when the old query is used instead.
function watchBounded(col, q, oldQ, cb, onErr, onOld) {
    let unsub = null, stopped = false;
    const start = (query, last) => {
        unsub = store.watchCol(col, query, cb, err => {
            if (!last && !stopped && missingIndex(col, query, err)) { try { unsub(); } catch (e) { /* already ended */ } if (onOld) onOld(); return start(oldQ, true); }
            if (onErr) onErr(err);
        }, true);      // true: also told when the database confirms an empty list, or a page opened with a poor signal says "Loading…" for ever
    };
    if (oldQ && indexMissing.has(boundKey(col, q))) { if (onOld) onOld(); start(oldQ, true); }
    else start(q, !oldQ);
    return () => { stopped = true; if (unsub) unsub(); };
}
async function getBounded(col, q, oldQ) {
    if (oldQ && indexMissing.has(boundKey(col, q))) return store.getAll(col, oldQ);
    try { return await store.getAll(col, q); }
    catch (err) { if (oldQ && missingIndex(col, q, err)) return store.getAll(col, oldQ); throw err; }
}

// Ticks load only while Inventory Check is open (switchView starts / stops them), and (v7.2) only for the round on screen.
// They come as a few shared records per round (rack.js › tickShard); `checks` holds them as `${roundId}_${assetId}` -> tick.
let ticksUnsub = null, ticksKey = "", ticksAnswered = "";
const ticksReady = id => ticksAnswered === id;
function tickMap(rows) {
    const next = {};
    rows.forEach(d => Object.entries(d.ticks || {}).forEach(([assetId, t]) => {
        const k = `${d.roundId}_${assetId}`;
        if (!next[k] || String(t.at) > String(next[k].at)) next[k] = { roundId: d.roundId, assetId, ...t };
    }));
    return next;
}
function syncTicks() {
    const r = currentView === "check" ? curRound() : null, key = r ? r.id : "";
    if (key === ticksKey && (ticksUnsub || !key)) return;
    stopTicks();
    ticksKey = key;
    if (!key) return;
    ticksUnsub = store.watchCol("checkTicks", { where: [["roundId", "==", key]] }, rows => {
        if (key !== ticksKey) return;
        const next = tickMap(rows), first = ticksAnswered !== key, was = checks;
        // this person's ticks that are not saved yet stay as they made them
        [tickSaving, tickWaiting].forEach(m => m.forEach((x, k) => { if (x.r.id === key) next[k] = { roundId: key, assetId: x.id, ...x.t }; }));
        checks = next; ticksAnswered = key;
        if (currentView !== "check") return;
        if (first) return renderCheck();
        // v7.2: only the rows whose tick changed are redrawn
        const same = (a, b) => !!(a && a.checked) === !!(b && b.checked) && (!a || !b || a.at === b.at);
        const ids = [...new Set([...Object.keys(was), ...Object.keys(next)])].filter(k => !same(was[k], next[k])).map(k => k.slice(key.length + 1));
        if (ids.length) paintTicks(ids);
    }, err => { console.error(err); toast(`Couldn't load check ticks: ${friendlyError(err)}`, "err"); });
}
function reloadTicks() { stopTicks(); syncTicks(); if (currentView === "check") renderCheck(); }
function stopTicks() {
    if (ticksUnsub) { try { ticksUnsub(); } catch (e) { /* ignore */ } ticksUnsub = null; }
    ticksKey = ""; ticksAnswered = "";
    checks = {};
}

function stopData() {
    dataUnsubs.forEach(u => { try { u(); } catch (e) { /* ignore */ } });
    dataUnsubs = [];
    netReset(); gdPeopleReset();          // the IP ranges and Manage guides' people were asked for among these: they are asked for again
    resetLists(); stockWaiters.splice(0).forEach(f => f()); stockHeld = 0;
    stopTicks();
    Hidden.reset(); stopMyBooks();
    stopMyJobs(); myJobsDone = null; myAvailLive = []; myJobsLive = []; myOld = new Map();
    stopToday();
    stopAvailGrid();
    stopMonthJobs();
}

// A list changed (named as in VIEW_LISTS): refresh the menu badges and the page on screen only if they show that list (F1).
// No name = both, as before (any list not yet named, and when unsure).
function dataChanged(list) {
    if (typeof resetSearchCache === "function") resetSearchCache();
    if (!list || viewUses("nav", list)) renderNavBadges();
    if (!list || viewUses(currentView, list)) requestRender();
}

// F1: the page is not rebuilt (which would replace its boxes and buttons) while a pop-up or the Import dialog is open, while
// an import runs, or under someone using a box the page drew: a catalogue edit cell or a box with something typed in it
// wait until left (as the catalogue cells did before); any other box holds the page for 5 s after its last use (8 s for a
// drop-down) so the page still catches up when someone leaves the cursor in it. The page is drawn as soon as that ends.
const pageFields = "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=file]):not([type=hidden]):not([readonly]), textarea:not([readonly]), select:not([disabled])";
const fixedFields = new WeakSet(document.querySelectorAll("input, select, textarea"));   // index.html's own boxes are never redrawn
const FIELD_BUSY_MS = 5000, SELECT_BUSY_MS = 8000;
let fieldUsed = null, fieldUsedAt = 0;
["keydown", "input", "pointerdown", "focusin", "change"].forEach(t => document.addEventListener(t, e => { if (e.target && e.target.matches && e.target.matches(pageFields)) { fieldUsed = e.target; fieldUsedAt = Date.now(); } }, true));
const typedIn = a => a.tagName === "SELECT" ? [...a.options].some(o => o.selected !== o.defaultSelected) : a.value !== a.defaultValue;
function renderBlocked() {
    if (document.querySelector(".modal-backdrop:not(.hidden)")) return true;
    if (typeof importRunning !== "undefined" && importRunning) return true;
    const a = document.activeElement;
    if (!(a && a.matches && a.matches(pageFields) && !fixedFields.has(a) && a.closest && (a.closest(`#view-${currentView}`) || a.closest(".asset-zone")))) return false;
    if (a.closest(".asset-zone") || typedIn(a)) return true;
    return a === fieldUsed && Date.now() - fieldUsedAt < (a.tagName === "SELECT" ? SELECT_BUSY_MS : FIELD_BUSY_MS);
}
let blockedTimer = 0;
function renderWhenFree() {
    if (blockedTimer) return;
    blockedTimer = setInterval(() => {
        if (!pendingRender || !profile || !appRunning) { clearInterval(blockedTimer); blockedTimer = 0; return; }
        if (!renderBlocked()) { clearInterval(blockedTimer); blockedTimer = 0; requestRender(); }
    }, 300);
}
// Catch up the moment the box is left or the pop-up closes (the timer above is the fallback).
const renderIfFree = () => { if (pendingRender && !renderBlocked()) requestRender(); };
document.addEventListener("focusout", () => setTimeout(renderIfFree, 0));
if (window.MutationObserver) {
    const mo = new MutationObserver(renderIfFree);
    ["modal-host", "dialog-host"].forEach(id => { const el = $(id); if (el) mo.observe(el, { childList: true }); });
    ["asset-modal", "import-modal"].forEach(id => { const el = $(id); if (el) mo.observe(el, { attributes: true, attributeFilter: ["class"] }); });
}

// Escape and the phone's Back button close what is on top, one at a time. A form with something typed in it asks first.
function closeTop() {
    if ($("upkeep-screen")) return;        // Maintenance in progress covers the page: Escape or Back closes nothing that the person cannot see
    if ($("dialog-host").innerHTML) {
        const b = $("dlg-cancel"), i = $("dlg-input"), say = $("dlg-err");
        // a reason that was typed isn't dropped by one press on Back
        if (i && say && i.value.trim() && i.value !== i.defaultValue && !i.dataset.back) { i.dataset.back = "1"; i.addEventListener("input", () => { delete i.dataset.back; }, { once: true }); say.textContent = "Press Back once more to leave without saving what you typed."; say.classList.remove("hidden"); return; }
        if (b) b.click();
    }
    else if ($("dyn-modal")) leaveModal();
    else if (Pack.isOpen()) Pack.close(true);
    else if (!$("asset-modal").classList.contains("hidden")) leaveModal($("asset-modal"), closeModal);
    else if (!$("import-modal").classList.contains("hidden")) closeImportModal();
    else if ($("app-screen").classList.contains("nav-open")) { $("app-screen").classList.remove("nav-open"); $("nav-open").focus(); }
}

function requestRender(force) {
    if (!profile || !appRunning) return;
    if (!force && renderBlocked()) { pendingRender = true; renderWhenFree(); if (currentView === "catalogue") renderOpsStrip(); return; }
    pendingRender = false;
    if (force) { cancelAnimationFrame(renderFrame); renderFrame = 0; renderView(currentView); return; }
    // Several updates often arrive together (a save, its bundle, the change log): draw once per frame.
    if (!renderFrame) renderFrame = requestAnimationFrame(() => { renderFrame = 0; if (profile && appRunning) renderView(currentView); });
}
let renderFrame = 0;

function renderView(v) {
    const d = VIEWS[v];
    if (d && d.render) d.render();
}

function renderAll() { renderNavBadges(); requestRender(true); }

// =====================================================================
// NAVIGATION
// =====================================================================
// v5.6: each page remembers where it was scrolled to for 10 minutes (the page itself, not a refresh).
const SCROLL_KEEP_MS = 10 * 60 * 1000;
const viewScroll = {};     // view -> { y, at }
const phoneLayout = () => !!(window.matchMedia && window.matchMedia("(max-width: 900px)").matches);
const getScrollY = () => phoneLayout() ? window.scrollY : $("main").scrollTop;
const setScrollY = y => { if (phoneLayout()) window.scrollTo(0, y); else $("main").scrollTop = y; };
// Frozen bars sit under the phone top bar; the page's own bar height lets a second bar (search row) stack below it.
function syncStick() {
    const root = document.documentElement, tb = document.querySelector(".topbar");
    root.style.setProperty("--stick-top", phoneLayout() && tb ? tb.offsetHeight + "px" : "0px");
    const v = document.querySelector(".view:not(.hidden)"), st = v && v.querySelector(".stick");
    root.style.setProperty("--stick-h", st ? st.offsetHeight + "px" : "0px");
}
window.addEventListener("resize", syncStick);

// v5.16 iPad: when the on-screen keyboard opens, Safari shrinks only the visible area and pans the page to the focused box, which left the
// page and the taps out of step (a tap picked the top or bottom row). While the keyboard is up, the app is sized to the visible area,
// the page is kept at the top, and the focused box is scrolled into view inside the page area.
let kbWasUp = false;
function syncViewport() {
    const vv = window.visualViewport, root = document.documentElement;
    if (!vv || phoneLayout()) { root.style.removeProperty("--app-h"); kbWasUp = false; return; }
    const kb = window.innerHeight - vv.height > 120;
    if (kb) {
        root.style.setProperty("--app-h", vv.height + "px");
        if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);
        const a = document.activeElement;
        if (!kbWasUp && a && a.closest && a.closest("#main") && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) setTimeout(() => { try { a.scrollIntoView({ block: "center" }); } catch (e) { /* ignore */ } }, 50);
    } else root.style.removeProperty("--app-h");
    kbWasUp = kb;
}
if (window.visualViewport) { window.visualViewport.addEventListener("resize", syncViewport); window.visualViewport.addEventListener("scroll", () => { if (kbWasUp) syncViewport(); }); }
if (window.ResizeObserver) { try { const ro = new ResizeObserver(syncStick); document.querySelectorAll(".view .stick").forEach(el => ro.observe(el)); } catch (e) { /* ignore */ } }

function switchView(view, silent) {
    if (!canOpenView(view)) view = firstView();
    if (appRunning && currentView && currentView !== view && $("main")) viewScroll[currentView] = { y: getScrollY(), at: Date.now() };
    // Big trees are redrawn on entry anyway; don't keep thousands of hidden rows in the page.
    if (currentView !== view) ["rack", "check"].forEach(v => { if (v === currentView && v !== view && $(`${v}-container`)) $(`${v}-container`).innerHTML = ""; });
    if (editMode && currentView !== view) { editMode = false; try { localStorage.setItem("sb_edit_" + authUser.uid, "0"); } catch (e) { /* ignore */ } renderEditToggle(); }
    if (view !== "guides" && typeof gdCloseReader === "function") gdCloseReader(false);
    currentView = view;
    if (view !== "check") flushTicks();   // v7.2: ticks still waiting are saved when the page is left
    needLists(view);
    followStock(view);
    syncTicks();
    syncToday();
    const d = VIEWS[view];
    const panel = d.placeholder ? "placeholder" : view;
    document.querySelectorAll(".view").forEach(s => s.classList.toggle("hidden", s.id !== `view-${panel}`));
    document.querySelectorAll(".nav-item").forEach(n => n.classList.toggle("active", n.dataset.view === view));
    paintTabbar();
    if (d.placeholder) $("placeholder-title").textContent = d.placeholder;
    if (location.hash !== "#" + view) history.replaceState(history.state, "", "#" + view);
    $("app-screen").classList.remove("nav-open");
    if (view === "branding") brandDraft = null;
    renderView(view);
    syncStick();
    if (!silent) {
        const keep = viewScroll[view], y = keep && Date.now() - keep.at < SCROLL_KEEP_MS ? keep.y : 0;
        setScrollY(y);
        // lists draw in over the next frames; put the page back once they have their height
        if (y) { requestAnimationFrame(() => { if (currentView === view) { setScrollY(y); syncStick(); requestAnimationFrame(() => { if (currentView === view) setScrollY(y); }); } }); }
    }
    if (appRunning) StartWatch.started(true);   // v6.8 (H11c): the first page is drawn, so start-up went through
}

function setBadge(id, n, info) {
    const b = $(id);
    if (!b) return;
    b.textContent = n;
    b.classList.toggle("hidden", !n);
    b.classList.toggle("info", !!info);
}

function renderNavBadges() {
    if (!profile) return;
    setBadge("badge-maintenance", can("maintenance", "verify") ? visibleTickets().filter(t => t.stage === "request").length : 0);
    setBadge("badge-loans", can("loans", "manage") ? loans.filter(l => l.status === "requested" || l.status === "returnRequested").length
        : loans.filter(l => loanMine(l) && l.status === "approved").length, !can("loans", "manage"));
    setBadge("badge-check", can("check", "review") ? discrepancies.filter(d => d.status === "pending").length : 0);
    setBadge("badge-shows", shows.filter(s => s.status === "out" && (s.createdByUid === authUser.uid || onShowCrew(s))).length, true);
    setBadge("badge-avail", (can("avail", "edit") ? unseenBookings().length + pendingAsks().length : 0) + availAlerts(), true);
    setBadge("badge-users", isAdmin() || coTool("approve") ? users.filter(u => u.status === "pending").length : 0);
    paintTabbar();
}

// =====================================================================
// BRANDING (applied everywhere: sidebar, topbar, login, tab title, favicon)
// =====================================================================
function applyBranding() {
    const name = appName();
    const brand = settings.app || settings.brand || {}, logo = brand.logo;
    document.querySelectorAll(".brand-name-text").forEach(el => { if (!el.closest(".brand-editor")) el.textContent = name; });
    document.querySelectorAll(".brand-mark").forEach(m => {
        if (m.closest(".brand-editor")) return;
        const img = m.querySelector(".brand-logo"), ini = m.querySelector(".brand-initials");
        if (!img || !ini) return;
        m.classList.toggle("has-logo", !!logo);
        img.classList.toggle("hidden", !logo);
        if (logo) img.src = logo; else img.removeAttribute("src");
        ini.classList.toggle("hidden", !!logo);
        ini.textContent = initials(name);
    });
    // v7.0: the roster colours (free / soft-booked / confirmed) can be changed by an Admin in Settings > Colours.
    { const ac = brand.appColors || {}, root = document.documentElement.style;
      [["A", "--av-a"], ["S", "--av-s"], ["C", "--av-c"]].forEach(([k, v]) => { const own = /^#[0-9a-fA-F]{6}$/.test(ac[k] || ""); if (own) { root.setProperty(v, ac[k]); root.setProperty(v + "-ink", inkOn(ac[k])); } else { root.removeProperty(v); root.removeProperty(v + "-ink"); } }); }
    document.title = `${name} · Gear, Shows & Crew`;
    // iPhone "Add to Home Screen" uses these at the moment it's added: the branded logo and name.
    if ($("apple-icon")) $("apple-icon").href = logo || "icons/apple-touch-icon.png";
    const appTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (appTitle) appTitle.content = name;
    let fav = $("favicon");
    if (!fav) { fav = document.createElement("link"); fav.id = "favicon"; fav.rel = "icon"; document.head.appendChild(fav); }
    fav.href = logo || `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#6cc1ea"/><text x="32" y="42" font-family="Arial" font-weight="700" font-size="26" text-anchor="middle" fill="#0d1b24">${initials(name)}</text></svg>`)}`;
}

// =====================================================================
// SHEETS BACKUP STATUS
// =====================================================================
function renderBackupBadge(s) {
    const el = $("backup-badge");
    if (!el) return;
    const set = (text, cls, title) => { el.textContent = text; el.className = "status-dot " + cls; el.title = title; };
    if (s.demo) return set("Backup: demo", "off", "Sheets backup is off in demo mode");
    if (!s.enabled) return set("Backup: off", "off", "Set sheetsWebAppUrl in js/config.js to turn on the Google Sheets backup");
    if (s.error) return set(`Backup: retrying (${s.pending})`, "err", `Last error: ${s.error}. Your changes are queued on this device and will be retried.`);
    if (s.pending || s.busy) return set(`Backup: sending ${s.pending}`, "warn", "Sending changes to Google Sheets");
    if (s.left) return set(`Backup: ${s.left} left out`, "warn", `This device had too many changes waiting for the backup Sheet, so ${s.left === 1 ? "1 is" : `${s.left} are`} not in it. Nothing is lost in the app. Ask an Admin to press Full backup, which brings every asset; the nightly backup of everything has the rest.`);
    if (s.parked) return set(`Backup: ${s.parked} set aside`, "warn", `The backup Sheet refused ${s.parked === 1 ? "1 change" : `${s.parked} changes`} ${Backup.MAX_TRIES} times, so ${s.parked === 1 ? "it was" : "they were"} set aside to let the rest through. Nothing is lost in the app: ${s.parked === 1 ? "it is" : "they are"} tried again each time you open it. If this stays, tell an Admin.`);
    set("Backup: OK", "ok", s.lastOk ? `Last backup ${sgtClock(s.lastOk)}` : "Google Sheets backup is on");
}
const sgtClock = iso => new Date(iso).toLocaleTimeString("en-SG", { timeZone: "Asia/Singapore", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) + " SGT";

async function backupNow() {
    if (!isAdmin() && !coTool("fullBackup")) return;
    if (!Backup.enabled()) return toast("Sheets backup is not configured");
    if (!(await uiConfirm({ title: "Full backup to Google Sheets?", confirmText: "Back up now",
        message: `Rewrites the Inventory tab of the backup Sheet with all ${invLoaded ? inventory.length + " " : ""}current assets.` }))) return;
    Backup.snapshot();   // only the request: the script reads the whole inventory from the database itself
    toast("Full inventory snapshot queued for Google Sheets");
}

// What a "Backup now" came to, from the script's answer (an older script gives no count, so none is made up).
// Also kept on the button's tooltip, since the answer can come after the message has gone. A full backup that was
// given up, or that found assets stored twice, stays on screen until closed: the Admin has something to do.
function reportSnapshot(r) {
    const why = String(r.error || "the backup Sheet refused it");
    const twice = r.ok && r.twice ? ` ${r.twice === 1 ? "1 asset is" : `${r.twice} assets are`} stored twice in the stock bundles (the newer copy was kept): run Rebuild bundles in Settings.` : "";
    const gaveUp = () => { const w = why.replace(/\s*It will try again in a minute\.?\s*$/, ""); return `Full backup stopped after ${Backup.SNAP_TRIES} tries: ${w}${/press Full backup again/i.test(w) ? "" : " Press Full backup again later."}`; };
    const msg = !r.ok ? (r.gaveUp ? gaveUp() : `Full backup did not run: ${why}`)
        : r.count !== undefined ? `Full backup done: ${Number(r.count).toLocaleString("en-SG")} assets at ${sgtClock(r.at || new Date().toISOString())}.${twice}`
        : "Full backup sent to the backup Sheet";
    toast(msg, r.ok ? "" : "err", r.gaveUp || twice ? Infinity : r.ok ? undefined : 8000);
    if ($("backup-now")) $("backup-now").title = msg;
}

// =====================================================================
// THEME (light / dark). Follows the device until the person picks one; the choice is kept per browser.
// =====================================================================
function currentTheme() {
    const t = document.documentElement.getAttribute("data-theme");
    if (t === "light" || t === "dark") return t;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
function applyThemeUi() {
    const t = currentTheme();
    document.querySelectorAll("[data-theme-toggle]").forEach(b => {
        b.querySelector(".theme-ico").textContent = t === "dark" ? "☀" : "☾";
        const l = b.querySelector(".theme-label");
        if (l) l.textContent = t === "dark" ? "Light mode" : "Dark mode";
        b.title = `Switch to ${t === "dark" ? "light" : "dark"} mode`;
        b.setAttribute("aria-label", b.title);
    });
}
function toggleTheme() {
    const next = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("sb_theme", next); } catch (e) { /* ignore */ }
    applyThemeUi();
}
function initTheme() {
    try { const t = localStorage.getItem("sb_theme"); if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t); } catch (e) { /* ignore */ }
    document.querySelectorAll("[data-theme-toggle]").forEach(b => b.addEventListener("click", toggleTheme));
    if (window.matchMedia) { const mq = window.matchMedia("(prefers-color-scheme: light)"); if (mq.addEventListener) mq.addEventListener("change", applyThemeUi); }
    applyThemeUi();
}

// The condition dropdowns that live in the page (filter + asset form); rebuilt when the list changes.
function fillConditionSelects() {
    const f = $("filter-condition"), form = $("form-condition");
    const keep = [f.value, form.value];
    const opts = CONDITIONS.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    f.innerHTML = `<option value="ALL">All conditions</option>` + opts;
    form.innerHTML = opts;
    if (keep[0] && [...f.options].some(o => o.value === keep[0])) f.value = keep[0];
    if (keep[1] && [...form.options].some(o => o.value === keep[1])) form.value = keep[1];
}

// =====================================================================
// BOOT
// =====================================================================
function boot() {
    initTheme();
    // B8: Google's sign-in library didn't load (no signal, or a network that blocks it). The app says so; it never opens the demo instead.
    if (!store) {
        showScreen("gate"); StartWatch.started();
        $("gate-icon").textContent = "📡"; $("gate-title").textContent = "Can't reach the database";
        $("gate-text").textContent = "Check your connection, then try again. Nothing is lost.";
        const b = $("gate-signout"); b.textContent = "Try again"; b.removeAttribute("data-on-click"); b.addEventListener("click", () => location.reload());
        window.addEventListener("online", () => location.reload());
        return;
    }
    fillConditionSelects();

    Combo.init();
    registerComboSources();

    document.querySelectorAll(".seg-tab").forEach(b => b.addEventListener("click", () => setAuthTab(b.dataset.tab)));
    $("auth-form").addEventListener("submit", handleAuthSubmit);
    $("pwc-form").addEventListener("submit", handlePwChange);
    $("verify-check").addEventListener("click", checkVerified);
    $("verify-resend").addEventListener("click", resendVerification);
    $("verify-demo").addEventListener("click", () => { store.demoVerify(); checkVerified(); });
    $("forgot-link").addEventListener("click", handleForgot);
    document.querySelectorAll(".nav-item").forEach(a => a.addEventListener("click", e => { e.preventDefault(); switchView(a.dataset.view); }));
    window.addEventListener("hashchange", () => { const v = location.hash.replace("#", ""); if (appRunning && v !== currentView && VIEWS[v]) switchView(v); });
    $("nav-open").addEventListener("click", () => $("app-screen").classList.add("nav-open"));
    $("nav-scrim").addEventListener("click", () => $("app-screen").classList.remove("nav-open"));
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("dialog-host").innerHTML) closeTop(); });
    PhoneBack.start();
    watchTyping($("asset-modal"));

    if (store.mode === "demo") {
        $("demo-box").classList.remove("hidden");
        $("mode-note").innerHTML = FORCE_DEMO
            ? `Running on <b>offline demo data</b> - nothing is saved. <a href="${location.pathname}">Switch to live</a>`
            : `Firebase didn't load - running on offline demo data.`;
        document.querySelectorAll("[data-demo]").forEach(b => b.addEventListener("click", () => {
            $("auth-email").value = b.dataset.demo;
            $("auth-password").value = "123";
            setAuthTab("signin");
            $("auth-form").requestSubmit();
        }));
    }

    // Branding is readable before sign-in so the login screen shows the right name and logo.
    startBrand();
    applyBranding();
    checkClock();
    if ($("auth-own")) { $("auth-own").checked = ownDevice(); $("auth-own").addEventListener("change", e => lsSet(OWN_KEY, e.target.checked ? "1" : null)); }

    store.onAuth(async user => {
        teardown();
        authUser = user;
        // Nobody signed in, or someone else than last time: what the last person's app kept here goes, unless it is their own phone.
        if (!user ? !ownDevice() && lsGet(LAST_KEY) : lsGet(LAST_KEY) && lsGet(LAST_KEY) !== user.uid) await wipeDevice(!user);
        // X7.1: on a shared device the signed-out person's "new bookings seen" marks and favourites/venue memory go too (they only show the
        // person's own bookings). Unsent booking notices, the summary emails still to send, the gear lists still to update, and unsaved
        // pack-down ticks / check places stay: losing them would lose work.
        if (!user && !ownDevice() && lsGet(LAST_KEY)) ["sb_av_seen_", "sb_fav_", "sb_venue_"].forEach(p => lsSet(p + lsGet(LAST_KEY), null));
        if (user) dayStore.keepOnly(user.uid);
        if (user) lsSet(LAST_KEY, user.uid);        // stays after a sign-out, so the next person is known to be someone else
        if (authUser !== user) return;
        if (!user) { currentView = "today"; history.replaceState(history.state, "", location.pathname + location.search); PhoneBack.sync(); showScreen("login"); return; }
        showScreen("loading");
        loadStep(15, "Signed in");
        watchProfile(user);
    });

    if ($("auth-fulltime")) $("auth-fulltime").addEventListener("change", syncFullTimeTick);
    setAuthTab("signin");
    Backup.init(store, cacheLookup, renderBackupBadge, reportSnapshot);
    window.addEventListener("online", () => { Backup.flush(); if (appRunning) ListCrew.again(); });
    setTimeout(() => Backup.flush(), 3000);
}

boot();

// =====================================================================
// v6.8 (H11d): A NEW VERSION WAS UPLOADED while the app is open. When the tab comes back into view (at most every 30
// minutes) js/version.js, the one place the version is written, is fetched fresh: one small file from the site, no
// database read. A different number offers a Reload. Never by itself and never in the way: someone may be typing or
// importing. Only on the live site (store.mode "cloud"); the checks call checkNewVersion(true). Offline: asked next time.
// =====================================================================
const VERSION_CHECK_MS = 30 * 60 * 1000;
let versionCheckedAt = Date.now();
async function checkNewVersion(force) {
    if (!force && (store.mode !== "cloud" || document.hidden || Date.now() - versionCheckedAt < VERSION_CHECK_MS)) return false;
    versionCheckedAt = Date.now();
    try {
        const r = await fetch("js/version.js", { cache: "no-store" });
        const m = r.ok && (await r.text()).match(/APP_VERSION\s*=\s*"(\d+\.\d+\.\d+)"/);
        if (m && m[1] !== APP_VERSION) { showUpdateBar(); return true; }
    } catch (e) { /* offline: asked again next time */ }
    return false;
}
function showUpdateBar() {
    if ($("update-bar")) return;
    const el = document.createElement("div");
    el.id = "update-bar"; el.className = "idle-warn"; el.setAttribute("role", "status");
    el.style.cssText = "bottom:auto;top:1.2rem;border-color:var(--accent)";      // above the sign-out warning when both show
    el.innerHTML = `<span>A new version of the app is ready.</span><button type="button" class="btn btn-primary btn-sm" id="update-bar-reload">Reload</button>`;
    document.body.appendChild(el);
    // N-B-1: Reload with a form that has typed text in it would throw that text away; it waits until the form is saved or closed
    $("update-bar-reload").addEventListener("click", () => {
        if (formTyped($("dyn-modal")) || formTyped($("asset-modal"))) return toast("Save or close what you typed first, then press Reload.", "err");
        location.reload();
    });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkNewVersion(); });

// Phone app (PWA, v5.3): sw.js keeps a copy of the app's files so it opens fast and can be installed.
// Only on the live https site (or with ?sw for testing), so local demo runs never get a stale copy.
if ("serviceWorker" in navigator && (location.protocol === "https:" || /[?&]sw\b/.test(location.search)))
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(err => console.warn("Service worker not registered:", err)));
