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
        "admin.js": () => typeof renderUsers };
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
    users: { admin: true, also: () => coTool("resetPw"), render: renderUsers },
    branding: { admin: true, also: () => coTool("conditions"), render: renderBranding },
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
async function doSignOut() {
    try { await Promise.race([Roster.flush(true), new Promise(r => setTimeout(r, 2500))]); } catch (e) { /* kept on the device */ }
    idleForget(); gdWipe(); store.signOut();
}

// ---------- auto sign-out when idle (v5.4) ----------
// Last activity sits in localStorage, so every open tab shares it (busy in one tab = active in all).
// The Admin picks the time in Settings (settings/app idleMinutes: 0 = off, default 15).
const IDLE_KEY = "sb_last_active", IDLE_WARN_MS = 60 * 1000, IDLE_OPTIONS = [0, 10, 15, 30, 60];
let idleMem = Date.now(), idleWrote = 0, idleTick = null;
const idleMinutes = () => { const m = settings.app && settings.app.idleMinutes; return m === 0 ? 0 : (+m > 0 ? +m : 15); };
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
    if (!appRunning || !mins || (typeof importRunning !== "undefined" && importRunning)) return idleWarn(0);
    const left = mins * 60000 - (Date.now() - idleLast());
    if (left <= 0) return idleSignOut(mins);
    idleWarn(left <= IDLE_WARN_MS ? left : 0);
}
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
function idleSignOut(mins) {
    idleWarn(0); idleForget();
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
    stopData();
    if (profileUnsub) { profileUnsub(); profileUnsub = null; }
    profile = null; inventory = []; tickets = []; loans = []; liveLoans = []; oldLoans = []; oldLoansAt = 0; shows = []; showsOld = []; showsOldAt = 0; availMine = []; softAlerts = []; bookingBannerShown = false; { const bb = document.getElementById("booking-bar"); if (bb) bb.remove(); } myPrefs = {}; reminders = []; askToastShown = false; availMonth = ""; availTab = "mine"; crewRoleMap = {}; myJobs = []; showOpen.clear(); stopAvailGrid(); stopMonthJobs(); settings.rosterLists = null; settings.availability = null; checks = {}; audits = []; discrepancies = []; logs = []; users = [];
    settings.roles = null; settings.venues = null; settings.conditions = null; netReset(); gdReset(); applyConditions(null); selectedRound = null;
    auditsLive = []; resetRoundHistory();   // R3 (rack.js): the finished rounds loaded for History are this person's
    Roster.reset();   // H4: the Shows Sheet queue in memory is this person's; their copy on the device waits for their next sign-in
    unfinishedSaves.clear();   // B6 (v5.26 H4): the rest of a stopped save is this person's; it never carries over to the next sign-in
    Object.keys(viewScroll).forEach(k => delete viewScroll[k]);
    appRunning = false; permKey = ""; invLoaded = false; editMode = false; brandDraft = null;
    openDrawers.clear();
    closeModal(); closeImportModal(); closeDynModal();
    $("dialog-host").innerHTML = "";
    const ts = $("toast-stack"); if (ts) ts.innerHTML = "";
    $("auth-password").value = "";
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
    await store.changePassword(cur, next);
    const ops = [{ op: "update", col: "users", id: authUser.uid, data: { mustChangePassword: false, passwordChangedAt: nowIso() } }];
    await store.commit(ops);
    if (!forced) await commitOps([makeLog("Password changed", { label: myEmail() }, [], "Changed by the user")]).catch(() => {});
}

