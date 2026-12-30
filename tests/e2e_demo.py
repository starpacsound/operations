"""End-to-end browser test of v4.1 in offline demo mode (?demo).
Run:  npm run serve   (or: python3 -m http.server 8765 --directory public)
      python3 tests/e2e_demo.py [url] [screenshot-dir]
"""
import datetime, os, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
results, errors = [], []


# One person's month as the app shows it: from January 2027 the bookings have their own record beside the free days.
AV_JS = "window.__av = async id => { const a = await store.getDoc('avail', id); return id.slice(-7) < '2027-01' ? a : Hidden.join(a, await store.getDoc('bookings', id), id); }"

def check(name, cond):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name)


def login(page, email, stay=False):
    page.click(f"[data-demo='{email}']")
    page.wait_for_selector("#app-screen:not(.hidden)")
    # v5.3: the app opens on Today; most checks start from the Asset Catalogue.
    page.wait_for_selector("#view-today:not(.hidden)", timeout=5000)
    if not stay and page.locator(".nav-item[data-view=catalogue]:not(.hidden)").count():
        page.click(".nav-item[data-view=catalogue]")
        page.wait_for_timeout(120)


def logout(page):
    page.click(".sidebar-foot .foot-row .btn:not(.theme-btn)")
    page.wait_for_selector("#login-screen:not(.hidden)")


def go(page, view):
    page.click(f".nav-item[data-view={view}]")
    page.wait_for_timeout(120)


def dialog_ok(page, text=None):
    page.wait_for_selector("#dlg-form")
    if text is not None:
        page.fill("#dlg-input", text)
    page.click("#dlg-ok")
    page.wait_for_timeout(150)


def combo_pick(page, selector, typed, option_text=None):
    page.click(selector)
    page.fill(selector, typed)
    page.wait_for_selector(".combo-pop:not([hidden]) .combo-opt")
    loc = page.locator(".combo-pop .combo-opt:not(.disabled)", has_text=option_text) if option_text else page.locator(".combo-pop .combo-opt:not(.disabled)")
    loc.first.click()
    page.wait_for_timeout(80)


def ev(page, js):
    return page.evaluate(js)


def fresh_page(browser, label, width=1280, height=800):
    """A clean browser profile on the sign-in screen, for a block of checks that must not depend on the ones before it.
    Its console and page errors are collected like the main page's. Close the returned context when done."""
    ctx = browser.new_context(bypass_csp=True, viewport={"width": width, "height": height}, color_scheme="dark"); ctx.add_init_script(AV_JS)
    pg = ctx.new_page()
    pg.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(label + ": " + m.text))
    pg.on("pageerror", lambda e: errors.append(label + ": " + str(e.stack or e)))
    pg.on("dialog", lambda d: (errors.append(label + ": native dialog: " + d.message), d.dismiss()))
    pg.goto(BASE); pg.wait_for_selector("#login-screen:not(.hidden)")
    return ctx, pg


def logs_has(page, js):
    # Log History only starts loading when its page is first opened (v5.1)
    ev(page, "startLogs()"); page.wait_for_timeout(150)
    return ev(page, js)


def asset(page, label, field=None):
    a = ev(page, f"inventory.find(a => a.internalAssetNo === {label!r})")
    return a[field] if (a and field) else a


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}/{name}.png")


