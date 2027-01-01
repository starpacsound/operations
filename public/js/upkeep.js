// "Maintenance in progress" (Settings > Maintenance): for the minutes in which a new version is uploaded, rules are published or a script is pasted.
// One field in settings/app, which every open device already listens to: maint { on, from, back, note, by, wasPaused }. Turning it on or off costs one save
// and one read per open device. Admins go on working; everybody else sees the message over the app. Booking is paused with it, which the database
// itself keeps to; the message is the app's own. When it is turned off, each page looks for the new version and loads it.
const Upkeep = (() => {
    const WARN_MS = 5 * 60 * 1000, LONG_MS = 3 * 3600 * 1000, END_MS = 12 * 3600 * 1000;
    let timer = null, was = false, mine = false;
    const rec = () => { const m = settings.app && settings.app.maint; return m && m.on === true && typeof m.from === "string" && !isNaN(Date.parse(m.from)) ? m : null; };
    // forgotten for 12 hours, or brought back by a restore: it no longer closes the app
    const on = () => { const m = rec(); return m && nowMs() - Date.parse(m.from) < END_MS ? m : null; };
    const text = v => typeof v === "string" ? v.slice(0, 200) : "";
    const drop = id => { const el = $(id); if (el) el.remove(); };
    const typed = () => formTyped($("dyn-modal")) || formTyped($("asset-modal")) || (typeof importRunning !== "undefined" && importRunning);
    // something typed in a box of the page itself (not in a form window)
    const pageTyped = () => [...document.querySelectorAll("#app-screen input, #app-screen textarea")].some(i => (i.tagName === "TEXTAREA" || /^(text|number|date|time|month|tel|url|email|password)$/.test(i.type)) && i.value !== i.defaultValue);
    function sync() {
        clearTimeout(timer); timer = null;
        if (!profile || !appRunning) return clear();
        const m = on(), left = m ? Date.parse(m.from) - nowMs() : 0;
        const closed = !!m && left <= 0;
        if (!m) {
            drop("upkeep-bar"); if ($("upkeep-screen")) open();
            if (was) { was = false; back(); }
            if (rec() && settings.app.bookingPaused === true && isAdmin()) bar(rec(), 0, true);      // never finished: the app is open again, booking is not
            return;
        }
        was = true;
        timer = setTimeout(sync, Math.max(1000, Math.min(left > 0 ? left : 60000, 60000)));
        if (closed && !isAdmin()) { drop("upkeep-bar"); return cover(m); }
        if ($("upkeep-screen")) open();        // (put off by another Admin, or this person was just made one: the page under it works again)
        bar(m, left);
    }
    function bar(m, left, forgotten) {
        let el = $("upkeep-bar");
        if (!el) { el = document.createElement("div"); el.id = "upkeep-bar"; el.className = "quota-banner"; el.setAttribute("role", "status"); const q = $("quota-banner"); q.parentNode.insertBefore(el, q); }
        const at = esc(sgClock(m.from)), long = -left > LONG_MS;
        el.innerHTML = forgotten ? `<b>Maintenance was started on ${esc(fmtDateTime(m.from))} and never finished, so booking is still paused.</b> Press Finish maintenance in Settings › Maintenance.` : left > 0 ? `<b>The app closes for maintenance at ${at}.</b> Please finish and save what you are doing.${m.back ? ` Expected back at about ${esc(text(m.back))}.` : ""}`
            : `<b>Maintenance is on since ${at}${long ? ", which is a long time" : ""}.</b> Only Admins can use the app. Turn it off in Settings › Maintenance when you are done.`;
    }
    function cover(m) {
        let el = $("upkeep-screen");
        if (!el) {
            if (typeof flushTicks === "function") flushTicks();         // ticks just made are saved first
            el = document.createElement("div"); el.id = "upkeep-screen"; el.setAttribute("role", "alertdialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-labelledby", "upkeep-title");
            el.style.cssText = "position:fixed;inset:0;z-index:900;background:var(--bg);overflow:auto";   // under the warnings (1000) and toasts, over every page part (200)
            saved = document.activeElement;
            document.body.appendChild(el);
            $("app-screen").inert = true; ["modal-host", "asset-modal", "import-modal", "dialog-host"].forEach(id => { if ($(id)) $(id).inert = true; });
        }
        const said = JSON.stringify([m.back, m.note, typed()]);
        if (el.dataset.said === said) return;
        el.dataset.said = said;
        el.innerHTML = `<div class="auth-container"><div class="auth-card gate-card"><div class="gate-icon">🛠️</div><h2 id="upkeep-title">Maintenance in progress</h2>
            <p class="muted">${esc(text(m.note).trim().replace(/([^.!?…])$/, "$1.")) || "The app is being updated."} ${m.back ? `It should be back at about <b>${esc(text(m.back))}</b>.` : "Please try again in a little while."}</p>
            <p class="muted small">This page opens again by itself.${typed() ? " What you typed is still here." : ""} Your bookings and gear are safe.</p>
            <button type="button" class="btn btn-block" id="upkeep-out" tabindex="0">Sign out</button></div></div>`;
        $("upkeep-out").addEventListener("click", async () => { clear(); await doSignOut(); setTimeout(sync, 2000); });
        $("upkeep-out").focus();
    }
    let saved = null;
    // the focus goes back to where it was (it was on the page underneath, which the cover made inert)
    function open() { drop("upkeep-screen"); $("app-screen").inert = false; ["modal-host", "asset-modal", "import-modal", "dialog-host"].forEach(id => { if ($(id)) $(id).inert = false; }); if (saved && saved.isConnected && saved !== document.body) saved.focus({ preventScroll: true }); saved = null; }
    function clear() { clearTimeout(timer); timer = null; drop("upkeep-bar"); if ($("upkeep-screen")) open(); was = false; }
    // It is over: load the new version. Not all phones in the same second, and never over something typed: then the Reload bar asks.
    async function back() {
        open();
        const busy = typed();
        await new Promise(r => setTimeout(r, mine ? 0 : Math.random() * 20000));
        mine = false;
        if (!(await checkNewVersion(true))) return;
        if (!busy && !typed() && !pageTyped() && store.mode === "cloud") location.reload();
    }
    const sgClock = iso => new Date(iso).toLocaleTimeString("en-GB", { timeZone: SG, hour: "2-digit", minute: "2-digit" });
    // ---------- Settings ----------
    function panelHtml() {
        const m = rec(), kept = id => esc($(id) ? $(id).value : "");       // (the page is drawn again when any setting changes)
        return `<h2 class="section-title">Maintenance</h2><div class="panel form-stack" id="upkeep-panel">
            <p class="muted small">Press this before you upload a new version, publish rules or paste a script. Everybody except Admins sees “Maintenance in progress”, and booking is paused. When you turn it off, open pages load the new version by themselves.</p>
            ${m ? `<p class="warn-tag">${Date.parse(m.from) > nowMs() ? "The app closes at" : "On since"} ${esc(fmtDateTime(m.from))}.</p><div class="form-actions" style="justify-content:flex-start"><button type="button" class="btn btn-primary" id="upkeep-off">Finish maintenance</button></div>`
                : `<div class="form-grid"><div class="field"><label for="upkeep-back">Back at about <span class="hint">optional</span></label><input type="text" id="upkeep-back" maxlength="40" value="${kept("upkeep-back")}" placeholder="3:30 PM"></div>
                   <div class="field"><label for="upkeep-note">Message <span class="hint">optional</span></label><input type="text" id="upkeep-note" maxlength="200" value="${kept("upkeep-note")}" placeholder="The app is being updated."></div></div>
                   <div class="form-actions" style="justify-content:flex-start"><button type="button" class="btn btn-primary" data-upkeep="wait">Start in 5 minutes</button><button type="button" class="btn" data-upkeep="now">Start now</button></div>`}
        </div>`;
    }
    function bindPanel() {
        const p = $("upkeep-panel"); if (!p) return;
        p.querySelectorAll("[data-upkeep]").forEach(b => b.addEventListener("click", () => start(b.dataset.upkeep === "wait")));
        if ($("upkeep-off")) $("upkeep-off").addEventListener("click", finish);
    }
    async function start(wait) {
        const back = $("upkeep-back").value.trim(), note = $("upkeep-note").value.trim();
        if (!(await uiConfirm({ title: wait ? "Close the app in 5 minutes?" : "Close the app now?", confirmText: wait ? "Start in 5 minutes" : "Start now", danger: !wait,
            message: (wait ? "Everybody sees a warning now and the message in 5 minutes." : "Everybody except Admins sees the message at once. What they were typing stays on their screen, but they can't save it until you finish.") + " Booking is paused straight away." }))) return;
        await save(d => (d.maint && d.maint.on === true && nowMs() - Date.parse(d.maint.from) < END_MS && stop(d.maint), { bookingPaused: true, maint: { on: true, from: new Date(nowMs() + (wait ? WARN_MS : 0)).toISOString(), back, note, by: myEmail(), wasPaused: d.maint && d.maint.on === true ? d.maint.wasPaused === true : d.bookingPaused === true } }), "Maintenance started", "Maintenance is on");
    }
    const stop = m => { throw new Error(`Maintenance was already started by ${m.by || "another Admin"} (from ${sgClock(m.from)}). Nothing was changed.`); };
    async function finish() {
        const m = rec(), ask = !!m && m.wasPaused !== true && !!settings.app.bookingPaused;
        const go = await uiConfirm({ title: "Open the app again?", confirmText: "Finish", ...(ask ? { otherText: "Finish, keep booking paused" } : {}),
            message: `Everybody can use the app again${ask ? ", and booking starts again. After a restore keep it paused until you have looked at the roster" : ""}.` });
        if (!go) return;
        const keep = go === "other";
        mine = true;
        await save(d => ({ maint: { on: false, by: myEmail() }, ...(d.maint && d.maint.on === true && d.maint.wasPaused !== true && !keep ? { bookingPaused: false } : {}) }), "Maintenance finished", "The app is open again");
    }
    async function save(make, action, said) {
        let still = false;
        try {
            await commitOps([{ op: "read", reads: [["settings", "app"]], build: ([d]) => { const x = make(d || {}); still = x.bookingPaused === undefined && !!d && d.bookingPaused === true; return [{ op: "merge", col: "settings", id: "app", data: { ...x, updatedBy: myEmail(), updatedAt: nowIso() } }]; } }, makeLog(action, null, [], "Settings › Maintenance")]);
            toast(said + (still ? ". Booking stays paused; untick Pause booking in Release check when you are ready." : ""));
        } catch (er) { mine = false; toast(friendlyError(er), "err"); }
    }
    return { sync, clear, panelHtml, bindPanel, on };
})();