function showPwChange() {
    const f = $("pwc-form");
    f.reset();
    $("pwc-error").classList.add("hidden");
    $("pwc-email").textContent = (profile && profile.email) || "";
    showScreen("pwchange");
    focusSoon($("pwc-temp"), 30);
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
            root.querySelector("#cp-form").addEventListener("submit", async e => {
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
    if (p.status !== "active") {
        stopData(); appRunning = false;
        return showGate("⛔", p.status === "rejected" ? "Sign-up not approved" : "Account disabled", "Contact your System Admin if you think this is a mistake.");
    }
    if (p.mustChangePassword) {
        stopData(); appRunning = false;
        return showPwChange();
    }
    // Restart subscriptions only when something that changes *what we query* changes.
    const key = JSON.stringify([p.role, p.viewCats || [], effectivePerm(p)]);
    if (!appRunning || key !== permKey) { permKey = key; startApp(); }
    else { applyRoleVisibility(); renderAll(); }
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
    Roster.resume();  // R1: send any Shows Sheet redraw or booking email still waiting from this person's last visit
    Backup.flush();   // v6.7: send what this person still has waiting from an earlier visit (their own list)
    store.commit([{ op: "update", col: "users", id: authUser.uid, data: { lastSeen: nowIso() } }]).catch(() => {});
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
    show(".sheetimport-only", can("catalogue", "import") && can("catalogue", "addDetailed"));
    show(".sheetimport-only-general", can("catalogue", "import") && can("catalogue", "addDetailed") && can("catalogue", "addGeneral"));
    show(".exporter-only", can("catalogue", "export"));
    show(".logpdf-only", can("logs", "pdf"));
    show(".rounds-only", can("check", "rounds"));
    show(".history-only", can("check", "history"));
    show(".shows-all-only", can("shows", "viewAll"));
    show(".maint-submit-only", can("maintenance", "submit"));
    show(".loan-request-only", can("loans", "request"));
    show(".show-signout-only", can("shows", "signOut"));
    document.querySelectorAll(".nav-item").forEach(a => a.classList.toggle("hidden", !canOpenView(a.dataset.view)));
    document.querySelectorAll(".nav-group").forEach(g => g.classList.toggle("hidden", !g.querySelector(".nav-item:not(.hidden), .gd-nav-item")));
    $("backup-now").classList.toggle("hidden", !(isAdmin() && Backup.enabled()));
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
    invLoaded = false; invError = false;
    setSync(store.mode === "cloud" ? "connecting" : "demo");
    const onErr = what => err => { console.error(what, err); toast(`Couldn't load ${what}: ${friendlyError(err)}`, "err"); };
    const sub = (col, q, cb, what) => dataUnsubs.push(store.watchCol(col, q, cb, onErr(what)));
    const uid = authUser.uid;
    // R2: most lists below are only declared here (lazy), under the same conditions as before, so a list is never
    // started for someone the rules refuse. Its listener starts the first time a page that shows it (VIEW_LISTS) or the
    // menu badges need it, and then stays on until sign-out. A page waits with "Loading…" for its lists' first answer.
    const lazy = (name, start) => { listStart[name] = start; };
    // oldQ (R4): the query used before the list was bounded, kept as the fallback while its new index is missing.
    const live = (name, col, q, cb, what, oldQ, onOld) => {
        const done = listPart(name);
        // H13: an empty answer from this device's own memory (offline, never loaded here) keeps "Loading…"; one with rows,
        // a server answer or an error ends it.
        dataUnsubs.push(watchBounded(col, q, oldQ, (rows, fromCache) => { cb(rows); if (!fromCache || rows.length) done(); }, err => { onErr(what)(err); done(); }, onOld));
    };
    const doc = (name, id, cb) => {
        const done = listPart(name);
        dataUnsubs.push(store.watchDoc("settings", id, d => { cb(d); done(); }, () => done()));
    };
    const people = (all, what) => () => {
        const done = listPart("users");
        dataUnsubs.push(People.watch(store, { all, pending: all && isAdmin() }, rows => { users = rows; dataChanged("users"); done(); }, err => { onErr(what)(err); done(); }));   // H12
    };

    // Row-level visibility: restricted users only subscribe to their categories (the rules require it).
    const cats = pList("viewCats");
    // Inventory comes from the bundles + this browser's saved copy (bundles.js); restricted people only get their categories.
    // It starts at once: pick lists, pop-ups and the backup read it from every page.
    Bundles.setTrusted(() => isAdmin());
    const projectKey = (window.APP_CONFIG && APP_CONFIG.firebase && APP_CONFIG.firebase.projectId) || "";
    // H9: stock is a waited list too: pages that show it say "Loading…" until its first answer (or error), never an empty page.
    const invDone = listPart("inventory");
    dataUnsubs.push(Bundles.watchInventory(store, { uid, cats: isAdmin() ? [] : cats, projectKey }, (rows, info) => {
        inventory = rows; invLoaded = true; invError = false; bundlesLegacy = !!(info && info.legacy);
        if (!(info && info.fromCache && !rows.length)) invDone();   // H13, as for the lists below
        if (bundlesLegacy && isAdmin() && !bundleTipShown) { bundleTipShown = true; toast("Inventory bundles aren't built yet. Build them in Settings › Inventory bundles to keep reads low."); }
        if (store.mode === "cloud") setSync("ok");
        refreshDynamicDropdowns();
        if (viewUses(currentView, "inventory")) requestRender();   // F1: pages that show no stock are left alone
    }, err => { invError = true; invDone(); setSync("error"); onErr("inventory")(err); requestRender(true); }));

    lazy("settings.roles", () => doc("settings.roles", "roles", d => { settings.roles = d; if (currentView === "users") requestRender(); }));
    lazy("settings.venues", () => doc("settings.venues", "venues", d => { settings.venues = d; if (currentView === "branding") requestRender(); }));
    // Asset conditions: built-ins + the Admins' own (1 read).
    lazy("settings.conditions", () => doc("settings.conditions", "conditions", d => { settings.conditions = d; applyConditions(d); fillConditionSelects(); requestRender(); }));
    // Maintenance: people who only submit see their own open tickets (the rules enforce this; R4: closed ones aren't fetched).
    const OPEN_STAGES = ["request", "confirmed", "repairing"];
    const allMaint = can("maintenance", "viewAll") || can("maintenance", "viewWork") || can("maintenance", "verify") || can("maintenance", "repair");
    if (tabOn("maintenance") || can("maintenance", "submit"))
        lazy("tickets", () => live("tickets", "maintenance", allMaint ? { where: [["stage", "in", OPEN_STAGES]] } : { where: [["requestedByUid", "==", uid], ["stage", "in", OPEN_STAGES]] },
            rows => { tickets = rows.filter(t => OPEN_STAGES.includes(t.stage)); dataChanged("tickets"); }, "maintenance", allMaint ? null : { where: [["requestedByUid", "==", uid]] }));
    if (tabOn("check")) {
        // Rounds: only open ones stay live (R3). Finished ones (history) load when the History tab opens (rack.js › loadRoundHistory).
        sub("audits", { where: [["status", "==", "open"]] }, rows => { auditsLive = rows; keepJustFinished(rows); mergeAudits(); syncTicks(); dataChanged(); }, "check rounds");
        // Reporters keep their own reports of the last 90 days live (R4): pending ones mark the asset, the newest show under "My reports".
        lazy("discrepancies", () => can("check", "review")
            ? live("discrepancies", "discrepancies", { where: [["status", "==", "pending"]] }, rows => { discrepancies = rows; dataChanged("discrepancies"); }, "discrepancy reports")
            : live("discrepancies", "discrepancies", { where: [["byUid", "==", uid], ["at", ">=", addDays(-MY_REPORTS_DAYS)]] }, rows => { discrepancies = rows; dataChanged("discrepancies"); }, "discrepancy reports",
                { where: [["byUid", "==", uid]] }));
    }
    const allLoans = can("loans", "manage") || can("loans", "viewAll");
    // Only open loans stay live. Finished ones (returned / rejected / cancelled) are fetched when asked for and
    // kept in this browser for 3 hours (loans.js › loadFinishedLoans); one that closes while the app is open is added on the spot.
    // Borrowers work the same way since R4, for their own loans.
    const liveLoan = rows => { liveLoans = rows; keepJustClosed(rows); mergeLoans(); };
    prevLiveLoanIds = new Set();   // the last person's open loans on this device are not "just closed" for the next one
    if (allLoans) lazy("loans", () => live("loans", "loans", { where: [["status", "in", LOAN_OPEN_STATUSES]] }, liveLoan, "loans"));
    else if (tabOn("loans")) lazy("loans", () => live("loans", "loans", { where: [["requestedByUid", "==", uid], ["status", "in", LOAN_OPEN_STATUSES]] }, liveLoan, "loans",
        { where: [["requestedByUid", "==", uid]] }));
    // Shows: own sign-outs (or all, for full-timers), plus the shared lists of jobs I'm booked on (last 60 days on).
    // Full-timers see the last 60 days plus anything still signed out; older lists load on request (shows.js › loadOlderShows, kept 3 hours).
    let showsOwn = [], showsCrew = [], showsOut = [];
    // H8: the live lists win over the older-shows copy (up to 3 hours old), like mergeLoans.
    mergeShows = () => { const m = new Map(); [...showsOld, ...showsOwn, ...showsOut, ...showsCrew].forEach(s => m.set(s.id, s)); shows = [...m.values()]; dataChanged("shows"); };
    lazy("shows", () => {
        if (can("shows", "viewAll")) {
            live("shows", "shows", { where: [["showDate", ">=", addDays(-SHOWS_LIVE_DAYS)]] }, rows => { showsOwn = rows; mergeShows(); }, "shows");
            live("shows", "shows", { where: [["status", "==", "out"]] }, rows => { showsOut = rows; mergeShows(); }, "shows signed out");
        } else if (tabOn("shows")) {
            // R4: own sign-outs of the last 60 days, plus own ones still signed out (that one starts with the first answer, so
            // while the index is missing the old query, which holds them all, runs alone); older ones load on request.
            let outOn = false;
            const outList = () => { if (outOn) return; outOn = true; live("shows", "shows", { where: [["createdByUid", "==", uid], ["status", "==", "out"]] }, rows => { showsOut = rows; mergeShows(); }, "shows signed out"); };
            live("shows", "shows", { where: [["createdByUid", "==", uid], ["showDate", ">=", addDays(-SHOWS_LIVE_DAYS)]] }, rows => { outList(); showsOwn = rows; mergeShows(); }, "shows",
                { where: [["createdByUid", "==", uid]] }, () => { outOn = true; });
        }
        if (!can("shows", "viewAll")) live("shows", "shows", { where: [["crewUids", "array-contains", uid], ["showDate", ">=", addDays(-60)]] }, rows => { showsCrew = rows; mergeShows(); }, "your shows' gear lists");
    });
    if (tabOn("avail")) {
        lazy("settings.availability", () => doc("settings.availability", "availability", d => { settings.availability = d; if (currentView === "availability") requestRender(); }));
        if (can("avail", "edit")) lazy("availMine", () => live("availMine", "avail", { where: [["uid", "==", uid]] }, rows => { availMine = rows; availMineSeen = rows; dataChanged("availMine"); maybeAskToast(); maybeBookingBanner(); }, "your availability"));
        // Availability reminders: bookers see all (to track who was reminded); members only their own.
        if (canBook()) lazy("reminders", () => live("reminders", "reminders", { orderBy: ["at", "desc"], limit: 500 }, rows => { reminders = rows; dataChanged("reminders"); maybeAskToast(); }, "reminders"));
        // R4: members only need this month's and later ones (pendingAsks).
        else if (can("avail", "edit")) lazy("reminders", () => live("reminders", "reminders", { where: [["uids", "array-contains", uid], ["month", ">=", thisMonth()]] }, rows => { reminders = rows; dataChanged("reminders"); maybeAskToast(); }, "reminders",
            { where: [["uids", "array-contains", uid]] }));
        // Bookers who aren't Admin need the active people list to see who hasn't filled in yet.
        if (canBook() && !isAdmin()) lazy("users", people(false, "people"));
    }
    // v7.0: softbook change alerts (a soft-booked person marked themselves unavailable): only for people allowed to see them (Admins, or Co-Admins ticked
    // for it), last 14 days. The alerts they closed are one small record of their own.
    if (can("avail", "softAlert")) {
        lazy("softAlerts", () => live("softAlerts", "alerts", { where: [["at", ">=", addDays(-14)]] }, rows => { softAlerts = rows; if (currentView === "today") requestRender(true); }, "softbook alerts"));
        lazy("prefs", () => { const done = listPart("prefs"); dataUnsubs.push(store.watchDoc("prefs", uid, d => { myPrefs = d || {}; if (currentView === "today") requestRender(true); done(); }, () => done())); });
    }
    // Shows / maintenance calls I'm booked on (with teammates): Availability, Calendar and the Today card.
    lazy("myJobs", () => live("myJobs", "jobs", { where: [["crewUids", "array-contains", uid]] }, rows => { myJobs = rows.filter(j => !memberBlind(j.month)); if (["availability", "events", "today", "shows"].includes(currentView)) requestRender(true); }, "your shows"));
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
    People.setCanFix(() => isAdmin());
    if (isAdmin()) lazy("users", people(true, "users"));
    // Co-Admins who may reset passwords need the active people list (unless booking already loads it).
    else if (coTool("resetPw") && !(tabOn("avail") && canBook())) lazy("users", people(false, "people"));

    // What every page and the menu badges need starts now; the rest when its page first opens (switchView).
    needLists("app");
    needLists("nav");
}

// ---------- R2: which page shows which lists ----------
// The one table of who reads what. A list is named after the variable it fills (tickets, loans, settings.venues …).
// A page lists everything it draws from, including what its pop-ups read (open tickets, loans and reports mark asset
// rows everywhere; Today and the Calendar open a show's gear list). "app" = every page; "nav" = the menu badges.
// Stock ("inventory") always starts at opening; listing it here says the page shows stock (R5, H9). When unsure, list it.
const STOCK_LISTS = ["inventory", "tickets", "loans", "discrepancies", "users"];
const VIEW_LISTS = {
    app: ["settings.conditions", "settings.venues"],
    nav: ["tickets", "loans", "discrepancies", "shows", "availMine", "reminders", "users"],
    today: ["inventory", "myJobs", "availMine", "shows", "loans", "tickets", "users", "crewRoleMap", "softAlerts", "prefs"],
    catalogue: STOCK_LISTS,
    rack: STOCK_LISTS,
    check: STOCK_LISTS,
    ip: STOCK_LISTS,
    sw: STOCK_LISTS,
    guides: ["users"],
    guidesmanage: ["users"],
    maintenance: STOCK_LISTS,
    loans: STOCK_LISTS,
    shows: [...STOCK_LISTS, "shows", "myJobs"],
    availability: ["availMine", "reminders", "myJobs", "shows", "users", "crewRoleMap", "settings.rosterLists", "settings.availability"],
    events: ["inventory", "myJobs", "availMine", "shows", "crewRoleMap", "settings.rosterLists", "users"],
    logs: [],
    users: ["inventory", "users", "settings.roles", "crewRoleMap"],
    branding: ["inventory", "loans", "shows"]
};
// A few uses depend on what the viewer may do (the badges and Today list fault reports only for verifiers, for example).
const VIEW_LIST_IF = {
    "nav:tickets": () => can("maintenance", "verify"),
    "nav:discrepancies": () => can("check", "review"),
    "nav:availMine": () => can("avail", "edit"),
    "nav:reminders": () => can("avail", "edit") && !isAdmin() && !!profile && profile.role !== "Co-Admin",   // = pendingAsks()
    "nav:users": () => isAdmin(),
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
        if (was && !viewWaiting(currentView)) requestRender();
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
    const caught = Bundles.setInterest(viewUses(view, "inventory"));
    if (caught) { const done = listPart("inventory"); caught.then(done, done); }
}
// (stock is not started through listStart but always at opening: H9)
const viewWaiting = view => viewLists(view).some(n => (listOn.has(n) || n === "inventory") && listWaiting[n] > 0);
function resetLists() { listStart = {}; listOn.clear(); listWaiting = {}; listGen++; }
// A page waiting for its lists shows a short "Loading…" and hides its content, rather than drawing as if they were empty
// (which also keeps the last person's page out of sight right after a sign-in on a shared device).
function showListsWait(view, on) {
    const sec = $(`view-${view}`);
    if (!sec) return;
    sec.classList.toggle("lists-wait", on);
    let note = sec.querySelector(":scope > .lists-wait-note");
    if (on && !note) { note = document.createElement("div"); note.className = "lists-wait-note empty-state"; note.textContent = "Loading…"; sec.appendChild(note); }
    if (!on && note) note.remove();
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
        });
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

// Ticks load only while Inventory Check is open (switchView starts / stops them), and only for open rounds.
// They come as a few shared records per round (rack.js › tickShard); `checks` is rebuilt as `${roundId}_${assetId}` -> tick.
let ticksUnsub = null, ticksKey = "";
function syncTicks() {
    const ids = currentView === "check" ? audits.filter(a => a.status === "open").map(a => a.id).sort().slice(0, 30) : [];
    const key = ids.join(",");
    if (key === ticksKey && (ticksUnsub || !ids.length)) return;
    stopTicks();
    ticksKey = key;
    if (!ids.length) return;
    ticksUnsub = store.watchCol("checkTicks", { where: [["roundId", "in", ids]] }, rows => {
        const next = {};
        rows.forEach(d => Object.entries(d.ticks || {}).forEach(([assetId, t]) => {
            const k = `${d.roundId}_${assetId}`;
            if (!next[k] || String(t.at) > String(next[k].at)) next[k] = { roundId: d.roundId, assetId, ...t };
        }));
        checks = next;
        if (currentView === "check") renderCheck();
    }, err => { console.error(err); toast(`Couldn't load check ticks: ${friendlyError(err)}`, "err"); });
}
function stopTicks() {
    if (ticksUnsub) { try { ticksUnsub(); } catch (e) { /* ignore */ } ticksUnsub = null; }
    ticksKey = "";
    checks = {};
}

function stopData() {
    dataUnsubs.forEach(u => { try { u(); } catch (e) { /* ignore */ } });
    dataUnsubs = [];
    resetLists();
    stopTicks();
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
    followStock(view);
    needLists(view);
    syncTicks();
    syncToday();
    const d = VIEWS[view];
    const panel = d.placeholder ? "placeholder" : view;
    document.querySelectorAll(".view").forEach(s => s.classList.toggle("hidden", s.id !== `view-${panel}`));
    document.querySelectorAll(".nav-item").forEach(n => n.classList.toggle("active", n.dataset.view === view));
    if (d.placeholder) $("placeholder-title").textContent = d.placeholder;
    if (location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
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
    setBadge("badge-users", isAdmin() ? users.filter(u => u.status === "pending").length : 0);
}

// =====================================================================
// BRANDING (applied everywhere: sidebar, topbar, login, tab title, favicon)
// =====================================================================
function applyBranding() {
    const name = appName();
    const logo = settings.app && settings.app.logo;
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
    { const ac = (settings.app && settings.app.appColors) || {}, root = document.documentElement.style;
      [["A", "--av-a"], ["S", "--av-s"], ["C", "--av-c"]].forEach(([k, v]) => { if (/^#[0-9a-fA-F]{6}$/.test(ac[k] || "")) root.setProperty(v, ac[k]); else root.removeProperty(v); }); }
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
    if (s.parked) return set(`Backup: ${s.parked} set aside`, "warn", `The backup Sheet refused ${s.parked === 1 ? "1 change" : `${s.parked} changes`} ${Backup.MAX_TRIES} times, so ${s.parked === 1 ? "it was" : "they were"} set aside to let the rest through. Nothing is lost in the app: ${s.parked === 1 ? "it is" : "they are"} tried again each time you open it. If this stays, tell an Admin.`);
    set("Backup: OK", "ok", s.lastOk ? `Last backup ${sgtClock(s.lastOk)}` : "Google Sheets backup is on");
}
const sgtClock = iso => new Date(iso).toLocaleTimeString("en-SG", { timeZone: "Asia/Singapore", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) + " SGT";

async function backupNow() {
    if (!isAdmin()) return;
    if (!Backup.enabled()) return toast("Sheets backup is not configured");
    if (!(await uiConfirm({ title: "Full backup to Google Sheets?", confirmText: "Back up now",
        message: `Rewrites the Inventory tab of the backup Sheet with all ${inventory.length} current assets.` }))) return;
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
    document.addEventListener("keydown", e => {
        if (e.key !== "Escape" || $("dialog-host").innerHTML) return;
        if ($("dyn-modal")) closeDynModal();
        else if (!$("asset-modal").classList.contains("hidden")) closeModal();
        else if (!$("import-modal").classList.contains("hidden")) closeImportModal();
    });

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
    store.watchDoc("settings", "app", d => { settings.app = d; applyBranding(); if (currentView === "branding" && appRunning) renderBranding(); }, () => applyBranding());
    applyBranding();

    store.onAuth(async user => {
        teardown();
        authUser = user;
        if (!user) { currentView = "today"; history.replaceState(null, "", location.pathname + location.search); showScreen("login"); return; }
        showScreen("loading");
        loadStep(15, "Signed in");
        // v6.9: the profile is listened to straight away (the old extra "does it exist" read, and its wait, are gone).
        // Only when the very first answer says there is none is one created, which the same listener then picks up.
        let profileMade = false;
        profileUnsub = store.watchDoc("users", user.uid, p => {
            if (!p && !profileMade) { profileMade = true; loadStep(40, "Setting up your account"); store.ensureProfile(user).catch(err => console.error(err)); return; }
            loadStep(70, "Opening the app");
            onProfile(p);
            loadStep(100, "Ready");
        }, err => {
            console.error(err);
            showGate("⚠️", "Couldn't load your profile", "Check your connection, or ask an Admin whether your account exists.");
        });
    });

    if ($("auth-fulltime")) $("auth-fulltime").addEventListener("change", syncFullTimeTick);
    setAuthTab("signin");
    Backup.init(store, cacheLookup, renderBackupBadge, reportSnapshot);
    window.addEventListener("online", () => Backup.flush());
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
    $("update-bar-reload").addEventListener("click", () => location.reload());
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkNewVersion(); });

// Phone app (PWA, v5.3): sw.js keeps a copy of the app's files so it opens fast and can be installed.
// Only on the live https site (or with ?sw for testing), so local demo runs never get a stale copy.
if ("serviceWorker" in navigator && (location.protocol === "https:" || /[?&]sw\b/.test(location.search)))
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(err => console.warn("Service worker not registered:", err)));