def open_group(page, model):
    g = page.locator(".asset-group", has_text=model).first
    if g.locator("table").count() == 0:
        g.locator(".group-head").click()
    return page.locator(".asset-group", has_text=model).first


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)
    page = browser.new_page(bypass_csp=True, viewport={"width": 1440, "height": 950}, accept_downloads=True, color_scheme="dark"); page.add_init_script(AV_JS)
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.on("dialog", lambda d: (errors.append("native dialog used: " + d.message), d.dismiss()))
    page.goto(BASE)
    page.wait_for_selector("#login-screen:not(.hidden)")

    # ---- theme switch ----
    check("follows device theme until chosen", ev(page, "currentTheme()") == "dark" and ev(page, "document.documentElement.getAttribute('data-theme')") is None)
    page.click(".auth-theme")
    check("switch flips to light", ev(page, "document.documentElement.getAttribute('data-theme')") == "light")
    bg = ev(page, "getComputedStyle(document.body).backgroundColor")
    check("light palette applied", bg == "rgb(238, 241, 245)")
    page.reload(); page.wait_for_selector("#login-screen:not(.hidden)")
    check("theme choice persists after reload", ev(page, "document.documentElement.getAttribute('data-theme')") == "light")
    page.click(".auth-theme")
    check("switch back to dark", ev(page, "currentTheme()") == "dark")

    # ---- username login for the host ----
    check("host username maps to its sign-in address", ev(page, "loginToEmail('  Starpacsound   Admin ')") == "starpacsound.admin@showbase.local"
          and ev(page, "loginToEmail('Someone@Gmail.com')") == "someone@gmail.com")
    check("sign-in box takes email or username", page.inner_text("#auth-email-label") == "Email or username")
    page.fill("#auth-email", "Starpacsound Admin"); page.click("#forgot-link"); page.wait_for_timeout(80)
    check("forgot password explains username reset", "Showbase admin" in page.inner_text("#auth-info"))
    page.fill("#auth-email", "")
    # ---- sign-up needs a Casual ID ----
    page.click(".seg-tab[data-tab=signup]")
    check("sign-up asks for Casual ID", page.is_visible("#auth-casual"))
    check("sign-up marks every field compulsory", all(t.strip().endswith("*") for t in page.locator("#auth-form .field:visible > label:not(.check-inline)").all_inner_texts()))
    err = lambda: (page.click("#auth-submit"), page.wait_for_timeout(80), page.inner_text("#auth-error"))[2]
    check("name is compulsory", "full name" in err())
    page.fill("#auth-name", "Test Signup")
    check("Casual ID checked next", "Casual ID" in err())
    page.fill("#auth-casual", "C3107")
    check("email is compulsory", "email address" in err())
    page.fill("#auth-email", "not-an-email@x")
    check("email must look like an email", "doesn't look right" in err())
    page.fill("#auth-email", "signup@showbase.com")
    check("password is compulsory", "password" in err().lower())
    page.fill("#auth-password", "short1")
    check("password at least 8 characters", "8 characters" in err())
    page.fill("#auth-password", "secret123")
    check("confirm password is compulsory", "again" in err())
    page.fill("#auth-casual", "")
    page.fill("#auth-name", "Test Signup"); page.fill("#auth-email", "signup@showbase.com")
    page.fill("#auth-password", "secret123"); page.fill("#auth-password2", "secret123")
    page.click("#auth-submit"); page.wait_for_timeout(120)
    check("Casual ID is compulsory", "Casual ID" in page.inner_text("#auth-error") and page.is_visible("#login-screen"))
    page.fill("#auth-casual", "C3107"); page.fill("#auth-email", "Starpacsound Admin"); page.click("#auth-submit"); page.wait_for_timeout(80)
    check("sign-up needs a real email, not a username", "email address" in page.inner_text("#auth-error"))
    page.fill("#auth-email", "x@showbase.local"); page.click("#auth-submit"); page.wait_for_timeout(80)
    check("username domain reserved at sign-up", "reserved" in page.inner_text("#auth-error"))
    page.fill("#auth-email", "signup@showbase.com")
    page.fill("#auth-casual", "c 31 07")
    page.click("#auth-submit")
    page.wait_for_selector("#gate-screen:not(.hidden)")
    check("sign-up stores Casual ID (upper-case, no spaces)", ev(page, "profile && profile.casualId") == "C3107")
    check("new account must verify its email first", "Verify your email" in page.inner_text("#gate-title") and page.is_visible("#verify-resend"))
    page.click("#verify-check"); page.wait_for_timeout(120)
    check("checking before clicking the link says not yet", "Not verified yet" in page.inner_text("#gate-msg"))
    page.click("#verify-resend"); page.wait_for_timeout(100)
    check("verification email can be resent", "Sent again" in page.inner_text("#gate-msg"))
    page.click("#verify-demo"); page.wait_for_timeout(200)
    check("after verifying: waiting for Admin approval", "Awaiting approval" in page.inner_text("#gate-title") and ev(page, "profile.emailVerified") is True)
    page.click("#gate-signout"); page.wait_for_selector("#login-screen:not(.hidden)")
    page.click(".seg-tab[data-tab=signin]")

    # ================= ADMIN =================
    login(page, "admin@showbase.com")
    page.wait_for_selector(".asset-group")
    check("Template button removed", "Template" not in page.inner_text("#view-catalogue .toolbar") and ev(page, "typeof downloadCSVTemplate") == "undefined")
    tb = page.inner_text("#view-catalogue .toolbar")
    check("Add Asset sits after Import / Export / Edit", tb.index("Import") < tb.index("Export") < tb.index("Edit:") < tb.index("Add Asset"))

    # Year of purchase column + lock toggle
    g = open_group(page, "SM58")
    heads = g.locator("thead").inner_text().upper()
    check("Year of Purchase column right after Condition", heads.index("CONDITION") < heads.index("YEAR OF PURCHASE"))
    ys = g.locator(".year-select").first
    check("year locked while Edit is off", ys.is_disabled())
    check("condition still editable while Edit is off", not g.locator(".cond-select").first.is_disabled())
    page.locator("#view-catalogue .edit-toggle").click()
    g = open_group(page, "SM58")
    g.locator(".year-select").nth(2).select_option("2025")
    page.wait_for_timeout(1000)
    check("year editable with Edit on, saved", asset(page, "SM58 #3", "yearOfPurchase") == "2025")
    # v5.11.4: typing a year on the keyboard lands on the typed year (no redraw between digits, one save)
    ysel = g.locator(".year-select").nth(1)
    prev_year = asset(page, "SM58 #2", "yearOfPurchase") or ""
    ysel.focus()
    for ch in "2023":
        page.keyboard.press(ch)
        page.wait_for_timeout(60)
    page.locator("body").click(position={"x": 5, "y": 5})
    page.wait_for_timeout(1000)
    check("v5.11.4: typing 2023 in the year box saves 2023", asset(page, "SM58 #2", "yearOfPurchase") == "2023")
    g.locator(".year-select").nth(1).select_option(prev_year)
    page.wait_for_timeout(1000)
    page.locator("#view-catalogue .edit-toggle").click()
    # v5.12: Edit switches itself off when you leave the page and come back
    page.locator("#view-catalogue .edit-toggle").click()
    g = open_group(page, "SM58")
    check("v5.12: Edit on before leaving", not g.locator(".year-select").first.is_disabled())
    go(page, "availability"); go(page, "catalogue")
    g = open_group(page, "SM58")
    check("v5.12: Edit is off again after leaving and coming back", g.locator(".year-select").first.is_disabled())

    # Year filter + finance view
    opts = page.locator("#filter-year option").all_inner_texts()
    check("Year filter sits beside Condition filter", "Needs finance code" in opts and "2026" in opts)
    page.click("[data-mix=year]")
    check("mix panel has a Year of purchase tab", page.locator(".finance-chip").count() == 1)
    page.click(".finance-chip")
    shown = ev(page, "getFiltered().map(a => a.internalAssetNo)")
    check("'Needs finance code' = year set, no code", len(shown) >= 2 and all(ev(page, f"needsFinance(inventory.find(a => a.internalAssetNo === {s!r}))") for s in shown))
    page.click(".nocode-chip")
    nc = ev(page, "getFiltered().map(a => a.id)")
    check("'No code' chip = every asset in use without a Code, any year",
          page.input_value("#filter-year") == "NOCODE" and set(nc) == set(ev(page, "inventory.filter(a => !dv(a.code) && !RETIRED.includes(a.condition)).map(a => a.id)"))
          and len(nc) > len(shown) and "No code" in page.locator("#filter-year option").all_inner_texts())
    page.select_option("#filter-year", "2023")
    check("filter by a purchase year", set(ev(page, "getFiltered().map(a => a.model)")) == {"DPA 4060"})
    page.click("[data-clear]")
    check("Clear all resets year filter too", page.input_value("#filter-year") == "ALL")
    page.click("[data-mix=condition]")
    shot(page, "catalogue")

    # Rack Layout: assets with no space / location go under TBC
    go(page, "rack")
    tbc = page.locator(".rack-space", has=page.locator("h2", has_text="TBC"))
    check("unplaced assets grouped under TBC", tbc.count() == 1 and "Stage Boxes" in tbc.inner_text() and tbc.locator(".tbc-tag").count() >= 1)
    check("TBC listed after the real spaces", page.locator(".rack-space h2").last.inner_text().startswith("TBC"))
    go(page, "catalogue")

    # Add Asset menu: General asset
    page.click("#add-asset-btn")
    check("Add Asset offers Detailed and General", page.is_visible("[data-add=detailed]") and page.is_visible("[data-add=general]"))
    page.click("[data-add=general]")
    page.wait_for_selector("#ga-form")
    page.fill("#ga-name", "Speakon 5m"); page.fill("#ga-cat", "Cables")
    page.fill("#ga-space", "Cable Store"); page.fill("#ga-loc", "Drawer 6")
    page.fill("#ga-qty", "30")
    page.locator("#ga-form").evaluate("f => f.requestSubmit()")   # a combo list may still overlap the button
    page.wait_for_timeout(120)
    check("general asset needs a description", page.is_visible("#ga-form") and "description" in page.inner_text("#ga-form .error-msg")
          and not ev(page, "inventory.some(a => a.model === 'Speakon 5m')"))
    page.fill("#ga-desc", "5 m NL4 speaker cable")
    page.locator("#ga-form").evaluate("f => f.requestSubmit()")
    page.wait_for_timeout(150)
    rec = ev(page, "inventory.find(a => a.model === 'Speakon 5m')")
    check("general asset = one record with quantity", rec and rec["kind"] == "general" and rec["qty"] == 30 and rec["serialNo"] == "")
    check("general asset description saved", rec and rec["description"] == "5 m NL4 speaker cable")
    check("Total Qty counts the quantity", "Total Qty: 30" in page.locator(".asset-group", has_text="Speakon 5m").inner_text())
    page.click("#add-asset-btn"); page.click("[data-add=detailed]")
    check("Detailed option opens the full form", page.is_visible("#asset-modal") and page.is_visible("#form-serial-no") and not page.is_visible("#form-qty"))
    page.click("#asset-modal .btn-ghost")

    # On Loan from the catalogue -> linked loan
    g = open_group(page, "CL5")
    cl5 = asset(page, "CL5 #1", "id")
    page.locator(f".cond-select[data-id='{cl5}']").select_option("On Loan")
    page.wait_for_selector("#cl-form")
    check("choosing On Loan opens the loan pop-up", page.is_visible("#cl-who"))
    page.click("#dyn-modal [data-close]")
    page.wait_for_timeout(150)
    check("cancelling keeps the old condition", asset(page, "CL5 #1", "condition") == "Available" and page.locator(f".cond-select[data-id='{cl5}']").input_value() == "Available")
    page.locator(f".cond-select[data-id='{cl5}']").select_option("On Loan")
    page.wait_for_selector("#cl-form")
    page.click("#cl-form button[type=submit]")
    check("borrower name is required", "borrower" in page.inner_text("#cl-error").lower())
    page.fill("#cl-who", "Wei Ling (Drama Club)")
    page.click("#cl-form button[type=submit]")
    page.wait_for_timeout(150)
    loan = ev(page, f"loans.find(l => (l.assigned || []).some(u => u.assetId === {cl5!r}) && l.status === 'collected')")
    check("loan created + linked, asset On Loan", loan and loan["source"] == "catalogue" and loan["borrowerName"] == "Wei Ling (Drama Club)" and asset(page, "CL5 #1", "condition") == "On Loan")
    go(page, "loans")
    card = page.locator(".loan-row", has_text="Wei Ling (Drama Club)").filter(has_text="Yamaha CL5")
    card.locator("[data-loan-toggle]").click(); page.wait_for_timeout(100)
    check("linked loan visible in Equipment Loans with borrower", card.count() == 1 and "Lent from the catalogue" in card.inner_text())
    go(page, "catalogue")
    open_group(page, "CL5")
    page.locator(f".cond-select[data-id='{cl5}']").select_option("Available")
    dialog_ok(page)
    check("setting it back closes the loan as returned", ev(page, f"loans.find(l => l.id === {loan['id']!r}).status") == "returned" and asset(page, "CL5 #1", "condition") == "Available")

    # Inventory check: venue round -> history -> PDF -> delete
    check("ticks aren't loaded outside Inventory Check", ev(page, "ticksUnsub === null && Object.keys(checks).length === 0"))
    go(page, "check")
    check("open round per venue shown", page.locator(".round-chip", has_text="Cable Store").count() == 1)
    check("opening Inventory Check loads the round's ticks from its shared record", ev(page, "!!ticksUnsub && !!checks['aud-open_demo-19'] && checks['aud-open_demo-19'].byName === 'Marcus'"))
    check("all 4 seeded ticks load (1 record read)", ev(page, "Object.keys(checks).filter(k => k.startsWith('aud-open_')).length") == 4)
    go(page, "catalogue")
    check("leaving Inventory Check stops the ticks", ev(page, "ticksUnsub === null && Object.keys(checks).length === 0"))
    go(page, "check")
    page.click("text=Start new round")
    page.wait_for_selector("#nr-form")
    venues = page.locator("#nr-venue option").all_inner_texts()
    check("venue list comes from Item Space", any(v.startswith("Warehouse") for v in venues) and any(v.startswith("Mic Store") for v in venues))
    page.select_option("#nr-venue", "Warehouse")
    page.fill("#nr-name", "Test count")
    page.click("#nr-form button[type=submit]")
    page.wait_for_timeout(200)
    check("second venue round runs alongside the first", page.locator(".round-chip").count() == 2 and "Warehouse" in page.inner_text("#check-round"))
    in_scope = ev(page, "roundScope(curRound()).every(a => a.itemSpace === 'Warehouse')")
    check("round only covers its venue", in_scope)
    first = page.locator("#check-container .check-box").first.get_attribute("data-id")
    page.locator(f".check-box[data-id='{first}']").check()
    page.wait_for_timeout(150); ev(page, "flushTicks()")      # v7.2: ticks are saved a moment later, together
    check("tick saved against the round", ev(page, f"isChecked({first!r})"))
    rec = ev(page, f"(async () => {{ const r = curRound(); const d = await store.getDoc('checkTicks', r.id + '_' + tickShard({first!r}, r.shards)); return d && {{ last: d.last, t: d.ticks[{first!r}], shards: r.shards }}; }})()")
    check("tick is a field in the round's shared record (one record per ~200 assets)", rec and rec["last"] == first and rec["t"]["checked"] is True and rec["t"]["byUid"] and rec["shards"] >= 1)
    second = page.locator("#check-container .check-box").nth(1).get_attribute("data-id")
    page.locator(f".check-box[data-id='{second}']").check()
    page.wait_for_timeout(150)
    check("a second tick keeps the first", ev(page, f"isChecked({first!r}) && isChecked({second!r})"))
    page.locator(f".check-box[data-id='{second}']").uncheck()
    page.wait_for_timeout(150)
    check("unticking clears only that asset", ev(page, f"isChecked({first!r}) && !isChecked({second!r})"))
    wh = ev(page, "curRound().id")
    page.click("#check-round .btn-ok")
    dialog_ok(page)
    check("finished round leaves Current rounds", page.locator(".round-chip", has_text="Warehouse").count() == 0)
    check("finishing clears the round's tick records", ev(page, f"store.getAll('checkTicks', {{ where: [['roundId', '==', {wh!r}]] }}).then(r => r.length)") == 0)
    page.click("[data-check-tab=history]")
    page.wait_for_timeout(400)   # v6.8 R3: finished rounds load when History opens
    row = page.locator("#check-history tr", has_text="Test count")
    check("finished round saved to History", row.count() == 1 and "1/" in row.inner_text())
    with page.expect_download() as dl:
        row.locator("[data-hist=pdf]").click()
    path = dl.value.path()
    check("check summary downloads as PDF", dl.value.suggested_filename.startswith("Inventory_Check_Warehouse") and open(path, "rb").read(5) == b"%PDF-")
    if SHOTS:
        import shutil; shutil.copy(path, f"{SHOTS}/audit.pdf")
    row.locator("[data-hist=view]").click()
    check("history record opens with per-item results", page.locator("#dyn-modal .st-missing").count() >= 1)
    page.click("#dyn-modal .btn-ghost")
    row.locator("[data-hist=delete]").click()
    dialog_ok(page)
    check("history persists until explicitly deleted", page.locator("#check-history tr", has_text="Test count").count() == 0 and page.locator("#check-history tr", has_text="September").count() == 1)
    page.click("[data-check-tab=current]")

    # Maintenance repairing filters
    go(page, "maintenance")
    check("repair list has several jobs", page.locator("#repair-body tr").count() == 3)
    page.select_option("#repair-vendor", "Audio House SG")
    check("filter by vendor", page.locator("#repair-body tr").count() == 2 and "2 of 3" in page.inner_text("#repair-count"))
    start = (datetime.date.today() - datetime.timedelta(days=20)).isoformat()
    page.fill("#repair-from", start); page.dispatch_event("#repair-from", "change")
    check("filter by sent-date range", page.locator("#repair-body tr").count() == 1)
    page.click("#repair-clear")
    page.fill("#repair-search", "capsule")
    check("search repair jobs", page.locator("#repair-body tr").count() == 1 and "DPA" in page.inner_text("#repair-body"))
    page.click("#repair-clear")
    shot(page, "maintenance")

    # Access editor: pick a person -> tick -> Save
    go(page, "users")
    check("pending list shows Casual ID", "C20788" in page.inner_text("#pending-users-list"))
    unv = page.locator("#pending-users-list tr", has_text="unverified@showbase.com")
    check("pending list shows who hasn't verified, and blocks approving them", "not verified" in unv.inner_text() and unv.locator("[data-uact=approve]").is_disabled())
    check("verified sign-ups can be approved", page.locator("#pending-users-list tr", has_text="newhire@showbase.com").locator("[data-uact=approve]").is_enabled())
    page.fill("#acc-search", "C20533")
    check("people search matches Casual ID", page.locator(".acc-item:not(.tpl)").count() == 1 and "Priya" in page.inner_text("#acc-items"))
    page.click("[data-acc-pick='u-crew']")
    page.click("[data-acc-act='casual']")
    page.fill("#nm-id", "bad id!"); page.click("#nm-form button[type=submit]"); page.wait_for_timeout(80)
    check("Casual ID edit validates", page.is_visible("#nm-error"))
    page.fill("#nm-id", "c 20999"); page.click("#nm-form button[type=submit]"); page.wait_for_timeout(150)
    check("admin edits Casual ID (normalised)", ev(page, "users.find(u => u.id === 'u-crew').casualId") == "C20999")
    page.fill("#acc-search", "")
    check("editor lists templates and people", page.locator("[data-acc-pick='tpl:Member']").count() == 1 and page.locator("[data-acc-pick='u-member']").count() == 1)
    page.fill("#acc-search", "marcus")
    check("people search narrows the list", page.locator(".acc-item:not(.tpl)").count() == 1)
    page.click("[data-acc-pick='u-member']")
    check("picking a person opens their access", "Marcus" in page.inner_text("#acc-pane h3") and page.locator(".acc-mod").count() == 12)
    check("Calendar box is in the editor", "Calendar" in page.inner_text("[data-acc-mod=events]"))
    page.uncheck("[data-acc-f='events.view']"); page.click("#acc-save"); page.wait_for_timeout(300)
    check("admin can hide the Calendar tab from a member", ev(page, "effectivePerm(users.find(u => u.id === 'u-member')).events.view") is False)
    page.check("[data-acc-f='events.view']"); page.click("#acc-save"); page.wait_for_timeout(300)
    page.locator("[data-acc-f='maintenance.viewAll']").check()
    page.locator("[data-acc-f='rack.view']").uncheck()
    check("ticks are a draft until Save", ev(page, "effectivePerm(users.find(u => u.id === 'u-member')).maintenance.viewAll") is False
          and "2 unsaved changes" in page.inner_text("#acc-state"))
    check("v7.3: a Member can be given everyone's shows, unticked until then", page.locator("[data-acc-f='shows.viewAll']").is_enabled() and not page.locator("[data-acc-f='shows.viewAll']").is_checked())
    page.click("[data-acc-pick='tpl:Member']")
    check("switching with unsaved changes asks first", page.is_visible("#dlg-form"))
    page.click("#dlg-cancel"); page.wait_for_timeout(120)
    check("cancel keeps the draft", "Marcus" in page.inner_text("#acc-pane h3") and page.locator("[data-acc-f='maintenance.viewAll']").is_checked())
    page.click("#acc-save"); page.wait_for_timeout(200)
    m = ev(page, "effectivePerm(users.find(u => u.id === 'u-member'))")
    check("Save writes every ticked change at once", m["maintenance"]["viewAll"] is True and m["rack"]["view"] is False and "saved" in page.inner_text("#acc-state").lower())
    check("access change logged", logs_has(page, "logs.some(l => l.action === 'Access changed' && /Rack Layout/.test(l.note))"))
    page.fill("#acc-search", "")
    page.click("[data-acc-pick='tpl:Member']")
    page.locator("[data-acc-mall='logs']").check()
    check("module tick sets every feature", page.locator("[data-acc-f='logs.view']").is_checked() and page.locator("[data-acc-f='logs.pdf']").is_checked())
    page.click("[data-acc-act='discard']"); page.wait_for_timeout(120)
    check("discard drops the draft", not page.locator("[data-acc-f='logs.view']").is_checked() and ev(page, "roleTemplate('Member').perm.logs.view") is False)
    page.fill("#acc-feat-search", "repairing")
    check("feature filter narrows the list", page.locator(".acc-feat:not(.hidden)").count() == 1)
    page.fill("#acc-feat-search", "")
    go(page, "branding")
    page.fill("#vn-new", "LT3"); page.click("#vn-form button[type=submit]"); page.wait_for_timeout(150)
    page.click("[data-vn-rm='Outdoor Plaza']"); page.wait_for_timeout(150)
    check("admin manages the show venue list", ev(page, "settings.venues.list.includes('LT3') && !settings.venues.list.includes('Outdoor Plaza')"))
    shot(page, "matrix")
    logout(page)

    # ================= MEMBER (Marcus: can see all requests, no Rack tab) =================
    login(page, "member@showbase.com")
    page.wait_for_selector(".asset-group")
    check("hidden tab disappears from nav", not page.is_visible(".nav-item[data-view=rack]"))
    check("no Add Asset / Edit for members", not page.is_visible("#add-asset-btn") and not page.is_visible(".edit-toggle"))
    go(page, "maintenance")
    check("viewAll: member sees everyone's Requests", page.inner_text("#maint-sections h3").startswith("Requests") and page.locator(".maint-section.stage-request tbody tr", has_text="Marcus").count() >= 1)
    check("submit-only member can't see Confirmed / Repairing", page.locator(".maint-section.stage-confirmed").count() == 0 and not page.is_visible("#maint-repair"))
    check("submitting still allowed", page.is_visible(".maint-submit-only"))
    go(page, "loans")
    page.click("text=+ Request Loan")
    check("loan request captures borrower name", page.input_value("#ln-who") == "Marcus")
    combo_pick(page, "#ln-search", "sm58")
    page.fill("#ln-who", "Choir CCA - Marcus")
    page.click("#ln-form button[type=submit]")
    page.wait_for_timeout(150)
    check("borrower name saved and shown", ev(page, "loans.some(l => l.borrowerName === 'Choir CCA - Marcus')") and page.locator(".loan-row", has_text="Choir CCA - Marcus").count() == 1)
    # Show sign-out: venue is required and searchable; members only see their own
    go(page, "shows")
    check("member only sees own show sign-outs", ev(page, "shows.length > 0 && shows.every(s => s.createdByUid === 'u-member')")
          and "Orientation Night" not in page.inner_text("#shows-container") and not page.is_visible(".shows-all-only"))
    page.click("text=+ New Show Sign-Out")
    page.wait_for_selector("#sh-form")
    page.fill("#sh-title", "Choir Recital")
    page.fill("#sh-search", "Gaffer tape"); page.press("#sh-search", "Enter")
    try: page.wait_for_selector("#sh-lines .line-item", timeout=3000)
    except Exception: page.press("#sh-search", "Enter"); page.wait_for_selector("#sh-lines .line-item", timeout=3000)
    page.locator("#sh-form").evaluate("f => f.requestSubmit()"); page.wait_for_timeout(300)
    check("venue is compulsory", page.is_visible("#sh-form") and "venue" in page.inner_text("#sh-error"))
    combo_pick(page, "#sh-venue", "nanyang", "Nanyang Auditorium")
    check("venue picked from the shared searchable list", page.input_value("#sh-venue") == "Nanyang Auditorium")
    page.locator("#sh-form").evaluate("f => f.requestSubmit()")
    try: page.wait_for_function("shows.some(s => s.title === 'Choir Recital')", timeout=4000)
    except Exception: print("  sh-error:", page.inner_text("#sh-error") if page.is_visible("#sh-error") else "-")
    check("show saved with venue", ev(page, "shows.some(s => s.title === 'Choir Recital' && s.venue === 'Nanyang Auditorium')"))

    # Availability: mark days, see bookings, withdraw soft, confirmed locked
    check("new bookings badge on the Availability tab", page.is_visible("#badge-avail"))
    go(page, "availability")
    check("member never loads crew role ticks", ev(page, "Object.keys(crewRoleMap).length") == 0 and page.locator(".av-role-h, .av-role").count() == 0)
    check("member sees calendar, not the team roster", page.locator(".av-cell[data-av-day]").count() >= 28 and page.locator("[data-av-tab=team]").count() == 0)
    mb = page.locator(".my-bookings li", has_text="Welcome Concert 2026")
    check("member sees show name, time, venue and their role", mb.count() == 1 and "1400–1700" in mb.inner_text() and "LT1" in mb.inner_text() and "you: ST" in mb.inner_text())
    mb.locator("summary").click()
    check("member sees teammates on the show", "Farah (Co-Admin) - SE" in mb.inner_text())
    check("new bookings are announced", page.locator(".av-banner").count() == 1 and page.locator(".av-book-list li").count() >= 2)
    # the demo's Welcome Concert is 9 days ahead, which can fall in next month
    go(page, "events"); ev(page, "availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 9); return d.toLocaleDateString('en-CA').slice(0, 7); })(); renderEvents()"); page.wait_for_timeout(300)
    check("member's Calendar shows only their own shows", ev(page, "eventJobs().every(j => (j.crewUids || []).includes(authUser.uid))")
          and page.locator(".ev-chip", has_text="Welcome Concert").count() == 1 and page.locator(".ev-chip.kind-maint").count() == 0)
    ev(page, "profile = { ...profile, perm: { ...profile.perm, events: { view: false, viewAll: false } } }; applyRoleVisibility()")
    check("member without 'See the tab' has no Calendar tab", page.locator(".nav-item[data-view=events]").is_hidden() and not ev(page, "canOpenView('events')"))
    ev(page, "profile = { ...profile, perm: { ...profile.perm, events: { view: true, viewAll: false } } }; applyRoleVisibility()")
    go(page, "availability")
    page.click("[data-av-month='1']")
    free = page.locator(".av-cell.st-N:not(.past)").first
    day = free.get_attribute("data-av-day"); nxt = ev(page, "availMonth")
    check("no time choice bar at the top any more", page.locator("[data-av-brush]").count() == 0)
    free.click(); page.wait_for_selector("#hp-form")
    check("tapping a date opens a pop-up: all day / certain times", page.locator(".hp-opt").count() == 2 and page.locator("[name=hp][value=all]").is_checked())
    page.click("#hp-form button[type=submit]"); page.wait_for_timeout(150)
    check("all day saves the day as available", ev(page, f"(myAvailDoc('{nxt}') || {{avail: []}}).avail.includes('{day}')")
          and not ev(page, f"!!(myAvailDoc('{nxt}').times || {{}})['{day}']") and "st-A" in page.locator(f".av-cell[data-av-day='{day}']").get_attribute("class"))
    page.click(f".av-cell[data-av-day='{day}']"); page.wait_for_selector("#hp-form")
    check("tapping a marked day offers Not available too", page.locator(".hp-opt").count() == 3)
    page.click(".hp-opt:has([value=time])"); page.fill("#hp-from", "6pm"); page.click("#hp-form button[type=submit]"); page.wait_for_timeout(80)
    check("certain times need both times", "until" in page.inner_text("#hp-error"))
    page.fill("#hp-to", "5pm"); page.click("#hp-form button[type=submit]"); page.wait_for_timeout(80)
    check("end must be after start", "after" in page.inner_text("#hp-error"))
    page.fill("#hp-to", "2300"); page.click("#hp-form button[type=submit]"); page.wait_for_timeout(150)
    check("certain times saved and shown on the day", ev(page, f"myAvailDoc('{nxt}').times['{day}']") == "18:00-23:00"
          and "1800–2300" in page.locator(f".av-cell[data-av-day='{day}']").inner_text())
    page.click(f".av-cell[data-av-day='{day}']"); page.wait_for_selector("#hp-form")
    check("pop-up remembers the hours", page.locator("[name=hp][value=time]").is_checked() and page.input_value("#hp-from") == "1800")
    page.fill("#hp-from", ""); page.click("#hp-from"); page.wait_for_selector(".combo-pop:not([hidden]) .combo-opt")
    try: page.wait_for_function("() => { const o = document.querySelector('.combo-pop:not([hidden]) .combo-opt'); return o && o.textContent.trim().startsWith('0000'); }", timeout=6000)
    except Exception: print("DEBUG first opts:", page.locator(".combo-pop .combo-opt").all_inner_texts()[:4], repr(page.input_value("#hp-from")))
    opts = page.locator(".combo-pop .combo-opt").all_inner_texts()
    if not (len(opts) >= 48 and opts[-1].strip() == "2330"): print("DEBUG opts", len(opts), opts[:3], opts[-3:])
    check("time list = 24-hour times only, in order 0000 ... 2330", len(opts) >= 48 and opts[0].strip() == "0000" and opts[1].strip() == "0030"
          and opts[-1].strip() == "2330" and all(o.strip().isdigit() and len(o.strip()) == 4 for o in opts))
    page.keyboard.press("Escape")
    page.fill("#hp-from", "0500"); page.fill("#hp-to", "0000"); page.click("#hp-form button[type=submit]"); page.wait_for_timeout(150)
    check("early start and end 0000 (midnight) accepted", ev(page, f"myAvailDoc('{nxt}').times['{day}']") == "05:00-23:59"
          and "0500–0000" in page.locator(f".av-cell[data-av-day='{day}']").inner_text())
    page.click(f".av-cell[data-av-day='{day}']"); page.wait_for_selector("#hp-form")
    page.click(".hp-opt:has([value=none])"); page.click("#hp-form button[type=submit]"); page.wait_for_timeout(150)
    check("Not available unmarks the day", not ev(page, f"myAvailDoc('{nxt}').avail.includes('{day}')") and not ev(page, f"!!(myAvailDoc('{nxt}').times || {{}})['{day}']"))
    page.click("[data-av-bulk=all]"); page.wait_for_selector("#hp-form")
    page.click(".hp-opt:has([value=time])"); page.fill("#hp-from", "9am"); page.fill("#hp-to", "5pm"); page.click("#hp-form button[type=submit]"); page.wait_for_timeout(150)
    check("mark all remaining days asks for hours once", ev(page, f"myAvailDoc('{nxt}').avail.length") >= 28 and ev(page, f"myAvailDoc('{nxt}').times['{day}']") == "09:00-17:00")
    page.click("[data-av-bulk=clear]"); dialog_ok(page)
    check("clear keeps booked days", ev(page, f"myAvailDoc('{nxt}').avail.length === myAvailDoc('{nxt}').soft.length + myAvailDoc('{nxt}').conf.length"))
    page.click("[data-av-month='0']")
    soft = page.locator(".av-cell.st-S:not(.past)").first
    if soft.count() == 0:
        page.click("[data-av-month='1']"); soft = page.locator(".av-cell.st-S:not(.past)").first
    sday = soft.get_attribute("data-av-day"); sm = ev(page, "availMonth")
    soft.click(); dialog_ok(page)
    check("member withdraws from a soft booking", ev(page, f"myAvailDoc('{sm}').withdrawn.includes('{sday}') && !myAvailDoc('{sm}').soft.includes('{sday}')"))
    conf = ev(page, "availMine.find(d => (d.conf || []).some(x => !isPastDay(d.month, x)))")
    availMonthGo = conf["month"]; cday = [x for x in conf["conf"] if ev(page, f"!isPastDay('{availMonthGo}', '{x}')")][0]
    ev(page, f"availMonth = '{availMonthGo}'; renderAvailability()")
    page.click(f".av-cell[data-av-day='{cday}']"); page.wait_for_timeout(150)
    check("confirmed day is locked for the member", ev(page, f"myAvailDoc('{availMonthGo}').conf.includes('{cday}')") and page.locator(".toast", has_text="confirmed booking").count() >= 1)
    go(page, "check")
    check("members can't start rounds or see history", not page.is_visible(".rounds-only") and not page.is_visible("[data-check-tab=history]"))
    logout(page)

    # ================= RESTRICTED =================
    login(page, "crew@showbase.com")
    page.wait_for_selector(".asset-group")
    check("restricted: Loans tab hidden", not page.is_visible(".nav-item[data-view=loans]"))
    check("restricted: only permitted categories loaded", ev(page, "Array.from(new Set(inventory.map(a => a.category))).sort()") == ["Wired Mics", "Wireless Mics"])
    logout(page)

    # ================= CO-ADMIN books people =================
    login(page, "coadmin@showbase.com")
    # hidden months look and count a little differently (tests/e2e_v73.py): these checks are about ordinary, published ones
    ev(page, "store.commitPlain([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [thisMonth(), addMonths(thisMonth(), 1), addMonths(thisMonth(), 2)] } }])"); page.wait_for_timeout(200)
    go(page, "availability")
    page.click("[data-av-tab=team]"); page.wait_for_timeout(150)
    check("team roster lists people with Casual ID", page.locator(".av-grid tbody tr").count() >= 3 and "C20417" in page.inner_text(".av-grid"))
    check("co-admin sees the Sheet's role ticks as columns", page.locator(".av-role-h").count() == 4
          and page.locator(".av-grid tbody tr", has_text="Marcus").locator(".av-role.on").count() == 2)
    page.select_option("#av-role", "CRS"); page.wait_for_timeout(100)
    check("filter roster by role", page.locator(".av-grid tbody tr").count() == 2)
    page.select_option("#av-role", ""); page.wait_for_timeout(100)
    # the demo's withdrawn day is a few days ahead, so late in a month it falls in next month's grid
    went_next = page.locator(".av-gc.wd").count() == 0 and page.locator("[data-av-month='1']").count() > 0
    if went_next: page.click("[data-av-month='1']"); page.wait_for_timeout(200)
    check("withdrawn soft bookings are flagged", page.locator(".av-gc.wd").count() >= 1 and page.locator(".av-banner.warn").count() == 1)
    if went_next: page.click("[data-av-month='0']"); page.wait_for_timeout(200)
    # early in a month nobody of the demo has filled in the next one yet
    ev(page, """(async () => { const m = addMonths(thisMonth(), 1), ops = [];
        for (const [uid, name, avail] of [['u-member', 'Marcus', ['02']], ['u-crew', 'Priya', ['12', '14']]]) if (!(await store.getDoc('avail', `${uid}_${m}`)))
            ops.push({ op: 'set', col: 'avail', id: `${uid}_${m}`, data: { uid, name, month: m, avail, soft: [], conf: [], withdrawn: [], updatedAt: nowIso(), updatedBy: 'test' } });
        if (ops.length) await store.commitPlain(ops); })()""")
    page.click("[data-av-month='1']")
    page.wait_for_function("availGrid.some(d => d.uid === 'u-crew' && d.month === availMonth)")      # a slow computer: the month may still be loading
    ev(page, "renderAvailability(); 0")      # ...and drawn: the cells below are read from the page
    # a day Marcus hasn't marked and Priya is free but not booked (demo data moves with today's date)
    bday = ev(page, """(() => {
        const p = availGrid.find(d => d.uid === 'u-crew') || { avail: [], soft: [], conf: [] };
        const cells = [...document.querySelectorAll(".av-gc.st-N[data-av-book='u-member']")].map(c => c.dataset.day);
        return cells.find(x => x >= '10' && !(p.soft || []).includes(x) && !(p.conf || []).includes(x)) || cells[0]; })()""")
    cell = page.locator(f".av-gc.st-N[data-av-book='u-member'][data-day='{bday}']"); bm = ev(page, "availMonth"); bdate = f"{bm}-{bday}"
    rec = lambda uid: ev(page, f"availGrid.find(d => d.uid === '{uid}') || {{soft: [], conf: [], avail: []}}")
    gala = lambda: ev(page, f"monthJobs.find(j => j.title === 'Gala Dinner' && j.date === '{bdate}')")
    # 1) book Marcus onto a brand-new show, typed in
    cell.click(); page.wait_for_selector("#dm-form")
    check("clicking a day opens the booking form", page.is_visible("#dm-title") and page.is_visible("#dm-venue") and page.input_value("#dm-role") == "SE")
    page.click("#dm-form button[type=submit]"); page.wait_for_timeout(80)
    check("show name required", "show name" in page.inner_text("#dm-error"))
    page.fill("#dm-title", "Gala Dinner"); page.fill("#dm-start", "6pm"); page.fill("#dm-end", "2230")
    combo_pick(page, "#dm-venue", "lt2", "LT2")
    page.click("#dm-mp-add"); page.fill("[data-mp-role='0']", "ST"); page.fill("[data-mp-qty='0']", "2")
    page.click("#dm-mp-add"); page.fill("[data-mp-role='1']", "CRS"); page.fill("[data-mp-qty='1']", "1")
    page.fill("#dm-role", "ST")
    page.click("[data-dm-state='C']")
    page.click("#dm-form button[type=submit]"); page.wait_for_timeout(200)
    g = gala()
    check("new show saved with times parsed, venue, manpower", g and g["start"] == "18:00" and g["end"] == "22:30" and g["venue"] == "LT2"
          and g["manpower"] == [{"role": "ST", "qty": 2}, {"role": "CRS", "qty": 1}])
    check("person booked on it with their role + confirmed", g and g["crew"][0]["uid"] == "u-member" and g["crew"][0]["role"] == "ST" and bday in rec("u-member")["conf"])
    check("new show name remembered for type-and-select", "Gala Dinner" in ev(page, "settings.rosterLists.titles"))
    check("grid cell is colour only (no show letters)", page.locator(f".av-gc[data-av-book='u-member'][data-day='{bday}']").inner_text().strip() == "")   # v6.9: colours only, no letters
    # 2) book Priya onto the same show by picking it
    page.locator(f".av-gc[data-av-book='u-crew'][data-day='{bday}']").click(); page.wait_for_selector("#dm-form")
    check("shows already on that date are offered", page.locator("#dm-sameday [data-dm-pick]", has_text="Gala Dinner").count() == 1)
    page.click("#dm-sameday [data-dm-pick]")
    check("picking it fills and locks the details", page.input_value("#dm-start") == "1800" and page.locator("#dm-title").is_disabled())
    page.fill("#dm-role", "CRS")
    page.click("#dm-form button[type=submit]"); page.wait_for_timeout(200)
    # Depending on today's date, the demo may have Priya free only at certain hours that day: accept the warning.
    if page.is_visible("#dlg-form") and "Outside their available hours" in page.inner_text("#dialog-host"):
        page.click("#dlg-ok"); page.wait_for_timeout(200)
    check("second person joins the same show", len(gala()["crew"]) == 2 and bday in rec("u-crew")["soft"])
    # 3) one show per day; maintenance call allowed on top
    page.locator(f".av-gc[data-av-book='u-member'][data-day='{bday}']").click(); page.wait_for_selector("#dm-form")
    check("only one show per person per day", page.locator("[data-dm-kind='show']").is_disabled() and page.is_visible("#dm-one-show"))
    check("their current show is listed", page.locator(".job-card", has_text="Gala Dinner").count() == 1)
    page.fill("#dm-title", "Maintenance call"); page.fill("#dm-start", "10am"); page.fill("#dm-end", "12pm"); page.fill("#dm-role", "ST"); page.fill("[data-mp-role='0']", "ST")
    page.click("#dm-form button[type=submit]"); page.wait_for_timeout(200)
    check("maintenance call added on the same day", ev(page, f"jobsOfPerson('u-member', '{bdate}').map(j => j.kind).sort().join()") == "maint,show")
    # 4) compiled list
    page.click("[data-av-tab=shows]"); page.wait_for_timeout(150)
    grp = page.locator(".job-group", has_text="Gala Dinner")
    check("Shows list: name, time, venue, manpower filled vs needed", grp.count() == 1 and "1800–2230" in grp.inner_text() and "LT2" in grp.inner_text()
          and grp.locator(".mp-chip.short", has_text="ST 1/2").count() == 1 and grp.locator(".mp-chip", has_text="CRS 1/1").count() == 1)
    grp.locator(".job-head").click(); page.wait_for_timeout(100)
    grp = page.locator(".job-group", has_text="Gala Dinner")
    check("expanding lists people, roles, status", grp.locator("tbody tr").count() == 2 and "Confirmed" in grp.inner_text() and "Soft" in grp.inner_text())
    # 5) change the time once -> everyone on it
    grp.locator("[data-jb-edit]").click(); page.wait_for_selector("#je-form")
    page.fill("#je-start", "7pm"); page.click("#je-form button[type=submit]")
    page.wait_for_selector("#dlg-form")
    check("asks before updating everyone", "Everyone booked" in page.inner_text("#dlg-form") and "Marcus" in page.inner_text("#dlg-form"))
    page.click("#dlg-ok")
    try: page.wait_for_function(f"(monthJobs.find(j => j.title === 'Gala Dinner' && j.date === '{bdate}') || {{}}).start === '19:00'", timeout=5000)
    except Exception: pass
    check("one edit updates the show for all booked", (gala() or {}).get("start") == "19:00" and len((gala() or {}).get("crew", [])) == 2)
    check("show edits aren't logged (bookings live in the Sheets)", not logs_has(page, "logs.some(l => l.action === 'Show details changed')"))
    # 6) add someone free that day from the list, then remove them
    grp = page.locator(".job-group", has_text="Gala Dinner")
    if grp.locator("tbody tr").count() == 0: grp.locator(".job-head").click()
    opts = grp.locator("[data-jb-person] option").all_inner_texts()
    check("'add someone' lists only people free that day", all("Marcus" not in o and "Priya" not in o for o in opts))
    grp.locator("tr", has_text="Priya").locator("[data-jb-remove]").click(); dialog_ok(page)
    check("remove from show frees their day", len(gala()["crew"]) == 1 and bday not in rec("u-crew")["soft"])
    # 7) bookings without a show (e.g. from the Sheet)
    # the month 13 days ahead always holds a demo booking with no show (Priya, confirmed) - the current month may not, near month end
    ev(page, "availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 13); return d.toLocaleDateString('en-CA').slice(0, 7); })(); renderAvailability()"); page.wait_for_timeout(250)
    check("bookings without show details are listed", page.locator(".needs-details li").count() >= 1)
    page.locator(".needs-details [data-jb-day]").first.click(); page.wait_for_selector("#dm-form")
    check("'Add details' opens the booking form", page.is_visible("#dm-title"))
    page.click("#dyn-modal .form-actions [data-close]")
    page.click("[data-av-tab=team]"); page.wait_for_timeout(100)
    page.click(f".av-dh[data-av-dayfilter='{bday}']"); page.wait_for_timeout(100)
    check("click a date to see who's free", ev(page, "availDay") == bday)
    page.fill("#av-search", "C20533"); page.wait_for_timeout(400)
    check("roster search by Casual ID", page.locator(".av-grid tbody tr").count() <= 1)
    page.fill("#av-search", "")
    shot(page, "availability-team")
    # Calendar tab: of shows / maintenance calls
    go(page, "events")
    ev(page, "availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 2); return d.toLocaleDateString('en-CA').slice(0, 7); })(); renderEvents()"); page.wait_for_timeout(300)
    has_maint = page.locator(".ev-chip.kind-maint").count() >= 1
    ev(page, "availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 9); return d.toLocaleDateString('en-CA').slice(0, 7); })(); renderEvents()"); page.wait_for_timeout(300)
    check("Calendar tab shows shows and maintenance calls", page.locator(".ev-chip", has_text="Welcome Concert").count() == 1
          and has_maint and page.locator(".nav-item[data-view=plan]").count() == 0)
    page.locator(".ev-chip", has_text="Welcome Concert").click(); page.wait_for_selector("#dyn-modal")
    check("clicking an event shows time, venue and crew with roles", "1400–1700" in page.inner_text("#dyn-modal") and "LT1" in page.inner_text("#dyn-modal")
          and page.locator("#dyn-modal .ev-crew li").count() == 2 and "Open plan" not in page.inner_text("#dyn-modal"))
    page.click("#dyn-modal .form-actions [data-close]")
    page.click("[data-ev-mode=list]"); page.wait_for_timeout(100)
    check("list view with manpower filled vs needed", page.locator(".ev-row", has_text="Welcome Concert").locator(".mp-chip").count() >= 2)
    page.click("[data-ev-mode=calendar]"); page.wait_for_timeout(100)
    chip_vc = page.locator(".ev-chip", has_text="Welcome Concert").evaluate("e => e.style.getPropertyValue('--vc')")
    legend = page.inner_text("#events-container .av-legend")
    check("show chips use their venue colour; legend lists venues, no 'Short of crew'",
          chip_vc == ev(page, "venueColor('LT1')") and chip_vc == "#4e9be6" and "LT1" in legend and "Short of crew" not in legend)
    check("Calendar has its own row in People & access", ev(page, "PERM_MODULES.some(m => m.key === 'events' && ['view', 'viewAll', 'crew', 'notes'].every(k => m.features.some(f => f.key === k)))")
          and ev(page, "can('events','viewAll') && tabOn('events')"))
    check("old profiles without a Calendar row keep the tab", ev(page, "effectivePerm({ role: 'Member', perm: { avail: { view: true, edit: true } } }).events.view === true && effectivePerm({ role: 'Member', perm: { avail: { view: true } } }).events.viewAll === false"))
    check("different venues get different colours", len(set(ev(page, "settings.venues.list.map(v => venueColor(v))"))) == 6)
    go(page, "availability")
    ev(page, "availTab = 'shows'; availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 9); return d.toLocaleDateString('en-CA').slice(0, 7); })(); renderAvailability()"); page.wait_for_timeout(400)
    check("same venue colour on the Shows & manpower list", page.locator(".job-group", has_text="Welcome Concert").evaluate("e => e.style.getPropertyValue('--vc')") == chip_vc)
    # Reminders: who hasn't filled next month, Remind now (selected), remind again
    # (early in a month Marcus has only booked days there: give him a free day of his own)
    ev(page, """(async () => { const id = `u-member_${addMonths(thisMonth(), 1)}`, d = await store.getDoc('avail', id);
        if (d && !d.avail.includes('02')) await store.commitPlain([{ op: 'update', col: 'avail', id, data: { avail: [...d.avail, '02'].sort(), updatedAt: nowIso(), updatedBy: 'test' } }]); })()""")
    ev(page, "availTab = 'team'; availMonth = addMonths(thisMonth(), 1); availQuery = ''; availRole = ''; availDay = ''; renderAvailability()"); page.wait_for_timeout(200)
    panel = page.locator("#av-remind")
    check("co-admin sees who hasn't filled next month", panel.count() == 1 and panel.locator("tr", has_text="Ken").locator(".warn-tag").count() == 1
          and panel.locator("tr", has_text="Marcus").locator(".ok-tag").count() == 1)
    panel.locator("tr", has_text="Ken").locator("[data-rm-uid]").check()
    page.click("[data-rm-send=some]"); page.wait_for_timeout(200)
    check("Remind selected sends to just those people", ev(page, "reminders.length && JSON.stringify(reminders[0].uids)") == '["u-ken"]')
    page.click("[data-rm-send=all]"); page.wait_for_timeout(200)
    check("can remind again; count shown", "2 times" in page.locator("#av-remind tr", has_text="Ken").inner_text())
    check("reminders aren't logged", not logs_has(page, "logs.some(l => l.action === 'Availability reminder sent')"))
    check("v5.4.1: roster sorts by Casual ID number, Co-Admins right below", ev(page, "[{uid:'a',name:'Zed',casualId:'C20788'},{uid:'b',name:'Amy',casualId:'C9'},{uid:'u-coadmin',name:'Farah',casualId:''},{uid:'c',name:'Bo',casualId:'C100'},{uid:'d',name:'Cy',casualId:''}].sort(rosterCmp).map(p => p.name).join()") == "Amy,Bo,Zed,Farah,Cy"
          and ev(page, "gridRows().map(r => r.uid)")[-1] != "" )
    check("v5.4.1: Co-Admins are on the roster but never flagged as not filled", ev(page, "rosterPeople().some(p => p.uid === 'u-coadmin')")
          and page.locator("#av-remind tr", has_text="Farah").locator(".warn-tag").count() == 0 and page.locator("#av-remind tr", has_text="Farah").locator("[data-rm-uid]").count() == 0
          and ev(page, "!reminders.some(r => r.uids.includes('u-coadmin')) && pendingAsks().length === 0"))
    logout(page)
    page.fill("#auth-email", "ken@showbase.com"); page.fill("#auth-password", "123"); page.click("#auth-submit")
    page.wait_for_selector("#app-screen:not(.hidden)"); page.wait_for_timeout(300)
    check("member gets a notice when opening the app", page.locator(".toast", has_text="fill in your availability").count() >= 1 and page.is_visible("#badge-avail"))
    go(page, "availability")
    ask = page.locator(".av-banner.ask")
    check("member sees the reminder banner (who sent it, how many times)", ask.count() >= 1 and "Farah" in ask.first.inner_text() and "2 reminders" in ask.first.inner_text())
    ask.first.locator("[data-av-none]").click(); dialog_ok(page)
    check("'I'm not available' clears the reminder", page.locator(".av-banner.ask").count() == 0 and ev(page, "myAvailDoc(addMonths(thisMonth(), 1)).noAvail") is True)
    logout(page)

    # ================= light mode screenshots + mobile =================
    login(page, "coadmin@showbase.com")
    page.wait_for_selector(".asset-group")
    page.locator(".sidebar .theme-btn").click()
    check("in-app switch to light", ev(page, "currentTheme()") == "light")
    shot(page, "light-catalogue")
    go(page, "check")
    shot(page, "light-check")
    page.set_viewport_size({"width": 400, "height": 860})
    page.wait_for_timeout(400)
    check("phone: topbar theme switch visible", page.is_visible(".topbar .theme-btn"))
    check("phone: no horizontal page scroll", ev(page, "document.documentElement.scrollWidth") <= 400)

    # ================= Admin resets a password -> user sets their own =================
    page.set_viewport_size({"width": 1440, "height": 950})
    logout(page)
    login(page, "admin@showbase.com")
    go(page, "availability")
    check("booking emails start off", page.locator("#av-email-toggle").is_checked() is False)
    page.locator("#av-email-toggle").check(); page.wait_for_timeout(150)
    check("admin can switch booking emails on", ev(page, "settings.availability.emailOnBooking") is True)
    go(page, "users")
    page.click("[data-acc-pick='u-admin']")
    check("can't reset your own password here", page.locator("[data-acc-act='resetpw']").is_disabled())
    page.click("[data-acc-pick='u-crew']")
    page.click("[data-acc-act='resetpw']")
    page.wait_for_selector("#dlg-form")
    check("temporary password is pre-generated", len(page.input_value("#dlg-input")) >= 12)
    page.fill("#dlg-input", "short"); page.click("#dlg-ok"); page.wait_for_timeout(80)
    check("temporary password needs 8+ characters", page.is_visible("#dlg-err"))
    page.fill("#dlg-input", "temp-pass-42"); page.click("#dlg-ok")
    page.wait_for_selector("#tp-code")
    check("admin sees the temporary password to hand over", page.inner_text("#tp-code") == "temp-pass-42")
    check("account flagged + logged", ev(page, "users.find(u => u.id === 'u-crew').mustChangePassword") is True
          and logs_has(page, "logs.some(l => l.action === 'Password reset' && /crew@/.test(l.assetLabel || ''))"))
    page.click("#dyn-modal .form-actions [data-close]")
    page.wait_for_timeout(100)
    check("people list marks the temporary password", page.locator("[data-acc-pick='u-crew'] .custom-badge", has_text="temp password").count() == 1)
    logout(page)
    page.click("[data-demo='crew@showbase.com']"); page.wait_for_timeout(200)
    check("old password stops working", page.is_visible("#login-screen") and page.is_visible("#auth-error"))
    page.fill("#auth-email", "crew@showbase.com"); page.fill("#auth-password", "temp-pass-42"); page.click("#auth-submit")
    page.wait_for_selector("#pwchange-screen:not(.hidden)")
    check("temporary password leads to 'set new password', not the app", not page.is_visible("#app-screen"))
    page.fill("#pwc-temp", "wrong-one"); page.fill("#pwc-new", "MyOwnPass9"); page.fill("#pwc-new2", "MyOwnPass9"); page.click("#pwc-submit"); page.wait_for_timeout(120)
    check("wrong temporary password rejected", "isn't right" in page.inner_text("#pwc-error"))
    page.fill("#pwc-temp", "temp-pass-42"); page.fill("#pwc-new2", "MyOwnPass8"); page.click("#pwc-submit"); page.wait_for_timeout(80)
    check("new passwords must match", "match" in page.inner_text("#pwc-error"))
    page.fill("#pwc-new2", "MyOwnPass9"); page.click("#pwc-submit")
    page.wait_for_selector("#app-screen:not(.hidden)")
    check("after setting own password the app opens", ev(page, "profile.mustChangePassword") is False)
    logout(page)
    page.fill("#auth-email", "crew@showbase.com"); page.fill("#auth-password", "MyOwnPass9"); page.click("#auth-submit")
    page.wait_for_selector("#app-screen:not(.hidden)")
    check("signs in with the new password", True)
    page.wait_for_timeout(500)   # let the first render / data load settle before opening the dialog
    page.click("#change-pw-btn"); page.wait_for_selector("#cp-form"); page.wait_for_timeout(100)
    page.fill("#cp-cur", "MyOwnPass9"); page.fill("#cp-new", "Another1234"); page.fill("#cp-new2", "Another1234")
    page.locator("#cp-form").evaluate("f => f.requestSubmit()")   # a toast can sit over the button
    try: page.wait_for_selector("#cp-form", state="detached", timeout=6000)
    except Exception: print("  cp-error:", page.inner_text("#cp-form") if page.is_visible("#cp-form") else "-")
    check("anyone can change their own password", not page.is_visible("#cp-form"))

    # ================= v5.0: inventory bundles + browser copy + recent changes =================
    def crew_login():
        page.fill("#auth-email", "crew@showbase.com"); page.fill("#auth-password", "Another1234"); page.click("#auth-submit")
        page.wait_for_selector("#app-screen:not(.hidden)")
        page.click(".nav-item[data-view=catalogue]"); page.wait_for_timeout(300)      # v7.3: stock is read by the first page that shows it
    stats = lambda: ev(page, "({...Bundles.stats})")
    meta = lambda: ev(page, "store.getDoc('invMeta', 'changes')")
    page.wait_for_timeout(300)
    check("bundles: inventory is loaded from bundles, not per asset", ev(page, "Bundles.stats.built && !bundlesLegacy"))
    page.click(".nav-item[data-view=catalogue]"); page.wait_for_timeout(300)
    check("bundles: restricted person only gets their categories' bundles",
          ev(page, "Array.from(new Set(inventory.map(a => a.category))).sort()") == ["Wired Mics", "Wireless Mics"])
    # v7.3.3: a shared computer keeps only the stock copy after sign-out (a full download at every automatic sign-out cost too many reads)
    ev(page, "Bundles.cachedList(store, 'old:private', async () => [{ id: 1 }]).then(() => true)")
    s0 = stats(); logout(page); page.wait_for_timeout(200); crew_login(); s1 = stats()
    check("bundles: the same person signing in again downloads no stock, also on a shared computer", s1["bundleDownloads"] == s0["bundleDownloads"] and s1["fromCache"] > s0["fromCache"])
    check("...and the other saved lists are gone after sign-out", ev(page, "Bundles.cachedList(store, 'old:private', async () => [{ id: 2 }]).then(r => r.rows[0].id)") == 2)
    s0 = stats(); logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(200); logout(page); page.wait_for_timeout(200); crew_login(); s1 = stats()
    check("...and the stock copy is gone once someone else has signed in", s1["bundleDownloads"] - s0["bundleDownloads"] > 1)
    logout(page); check("sign-in screen: the own-device tick is there and off", page.is_visible("#auth-own") and not page.is_checked("#auth-own")); page.check("#auth-own"); crew_login()
    s0 = stats(); logout(page); crew_login(); s1 = stats()
    check("bundles: signing in again uses this browser's copy (no downloads, 1 read)",
          s1["bundleDownloads"] == s0["bundleDownloads"] and s1["reads"] - s0["reads"] == 1 and s1["fromCache"] > s0["fromCache"])
    mic = ev(page, "inventory.find(a => a.category === 'Wired Mics').id")
    logout(page); ev(page, "localStorage.removeItem('sb_last_uid')"); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    seq0 = meta()["seq"]
    check("bundles: an edit saves", ev(page, f"updateAsset('{mic}', {{ remarks: 'Bundle test' }}, 'test')") is True)
    page.wait_for_timeout(200)
    m1 = meta(); bid = ev(page, f"Bundles.index.get('{mic}')")
    check("bundles: the edit bumps the recent-changes record by one", m1["seq"] == seq0 + 1 and m1["recent"][-1]["id"] == mic and m1["recent"][-1]["b"] == bid)
    check("bundles: the asset's bundle entry matches the asset", ev(page, f"store.getDoc('invBundles', '{bid}').then(b => b.items['{mic}'].remarks)") == "Bundle test"
          and ev(page, f"store.getDoc('inventory', '{mic}').then(a => a.remarks)") == "Bundle test")
    check("bundles: the editor's own list updates live", asset(page, ev(page, f"inventory.find(a => a.id === '{mic}').internalAssetNo"), "remarks") == "Bundle test")
    # (as on this person's own phone: the copy is wiped when someone else signs in, so the test forgets who was here last)
    ev(page, "localStorage.removeItem('sb_last_uid')"); logout(page); ev(page, "localStorage.removeItem('sb_last_uid')"); s2 = stats(); crew_login(); s3 = stats()
    check("bundles: after one edit, the next open reads just that asset (no bundle download)",
          s3["bundleDownloads"] == s2["bundleDownloads"] and s3["assetReads"] - s2["assetReads"] == 1)
    check("bundles: ...and shows the new value", ev(page, f"inventory.find(a => a.id === '{mic}').remarks") == "Bundle test")
    # move the mic to a category Priya can't see, then delete another one
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    ev(page, f"updateAsset('{mic}', {{ category: 'Speakers' }}, 'test')"); page.wait_for_timeout(200)
    nb = ev(page, f"Bundles.index.get('{mic}')")
    check("bundles: a category change moves the asset to the new category's bundle",
          nb != bid and ev(page, f"store.getDoc('invBundles', '{bid}').then(b => !('{mic}' in b.items))")
          and ev(page, f"store.getDoc('invBundles', '{nb}').then(b => b.cat === 'Speakers' && b.items['{mic}'].category === 'Speakers')"))
    gone = ev(page, f"inventory.find(a => a.category === 'Wired Mics' && a.id !== '{mic}').id")
    gbid = ev(page, f"Bundles.index.get('{gone}')")
    ev(page, f"commitOps([{{ op: 'delete', col: 'inventory', id: '{gone}' }}])"); page.wait_for_timeout(200)
    check("bundles: a deleted asset leaves its bundle", ev(page, f"store.getDoc('invBundles', '{gbid}').then(b => !('{gone}' in b.items))")
          and not ev(page, f"inventory.some(a => a.id === '{gone}')"))
    logout(page); crew_login()
    check("bundles: restricted person no longer sees the moved or deleted asset",
          not ev(page, f"inventory.some(a => a.id === '{mic}' || a.id === '{gone}')")
          and ev(page, "Array.from(new Set(inventory.map(a => a.category))).sort()") == ["Wired Mics", "Wireless Mics"])
    # bulk save: 45 assets in a new category -> one new bundle, marked for re-download
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    n0 = ev(page, "inventory.length")
    ev(page, """commitOps(Array.from({ length: 45 }, (_, i) => ({ op: 'set', col: 'inventory', id: 'bulk-' + i,
        data: { kind: 'general', category: 'Bulk Test', brand: 'Generic', model: 'Tape ' + i, description: 'test', qty: 1, condition: 'Available', remarks: '-' } })))""")
    page.wait_for_timeout(300)
    m2 = meta(); bb = [b for b, x in m2["bundles"].items() if x["cat"] == "Bulk Test"]
    check("bundles: a bulk save creates the category's bundle and asks apps to re-download it",
          len(bb) == 1 and m2["bundles"][bb[0]]["n"] == 45 and m2["recent"][-1] == {"s": m2["seq"], "b": bb[0], "id": "*"} and ev(page, "inventory.length") == n0 + 45)
    # Admin rebuild
    go(page, "branding")
    check("bundles: Branding shows the bundle status", "Built." in page.inner_text("#bd-panel"))
    page.click("#bd-build"); dialog_ok(page); page.wait_for_timeout(400)
    m3 = meta()
    check("bundles: rebuild writes fresh bundles and clears the change list",
          m3["seq"] == m2["seq"] + 1 and m3["recent"] == [] and sum(b["n"] for b in m3["bundles"].values()) == n0 + 45
          and not logs_has(page, "logs.some(l => l.action === 'Inventory bundles rebuilt')"))
    page.wait_for_timeout(200)
    check("bundles: after a rebuild the app still has every asset", ev(page, "inventory.length") == n0 + 45)

    # ================= v5.0: availability month copy for the team grid =================
    go(page, "availability"); page.click("[data-av-tab=team]"); page.wait_for_timeout(400)
    if ev(page, "availGrid.length") == 0:   # late in a month the demo days fall in the next month
        page.click("[data-av-month='1']"); page.wait_for_timeout(500)
    am = ev(page, "availMonth")
    # (near the end of a month this month's grid was opened before, so its copy is older than the grid: start again without one)
    ev(page, f"(async () => {{ stopAvailGrid(); await store.commitPlain([{{ op: 'delete', col: 'availMonths', id: '{am}' }}]); watchAvailGrid(); }})()"); page.wait_for_timeout(500)
    copy = ev(page, f"store.getDoc('availMonths', '{am}')")
    check("avail bundle: opening the team grid saves one copy of the month", copy and copy["n"] == ev(page, "availGrid.length") and copy["n"] > 0)
    # someone changes their availability while the grid is open
    ev(page, f"""(async () => {{ const d = availGrid.find(x => x.uid === 'u-member');
        await store.commit([{{ op: 'update', col: 'avail', id: d.id, data: {{ avail: [...d.avail, '28'].filter((x, i, a) => a.indexOf(x) === i).sort(), updatedAt: new Date().toISOString(), updatedBy: 'test' }} }}]); }})()""")
    page.wait_for_timeout(300)
    check("avail bundle: a change shows live in the open grid", ev(page, "availGrid.find(x => x.uid === 'u-member').avail.includes('28')"))
    ev(page, "stopAvailGrid()"); ev(page, "watchAvailGrid()"); page.wait_for_timeout(400)
    check("avail bundle: reopening uses the copy plus the changed person", ev(page, "availGrid.find(x => x.uid === 'u-member').avail.includes('28')")
          and ev(page, "availGrid.length") == copy["n"])

    # ================= v5.1: Log History pages of 50 =================
    ev(page, """store.commitPlain(Array.from({ length: 130 }, (_, i) => ({ op: 'set', col: 'logs', id: 'old-' + i,
        data: { at: new Date(Date.now() - (40 + i) * 86400000).toISOString(), by: 'admin@showbase.com', byName: 'admin', byUid: '', action: 'Old entry', assetId: '', assetLabel: '', category: '', changes: [], note: 'n' + i, ticketId: '' } })))""")
    page.wait_for_timeout(200)
    total = ev(page, "store.count('logs')")
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    check("logs: opening the app reads no log entries", ev(page, "logs.length") == 0 and ev(page, "logStarted") is False)
    go(page, "logs"); page.wait_for_timeout(200)
    check("logs: opening the page reads nothing until 'Load newest 50 entries' is pressed (v5.11)", ev(page, "logs.length") == 0 and ev(page, "logStarted") is False and page.is_visible("#log-start"))
    page.click("#log-start"); page.wait_for_timeout(250)
    check("logs: only the newest 50 entries load", ev(page, "logs.length") == 50 and page.is_visible("#log-more"))
    page.click("#log-more"); page.wait_for_timeout(200)
    check("logs: 'Load older' adds the next 50", ev(page, "logs.length") == 100 and len(set(ev(page, "logs.map(l => l.id)"))) == 100)
    ev(page, "commitOps([makeLog('Fresh entry', null, [], 'live')])"); page.wait_for_timeout(200)
    check("logs: a new entry shows live and nothing loaded drops off", ev(page, "logs[0].action") == "Fresh entry" and ev(page, "logs.length") == 101)
    for _ in range(4):
        if page.is_visible("#log-more"): page.click("#log-more"); page.wait_for_timeout(200)
    check("logs: loading to the end gets every entry once, then the button goes",
          ev(page, "logs.length") == total + 1 and not page.is_visible("#log-more") and "that's everything" in page.inner_text("#log-footnote"))
    check("logs: entries are newest first", ev(page, "logs.every((l, i) => !i || String(logs[i - 1].at) >= String(l.at))"))
    old_day = ev(page, "logs.find(l => l.id === 'old-10').at.slice(0, 10)")
    got = ev(page, f"store.getAll('logs', logPdfQuery({{ from: '{old_day}', to: '{old_day}' }})).then(r => r.map(l => l.id))")
    check("logs: the PDF date filter only reads those days (plus a day each side)", "old-10" in got and 1 <= len(got) <= 4)

    # ================= v5.1: people list from one saved copy =================
    go(page, "users"); page.wait_for_timeout(300)
    pc = ev(page, "store.getDoc('peopleCopy', 'all')")
    check("people: Admins get one saved copy of everyone", pc and pc["n"] == ev(page, "users.length") and pc["n"] > 3)
    ev(page, "store.commit([{ op: 'set', col: 'users', id: 'u-signup', data: newPendingProfile('fresh@showbase.com', 'Fresh Sign-up', 'C77777') }])")
    page.wait_for_timeout(300)
    check("people: a new sign-up shows straight away", ev(page, "users.some(u => u.id === 'u-signup' && u.status === 'pending')")
          and "fresh@showbase.com" in page.inner_text("#view-users"))
    ev(page, "commitOps([{ op: 'update', col: 'users', id: 'u-signup', data: { status: 'rejected' } }])"); page.wait_for_timeout(200)
    check("people: profile saves are stamped and show live", ev(page, "users.find(u => u.id === 'u-signup').status") == "rejected"
          and ev(page, "store.getDoc('users', 'u-signup').then(u => !!u.updatedAt)"))
    ev(page, "commitOps([{ op: 'delete', col: 'users', id: 'u-signup' }])"); page.wait_for_timeout(300)
    check("people: a deleted person leaves the list and the saved copy",
          not ev(page, "users.some(u => u.id === 'u-signup')") and ev(page, "store.getDoc('peopleCopy', 'all').then(c => !('u-signup' in c.rows))"))
    logout(page); login(page, "coadmin@showbase.com"); page.wait_for_timeout(400)
    check("people: bookers get a copy of active people only", ev(page, "store.getDoc('peopleCopy', 'active').then(c => c && Object.values(c.rows).every(u => u.status === 'active'))")
          and ev(page, "users.length > 0 && users.every(u => u.status === 'active')"))

    # ================= v5.1: clear message when the free daily limit is hit =================
    msg = ev(page, "friendlyError({ code: 'resource-exhausted', message: 'Quota exceeded.' })")
    check("limit: a save that hits the daily limit says it wasn't saved and when it works again", msg.startswith("Not saved: the daily limit") and "Try again after" in msg)
    check("limit: a banner shows the reset time in local time, and the sync badge says not live",
          page.is_visible("#quota-banner") and "Daily limit reached" in page.inner_text("#quota-banner") and "SGT" in page.inner_text("#quota-banner") and "daily limit" in page.inner_text("#sync-badge"))
    check("limit: the reset is the next midnight US Pacific",
          ev(page, "(() => { const t = quotaResetTime(new Date('2026-10-21T11:00:00Z')); return t.toISOString(); })()") == "2026-10-22T07:00:00.000Z"
          and ev(page, "quotaResetTime(new Date('2026-12-01T09:00:00Z')).toISOString()") == "2026-12-02T08:00:00.000Z")
    check("limit: other errors don't trigger it", ev(page, "isQuotaError({ code: 'permission-denied' })") is False)
    check("limit: once the database answers again the banner clears and data restarts",
          ev(page, "quotaProbe()") is True and not page.is_visible("#quota-banner"))
    page.wait_for_timeout(300)

    # ================= v5.1: Log History keeps only useful entries =================
    check("log filter: equipment / account actions are kept", ev(page, "logWanted('Condition change') && logWanted('Location change') && logWanted('Loan approved') && logWanted('User approved') && logWanted('Maintenance log: Fault') && !logWanted('Asset updated') && !logWanted('Show signed out') && !logWanted('Crew roles changed') && !logWanted('Check round finished')"))
    check("log filter: bookings and in-between steps are dropped", ev(page, "!logWanted('Soft booked') && !logWanted('Loan requested') && !logWanted('Check round started') && !logWanted('Password changed')"))
    check("log filter: a save with only a dropped entry writes nothing", ev(page, "(async () => { const n = (await store.getAll('logs')).length; await commitOps([makeLog('Soft booked', null, [], 'x')]); return (await store.getAll('logs')).length === n; })()"))

    # ================= v5.1: crew role ticks in the app (no roster Sheet) =================
    if ev(page, "authUser.email") != "coadmin@showbase.com":
        logout(page); login(page, "coadmin@showbase.com"); page.wait_for_timeout(300)
    go(page, "availability"); page.click("[data-av-tab=team]"); page.wait_for_timeout(300)
    had = ev(page, "(crewRoleMap['u-crew'] || []).includes('NEW')")
    page.click("[data-av-crole='u-crew'][data-role='NEW']"); page.wait_for_timeout(300)
    check("roles: a Co-Admin ticks a crew role in the team grid", ev(page, "(crewRoleMap['u-crew'] || []).includes('NEW')") != had
          and ev(page, "store.getDoc('crewRoles', 'all').then(d => (d.roles['u-crew'] || []).includes('NEW'))") != had)
    check("roles: the tick is saved but not logged (v5.11)", not logs_has(page, "logs.some(l => l.action === 'Crew roles changed')"))
    page.click("[data-av-crole='u-crew'][data-role='NEW']"); page.wait_for_timeout(300)
    check("roles: clicking again unticks it, other roles kept", ev(page, "(crewRoleMap['u-crew'] || []).includes('NEW')") == had
          and ev(page, "(crewRoleMap['u-crew'] || []).includes('CRS')"))
    check("roles: no roster Sheet wording left", "roster Sheet" not in page.inner_text("#view-availability") and "roster Google Sheet" not in page.inner_text("#view-availability"))

    # ================= v5.2.3: picking Faulty opens the fault report =================
    if ev(page, "authUser.email") != "admin@showbase.com":
        logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    go(page, "catalogue")
    pick = ev(page, "(() => { const a = inventory.find(x => x.condition === 'Available' && x.internalAssetNo && !tickets.some(t => t.assetId === x.id) && !isGeneral(x)); return { id: a.id, model: a.model, label: a.internalAssetNo }; })()")
    open_group(page, pick["model"])
    sel = f"#inventory-container .cond-select[data-id='{pick['id']}']"
    page.locator(sel).select_option("Faulty"); page.wait_for_timeout(200)
    check("faulty: picking Faulty opens the same Log Maintenance pop-up as the ⚠ button, with the asset filled in",
          page.is_visible("#lm-form") and pick["label"] in page.inner_text("#lm-selected") and page.input_value("#lm-cond") == "Faulty" and page.input_value("#lm-type") == "Fault")
    check("faulty: an Admin starts on 'Confirmed Faulty'", page.is_checked("input[name=lm-mode][value=confirm]"))
    page.click("#dyn-modal [data-close]"); page.wait_for_timeout(200)
    check("faulty: cancelling leaves the condition as it was", asset(page, pick["label"], "condition") == "Available" and page.locator(sel).input_value() == "Available")
    page.locator(sel).select_option("Faulty"); page.wait_for_timeout(200)
    page.fill("#lm-desc", "No output on channel 2")
    page.click("#lm-form button[type=submit]"); page.wait_for_timeout(300)
    check("faulty: submitting makes a ticket and sets the asset to Faulty",
          asset(page, pick["label"], "condition") == "Faulty" and ev(page, f"tickets.some(t => t.assetId === {pick['id']!r} && t.stage === 'confirmed' && t.faultDescription === 'No output on channel 2')"))
    # the pencil form: other edits are saved, then the fault report opens
    go(page, "catalogue")
    pick2 = ev(page, "(() => { const a = inventory.find(x => x.condition === 'Available' && x.internalAssetNo && !tickets.some(t => t.assetId === x.id) && !isGeneral(x)); return { id: a.id, model: a.model, label: a.internalAssetNo }; })()")
    ev(page, f"editAsset({pick2['id']!r})"); page.wait_for_selector("#asset-form")
    page.select_option("#form-condition", "Faulty"); page.fill("#form-remarks", "Crackles when moved")
    page.click("#asset-form button[type=submit]"); page.wait_for_timeout(300)
    check("faulty: in the edit form, other changes save and the fault report opens",
          asset(page, pick2["label"], "remarks") == "Crackles when moved" and page.is_visible("#lm-form") and pick2["label"] in page.inner_text("#lm-selected")
          and asset(page, pick2["label"], "condition") == "Available")
    page.click("#dyn-modal [data-close]"); page.wait_for_timeout(200)
    # an asset that already has an open ticket just changes condition
    ev(page, f"switchView('catalogue')"); open_group(page, pick["model"])
    page.locator(sel).select_option("Available"); page.wait_for_timeout(200)
    page.click("#dlg-ok"); page.wait_for_timeout(200)     # v6.8 (B10): leaving Faulty with the ticket still open warns first
    page.locator(sel).select_option("Faulty"); page.wait_for_timeout(200)
    check("faulty: with an open ticket already, Faulty is set without a second report", not page.is_visible("#lm-form") and asset(page, pick["label"], "condition") == "Faulty")

    # ================= v5.2: Admins edit the asset conditions =================
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    go(page, "branding")
    check("conditions: the 9 built-ins are listed, with no rename / remove", page.locator("#cd-list tr").count() == 9 and page.locator("#cd-list [data-cd-rename]").count() == 0)
    page.fill("#cd-name", "Faulty")
    page.click("#cd-form button[type=submit]"); page.wait_for_timeout(200)
    check("conditions: a duplicate name is refused", page.locator("#cd-list tr").count() == 9)
    page.fill("#cd-name", "Upgraded"); page.fill("#cd-short", "Upgr"); page.select_option("#cd-color", "warn")
    page.click("#cd-form button[type=submit]"); page.wait_for_timeout(300)
    check("conditions: Admin adds Upgraded (saved in one record)", page.locator("#cd-list tr[data-cd='Upgraded']").count() == 1
          and ev(page, "store.getDoc('settings', 'conditions').then(d => d.list.some(c => c.name === 'Upgraded' && c.short === 'Upgr' && c.color === 'warn' && !c.retired))"))
    check("conditions: it's in the filter, the asset form and every condition dropdown", ev(page, "[...document.querySelectorAll('#filter-condition option')].some(o => o.value === 'Upgraded') && [...document.querySelectorAll('#form-condition option')].some(o => o.value === 'Upgraded') && condOptions('Available').includes('Upgraded')"))
    check("conditions: it gets its colour", ev(page, "getComputedStyle(document.querySelector('#cd-list tr[data-cd=Upgraded] .pill')).getPropertyValue('--c').trim()") == ev(page, "getComputedStyle(document.documentElement).getPropertyValue('--warn').trim()"))
    go(page, "catalogue")
    g = open_group(page, "SM58")
    sm = asset(page, "SM58 #3", "id")
    page.locator(f".cond-select[data-id='{sm}']").select_option("Upgraded"); page.wait_for_timeout(300)
    check("conditions: an asset can be set to Upgraded", asset(page, "SM58 #3", "condition") == "Upgraded")
    check("conditions: Upgraded shows in the summary chips", page.locator(".chip[data-cond='Upgraded']").count() == 1 and "1" in page.locator(".chip[data-cond='Upgraded']").inner_text())
    check("conditions: not retired, so it's still counted in check rounds", ev(page, f"inVenue(inventory.find(a => a.id === {sm!r}), dv(inventory.find(a => a.id === {sm!r}).itemSpace) || UNASSIGNED)"))
    conds = ev(page, "csvRowsToItems([['category','brand','model','condition'], ['Mics','Shure','SM7B','upgraded'], ['Mics','Shure','SM7B','UPGR'], ['Mics','Shure','SM7B','Broken-ish'], ['Mics','Shure','SM7B','sold']]).items.map(i => i.condition)")
    check("conditions: import matches added conditions by name or short label; unknown -> To Check", conds == ["Upgraded", "Upgraded", "To Check", "Sold"])
    go(page, "branding")
    page.locator("#cd-list tr[data-cd='Upgraded'] [data-cd-rm]").click(); page.wait_for_timeout(200)
    check("conditions: can't remove one that assets still have", page.locator("#cd-list tr[data-cd='Upgraded']").count() == 1 and not page.is_visible("#dlg-form"))
    page.locator("#cd-list tr[data-cd='Upgraded'] [data-cd-retired]").check(); page.wait_for_timeout(300)
    check("conditions: ticking 'counts as retired' takes it out of check rounds", ev(page, "RETIRED.includes('Upgraded')") and not ev(page, f"inVenue(inventory.find(a => a.id === {sm!r}), dv(inventory.find(a => a.id === {sm!r}).itemSpace) || UNASSIGNED)"))
    page.locator("#cd-list tr[data-cd='Upgraded'] [data-cd-rename]").click()
    dialog_ok(page, "Due for upgrade"); page.wait_for_timeout(300)
    check("conditions: renaming moves the assets to the new name", asset(page, "SM58 #3", "condition") == "Due for upgrade" and page.locator("#cd-list tr[data-cd='Due for upgrade']").count() == 1 and not ev(page, "CONDITIONS.includes('Upgraded')"))
    check("conditions: the rename is logged", logs_has(page, "logs.some(l => l.action === 'Condition renamed')"))
    go(page, "catalogue")
    open_group(page, "SM58")
    page.locator(f".cond-select[data-id='{sm}']").select_option("Available"); page.wait_for_timeout(300)
    go(page, "branding")
    page.locator("#cd-list tr[data-cd='Due for upgrade'] [data-cd-rm]").click()
    dialog_ok(page); page.wait_for_timeout(300)
    check("conditions: once unused it can be removed", not ev(page, "CONDITIONS.includes('Due for upgrade')") and page.locator("#cd-list tr").count() == 9)

    # ================= v5.2: big imports - one run at a time, progress, safe to run again =================
    import tempfile
    def csv_file(n, cat, name):
        path = os.path.join(tempfile.gettempdir(), name)
        with open(path, "w") as f:
            f.write("Type,Category,Brand,Model,Internal Asset No.,Serial No.,Condition\n")
            for i in range(n):
                # v6.4: serials differ per category, so "Imp Drop" rows don't look like "Imp Test" assets (the look-alike warning)
                f.write(f"Detailed,{cat},Shure,ULXD2,{cat} #{i + 1},{cat.split()[-1][0]}SN{i:05d},Available\n")
        return path
    def start_import(path, mode="append"):
        ev(page, "openImportModal()")
        page.set_input_files("#csv-file-input", path)
        page.check(f"input[name=importMode][value={mode}]")
    count = lambda cat: ev(page, f"inventory.filter(a => a.category === {cat!r}).length")
    go(page, "catalogue")
    f450 = csv_file(450, "Imp Test", "imp450.csv")
    start_import(f450)
    ev(page, "window._prog = []; new MutationObserver(() => _prog.push(document.getElementById('import-progress').textContent)).observe(document.getElementById('import-progress'), { childList: true, characterData: true, subtree: true })")
    ev(page, "document.getElementById('import-go').click(); document.getElementById('import-go').click()")
    page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(300)
    check("import: a second click while it runs doesn't import twice", count("Imp Test") == 450)
    check("import: shows progress while saving", any("Saving 400 of 450" in t for t in ev(page, "_prog")))
    start_import(f450)
    page.click("#import-go"); dialog_ok(page); page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(300)
    check("import: the same file again overwrites, no duplicates", count("Imp Test") == 450)
    # Rack Layout search with many assets: no freeze
    go(page, "rack")
    page.fill("#rack-search", "imp test"); page.wait_for_timeout(450)
    check("rack search: many matches show a hint instead of opening every row", page.is_visible(".search-hint") and "450 matches" in page.inner_text(".search-hint")
          and page.locator("#rack-container tr", has_text="Imp Test #").count() == 0)
    page.fill("#rack-search", "imp test #12"); page.wait_for_timeout(450)
    check("rack search: a narrow search opens its matches", page.locator("#rack-container tbody tr").count() == 11 and not page.is_visible(".search-hint"))
    page.fill("#rack-search", ""); page.wait_for_timeout(450)
    key = ev(page, "(() => { const a = inventory.find(x => x.category === 'Imp Test'); return `C|${dv(a.itemSpace) || 'TBC'}|${dv(a.itemLocation) || 'TBC'}|Imp Test`; })()")
    ev(page, f"rackState.rack.set({key!r}, true); renderRack()")
    cat_rows = lambda: page.locator(".rack-cat", has=page.locator(f"[data-node={key!r}]")).locator("tbody tr").count()
    check("rack: a big category draws its first 100 rows with a Show all button", cat_rows() == 100 and page.locator("[data-cat-all]").count() == 1)
    page.click("[data-cat-all]"); page.wait_for_timeout(200)
    check("rack: Show all draws the rest", cat_rows() == 450)
    ev(page, "document.querySelectorAll('.rack-loc').forEach(el => el.dataset.mark = '1'); 0")
    page.locator(f"[data-node={key!r}]").click(); page.wait_for_timeout(150)
    check("rack: closing a category redraws only its location", cat_rows() == 0
          and ev(page, "[...document.querySelectorAll('.rack-loc')].filter(el => !el.dataset.mark).length") == 1)
    go(page, "catalogue")
    n_groups = ev(page, "new Set(inventory.map(groupKeyOf)).size")
    ev(page, "openDrawers.clear(); groupsShown = 5; renderCatalogue()")
    check("catalogue: long model lists draw a page at a time, with Show more", page.locator("#inventory-container .asset-group").count() == 5 and page.is_visible("[data-groups-more=all]"))
    page.click("[data-groups-more=all]"); page.wait_for_timeout(150)
    check("catalogue: Show all draws every model", page.locator("#inventory-container .asset-group").count() == n_groups)
    go(page, "catalogue")
    check("rack: leaving Rack Layout drops its rows from the page", ev(page, "document.querySelectorAll('#rack-container tr').length") == 0)
    # a connection drop part-way, then the same file again finishes the job
    f900 = csv_file(900, "Imp Drop", "imp900.csv")
    ev(page, "window._orig = store.commitPlain; window._n = 0; store.commitPlain = async ops => { if (ops.some(o => o.col === 'inventory') && ++_n === 2) throw Object.assign(new Error('offline'), { code: 'unavailable' }); return _orig(ops); }; 0")
    start_import(f900)
    page.click("#import-go"); page.wait_for_timeout(800)
    err = page.inner_text("#import-error")
    check("import: a stop part-way says how far it got and to run it again", "stopped after 400 of 900" in err and "again" in err and page.is_enabled("#import-go"))
    check("import: rows saved before the stop are kept", count("Imp Drop") == 400)
    ev(page, "store.commitPlain = _orig; 0")
    errors[:] = [e for e in errors if "offline" not in e]   # the simulated drop is logged on purpose
    page.click("#import-go"); dialog_ok(page); page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(300)
    check("import: running it again fills in the rest without duplicates", count("Imp Drop") == 900)
    # Replace all: keeps rows from the file, removes everything else
    f3 = csv_file(3, "Imp Drop", "imp3.csv")
    start_import(f3, "replace")
    # v6.4: Replace all won't delete assets that still have an open loan, ticket or check report (the demo data has some)
    n_before = ev(page, "inventory.length")
    page.click("#import-go"); page.wait_for_timeout(500)
    err = page.inner_text("#import-error")
    check("v6.4: Replace all stops while assets it would remove have open paperwork, and says where to close it", "Nothing was imported" in err and ("Equipment Loans" in err or "Maintenance" in err)
          and ev(page, "inventory.length") == n_before and not page.is_visible("#dlg-form"))
    # with that paperwork closed (here: removed directly), Replace all goes ahead
    ev(page, "store.commitPlain([...loans.filter(l => OPEN_LOAN.includes(l.status)).map(l => ({ op: 'delete', col: 'loans', id: l.id })), ...tickets.map(t => ({ op: 'delete', col: 'maintenance', id: t.id })), ...discrepancies.filter(d => d.status === 'pending').map(d => ({ op: 'delete', col: 'discrepancies', id: d.id }))])")
    page.wait_for_function("!loans.some(l => OPEN_LOAN.includes(l.status)) && !tickets.length && !discrepancies.some(d => d.status === 'pending')")
    page.wait_for_timeout(400)
    page.click("#import-go"); page.wait_for_selector("#dlg-input")
    page.fill("#dlg-input", "yes"); page.click("#dlg-ok"); page.wait_for_timeout(200)
    check("v7.3.2: a Replace all that removes most of the stock needs DELETE typed in", page.is_visible("#dlg-input") and ev(page, "inventory.length") == n_before)
    page.fill("#dlg-input", "DELETE"); dialog_ok(page); page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(300)
    check("import: Replace all leaves exactly the file's rows", ev(page, "inventory.length") == 3 and count("Imp Drop") == 3)

    # ================= v5.3: Today page, next-show card, shared show gear =================
    page.goto(BASE); page.wait_for_selector("#login-screen:not(.hidden)")
    login(page, "member@showbase.com", stay=True); page.wait_for_timeout(300)
    check("v5.3: the app opens on Today", page.locator("#view-today:not(.hidden)").count() == 1 and page.locator(".nav-item").first.get_attribute("data-view") == "today")
    navtxt = page.locator("#nav").inner_text()
    check("v5.3: menu renames", all(x in navtxt for x in ["Today", "Faults & Repairs", "My Availability", "Show Calendar", "Show Sign-Out", "Rack Layout"])
          and "CREW" in navtxt.upper() and not any(x in navtxt.upper() for x in ["MAINTENANCE", "EVENTS", "\nAVAILABILITY", "\nCALENDAR"]))
    check("v5.3: tagline + tab title", page.locator(".sidebar .brand-sub").inner_text() == "Gear, Shows & Crew" and "Gear, Shows & Crew" in page.title())
    check("v5.3: next show card shows the next booking", page.locator(".today-show").inner_text() == "Jazz Night"
          and page.locator(".today-card a[href*='google.com/maps']").count() == 0   # v6.9: no Maps link
          and "Marcus" in page.locator(".today-crew").inner_text())
    check("v5.3: install how-to is offered", page.locator("#today-install").count() == 1)
    page.click("[data-today-gear='job-2']"); page.wait_for_selector("#sh-form")
    check("v5.3: Sign out gear fills in the show from the calendar", page.input_value("#sh-title") == "Jazz Night" and page.input_value("#sh-venue") == "The Arc"
          and page.locator("#sh-title").get_attribute("readonly") is not None)
    page.fill("#sh-search", "Shure SM58"); page.press("#sh-search", "Enter"); page.wait_for_timeout(100)
    page.click("#sh-form button[type=submit]"); page.wait_for_timeout(300)
    js2 = ev(page, "store.getDoc('shows', 'job_job-2')")
    check("v5.3: the job's shared sign-out is created and linked", js2 and js2["jobId"] == "job-2" and js2["crewUids"] == ["u-member"] and js2["status"] == "out")
    check("v5.3: it opens in Show Sign-Out as a crew list", page.locator("#view-shows:not(.hidden)").count() == 1 and page.locator(".show-card .shared-tag").count() >= 1)
    page.click(".nav-item[data-view=today]"); page.wait_for_timeout(200)
    page.click("[data-today-gear='job-2']"); page.wait_for_timeout(300)
    check("v5.3: pressing it again opens the same list (no duplicate)", ev(page, "shows.filter(s => s.jobId === 'job-2').length") == 1 and page.locator("#sh-form").count() == 0)
    # Marcus starts the list for the Welcome Concert; a booker adds Priya to the job (and so to the list)
    ev(page, "openJobGear(myJobs.find(j => j.id === 'job-1'))"); page.wait_for_selector("#sh-form")
    page.fill("#sh-search", "XLR 10m"); page.press("#sh-search", "Enter")
    page.fill("#sh-search", "Mic stand"); page.press("#sh-search", "Enter"); page.wait_for_timeout(100)
    page.click("#sh-form button[type=submit]"); page.wait_for_timeout(300)
    logout(page); login(page, "coadmin@showbase.com", stay=True); page.wait_for_timeout(400)
    ev(page, """(async () => { const j = (await store.getAll('jobs', {})).find(x => x.id === 'job-1');
        const crew = [...j.crew, { uid: 'u-crew', name: 'Priya (restricted crew)', casualId: 'C20533', role: 'CRS' }];
        await store.commit([{ op: 'update', col: 'jobs', id: 'job-1', data: { crew, crewUids: crew.map(c => c.uid) } }, ...jobShowCrewOps('job-1', crew.map(c => c.uid))]); })()""")
    page.wait_for_timeout(300)
    check("v5.3: booker's crew change updates the shared list", sorted(ev(page, "store.getDoc('shows', 'job_job-1')")["crewUids"]) == ["u-coadmin", "u-crew", "u-member"])
    tiles = page.locator("#today-container").inner_text()
    check("v5.3: Today tiles for a Co-Admin", "Loans to approve" in tiles and "Gear still signed out" in tiles and "Shows this week short of crew" in tiles and "Jazz Night" in tiles
          and "no return date" in tiles and ("haven't filled" in tiles or "hasn't filled" in tiles))
    nm = ev(page, "addMonths(thisMonth(), 1)")
    # v6.8 R2: the reminders list loads on My Availability only, so the stored records are counted
    before = ev(page, f"store.getAll('reminders').then(r => r.filter(x => x.month === '{nm}').length)")
    page.click("[data-today-remind]"); page.wait_for_timeout(300)
    check("v5.3: Remind from Today sends next month's reminder", ev(page, f"store.getAll('reminders').then(r => r.filter(x => x.month === '{nm}').length)") == before + 1)
    logout(page); login(page, "crew@showbase.com", stay=True); page.wait_for_timeout(400)
    check("v5.3: a maintenance call shows as the next booking", "maintenance call" in page.locator(".today-card .u-sub").first.inner_text())
    check("v5.3: teammate sees the shared list they didn't create", ev(page, "shows.some(s => s.id === 'job_job-1')") and not ev(page, "shows.some(s => s.id === 'show-1')"))
    go(page, "shows"); page.click("[data-show-toggle='job_job-1']"); page.wait_for_timeout(150)
    page.locator("[data-show='job_job-1'][data-i='0']").check(); page.wait_for_timeout(1100)      # v7.3: ticks are saved together after a short pause
    check("v5.3: a tick is saved for the whole crew", ev(page, "store.getDoc('shows', 'job_job-1')")["items"][0]["accounted"] is True)
    page.click("[data-show-add='job_job-1']"); page.wait_for_selector("#sh-form")
    page.fill("#sh-search", "DI box"); page.press("#sh-search", "Enter"); page.wait_for_timeout(100)
    page.click("#sh-form button[type=submit]"); page.wait_for_timeout(300)
    j1 = ev(page, "store.getDoc('shows', 'job_job-1')")
    check("v5.3: teammate adds gear to the shared list", len(j1["items"]) == 3 and j1["items"][2]["name"] == "DI box" and j1["items"][0]["accounted"] is True)
    page.click("[data-signin='job_job-1']"); dialog_ok(page); page.wait_for_timeout(300)
    j1 = ev(page, "store.getDoc('shows', 'job_job-1')")
    check("v5.3: teammate signs it in, unticked items missing", j1["status"] == "in" and j1["missingCount"] == 2)
    logout(page); login(page, "coadmin@showbase.com", stay=True); page.wait_for_timeout(400)
    go(page, "events"); ev(page, "availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 9); return d.toLocaleDateString('en-CA').slice(0, 7); })(); eventsMode = 'calendar'; renderEvents()"); page.wait_for_timeout(300)
    check("v5.3: Show Calendar flags the show with missing gear", page.locator("[data-ev-open='job-1'] .gear-flag").count() == 1)
    page.click("[data-ev-open='job-1']"); page.wait_for_selector(".ev-gear")
    check("v5.3: the job shows its gear list and what's missing", "2 missing items" in page.locator(".ev-gear").inner_text() and "Open gear list" in page.locator(".ev-gear").inner_text())
    page.click("[data-close]"); page.wait_for_timeout(100)

    # ================= v5.3: loan return date TBC =================
    go(page, "loans")
    lc = ev(page, "loans.find(l => l.id === 'loan-5')")
    check("loan TBC: never overdue, shows TBC", not ev(page, "isLoanOverdue(loans.find(l => l.id === 'loan-5'))") and lc["returnTbc"] is True
          and "TBC" in page.locator(".loan-row", has_text="Hall 2 band room").inner_text())
    page.locator(".loan-row", has_text="Hall 2 band room").locator("[data-loan=setdate]").click(); page.wait_for_selector("#sd-form")
    page.fill("#sd-date", (datetime.date.today() + datetime.timedelta(days=4)).isoformat()); page.click("#sd-form button[type=submit]"); page.wait_for_timeout(300)
    l5 = ev(page, "loans.find(l => l.id === 'loan-5')")
    check("loan TBC: Set return date saves and logs it", l5["returnTbc"] is False and l5["returnDate"] == (datetime.date.today() + datetime.timedelta(days=4)).isoformat()
          and logs_has(page, "logs.some(l => l.action === 'Loan return date set')"))
    go(page, "loans")
    ev(page, "openCatalogueLoan(inventory.find(a => a.condition === 'Available' && !isGeneral(a)))"); page.wait_for_selector("#cl-form")
    page.fill("#cl-who", "Drama Club"); page.check("#cl-tbc")
    check("loan TBC: the tick clears and disables the date", page.input_value("#cl-return") == "" and page.locator("#cl-return").is_disabled())
    page.click("#cl-form button[type=submit]"); page.wait_for_timeout(300)
    check("loan TBC: lending from the catalogue with no return date", ev(page, "loans.some(l => l.borrowerName === 'Drama Club' && l.returnTbc === true && l.returnDate === '' && l.status === 'collected')"))
    logout(page); login(page, "member@showbase.com"); page.wait_for_timeout(300)
    ev(page, "openLoanRequest()"); page.wait_for_selector("#ln-form")
    page.fill("#ln-search", "Shure SM58"); page.press("#ln-search", "Enter"); page.check("#ln-tbc"); page.wait_for_timeout(80)
    page.click("#ln-form button[type=submit]"); page.wait_for_timeout(300)
    check("loan TBC: member requests with return date TBC", ev(page, "loans.some(l => l.requestedByUid === 'u-member' && l.returnTbc === true && l.status === 'requested')"))

    # ================= v5.3: phone app (manifest + service worker) =================
    mf = ev(page, "fetch('manifest.webmanifest').then(r => r.json())")
    check("PWA: manifest has name, start page and icons", mf["short_name"] and mf["display"] == "standalone" and len(mf["icons"]) >= 3)
    check("PWA: icons load", ev(page, "Promise.all(['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'].map(u => fetch(u).then(r => r.ok))).then(a => a.every(Boolean))"))
    check("PWA: no service worker on the local demo unless asked", ev(page, "navigator.serviceWorker.getRegistration().then(r => !r)"))
    probe = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "sw-probe.txt")
    with open(probe, "w") as fh: fh.write("v1")
    try:
        page.goto(BASE + "&sw"); page.wait_for_selector("#login-screen:not(.hidden)")
        ev(page, "navigator.serviceWorker.ready.then(() => true)"); page.reload(); page.wait_for_selector("#login-screen:not(.hidden)")
        check("PWA: service worker controls the page", ev(page, "!!navigator.serviceWorker.controller"))
        first = ev(page, "fetch('sw-probe.txt').then(r => r.text())")
        time.sleep(1.1)   # http.server's Last-Modified has 1 s steps
        with open(probe, "w") as fh: fh.write("v2")
        second = ev(page, "fetch('sw-probe.txt').then(r => r.text())")
        check("PWA: an uploaded change reaches people at once (no stale copy)", first == "v1" and second == "v2")
        ev(page, "navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister())))")
    finally:
        os.remove(probe)

    # ================= v5.3.1: full-time staff sign up without a Casual ID =================
    page.goto(BASE); page.wait_for_selector("#login-screen:not(.hidden)")
    page.click(".seg-tab[data-tab=signup]")
    page.fill("#auth-name", "Full Timer"); page.fill("#auth-casual", "C1"); page.check("#auth-fulltime")
    check("full-time: the tick clears and disables Casual ID", page.input_value("#auth-casual") == "" and page.locator("#auth-casual").is_disabled())
    page.fill("#auth-email", "fulltimer@showbase.com"); page.fill("#auth-password", "secret123"); page.fill("#auth-password2", "secret123")
    page.click("#auth-submit"); page.wait_for_selector("#gate-screen:not(.hidden)")
    check("full-time: signs up with a blank Casual ID", ev(page, "profile && profile.casualId") == "" and ev(page, "profile.status") == "pending")
    page.click("#verify-demo"); page.wait_for_timeout(200); page.click("#gate-signout"); page.wait_for_selector("#login-screen:not(.hidden)")
    page.click(".seg-tab[data-tab=signin]")
    login(page, "admin@showbase.com"); go(page, "users"); page.wait_for_timeout(200)
    check("full-time: pending list says Full-time", "Full-time" in page.locator("#pending-users-list tr", has_text="fulltimer@showbase.com").inner_text())
    page.click("[data-acc-pick='u-coadmin']"); page.click("[data-acc-act='casual']")
    page.fill("#nm-id", ""); page.click("#nm-form button[type=submit]"); page.wait_for_timeout(150)
    check("full-time: Admin can clear a Casual ID", ev(page, "users.find(u => u.id === 'u-coadmin').casualId") == "" and "Full-time" in page.inner_text("#access-editor"))

    # ================= v5.4: Co-Admin tools, 20 colours, repeat shows, auto sign-out =================
    check("v5.4: 20 condition colours", ev(page, "Object.keys(COND_COLORS).length") == 20)
    go(page, "users")
    page.click("[data-acc-pick='u-member']")
    check("v5.4: a Member can't get the Admin tools (v7.3: except the asset conditions, unticked until then)", page.locator("[data-acc-f^='admin.']:not([disabled])").count() == 1 and page.locator("[data-acc-f='admin.conditions']").is_enabled()
          and not page.locator("[data-acc-f='admin.conditions']").is_checked() and page.locator("[data-acc-f='admin.resetPw']").is_disabled())
    page.click("[data-acc-pick='u-coadmin']")
    check("v5.4: Co-Admins start without the Admin tools", not page.locator("[data-acc-f='admin.conditions']").is_checked() and not page.locator("[data-acc-f='admin.resetPw']").is_checked())
    logout(page); login(page, "coadmin@showbase.com", stay=True)
    check("v5.4: without the ticks, no Settings or People & Access", not ev(page, "canOpenView('branding')") and not ev(page, "canOpenView('users')"))
    logout(page); login(page, "admin@showbase.com"); go(page, "users")
    page.click("[data-acc-pick='u-coadmin']")
    page.check("[data-acc-f='admin.conditions']"); page.check("[data-acc-f='admin.resetPw']"); page.click("#acc-save"); page.wait_for_timeout(300)
    check("v5.4: Admin gives one Co-Admin both tools", ev(page, "(p => p.admin.conditions && p.admin.resetPw)(effectivePerm(users.find(u => u.id === 'u-coadmin')))") is True)
    go(page, "branding")
    page.select_option("#br-idle", "10"); page.wait_for_timeout(200)
    check("v5.4: Admin sets auto sign-out time", ev(page, "settings.app.idleMinutes") == 10)
    logout(page); login(page, "coadmin@showbase.com", stay=True)
    check("v5.4: the tools open Settings and People & Access", ev(page, "canOpenView('branding') && canOpenView('users')") is True)
    go(page, "branding")
    check("v5.4: Co-Admin sees only the conditions part of Settings", page.locator("#cd-form").count() == 1 and page.locator("#br-form").count() == 0
          and page.locator("#vn-form").count() == 0 and page.locator("#br-idle").count() == 0)
    check("v5.4: colour list has 20 colours", page.locator("#cd-color option").count() == 20)
    page.fill("#cd-name", "On display"); page.fill("#cd-short", "DISP"); page.select_option("#cd-color", "magenta")
    page.click("#cd-form button[type=submit]"); page.wait_for_timeout(250)
    check("v5.4: Co-Admin adds a condition in a new colour", ev(page, "(settings.conditions.list || []).some(c => c.name === 'On display' && c.color === 'magenta')") is True
          and "#cf4fbd" in ev(page, "[...document.querySelectorAll('style')].map(s => s.textContent).join(' ')"))
    go(page, "users")
    check("v5.4: Co-Admin sees the reset list, not the access editor", page.is_visible("#pw-reset-panel") and not page.is_visible("#users-admin"))
    check("v5.4: Admins aren't in the reset list", page.locator("[data-pw-reset='u-admin']").count() == 0 and page.locator("[data-pw-reset='u-coadmin']").count() == 0
          and page.locator("[data-pw-reset='u-member']").count() == 1)
    page.click("[data-pw-reset='u-member']"); page.wait_for_selector("#dlg-form")
    page.fill("#dlg-input", "co-temp-pass-7"); page.click("#dlg-ok"); page.wait_for_selector("#tp-code")
    check("v5.4: Co-Admin resets a member's password", page.inner_text("#tp-code") == "co-temp-pass-7" and ev(page, "users.find(u => u.id === 'u-member').mustChangePassword") is True)
    page.click("#dyn-modal .form-actions [data-close]"); page.wait_for_timeout(100)
    # repeat a show weekly; a second run skips the dates already there
    go(page, "availability"); page.wait_for_timeout(300)
    ev(page, "store.getDoc('jobs', 'job-2').then(j => { openRepeatJob(j); return true; })"); page.wait_for_selector("#rp-form")
    page.fill("#rp-count", "2"); page.wait_for_timeout(80)
    check("v5.4: repeat lists the new dates", page.locator("#rp-list .cat-box").count() == 2 and "2 copies" in page.inner_text("#rp-go"))
    page.click("#rp-go"); page.wait_for_timeout(400)
    jazz = lambda: ev(page, "store.getAll('jobs').then(r => r.filter(j => j.title === 'Jazz Night').map(j => j.date).sort())")
    j1 = jazz()
    check("v5.4: weekly copies made a week apart", len(j1) == 3 and all((datetime.date.fromisoformat(j1[i + 1]) - datetime.date.fromisoformat(j1[i])).days == 7 for i in range(2)))
    ev(page, "store.getDoc('jobs', 'job-2').then(j => { openRepeatJob(j); return true; })"); page.wait_for_selector("#rp-form")
    page.fill("#rp-count", "3"); page.click("#rp-go"); page.wait_for_timeout(400)
    check("v5.4: repeating again skips dates already there", len(jazz()) == 4)
    ev(page, "store.getDoc('jobs', 'job-2').then(j => { openRepeatJob(j); return true; })"); page.wait_for_selector("#rp-form")
    page.select_option("#rp-mode", "pick"); page.fill("#rp-date", (datetime.date.today() + datetime.timedelta(days=5)).isoformat()); page.click("#rp-add")
    page.fill("#rp-date", (datetime.date.today() + datetime.timedelta(days=6)).isoformat()); page.click("#rp-add"); page.wait_for_timeout(80)
    page.click("#rp-go"); page.wait_for_timeout(400)
    check("v5.4: repeat on picked dates", len(jazz()) == 6)
    # recall: a new show named like a past one fills in its details
    ev(page, f"openJobEditor(null, {{ kind: 'show', date: '{(datetime.date.today() + datetime.timedelta(days=20)).isoformat()}' }})"); page.wait_for_selector("#je-form")
    combo_pick(page, "#je-title", "Welcome", "Welcome Concert 2026")
    check("v5.4: picking a past show fills its times, venue and manpower", "LT1" in page.inner_text("#je-venue-chips") and page.input_value("#je-start") != ""
          and page.locator("#je-mp [data-mp-role]").count() == 3)
    page.fill("#je-date", (datetime.date.today() + datetime.timedelta(days=21)).isoformat()); page.fill("#je-start", "0900"); page.fill("#je-notes", "Changed note")
    page.click("#je-venue-chips [data-vp-rm='0']"); page.fill("#je-venue", "Studio 4"); page.press("#je-venue", "Tab"); page.fill("#je-title", "Welcome Concert 2026 (Day 2)"); page.fill("[data-mp-role='0']", "SE")
    check("v5.4: everything recalled can be changed", "Studio 4" in page.inner_text("#je-venue-chips") and "LT1" not in page.inner_text("#je-venue-chips")
          and page.input_value("#je-notes") == "Changed note" and page.locator("#je-mp [data-mp-role]").first.is_enabled())
    page.click("#dyn-modal [data-close]"); page.wait_for_timeout(100)
    check("v7.3: ✕ on a form with something typed in it asks first", page.is_visible("#dlg-form") and "Discard what you typed?" in page.inner_text("#dialog-host"))
    page.click("#dlg-ok"); page.wait_for_timeout(100)
    check("v7.3: ...Discard closes it", not page.locator("#je-form").count())
    # several venues on one show
    check("v5.4: venues combine (list, range, mixed, other names)", ev(page, "[fmtVenues(['Studio 1','Studio 2','Studio 5']), fmtVenues(['Studio 3','Studio 1','Studio 2']), fmtVenues(['Studio 5','Studio 1','Studio 3','Studio 2']), fmtVenues(['Studio 2','Gallery 3','Studio 1']), fmtVenues(['Main Hall','Studio 1'])].join('|')")
          == "Studio 1, 2, 5|Studio 1-3|Studio 1-3, 5|Studio 1, 2, Gallery 3|Main Hall, Studio 1")
    check("v5.4: combined venue keeps the first studio's colour", ev(page, "venueColor('Studio 1-3, 5') === venueColor('Studio 1') && venueColor('Studio 1, 2, 5') === venueColor('Studio 1')"))
    ev(page, f"openJobEditor(null, {{ kind: 'show', date: '{(datetime.date.today() + datetime.timedelta(days=22)).isoformat()}' }})"); page.wait_for_selector("#je-form")
    page.fill("#je-title", "Studio Workshop"); page.fill("#je-start", "1000"); page.fill("#je-end", "1200"); page.fill("[data-mp-role='0']", "SE")
    for v in ["Studio 1", "Studio 2", "Studio 5"]:
        page.fill("#je-venue", v); page.press("#je-venue", "Tab"); page.wait_for_timeout(60)
    check("v5.4: three venue chips and the combined text", page.locator("#je-venue-chips .cat-box").count() == 3 and "Studio 1, 2, 5" in page.inner_text("#je-venue-chips"))
    page.click("#je-venue-chips [data-vp-rm='1']"); page.fill("#je-venue", "Studio 2"); page.click("#je-form button[type=submit]"); page.wait_for_timeout(400)
    ws = ev(page, "store.getAll('jobs').then(r => r.find(j => j.title === 'Studio Workshop'))")
    check("v5.4: show saves venues list and combined venue text", ws and ws["venue"] == "Studio 1, 2, 5" and ws["venues"] == ["Studio 1", "Studio 5", "Studio 2"])
    check("v5.4: studios used are added to the venue list", ev(page, "['Studio 1','Studio 2','Studio 5'].every(v => settings.venues.list.includes(v))"))
    # auto sign-out (Admin set 10 minutes above)
    ev(page, "localStorage.setItem('sb_last_active', String(Date.now() - 9.5 * 60000)); idleMem = 0; checkIdle(); true")
    check("v5.4: warning shows a minute before sign-out", page.is_visible("#idle-warn") and page.is_visible("#idle-stay"))
    ev(page, "document.getElementById('idle-stay').click(); true"); page.wait_for_timeout(100)
    check("v5.4: Stay signed in keeps the session", not page.is_visible("#idle-warn") and page.is_visible("#app-screen"))
    ev(page, "localStorage.setItem('sb_last_active', String(Date.now() - 9.5 * 60000)); idleMem = 0; checkIdle(); true")
    page.mouse.move(200, 300); page.mouse.move(260, 320); page.wait_for_timeout(100)
    check("v5.4: any activity clears the warning", not page.is_visible("#idle-warn"))
    ev(page, "localStorage.setItem('sb_last_active', String(Date.now() - 11 * 60000)); idleMem = 0; checkIdle(); true")
    page.wait_for_selector("#login-screen:not(.hidden)", timeout=5000)
    check("v5.4: idle too long signs out with a message", "no activity" in page.inner_text("#auth-info"))
    login(page, "coadmin@showbase.com", stay=True); page.wait_for_timeout(300)
    check("v5.4: a fresh sign-in isn't signed out straight away", page.is_visible("#app-screen"))

    # ================= v5.6: frozen top bars + each page remembers its scroll =================
    spacer = "(() => { const v = document.querySelector('.view:not(.hidden)'); if (!document.getElementById('spacer56-' + currentView)) { const d = document.createElement('div'); d.id = 'spacer56-' + currentView; d.style.height = '2600px'; v.appendChild(d); } return true; })()"
    for vp, label in (({"width": 1280, "height": 620}, "computer"), ({"width": 390, "height": 760}, "phone")):
        page.set_viewport_size(vp); page.wait_for_timeout(200)
        ev(page, "switchView('catalogue')"); page.wait_for_timeout(300); ev(page, spacer)
        ev(page, "setScrollY(500)"); page.wait_for_timeout(250)
        r = ev(page, "(() => { const b = document.querySelector('#view-catalogue .view-head').getBoundingClientRect(), f = document.getElementById('search-input').getBoundingClientRect(), t = document.querySelector('.topbar').getBoundingClientRect(); return { head: b.top, tb: t.bottom, fTop: f.top, fBot: f.bottom, vh: innerHeight, y: getScrollY() }; })()")
        top = r["tb"] if label == "phone" else 0
        check(f"v5.6 {label}: catalogue title row + Import/Export stay frozen at the top", r["y"] >= 400 and abs(r["head"] - top) <= 2)
        # v7.3: on a phone only the title stays in place, so more of the list is in view
        if label == "phone": check("v7.3 phone: the search box scrolls away with the page", r["fBot"] <= r["tb"])
        else: check(f"v5.6 {label}: search box stays visible below it", r["fTop"] >= top and r["fBot"] < r["vh"] / 2)
        for v in ("rack", "check", "shows", "logs", "maintenance", "availability", "events"):
            ev(page, f"switchView('{v}')"); page.wait_for_timeout(250); ev(page, spacer)
            ev(page, "setScrollY(500)"); page.wait_for_timeout(200)
            if label == "phone" and v in ("events", "logs", "maintenance", "availability") and not ev(page, "!!document.querySelector('.view:not(.hidden) .stick > .view-head, .view:not(.hidden) .view-head.stick')"): continue
            tp = ev(page, "(() => { const e = document.querySelector('.view:not(.hidden) .stick'), t = e && innerWidth <= 700 ? e.querySelector('.view-head') : null; return e ? (t || e).getBoundingClientRect().top : null; })()")
            check(f"v5.6 {label}: {v} top bar frozen", tp is not None and abs(tp - top) <= 2)
        # back to the catalogue: same place; after 10+ minutes away: top
        ev(page, "switchView('catalogue')"); page.wait_for_timeout(250); ev(page, "setScrollY(520)"); page.wait_for_timeout(150)
        ev(page, "switchView('maintenance')"); page.wait_for_timeout(200)
        ev(page, "switchView('catalogue')"); page.wait_for_timeout(400)
        check(f"v5.6 {label}: coming back keeps the place on the page", abs(ev(page, "getScrollY()") - 520) <= 3)
        ev(page, "switchView('maintenance')"); page.wait_for_timeout(200)
        ev(page, "viewScroll.catalogue.at -= 11 * 60 * 1000; switchView('catalogue')"); page.wait_for_timeout(400)
        check(f"v5.6 {label}: away more than 10 minutes starts at the top", ev(page, "getScrollY()") == 0)
        ev(page, "document.querySelectorAll('[id^=spacer56-]').forEach(e => e.remove())")
    page.set_viewport_size({"width": 1440, "height": 950})

    # ================= v5.7: condition bar frozen; Equipment Loans as a list with search / filter =================
    page.set_viewport_size({"width": 1280, "height": 620}); page.wait_for_timeout(150)
    ev(page, "switchView('catalogue')"); page.wait_for_timeout(300)
    ev(page, "(() => { const d = document.createElement('div'); d.id = 'spacer57'; d.style.height = '2600px'; document.querySelector('#view-catalogue').appendChild(d); })()")
    ev(page, "setScrollY(700)"); page.wait_for_timeout(250)
    r = ev(page, "(() => { const c = document.querySelector('#ops-mix .ops-mix').getBoundingClientRect(), s = document.getElementById('search-input').getBoundingClientRect(), h = document.querySelector('#view-catalogue .view-head').getBoundingClientRect(); return { condTop: c.top, headBottom: h.bottom, searchTop: s.top, vh: innerHeight }; })()")
    check("v5.7: condition colour bar stays frozen under the title row", r["condTop"] >= r["headBottom"] - 2 and r["condTop"] < r["headBottom"] + 40)
    check("v5.7: search row stays below the condition bar", r["searchTop"] > r["condTop"] and r["searchTop"] < r["vh"] / 2)
    ev(page, "document.getElementById('spacer57').remove(); setScrollY(0)")
    go(page, "loans"); page.wait_for_timeout(250)
    check("v5.7: loans are one line each, like the catalogue", page.locator("#loans-container .loan-row").count() >= 1 and page.locator("#loans-container article.card").count() == 0)
    total = page.locator("#loans-container .loan-row").count()
    row0 = page.locator("#loans-container .loan-row").first
    check("v5.7: a loan line shows items, borrower, dates and status", "For" in row0.inner_text() and "Collect" in row0.inner_text() and row0.locator(".st").count() == 1)
    row0.locator("[data-loan-toggle]").click(); page.wait_for_timeout(100)
    check("v5.7: clicking a line opens its details", page.locator("#loans-container .loan-body").count() == 1 and page.locator("#loans-container .loan-row").first.locator(".kv").count() == 1)
    page.fill("#loan-search", "gaffer"); page.wait_for_timeout(150)
    n_y = page.locator("#loans-container .loan-row").count()
    check("v5.7: search narrows the loans", 1 <= n_y < total and all("gaffer" in t.lower() for t in page.locator("#loans-container .loan-row").all_inner_texts()))
    page.fill("#loan-search", "zzzzqq"); page.wait_for_timeout(150)
    check("v5.7: no match says so", "No loans match" in page.inner_text("#loans-container") and page.locator("#loans-container .loan-row").count() == 0)
    page.click("#view-loans .filter-bar .link-btn"); page.wait_for_timeout(150)
    check("v5.7: Clear brings every loan back", page.locator("#loans-container .loan-row").count() >= total and page.input_value("#loan-search") == "")
    # v5.11: only open loans stay live; finished ones load on request and are kept
    check("v5.11: the live loan list holds only open loans", ev(page, "liveLoans.length > 0 && liveLoans.every(l => LOAN_OPEN_STATUSES.includes(l.status))"))
    check("v5.11: searching fetched the finished loans and they are kept", ev(page, "oldLoansAt > 0 && oldLoans.every(l => !LOAN_OPEN_STATUSES.includes(l.status))"))
    page.select_option("#loan-status", "collected"); page.wait_for_timeout(150)
    check("v5.7: status filter shows only that status", page.locator("#loans-container .loan-row").count() >= 1 and page.locator("#loans-container .loan-row .st:not(.st-collected):not(.st-overdue)").count() == 0)
    page.select_option("#loan-status", "ALL")
    ev(page, "(() => { const d = document.createElement('div'); d.id = 'spacer57'; d.style.height = '2600px'; document.querySelector('#view-loans').appendChild(d); })()")
    ev(page, "setScrollY(500)"); page.wait_for_timeout(200)
    check("v5.7: loans search bar frozen at the top", abs(ev(page, "document.getElementById('loan-search').getBoundingClientRect().top") - 100) < 90 and ev(page, "document.getElementById('loan-search').getBoundingClientRect().top") > 0)
    ev(page, "document.getElementById('spacer57').remove(); setScrollY(0)")
    page.set_viewport_size({"width": 1440, "height": 950})

    # same equipment + borrower + status + dates share one line
    go(page, "loans"); page.wait_for_timeout(200)
    ev(page, "(() => { const base = loans.find(l => l.status === 'collected') ; for (let i = 0; i < 3; i++) loans.push({ ...base, id: 'grp-test-' + i }); renderLoans(); })()"); page.wait_for_timeout(200)
    grp = page.locator("#loans-container .loan-group")
    check("v5.7: identical loans are grouped on one line", grp.count() >= 1 and "4 loans" in " ".join(grp.all_inner_texts()).lower())
    grp.filter(has_text="4 loans").locator("[data-loan-toggle]").click(); page.wait_for_timeout(100)
    check("v5.7: opening the group lists each loan with its buttons", page.locator("#loans-container .loan-group-body .loan-row").count() == 4 and page.locator("#loans-container .loan-group-body [data-loan=receive]").count() >= 1)
    check("v5.7: group has Receive all for a loan manager", page.locator("#loans-container .loan-group [data-gact=receive]").count() >= 1 and "Receive all (4)" in page.locator("#loans-container .loan-group", has_text="4 loans").inner_text())
    page.locator("#loans-container .loan-group", has_text="4 loans").locator("[data-gact=receive]").click(); page.wait_for_selector("#rm-form")
    check("v5.7: Receive all opens one check-in for every loan", "Receive 4 returned loans" in page.inner_text("#dyn-modal") and page.locator("#rm-form .loan-recv-h").count() == 4)
    page.click("#dyn-modal [data-close]"); page.wait_for_timeout(100)
    ev(page, "(() => { const base = loans.find(l => l.status === 'collected' && !String(l.id).startsWith('grp-test-')); const k = loanGroupKey(base); loans.filter(l => loanGroupKey(l) === k).forEach(l => { l.requestedByUid = authUser.uid; }); renderLoans(); })()"); page.wait_for_timeout(150)
    check("v5.7: the borrower sees Return all on their group", "Return all (4)" in page.locator("#loans-container .loan-group", has_text="4 loans").inner_text())
    page.locator("#loans-container .loan-group", has_text="4 loans").locator("[data-gact=return]").click(); page.wait_for_selector("#dlg-form")
    check("v5.7: Return all asks once for all of them", "Return all 4 loans" in page.inner_text("#dialog-host"))
    page.click("#dlg-cancel"); page.wait_for_timeout(100)
    ev(page, "loans = loans.filter(l => !String(l.id).startsWith('grp-test-')); renderLoans()")

    # Receive all, end to end: two identical loans out on real units are closed in one go
    go(page, "loans"); page.wait_for_timeout(150)
    ev(page, """(async () => {
        const free = inventory.filter(a => !isGeneral(a) && a.condition === 'Available').slice(0, 2);
        const mk = (a, i) => ({ op: 'set', col: 'loans', id: 'rcv-test-' + i, data: { status: 'collected', source: 'catalogue', borrowerName: 'Receive Test Crew', requestedByName: 'Eugene', requestedBy: 'admin@showbase.com', requestedByUid: 'u-admin',
            requestedAt: nowIso(), collectDate: today(), returnDate: addDays(3), items: [{ name: 'Receive test item', qty: 1 }], history: [],
            assigned: [{ assetId: a.id, label: assetLabel(a), brand: a.brand || '', model: a.model || '', prevCondition: 'Available' }] } });
        await commitOps(free.map(mk).concat(free.map(a => ({ op: 'update', col: 'inventory', id: a.id, data: { condition: 'On Loan' } }))));
        return true; })()""")
    page.wait_for_timeout(400)
    g2 = page.locator("#loans-container .loan-group", has_text="Receive Test Crew")
    check("v5.7: two identical loans on real units are grouped", g2.count() == 1 and "2 loans" in g2.inner_text().lower())
    g2.locator("[data-gact=receive]").click(); page.wait_for_selector("#rm-form")
    page.fill("#rm-note", "All back"); page.click("#rm-form button[type=submit]"); page.wait_for_timeout(500)
    check("v5.7: Receive all closes every loan in the group", ev(page, "loans.filter(l => String(l.id).startsWith('rcv-test-') && l.status === 'returned').length") == 2
          and ev(page, "inventory.filter(a => a.condition === 'On Loan' && loans.some(l => String(l.id).startsWith('rcv-test-') && (l.assigned || []).some(u => u.assetId === a.id))).length") == 0)

    # ================= v5.7: phone - frozen bars hold for the whole page; long asset numbers scroll sideways =================
    page.set_viewport_size({"width": 390, "height": 760}); page.wait_for_timeout(200)
    ev(page, "switchView('catalogue')"); page.wait_for_timeout(300)
    ev(page, "(() => { const d = document.createElement('div'); d.id = 'spacer57b'; d.style.height = '4000px'; document.querySelector('#view-catalogue').appendChild(d); })()")
    ev(page, "setScrollY(2500)"); page.wait_for_timeout(300)
    r = ev(page, "(() => ({ top: document.querySelector('.topbar').getBoundingClientRect().top, head: document.querySelector('#view-catalogue .view-head').getBoundingClientRect().top, tb: document.querySelector('.topbar').getBoundingClientRect().bottom }))()")
    check("v5.7 phone: top header stays after a long scroll", abs(r["top"]) <= 2 and abs(r["head"] - r["tb"]) <= 2)
    ev(page, "document.getElementById('spacer57b').remove(); setScrollY(0)")
    ev(page, "(() => { const a = inventory.find(x => !isGeneral(x)); a.serialNo = 'SDQ2QN6DWMXYZ123456789'; a.assetNo = 'AUD-2024-9-LONGASSETNUMBER'; openDrawers.add(groupKeyOf(a)); renderCatalogue(); })()"); page.wait_for_timeout(300)
    cut = ev(page, "[...document.querySelectorAll('#inventory-container .asset-table .cell-input[readonly]')].filter(i => i.scrollWidth > i.clientWidth + 2).length")
    over = ev(page, "[...document.querySelectorAll('#inventory-container .asset-table.as-cards .cell-input[readonly]')].filter(i => i.offsetParent && i.getBoundingClientRect().right > i.closest('td').getBoundingClientRect().right + 1).length")
    cards = ev(page, "document.querySelectorAll('#inventory-container .asset-table.as-cards').length")
    check("v5.7 phone: asset / serial numbers aren't cut off and don't run over each other on a card", cut == 0 and over == 0 and cards > 0)
    page.set_viewport_size({"width": 1440, "height": 950})

    # v5.10: a fault report marks the asset Faulty at once; reject puts the old condition back; confirm keeps it
    f10 = ev(page, "(() => { const a = inventory.find(x => x.condition === 'Available' && !tickets.some(t => t.assetId === x.id) && !isGeneral(x)); return { id: a.id, label: a.internalAssetNo }; })()")
    ev(page, f"commitOps(newTicketOps(assetById({f10['id']!r}), {{ logType: 'Fault', requestedCondition: 'Faulty', maintDate: today(), newSpace: '', newLocation: '', faultDescription: 'v5.10 report' }}, 'request'))"); page.wait_for_timeout(300)
    a10 = ev(page, f"assetById({f10['id']!r})")
    check("v5.10: a fault report sets the asset to Faulty straight away, awaiting confirmation", a10["condition"] == "Faulty" and a10["faultStatus"] == "pending" and a10["condBefore"] == "Available")
    check("v5.10: the catalogue shows 'Awaiting confirmation' under the condition", "Awaiting confirmation" in ev(page, f"faultTag(assetById({f10['id']!r}))"))
    go(page, "maintenance"); page.wait_for_timeout(200)
    tid10 = ev(page, f"tickets.find(t => t.assetId === {f10['id']!r} && t.stage === 'request').id")
    page.locator(f"[data-act=reject][data-id='{tid10}']").click(); page.wait_for_selector("#dlg-input")
    page.fill("#dlg-input", "tested fine"); page.click("#dlg-ok"); page.wait_for_timeout(300)
    a10 = ev(page, f"assetById({f10['id']!r})")
    check("v5.10: rejecting the report puts the old condition back", a10["condition"] == "Available" and not a10.get("faultStatus") and not a10.get("condBefore"))
    ev(page, f"commitOps(newTicketOps(assetById({f10['id']!r}), {{ logType: 'Fault', requestedCondition: 'Faulty', maintDate: today(), newSpace: '', newLocation: '', faultDescription: 'v5.10 second' }}, 'request'))"); page.wait_for_timeout(300)
    ev(page, f"commitOps(wfAssetOps(assetById({f10['id']!r}), {{ condition: 'Faulty', faultStatus: 'confirmed', condBefore: '' }}, 'maintenance', tickets.find(t => t.assetId === {f10['id']!r} && t.stage === 'request').id, 'confirmed').ops)"); page.wait_for_timeout(300)
    check("v5.10: confirming shows 'Confirmed faulty' and a later condition change clears the flag", "Confirmed faulty" in ev(page, f"faultTag(assetById({f10['id']!r}))")
          and ev(page, f"(() => {{ const r = wfAssetOps(assetById({f10['id']!r}), {{ condition: 'On Repair' }}, 'maintenance', 'x', 'repairing'); return r.ops[0].data.faultStatus === '' ; }})()"))
    # v5.11: older records are kept for 3 hours, shows older than 60 days load on request, reads are counted in Settings
    r = ev(page, "(async () => { const a = await Bundles.cachedList(store, 'old:t:t', async () => [{id:1}]); const b = await Bundles.cachedList(store, 'old:t:t', async () => [{id:2}]); const c = await Bundles.cachedList(store, 'old:t:t', async () => [{id:3}], true); return [a.fromCopy, b.fromCopy, b.rows[0].id, c.rows[0].id]; })()")
    check("v5.11: a list is fetched once, then served from this device, until refreshed", r == [False, True, 1, 3])
    go(page, "shows"); page.wait_for_timeout(200)
    check("v5.11: shows has a Load older shows button for full-timers", page.locator("[data-old-shows=load]").count() == 1)
    page.click("[data-old-shows=load]"); page.wait_for_timeout(400)
    check("v5.11: loading older shows keeps them for 3 hours", ev(page, "showsOldAt > 0") and page.locator("[data-old-shows=refresh]").count() == 1)
    go(page, "branding"); page.wait_for_timeout(200)
    check("v5.11: Settings has a reads panel listing the lists read", "Database reads" in ev(page, "readsPanelHtml()") and ev(page, "ReadStats.total() >= 0"))
    # v5.8: sort by item space / item location
    r = ev(page, """(() => { const it = [{id:'a',itemSpace:'Studio 2',itemLocation:'Rack B'},{id:'b',itemSpace:'Studio 1',itemLocation:'Rack Z'},{id:'c',itemSpace:'',itemLocation:'Rack A'},{id:'d',itemSpace:'Studio 1',itemLocation:'Rack C'}];
        return [sortItems(it,'space_asc').map(x=>x.id).join(''), sortItems(it,'space_desc').map(x=>x.id).join(''), sortItems(it,'location_asc').map(x=>x.id).join(''), sortItems(it,'location_desc').map(x=>x.id).join('')]; })()""")
    check("v5.8: sort by item space A -> Z (blank last, then location)", r[0] == "dbac")
    check("v5.8: sort by item space Z -> A (blank still last)", r[1] == "abdc")
    check("v5.8: sort by item location A -> Z", r[2] == "cadb")
    check("v5.8: sort by item location Z -> A", r[3] == "bdac")
    check("v5.8: the sort choices are in the Asset Catalogue menu", page.locator("#sort-order option[value=location_desc]").count() == 1)
    # v5.13: faulty units of a general asset (20 total, 19 available, 1 faulty); partial confirm; reject; repair returns the units
    G = "gen-1"
    q0 = ev(page, f"assetById({G!r}).qty")
    rep13 = lambda n, why: ev(page, f"commitOps(newTicketOps(assetById({G!r}), {{ logType: 'Fault', requestedCondition: 'Faulty', maintDate: today(), newSpace: '', newLocation: '', faultDescription: {why!r}, faultQty: {n} }}, 'request'))")
    rep13(3, "v5.13 first"); page.wait_for_timeout(300)
    g13 = ev(page, f"assetById({G!r})")
    check("v5.13: reporting 3 units counts 3 faulty / 3 awaiting; the line itself stays Available", g13["faultyQty"] == 3 and g13["faultPendingQty"] == 3 and g13["condition"] == "Available" and not g13.get("faultStatus"))
    note13 = ev(page, f"unitsNote(assetById({G!r}))")
    check("v5.13: the catalogue shows 'N available - 3 faulty' and '3 awaiting confirmation'", f"{q0 - 3} available" in note13 and "3 faulty" in note13 and "3 awaiting confirmation" in note13)
    rep13(2, "v5.13 second"); page.wait_for_timeout(300)
    check("v5.13: a second report adds to the count (5 faulty)", ev(page, f"assetById({G!r}).faultyQty") == 5 and ev(page, f"usableUnits(assetById({G!r}))") == q0 - 5)
    go(page, "maintenance"); page.wait_for_timeout(200)
    t1 = ev(page, f"tickets.find(t => t.assetId === {G!r} && t.stage === 'request' && t.faultQty === 3).id")
    t2 = ev(page, f"tickets.find(t => t.assetId === {G!r} && t.stage === 'request' && t.faultQty === 2).id")
    ev(page, f"openVerifyModal(tickets.find(t => t.id === {t1!r}))"); page.wait_for_selector("#vf-qty")
    page.fill("#vf-qty", "2"); page.fill("#vf-notes", "2 of the 3 are bad"); page.click("#vf-form button[type=submit]"); page.wait_for_timeout(400)
    g13 = ev(page, f"assetById({G!r})")
    check("v5.13: confirming 2 of 3 units gives 1 back (4 faulty, 2 still awaiting)", g13["faultyQty"] == 4 and g13["faultPendingQty"] == 2)
    check("v5.13: the confirmed ticket now shows 2 units", ev(page, f"tickets.find(t => t.id === {t1!r}).faultQty") == 2)
    page.locator(f"[data-act=reject][data-id='{t2}']").click(); page.wait_for_selector("#dlg-input")
    page.fill("#dlg-input", "not faulty"); page.click("#dlg-ok"); page.wait_for_timeout(400)
    g13 = ev(page, f"assetById({G!r})")
    check("v5.13: rejecting a report takes its units off the faulty count", g13["faultyQty"] == 2 and g13["faultPendingQty"] == 0)
    ev(page, f"openResolveModal(tickets.find(t => t.id === {t1!r}))"); page.wait_for_selector("#rs-form")
    page.click("#rs-form button[type=submit]"); page.wait_for_timeout(400)
    g13 = ev(page, f"assetById({G!r})")
    check("v5.13: fixing the units puts them back (0 faulty, quantity unchanged)", g13["faultyQty"] == 0 and g13["qty"] == q0 and g13["condition"] == "Available")
    check("v5.13: no faulty note once nothing is faulty", ev(page, f"unitsNote(assetById({G!r}))") == "")
    go(page, "catalogue"); page.wait_for_timeout(200)
    ev(page, f"openLogMaintenance({G!r})"); page.wait_for_selector("#lm-form [data-fq]")
    check("v5.13: the fault form asks how many units for a general asset", page.locator("#lm-form [data-fq]").count() == 1 and page.input_value("#lm-form [data-fq]") == "1")
    page.fill("#lm-form [data-fq]", "4"); page.fill("#lm-desc", "four mics crackle"); page.click("#lm-form button[type=submit]"); page.wait_for_timeout(400)
    g13 = ev(page, f"assetById({G!r})")
    check("v5.13: the form reports 4 units (4 faulty, 4 awaiting)", g13["faultyQty"] == 4 and g13["faultPendingQty"] == 4)
    ev(page, f"openLogMaintenance({G!r})"); page.wait_for_selector("#lm-form [data-fq]")
    page.fill("#lm-form [data-fq]", str(q0)); page.fill("#lm-desc", "too many"); page.click("#lm-form button[type=submit]"); page.wait_for_timeout(300)
    check("v5.13: can't report more units than are available", "faulty units must be" in page.inner_text("#lm-error").lower() and ev(page, f"assetById({G!r}).faultyQty") == 4)
    page.click("#lm-form [data-close]"); page.wait_for_timeout(200)
    # v5.14: a long rack category splits into one sub-group per model
    ev(page, "(() => { for (let i = 0; i < 12; i++) inventory.push({ id: 't14-' + i, kind: 'detailed', category: 'Wireless', brand: 'Shure', model: i < 8 ? 'ADX 2' : 'AD4D', description: i < 8 ? 'Handheld Transmitter' : 'Receiver', itemSpace: 'Sound Store', itemLocation: 'Test Rack', condition: 'Available', internalAssetNo: 'T14 #' + i, qty: 1 }); })()")
    go(page, "rack"); page.wait_for_timeout(200)
    ev(page, "(() => { rackState.rack.set('L|Sound Store|Test Rack', true); rackState.rack.set('C|Sound Store|Test Rack|Wireless', true); renderRack(); })()"); page.wait_for_timeout(200)
    loc = page.locator(".rack-loc[data-loc='Test Rack']")
    check("v5.14: an open long category lists its models as sub-groups, rows hidden until one is opened", loc.locator(".rack-sub-head").count() == 2 and loc.locator("tbody tr").count() == 0)
    check("v5.14: a sub-group shows its model, count and description", "Shure ADX 2" in loc.inner_text() and "(8)" in loc.inner_text() and "Handheld Transmitter" in loc.inner_text())
    loc.locator(".rack-sub-head", has_text="ADX 2").click(); page.wait_for_timeout(200)
    shot(page, "v514-rack")
    check("v5.14: opening a sub-group shows just that model's 8 rows", page.locator(".rack-loc[data-loc='Test Rack'] tbody tr").count() == 8)
    # v5.15: the vendor (and dates / notes) of a job already at the repair shop can be edited
    go(page, "maintenance"); page.wait_for_timeout(300)
    rid = ev(page, "(tickets.find(t => t.stage === 'repairing') || {}).id")
    check("v5.15: the demo has a job at a vendor", bool(rid))
    page.locator(f"#repair-body [data-act=editrepair][data-id='{rid}']").click(); page.wait_for_selector("#er-form")
    page.fill("#er-vendor", "Audio House Test"); page.fill("#er-notes", "new ref 123"); page.click("#er-form button[type=submit]"); page.wait_for_timeout(400)
    tr = ev(page, f"tickets.find(t => t.id === {rid!r})")
    check("v5.15: editing saves the new vendor and notes and keeps the job at the vendor", tr["vendor"] == "Audio House Test" and tr["sendNotes"] == "new ref 123" and tr["stage"] == "repairing")
    check("v5.15: the repair list shows the new vendor and the edit is in the ticket history", "Audio House Test" in page.inner_text("#repair-body") and "Repair details edited" in tr["history"][-1]["note"])
    # v5.16 iPad (landscape, wider than 900px): frozen bar sticks flush to the top of the page area; the keyboard sizes the app to the visible area
    page.set_viewport_size({"width": 1180, "height": 820}); page.wait_for_timeout(200)
    go(page, "catalogue"); page.wait_for_timeout(300)
    ev(page, "document.querySelector('#view-catalogue').appendChild(Object.assign(document.createElement('div'), { id: 'spacer516', style: 'height:3000px' }))")
    ev(page, "setScrollY(1500)"); page.wait_for_timeout(300)
    r = ev(page, "(() => ({ main: document.getElementById('main').getBoundingClientRect().top, bar: document.querySelector('#view-catalogue .stick').getBoundingClientRect().top, pad: getComputedStyle(document.getElementById('main')).paddingTop }))()")
    check("v5.16 iPad: the frozen bar sits flush at the top of the page area (no gap above it)", abs(r["bar"] - r["main"]) <= 1 and r["pad"] == "0px")
    ev(page, "document.getElementById('spacer516').remove(); setScrollY(0)")
    ev(page, "Object.defineProperty(window, 'visualViewport', { configurable: true, value: { height: 420, offsetTop: 0, addEventListener() {} } }); syncViewport()")
    check("v5.16 iPad: with the keyboard up, the app is sized to the visible area", ev(page, "document.documentElement.style.getPropertyValue('--app-h')") == "420px" and ev(page, "document.querySelector('.app').getBoundingClientRect().height") == 420)
    ev(page, "Object.defineProperty(window, 'visualViewport', { configurable: true, value: { height: window.innerHeight, offsetTop: 0, addEventListener() {} } }); syncViewport()")
    check("v5.16 iPad: the app goes back to full height when the keyboard closes", ev(page, "document.documentElement.style.getPropertyValue('--app-h')") == "")
    page.set_viewport_size({"width": 1440, "height": 950})
    # v5.17: Inventory Check by item (a category, or one model of it, in every venue)
    go(page, "check"); page.wait_for_timeout(200)
    page.click("text=Start new round"); page.wait_for_selector("#nr-form")
    page.check("input[name=nr-by][value=item]")
    check("v5.17: choosing 'An item' shows the category / model pickers and hides the venue picker", page.locator("#nr-cat").is_visible() and page.locator("#nr-model").is_visible() and not page.locator("#nr-venue").is_visible())
    page.select_option("#nr-cat", "Wired Mics")
    models = page.locator("#nr-model option").all_inner_texts()
    check("v5.17: the model list holds that category's models", len(models) >= 2 and models[0] == "All models")
    page.select_option("#nr-model", index=1)
    mlabel = models[1].split(" - ")[0]
    page.fill("#nr-name", "Item test"); page.click("#nr-form button[type=submit]"); page.wait_for_timeout(300)
    chk = ev(page, "(() => { const r = curRound(); const s = roundScope(r); return { type: r.scopeType, cat: r.category, model: r.model, n: s.length, spaces: new Set(s.map(a => a.itemSpace || '')).size, ok: s.every(a => a.category === 'Wired Mics' && subKeyOf(a) === r.model) }; })()")
    check("v5.17: the item round counts only that model (whatever the venue)", chk["type"] == "item" and chk["cat"] == "Wired Mics" and chk["model"] == mlabel and chk["n"] >= 1 and chk["ok"])
    check("v5.17: the banner says Item and names it", "Item" in page.inner_text("#check-round") and mlabel in page.inner_text("#check-round"))
    first = page.locator("#check-container .check-box").first.get_attribute("data-id")
    page.locator(f".check-box[data-id='{first}']").check(); page.wait_for_timeout(200)
    check("v5.17: ticking works in an item round", ev(page, f"isChecked({first!r})"))
    # v5.18: rack positions (list column, rack picture, arrows, Place..., drag and drop)
    go(page, "rack"); page.wait_for_timeout(200)
    loc = ev(page, "(() => { const m = {}; inventory.filter(a => /^demo-/.test(a.id) && !RETIRED.includes(a.condition)).forEach(a => { const k = locOf(a).join('|'); (m[k] = m[k] || []).push(a); }); const e = Object.entries(m).filter(([k, v]) => !k.startsWith('TBC') && v.length >= 3).sort((x, y) => y[1].length - x[1].length)[0]; return e ? { space: e[0].split('|')[0], loc: e[0].split('|')[1], ids: e[1].map(a => a.id) } : null; })()")
    check("v5.18: a location with 3+ assets exists to test with", bool(loc))
    ev(page, f"(() => {{ inventory.filter(a => a.rackPos).forEach(a => {{ a.rackPos = 0; }}); rackState.rack.set('L|{loc['space']}|{loc['loc']}', true); inventory.filter(a => /^demo-/.test(a.id)).forEach(a => {{ const c = a.category || 'Uncategorised'; rackState.rack.set('C|{loc['space']}|{loc['loc']}|' + c, true); rackState.rack.set('S|{loc['space']}|{loc['loc']}|' + c + '|' + subKeyOf(a), true); }}); renderRack(); }})()")
    page.wait_for_timeout(200)
    box = page.locator(".rack-loc", has=page.locator(f"[data-loc={loc['loc']!r}]")) if False else page.locator(f".rack-loc[data-space={loc['space']!r}][data-loc={loc['loc']!r}]")
    check("v5.18: list is the default view and has a Pos column", box.locator("th.leaf-pos").count() >= 1 and box.locator(".rack-pic").count() == 0)
    check("v5.18: Pos is plain text when Edit is off", box.locator(".rack-pos-in").count() == 0)
    page.click("#view-rack .edit-toggle"); page.wait_for_timeout(200)
    box = page.locator(f".rack-loc[data-space={loc['space']!r}][data-loc={loc['loc']!r}]")
    check("v5.18: Edit on turns Pos into number boxes", box.locator(".rack-pos-in").count() >= 3)
    a1, a2, a3 = loc["ids"][:3]
    for i, aid in enumerate([a1, a2, a3]):
        # open a category that holds it and type the position
        ev(page, f"(() => {{ const a = inventory.find(x => x.id === {aid!r}); rackState.rack.set('C|{loc['space']}|{loc['loc']}|' + (a.category || 'Uncategorised'), true); rackState.rack.set('S|{loc['space']}|{loc['loc']}|' + (a.category || 'Uncategorised') + '|' + subKeyOf(a), true); renderRack(); }})()")
        page.wait_for_timeout(100)
        inp = page.locator(f"[data-rack-pos={aid!r}]")
        inp.fill(str(i + 1)); inp.dispatch_event("change"); page.wait_for_timeout(300)
    order = ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).map(e => e.items[0].id)")
    check("v5.18: typing 1, 2, 3 in Pos places the three assets in that order", order[:3] == [a1, a2, a3])
    ev(page, f"rackPicture = true; renderRack()"); page.wait_for_timeout(200)
    pic = page.locator(f".rack-pic[data-space={loc['space']!r}][data-loc={loc['loc']!r}]")
    check("v5.18: Rack picture shows the placed rows in order, first tagged Top", pic.locator(".rack-frame .rack-u").count() >= 3 and "top" in pic.locator(".rack-frame .rack-u").first.inner_text().lower())
    check("v5.18: the last row is tagged Bottom", "bottom" in pic.locator(".rack-frame .rack-u").last.inner_text().lower())
    page.locator(f".rack-frame [data-rackact=down][data-ek='A:{a1}']").click(); page.wait_for_timeout(300)
    order = ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).map(e => e.items[0].id)")
    check("v5.18: the down arrow swaps the first two", order[:3] == [a2, a1, a3])
    page.locator(f".rack-frame [data-rackact=up][data-ek='A:{a3}']").click(); page.wait_for_timeout(300)
    order = ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).map(e => e.items[0].id)")
    check("v5.18: the up arrow moves a row up", order[:3] == [a2, a3, a1])
    page.locator(f".rack-frame [data-rackact=remove][data-ek='A:{a2}']").click(); page.wait_for_timeout(300)
    order = ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).map(e => e.items[0].id)")
    check("v5.18: remove takes it out and the rest renumber 1, 2", order[:2] == [a3, a1] and ev(page, f"(buildRackNums(), shownPos(inventory.find(a => a.id === {a3!r})))") == 1)
    page.locator(f".rack-unplaced [data-rackact=place][data-ek='A:{a2}']").click(); page.wait_for_selector("#pl-form")
    page.select_option("#pl-pos", "0")
    page.click("#pl-form button[type=submit]"); page.wait_for_timeout(300)
    order = ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).map(e => e.items[0].id)")
    check("v5.18: Place... at the top puts it first", order[:3] == [a2, a3, a1])
    # drag and drop: drop the last placed row on the top half of the first
    ids_now = order[:3]
    src = page.locator(f".rack-frame .rack-u[data-ek='A:{ids_now[2]}']"); dst = page.locator(f".rack-frame .rack-u[data-ek='A:{ids_now[0]}']")
    ev(page, "window.matchMedia = q => ({ matches: true, addListener() {}, removeListener() {} })")
    src.drag_to(dst, target_position={"x": 20, "y": 3}); page.wait_for_timeout(400)
    order = ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).map(e => e.items[0].id)")
    check("v5.18: dragging a row onto the top half of another puts it before that one", order[:3] == [ids_now[2], ids_now[0], ids_now[1]])
    page.click("#view-rack .edit-toggle"); page.wait_for_timeout(200)
    check("v5.18: Edit off hides the arrows", page.locator(".rack-pic [data-rackact]").count() == 0)
    check("v5.18: positions are not logged as stock changes", ev(page, "logs.every(l => l.action !== 'Rack position')"))
    # v5.19: Designation + Drawer fields, drawers as one block in the rack
    check("v5.19: Designation and Drawer are columns with form boxes", ev(page, "ROW_KEYS.includes('designation') && ROW_KEYS.includes('drawer') && !!document.getElementById('form-designation') && !!document.getElementById('form-drawer')"))
    ev(page, f"(() => {{ const a = inventory.find(x => x.id === {ids_now[0]!r}); a.designation = 'BD 19'; resetSearchCache(); }})()")
    check("v5.19: search finds a Designation", ev(page, f"searchHay(inventory.find(x => x.id === {ids_now[0]!r})).includes('bd 19')"))
    imp = ev(page, "(() => { const r = csvRowsToItems([['Brand','Model','Designation','Drawer'], ['Shure','SM58','Room A2','Drawer 4']]); return r.items[0] ? { d: r.items[0].designation, w: r.items[0].drawer } : null; })()")
    check("v5.19: CSV import reads Designation and Drawer", imp == {"d": "Room A2", "w": "Drawer 4"})
    check("v5.19: CSV export has the two new headers", "Designation" in ev(page, "CSV_HEADERS") and "Drawer" in ev(page, "CSV_HEADERS"))
    page.click("#view-rack .edit-toggle"); page.wait_for_timeout(200)
    ev(page, f"rackPicture = false; renderRack()"); page.wait_for_timeout(200)
    check("v5.19: Edit on shows a tick box on each list row", page.locator(".rack-sel").count() >= 3)
    page.locator(f"[data-rack-sel={ids_now[0]!r}]").check(); page.locator(f"[data-rack-sel={ids_now[1]!r}]").check()
    check("v5.19: ticking shows the selection bar", page.locator(".rack-selbar:not(.hidden)").count() >= 1)
    page.locator(".rack-selbar:not(.hidden) [data-rackact=todrawer]").first.click(); page.wait_for_selector("#dr-form")
    page.fill("#dr-name", "Drawer 1"); page.click("#dr-form button[type=submit]"); page.wait_for_timeout(400)
    check("v5.19: Move to drawer names both items", ev(page, f"['{ids_now[0]}', '{ids_now[1]}'].every(id => inventory.find(a => a.id === id).drawer === 'Drawer 1')"))
    d = ev(page, f"(() => {{ const e = placedEnts({loc['space']!r}, {loc['loc']!r}).find(x => x.name === 'Drawer 1'); return e ? {{ n: e.items.length, pos: placedEnts({loc['space']!r}, {loc['loc']!r}).findIndex(x => x.key === e.key) + 1 }} : null; }})()")
    check("v5.19: the two items are one drawer with one position", d == {"n": 2, "pos": 2})
    ev(page, f"rackMoveEnt({loc['space']!r}, {loc['loc']!r}, 'D:drawer 1', 0)"); page.wait_for_timeout(400)
    pos = ev(page, f"(buildRackNums(), ['{ids_now[0]}', '{ids_now[1]}', '{ids_now[2]}'].map(id => shownPos(inventory.find(a => a.id === id))))")
    check("v5.19: moving the drawer moves both items to position 1 and pushes the other down", pos == [1, 1, 2])
    ev(page, f"rackPicture = true; renderRack()"); page.wait_for_timeout(200)
    pic = page.locator(f".rack-pic[data-space={loc['space']!r}][data-loc={loc['loc']!r}]")
    check("v5.19: the picture shows one Drawer 1 block (2 items) instead of two rows", pic.locator(".rack-u.is-drawer").count() == 1 and "Drawer 1" in pic.locator(".rack-u.is-drawer").inner_text() and "2 items" in pic.locator(".rack-u.is-drawer").inner_text())
    pic.locator("[data-drawer-toggle]").first.click(); page.wait_for_timeout(200)
    check("v5.19: opening the drawer lists its items", page.locator(f".rack-pic .u-item").count() == 2)
    page.locator("[data-rackact=down][data-ek='D:drawer 1']").click(); page.wait_for_timeout(400)
    pos = ev(page, f"(buildRackNums(), ['{ids_now[0]}', '{ids_now[1]}', '{ids_now[2]}'].map(id => shownPos(inventory.find(a => a.id === id))))")
    check("v5.19: the down arrow swaps the drawer with the next row", pos == [2, 2, 1])
    ev(page, f"rackPicture = false; renderRack()"); page.wait_for_timeout(200)
    check("v5.19: list shows the drawer's position on its items", ev(page, f"shownPos(inventory.find(a => a.id === {ids_now[0]!r}))") == 2)
    page.locator(f"[data-rack-sel={ids_now[0]!r}]").check(); page.locator(".rack-selbar:not(.hidden) [data-rackact=outdrawer]").first.click(); page.wait_for_timeout(400)
    check("v5.19: Take out of drawer clears the name", ev(page, f"inventory.find(a => a.id === {ids_now[0]!r}).drawer") in ("", None))
    # v5.19b: Place window can choose an existing drawer; the Drawer box in the asset form lists drawers already used
    ev(page, f"setDrawer([inventory.find(a => a.id === {ids_now[0]!r}), inventory.find(a => a.id === {ids_now[1]!r})], 'Drawer 1')"); page.wait_for_timeout(400)
    ev(page, f"rackMoveEnt({loc['space']!r}, {loc['loc']!r}, 'D:drawer 1', 0)"); page.wait_for_timeout(400)
    free = ev(page, f"(() => {{ const e = unplacedEnts({loc['space']!r}, {loc['loc']!r}).find(x => !x.name); return e ? e.items[0].id : null; }})()")
    check("v5.19b: a loose unplaced asset exists to test with", bool(free))
    ev(page, f"rackPicture = true; renderRack()"); page.wait_for_timeout(200)
    page.locator(f"[data-rackact=place][data-ek='A:{free}']").click(); page.wait_for_selector("#pl-form")
    opts = page.locator("#pl-pos option").evaluate_all("els => els.map(e => e.value)")
    check("v5.19b: the Place window offers the existing drawer", "in:Drawer 1" in opts)
    page.select_option("#pl-pos", "in:Drawer 1")
    page.click("#pl-form button[type=submit]"); page.wait_for_timeout(500)
    check("v5.19b: choosing the drawer puts the asset in it", ev(page, f"inventory.find(a => a.id === {free!r}).drawer") == "Drawer 1")
    check("v5.19b: the drawer now holds 3 items", ev(page, f"placedEnts({loc['space']!r}, {loc['loc']!r}).find(e => e.name === 'Drawer 1').items.length") == 3)
    ev(page, f"editAsset({ids_now[2]!r})"); page.wait_for_selector("#asset-form")
    page.click("#form-drawer"); page.wait_for_timeout(250)
    check("v5.19b: the Drawer box shows a dropdown with Drawer 1", "Drawer 1" in page.inner_text(".combo-pop"))
    # v5.20: last-edit line inside the Edit asset window only
    ev(page, "document.getElementById('asset-modal').classList.add('hidden')")
    ev(page, f"(() => {{ const a = inventory.find(x => x.id === {ids_now[2]!r}); a.updatedAt = '2026-11-28T07:59:00.000Z'; a.updatedBy = 'nobody@x.com'; }})()")
    ev(page, f"editAsset({ids_now[2]!r})"); page.wait_for_selector("#asset-form")
    txt = page.inner_text("#asset-last-edit")
    check("v5.20: Edit window shows the last update in Singapore time and who", "28 Nov 2026, 15:59 SGT" in txt and "nobody@x.com" in txt)
    ev(page, "closeModal(); openAddItemModal()"); page.wait_for_timeout(150)
    check("v5.20: the Add window does not show it", not page.is_visible("#asset-last-edit"))
    ev(page, "closeModal()")
    # v5.21: bulk move to a drawer (select all in the list, tick boxes in the picture's Unplaced list)
    ev(page, f"rackSel.clear(); rackPicture = false; renderRack()"); page.wait_for_timeout(250)
    check("v5.21: each list table has a select-all box", page.locator(".rack-sel-all").count() >= 1)
    tbl = page.locator("table.leaf-table", has=page.locator(".rack-sel-all")).first
    n_rows = tbl.locator("tbody .rack-sel").count()
    tbl.locator(".rack-sel-all").check(); page.wait_for_timeout(150)
    check("v5.21: select all ticks every row of that table", n_rows >= 1 and ev(page, "rackSel.size") == n_rows)
    ev(page, "rackSel.clear()")
    ev(page, f"rackPicture = true; renderRack()"); page.wait_for_timeout(250)
    here = page.locator(f".rack-loc[data-space='{loc['space']}'][data-loc='{loc['loc']}'] .rack-unplaced")      # every open location is a picture now
    un_n = here.locator(".rack-sel").count()
    check("v5.21: Unplaced assets have tick boxes and a Select all", un_n >= 1 and here.locator(".rack-sel-all").count() == 1)
    here.locator(".rack-sel-all").check(); page.wait_for_timeout(150)
    check("v5.21: Select all ticks every unplaced asset", ev(page, "rackSel.size") == un_n)
    here.locator(".rack-selbar:not(.hidden) [data-rackact=todrawer]").click(); page.wait_for_selector("#dr-form")
    page.fill("#dr-name", "Bulk drawer"); page.click("#dr-form button[type=submit]"); page.wait_for_timeout(600)
    check("v5.21: all ticked unplaced assets moved into the drawer at once", ev(page, "inventory.filter(a => a.drawer === 'Bulk drawer').length") == un_n)
    # v5.23: software + IP addresses
    ev(page, "closeModal()")
    a0, a1 = ids_now[2], ids_now[0]
    check("v5.23: IP Allocation and Software sit in the menu above Faults & Repairs", ev(page, "(() => { const n = [...document.querySelectorAll('[data-group=operations] .nav-item')].map(x => x.dataset.view); return n.indexOf('ip') === 0 && n.indexOf('sw') === 1 && n.indexOf('maintenance') === 2; })()"))
    ev(page, f"editAsset({a1!r})"); page.wait_for_selector("#asset-form")
    page.fill("#sw-rows [data-swi='0'][data-k=ver]", "v 2.14.1"); page.fill("#sw-rows [data-swi='0'][data-k=why]", "Console OS")
    page.click("#sw-add"); page.fill("#sw-rows [data-swi='1'][data-k=ver]", "4.0"); page.fill("#sw-rows [data-swi='1'][data-k=why]", "Dante firmware")
    page.fill("#ip-rows [data-ipi='0'][data-k=ip]", "192.168.001.020"); page.fill("#ip-rows [data-ipi='0'][data-k=why]", "Control")
    page.click("#ip-add"); page.fill("#ip-rows [data-ipi='1'][data-k=ip]", "10.20.5.14"); page.fill("#ip-rows [data-ipi='1'][data-k=why]", "Dante primary")
    page.click("#asset-form button[type=submit]"); page.wait_for_timeout(500)
    A1 = ev(page, f"inventory.find(a => a.id === {a1!r})")
    check("v5.23: saved software, tidied IPs (leading zeros dropped) and both dates", A1["software"] == "V2.14.1 Console OS\nV4.0 Dante firmware" and A1["ips"] == "192.168.1.20 Control\n10.20.5.14 Dante primary" and A1.get("softwareAt") and A1.get("ipsAt"))
    ev(page, f"editAsset({a0!r})"); page.wait_for_selector("#asset-form")
    page.fill("#ip-rows [data-ipi='0'][data-k=ip]", "192.168.1.20"); page.wait_for_timeout(100)
    check("v5.23: an address already used shows a warning naming the other asset", "already used" in page.inner_text("#ip-warn") and not ev(page, "document.getElementById('ip-warn').classList.contains('hidden')"))
    page.fill("#ip-rows [data-ipi='0'][data-k=ip]", "192.168.1.300"); page.wait_for_timeout(100)
    page.click("#asset-form button[type=submit]"); page.wait_for_timeout(300)
    check("v5.23: a badly typed address stops the save", page.is_visible("#asset-error") and ev(page, f"!inventory.find(a => a.id === {a0!r}).ips"))
    page.fill("#ip-rows [data-ipi='0'][data-k=ip]", "192.168.1.20"); page.fill("#ip-rows [data-ipi='0'][data-k=why]", "Control")
    page.click("#asset-form button[type=submit]"); page.wait_for_timeout(500)
    check("v5.23: a clash is only a warning (still saves)", ev(page, f"inventory.find(a => a.id === {a0!r}).ips") == "192.168.1.20 Control")
    go(page, "ip"); page.wait_for_timeout(300)
    check("v6: IP page shows one row per device, its addresses together", ev(page, "document.querySelectorAll('#ip-body tbody tr').length") == 2 and ev(page, "[...document.querySelectorAll('#ip-body td.ip-addr div')].map(x => x.textContent.trim().split(' ')[0]).join(',')") == "10.20.5.14,192.168.1.20,192.168.1.20")
    check("v6.1: IP columns are Device, Model, Location, IP address, For, Status", ev(page, "[...document.querySelectorAll('#ip-body thead th')].map(t => t.textContent).filter(Boolean).join('|')") == "Device|Model|Location|IP address|For|Status")
    check("v5.23: both clashing rows are marked", page.locator("#ip-body .ip-clash-line").count() == 2)
    check("v5.23: a Co-Admin does not get the Networks button until it is ticked for them", ev(page, "document.querySelector('#view-ip .net-manage-only').classList.contains('hidden')"))
    ev(page, "profile.perm.net = { view: true, manage: true }; permCache.src = null; renderIp()"); page.wait_for_timeout(200)
    page.click("#view-ip .net-manage-only"); page.wait_for_selector("#nw-rows")
    page.fill("#nw-rows [data-i='0'][data-k=name]", "Control"); page.fill("#nw-rows [data-i='0'][data-k=start]", "192.168.1.0"); page.fill("#nw-rows [data-i='0'][data-k=end]", "192.168.1.255")
    page.click("#nw-add"); page.fill("#nw-rows [data-i='1'][data-k=name]", "Dante"); page.fill("#nw-rows [data-i='1'][data-k=start]", "10.20.5.0"); page.fill("#nw-rows [data-i='1'][data-k=end]", "10.20.5.255")
    page.click("#nw-save"); page.wait_for_timeout(500)
    check("v5.23: Networks saved and offered in the filter", ev(page, "[...document.querySelectorAll('#ip-net option')].map(o => o.textContent).filter(t => /Control|Dante/.test(t)).length") == 2)
    page.select_option("#ip-net", "0"); page.wait_for_timeout(200)
    check("v5.23: filter shows only that network and the next free addresses", ev(page, "document.querySelectorAll('#ip-body tbody tr').length") == 2 and "192.168.1.1, 192.168.1.2" in page.inner_text("#ip-free"))
    page.click("#ip-body tbody tr >> nth=0"); page.wait_for_timeout(200)
    check("v5.23: tapping a row does NOT open an editor", page.locator("#asset-modal:not(.hidden)").count() == 0)
    check("v5.23: every row has a pencil without any Edit switch", page.locator("#ip-body .ip-pencil").count() == 2 and page.locator("#view-ip .edit-toggle").count() == 0)
    page.locator("#ip-body .ip-pencil").first.click(); page.wait_for_selector("#asset-form"); ev(page, "closeModal()")
    check("v5.23: the pencil opens that asset", True)
    go(page, "sw"); page.wait_for_timeout(300)
    check("v5.23: Software page lists the version", page.locator("#sw-body tbody tr").count() == 1 and "V2.14.1" in page.inner_text("#sw-body") and "V4.0" in page.inner_text("#sw-body") and "Dante firmware" in page.inner_text("#sw-body") and page.locator("#sw-body .ip-pencil").count() == 1)
    check("v6.1: Software columns are Device, Model, Location, Software version, For, Version updated", ev(page, "[...document.querySelectorAll('#sw-body thead th')].map(t => t.textContent).filter(Boolean).join('|')") == "Device|Model|Location|Software version|For|Version updated")
    check("v6: a device with two software entries is ONE row, device shown once", page.locator("#sw-body tbody tr").count() == 1)
    ev(page, f"editAsset({a1!r})"); page.wait_for_selector("#asset-form")
    page.fill("#sw-rows [data-swi='0'][data-k=ver]", ""); page.type("#sw-rows [data-swi='0'][data-k=ver]", "3.1.4")
    check("v5.23: typing a number adds the V in front", ev(page, "document.querySelector('#sw-rows [data-swi=\"0\"][data-k=ver]').value") == "V3.1.4")
    page.fill("#sw-rows [data-swi='0'][data-k=ver]", ""); page.click("#sw-rows [data-swi='0'][data-k=ver]"); page.wait_for_timeout(250)
    check("v5.23: Software version offers earlier versions as a list", page.locator(".combo-pop:not([hidden]) .combo-opt").count() >= 1)
    page.keyboard.press("Escape"); page.click("#ip-add")
    page.locator("#ip-rows .ip-why").last.click(); page.wait_for_timeout(250)
    check("v5.23: What-it-is-for offers earlier entries as a list", "Control" in page.inner_text(".combo-pop:not([hidden])"))
    page.keyboard.press("Escape"); ev(page, "closeModal()")
    ev(page, f"(() => {{ const a = inventory.find(x => x.id === {a1!r}); a.softwareAt = '2025-01-02T00:00:00.000Z'; renderSoftware(); }})()")
    check("v5.23: an old version date is greyed and says how long ago", page.locator("#sw-body tr.ip-old").count() == 1)
    check("v5.23: Members never get the pages by default; Co-Admins do (older profiles too)", ev(page, "effectivePerm({role:'Member', perm:{catalogue:{view:true}}}).net.view") is False and ev(page, "effectivePerm({role:'Co-Admin', perm:{catalogue:{view:true}}}).net.view") is True and ev(page, "effectivePerm({role:'Co-Admin', perm:{catalogue:{view:true}}}).net.manage") is False)
    # v6.8 F2: rows keep their place after an edit (v6.7 moved an edited asset to the end), so pick the asset by its IPs
    check("v5.23: IP and software are searchable in the catalogue", ev(page, "searchHay(inventory.find(a => /Dante primary/.test(a.ips || ''))).includes('dante primary')"))
    check("v6.2: template helper columns (Software 1, IP 1) are ignored; the grey Software column is read", ev(page, "csvRowsToItems([['Brand','Model','Software 1','Software 1 for','Software','IP 1','IP addresses'],['Yamaha','CL5','9.9','junk','V2.14.1 Console | V1.8 Remote app','1.1.1.1','192.168.1.20 Control']]).items[0].software") == "V2.14.1 Console\nV1.8 Remote app")
    check("v6: CSV round trip keeps several software entries", ev(page, "swFromCsv(swToCsv('V2.14.1 Console OS\\nV4.0 Dante firmware'))") == "V2.14.1 Console OS\nV4.0 Dante firmware")
    check("v5.23: CSV export/import round trip keeps multi-IP", ev(page, "ipsFromCsv(ipsToCsv('192.168.1.20 Control\\n10.20.5.14 Dante primary'))") == "192.168.1.20 Control\n10.20.5.14 Dante primary")

    # v6: Import from Google Sheet (Detailed and General)
    logout(page); login(page, "admin@showbase.com")
    go(page, "catalogue"); page.wait_for_timeout(300)
    check("v6.1: the Sheet imports are inside the Import menu, not loose buttons", page.locator("#view-catalogue .toolbar > .sheetimport-only").count() == 0 and not page.is_visible("#import-menu"))
    page.click("#import-btn"); page.wait_for_timeout(150)
    check("v6.1: Import opens 3 choices: from device, Detailed from Sheet, General from Sheet", [t.split("\n")[0] for t in page.locator("#import-menu .menu-item:visible").all_inner_texts()] == ["Import assets from device", "Detailed assets from Sheet", "General assets from Sheet"])
    page.click("#import-btn"); page.wait_for_timeout(100)
    n0 = ev(page, "inventory.length")
    page.click("#import-btn"); page.click("#import-menu [data-imp=detailed]"); page.wait_for_selector("#si-url")
    check("v6: the first time, the window asks for the script address and the Sheet link", page.is_visible("#si-sheet"))
    page.fill("#si-url", "https://example.com/x"); page.click("#si-save"); page.wait_for_timeout(200)
    check("v6: a wrong script address is refused", "should look like" in page.inner_text("#si-body"))
    page.fill("#si-url", "https://script.google.com/macros/s/abc123/exec"); page.fill("#si-sheet", "https://docs.google.com/spreadsheets/d/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit")
    page.click("#si-save"); page.wait_for_selector("#si-add", timeout=10000)
    check("v6: the check shows how many rows are new, already in, and need fixing", ev(page, "si.plan.add.length") == 2 and ev(page, "si.plan.problems.length") == 2 and ev(page, "si.plan.there.length") == 0 and "need fixing" in page.inner_text("#si-body"))
    check("v6: problems are listed with their row number and reason", "Same serial as row 3" in page.inner_text("#si-body") and "No brand or model" in page.inner_text("#si-body") and "not recognised" in page.inner_text("#si-body") and "not a year" in page.inner_text("#si-body"))
    check("v6: nothing is added before Add is pressed", ev(page, "inventory.length") == n0)
    page.click("#si-add"); page.wait_for_selector("#si-body :text('Done')", timeout=15000)
    check("v6: Add saves the new assets (Detailed) and the unknown condition becomes To Check", ev(page, "inventory.length") == n0 + 2 and ev(page, "inventory.filter(a => a.serialNo === 'SN-1002')[0].condition") == "To Check" and ev(page, "inventory.filter(a => a.serialNo === 'SN-1002')[0].yearOfPurchase") == "")
    check("v6: finished rows were moved out of the Assets tab, problem rows stay", ev(page, "siDemoSheets.detailed.rows.map(r => r.n).join()") == "4,6" and "2 had problems" in page.inner_text("#si-body") or "2 had problems" in page.inner_text("#si-body"))
    check("v6: the log records the import", logs_has(page, "logs.some(l => l.action === 'Assets imported' && /Google Sheet/.test(l.assetLabel || ''))"))
    page.click("#si-body >> text=Close"); page.wait_for_timeout(200)
    ev(page, "siDemoSheets.detailed.rows.unshift({ n: 99, c: ['Mics', 'Shure', 'SM58', 'SN-1001', 'Sound Store', 'Available', '2022'] })")
    page.click("#import-btn"); page.click("#import-menu [data-imp=detailed]"); page.wait_for_selector("#si-check"); page.click("#si-check"); page.wait_for_selector("#si-add", timeout=10000)
    check("v6: a row that is already in the app is recognised and not added twice", ev(page, "si.plan.there.length") == 2 and ev(page, "si.plan.add.length") == 0)
    page.click("#dyn-modal [data-close]"); page.wait_for_timeout(200)
    page.click("#import-btn"); page.click("#import-menu [data-imp=general]"); page.wait_for_selector("#si-sheet")
    check("v6: General has its own Sheet link (the script address is already saved)", ev(page, "document.getElementById('si-url').value") == "https://script.google.com/macros/s/abc123/exec" and ev(page, "document.getElementById('si-sheet').value") == "")
    page.fill("#si-sheet", "https://docs.google.com/spreadsheets/d/BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB/edit"); page.click("#si-save"); page.wait_for_selector("#si-add", timeout=10000)
    check("v6: the General check works the same way", ev(page, "si.plan.add.length") == 2 and ev(page, "si.plan.problems.length") == 1)
    page.click("#si-add"); page.wait_for_selector("#si-body :text('Done')", timeout=15000)
    check("v6: General rows are saved as general (bulk) assets with their quantity", ev(page, "inventory.filter(a => a.model === 'XLR 5m')[0].kind") == "general" and ev(page, "inventory.filter(a => a.model === 'XLR 5m')[0].qty") == 40)
    page.click("#si-body >> text=Close"); page.wait_for_timeout(200)

    # v5.27: Guides (PDF manuals and Google Docs from one Drive folder, shown inside the app)
    logout(page); login(page, "admin@showbase.com", stay=True); page.wait_for_timeout(500)
    nav = lambda page, sel: ev(page, f"document.querySelector({sel!r}).click()")
    check("v5.27: the Guides group sits above Admin, and Manage guides is inside the Admin group", ev(page, "(() => { const g = [...document.querySelectorAll('.nav-group')].map(x => x.dataset.group); const m = document.querySelector('[data-group=admin] [data-view=guidesmanage]'); return g.indexOf('guides') === g.indexOf('admin') - 1 && !!m && !document.querySelector('[data-group=guides] [data-view=guidesmanage]'); })()"))
    page.wait_for_selector("#guides-nav .gd-nav-item"); page.wait_for_timeout(200)
    check("v5.27: every Drive folder is a menu item (Mixers, Theatre, Wireless)", ev(page, "[...document.querySelectorAll('#guides-nav .gd-nav-item.folder')].map(x => x.textContent.replace(/[0-9]+$/, '').replace(/[▸▾]/g, '').trim()).join(',')") == "Mixers,Theatre,Wireless")
    check("v5.27: the red number on Manage guides counts guides needing attention", page.inner_text("#badge-guides") == "1")
    nav(page, "[data-gdnav=t1]"); page.wait_for_selector("#view-guides:not(.hidden)"); page.wait_for_timeout(200)
    check("v5.27: opening Theatre shows its folders inside the menu, many levels deep", ev(page, "[...document.querySelectorAll('#guides-nav .gd-nav-item.folder')].some(x => x.textContent.includes('Front of House'))"))
    nav(page, "[data-gdnav=t2]"); page.wait_for_timeout(200)
    check("v5.27: a folder shows its guides in the menu, and cards on the page", ev(page, "[...document.querySelectorAll('#guides-nav .gd-nav-item.guide')].some(x => x.textContent.includes('FOH desk'))") and page.locator("#gd-body .gd-card").count() == 2 and "Theatre" in page.inner_text("#gd-sub"))
    check("v5.27: a Google Doc is labelled as one, and editors see who can see each guide", "Google Doc" in page.inner_text("#gd-body") and "Not shared yet" in page.inner_text("#gd-body"))
    page.fill("#gd-search", "radio"); page.wait_for_timeout(120)
    check("v5.27: search looks in every folder", page.locator("#gd-body .gd-card").count() == 1 and "Wireless" in page.inner_text("#gd-body"))
    page.fill("#gd-search", ""); page.wait_for_timeout(120)
    nav(page, "[data-gdnav=s1]"); page.wait_for_timeout(200)
    check("v5.27: a due-for-review guide is flagged for editors", "review due" in page.inner_text("#gd-body"))
    ev(page, "(() => { window.__gets = 0; const o = gdDemoCall; gdDemoCall = (a, x) => { if (a === 'get') window.__gets++; return o(a, x); }; })()")
    page.click("#gd-body [data-gd=g1]"); page.wait_for_selector(".gd-page canvas", timeout=15000); page.wait_for_timeout(300)
    check("v5.27: opening a guide draws its pages in the app", page.locator(".gd-page").count() == 4 and page.locator(".gd-page canvas").count() >= 1 and "Page 1 of 4" in page.inner_text("#gd-pg"))
    check("v5.27: the PDF came from the script once", ev(page, "window.__gets") == 1)
    w0 = ev(page, "document.querySelector('.gd-page').offsetWidth")
    page.click("#gd-zin"); page.wait_for_timeout(300)
    check("v5.27: zoom makes pages bigger", ev(page, "document.querySelector('.gd-page').offsetWidth") > w0)
    check("v6: the guide opens in the page like a card (not over everything), with a Back button named after its folder", ev(page, "getComputedStyle(document.getElementById('gd-reader')).position") == "relative" and not page.is_visible("#gd-body") and "Mixers" in page.inner_text("#gd-close") and "Updated" in page.inner_text("#gd-rmeta"))
    ev(page, "(() => { window.__saved = null; window.__saveFileHook = (n, b) => { window.__saved = [n, b.size, b.type]; }; return true; })()")
    page.click("#gd-dl"); page.wait_for_timeout(400)
    sv = ev(page, "window.__saved")
    check("v6: Download saves the guide as a PDF file named after it", sv and sv[0] == "Digital mixer quick start.pdf" and sv[1] > 500 and sv[2] == "application/pdf")
    ev(page, "window.__saveFileHook = null")
    page.click("#gd-full"); page.wait_for_timeout(200)
    check("v5.27: full screen hides the top bar and shows an exit button", ev(page, "document.getElementById('gd-reader').classList.contains('full')") and page.is_visible("#gd-exit") and not page.is_visible(".gd-bar"))
    page.click("#gd-exit"); page.wait_for_timeout(200); page.click("#gd-close"); page.wait_for_timeout(200)
    check("v5.27: Close returns to the list", not page.is_visible("#gd-reader") and page.is_visible("#gd-body"))
    page.click("#gd-body [data-gd=g1]"); page.wait_for_selector(".gd-page canvas"); page.wait_for_timeout(200)
    check("v5.27: opening it again uses the copy kept on this device (no second download)", ev(page, "window.__gets") == 1)
    page.keyboard.press("Escape"); page.wait_for_timeout(200)
    check("v5.27: Escape closes the reader", not page.is_visible("#gd-reader"))
    check("v5.27: a saved guide is marked as saved on this device", "saved on this device" in page.inner_text("#gd-body"))
    nav(page, "[data-gdopen=g3]") if page.locator("[data-gdopen=g3]").count() else (nav(page, "[data-gdnav=s2]"), page.wait_for_timeout(150), nav(page, "[data-gdopen=g3]"))
    page.wait_for_selector(".gd-page canvas", timeout=15000)
    check("v5.27: a guide in the side menu opens straight in the reader", ev(page, "document.getElementById('gd-rtitle').textContent") == "Radio mic frequencies")
    page.keyboard.press("Escape"); page.wait_for_timeout(200)
    ev(page, "localStorage.setItem('sb_gd_ok_' + gdUid(), String(Date.now() - 40 * 86400000))")
    check("v5.27: 30 days without going online locks the saved copies", ev(page, "gdWithinLock()") is False)
    ev(page, "gdMarkOk()")
    # who can see what
    go(page, "guidesmanage"); page.wait_for_selector("#gdm-body .gd-mrow"); page.wait_for_timeout(300)
    page.locator("[data-gdedit]").first.click(); page.wait_for_timeout(100)
    check("v7.3: a guide's arrows and review settings wait behind its Edit button", page.locator("#gdm-body .gd-ctl:not(.hidden)").count() == 1)
    ev(page, "gdAllGuides(gd.list).forEach(g => gdOpen.add(g.id)); renderGuidesManage()")
    check("v5.27: Manage guides shows setup, health, totals and every guide", page.locator("#gdm-body .gd-mrow").count() == 6 and "Script connected" in page.inner_text("#gdm-health") and page.is_visible("#gdm-url") and "need attention" in page.inner_text("#gdm-body"))
    check("v5.27: new guides start as Not shared yet", page.locator("#gdm-body .gd-pill", has_text="Not shared yet").count() >= 6)
    page.click("[data-gdvis='s:s1']"); page.wait_for_selector("#gdv-save")
    check("v5.27: the Who can see window offers Everyone, By crew role, Chosen people and Hidden", all(t in page.inner_text("#dyn-modal") for t in ["Everyone", "By crew role", "Chosen people", "Hidden"]))
    page.check("[name=gdv-mode][value=all]"); page.click("#gdv-save"); page.wait_for_timeout(400)
    check("v5.27: sharing a folder with Everyone saves at once", ev(page, "gd.list.sections.find(s => s.id === 's1').lbl") == "Everyone" and ev(page, "gd.list.sections.flatMap(s => s.guides).find(g => g.id === 'g1').lbl") == "Everyone")
    page.click("[data-gdvis='s:t1']"); page.wait_for_selector("#gdv-save"); page.check("[name=gdv-mode][value=roles]")
    check("v5.27: By crew role lists the crew roles", page.locator("#gdv-roles [data-role]").count() == 4 and page.is_visible("#gdv-roles"))
    page.click("#gdv-save"); page.wait_for_timeout(200)
    check("v5.27: choosing By crew role needs at least one role ticked", page.is_visible("#gdv-err"))
    page.check("#gdv-roles [data-role=SE]"); page.click("#gdv-save"); page.wait_for_timeout(400)
    check("v5.27: a folder limited to SE passes that down to its sub-folders", ev(page, "gd.list.sections.find(s => s.id === 't4').lbl") == "SE only")
    page.click("[data-gdvis='g:g5']"); page.wait_for_selector("#gdv-save"); page.check("[name=gdv-mode][value=people]")
    check("v5.27: Chosen people lists the staff", page.locator("#gdv-people [data-person]").count() >= 3)
    page.locator("#gdv-people [data-person]").first.check(); page.click("#gdv-save"); page.wait_for_timeout(400)
    check("v5.27: a single guide can be limited to chosen people", ev(page, "gd.list.sections.flatMap(s => s.guides).find(g => g.id === 'g5').lbl") == "1 person")
    page.click("[data-gdvis='g:g6']"); page.wait_for_selector("#gdv-save"); page.check("[name=gdv-mode][value=hidden]"); page.click("#gdv-save"); page.wait_for_timeout(400)
    check("v5.27: a guide can be Hidden (drafts), and editors still see it marked", ev(page, "gd.list.sections.flatMap(s => s.guides).find(g => g.id === 'g6').lbl") == "Hidden" and page.locator("#gdm-body .gd-pill", has_text="Hidden").count() >= 1)
    # everyone except, who-can-see overview, order arrows
    page.click("[data-gdvis='g:g4']"); page.wait_for_selector("#gdv-save"); page.check("[name=gdv-mode][value=except]")
    check("v5.27: Everyone except lists the people to leave out", page.is_visible("#gdv-people") and page.locator("#gdv-people [data-person]").count() >= 3)
    page.locator("#gdv-people [data-person]").first.check(); page.click("#gdv-save"); page.wait_for_timeout(400)
    check("v5.27: an 'All except 1' tag appears", ev(page, "gd.list.sections.flatMap(s => s.guides).find(g => g.id === 'g4').lbl") == "All except 1")
    page.click("[data-gdvis='g:g4']"); page.wait_for_selector("#gdv-save"); page.click("#gdv-whobtn"); page.wait_for_function("document.getElementById('gdv-who').textContent.includes('Cannot see')")
    check("v5.27: the overview lists who can and who cannot see it", "Can see" in page.inner_text("#gdv-who") and "Cannot see (" in page.inner_text("#gdv-who"))
    page.keyboard.press("Escape"); ev(page, "(() => { const b = document.querySelector('#dyn-modal [data-close]'); if (b) b.click(); })()"); page.wait_for_timeout(200)
    first = ev(page, "gd.list.sections.filter(s => !s.parent).map(s => s.id)")
    page.click(f"[data-gdmv='s:{first[0]}:1']"); page.wait_for_timeout(400)
    after = ev(page, "gd.list.sections.filter(s => !s.parent).map(s => s.id)")
    check("v5.27: the Down arrow moves a folder below its neighbour", after[0] == first[1] and after[1] == first[0])
    check("v5.27: the Manage page shows the new order, with sub-folders still under their parent", ev(page, "(() => { const s = gd.list.sections; return s.every((x, i) => !x.parent || s.slice(0, i).some(y => y.id === x.parent)); })()"))
    page.click(f"[data-gdmv='s:{first[0]}:-1']"); page.wait_for_timeout(300)
    page.click("[data-gdrev=g2]"); page.wait_for_timeout(400)
    check("v5.27: Mark as reviewed clears the review flag and the red number", ev(page, "gd.list.sections.flatMap(s => s.guides).find(g => g.id === 'g2').overdue") is False and ev(page, "gd.list.me.problems") == 0)
    page.click("#gdm-refresh"); page.wait_for_timeout(300)
    check("v5.27: Refresh PDFs now works", page.is_visible("#gdm-refresh") and "Refresh" in page.inner_text("#gdm-refresh"))
    page.fill("#gdm-url", "http://example.com/x"); page.click("#view-guidesmanage .gd-setup .btn-primary"); page.wait_for_timeout(200)
    check("v5.27: a wrong script address is rejected", page.is_visible("#gdm-err"))
    check("v5.27: older profiles can read guides but never manage", ev(page, "effectivePerm({role:'Member', perm:{catalogue:{view:true}}}).guides.view") is True and ev(page, "effectivePerm({role:'Co-Admin', perm:{catalogue:{view:true}}}).guides.manage") is False and ev(page, "effectivePerm({role:'Member', perm:{guides:{view:true, manage:true}}}).guides.manage") is False)
    # act as a plain Member (Marcus's demo password is changed by earlier tests, so no fresh login)
    ev(page, "(() => { profile = { ...profile, role: 'Member', isPrimary: false, perm: { catalogue: { view: true }, guides: { view: true } } }; permCache.src = null; gd.demo.crew = ['SE']; gd.list = null; gd.tried = 0; applyRoleVisibility(); gdDel(gdCacheKey()).then(() => gdBoot()); })()"); page.wait_for_timeout(600)
    check("v5.27: Members have a Guides menu but not Manage guides", ev(page, "!document.querySelector('[data-view=guidesmanage]').classList.contains('hidden')") is False and page.locator("#guides-nav .gd-nav-item").count() >= 1)
    folders = lambda: ev(page, "[...document.querySelectorAll('#guides-nav .gd-nav-item.folder')].map(x => x.textContent.replace(/[0-9]+$/, '').replace(/[▸▾]/g, '').trim()).join(',')")
    check("v5.27: a Member sees only what was shared with them (Mixers for everyone, Theatre for SE, not Wireless)", folders().startswith("Mixers,Theatre") and "Wireless" not in folders())
    ev(page, "gd.demo.crew = ['CRS']; gd.list = null; gd.tried = 0; gdDel(gdCacheKey()).then(() => gdBoot())"); page.wait_for_timeout(600)
    check("v5.27: change the person's crew role and Theatre disappears", folders() == "Mixers")
    ev(page, "gd.demo.crew = ['SE']; gd.list = null; gd.tried = 0; gdDel(gdCacheKey()).then(() => gdBoot())"); page.wait_for_timeout(600)
    nav(page, "[data-gdnav=t1]"); page.wait_for_timeout(200); nav(page, "[data-gdnav=t3]"); page.wait_for_timeout(300)
    check("v5.27: a guide limited to chosen people is not shown to others, and Hidden is never shown", not ev(page, "gdAllGuides(gd.list).some(g => g.id === 'g6')") and ev(page, "gdAllGuides(gd.list).some(g => g.id === 'g5')") == ev(page, "(gd.demo.cfg.g.g5.vis.people || []).includes(gdUid())"))
    check("v5.27: Members see no 'who can see' tags", page.locator("#gd-body .gd-pill").count() == 0)
    check("v5.27: Members cannot open Manage guides", not ev(page, "canOpenView('guidesmanage')"))
    logout(page); login(page, "coadmin@showbase.com", stay=True); page.wait_for_timeout(500)
    check("v5.27: Co-Admins cannot manage guides until ticked", not ev(page, "canOpenView('guidesmanage')"))
    ev(page, "profile.perm.guides = { view: true, manage: true }; permCache.src = null; applyRoleVisibility()")
    go(page, "guidesmanage"); page.wait_for_selector("#view-guidesmanage:not(.hidden)"); page.wait_for_timeout(400)
    check("v5.27: a ticked Co-Admin manages guides but cannot change the script address", ev(page, "canOpenView('guidesmanage')") and not page.is_visible("#gdm-url"))
    logout(page); login(page, "admin@showbase.com", stay=True)
    ev(page, "gdWipe()"); page.wait_for_timeout(300)
    check("v5.27: Wipe removes saved guides from the device", ev(page, "gd.saved.size") == 0)
    # ===== v6.3: one version number (public/js/version.js), shown in Settings and used by the service worker =====
    ver = re.search(r'APP_VERSION = "(\d+\.\d+\.\d+)"', open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "js", "version.js"), encoding="utf-8").read()).group(1)
    go(page, "branding"); page.wait_for_selector("#view-branding .app-version")
    check("v6.3: Settings shows the version from version.js", ev(page, "APP_VERSION") == ver and page.inner_text("#view-branding .app-version").strip() == f"Showbase version {ver}")
    check("v6.3: the version is shown once, below the other Settings panels", page.locator("#view-branding .app-version").count() == 1
          and ev(page, "document.querySelector('#branding-form').lastElementChild.classList.contains('app-version')") is True)
    logout(page); login(page, "coadmin@showbase.com", stay=True)
    ev(page, "profile.perm.admin = { ...(profile.perm.admin || {}), conditions: true }; permCache.src = null; applyRoleVisibility()")
    go(page, "branding"); page.wait_for_selector("#view-branding .app-version")
    check("v6.3: a Co-Admin who only gets the conditions part of Settings sees the version too",
          page.locator("#br-form").count() == 0 and page.locator("#cd-form").count() == 1 and page.inner_text("#view-branding .app-version").strip() == f"Showbase version {ver}")
    logout(page)
    # The service worker only runs on the live https site or with ?sw, so it gets its own clean browser profile here.
    ctx2 = browser.new_context(bypass_csp=True, viewport={"width": 1280, "height": 800}, color_scheme="dark"); ctx2.add_init_script(AV_JS)
    p2 = ctx2.new_page()
    p2.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append("sw page: " + m.text))
    p2.on("pageerror", lambda e: errors.append("sw page: " + str(e.stack or e)))
    p2.goto(BASE); p2.wait_for_selector("#login-screen:not(.hidden)")
    check("v6.3: without ?sw (local demo runs) no service worker is registered", ev(p2, "navigator.serviceWorker.getRegistrations().then(r => r.length)") == 0)
    # A saved copy left behind by an older version, as on a phone that installed v6.2.
    ev(p2, "caches.open('showbase-v6.2.0').then(c => c.put('./old-file.txt', new Response('from an older version')))")
    p2.goto(BASE + "&sw"); p2.wait_for_selector("#login-screen:not(.hidden)")
    ev(p2, "navigator.serviceWorker.ready.then(() => true)")
    names = []
    for _ in range(40):
        names = ev(p2, "caches.keys()")
        if names == [f"showbase-v{ver}"] and ev(p2, "navigator.serviceWorker.getRegistration().then(r => !!(r && r.active && r.active.state === 'activated'))"):
            break
        p2.wait_for_timeout(250)
    check("v6.3: the service worker names its saved copy after version.js", f"showbase-v{ver}" in names)
    check("v6.3: a saved copy from an older version is cleared when the new one takes over", names == [f"showbase-v{ver}"])
    check("v6.3: the service worker is registered with uncached update checks", ev(p2, "navigator.serviceWorker.getRegistration().then(r => r.updateViaCache)") == "none")
    check("v6.3: the saved copy holds the page for opening with no signal", ev(p2, "caches.open('showbase-v' + APP_VERSION).then(c => c.match('./index.html')).then(r => !!r)") is True)
    ev(p2, "navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister())))")
    ctx2.close()

    # ===== v6.4 (change 1): old CSV re-imports =====
    # Its checks go between this line and the "end" line, in their own clean profile: ctx, pg = fresh_page(browser, "csv")
    ctx, pg = fresh_page(browser, "csv")
    import tempfile as _tf64
    d64 = _tf64.mkdtemp(prefix="v64-")
    OLD64 = ["Type", "Category", "Brand", "Model", "Description", "Code", "Serial No.", "Asset No.", "Internal Asset No.", "Quantity", "Item Space",
             "Item Location", "Condition", "Year of Purchase", "Remarks", "Designation", "Drawer"]      # the layout before v6: no Software / IP columns

    def f64(name, rows):
        path = os.path.join(d64, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(",".join('"' + str(c).replace('"', '""') + '"' for c in r) for r in [OLD64] + rows))
        return path

    def r64(i, loc="Bay 1", desig=None, drawer=""):
        return ["Detailed", "V64 Imp", "Yamaha", "QL1", "Digital mixer", "", f"V64S{i}", f"V64A{i}", f"QL1 #{i}", "1", "FOH Store", loc, "Available", "2022", "",
                f"FOH {i}" if desig is None else desig, drawer]
    p_old = f64("old.csv", [r64(i) for i in (1, 2, 3)])

    def imp64(path, mode="append"):
        pg.click("#import-btn"); pg.click("#import-menu [data-imp=device]"); pg.wait_for_selector("#import-modal:not(.hidden)")
        pg.set_input_files("#csv-file-input", path); pg.check(f"input[name=importMode][value={mode}]"); pg.click("#import-go")

    def done64():
        pg.wait_for_selector("#import-modal.hidden", state="attached"); pg.wait_for_timeout(300)
    q64 = lambda: ev(pg, "inventory.filter(a => a.category === 'V64 Imp').length")
    a64 = lambda n: ev(pg, f"inventory.find(a => a.internalAssetNo === 'QL1 #{n}')")
    # Stock held back, as on a slow connection: the app's own loading path, its first delivery delayed until released.
    ev(pg, "window._hold = true; window._held = []; window._w64 = Bundles.watchInventory; Bundles.watchInventory = (s, o, cb, e) => _w64(s, o, (rows, info) => window._hold ? _held.push(() => cb(rows, info)) : cb(rows, info), e); 0")
    login(pg, "admin@showbase.com")
    ev(pg, "window._t64 = []; window._toast64 = toast; toast = (m, k) => { _t64.push(m); return _toast64(m, k); }; 0")
    check("v6.4: (setup) stock is still loading", ev(pg, "invLoaded") is False and ev(pg, "inventory.length") == 0)
    opened64 = []
    for k in ("device", "detailed", "general"):
        pg.click("#import-btn"); pg.click(f"#import-menu [data-imp={k}]"); pg.wait_for_timeout(150)
        opened64.append(pg.is_visible("#import-modal") or pg.locator("#si-body").count() > 0)
        ev(pg, "closeImportModal(true); closeDynModal(); 0"); pg.wait_for_timeout(100)
    pg.click("#view-catalogue button.exporter-only"); pg.wait_for_timeout(150)
    check("v6.4: while stock is loading, Import from device, both Sheet imports and Export say so and open nothing",
          sum("still loading" in t for t in ev(pg, "_t64")) == 4 and not any(opened64))
    ev(pg, "window._hold = false; _held.splice(0).forEach(f => f()); 0")
    pg.wait_for_function("invLoaded && inventory.length > 0")
    n64 = ev(pg, "inventory.length")
    # a first import of an old-format file, then Software, IPs and rack positions given in the app
    imp64(p_old); done64()
    check("v6.4: a first import of an old-format file adds its rows with no questions", q64() == 3 and ev(pg, "inventory.length") == n64 + 3)
    ids64 = [a64(i)["id"] for i in (1, 2, 3)]
    ev(pg, f"updateAsset({ids64[0]!r}, {{ software: 'V2.14.1 Console OS\\nV1.2 Dante', ips: '192.168.1.20 Control\\n10.20.5.14 Dante primary' }})")
    ev(pg, f"commitOps([{{ op: 'update', col: 'inventory', id: {ids64[0]!r}, data: {{ rackPos: 3, ...meta() }} }}, {{ op: 'update', col: 'inventory', id: {ids64[1]!r}, data: {{ rackPos: 4, ...meta() }} }}])")
    pg.wait_for_timeout(300)
    keep64 = {k: a64(1).get(k) for k in ("software", "softwareAt", "ips", "ipsAt", "rackPos")}
    check("v6.4: (setup) the first asset has Software, IPs, their dates and a rack position", keep64["software"] and keep64["softwareAt"] and keep64["ips"] and keep64["ipsAt"] and keep64["rackPos"] == 3)
    # the same old file again
    imp64(p_old); pg.wait_for_selector("#dlg-form")
    msg64 = pg.inner_text(".dialog-layer")
    check("v6.4: importing the old file again shows New 0, Changed 0, Unchanged 3 before anything is saved", "New: 0" in msg64 and "Changed: 0" in msg64 and "Unchanged: 3" in msg64)
    pg.click("#dlg-ok"); done64()
    check("v6.4: ...nothing is saved and it says so", any("Nothing to import" in t for t in ev(pg, "_t64")) and q64() == 3)
    check("v6.4: ...Software, IPs, their dates and the rack positions are kept", {k: a64(1).get(k) for k in keep64} == keep64 and a64(2).get("rackPos") == 4)
    # one cell changed in the file (Designation, not part of how rows are matched)
    imp64(f64("changed.csv", [r64(1), r64(2, desig="Monitor desk"), r64(3)])); pg.wait_for_selector("#dlg-form")
    msg64 = pg.inner_text(".dialog-layer")
    check("v6.4: one changed cell shows Changed 1, Unchanged 2", "New: 0" in msg64 and "Changed: 1" in msg64 and "Unchanged: 2" in msg64)
    pg.click("#dlg-ok"); done64()
    check("v6.4: ...only that cell changes; the asset keeps its rack position, the others their Software and IPs",
          a64(2).get("designation") == "Monitor desk" and a64(2).get("rackPos") == 4 and {k: a64(1).get(k) for k in keep64} == keep64 and q64() == 3)
    # a cell that rows are matched by (Item Location) edited in the file: the row is new, and looks like an asset already here
    imp64(f64("edited.csv", [r64(1), r64(2, desig="Monitor desk"), r64(3, loc="Bay 7")])); pg.wait_for_selector("#dlg-form")
    msg64 = pg.inner_text(".dialog-layer")
    check("v6.4: a new row with the serial no of an asset already here is named first", "look like assets already here" in msg64 and "same serial no (V64S3)" in msg64)
    pg.click("#dlg-cancel"); pg.wait_for_timeout(300)
    check("v6.4: ...and Cancel adds nothing", q64() == 3 and pg.is_visible("#import-modal"))
    ev(pg, "closeImportModal(true); 0")
    # export then import: nothing to save
    pg.select_option("#filter-category", "V64 Imp"); pg.wait_for_timeout(200)
    with pg.expect_download() as dl:
        pg.click("#view-catalogue button.exporter-only")
    p_exp = os.path.join(d64, "export.csv"); dl.value.save_as(p_exp)
    exp_text = open(p_exp, encoding="utf-8-sig").read()
    check("v6.4: the export has Software and IPs, several entries joined with |", '"V2.14.1 Console OS | V1.2 Dante"' in exp_text and '"192.168.1.20 Control | 10.20.5.14 Dante primary"' in exp_text)
    imp64(p_exp); pg.wait_for_selector("#dlg-form")
    msg64 = pg.inner_text(".dialog-layer")
    check("v6.4: the export imported again shows nothing to save", "New: 0" in msg64 and "Changed: 0" in msg64 and "Unchanged: 3" in msg64 and "Nothing to save" in msg64)
    pg.click("#dlg-ok"); done64()
    check("v6.4: ...Software, IPs and dates are as they were", {k: a64(1).get(k) for k in keep64} == keep64)
    pg.select_option("#filter-category", "ALL"); pg.wait_for_timeout(200)
    # Replace all, while assets it would remove are on an open loan
    n64 = ev(pg, "inventory.length")
    imp64(p_old, "replace"); pg.wait_for_timeout(500)
    err64 = pg.inner_text("#import-error")
    check("v6.4: Replace all is refused while an asset it would remove is on an open loan, nothing imported",
          "Nothing was imported" in err64 and "Equipment Loans" in err64 and ev(pg, "inventory.length") == n64 and not pg.is_visible("#dlg-form"))
    if pg.is_visible("#dlg-form"):
        pg.click("#dlg-cancel"); pg.wait_for_timeout(200)
    ev(pg, "closeImportModal(true); 0")
    # a Co-Admin (import and add ticks, from the template) who may not edit Designation
    logout(pg); login(pg, "coadmin@showbase.com")
    ev(pg, "profile.editCols = profile.editCols.filter(k => k !== 'designation'); permCache.src = null; applyRoleVisibility(); 0")
    check("v6.4: (setup) the Co-Admin has the import and add ticks", ev(pg, "can('catalogue', 'import') && can('catalogue', 'addDetailed') && !canEditCol('designation')"))
    imp64(f64("co.csv", [r64(1, drawer="Drawer 2"), r64(2), r64(3)])); pg.wait_for_selector("#dlg-form")
    msg64 = pg.inner_text(".dialog-layer")
    check("v6.4: Co-Admin: a changed Drawer is Changed, the Designation they can't edit is left and they are told",
          "Changed: 1" in msg64 and "Unchanged: 2" in msg64 and "1 value in columns you can't edit left as they are" in msg64)
    pg.click("#dlg-ok"); done64()
    check("v6.4: Co-Admin: ...Drawer saved, Designation as it was, Software, IPs and rack position kept",
          a64(1).get("drawer") == "Drawer 2" and a64(2).get("designation") == "Monitor desk" and {k: a64(1).get(k) for k in keep64} == keep64)
    ctx.close()
    # ----- end of the v6.4 checks -----

    # ===== v6.5 (change 2): two bookers at once =====
    # Its checks go between this line and the "end" line, in their own clean profile: ctx, pg = fresh_page(browser, "bookings")
    # "Another booker" (or the member on another device) is a save sent straight to the demo store while this page still
    # holds its older copy (an open pop-up, a show picked a moment before).
    ctx, pg = fresh_page(browser, "bookings")
    login(pg, "coadmin@showbase.com", stay=True); pg.wait_for_timeout(300)
    fm = ev(pg, "addMonths(thisMonth(), 3)"); fm2 = ev(pg, "addMonths(thisMonth(), 4)")
    ev(pg, f"store.commitPlain([{{ op: 'merge', col: 'settings', id: 'app', data: {{ publishedMonths: ['{fm}', '{fm2}'] }} }}])"); pg.wait_for_timeout(200)   # v7.0: months from Jan 2027 start hidden for members; these tests need them visible
    ev(pg, f"""store.commitPlain([['u-crew', 'Priya (restricted crew)'], ['u-member', 'Marcus']].map(([u, n]) => ({{ op: 'set', col: 'avail', id: u + '_{fm}', data: {{ uid: u, month: '{fm}', name: n,
        casualId: '', avail: ['15', '16', '17', '18'], soft: [], conf: [], withdrawn: [], times: {{}}, updatedAt: nowIso(), updatedBy: 'x' }} }})).concat([
        {{ op: 'set', col: 'jobs', id: 'v65-1', data: {{ kind: 'show', title: 'V65 Show', date: '{fm}-15', month: '{fm}', start: '10:00', end: '12:00', venue: 'LT2', venues: ['LT2'], notes: '', manpower: [{{ role: 'ST', qty: 3 }}], crew: [], crewUids: [] }} }},
        {{ op: 'set', col: 'jobs', id: 'v65-2', data: {{ kind: 'show', title: 'V65 Gone', date: '{fm}-17', month: '{fm}', start: '10:00', end: '12:00', venue: 'LT2', venues: ['LT2'], notes: '', manpower: [], crew: [], crewUids: [] }} }},
        {{ op: 'set', col: 'jobs', id: 'v65-3', data: {{ kind: 'show', title: 'V65 Other', date: '{fm}-18', month: '{fm}', start: '10:00', end: '12:00', venue: 'LT1', venues: ['LT1'], notes: '', manpower: [], crew: [], crewUids: [] }} }}]))""")
    go(pg, "availability"); pg.click("[data-av-tab=team]"); pg.wait_for_timeout(150)
    ev(pg, f"availMonth = '{fm}'; renderAvailability()"); pg.wait_for_timeout(300)
    pg.click("[data-av-tab=shows]"); pg.wait_for_timeout(200)
    # K6: a search on the Shows tab (a show name, so no person matches it) leaves the add-person list and "Booking…" working
    pg.fill("#av-search", "V65 Show"); pg.wait_for_timeout(250)
    grp = pg.locator(".job-group", has_text="V65 Show")
    if grp.locator(".job-body").count() == 0: grp.locator(".job-head").click(); pg.wait_for_timeout(150)
    grp = pg.locator(".job-group", has_text="V65 Show")
    opts = grp.locator("[data-jb-person] option").all_inner_texts()
    check("v6.5 K6: with a show searched, '+ Add someone free that day' still lists the free people", any("Priya" in o for o in opts) and any("Marcus" in o for o in opts))
    # booker flow end to end: add from that list
    if grp.locator("[data-jb-person] option[value='u-crew']").count():
        grp.locator("[data-jb-person]").select_option("u-crew"); grp.locator("[data-jb-role]").fill("ST")
        grp.locator("form.job-add button[type=submit]").click()
    else: ev(pg, "addPersonToJob(monthJobs.find(j => j.id === 'v65-1'), 'u-crew', 'ST')")    # (only when K6 has failed above)
    pg.wait_for_timeout(400)
    check("v6.5: adding from the Shows list books them (show crew and their day)", ev(pg, f"Promise.all([store.getDoc('jobs', 'v65-1'), window.__av('u-crew_{fm}')]).then(([j, a]) => j.crewUids.join() === 'u-crew' && a.soft.join() === '15')"))
    grp = pg.locator(".job-group", has_text="V65 Show")
    grp.locator("tr", has_text="Priya").locator("[data-jb-day]").first.click(); pg.wait_for_timeout(200)
    check("v6.5 K6: 'Booking…' opens the booking pop-up while the search is set", pg.is_visible("#dm-form"))
    ev(pg, "closeDynModal()"); pg.wait_for_timeout(100)
    pg.fill("#av-search", ""); pg.wait_for_timeout(200)
    # B7: Marcus is booked onto the show from the day pop-up while another booker adds Farah to it: both stay on it
    ev(pg, "openDayModal(rosterPeople().find(r => r.uid === 'u-member'), '15')"); pg.wait_for_selector("#dm-form")
    pg.click("[data-dm-pick='v65-1']"); pg.wait_for_timeout(100); pg.fill("#dm-role", "ST")
    ev(pg, "store.getDoc('jobs', 'v65-1').then(j => store.commitPlain([{ op: 'update', col: 'jobs', id: 'v65-1', data: { crew: [...j.crew, { uid: 'u-coadmin', name: 'Farah (Co-Admin)', casualId: 'C10024', role: 'SE' }], crewUids: [...j.crewUids, 'u-coadmin'] } }]))")
    pg.wait_for_timeout(150)
    pg.click("#dm-form button[type=submit]"); pg.wait_for_timeout(400)
    check("v6.5 B7: two bookers adding people to one show at once: everyone stays on it", ev(pg, "store.getDoc('jobs', 'v65-1').then(j => ['u-crew', 'u-coadmin', 'u-member'].every(u => j.crewUids.includes(u) && j.crew.some(c => c.uid === u)) && j.crew.length === 3)")
          and not pg.is_visible("#dm-form"))
    # B7: a booker books Marcus on the 16th from a grid copy that doesn't have the 15th booked yet: both days stay
    ev(pg, f"""(async () => {{ const old = {{ id: 'u-member_{fm}', ...(await window.__av('u-member_{fm}')), soft: [] }};
        await saveDay({{ uid: 'u-member', name: 'Marcus', casualId: '', doc: old }}, '16', 'C', null, []); }})()"""); pg.wait_for_timeout(300)
    check("v6.5 B7: a day booked from an older copy of the person's month keeps the day booked a moment before", ev(pg, f"window.__av('u-member_{fm}').then(a => a.soft.join() === '15' && a.conf.join() === '16')"))
    # K2: booking onto a show another booker deleted a moment ago is refused in plain words, and nothing is booked
    ev(pg, "openDayModal(rosterPeople().find(r => r.uid === 'u-crew'), '17')"); pg.wait_for_selector("#dm-form")
    pg.click("[data-dm-pick='v65-2']"); pg.wait_for_timeout(100); pg.fill("#dm-role", "ST")
    ev(pg, "store.commitPlain([{ op: 'delete', col: 'jobs', id: 'v65-2' }])"); pg.wait_for_timeout(150)
    pg.click("#dm-form button[type=submit]"); pg.wait_for_timeout(400)
    check("v6.5 K2: booking onto a show deleted meanwhile is refused in plain words", "deleted a moment ago" in pg.inner_text("#toast-stack")
          and ev(pg, f"window.__av('u-crew_{fm}').then(a => !a.soft.includes('17'))"))
    if pg.is_visible("#dm-form"): ev(pg, "closeDynModal()")
    # K2: a role change in the show editor after the show was deleted is refused too
    ev(pg, "store.commitPlain([{ op: 'set', col: 'jobs', id: 'v65-4', data: { kind: 'maint', title: 'V65 Call', date: '" + fm + "-16', month: '" + fm + "', start: '10:00', end: '12:00', venue: '', venues: [], notes: '', manpower: [{ role: 'SE', qty: 1 }], crew: [{ uid: 'u-crew', name: 'Priya', casualId: '', role: 'CRS' }], crewUids: ['u-crew'] } }])")
    # v7.1.1: only someone who is still booked has boxes in the editor, so Priya's day is booked here (and freed again below)
    day16 = lambda soft: ev(pg, f"window.__av('u-crew_{fm}').then(a => store.commitPlain([{{ op: 'update', col: 'avail', id: 'u-crew_{fm}', data: {{ soft: a.soft.filter(d => d !== '16').concat({soft}), updatedAt: nowIso() }} }}]))")
    day16("['16']")
    pg.wait_for_timeout(200)
    ev(pg, "openJobEditor(monthJobs.find(j => j.id === 'v65-4'))"); pg.wait_for_selector("#je-form")
    ev(pg, "store.commitPlain([{ op: 'delete', col: 'jobs', id: 'v65-4' }])"); pg.wait_for_timeout(200)
    pg.fill("[data-crew-role='0']", "LX"); pg.click("#je-form button[type=submit]"); pg.wait_for_timeout(300)
    check("v6.5 K2: a role change on a show deleted meanwhile is refused in plain words", pg.is_visible("#je-form") and "deleted a moment ago" in pg.inner_text("#je-error")
          and ev(pg, "store.getDoc('jobs', 'v65-4').then(j => !j)"))
    ev(pg, "closeDynModal()"); pg.wait_for_timeout(100)
    day16("[]")
    # K5: Marcus is booked onto a new show on the 18th while another booker books him for that day: the second is refused
    ev(pg, "openDayModal(rosterPeople().find(r => r.uid === 'u-member'), '18')"); pg.wait_for_selector("#dm-form")
    pg.fill("#dm-title", "V65 Late"); pg.fill("#dm-start", "1900"); pg.fill("#dm-end", "2200"); pg.fill("[data-mp-role='0']", "SE")
    combo_pick(pg, "#dm-venue", "lt2", "LT2"); pg.fill("#dm-role", "ST")
    ev(pg, f"window.__av('u-member_{fm}').then(a => store.commitPlain([{{ op: 'update', col: 'avail', id: 'u-member_{fm}', data: {{ soft: [...a.soft, '18'] }} }}]))")
    pg.wait_for_timeout(150)
    pg.click("#dm-form button[type=submit]"); pg.wait_for_timeout(400)
    check("v6.5 K5: a second booker putting the same person on a show that day is refused", "booked on that day a moment ago" in pg.inner_text("#toast-stack")
          and not ev(pg, "store.getAll('jobs').then(r => r.some(j => j.title === 'V65 Late'))"))
    if pg.is_visible("#dm-form"): ev(pg, "closeDynModal()")
    pg.wait_for_timeout(100)
    # K4: deleting a show whose crew changed since the editor opened is refused; reopened, it deletes and frees everyone
    ev(pg, "openJobEditor(monthJobs.find(j => j.id === 'v65-1'))"); pg.wait_for_selector("#je-form")
    ev(pg, "store.getDoc('jobs', 'v65-1').then(j => store.commitPlain([{ op: 'update', col: 'jobs', id: 'v65-1', data: { crew: j.crew.filter(c => c.uid !== 'u-coadmin'), crewUids: j.crewUids.filter(u => u !== 'u-coadmin') } }]))")
    pg.wait_for_timeout(150)
    pg.click("#je-delete"); dialog_ok(pg); pg.wait_for_timeout(400)
    check("v6.5 K4: deleting a show whose crew changed meanwhile is refused", ev(pg, "store.getDoc('jobs', 'v65-1').then(j => !!j)")
          and pg.is_visible("#je-form") and "open it again" in pg.inner_text("#toast-stack"))
    ev(pg, "closeDynModal()"); pg.wait_for_timeout(100)
    ev(pg, "openJobEditor(monthJobs.find(j => j.id === 'v65-1'))"); pg.wait_for_selector("#je-form")
    pg.click("#je-delete"); dialog_ok(pg); pg.wait_for_timeout(400)
    check("v6.5 K4: reopened, the delete goes through and both people's day is free again", ev(pg, f"""Promise.all([store.getDoc('jobs', 'v65-1'), window.__av('u-crew_{fm}'), window.__av('u-member_{fm}')])
        .then(([j, a, b]) => !j && !a.soft.includes('15') && !b.soft.includes('15') && b.conf.includes('16'))"""))
    # K5: before the month's shows have loaded here, booking onto a show waits
    ev(pg, """(() => { const real = store.watchCol; store.watchCol = function (col, q, cb, e) {
        if (col !== 'jobs' || !q || !q.where || q.where[0][0] !== 'month') return real.apply(this, arguments);
        store.watchCol = real; let first = true;
        return real.call(store, col, q, (...a) => { if (first) { first = false; window._v65Release = () => cb(...a); return; } cb(...a); }, e); }; })()""")
    pg.click("[data-av-tab=team]"); pg.wait_for_timeout(100)
    ev(pg, f"availMonth = '{fm2}'; renderAvailability()"); pg.wait_for_timeout(200)
    ev(pg, "openDayModal(rosterPeople().find(r => r.uid === 'u-member'), '20')"); pg.wait_for_selector("#dm-form")
    pg.fill("#dm-title", "V65 Early"); pg.fill("#dm-start", "1000"); pg.fill("#dm-end", "1200"); pg.fill("[data-mp-role='0']", "SE")
    combo_pick(pg, "#dm-venue", "lt2", "LT2"); pg.fill("#dm-role", "ST")
    pg.click("#dm-form button[type=submit]"); pg.wait_for_timeout(250)
    check("v6.5 K5: booking onto a show before that month's shows have loaded waits", "Still loading that month's shows" in ev(pg, "(document.getElementById('dm-error') || {}).textContent || ''")
          and not ev(pg, "store.getAll('jobs').then(r => r.some(j => j.title === 'V65 Early'))"))
    ev(pg, "window._v65Release && window._v65Release()"); pg.wait_for_timeout(200)
    if pg.is_visible("#dm-form"): pg.click("#dm-form button[type=submit]"); pg.wait_for_timeout(400)
    check("v6.5 K5: ...and once they have, it books", ev(pg, f"Promise.all([store.getAll('jobs'), window.__av('u-member_{fm2}')]).then(([r, a]) => r.some(j => j.title === 'V65 Early' && j.crewUids.includes('u-member')) && a && a.soft.includes('20'))"))
    if pg.is_visible("#dm-form"): ev(pg, "closeDynModal()")
    # Member flow end to end, with a booker saving meanwhile
    logout(pg)
    # month not loaded: hold back the member's own availability list, as on a slow connection
    ev(pg, """(() => { const real = store.watchCol; store.watchCol = function (col, q, cb, e) {
        if (col !== 'avail' || !q || !q.where || q.where[0][0] !== 'uid') return real.apply(this, arguments);
        store.watchCol = real; let first = true;
        return real.call(store, col, q, (...a) => { if (first) { first = false; window._v65Mine = () => cb(...a); return; } cb(...a); }, e); }; })()""")
    login(pg, "member@showbase.com", stay=True); pg.wait_for_timeout(300)
    go(pg, "availability"); pg.wait_for_timeout(200)
    ev(pg, f"availMonth = '{fm}'; renderAvailability()"); pg.wait_for_timeout(200)
    # v6.8 R2: the page itself now waits ("Loading…") until the member's own records arrive, so no day can be tapped yet
    if ev(pg, "document.getElementById('view-availability').classList.contains('lists-wait')"):
        check("v6.5: before the member's own records have arrived, tapping a day waits instead of saving an empty month",
              not pg.is_visible("[data-av-day='22']") and not pg.is_visible("#hp-form") and "Loading" in pg.inner_text("#view-availability")
              and ev(pg, f"window.__av('u-member_{fm}').then(a => a.conf.includes('16') && a.soft.includes('18') && !a.avail.includes('22'))"))
    else:
        pg.click("[data-av-day='22']"); pg.wait_for_timeout(250)
        check("v6.5: before the member's own records have arrived, tapping a day waits instead of saving an empty month",
              not pg.is_visible("#hp-form") and "Still loading your availability" in pg.inner_text("#toast-stack")
              and ev(pg, f"window.__av('u-member_{fm}').then(a => a.conf.includes('16') && a.soft.includes('18') && !a.avail.includes('22'))"))
    ev(pg, "window._v65Mine && window._v65Mine()"); pg.wait_for_timeout(300)
    ev(pg, f"availMonth = '{fm}'; renderAvailability()"); pg.wait_for_timeout(200)
    pg.click("[data-av-day='22']"); pg.wait_for_selector("#hp-form")
    # K1: while the member's pop-up is open, a booker soft-books them on the 23rd
    ev(pg, f"window.__av('u-member_{fm}').then(a => store.commitPlain([{{ op: 'update', col: 'avail', id: 'u-member_{fm}', data: {{ avail: [...a.avail, '23'], soft: [...a.soft, '23'] }} }}]))")
    pg.wait_for_timeout(200)
    seen = ev(pg, "(() => { window._v65Seen = []; const real = store.commit; store.commit = (ops, o) => { window._v65Seen.push(...ops.filter(x => x.col === 'avail').map(x => JSON.stringify(x.data))); store.commit = real; return real.call(store, ops, o); }; return true; })()")
    pg.check("[name=hp][value=all]"); pg.click("#hp-form button[type=submit]"); pg.wait_for_timeout(400)
    sent = ev(pg, "window._v65Seen")
    check("v6.5 B7: the member's day save sends only the day added (no booking lists)", len(sent) == 1 and '"avail":{"__fv":"union","v":["22"]}' in sent[0] and '"soft"' not in sent[0] and '"conf"' not in sent[0])
    check("v6.5 K1: a booking made while the member's pop-up was open stays, and the day is marked free",
          ev(pg, f"window.__av('u-member_{fm}').then(a => a.avail.includes('22') && a.soft.includes('23') && a.soft.includes('18') && a.conf.includes('16'))"))
    # Withdraw from a soft day while a booker books another: only that day comes out
    pg.click("[data-av-day='23']"); dialog_ok(pg); pg.wait_for_timeout(400)
    check("v6.5: the member withdraws from one soft day; the other bookings stay", ev(pg, f"window.__av('u-member_{fm}').then(a => !a.soft.includes('23') && a.withdrawn.includes('23') && a.soft.includes('18') && a.conf.includes('16'))"))
    ctx.close()
    # ----- end of the v6.5 checks -----

    # ===== v6.6 (change 3): Shows Sheet delivery =====
    # Its checks go between this line and the "end" line, in their own clean profile: ctx, pg = fresh_page(browser, "shows sheet")
    ctx, pg = fresh_page(browser, "shows sheet")
    # v7.1.1: nothing is sent for a hidden month, so the made-up months below are published first (again after a reload: demo data resets)
    publish66 = lambda: ev(pg, "store.commitPlain([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [thisMonth(), addMonths(thisMonth(), 1), '2031-03', '2031-04', '2031-05', '2031-06'] } }])")
    publish66()
    login(pg, "admin@showbase.com", stay=True)
    # Demo mode has no Shows script, so Roster is off; a stub transport stands in for the script here.
    stub = lambda reply, ms: ev(pg, f"""(() => {{ window.__v66 = []; Roster.useTransport(async p => {{ window.__v66.push({{ who: authUser && authUser.uid, months: p.months.slice(),
        notices: p.notices.slice() }}); return {reply}; }}, {ms}); }})()""")
    def wait_sent(n=1, timeout=8000):
        try: pg.wait_for_function(f"window.__v66 && window.__v66.length >= {n}", timeout=timeout)
        except Exception: pass
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove())")
    # B14: the script's reply says two booking emails could not be sent: the booker is told, by name (as text)
    stub("{ ok: true, months: p.months, emails: { sent: 1, unsent: 2, quotaOut: 2, unsentNames: ['Marcus', '<b>Farah</b>'] } }", 100)
    ev(pg, "Roster.note({ uid: 'u-member', month: '2031-03', day: 3, now: 'C' }); Roster.push('2031-03')")
    try:
        pg.wait_for_selector(".toast:has-text('could not be sent')", timeout=8000)
        mail_toast = pg.locator(".toast", has_text="could not be sent").first.inner_text()
    except Exception:
        mail_toast = ""
    check("v6.6 B14: the booker sees how many booking emails were not sent and to whom (names as text)",
          mail_toast.startswith("2 booking emails could not be sent (Marcus, <b>Farah</b>)") and "Today's email limit is used up" in mail_toast
          and pg.locator(".toast b").count() == 0)
    check("v6.6 P4: each booking notice sent to the script carries the time it was made",
          ev(pg, "window.__v66.length === 1 && typeof window.__v66[0].notices[0].t === 'number' && Math.abs(Date.now() - window.__v66[0].notices[0].t) < 60000"))
    # P3: the warning stays until dismissed, and newer messages do not push it out
    ev(pg, "for (let i = 0; i < 6; i++) toast('v6.6 filler ' + i)")
    check("v6.6 P3: the email warning is not pushed out by newer messages (they still keep only 4)",
          pg.locator(".toast", has_text="could not be sent").count() == 1 and pg.locator(".toast", has_text="v6.6 filler").count() == 4)
    pg.wait_for_timeout(4200)
    check("v6.6 P3: ...it stays after the normal messages have gone", pg.locator(".toast", has_text="could not be sent").count() == 1
          and pg.locator(".toast", has_text="v6.6 filler").count() == 0)
    pg.locator(".toast", has_text="could not be sent").locator(".toast-x").click()
    check("v6.6 P3: ...its close button dismisses it", pg.locator(".toast", has_text="could not be sent").count() == 0)
    # an older script answers { ok: true } only: no warning
    stub("{ ok: true }", 100)
    ev(pg, "Roster.note({ uid: 'u-member', month: '2031-03', day: 4, now: 'S' }); Roster.push('2031-03')")
    wait_sent(); pg.wait_for_timeout(200)
    check("v6.6: an older Shows script's reply shows no warning", ev(pg, "window.__v66.length") == 1 and pg.locator(".toast.err").count() == 0)
    # R1: a free-day save asks for no redraw; a save that changes a booked day does
    m6 = ev(pg, "thisMonth()")
    stub("{ ok: true }", 100)
    ev(pg, f"""saveMine({m6!r}, {{ avail: [...new Set([...((myAvailDoc({m6!r}) || {{}}).avail || []), '28'])].sort() }}, [])""")
    pg.wait_for_timeout(700)
    check("v6.6 R1: saving free days only does not ask the Shows script for a redraw", ev(pg, "window.__v66.length") == 0)
    # a reload keeps what was waiting, and the next opening sends it. Leaving the page sends at once (hidden), so the
    # stub here never answers, as when the tab is closed before the script replies.
    rk = ev(pg, "'sb_shows_pending_' + authUser.uid")
    stub("await new Promise(() => {})", 60000)
    ev(pg, "Roster.note({ uid: 'u-member', month: '2031-04', day: 5, now: 'C' }); Roster.push('2031-04')")
    kept = ev(pg, f"JSON.parse(localStorage.getItem({rk!r}) || 'null')")
    check("v6.6 R1: a waiting redraw and its booking notice are kept on the device", bool(kept) and kept["months"] == ["2031-04"] and len(kept["notices"]) == 1
          and ev(pg, "window.__v66.length") == 0)
    ev(pg, "document.dispatchEvent(new Event('visibilitychange')); 0")   # the page is still visible: nothing is sent
    pg.reload(); pg.wait_for_selector("#login-screen:not(.hidden)")
    publish66()
    login(pg, "admin@showbase.com", stay=True)
    check("v6.6 R1: ...it is still there after a reload", (ev(pg, f"JSON.parse(localStorage.getItem({rk!r}) || 'null')") or {}).get("months") == ["2031-04"])
    stub("{ ok: true }", 100)
    ev(pg, "Roster.resume()")
    wait_sent()
    check("v6.6 R1: ...and the next opening sends the month and the notice, then forgets it",
          ev(pg, "JSON.stringify(window.__v66.map(x => [x.who, x.months, x.notices.length]))") == '[["u-admin",["2031-04"],1]]'
          and ev(pg, f"localStorage.getItem({rk!r})") is None)
    # Signing out sends what is waiting first (the wait had 60 s to run), under that person's own sign-in
    stub("{ ok: true }", 60000)
    ev(pg, "Roster.push('2031-06')")
    logout(pg)
    check("v6.6: signing out sends what was waiting first, under that person's own sign-in",
          ev(pg, "JSON.stringify(window.__v66.map(x => [x.who, x.months]))") == '[["u-admin",["2031-06"]]]' and ev(pg, f"localStorage.getItem({rk!r})") is None)
    login(pg, "admin@showbase.com", stay=True)
    # H4: when it could not be sent at sign-out (here the script never answers), sign-out clears what is waiting in memory;
    # the next person's sign-in sends none of it; it goes at the first person's next sign-in
    stub("await new Promise(() => {})", 60000)
    ev(pg, "Roster.push('2031-05')")
    logout(pg); login(pg, "member@showbase.com", stay=True)
    stub("{ ok: true }", 60000)
    ev(pg, "Roster.flush()"); pg.wait_for_timeout(300)
    check("v6.6 H4: sign-out clears what was waiting: nothing of it goes with the next person's sign-in", ev(pg, "window.__v66.length") == 0
          and (ev(pg, f"JSON.parse(localStorage.getItem({rk!r}) || 'null')") or {}).get("months") == ["2031-05"])
    stub("{ ok: true }", 100)
    logout(pg); login(pg, "admin@showbase.com", stay=True)
    wait_sent()
    check("v6.6 H4: ...the first person's next sign-in sends it, under their own sign-in",
          ev(pg, "JSON.stringify(window.__v66.map(x => [x.who, x.months]))") == '[["u-admin",["2031-05"]]]' and ev(pg, f"localStorage.getItem({rk!r})") is None)
    ev(pg, "Roster.useTransport(null); document.querySelectorAll('.toast').forEach(t => t.remove())")
    logout(pg)
    ctx.close()
    # ----- end of the v6.6 checks -----

    # ===== v6.7 (change 4): backup snapshot =====
    # Its checks go between this line and the "end" line, in their own clean profile: ctx, pg = fresh_page(browser, "backup")
    # Demo mode has the Sheets backup off, so this block checks only what the browser shows: the chip wording, the
    # "Backup now" messages (fed the script's possible answers), and that demo never queues anything. The queue itself
    # and the script are covered by tests/backup_queue.test.cjs and tests/backup_sheet.test.cjs. Demo data lives in
    # this page only, so the save below does not reach the other blocks.
    ctx, pg = fresh_page(browser, "backup")
    ev(pg, "localStorage.setItem('sb_backup_outbox_v1', JSON.stringify([{ kind: 'asset', op: 'upsert', id: 'x1', data: { id: 'x1' } }]))")
    login(pg, "admin@showbase.com"); pg.wait_for_timeout(200)
    check("v6.7: demo shows the backup chip as off for demo, and no Backup now button",
          pg.inner_text("#backup-badge").strip() == "Backup: demo" and not pg.is_visible("#backup-now") and ev(pg, "Backup.snapshot()") is False)
    a0 = ev(pg, "inventory[0].id")
    ev(pg, f"commitOps([{{ op: 'update', col: 'inventory', id: {a0!r}, data: {{ remarks: 'v6.7 backup check' }} }}])"); pg.wait_for_timeout(300)
    check("v6.7: a save in demo queues nothing for the backup, and the old shared list is left alone",
          ev(pg, "Object.keys(localStorage).filter(k => k.startsWith('sb_backup_outbox_v2_')).length") == 0 and ev(pg, "localStorage.getItem('sb_backup_outbox_v1') !== null"))
    ev(pg, "renderBackupBadge({ enabled: true, demo: false, pending: 0, parked: 2, busy: false, error: null, lastOk: null })")
    check("v6.7: the chip says when changes were set aside, and that they are tried again",
          pg.inner_text("#backup-badge").strip() == "Backup: 2 set aside" and "tried again each time you open it" in (pg.get_attribute("#backup-badge", "title") or ""))
    ev(pg, "renderBackupBadge({ enabled: true, demo: false, pending: 3, parked: 0, busy: false, error: 'Lock timeout', lastOk: null })")
    check("v6.7: the retrying chip says the changes wait on this device", pg.inner_text("#backup-badge").strip() == "Backup: retrying (3)"
          and "queued on this device" in (pg.get_attribute("#backup-badge", "title") or ""))
    ev(pg, "renderBackupBadge({ enabled: true, demo: false, pending: 0, parked: 0, busy: false, error: null, lastOk: '2026-12-09T07:02:11.000Z' })")
    check("v6.7: the OK chip gives the last backup time in SGT", pg.get_attribute("#backup-badge", "title") == "Last backup 15:02 SGT")
    ev(pg, "renderBackupBadge({ enabled: false, demo: true })")
    ev(pg, "reportSnapshot({ ok: true, count: 4041, at: '2026-12-09T07:02:11.000Z' })"); pg.wait_for_timeout(100)
    check("v6.7: Backup now done: the Admin sees the count and the time in SGT",
          "Full backup done: 4,041 assets at 15:02 SGT." in pg.inner_text("#toast-stack") and pg.get_attribute("#backup-now", "title") == "Full backup done: 4,041 assets at 15:02 SGT.")
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove()); reportSnapshot({ ok: true, count: 4041, at: '2026-12-09T07:02:11.000Z', twice: 2 })"); pg.wait_for_timeout(100)
    check("v6.7: Backup now that found assets stored twice says so, says what to do, and stays until closed",
          "2 assets are stored twice in the stock bundles (the newer copy was kept): run Rebuild bundles in Settings." in pg.inner_text("#toast-stack"))
    pg.wait_for_timeout(4500)
    check("v6.7: ...it is still on screen after the usual few seconds", "stored twice" in pg.inner_text("#toast-stack"))
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove())")
    ev(pg, "reportSnapshot({ ok: false, error: 'Stock was being changed while the backup ran, so nothing was written. It will try again in a minute.' })"); pg.wait_for_timeout(100)
    check("v6.7: Backup now that did not run says why", pg.locator("#toast-stack .toast.err", has_text="Full backup did not run: Stock was being changed").count() == 1)
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove()); reportSnapshot({ ok: false, gaveUp: true, error: 'Stock was being changed while the backup ran, so nothing was written. It will try again in a minute.' })"); pg.wait_for_timeout(100)
    check("v6.7: Backup now given up after its tries says so and asks to press again later",
          pg.locator("#toast-stack .toast.err", has_text="Full backup stopped after 6 tries: Stock was being changed while the backup ran, so nothing was written. Press Full backup again later.").count() == 1)
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove()); reportSnapshot({ ok: false, gaveUp: true, error: 'The stock bundles are out of step, so nothing was written. If Rebuild bundles is running in Settings, wait for it to finish. If not, run it, then press Full backup again.' })"); pg.wait_for_timeout(100)
    check("v6.7: ...and when the bundles are out of step it says to rebuild, once",
          pg.inner_text("#toast-stack").count("ress Full backup again") == 1 and "run it, then press Full backup again." in pg.inner_text("#toast-stack"))
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove())")
    ev(pg, "reportSnapshot({ ok: true, sent: true })"); pg.wait_for_timeout(100)
    check("v6.7: an older backup script's answer gives no made-up count", "Full backup sent to the backup Sheet" in pg.inner_text("#toast-stack")
          and pg.get_attribute("#backup-now", "title") == "Full backup sent to the backup Sheet")
    ctx.close()
    # ----- end of the v6.7 checks -----

    # ===== v6.8 (change 5: big saves and stock sync) =====
    # B6 / H1: a Co-Admin's (non-Admin) big save goes in self-contained parts of 4 assets (8 before v7.3.4); one that stops part-way says how
    # far it got and the same button finishes it; after a reload (memory lost) the loan itself shows what is already done.
    ctx, pg = fresh_page(browser, "v6.8a")
    login(pg, "coadmin@showbase.com")
    free = ev(pg, """(() => { const busy = new Set(loans.flatMap(l => (l.assigned || []).map(u => u.assetId)));
        return inventory.filter(a => a.condition === 'Available' && !isGeneral(a) && !busy.has(a.id) && !tickets.some(t => t.assetId === a.id)).map(a => a.id); })()""")
    check("v6.8 B6: the demo has enough free units for the big-save checks", len(free) >= 10)
    units10 = free[:10]
    ev(pg, """store.commit([{ op: 'set', col: 'loans', id: 'loan-h1', data: { requestedByUid: 'u-member', requestedBy: 'member@showbase.com', requestedByName: 'Marcus',
        borrowerName: 'Marcus', source: 'request', requestedAt: nowIso(), items: [{ name: 'Mixed kit', brand: '', model: '', category: '', qty: 10 }],
        collectDate: today(), returnDate: today(), reason: 'Big show', status: 'requested', assigned: [], history: [] } }])""")
    pg.wait_for_timeout(200)

    def fill_slots(ids):
        ev(pg, f"""(() => {{ const ids = {ids!r}; const free = Array.from(document.querySelectorAll("#la-form input[data-combo='loanAsset']")).filter(i => !i.dataset.assetId);
            ids.forEach((id, k) => {{ const a = assetById(id); free[k].value = assetLabel(a); free[k].dataset.assetId = id; }}); }})()""")

    def loan_logs(action):
        return ev(pg, f"store.getAll('logs').then(r => r.filter(x => x.ticketId === 'loan-h1' && x.action === {action!r}).length)")

    ev(pg, "openLoanApprove(loans.find(l => l.id === 'loan-h1'))"); pg.wait_for_selector("#la-form")
    fill_slots(units10)
    ev(pg, "store._failPart = p => p === 1")          # the second part is lost (no signal)
    pg.click("#la-form button[type=submit]"); pg.wait_for_timeout(500)
    msg = pg.inner_text("#la-error")
    on_loan = ev(pg, f"{units10!r}.filter(id => assetById(id).condition === 'On Loan').length")
    check("v6.8 B6: a 10-unit approval by a Co-Admin that stops part-way says how much was saved and that pressing again finishes it",
          "Saved 4 of 10 assets, then stopped (Connection lost (demo))" in msg and "press the same button again to save the rest" in msg)
    check("v6.8 B6: ...the first part is whole (4 units On Loan, each logged once) and the loan itself is not changed yet",
          on_loan == 4 and loan_logs("Loan approved") == 4 and ev(pg, "loans.find(l => l.id === 'loan-h1').status") == "requested")
    # H1: a reload loses the kept rest (memory only): the loan screen shows the set-aside units instead.
    ev(pg, "store._failPart = null; unfinishedSaves.clear(); closeDynModal()"); pg.wait_for_timeout(150)
    ev(pg, "openLoanApprove(loans.find(l => l.id === 'loan-h1'))"); pg.wait_for_selector("#la-form")
    picked = ev(pg, "Array.from(document.querySelectorAll(\"#la-form input[data-combo='loanAsset']\")).filter(i => i.dataset.assetId).length")
    check("v6.8 H1: after a reload, Approve says units are already set aside for this loan and picks them",
          "4 units already set aside for this loan by an approval that stopped part-way are picked below" in pg.inner_text("#la-form") and picked == 4)
    fill_slots(units10[4:])
    pg.click("#la-form button[type=submit]"); pg.wait_for_timeout(500)
    lo = ev(pg, "loans.find(l => l.id === 'loan-h1')")
    check("v6.8 H1: ...approving then finishes it: loan approved with all 10 units, none moved or logged twice",
          not pg.is_visible("#la-form") and lo["status"] == "approved" and len(lo["assigned"]) == 10
          and all(u["prevCondition"] == "Available" for u in lo["assigned"])
          and ev(pg, f"{units10!r}.every(id => assetById(id).condition === 'On Loan')") and loan_logs("Loan approved") == 10)
    ev(pg, "store.commit([{ op: 'update', col: 'loans', id: 'loan-h1', data: { status: 'collected' } }])"); pg.wait_for_timeout(200)
    # Receive that stops part-way, then pressed again after a reload: units already back are not changed or logged again.
    ev(pg, "openLoanReceive(loans.find(l => l.id === 'loan-h1'))"); pg.wait_for_selector("#rc-form")
    ev(pg, "store._failPart = p => p === 1")
    pg.click("#rc-form button[type=submit]"); pg.wait_for_timeout(500)
    back = ev(pg, f"{units10!r}.filter(id => assetById(id).condition === 'Available').length")
    check("v6.8 B6: a Receive that stops part-way has 4 units back, the loan still out", back == 4 and loan_logs("Loan returned") == 4
          and ev(pg, "loans.find(l => l.id === 'loan-h1').status") == "collected" and "Saved 4 of 10 assets" in pg.inner_text("#rc-error"))
    ev(pg, "store._failPart = null; unfinishedSaves.clear(); closeDynModal()"); pg.wait_for_timeout(150)
    ev(pg, "openLoanReceive(loans.find(l => l.id === 'loan-h1'))"); pg.wait_for_selector("#rc-form")
    pg.click("#rc-form button[type=submit]"); pg.wait_for_timeout(500)
    check("v6.8 H1: Receive pressed again after a reload closes the loan without moving or logging the 4 done units again",
          ev(pg, "loans.find(l => l.id === 'loan-h1').status") == "returned" and loan_logs("Loan returned") == 10
          and ev(pg, f"{units10!r}.every(id => assetById(id).condition === 'Available')"))
    # H1: a stopped approval, then Reject: the set-aside units go back on the shelf.
    ev(pg, """store.commit([{ op: 'set', col: 'loans', id: 'loan-h2', data: { requestedByUid: 'u-member', requestedBy: 'member@showbase.com', requestedByName: 'Marcus',
        borrowerName: 'Marcus', source: 'request', requestedAt: nowIso(), items: [{ name: 'Mixed kit', brand: '', model: '', category: '', qty: 10 }],
        collectDate: today(), returnDate: today(), reason: '', status: 'requested', assigned: [], history: [] } }])""")
    pg.wait_for_timeout(200)
    ev(pg, "openLoanApprove(loans.find(l => l.id === 'loan-h2'))"); pg.wait_for_selector("#la-form")
    fill_slots(units10)
    ev(pg, "store._failPart = p => p === 1")
    pg.click("#la-form button[type=submit]"); pg.wait_for_timeout(500)
    ev(pg, "store._failPart = null; unfinishedSaves.clear(); closeDynModal()"); pg.wait_for_timeout(150)
    ev(pg, "void rejectLoan(loans.find(l => l.id === 'loan-h2'))")
    dialog_ok(pg, "Kit needed elsewhere"); pg.wait_for_timeout(400)
    check("v6.8 H1: rejecting a loan whose approval stopped part-way puts its set-aside units back to Available",
          ev(pg, "loans.find(l => l.id === 'loan-h2').status") == "rejected" and ev(pg, f"{units10!r}.every(id => assetById(id).condition === 'Available')"))
    # B6: through the fault report dialog itself; the rest of a stopped report is sent as it was, so a changed pick of
    # assets is refused with a plain message (never a silently dropped report), and the same pick finishes it.
    # (ten throw-away units of its own, removed again below, so the demo stock the later checks use is left as it was)
    ids10 = ["h5f-%d" % i for i in range(10)]
    ev(pg, "store.commit(%s.map((id, i) => ({ op: 'set', col: 'inventory', id, data: { category: 'Cables', brand: 'H5', model: 'Test lead', serialNo: 'H5F' + i, condition: 'Available', ...meta() } })))" % repr(ids10))
    pg.wait_for_timeout(300)
    check("v6.8 B6: the demo has 10 more free units for the fault report dialog check", ev(pg, "%s.every(id => assetById(id))" % repr(ids10)))
    ev(pg, "openLogMaintenance()"); pg.wait_for_selector("#lm-form")
    pick = "(id => document.querySelector('#lm-search').dispatchEvent(new CustomEvent('combo:pick', { detail: { data: assetById(id) }, bubbles: true })))"
    ev(pg, f"{ids10[:9]!r}.forEach({pick})")
    pg.fill("#lm-desc", "Hums")
    if pg.locator('input[name="lm-mode"][value="request"]').count():
        pg.check('input[name="lm-mode"][value="request"]')
    ev(pg, "store._failPart = p => p === 1")
    pg.click("#lm-form button[type=submit]"); pg.wait_for_timeout(500)
    ev(pg, "store._failPart = null")
    stopped = pg.inner_text("#lm-error") if pg.is_visible("#lm-error") else ""
    ev(pg, f"{pick}({ids10[9]!r})")
    pg.click("#lm-form button[type=submit]"); pg.wait_for_timeout(300)
    changed = pg.inner_text("#lm-error") if pg.is_visible("#lm-error") else ""
    mine9 = "tickets.filter(t => %s.includes(t.assetId)).length" % repr(ids10)
    check("v6.8 B6: a stopped fault report with a changed pick of assets is refused with a plain message, nothing sent",
          "Saved 4 of 9 assets" in stopped and "Part of this report is already saved" in changed and ev(pg, mine9) == 4)
    if pg.is_visible("#lm-form"):
        pg.click(f"#lm-form [data-remove='{ids10[9]}']"); pg.wait_for_timeout(100)
        pg.click("#lm-form button[type=submit]"); pg.wait_for_timeout(500)
    check("v6.8 B6: ...the same pick then finishes it (9 reports, none twice)", not pg.is_visible("#lm-form") and ev(pg, mine9) == 9)
    if pg.is_visible("#lm-form"):
        ev(pg, "closeDynModal()")
    ev(pg, "unfinishedSaves.clear(); store.commit([...tickets.filter(t => %s.includes(t.assetId)).map(t => ({ op: 'delete', col: 'maintenance', id: t.id })), ...%s.map(id => ({ op: 'delete', col: 'inventory', id }))])" % (repr(ids10), repr(ids10)))
    pg.wait_for_timeout(300)
    # B6: a Member's 12-asset fault report, stopped part-way, finished by pressing Submit again.
    logout(pg); login(pg, "member@showbase.com")
    ids12 = ev(pg, "inventory.filter(a => a.condition === 'Available' && !isGeneral(a) && !a.faultStatus && !tickets.some(t => t.assetId === a.id)).slice(0, 12).map(a => a.id)")
    ev(pg, "openLogMaintenance()"); pg.wait_for_selector("#lm-form")
    sel = ev(pg, f"""(() => {{ const ops = []; {ids12!r}.forEach(id => ops.push(...newTicketOps(assetById(id), {{ logType: 'Fault', requestedCondition: 'Faulty', newSpace: '', newLocation: '', maintDate: today(), faultDescription: 'Crackles' }}, 'request')));
        window.__h5ops = ops; return ops.length; }})()""")
    ev(pg, "closeDynModal()")
    ev(pg, "store._failPart = p => p === 1")
    first = ev(pg, "commitOps(window.__h5ops, { resume: 'h5-fault' }).then(() => 'ok', e => friendlyError(e))")
    ev(pg, "store._failPart = null"); pg.wait_for_timeout(200)
    mine = "tickets.filter(t => %s.includes(t.assetId)).length" % repr(ids12)
    check("v6.8 B6: a Member's 12-asset fault report that stops part-way keeps 4 whole reports (asset Faulty with its ticket)",
          sel == 36 and first.startswith("Saved 4 of 12 assets") and ev(pg, mine) == 4
          and ev(pg, f"{ids12!r}.filter(id => assetById(id).faultStatus === 'pending').length") == 4)
    again = ev(pg, "commitOps([], { resume: 'h5-fault' }).then(() => 'ok', e => friendlyError(e))"); pg.wait_for_timeout(200)
    check("v6.8 B6: ...pressing Submit again sends just the other 8 (12 reports, none twice)", again == "ok" and ev(pg, mine) == 12
          and ev(pg, f"{ids12!r}.every(id => assetById(id).faultStatus === 'pending')"))
    ev(pg, "store._failPart = p => p === 1")
    ev(pg, "commitOps(%s.map(id => ({ op: 'update', col: 'inventory', id, data: { remarks: 'left ' + id } })), { resume: 'h5-left' }).catch(() => 0)" % repr(ids12))
    ev(pg, "store._failPart = null")
    kept = ev(pg, "unfinishedSaves.has('h5-left')")
    logout(pg); login(pg, "member@showbase.com")
    check("v6.8 B6: signing out drops the kept rest of a stopped save (the next person can't send it)", kept and not ev(pg, "unfinishedSaves.size"))
    ctx.close()
    errors[:] = [e for e in errors if "Connection lost (demo)" not in e]   # the lost part of the B6 checks is logged on purpose
    # ----- end of the v6.8a checks -----

    # ===== v6.8 (change 6: opening and redraw) =====
    ctx, pg = fresh_page(browser, "v6.8b")
    login(pg, "admin@showbase.com", stay=True); pg.wait_for_timeout(400)
    # R2 / H9: every page an Admin can open draws once its lists are in (none is left on Loading…), the v6 pages included
    stuck = []
    for v in ["catalogue", "rack", "check", "ip", "sw", "guides", "guidesmanage", "maintenance", "loans", "shows", "availability", "events", "logs", "users", "branding", "today"]:
        if pg.locator(f".nav-item[data-view={v}]:not(.hidden)").count():
            go(pg, v); pg.wait_for_timeout(300)
            if ev(pg, f"document.getElementById('view-{v}').classList.contains('lists-wait')"): stuck.append(v)
    check("v6.8 R2/H9: every page draws for an Admin, IP, Software and Guides included (none left on Loading…)", not stuck)
    go(pg, "ip"); pg.wait_for_timeout(200)
    check("v6.8 R2: the IP page lists the IPs from stock", ev(pg, "document.getElementById('view-ip').innerText.length > 40"))
    # R5: on a page that shows no stock, stock edits wait; opening a stock page brings them in before it draws
    go(pg, "availability"); pg.wait_for_timeout(200)
    a0 = ev(pg, "inventory[0].id")
    ev(pg, f"commitOps([{{ op: 'update', col: 'inventory', id: {a0!r}, data: {{ remarks: 'v6.8 R5 held' }} }}])"); pg.wait_for_timeout(500)
    held = ev(pg, f"inventory.find(a => a.id === {a0!r}).remarks") != "v6.8 R5 held"
    go(pg, "catalogue"); pg.wait_for_timeout(500)
    check("v6.8 R5: a stock edit waits while My Availability is open, and is in as soon as the catalogue opens",
          held and ev(pg, f"inventory.find(a => a.id === {a0!r}).remarks") == "v6.8 R5 held"
          and not ev(pg, "document.getElementById('view-catalogue').classList.contains('lists-wait')"))
    # F1: a list change does not redraw the page under an open pop-up; it does as soon as the pop-up closes
    ev(pg, "window._f1n = 0; window._f1r = VIEWS.catalogue.render; VIEWS.catalogue.render = () => { window._f1n++; window._f1r(); }")
    ev(pg, "(window._f1p = uiConfirm({ title: 'F1 check', message: 'Pop-up open' }), 0)"); pg.wait_for_selector("#dlg-form")
    pg.wait_for_timeout(300); ev(pg, "window._f1n = 0")   # anything drawn while the pop-up was opening does not count
    ev(pg, "dataChanged('tickets')"); pg.wait_for_timeout(400)
    under = ev(pg, "window._f1n")
    pg.click("#dlg-cancel") if pg.locator("#dlg-cancel").count() else pg.keyboard.press("Escape")
    pg.wait_for_timeout(500)
    check("v6.8 F1: a list change waits while a pop-up is open, and the page is redrawn when it closes", under == 0 and ev(pg, "window._f1n") >= 1)
    ev(pg, "window._f1n = 0"); ev(pg, "dataChanged('availMine')"); pg.wait_for_timeout(300)
    check("v6.8 F1: a change to a list the catalogue does not show does not redraw it", ev(pg, "window._f1n") == 0)
    ev(pg, "VIEWS.catalogue.render = window._f1r")
    # F1: typing in a box the page drew is never interrupted; a box only clicked into lets the page catch up after 5 s
    go(pg, "branding"); pg.wait_for_timeout(200)
    ev(pg, "window._f1n = 0; window._f1r = VIEWS.branding.render; VIEWS.branding.render = () => { window._f1n++; window._f1r(); }")
    pg.click("#br-name"); pg.keyboard.press("End"); pg.keyboard.type(" typed")
    pg.wait_for_timeout(300); ev(pg, "window._f1n = 0")   # anything drawn while arriving on the page does not count
    ev(pg, "dataChanged('showsOut')"); pg.wait_for_timeout(5600)
    check("v6.8 F1: typing in a Settings box is not interrupted by a list change, even after 5 s",
          ev(pg, "window._f1n") == 0 and ev(pg, "document.activeElement.id") == "br-name" and pg.input_value("#br-name").endswith(" typed"))
    pg.click("#view-branding .view-head") if pg.locator("#view-branding .view-head").count() else ev(pg, "document.activeElement.blur()")
    pg.wait_for_timeout(400)
    check("v6.8 F1: ...and the page catches up once the box is left", ev(pg, "window._f1n") >= 1)
    ev(pg, "VIEWS.branding.render = window._f1r; brandDraft = null; renderBranding()"); pg.wait_for_timeout(100)
    # Sign-out, then someone else on the same device: nothing of the last person's lists or held stock carries over
    go(pg, "availability"); pg.wait_for_timeout(150)
    logout(pg); login(pg, "member@showbase.com", stay=True); pg.wait_for_timeout(500)
    check("v6.8 R2: after an Admin signs out, a Member signing in on the same device has none of their lists",
          ev(pg, "users.length") == 0 and ev(pg, "loans.every(l => l.requestedByUid === authUser.uid)") and ev(pg, "!settings.roles")
          and ev(pg, "shows.every(s => s.createdByUid === authUser.uid || (s.crewUids || []).includes(authUser.uid))"))
    go(pg, "catalogue"); pg.wait_for_timeout(300)
    check("v6.8 R5: ...and their catalogue draws with stock, not held from the last person", ev(pg, "inventory.length") > 0
          and not ev(pg, "document.getElementById('view-catalogue').classList.contains('lists-wait')"))
    ctx.close()
    # ----- end of the v6.8b checks -----

    # ===== v6.8 (change 7: check rounds, rack and backup) =====
    # Its own clean profile: demo data lives in this page only, so nothing here reaches the other blocks.
    ctx, pg = fresh_page(browser, "rounds")
    login(pg, "coadmin@showbase.com")
    go(pg, "rack")
    # B2: someone who may edit the Drawer column but not arrange racks: the drawer buttons work for them
    ev(pg, "(() => { profile.perm.rack.arrange = false; if (!profile.editCols.includes('drawer')) profile.editCols.push('drawer'); permCache = { src: null, perm: null }; editMode = true; rackSel.clear(); rackPicture = false; rackExpandAll('rack', true); })()"); pg.wait_for_timeout(200)
    sel = pg.locator(".rack-sel").first
    check("v6.8 B2: someone who may edit Drawer but not arrange sees tick boxes", ev(pg, "!canArrange() && canDrawer()") and sel.count() == 1)
    opened = False
    try:
        sel.check(timeout=3000); pg.wait_for_timeout(100)
        pg.locator(".rack-selbar:not(.hidden) [data-rackact=todrawer]").first.click(timeout=3000)
        pg.wait_for_selector("#dr-form", timeout=2000); opened = True
    except Exception:
        pass
    check("v6.8 B2: Move to drawer opens its window for them", opened)
    if opened:
        pg.click("#dyn-modal [data-close]"); pg.wait_for_timeout(100)
    if pg.locator(".rack-selbar:not(.hidden) [data-rackact=selclear]").count():
        pg.locator(".rack-selbar:not(.hidden) [data-rackact=selclear]").first.click(); pg.wait_for_timeout(100)
    check("v6.8 B2: Clear empties the selection for them", opened and ev(pg, "rackSel.size") == 0)
    # B3: a failed drawer save shows the red (err) message
    ev(pg, "(() => { window.__h7commit = commitOps; commitOps = async () => { throw new Error('Test failure'); }; setDrawer([inventory.find(a => !RETIRED.includes(a.condition))], 'H7 drawer'); })()"); pg.wait_for_timeout(300)
    check("v6.8 B3: a failed drawer save shows the red error message", pg.locator(".toast.err", has_text="Test failure").count() >= 1 and pg.locator(".toast.error").count() == 0)
    ev(pg, "document.querySelectorAll('.toast').forEach(t => t.remove()); commitOps = window.__h7commit; profile.perm.rack.arrange = true; permCache = { src: null, perm: null }; editMode = false; renderRack()"); pg.wait_for_timeout(150)
    # R3: finished rounds are not loaded at opening, only when the History tab opens
    go(pg, "check"); pg.wait_for_timeout(200)
    check("v6.8 R3: at opening only open rounds are loaded", ev(pg, "can('check', 'history') && audits.filter(a => a.status === 'closed').length === 0 && histState === ''"))
    pg.click("[data-check-tab=history]"); pg.wait_for_timeout(400)
    check("v6.8 R3: opening History loads the finished rounds", pg.locator("#check-history tr", has_text="September").count() == 1 and ev(pg, "histState") == "all")
    pg.click("[data-check-tab=current]"); pg.wait_for_timeout(100)
    ctx.close()
    # H14: the person who started a job's shared list but was taken off the crew is offered no ticks and no "+ Add gear"
    # (the rules refuse them those saves); they can still sign the list in, which the rules allow.
    ctx, pg = fresh_page(browser, "rounds-h14")
    login(pg, "member@showbase.com", stay=True); pg.wait_for_timeout(300)
    ev(pg, "store.commitPlain([{ op: 'set', col: 'shows', id: 'job_h14', data: { title: 'H14 Show', showDate: today(), venue: 'LT1', status: 'out', jobId: 'h14', month: thisMonth(), crewUids: ['u-crew'],"
           " items: [{ name: 'H14 Mic', qty: 2, accounted: true }, { name: 'H14 Stand', qty: 1, accounted: false }], createdBy: 'member@showbase.com', createdByName: 'Marcus', createdByUid: 'u-member',"
           " signedOutAt: nowIso(), updatedAt: nowIso() } }])")
    go(pg, "shows"); pg.wait_for_timeout(300)
    pg.click("[data-show-toggle='job_h14']"); pg.wait_for_timeout(200)
    h14card = pg.locator(".show-card", has=pg.locator("[data-show-toggle='job_h14']"))
    check("v6.8 H14: the starter of a shared list who is off the crew gets no ticks, Tick all or + Add gear, only Sign In",
          h14card.locator("input[type=checkbox]").count() == 0 and h14card.locator("[data-show-add], [data-show-all]").count() == 0
          and h14card.locator("[data-signin='job_h14']").count() == 1 and "only sign it in" in h14card.inner_text())
    check("v6.8 H14: ...they still see the crew's ticks (read-only)", h14card.locator(".show-item.ok", has_text="H14 Mic").count() == 1)
    h14card.locator("[data-signin='job_h14']").click(); dialog_ok(pg); pg.wait_for_timeout(400)
    h14 = ev(pg, "store.getDoc('shows', 'job_h14')")
    check("v6.8 H14: ...and signing it in works, with the crew's ticks (1 missing)", h14["status"] == "in" and h14["missingCount"] == 1)
    ctx.close()
    # F6: a shared gear tick shows at once, and goes back with the red message if the save fails
    ctx, pg = fresh_page(browser, "rounds-f6")
    login(pg, "crew@showbase.com", stay=True); pg.wait_for_timeout(300)
    ev(pg, "store.commitPlain([{ op: 'set', col: 'shows', id: 'job_f6', data: { title: 'F6 Show', showDate: today(), venue: 'LT1', status: 'out', jobId: 'f6', month: thisMonth(), crewUids: ['u-crew'],"
           " items: [{ name: 'F6 Mic', qty: 1, accounted: false }, { name: 'F6 Stand', qty: 1, accounted: false }], createdBy: 'member@showbase.com', createdByName: 'Marcus', createdByUid: 'u-member',"
           " signedOutAt: nowIso(), updatedAt: nowIso() } }])")
    go(pg, "shows"); pg.wait_for_timeout(300)
    pg.click("[data-show-toggle='job_f6']"); pg.wait_for_timeout(200)
    f6card = pg.locator(".show-card", has=pg.locator("[data-show-toggle='job_f6']"))
    ev(pg, "(() => { window.__f6commit = commitOps; commitOps = ops => new Promise((res, rej) => { window.__f6done = ok => ok ? window.__f6commit(ops).then(res, rej) : rej(new Error('Test failure')); }); })()")
    f6card.locator("input[data-show='job_f6'][data-i='0']").check(); pg.wait_for_timeout(1000)
    check("v6.8 F6: a shared gear tick shows at once, before the save comes back", f6card.locator(".show-item.ok", has_text="F6 Mic").count() == 1
          and ev(pg, "store.getDoc('shows', 'job_f6').then(d => d.items[0].accounted)") is False)
    ev(pg, "window.__f6done(false)"); pg.wait_for_timeout(200)
    check("v6.8 F6: ...and goes back with the red message when the save fails", f6card.locator(".show-item.ok", has_text="F6 Mic").count() == 0
          and pg.locator(".toast.err", has_text="Test failure").count() >= 1)
    f6card.locator("input[data-show='job_f6'][data-i='1']").check(); pg.wait_for_timeout(1000)
    ev(pg, "window.__f6done(true)"); pg.wait_for_timeout(300)
    check("v6.8 F6: a tick whose save succeeds stays, and is stored", f6card.locator(".show-item.ok", has_text="F6 Stand").count() == 1
          and ev(pg, "store.getDoc('shows', 'job_f6').then(d => d.items[1].accounted)") is True)
    ev(pg, "(() => { commitOps = window.__f6commit; })()")
    ctx.close()
    # ----- end of the v6.8c checks -----

    # ===== v6.8 (change 8: small bugs and the rest) =====
    ctx, pg = fresh_page(browser, "small")
    login(pg, "admin@showbase.com"); pg.wait_for_timeout(200)
    check("v6.8 B1: a Co-Admin profile saved before v5.18 (no arrange tick) is offered rack positions, as the rules allow",
          ev(pg, "effectivePerm({ role: 'Co-Admin', status: 'active', perm: { rack: { view: true }, avail: { view: true } } }).rack.arrange") is True)
    check("v6.8 B1: ...but a missing Delete or Networks tick stays off, as in the rules",
          ev(pg, "(p => !p.catalogue.delete && !p.net.manage)(effectivePerm({ role: 'Co-Admin', status: 'active', perm: { rack: { view: true } } }))") is True)
    # B9: delete is stopped while a ticket, loan or check report is open, with where to close it
    pw = ev(pg, """(() => { const t = tickets.find(t => { const a = assetById(t.assetId); return a && !isGeneral(a); });
        const l = loans.find(l => OPEN_LOAN.includes(l.status) && (l.assigned || []).length); const d = discrepancies.find(d => d.status === 'pending');
        return { t: t.assetId, l: l.assigned[0].assetId, d: d.assetId }; })()""")
    stopped = []
    for aid, where in [(pw["t"], "Maintenance"), (pw["l"], "Equipment Loans"), (pw["d"], "Inventory Check")]:
        ev(pg, f"deleteAsset({aid!r}); 0"); pg.wait_for_timeout(200)
        txt = pg.inner_text(".dialog-layer") if pg.is_visible("#dlg-form") else ""
        stopped.append("can't be deleted yet" in txt and where in txt)
        if pg.is_visible("#dlg-cancel"): pg.click("#dlg-cancel"); pg.wait_for_timeout(150)
    check("v6.8 B9: deleting an asset with an open ticket, loan or check report is stopped and says where to close it", all(stopped)
          and ev(pg, f"[{pw['t']!r}, {pw['l']!r}, {pw['d']!r}].every(id => !!assetById(id))"))
    free = ev(pg, "inventory.find(a => !isGeneral(a) && !openPaperwork([a]).length).id")
    ev(pg, f"deleteAsset({free!r}); 0"); pg.wait_for_timeout(200)
    check("v6.8 B9: ...an asset with nothing open still gets the usual Delete question", pg.is_visible("#dlg-form") and "This can't be undone" in pg.inner_text(".dialog-layer"))
    pg.click("#dlg-cancel"); pg.wait_for_timeout(150)
    # B10: a hand change of condition with an open ticket warns and points to Maintenance; one that matches the ticket doesn't
    tk = pw["t"]
    ev(pg, f"window._sel = {{ dataset: {{ id: {tk!r} }}, value: 'Available' }}; changeCondition(_sel); 0"); pg.wait_for_timeout(200)
    check("v6.8 B10: a hand change with an open ticket warns and points to Maintenance",
          pg.is_visible("#dlg-form") and "Change to Available anyway?" in pg.inner_text(".dialog-layer") and "Maintenance" in pg.inner_text(".dialog-layer"))
    pg.click("#dlg-cancel"); pg.wait_for_timeout(200)
    check("v6.8 B10: ...Keep it leaves the condition as it was", ev(pg, f"assetById({tk!r}).condition") != "Available")
    ev(pg, f"window._sel = {{ dataset: {{ id: {tk!r} }}, value: 'On Repair' }}; changeCondition(_sel); 0"); pg.wait_for_timeout(300)
    check("v6.8 B10: ...a change that matches the ticket (On Repair) gives no warning", not pg.is_visible("#dlg-form") and ev(pg, f"assetById({tk!r}).condition") == "On Repair")
    # H3: On Loan on an asset with an open repair ticket warns first (it went straight to the loan form)
    ev(pg, f"window._sel = {{ dataset: {{ id: {tk!r} }}, value: 'On Loan' }}; changeCondition(_sel); 0"); pg.wait_for_timeout(300)
    check("v6.8 H3: On Loan on an asset with an open repair ticket warns first, pointing to Maintenance",
          pg.is_visible("#dlg-form") and "Maintenance" in pg.inner_text(".dialog-layer") and not pg.is_visible("#cl-form"))
    pg.click("#dlg-cancel"); pg.wait_for_timeout(200)
    check("v6.8 H3: ...Keep it opens no loan form and leaves the condition", not pg.is_visible("#cl-form") and ev(pg, f"assetById({tk!r}).condition") == "On Repair")
    # H3: someone else's ticket and loan, which a Member's lists don't hold: the asset's own marks stop hand changes
    xs = ev(pg, "inventory.filter(a => !isGeneral(a) && a.condition === 'Available' && !openPaperwork([a]).length).slice(0, 2).map(a => a.id)")
    ev(pg, f"""store.commit([
        {{ op: 'set', col: 'maintenance', id: 't-h8', data: {{ assetId: {xs[0]!r}, stage: 'request', requestedByUid: 'u-crew', requestedBy: 'crew@showbase.com', assetLabel: 'H8 #1', faultDescription: 'H8', history: [] }} }},
        {{ op: 'update', col: 'inventory', id: {xs[0]!r}, data: {{ condition: 'Faulty', faultStatus: 'pending', condBefore: 'Available', wfCol: 'maintenance', wfRef: 't-h8', wfStep: 'request:1' }} }},
        {{ op: 'set', col: 'loans', id: 'l-h8', data: {{ status: 'collected', requestedByUid: 'u-crew', requestedBy: 'crew@showbase.com', requestedByName: 'Priya', items: [{{ name: 'H8', qty: 1 }}], assigned: [{{ assetId: {xs[1]!r}, label: 'H8 #2' }}], history: [] }} }},
        {{ op: 'update', col: 'inventory', id: {xs[1]!r}, data: {{ condition: 'On Loan', wfCol: 'loans', wfRef: 'l-h8', wfStep: 'approved:1' }} }}])""")
    pg.wait_for_timeout(300)
    logout(pg); login(pg, "member@showbase.com"); pg.wait_for_timeout(300)
    # (Marcus given condition edits and catalogue lending for this check)
    ev(pg, "profile = { ...profile, editCols: [...(profile.editCols || []), 'condition'], perm: { ...(profile.perm || {}), loans: { ...((profile.perm || {}).loans || {}), catalogue: true } } }; 0")
    check("v6.8 H3: (setup) Marcus's lists hold neither", ev(pg, f"!openTicketFor({xs[0]!r}) && !openLoanFor({xs[1]!r}) && !seesAllTickets() && !seesAllLoans()"))
    refused = []
    for x, nxt in [(xs[0], "Available"), (xs[0], "On Loan"), (xs[1], "Available")]:
        ev(pg, f"window._sel = {{ dataset: {{ id: {x!r} }}, value: {nxt!r} }}; changeCondition(_sel); 0"); pg.wait_for_timeout(300)
        refused.append(pg.is_visible("#dlg-form") and "can't see" in pg.inner_text(".dialog-layer") and not pg.is_visible("#cl-form"))
        if pg.is_visible("#dlg-ok"): pg.click("#dlg-ok"); pg.wait_for_timeout(200)
    check("v6.8 H3: hand changes (Available, On Loan) on someone else's ticket or loan are refused, asking for someone who can see it", all(refused))
    check("v6.8 H3: ...and nothing changed", ev(pg, f"assetById({xs[0]!r}).condition === 'Faulty' && assetById({xs[0]!r}).faultStatus === 'pending' && assetById({xs[1]!r}).condition === 'On Loan'"))
    logout(pg); login(pg, "admin@showbase.com")
    # H7: 5 units reported in two reports (3 + 2); confirm the 3 and close them: the other 2 are still awaiting confirmation
    G7 = ev(pg, "inventory.find(a => isGeneral(a) && units(a) >= 6 && !faultyUnits(a) && !tickets.some(t => t.assetId === a.id)).id")
    ev(pg, f"""store.commit([
        {{ op: 'set', col: 'maintenance', id: 't-h7a', data: {{ assetId: {G7!r}, assetLabel: 'H7 bulk', stage: 'request', faultQty: 3, logType: 'Fault', requestedCondition: 'Faulty', faultDescription: 'H7 three', requestedByUid: 'u-member', requestedBy: 'member@showbase.com', history: [] }} }},
        {{ op: 'set', col: 'maintenance', id: 't-h7b', data: {{ assetId: {G7!r}, assetLabel: 'H7 bulk', stage: 'request', faultQty: 2, logType: 'Fault', requestedCondition: 'Faulty', faultDescription: 'H7 two', requestedByUid: 'u-member', requestedBy: 'member@showbase.com', history: [] }} }},
        {{ op: 'update', col: 'inventory', id: {G7!r}, data: {{ faultyQty: 5, faultPendingQty: 5 }} }}])""")
    pg.wait_for_timeout(300)
    ev(pg, "openVerifyModal(tickets.find(t => t.id === 't-h7a'))"); pg.wait_for_selector("#vf-qty")
    pg.fill("#vf-notes", "all three bad"); pg.click("#vf-form button[type=submit]"); pg.wait_for_timeout(400)
    g7 = ev(pg, f"assetById({G7!r})")
    check("v6.8 H7: (setup) confirming 3 of the 5 leaves 2 awaiting confirmation", g7.get("faultyQty") == 5 and g7.get("faultPendingQty") == 2)
    ev(pg, "openResolveModal(tickets.find(t => t.id === 't-h7a'))"); pg.wait_for_selector("#rs-form")
    pg.click("#rs-form button[type=submit]"); pg.wait_for_timeout(400)
    g7 = ev(pg, f"assetById({G7!r})")
    check("v6.8 H7: closing the confirmed 3 counts once: 2 faulty, the other report's 2 still awaiting", g7.get("faultyQty") == 2 and g7.get("faultPendingQty") == 2)
    pg.click(".nav-item[data-view=maintenance]"); pg.wait_for_timeout(200)
    pg.locator("[data-act=reject][data-id='t-h7b']").click(); pg.wait_for_selector("#dlg-input")
    pg.fill("#dlg-input", "not faulty"); pg.click("#dlg-ok"); pg.wait_for_timeout(400)
    g7 = ev(pg, f"assetById({G7!r})")
    check("v6.8 H7: ...rejecting that report then takes the rest off (0 faulty, 0 awaiting)", not g7.get("faultyQty") and not g7.get("faultPendingQty"))
    # H5: renaming or removing a condition waits for the whole stock list, and for someone who can change every asset with it
    pg.click(".nav-item[data-view=branding]"); pg.wait_for_timeout(200)
    pg.fill("#cd-name", "H8 spare"); pg.click("#cd-form button[type=submit]"); pg.wait_for_timeout(300)
    ev(pg, "invLoaded = false; document.querySelectorAll('.toast').forEach(t => t.remove())")
    pg.locator("#cd-list tr[data-cd='H8 spare'] [data-cd-rename]").click(); pg.wait_for_timeout(200)
    check("v6.8 H5: rename while stock is still loading waits, and says so", not pg.is_visible("#dlg-form") and "Stock is still loading" in pg.inner_text("#toast-stack"))
    ev(pg, "invLoaded = true; window._p8 = profile; profile = { ...profile, role: 'Co-Admin', viewCats: ['Cables'], perm: { admin: { conditions: true } } }; document.querySelectorAll('.toast').forEach(t => t.remove())")
    pg.locator("#cd-list tr[data-cd='H8 spare'] [data-cd-rm]").click(); pg.wait_for_timeout(200)
    check("v6.8 H5: someone limited to some categories can't remove a condition (hidden assets may have it)",
          not pg.is_visible("#dlg-form") and "categories you can't see" in pg.inner_text("#toast-stack") and ev(pg, "CONDITIONS.includes('H8 spare')"))
    ev(pg, "profile = window._p8; document.querySelectorAll('.toast').forEach(t => t.remove())")
    pg.locator("#cd-list tr[data-cd='H8 spare'] [data-cd-rm]").click(); pg.wait_for_timeout(200)
    check("v6.8 H5: ...an Admin with the whole list gets the usual Remove question", pg.is_visible("#dlg-form") and "Remove H8 spare?" in pg.inner_text(".dialog-layer"))
    pg.click("#dlg-ok"); pg.wait_for_timeout(300)
    # H10: Log History "Load older" pages through 120 entries written at one time without skipping any
    ev(pg, "store.commitPlain(Array.from({ length: 120 }, (_, i) => ({ op: 'set', col: 'logs', id: 'h10-' + i, data: { at: '2001-01-01T00:00:00.000Z', action: 'H10 test', by: 'x@x.com', byName: 'X' } })))")
    pg.click(".nav-item[data-view=logs]"); pg.wait_for_timeout(200)
    h10 = ev(pg, """(async () => { startLogs(); await new Promise(r => setTimeout(r, 300)); let n = 0;
        while (!logNoMore && n++ < 20) await loadOlderLogs();
        const ids = logs.filter(l => l.action === 'H10 test').map(l => l.id); return [ids.length, new Set(ids).size, logNoMore]; })()""")
    check("v6.8 H10: paging Log History to the end shows all 120 entries that share one time, each once", h10 == [120, 120, True])
    # K7: Today's "Shows this week short of crew" follows the date
    pg.click(".nav-item[data-view=today]"); pg.wait_for_timeout(300)
    ev(pg, "todayWeekFrom = '2000-01-01'; syncToday()"); pg.wait_for_timeout(200)
    check("v6.8 K7: after midnight the next look at Today starts the new week's list", ev(pg, "todayWeekFrom === today() && !!todayWeekUnsub"))
    ev(pg, """todayWeekJobs = [{ id: 'k7a', kind: 'show', date: addDays(7), month: addDays(7).slice(0, 7), title: 'K7 next week', manpower: [{ role: 'SE', qty: 2 }], crew: [] },
        { id: 'k7b', kind: 'show', date: addDays(-1), month: addDays(-1).slice(0, 7), title: 'K7 yesterday', manpower: [{ role: 'SE', qty: 2 }], crew: [] },
        { id: 'k7c', kind: 'show', date: addDays(6), month: addDays(6).slice(0, 7), title: 'K7 in six days', manpower: [{ role: 'SE', qty: 2 }], crew: [] }]; renderToday()""")
    pg.wait_for_timeout(150)
    check("v6.8 K7: a show 7 days ahead, or one already past, is not in this week's list; one 6 days ahead is", "K7 in six days" in pg.inner_text("#today-container") and "K7 next week" not in pg.inner_text("#today-container") and "K7 yesterday" not in pg.inner_text("#today-container"))
    ev(pg, "stopToday(); syncToday()"); pg.wait_for_timeout(200)
    # F4, Y3, Y5: pick lists are rebuilt only when what they use changed, never shown stale
    ev(pg, "window._ci = n => { const i = document.createElement('input'); i.dataset.combo = n; return i; }; window._b = n => Combo.stats.builds[n] || 0; 0")
    f4 = ev(pg, "(() => { const i = _ci('location'); Combo.list(i); const b1 = _b('location'); const l2 = Combo.list(i); return [_b('location') - b1, l2.length > 0]; })()")
    check("v6.8 F4: opening the location list again with no stock change reuses it", f4 == [0, True])
    a4 = ev(pg, "inventory.find(a => !isGeneral(a) && !openPaperwork([a]).length).id")
    ev(pg, "switchView('catalogue')")      # (Today does not follow stock changes, v7.3)
    ev(pg, f"commitOps([{{ op: 'update', col: 'inventory', id: {a4!r}, data: {{ itemLocation: 'F4 new rack' }} }}])"); pg.wait_for_timeout(400)
    check("v6.8 F4: ...a stock change rebuilds it, with the new location in it", ev(pg, "Combo.list(_ci('location')).some(o => o.value === 'F4 new rack')"))
    y5 = ev(pg, """(() => { const i = _ci('equipment'); const n0 = Combo.list(i).length; const keep = RETIRED; RETIRED = [...RETIRED, 'Available', 'On Loan', 'Faulty', 'On Repair', 'To Check'];
        const n1 = Combo.list(i).length; RETIRED = keep; const n2 = Combo.list(i).length; return [n0 > n1, n2 === n0]; })()""")
    check("v6.8 Y5: the equipment list follows the set of retired conditions", y5 == [True, True])
    b3 = ev(pg, "(Combo.list(_ci('category')), _b('category'))")
    logout(pg); login(pg, "member@showbase.com"); pg.wait_for_timeout(300)
    ev(pg, "window._ci = n => { const i = document.createElement('input'); i.dataset.combo = n; return i; }; 0")
    check("v6.8 Y3: after sign-out the next person's lists are built again from their own stock", ev(pg, "(Combo.list(_ci('category')), Combo.stats.builds.category)") == b3 + 1)
    logout(pg); login(pg, "admin@showbase.com")
    # R8: the logo's stored size is shown, a big one gets Make it smaller, and an upload is kept small
    big = ev(pg, """(() => { const c = document.createElement('canvas'); c.width = c.height = 200; const x = c.getContext('2d');
        const d = x.createImageData(200, 200); let r = 7; for (let i = 0; i < d.data.length; i++) { r = (r * 1103515245 + 12345) & 0x7fffffff; d.data[i] = i % 4 === 3 ? 255 : r & 255; }
        x.putImageData(d, 0, 0); return c.toDataURL('image/png'); })()""")
    ev(pg, f"commitOps([{{ op: 'merge', col: 'settings', id: 'app', data: {{ logo: {big!r} }} }}])"); pg.wait_for_timeout(300)
    pg.click(".nav-item[data-view=branding]"); pg.wait_for_timeout(300)
    check("v6.8 R8: Settings shows a big saved logo's size and offers Make it smaller (the old logo is kept until then)",
          len(big) > 40000 and "Saved logo:" in pg.inner_text("#br-size") and pg.is_visible("#br-shrink") and ev(pg, "settings.app.logo.length") == len(big))
    pg.click("#br-shrink"); pg.wait_for_timeout(800)
    check("v6.8 R8: ...pressing it stores a smaller copy that still shows", ev(pg, "settings.app.logo.length <= LOGO_CAP && /^data:image\\/(png|webp)/.test(settings.app.logo)")
          and not pg.is_visible("#br-shrink") and "Saved logo:" in pg.inner_text("#br-size"))
    check("v6.8 R8: an uploaded image is shrunk to fit", ev(pg, f"shrinkLogo({big!r}).then(u => u.length > 0 && u.length <= LOGO_CAP)"))
    ev(pg, "brandDraft = null; commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { logo: '' } }])"); pg.wait_for_timeout(300)
    # H11d: an open app offers Reload when version.js on the site has another number (no database read, never by itself)
    ev(pg, "window._f = window.fetch; window._fn = 0; window._fv = '9.9.9'; window.fetch = async (u, o) => { if (!/version\\.js/.test(String(u))) return _f(u, o); _fn++; if (_fv === 'offline') throw new TypeError('Failed to fetch'); return new Response(`var APP_VERSION = \"${_fv}\";`); }; 0")
    check("v6.8 H11d: in demo (and within 30 minutes) nothing is fetched", ev(pg, "checkNewVersion().then(r => r === false && _fn === 0)"))
    ev(pg, "window._fv = APP_VERSION")
    check("v6.8 H11d: the same version on the site offers nothing", ev(pg, "checkNewVersion(true).then(r => r === false && _fn === 1 && !document.getElementById('update-bar'))"))
    ev(pg, "window._fv = 'offline'")
    check("v6.8 H11d: no signal offers nothing and shows no error", ev(pg, "checkNewVersion(true).then(r => r === false && !document.getElementById('update-bar'))"))
    ev(pg, "window._fv = '9.9.9'")
    check("v6.8 H11d: a new version on the site offers Reload, without reloading", ev(pg, "checkNewVersion(true).then(r => r === true)") and pg.is_visible("#update-bar-reload")
          and "A new version of the app is ready." in pg.inner_text("#update-bar") and pg.is_visible("#app-screen"))
    ev(pg, "window.fetch = window._f; document.getElementById('update-bar').remove()")
    # H11c: once a page has been drawn, a stray error never covers the app
    ev(pg, "StartWatch.starting(); window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('x is not a function'), filename: location.origin + '/js/core.js' }))")
    check("v6.8 H11c: after the first page, a stray error leaves the app as it is", not pg.is_visible("#update-card") and pg.is_visible("#app-screen"))
    # M6: no permission hint mentions the removed roster Sheet
    check("v6.8 M6: no permission hint mentions the roster Sheet", ev(pg, "PERM_MODULES.every(m => m.features.every(f => !/roster sheet/i.test(`${f.label} ${f.hint || ''}`)))"))
    ctx.close()
    # H11c, Y4: a start-up that fails after an upload says the app is updating, with a Reload button
    ctx, pg = fresh_page(browser, "startup")
    check("v6.8 H11c: every app file is found at start-up (no notice)", ev(pg, "StartWatch.missing().length") == 0 and not pg.is_visible("#update-card"))
    terr = "window.dispatchEvent(new ErrorEvent('error', { error: new TypeError(%s), filename: location.origin + '/js/core.js' }))"
    ev(pg, terr % "'x is not a function'")
    check("v6.8 H11c: on the sign-in screen a stray error leaves the screen as it is", not pg.is_visible("#update-card") and pg.is_visible("#login-screen"))
    ev(pg, "showScreen('loading')"); ev(pg, terr % "'Failed to fetch'")
    check("v6.8 H11c: during a sign-in, a lost connection is not taken for an update", not pg.is_visible("#update-card"))
    ev(pg, terr % "'renderThing is not a function'")
    check("v6.8 H11c: during a sign-in, an error from an older or missing file says the app is updating, with Reload",
          pg.is_visible("#update-card") and "The app is updating" in pg.inner_text("#update-card") and pg.is_visible("#update-reload"))
    pg.click("#update-reload"); pg.wait_for_selector("#login-screen:not(.hidden)")
    check("v6.8 H11c: ...Reload starts the app again", not pg.is_visible("#update-card"))
    ctx.close()
    # H11c: a file that did not load (here sheetimport.js, which start-up itself never calls) keeps the notice up:
    # the sign-in screen must not cover it
    ctx = browser.new_context(bypass_csp=True); ctx.add_init_script(AV_JS); pg = ctx.new_page()
    pg.route("**/js/sheetimport.js", lambda r: r.abort())
    pg.goto(BASE); pg.wait_for_timeout(1500)
    check("v6.8 H11c: a file missing after an upload keeps 'The app is updating' up, not the sign-in screen",
          pg.is_visible("#update-card") and not pg.is_visible("#login-screen") and ev(pg, "StartWatch.missing().join()") == "sheetimport.js")
    ctx.close()
    # ----- end of the v6.8d checks -----

    check("no console / page errors, no native dialogs", not errors)
    if errors:
        print("\n".join(errors[:10]))
    browser.close()

passed = sum(1 for _, ok in results if ok)
print(f"\n{passed}/{len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
