"""End-to-end browser test of v4.1 in offline demo mode (?demo).
Run:  npm run serve   (or: python3 -m http.server 8765 --directory public)
      python3 tests/e2e_demo.py [url] [screenshot-dir]
"""
import datetime, json, os, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
results, errors = [], []


def sg_today():
    # The app's "today" is Singapore's date (UTC+8 all year), whatever zone this machine runs in.
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=8)).date()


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
    page = browser.new_page(viewport={"width": 1440, "height": 950}, accept_downloads=True, color_scheme="dark")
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
    page.wait_for_timeout(150)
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
    # Stage 2 (R3): finished rounds load when History is first opened, so wait for them.
    try: page.wait_for_selector("#check-history tr:has-text('Test count')", timeout=3000)
    except Exception: pass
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
    start = (sg_today() - datetime.timedelta(days=20)).isoformat()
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
    page.fill("#dlg-input", "bad id!"); page.click("#dlg-ok"); page.wait_for_timeout(80)
    check("Casual ID edit validates", page.is_visible("#dlg-err"))
    page.fill("#dlg-input", "c 20999"); page.click("#dlg-ok"); page.wait_for_timeout(150)
    check("admin edits Casual ID (normalised)", ev(page, "users.find(u => u.id === 'u-crew').casualId") == "C20999")
    page.fill("#acc-search", "")
    check("editor lists templates and people", page.locator("[data-acc-pick='tpl:Member']").count() == 1 and page.locator("[data-acc-pick='u-member']").count() == 1)
    page.fill("#acc-search", "marcus")
    check("people search narrows the list", page.locator(".acc-item:not(.tpl)").count() == 1)
    page.click("[data-acc-pick='u-member']")
    check("picking a person opens their access", "Marcus" in page.inner_text("#acc-pane h3") and page.locator(".acc-mod").count() == 10)
    check("Calendar box is in the editor", "Calendar" in page.inner_text("[data-acc-mod=events]"))
    page.uncheck("[data-acc-f='events.view']"); page.click("#acc-save"); page.wait_for_timeout(300)
    check("admin can hide the Calendar tab from a member", ev(page, "effectivePerm(users.find(u => u.id === 'u-member')).events.view") is False)
    page.check("[data-acc-f='events.view']"); page.click("#acc-save"); page.wait_for_timeout(300)
    page.locator("[data-acc-f='maintenance.viewAll']").check()
    page.locator("[data-acc-f='rack.view']").uncheck()
    check("ticks are a draft until Save", ev(page, "effectivePerm(users.find(u => u.id === 'u-member')).maintenance.viewAll") is False
          and "2 unsaved changes" in page.inner_text("#acc-state"))
    check("Member can't be given everyone's shows", page.locator("[data-acc-f='shows.viewAll']").is_disabled())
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
    page.locator("#sh-form").evaluate("f => f.requestSubmit()"); page.wait_for_timeout(100)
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
    page.click("[data-av-month='1']")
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
    check("grid cell shows the show", page.locator(f".av-gc[data-av-book='u-member'][data-day='{bday}']").inner_text().strip() == "GA")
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
    page.fill("#dm-title", "Maintenance call"); page.fill("#dm-start", "10am"); page.fill("#dm-end", "12pm"); page.fill("#dm-role", "ST")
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
    page.fill("#av-search", "C20533"); page.wait_for_timeout(100)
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
    check("Calendar has its own row in People & access", ev(page, "PERM_MODULES.some(m => m.key === 'events' && m.features.length === 2)")
          and ev(page, "can('events','viewAll') && tabOn('events')"))
    check("old profiles without a Calendar row keep the tab", ev(page, "effectivePerm({ role: 'Member', perm: { avail: { view: true, edit: true } } }).events.view === true && effectivePerm({ role: 'Member', perm: { avail: { view: true } } }).events.viewAll === false"))
    check("different venues get different colours", len(set(ev(page, "settings.venues.list.map(v => venueColor(v))"))) == 6)
    go(page, "availability")
    ev(page, "availTab = 'shows'; availMonth = (() => { const d = new Date(); d.setDate(d.getDate() + 9); return d.toLocaleDateString('en-CA').slice(0, 7); })(); renderAvailability()"); page.wait_for_timeout(400)
    check("same venue colour on the Shows & manpower list", page.locator(".job-group", has_text="Welcome Concert").evaluate("e => e.style.getPropertyValue('--vc')") == chip_vc)
    # Reminders: who hasn't filled next month, Remind now (selected), remind again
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
        page.wait_for_selector("#app-screen:not(.hidden)"); page.wait_for_timeout(300)
    stats = lambda: ev(page, "({...Bundles.stats})")
    meta = lambda: ev(page, "store.getDoc('invMeta', 'changes')")
    page.wait_for_timeout(300)
    check("bundles: inventory is loaded from bundles, not per asset", ev(page, "Bundles.stats.built && !bundlesLegacy"))
    check("bundles: restricted person only gets their categories' bundles",
          ev(page, "Array.from(new Set(inventory.map(a => a.category))).sort()") == ["Wired Mics", "Wireless Mics"])
    s0 = stats(); logout(page); crew_login(); s1 = stats()
    check("bundles: signing in again uses this browser's copy (no downloads, 1 read)",
          s1["bundleDownloads"] == s0["bundleDownloads"] and s1["reads"] - s0["reads"] == 1 and s1["fromCache"] > s0["fromCache"])
    mic = ev(page, "inventory.find(a => a.category === 'Wired Mics').id")
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    seq0 = meta()["seq"]
    check("bundles: an edit saves", ev(page, f"updateAsset('{mic}', {{ remarks: 'Bundle test' }}, 'test')") is True)
    page.wait_for_timeout(200)
    m1 = meta(); bid = ev(page, f"Bundles.index.get('{mic}')")
    check("bundles: the edit bumps the recent-changes record by one", m1["seq"] == seq0 + 1 and m1["recent"][-1]["id"] == mic and m1["recent"][-1]["b"] == bid)
    check("bundles: the asset's bundle entry matches the asset", ev(page, f"store.getDoc('invBundles', '{bid}').then(b => b.items['{mic}'].remarks)") == "Bundle test"
          and ev(page, f"store.getDoc('inventory', '{mic}').then(a => a.remarks)") == "Bundle test")
    check("bundles: the editor's own list updates live", asset(page, ev(page, f"inventory.find(a => a.id === '{mic}').internalAssetNo"), "remarks") == "Bundle test")
    logout(page); s2 = stats(); crew_login(); s3 = stats()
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
    am = ev(page, "availMonth")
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
    page.click("#dlg-ok"); page.wait_for_timeout(200)     # stage 3 (B10): leaving Faulty with the ticket still open warns first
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
    n_before = ev(page, "inventory.length")
    page.click("#import-go"); page.wait_for_timeout(500)
    err = page.inner_text("#import-error")
    # B9 (v5.20): Replace all won't delete assets that still have an open loan, ticket or check report; it says which and where to close them
    check("B9: Replace all stops while assets still have open paperwork, and says where to close it", "Nothing was imported" in err and "Equipment Loans" in err
          and ev(page, "inventory.length") == n_before and not page.is_visible("#dlg-form"))
    # with that paperwork closed (here: removed directly), Replace all goes ahead
    ev(page, "store.commitPlain([...loans.filter(l => OPEN_LOAN.includes(l.status)).map(l => ({ op: 'delete', col: 'loans', id: l.id })), ...tickets.map(t => ({ op: 'delete', col: 'maintenance', id: t.id })), ...discrepancies.filter(d => d.status === 'pending').map(d => ({ op: 'delete', col: 'discrepancies', id: d.id }))])")
    page.wait_for_timeout(400)
    page.click("#import-go"); dialog_ok(page); page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(300)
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
          and "The%20Arc" in (page.locator(".today-card a[href*='google.com/maps']").first.get_attribute("href") or "")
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
    # Stage 2 (R2): a Co-Admin's Today doesn't load the reminders list, so count them in the store.
    sent = f"store.getAll('reminders', {{}}).then(rs => rs.filter(r => r.month === '{nm}').length)"
    before = ev(page, sent)
    page.click("[data-today-remind]"); page.wait_for_timeout(300)
    check("v5.3: Remind from Today sends next month's reminder", ev(page, sent) == before + 1)
    logout(page); login(page, "crew@showbase.com", stay=True); page.wait_for_timeout(400)
    check("v5.3: a maintenance call shows as the next booking", "maintenance call" in page.locator(".today-card .u-sub").first.inner_text())
    check("v5.3: teammate sees the shared list they didn't create", ev(page, "shows.some(s => s.id === 'job_job-1')") and not ev(page, "shows.some(s => s.id === 'show-1')"))
    go(page, "shows"); page.click("[data-show-toggle='job_job-1']"); page.wait_for_timeout(150)
    page.locator("[data-show='job_job-1'][data-i='0']").check(); page.wait_for_timeout(300)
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
    page.fill("#sd-date", (sg_today() + datetime.timedelta(days=4)).isoformat()); page.click("#sd-form button[type=submit]"); page.wait_for_timeout(300)
    l5 = ev(page, "loans.find(l => l.id === 'loan-5')")
    check("loan TBC: Set return date saves and logs it", l5["returnTbc"] is False and l5["returnDate"] == (sg_today() + datetime.timedelta(days=4)).isoformat()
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
    page.fill("#dlg-input", ""); page.click("#dlg-ok"); page.wait_for_timeout(150)
    check("full-time: Admin can clear a Casual ID", ev(page, "users.find(u => u.id === 'u-coadmin').casualId") == "" and "Full-time" in page.inner_text("#access-editor"))

    # ================= v5.4: Co-Admin tools, 20 colours, repeat shows, auto sign-out =================
    check("v5.4: 20 condition colours", ev(page, "Object.keys(COND_COLORS).length") == 20)
    go(page, "users")
    page.click("[data-acc-pick='u-member']")
    check("v5.4: a Member can't get the Admin tools", page.locator("[data-acc-f='admin.conditions']").is_disabled() and page.locator("[data-acc-f='admin.resetPw']").is_disabled())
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
    page.select_option("#rp-mode", "pick"); page.fill("#rp-date", (sg_today() + datetime.timedelta(days=5)).isoformat()); page.click("#rp-add")
    page.fill("#rp-date", (sg_today() + datetime.timedelta(days=6)).isoformat()); page.click("#rp-add"); page.wait_for_timeout(80)
    page.click("#rp-go"); page.wait_for_timeout(400)
    check("v5.4: repeat on picked dates", len(jazz()) == 6)
    # recall: a new show named like a past one fills in its details
    ev(page, f"openJobEditor(null, {{ kind: 'show', date: '{(sg_today() + datetime.timedelta(days=20)).isoformat()}' }})"); page.wait_for_selector("#je-form")
    combo_pick(page, "#je-title", "Welcome", "Welcome Concert 2026")
    check("v5.4: picking a past show fills its times, venue and manpower", "LT1" in page.inner_text("#je-venue-chips") and page.input_value("#je-start") != ""
          and page.locator("#je-mp [data-mp-role]").count() == 3)
    page.fill("#je-date", (sg_today() + datetime.timedelta(days=21)).isoformat()); page.fill("#je-start", "0900"); page.fill("#je-notes", "Changed note")
    page.click("#je-venue-chips [data-vp-rm='0']"); page.fill("#je-venue", "Studio 4"); page.press("#je-venue", "Tab"); page.fill("#je-title", "Welcome Concert 2026 (Day 2)")
    check("v5.4: everything recalled can be changed", "Studio 4" in page.inner_text("#je-venue-chips") and "LT1" not in page.inner_text("#je-venue-chips")
          and page.input_value("#je-notes") == "Changed note" and page.locator("#je-mp [data-mp-role]").first.is_enabled())
    page.click("#dyn-modal [data-close]"); page.wait_for_timeout(100)
    # several venues on one show
    check("v5.4: venues combine (list, range, mixed, other names)", ev(page, "[fmtVenues(['Studio 1','Studio 2','Studio 5']), fmtVenues(['Studio 3','Studio 1','Studio 2']), fmtVenues(['Studio 5','Studio 1','Studio 3','Studio 2']), fmtVenues(['Studio 2','Gallery 3','Studio 1']), fmtVenues(['Main Hall','Studio 1'])].join('|')")
          == "Studio 1, 2, 5|Studio 1-3|Studio 1-3, 5|Studio 1, 2, Gallery 3|Main Hall, Studio 1")
    check("v5.4: combined venue keeps the first studio's colour", ev(page, "venueColor('Studio 1-3, 5') === venueColor('Studio 1') && venueColor('Studio 1, 2, 5') === venueColor('Studio 1')"))
    ev(page, f"openJobEditor(null, {{ kind: 'show', date: '{(sg_today() + datetime.timedelta(days=22)).isoformat()}' }})"); page.wait_for_selector("#je-form")
    page.fill("#je-title", "Studio Workshop"); page.fill("#je-start", "1000"); page.fill("#je-end", "1200")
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
        check(f"v5.6 {label}: search box stays visible below it", r["fTop"] >= top and r["fBot"] < r["vh"] / 2)
        for v in ("rack", "check", "shows", "logs", "maintenance", "availability", "events"):
            ev(page, f"switchView('{v}')"); page.wait_for_timeout(250); ev(page, spacer)
            ev(page, "setScrollY(500)"); page.wait_for_timeout(200)
            tp = ev(page, "(() => { const e = document.querySelector('.view:not(.hidden) .stick'); return e ? e.getBoundingClientRect().top : null; })()")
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
    sideways = ev(page, "[...document.querySelectorAll('#inventory-container .table-scroll')].some(t => t.scrollWidth > t.clientWidth + 2)")
    check("v5.7 phone: asset / serial numbers aren't cut off, the table scrolls sideways", cut == 0 and sideways)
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
    check("v5.13: can't report more units than are available", "faulty units must be" in page.inner_text("#lm-error") and ev(page, f"assetById({G!r}).faultyQty") == 4)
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
    ev(page, f"rackPicture.add('L|{loc['space']}|{loc['loc']}'); renderRack()"); page.wait_for_timeout(200)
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
    ev(page, f"rackPicture.delete('L|{loc['space']}|{loc['loc']}'); renderRack()"); page.wait_for_timeout(200)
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
    ev(page, f"rackPicture.add('L|{loc['space']}|{loc['loc']}'); renderRack()"); page.wait_for_timeout(200)
    pic = page.locator(f".rack-pic[data-space={loc['space']!r}][data-loc={loc['loc']!r}]")
    check("v5.19: the picture shows one Drawer 1 block (2 items) instead of two rows", pic.locator(".rack-u.is-drawer").count() == 1 and "Drawer 1" in pic.locator(".rack-u.is-drawer").inner_text() and "2 items" in pic.locator(".rack-u.is-drawer").inner_text())
    pic.locator("[data-drawer-toggle]").first.click(); page.wait_for_timeout(200)
    check("v5.19: opening the drawer lists its items", page.locator(f".rack-pic .u-item").count() == 2)
    page.locator("[data-rackact=down][data-ek='D:drawer 1']").click(); page.wait_for_timeout(400)
    pos = ev(page, f"(buildRackNums(), ['{ids_now[0]}', '{ids_now[1]}', '{ids_now[2]}'].map(id => shownPos(inventory.find(a => a.id === id))))")
    check("v5.19: the down arrow swaps the drawer with the next row", pos == [2, 2, 1])
    ev(page, f"rackPicture.delete('L|{loc['space']}|{loc['loc']}'); renderRack()"); page.wait_for_timeout(200)
    check("v5.19: list shows the drawer's position on its items", ev(page, f"shownPos(inventory.find(a => a.id === {ids_now[0]!r}))") == 2)
    page.locator(f"[data-rack-sel={ids_now[0]!r}]").check(); page.locator(".rack-selbar:not(.hidden) [data-rackact=outdrawer]").first.click(); page.wait_for_timeout(400)
    check("v5.19: Take out of drawer clears the name", ev(page, f"inventory.find(a => a.id === {ids_now[0]!r}).drawer") in ("", None))
    # v5.19b: Place window can choose an existing drawer; the Drawer box in the asset form lists drawers already used
    ev(page, f"setDrawer([inventory.find(a => a.id === {ids_now[0]!r}), inventory.find(a => a.id === {ids_now[1]!r})], 'Drawer 1')"); page.wait_for_timeout(400)
    ev(page, f"rackMoveEnt({loc['space']!r}, {loc['loc']!r}, 'D:drawer 1', 0)"); page.wait_for_timeout(400)
    free = ev(page, f"(() => {{ const e = unplacedEnts({loc['space']!r}, {loc['loc']!r}).find(x => !x.name); return e ? e.items[0].id : null; }})()")
    check("v5.19b: a loose unplaced asset exists to test with", bool(free))
    ev(page, f"rackPicture.add('L|{loc['space']}|{loc['loc']}'); renderRack()"); page.wait_for_timeout(200)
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
    # ===== Stage 1 (B1, B2, B3, B12, B13, R1, R9, M6, M8, M11) =====
    ev(page, "closeModal(); Combo.close()"); page.wait_for_timeout(100)
    go(page, "rack")
    # B1: a feature the rules enforce follows the rules' default when an older profile has no value for it
    drift = ev(page, """(() => {
        const bad = [];
        ['Co-Admin', 'Member'].forEach(role => PERM_MODULES.forEach(m => m.features.filter(f => f.srv).forEach(f => {
            const perm = JSON.parse(JSON.stringify(BUILTIN_TEMPLATES[role].perm)); delete perm[m.key][f.key];
            const want = role === 'Co-Admin' && m.key === 'rack' && f.key === 'arrange';
            if (effectivePerm({ role, perm })[m.key][f.key] !== want) bad.push(role + ' ' + m.key + '.' + f.key);
        })));
        return bad;
    })()""")
    check("stage1 B1: every rules-enforced tick missing from an old profile reads as the rules read it", drift == [])
    check("stage1 B1: a v3 profile (tabs / can) keeps its tabs but not rights the rules would refuse",
          ev(page, "(() => { const p = effectivePerm({ role: 'Co-Admin', tabs: { catalogue: true, loans: true }, can: { approveLoans: true, deleteAssets: true } }); return p.catalogue.view && p.loans.view && !p.loans.manage && !p.catalogue.delete && p.rack.arrange; })()"))
    old_co = ev(page, "(() => { const perm = JSON.parse(JSON.stringify(profile.perm)); delete perm.rack.arrange; return effectivePerm({ ...profile, perm }).rack.arrange; })()")
    check("stage1 B1: a Co-Admin approved before v5.18 may arrange racks", old_co is True)
    ev(page, "(() => { window.__s1perm = JSON.stringify(profile.perm); delete profile.perm.rack.arrange; permCache = { src: null, perm: null }; })()")
    check("stage1 B1: canArrange() is on for that Co-Admin", ev(page, "canArrange()"))
    # B2: Drawer right without the arrange right: the drawer buttons work
    ev(page, "(() => { profile.perm.rack.arrange = false; permCache = { src: null, perm: null }; editMode = true; rackSel.clear(); rackPicture.clear(); renderRack(); })()"); page.wait_for_timeout(200)
    b2 = ev(page, "!canArrange() && canDrawer()")
    sel = page.locator(".rack-sel").first
    check("stage1 B2: someone who may edit Drawer but not arrange sees tick boxes", b2 and sel.count() == 1)
    opened = False
    try:
        sel.check(timeout=3000); page.wait_for_timeout(100)
        page.locator(".rack-selbar:not(.hidden) [data-rackact=todrawer]").first.click(timeout=3000)
        page.wait_for_selector("#dr-form", timeout=2000); opened = True
    except Exception:
        pass
    check("stage1 B2: Move to drawer opens its window for them", opened)
    if opened:
        page.click("#dyn-modal [data-close]"); page.wait_for_timeout(100)
    if page.locator(".rack-selbar:not(.hidden) [data-rackact=selclear]").count():
        page.locator(".rack-selbar:not(.hidden) [data-rackact=selclear]").first.click(); page.wait_for_timeout(100)
    check("stage1 B2: Clear empties the selection for them", opened and ev(page, "rackSel.size") == 0)
    # B3: a failed drawer save shows a red (err) message
    ev(page, "(() => { window.__s1commit = commitOps; commitOps = async () => { throw new Error('Test failure'); }; setDrawer([inventory.find(a => !RETIRED.includes(a.condition))], 'S1 drawer'); })()"); page.wait_for_timeout(300)
    check("stage1 B3: a failed rack save shows the red error toast", page.locator(".toast.err", has_text="Test failure").count() >= 1 and page.locator(".toast.error").count() == 0)
    ev(page, "(() => { commitOps = window.__s1commit; profile.perm = JSON.parse(window.__s1perm); permCache = { src: null, perm: null }; editMode = false; renderRack(); })()"); page.wait_for_timeout(150)
    # B1: People & Access shows that older Co-Admin as following the template, not "custom"
    logout(page); login(page, "admin@showbase.com"); go(page, "users"); page.wait_for_timeout(200)
    custom = ev(page, """(() => {
        const t = roleTemplate('Co-Admin'), u = users.find(x => x.role === 'Co-Admin' && x.status === 'active');
        const old = { ...u, perm: JSON.parse(JSON.stringify(t.perm)), viewCols: [...t.viewCols], editCols: [...t.editCols], viewCats: [...t.viewCats], editCats: [...t.editCats] };
        delete old.perm.rack.arrange;
        return { custom: differsFromTemplate(old, t), tplOn: t.perm.rack.arrange === true };
    })()""")
    check("stage1 B1: People & Access doesn't call an older Co-Admin 'custom' just for the missing tick", custom["custom"] == (not custom["tplOn"]))
    # M11: CSV export guards formulas, and the same file re-imports unchanged
    rt = ev(page, """(() => {
        const a = { kind: 'detailed', category: 'S1 Cat', brand: '@Brand', model: '=HYPERLINK("x")', description: '+65 6123 4567', code: '-1+2', serialNo: '-123',
            assetNo: "'=already quoted", internalAssetNo: 'S1-CSV-1', itemSpace: 'Store', itemLocation: 'Rack 1', condition: 'Available', yearOfPurchase: '2024',
            remarks: 'plain - text', designation: '-', drawer: 'Drawer 1' };
        const text = inventoryCsvText([a]);
        const back = csvRowsToItems(parseCSV(text)).items[0];
        const keys = ['category', 'brand', 'model', 'description', 'code', 'serialNo', 'assetNo', 'internalAssetNo', 'itemSpace', 'itemLocation', 'condition', 'yearOfPurchase', 'remarks', 'drawer'];
        return { text, same: keys.filter(k => back[k] !== a[k]) };
    })()""")
    check("stage1 M11: cells starting with = + - @ are exported as text", '"\'=HYPERLINK(""x"")"' in rt["text"] and '"\'@Brand"' in rt["text"] and '"\'+65 6123 4567"' in rt["text"] and '"\'-1+2"' in rt["text"] and '"\'\'=already quoted"' in rt["text"])
    check("stage1 M11: plain negative numbers and ordinary text are exported as they are", '"-123"' in rt["text"] and '"plain - text"' in rt["text"])
    check("stage1 M11: an exported file re-imports unchanged", rt["same"] == [])
    # R9 + M8: Settings shows estimated reads and the app version
    go(page, "branding"); page.wait_for_timeout(200)
    ev(page, "ReadStats.rule(3); ReadStats.script('backup', 2)")
    page.click("#rd-refresh"); page.wait_for_timeout(100)
    rd = page.inner_text("#rd-body")
    check("stage1 R9: the reads table lists the estimated rules and script reads", "Security rules" in rd and "Backup Sheet script" in rd and "estimate" in rd and "Total with estimates" in rd)
    check("stage1 R9: the total with estimates adds them up", ev(page, "ReadStats.estTotal() >= 5"))
    ver = re.search(r'APP_VERSION = "(\d+\.\d+\.\d+)"', open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "js", "version.js"), encoding="utf-8").read()).group(1)
    check("stage1 M8: Settings shows the version from version.js", ev(page, "APP_VERSION") == ver and f"version {ver}" in page.inner_text("#view-branding"))
    # M6: no on-screen hint about the removed roster Sheet
    check("stage1 M6: no permission hint mentions the roster Sheet", ev(page, "PERM_MODULES.every(m => m.features.every(f => !/roster sheet/i.test(f.hint || '')))"))
    # R1: a Member's plain free-day save asks for no Shows Sheet redraw; a withdrawal does; pushes for a month share one request
    # (an earlier check gave Marcus a temporary password: put back the demo one so he can sign straight in)
    ev(page, "store.adminSetPassword('u-member', '123').then(() => store.commit([{ op: 'update', col: 'users', id: 'u-member', data: { mustChangePassword: false } }]))"); page.wait_for_timeout(200)
    logout(page); login(page, "member@showbase.com", stay=True); go(page, "availability"); page.wait_for_timeout(200)
    check("stage1 M6: My Availability doesn't mention the roster sheet", "roster sheet" not in page.inner_text("#view-availability").lower())
    ev(page, "window.__s1sent = []; Roster.useTransport(async p => { window.__s1sent.push(p.months.slice()); return { ok: true }; }, 300)")
    check("stage1 R1: the normal wait is a few seconds", ev(page, "Roster.DELAY >= 3000 && Roster.MAX_WAIT >= Roster.DELAY"))
    m = ev(page, "thisMonth()")
    free = ev(page, f"(() => {{ for (const mm of [{m!r}, addMonths({m!r}, 1)]) {{ const d = myAvailDoc(mm) || {{}}; for (let i = daysInMonth(mm); i >= 1; i--) {{ const day = dd(i); if (!isPastDay(mm, day) && dayState(d, day) === '') return {{ m: mm, day }}; }} }} return null; }})()")
    if free:
        ev(page, f"(() => {{ const d = myAvailDoc({free['m']!r}) || {{}}; return saveMine({free['m']!r}, {{ avail: uniq([...(d.avail || []), {free['day']!r}]).sort(), times: {{ ...(d.times || {{}}) }} }}, []); }})()")
        page.wait_for_timeout(800)
    check("stage1 R1: marking a free day sends no Shows Sheet redraw", bool(free) and ev(page, "window.__s1sent.length") == 0
          and ev(page, f"(myAvailDoc({free['m']!r}).avail || []).includes({free['day']!r})"))
    find_soft = "(() => { const d = availMine.find(x => (x.soft || []).some(day => !isPastDay(x.month, day))); return d ? { m: d.month, day: d.soft.find(day => !isPastDay(d.month, day)) } : null; })()"
    soft = ev(page, find_soft)
    if not soft and free:
        # earlier checks may have used up the demo's soft bookings: soft book the free day straight in the demo store
        ev(page, f"(() => {{ const d = myAvailDoc({free['m']!r}); return store.commit([{{ op: 'update', col: 'avail', id: d.id, data: {{ soft: uniq([...(d.soft || []), {free['day']!r}]).sort() }} }}]); }})()")
        page.wait_for_timeout(400)
        soft = ev(page, find_soft)
    if soft:
        ev(page, f"(() => {{ const d = myAvailDoc({soft['m']!r}); return saveMine({soft['m']!r}, {{ avail: d.avail.filter(x => x !== {soft['day']!r}), soft: d.soft.filter(x => x !== {soft['day']!r}), withdrawn: uniq([...(d.withdrawn || []), {soft['day']!r}]).sort(), times: {{ ...(d.times || {{}}) }} }}, []); }})()")
        page.wait_for_timeout(800)
    check("stage1 R1: withdrawing from a soft booking still redraws that month", bool(soft) and ev(page, "window.__s1sent") == [[soft["m"]]])
    ev(page, f"(() => {{ window.__s1sent = []; Roster.push({m!r}); Roster.push({m!r}); Roster.push(addMonths({m!r}, 1)); }})()")
    page.wait_for_timeout(800)
    check("stage1 R1: several pushes close together share one request", ev(page, f"JSON.stringify(window.__s1sent) === JSON.stringify([[{m!r}, addMonths({m!r}, 1)]])"))
    check("stage1 R9: Shows Sheet redraws asked from here are counted as an estimate", ev(page, "ReadStats.est.shows >= 5"))
    # R1: what is waiting is kept on the device, so closing the app inside the wait does not lose a redraw or a booking email
    rk = ev(page, "'sb_shows_pending_' + authUser.uid")
    ev(page, f"(() => {{ window.__s1sent = []; window.__s1note = []; Roster.useTransport(async p => {{ window.__s1sent.push(p.months.slice()); window.__s1note.push(p.notices.length); return {{ ok: true }}; }}, 60000); Roster.note({{ uid: 'u-crew', month: {m!r}, day: 3, now: 'S' }}); Roster.push({m!r}); }})()")
    kept = ev(page, f"JSON.parse(localStorage.getItem({rk!r}) || 'null')")
    check("stage1 R1: a waiting redraw and its booking notice are kept on the device", bool(kept) and kept["months"] == [m] and len(kept["notices"]) == 1 and ev(page, "window.__s1sent.length") == 0)
    ev(page, "Roster.flush()"); page.wait_for_timeout(200)
    check("stage1 R1: once sent, nothing is left waiting on the device", ev(page, f"localStorage.getItem({rk!r})") is None and ev(page, "JSON.stringify(window.__s1sent)") == json.dumps([[m]], separators=(",", ":")) and ev(page, "window.__s1note[0]") == 1)
    ev(page, f"(() => {{ window.__s1sent = []; window.__s1note = []; localStorage.setItem({rk!r}, JSON.stringify({{ months: ['2031-02', 'junk'], notices: [{{ uid: 'u-crew', month: '2031-02', day: 4, now: 'C' }}] }})); Roster.useTransport(async p => {{ window.__s1sent.push(p.months.slice()); window.__s1note.push(p.notices.length); return {{ ok: true }}; }}, 100); Roster.resume(true); }})()")
    page.wait_for_timeout(500)
    check("stage1 R1: the next opening sends what was left waiting (redraw and notice)", ev(page, "JSON.stringify(window.__s1sent)") == '[["2031-02"]]' and ev(page, "window.__s1note[0]") == 1 and ev(page, f"localStorage.getItem({rk!r})") is None)
    ev(page, "Roster.useTransport(null)")
    # B13: in a browser set to Los Angeles time, the app still shows Singapore's date and times
    la = browser.new_context(timezone_id="America/Los_Angeles", viewport={"width": 1280, "height": 900})
    lp = la.new_page(); la_errors = []
    lp.on("pageerror", lambda e: la_errors.append(str(e)))
    lp.goto(BASE); lp.click("[data-demo='admin@showbase.com']"); lp.wait_for_selector("#app-screen:not(.hidden)")
    lp.wait_for_selector("#view-today:not(.hidden)", timeout=5000)
    sgt = sg_today().isoformat()
    tz = lp.evaluate("""[Intl.DateTimeFormat().resolvedOptions().timeZone, today(), thisMonth(), fmtDateTime('2026-03-01T16:30:00Z'), fmtDate('2026-03-01'),
        fmtDay('2026-03', '01'), pdfDate('2026-03-01T16:30:00Z', true), pdfDate('2026-03-01'), addDays(1, '2026-02-28'), repeatDates('2026-03-01', 'week', 2, []), calDay('2026-03-01T16:30:00Z')]""")
    check("stage1 B13: the test browser really is on Los Angeles time", tz[0] == "America/Los_Angeles")
    check("stage1 B13: today is Singapore's date", tz[1] == sgt and tz[2] == sgt[:7])
    check("stage1 B13: a timestamp is shown in Singapore time (16:30 UTC = 00:30 next day)", "Mar 02, 2026" in tz[3] and "12:30" in tz[3] and "12:30" in tz[6] and "Mar 02" in tz[6])
    check("stage1 B13: calendar dates are shown as stored, not shifted", "Mar 01, 2026" in tz[4] and tz[4].startswith("Sun") and tz[5].startswith("Sun") and "Mar 1" in tz[5] and "Mar 01, 2026" in tz[7])
    check("stage1 B13: date maths uses calendar days", tz[8] == "2026-03-01" and tz[9] == ["2026-03-08", "2026-03-15"] and tz[10] == "2026-03-02")
    lp.click(".nav-item[data-view=availability]"); lp.wait_for_timeout(300)
    check("stage1 B13: My Availability opens on Singapore's month", lp.evaluate("availMonth") == sgt[:7] and lp.evaluate("monthTitle(availMonth)") in lp.inner_text("#view-availability"))
    check("stage1 B13: no page errors in the Los Angeles browser", not la_errors)
    la.close()
    # ===== Stage 2 (R2, R3, R4, R8, F7) =====
    ev(page, "closeModal(); closeDynModal()"); page.wait_for_timeout(100)
    # Earlier steps changed Marcus's and Priya's passwords: give the demo buttons their sign-in back.
    ev(page, """Promise.all(['u-member', 'u-crew'].map(u => store.adminSetPassword(u, '123')))
        .then(() => store.commit(['u-member', 'u-crew'].map(id => ({ op: 'update', col: 'users', id, data: { mustChangePassword: false } }))))""")
    logout(page)
    # Count every listener the app attaches (and which are still open), from the sign-in on.
    WATCH = """(() => { if (window.__s2) { __s2.list = []; return; } window.__s2 = { list: [] };
        const wrap = (fn, kind) => function (col, a, b, c) {
            const rec = { kind, col, q: kind === 'col' ? JSON.stringify(a) : String(a), open: true }; __s2.list.push(rec);
            const un = fn.apply(store, arguments); return () => { rec.open = false; return un(); }; };
        store.watchCol = wrap(store.watchCol, 'col'); store.watchDoc = wrap(store.watchDoc, 'doc'); })()"""
    ev(page, WATCH)
    login(page, "member@showbase.com", stay=True); page.wait_for_timeout(500)
    started = ev(page, "[...listOn].sort()")
    print("  member lists at opening:", started, "listeners:", ev(page, "__s2.list.length"))
    check("Stage 2 R2: a Member's app starts only 7 lists at opening (was 14 listeners for every list)",
          started == sorted(["availMine", "loans", "myJobs", "reminders", "settings.conditions", "settings.venues", "shows"]))
    check("Stage 2 R2: ...that is at most 11 listeners in all (profile, stock changes and the lists above)", ev(page, "__s2.list.length") <= 11)
    check("Stage 2 R2: tickets, check rounds, reports, role templates and booking settings wait for their pages",
          ev(page, "['tickets', 'audits', 'discrepancies', 'settings.roles', 'settings.availability'].every(n => !listOn.has(n)) && !__s2.list.some(w => ['maintenance', 'audits', 'discrepancies'].includes(w.col) || w.q === 'roles')"))
    check("Stage 2 R2: Today is drawn and nothing is waiting", "My next" in page.inner_text("#today-container") and page.locator(".lists-wait-note").count() == 0)
    check("Stage 2 R2: VIEW_LISTS answers which page uses which list", ev(page, "viewUses('catalogue', 'tickets') && viewUses('check', 'audits') && !viewUses('today', 'audits') && viewUses('loans', 'settings.venues') && !viewUses('today', 'tickets')"))
    go(page, "catalogue"); page.wait_for_timeout(300)
    check("Stage 2 R2: opening the catalogue starts open tickets and own reports (they mark the rows)",
          ev(page, "listOn.has('tickets') && listOn.has('discrepancies') && tickets.every(t => t.requestedByUid === 'u-member') && tickets.every(t => assetTags(inventory.find(a => a.id === t.assetId) || { id: t.assetId }).includes('ticket-tag'))"))
    go(page, "catalogue"); page.wait_for_timeout(100)
    check("Stage 2 R2: going back to a page starts nothing new", ev(page, "__s2.list.filter(w => w.col === 'maintenance').length") == 1)
    w = ev(page, "__s2.list.filter(w => ['maintenance', 'discrepancies', 'loans', 'reminders', 'jobs', 'avail'].includes(w.col)).map(w => w.col + ' ' + w.q)")
    check("Stage 2 R4: a Member's own lists are bounded (open tickets and loans, recent reports and jobs, live months, current reminders)",
          any("maintenance" in x and "stage" in x for x in w) and any("loans" in x and "status" in x for x in w) and any("discrepancies" in x and '"at"' in x for x in w)
          and any("jobs" in x and '"date"' in x for x in w) and any(x.startswith("avail") and '"month","in"' in x for x in w) and any("reminders" in x and '"month"' in x for x in w))
    logout(page)
    check("Stage 2 R2: signing out closes every listener the session opened", ev(page, "__s2.list.filter(w => w.open).length") == 0)
    # A page waits for its lists: slow the loans answer down, open Equipment Loans first, and it shows Loading… instead of an empty page.
    ev(page, WATCH)
    ev(page, """(() => { window.__slowCol = store.watchCol; store.watchCol = function (col, q, cb, e) {
        if (col !== 'loans') return __slowCol.apply(store, arguments);
        return __slowCol.call(store, col, q, (...a) => setTimeout(() => cb(...a), 700), e); }; })()""")
    login(page, "coadmin@showbase.com", stay=True)
    page.wait_for_timeout(150)
    waiting = page.locator("#view-today .lists-wait-note").count() == 1 and not page.is_visible("#today-container")
    page.wait_for_timeout(900)
    check("Stage 2 R2: a page waits for a slow list with Loading…, then draws", waiting and page.locator(".lists-wait-note").count() == 0 and page.is_visible("#today-container")
          and "Loans to approve" in page.inner_text("#today-container"))
    ev(page, "(() => { store.watchCol = __slowCol; })()")
    logout(page)
    login(page, "crew@showbase.com", stay=True); page.wait_for_timeout(400)
    check("Stage 2 R2: the next person on the device sees only their own lists",
          ev(page, "availMine.length > 0 && availMine.every(d => d.uid === 'u-crew') && myJobs.every(j => (j.crewUids || []).includes('u-crew')) && loans.length === 0 && users.length === 0 && shows.every(s => s.createdByUid === 'u-crew' || (s.crewUids || []).includes('u-crew'))"))
    logout(page)
    # R4: a bounded query whose index is still building falls back to the old query, with one warning.
    warns = []
    page.on("console", lambda m: m.type == "warning" and "not ready yet" in m.text and warns.append(m.text))
    ev(page, """(() => { window.__idxCol = store.watchCol; store.watchCol = function (col, q, cb, e) {
        if (col === 'jobs' && JSON.stringify(q).includes('"date",">="')) { setTimeout(() => e && e(Object.assign(new Error('The query requires an index.'), { code: 'failed-precondition' })), 0); return () => {}; }
        return __idxCol.apply(store, arguments); }; })()""")
    login(page, "member@showbase.com", stay=True); page.wait_for_timeout(500)
    check("Stage 2 R4: with the index missing, own jobs still load through the older query (one warning, no error)",
          ev(page, "myJobs.length") >= 1 and ev(page, "myJobs.length") == ev(page, "store.getAll('jobs', { where: [['crewUids', 'array-contains', 'u-member']] }).then(r => r.length)") and len(warns) == 1)
    ev(page, "(() => { store.watchCol = __idxCol; })()")
    logout(page); login(page, "member@showbase.com", stay=True); page.wait_for_timeout(400)
    # R4: the Calendar offers older shows for a month before the live ones; Loans offers past loans.
    go(page, "events")
    for _ in range(4): page.click("[data-ev-month='-1']"); page.wait_for_timeout(60)
    check("Stage 2 R4: an older Calendar month offers Load older shows", page.locator("[data-old-jobs]").count() == 1)
    ev(page, """store.commit([{ op: 'set', col: 'jobs', id: 'job-old', data: { kind: 'show', date: addMonths(thisMonth(), -4) + '-10', month: addMonths(thisMonth(), -4), title: 'Old Gala', start: '19:00', end: '22:00', venue: 'LT1', manpower: [], notes: '',
        crew: [{ uid: 'u-member', name: 'Marcus', casualId: 'C20417', role: 'ST' }], crewUids: ['u-member'] } }])""")
    page.wait_for_timeout(200)
    check("Stage 2 R4: ...an older show isn't in the live list", ev(page, "!myJobs.some(j => j.id === 'job-old')"))
    page.click("[data-old-jobs]"); page.wait_for_timeout(400)
    check("Stage 2 R4: ...and pressing it brings the older shows in", ev(page, "myJobs.some(j => j.id === 'job-old')") and "Old Gala" in page.inner_text("#events-container") and page.locator("[data-old-jobs]").count() == 0)
    go(page, "loans"); page.wait_for_timeout(200)
    check("Stage 2 R4: a borrower's Loans page offers their finished loans", page.locator("[data-old-loans=load]").count() == 1 and ev(page, "loans.every(l => LOAN_OPEN_STATUSES.includes(l.status))"))
    page.click("[data-old-loans=load]"); page.wait_for_timeout(300)
    check("Stage 2 R4: ...and loads them on request", ev(page, "oldLoansAt > 0") and page.locator("[data-old-loans=refresh]").count() == 1)
    go(page, "shows"); page.wait_for_timeout(200)
    check("Stage 2 R4: a member's Show Sign-Out offers older shows too", page.locator("[data-old-shows=load]").count() == 1)
    # R4: a month that isn't loaded here (the app left open past month ends) is read before a save, never written over
    far = ev(page, "addMonths(thisMonth(), 24)")
    ev(page, f"store.commit([{{ op: 'set', col: 'avail', id: 'u-member_{far}', data: {{ uid: 'u-member', month: {far!r}, avail: ['05', '06'], soft: ['05'], conf: [], withdrawn: [], times: {{}} }} }}])")
    page.wait_for_timeout(150)
    check("Stage 2 R4: a month far outside the live ones isn't loaded", ev(page, f"!myAvailDoc({far!r}) && !myMonthKnown({far!r})"))
    ev(page, f"saveMine({far!r}, {{ avail: ['07'] }}, [])")
    kept = ev(page, f"store.getDoc('avail', 'u-member_{far}')")
    check("Stage 2 R4: ...a save for it waits for the record instead of writing an empty month over it", kept["avail"] == ["05", "06"] and kept["soft"] == ["05"])
    page.wait_for_timeout(300)
    check("Stage 2 R4: ...the record is then read once", ev(page, f"myMonthKnown({far!r}) && myAvailDoc({far!r}).soft.length === 1"))
    ev(page, f"saveMine({far!r}, {{ avail: ['05', '06', '07'] }}, [])"); page.wait_for_timeout(200)
    kept = ev(page, f"store.getDoc('avail', 'u-member_{far}')")
    check("Stage 2 R4: ...and the next save changes it and keeps the booking", kept["avail"] == ["05", "06", "07"] and kept["soft"] == ["05"])
    ev(page, f"store.commit([{{ op: 'delete', col: 'avail', id: 'u-member_{far}' }}])")
    ev(page, "document.querySelectorAll('.toast').forEach(t => t.remove())")
    logout(page)
    # R3: only open rounds load at opening; History loads when opened, newest 20 first, then Load older rounds.
    ev(page, """store.commit(Array.from({ length: 22 }, (_, i) => ({ op: 'set', col: 'audits', id: 'aud-old' + i, data: { name: 'Old round ' + i, venue: 'Warehouse', status: 'closed',
        startedAt: new Date(Date.now() - (100 + i) * 86400000).toISOString(), closedAt: new Date(Date.now() - (99 + i) * 86400000).toISOString(),
        summary: { total: 1, checked: 1, discrepancies: 0, items: [{ id: 'demo-1', label: 'Lost item ' + i, model: 'DPA 4060', category: 'Wired Mics', location: 'Cabinet 4', condition: 'Available', qty: 1, checked: true, by: 'Marcus', at: '' }] } } })))""")
    ev(page, WATCH)
    login(page, "coadmin@showbase.com", stay=True); go(page, "check"); page.wait_for_timeout(300)
    check("Stage 2 R3: check rounds load open ones only", ev(page, "audits.length > 0 && audits.every(a => a.status === 'open')")
          and ev(page, "__s2.list.filter(w => w.col === 'audits').every(w => w.q.includes('open'))"))
    page.click("[data-check-tab=history]")
    page.wait_for_selector("#check-history [data-hist-older]", timeout=3000)
    check("Stage 2 R3: History shows the newest 20 finished rounds and offers older ones", page.locator("#check-history tbody tr").count() == 20)
    page.click("#check-history [data-hist-older]"); page.wait_for_timeout(400)
    n_all = ev(page, "audits.filter(a => a.status === 'closed').length")
    check("Stage 2 R3: Load older rounds brings in the rest", page.locator("#check-history tbody tr").count() == n_all and n_all >= 23 and page.locator("[data-hist-older]").count() == 0)
    page.locator("#check-history tr", has_text="Old round 21").locator("[data-hist=view]").click(); page.wait_for_selector("#dyn-modal")
    check("Stage 2 R3: a finished round's lines open from History", "Lost item 21" in page.inner_text("#dyn-modal"))
    ev(page, "closeDynModal()")
    logout(page)
    # R8: a big stored logo shows its size to Admins with a one-press Make it smaller; uploads are kept small too.
    big = ev(page, """(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 400; const x = c.getContext('2d');
        const im = x.createImageData(400, 400); for (let i = 0; i < im.data.length; i++) im.data[i] = (i % 4 === 3) ? (i % 7 ? 255 : 0) : Math.floor(Math.random() * 256);
        x.putImageData(im, 0, 0);
        const u = c.toDataURL('image/png'); return store.commit([{ op: 'merge', col: 'settings', id: 'app', data: { logo: u } }]).then(() => u.length); })()""")
    login(page, "admin@showbase.com", stay=True); go(page, "branding"); page.wait_for_timeout(300)
    size_txt = page.inner_text("#br-size") if page.locator("#br-size").count() else ""
    check("Stage 2 R8: Settings shows the stored logo's size and offers Make it smaller", big > 40960 and "KB" in size_txt and page.locator("#br-shrink").count() == 1)
    page.click("#br-shrink"); page.wait_for_timeout(800)
    small = ev(page, "(settings.app.logo || '')")
    check("Stage 2 R8: Make it smaller saves a small image (under 40 KB) and the button goes", small.startswith("data:image/") and len(small) <= 40960 and page.locator("#br-shrink").count() == 0)
    shrunk = ev(page, """(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 500; const x = c.getContext('2d');
        for (let i = 0; i < 9000; i++) { x.fillStyle = `hsl(${(i * 13) % 360},70%,50%)`; x.fillRect((i * 31) % 900, (i * 71) % 500, 7, 7); }
        return shrinkLogo(c.toDataURL('image/png')).then(u => [u.length, u.slice(0, 15)]); })()""")
    check("Stage 2 R8: an uploaded picture is scaled and re-encoded to fit", 0 < shrunk[0] <= 40960 and shrunk[1].startswith("data:image/"))
    ev(page, "store.commit([{ op: 'merge', col: 'settings', id: 'app', data: { logo: '' } }])"); page.wait_for_timeout(100)
    # ===== Stage 3 (B4, B6, B7, B8, B9, B10) =====
    page.goto(BASE); page.wait_for_selector("#login-screen:not(.hidden)")
    login(page, "member@showbase.com", stay=True); page.wait_for_timeout(300)
    # B7: a member's own free-day save sends only the day it changes, so a booking saved by a booker a moment before stays
    go(page, "availability"); page.wait_for_timeout(300)
    m2 = ev(page, "addMonths(thisMonth(), 2)")
    ev(page, f"myAvailDoc({m2!r}) ? null : saveMine({m2!r}, {{ avail: ['10'], times: {{}} }}, [])"); page.wait_for_timeout(200)
    had = ev(page, f"myAvailDoc({m2!r}).avail.filter(x => x !== '11')")
    ev(page, f"myAvailDoc({m2!r}).avail.includes('11') ? saveMine({m2!r}, {{ avail: myAvailDoc({m2!r}).avail.filter(x => x !== '11') }}, []) : null"); page.wait_for_timeout(200)
    sent = ev(page, f"""(async () => {{ const d = myAvailDoc({m2!r}), seen = [], real = store.commit;
        store.commit = (ops, o) => {{ seen.push(...ops.filter(x => x.col === 'avail')); return real.call(store, ops, o); }};
        await saveMine({m2!r}, {{ avail: [...d.avail, '11'], soft: [...(d.soft || [])], withdrawn: [...(d.withdrawn || [])], times: {{ ...(d.times || {{}}) }} }}, []);
        store.commit = real;
        return seen.map(o => [o.op, JSON.stringify(o.data.avail), 'soft' in o.data, 'withdrawn' in o.data]); }})()""")
    page.wait_for_timeout(150)
    check("B7: a member's free-day save sends only the day added (not the whole list, and no booking lists)", sent == [["update", '{"__fv":"union","v":["11"]}', False, False]])
    check("B7: ...and the stored month keeps the days it had, plus the new one", len(had) >= 1 and sorted(ev(page, f"myAvailDoc({m2!r}).avail")) == sorted(had + ["11"]))
    # B6: a Member's fault report over 12 assets goes in parts of 8 (H15); a stop after part 1 says what was saved, and Submit again finishes it
    picks = ev(page, "inventory.filter(a => a.condition === 'Available' && !tickets.some(t => t.assetId === a.id) && !isGeneral(a)).slice(0, 12).map(a => a.id)")
    check("B6: 12 Available assets to report", len(picks) == 12)
    ev(page, f"openLogMaintenance({picks[0]!r})"); page.wait_for_selector("#lm-form")
    ev(page, f"{picks[1:]!r}.forEach(id => document.getElementById('lm-search').dispatchEvent(new CustomEvent('combo:pick', {{ detail: {{ data: assetById(id) }} }})))")
    page.fill("#lm-desc", "Stage 3 big report")
    ev(page, "window._toasts = []; new MutationObserver(() => document.querySelectorAll('#toast-stack .toast').forEach(t => _toasts.push(t.textContent))).observe(document.body, { childList: true, subtree: true }); store._failPart = p => p === 1; 0")
    page.click("#lm-form button[type=submit]"); page.wait_for_timeout(600)
    lm_err = ev(page, "(document.getElementById('lm-error') || {}).textContent || ''")
    errors[:] = [e for e in errors if "Connection lost" not in e]   # the simulated drop is logged on purpose
    reported = lambda: ev(page, "store.getAll('maintenance').then(r => r.filter(t => t.faultDescription === 'Stage 3 big report').length)")
    check("B6: the stopped save says how much was saved and to press again", "Saved 8 of 12" in lm_err and "press the same button again" in lm_err)
    check("B6: a progress note showed while it saved", any("Saving" in t and "of 12" in t for t in ev(page, "_toasts")))
    check("B6: what was saved is whole: 8 tickets, 8 assets awaiting confirmation", reported() == 8
          and ev(page, f"{picks!r}.filter(id => assetById(id).faultStatus === 'pending').length") == 8)
    ev(page, "store._failPart = null; (document.querySelector('#lm-form button[type=submit]') || { click() {} }).click(); 0"); page.wait_for_timeout(600)
    check("B6: pressing Submit again finishes it, with nothing doubled", reported() == 12 and not page.is_visible("#lm-form")
          and ev(page, f"{picks!r}.every(id => assetById(id).condition === 'Faulty' && assetById(id).faultStatus === 'pending')"))
    logout(page)
    login(page, "coadmin@showbase.com", stay=True); page.wait_for_timeout(300)
    # B7: two people saving from the same screen copy. Each check loses one change on v5.19.
    gid = ev(page, "(async () => { const id = store.newId('inventory'); await commitOps([{ op: 'set', col: 'inventory', id, data: { kind: 'general', category: 'Cables', brand: 'Generic', model: 'S3 cable', qty: 20, condition: 'Available', remarks: '-' } }]); return id; })()")
    page.wait_for_timeout(300)
    ev(page, f"(async () => {{ const a = {{ ...assetById({gid!r}) }}; const v = {{ logType: 'Fault', requestedCondition: '', maintDate: today(), newSpace: '', newLocation: '', faultDescription: 'S3 units' }};"
             f" const one = newTicketOps(a, {{ ...v, faultQty: 2 }}, 'request'), two = newTicketOps(a, {{ ...v, faultQty: 3 }}, 'request'); await commitOps(one); await commitOps(two); }})()")
    page.wait_for_timeout(300)
    check("B7: two fault reports on one bulk asset from the same screen both count", ev(page, f"assetById({gid!r}).faultyQty") == 5 and ev(page, f"assetById({gid!r}).faultPendingQty") == 5)
    lid = ev(page, "loans.find(l => l.status === 'collected').id")
    ev(page, f"(async () => {{ const l = {{ ...loans.find(x => x.id === {lid!r}) }}; const a = [{{ op: 'update', col: 'loans', id: l.id, data: {{ history: loanHist(l, l.status, 'note one') }} }}], b = [{{ op: 'update', col: 'loans', id: l.id, data: {{ history: loanHist(l, l.status, 'note two') }} }}]; await commitOps(a); await commitOps(b); }})()")
    page.wait_for_timeout(300)
    check("B7: two loan steps from the same screen both stay in its history", ev(page, f"store.getDoc('loans', {lid!r}).then(l => ['note one', 'note two'].every(n => l.history.some(h => h.note === n)))"))
    ev(page, "availGrid = []; 0")       # nobody's month loaded here (B8 / lazier lists)
    ev(page, "(async () => { const j = await store.getDoc('jobs', 'job-3'); await addPersonToJob(j, 'u-member', 'ST'); await addPersonToJob(j, 'u-coadmin', 'SE'); })()")
    page.wait_for_timeout(400)
    check("B7: two people added to one call from the same screen both stay on its crew", ev(page, "store.getDoc('jobs', 'job-3').then(j => ['u-crew', 'u-member', 'u-coadmin'].every(u => j.crewUids.includes(u) && j.crew.some(c => c.uid === u)))"))
    ev(page, "store.commitPlain([{ op: 'set', col: 'shows', id: 'job_job-2', data: { title: 'Jazz Night', jobId: 'job-2', crewUids: ['u-member', 'u-coadmin'], createdByUid: 'u-member', status: 'out', venue: 'The Arc', showDate: today(), items: [{ name: 'SM58', qty: 2, accounted: false }, { name: 'XLR', qty: 4, accounted: false }], history: [] } }])")
    page.wait_for_timeout(300)
    ev(page, "(async () => { const s = JSON.parse(JSON.stringify(await store.getDoc('shows', 'job_job-2'))); await saveSharedTicks(s, 0, true); await saveSharedTicks(s, 1, true); })()")
    page.wait_for_timeout(300)
    check("B7: two gear ticks on a shared list from the same screen both stay", ev(page, "store.getDoc('shows', 'job_job-2').then(s => s.items.every(i => i.accounted))"))
    # B8: taking someone off a show, or deleting a show, while that month's team list isn't loaded clears their booked day
    j2 = ev(page, "store.getDoc('jobs', 'job-2').then(j => ({ m: j.month, d: j.date.slice(8) }))")
    check("B8: Marcus is soft booked for Jazz Night", ev(page, f"store.getDoc('avail', 'u-member_{j2['m']}').then(d => d.soft.includes('{j2['d']}'))"))
    ev(page, "availGrid = []; window._rm = store.getDoc('jobs', 'job-2').then(j => removeFromJob(j, 'u-member', 'Marcus')); 0")
    dialog_ok(page); page.wait_for_timeout(400)
    check("B8: removed from the show with the month not loaded: the day is no longer booked", ev(page, f"store.getDoc('avail', 'u-member_{j2['m']}').then(d => !d.soft.includes('{j2['d']}') && !d.conf.includes('{j2['d']}') && d.avail.includes('{j2['d']}'))"))
    j1 = ev(page, "store.getDoc('jobs', 'job-1').then(j => ({ m: j.month, d: j.date.slice(8) }))")
    ev(page, "availGrid = []; store.getDoc('jobs', 'job-1').then(j => deleteJob(j)); 0"); page.wait_for_timeout(500)
    check("B8: deleting a show with the month not loaded clears both crew's confirmed day", ev(page, f"Promise.all(['u-member', 'u-coadmin'].map(u => store.getDoc('avail', u + '_{j1['m']}'))).then(ds => ds.every(d => !d.conf.includes('{j1['d']}')))"))
    logout(page)
    login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    # B9: an asset on an open loan can't be deleted; the message says where to close it
    onloan = ev(page, "inventory.find(a => openLoanFor(a.id)).id")
    ev(page, f"window._del = deleteAsset({onloan!r}); 0"); page.wait_for_selector("#dlg-form")
    check("B9: deleting an asset on an open loan is stopped, pointing to Equipment Loans", "can't be deleted yet" in page.inner_text(".dialog-layer") and "Equipment Loans" in page.inner_text(".dialog-layer"))
    page.click("#dlg-ok"); page.wait_for_timeout(200)
    check("B9: ...and the asset is still there", ev(page, f"!!assetById({onloan!r})"))
    # B10: changing a condition by hand while a repair ticket is open warns first
    tk = ev(page, "tickets.find(t => assetById(t.assetId) && assetById(t.assetId).condition !== 'Available').assetId")
    before = ev(page, f"assetById({tk!r}).condition")
    ev(page, f"window._sel = {{ dataset: {{ id: {tk!r} }}, value: 'Available' }}; changeCondition(_sel); 0"); page.wait_for_timeout(200)
    check("B10: a hand change with an open ticket warns and points to Maintenance", page.is_visible("#dlg-form") and "Maintenance" in page.inner_text(".dialog-layer"))
    page.click("#dlg-cancel"); page.wait_for_timeout(300)
    check("B10: Keep it leaves the condition as it was", ev(page, f"assetById({tk!r}).condition") == before and ev(page, "_sel.value") == before)
    # B4: importing the same file again keeps rack position, fault flags and Designation, and shows what will change first
    import tempfile as _tf
    p4 = os.path.join(_tf.gettempdir(), "s3_b4.csv")
    with open(p4, "w") as f:
        f.write("Type,Category,Brand,Model,Internal Asset No.,Serial No.,Condition\n")
        for i in range(3):
            f.write(f"Detailed,S3 Imp,Shure,ULXD4,S3 Imp #{i + 1},S3N{i},Available\n")
    def imp4():
        ev(page, "openImportModal()"); page.set_input_files("#csv-file-input", p4); page.check("input[name=importMode][value=append]")
        page.click("#import-go")
    imp4(); page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(300)
    ids4 = ev(page, "inventory.filter(a => a.category === 'S3 Imp').sort((a, b) => a.internalAssetNo.localeCompare(b.internalAssetNo)).map(a => a.id)")
    ev(page, f"store.commit([{{ op: 'update', col: 'inventory', id: {ids4[0]!r}, data: {{ rackPos: 3, designation: 'BD 7', drawer: 'Drawer 2' }} }}, {{ op: 'update', col: 'inventory', id: {ids4[1]!r}, data: {{ condition: 'Deployed' }} }},"
             f" {{ op: 'update', col: 'inventory', id: {ids4[2]!r}, data: {{ condition: 'Faulty', faultStatus: 'pending', condBefore: 'Available' }} }}, {{ op: 'set', col: 'maintenance', id: 't-s3', data: {{ assetId: {ids4[2]!r}, stage: 'request', assetLabel: 'S3 Imp #3', history: [] }} }}])")
    page.wait_for_timeout(400)
    imp4(); page.wait_for_selector("#dlg-form")
    msg = page.inner_text(".dialog-layer")
    check("B4: a repeat import shows what will change first", "New: 0" in msg and "Changed: 1" in msg and "Unchanged: 2" in msg and "open loan or repair ticket" in msg)
    page.click("#dlg-ok"); page.wait_for_selector("#import-modal.hidden", state="attached"); page.wait_for_timeout(400)
    a0, a1, a2 = (ev(page, f"assetById({i!r})") for i in ids4)
    check("B4: rack position, Designation and Drawer survive a repeat import", a0["rackPos"] == 3 and a0["designation"] == "BD 7" and a0["drawer"] == "Drawer 2")
    check("B4: a condition changed in the app goes back to the file's value", a1["condition"] == "Available")
    check("B4: ...but not while a repair ticket is open (fault flag stays too)", a2["condition"] == "Faulty" and a2["faultStatus"] == "pending")
    # ===== Stage 4a (B11, R5, F2, F3, F4) =====
    ev(page, "closeModal()"); page.wait_for_timeout(150)
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    check("Stage 4a F3: assetById finds every asset from a ready-made map", ev(page, "inventory.every(a => assetById(a.id) === a) && assetById('no-such-id') === null"))
    check("Stage 4a F3: open ticket / loan / report look-ups give what a full search gives", ev(page, """inventory.every(a =>
        openTicketFor(a.id) === (tickets.find(t => t.assetId === a.id) || null)
        && openLoanFor(a.id) === (loans.find(l => OPEN_LOAN.includes(l.status) && (l.assigned || []).some(u => u.assetId === a.id)) || null)
        && pendingDiscFor(a.id) === (discrepancies.find(d => d.assetId === a.id && d.status === 'pending') || null))
        && inventory.some(a => openTicketFor(a.id) || openLoanFor(a.id))"""))
    go(page, "today")
    check("Stage 4a R5: on Today (no stock shown) catching up on others' stock edits is paused", ev(page, "Bundles.interested()") is False)
    ev(page, "openNewShow({})"); page.wait_for_timeout(200)
    check("Stage 4a R5: the gear pop-up (free counts from stock) follows stock edits while open on Today",
          ev(page, "document.querySelector('#sh-search') !== null && Bundles.following()") is True)
    check("Stage 4a R5: ...and can catch up on demand", ev(page, "Bundles.catchUp(2000)") is True)
    ev(page, "closeDynModal()"); page.wait_for_timeout(100)
    check("Stage 4a R5: closing it lets go again", ev(page, "Bundles.following()") is False)
    go(page, "users")
    check("Stage 4a R5: an Admin's Users page (category boxes come from stock) follows stock edits", ev(page, "Bundles.interested()") is True)
    go(page, "catalogue")
    check("Stage 4a R5: back on the catalogue it runs again", ev(page, "Bundles.interested()") is True)
    st4 = lambda: ev(page, "({...Bundles.stats})")
    s4 = st4(); ev(page, "window._inv0 = inventory")
    eid = ev(page, "inventory[3].id")
    check("Stage 4a: an edit saves", ev(page, f"updateAsset('{eid}', {{ remarks: 'Stage 4a edit' }}, 'test')") is True)
    page.wait_for_timeout(300)
    check("Stage 4a F2: after an edit only that asset's row is new, the others are kept as they were",
          ev(page, f"inventory !== _inv0 && inventory.length === _inv0.length && inventory.filter((a, i) => a !== _inv0[i]).map(a => a.id).join() === '{eid}'"))
    s5 = st4()
    check("Stage 4a R5: this tab's own edit shows at once without reading it back",
          ev(page, f"inventory.find(a => a.id === '{eid}').remarks") == "Stage 4a edit" and s5["assetReads"] == s4["assetReads"] and s5["bundleDownloads"] == s4["bundleDownloads"])
    ev(page, "(() => { const i = document.createElement('input'); i.id = 'st4-loc'; i.setAttribute('data-combo', 'location'); i.autocomplete = 'off'; document.body.appendChild(i); })()")
    open_loc = lambda: ev(page, "(() => { const i = document.getElementById('st4-loc'); i.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); const t = document.querySelector('.combo-pop').innerText; Combo.close(); return [Combo.stats.builds.location || 0, t]; })()")
    b1 = open_loc()[0]; b2 = open_loc()[0]
    check("Stage 4a F4: opening the location list again reuses it (no rebuild)", b1 >= 1 and b2 == b1)
    ev(page, f"updateAsset('{eid}', {{ remarks: 'Stage 4a edit 2' }}, 'test')"); page.wait_for_timeout(300)
    check("Stage 4a F4: a remarks edit leaves the location list as it is", open_loc()[0] == b1)
    ev(page, f"updateAsset('{eid}', {{ itemLocation: 'Stage 4a shelf' }}, 'test')"); page.wait_for_timeout(300)
    b3, txt = open_loc()
    check("Stage 4a F4: a location edit rebuilds the location list, with the new place in it", b3 == b1 + 1 and "Stage 4a shelf" in txt)
    ev(page, "document.getElementById('st4-loc').remove()")
    # ===== Stage 4b (R6, F6, F5, F1, M4) =====
    ev(page, "closeModal()"); page.wait_for_timeout(100)
    go(page, "rack")
    # R6: a 40-asset rack saved the old way (1..40). Positions shown are always 1, 2, 3; a move saves as few assets as it can.
    ev(page, """store.commit(Array.from({ length: 40 }, (_, i) => ({ op: 'set', col: 'inventory', id: 's4b-' + i, data: { kind: 'detailed', category: 'S4B Test', brand: 'Test', model: 'Unit',
        internalAssetNo: 'S4B #' + String(i + 1).padStart(2, '0'), itemSpace: 'S4B Space', itemLocation: 'Rack 40', condition: 'Available', qty: 1, rackPos: i + 1, updatedAt: '2026-01-01T00:00:00.000Z' } })))""")
    page.wait_for_function("inventory.filter(a => /^s4b-/.test(a.id)).length === 40")
    ev(page, "window._s4bOrig = store.commit; window._s4bInv = []; store.commit = (ops, o) => { _s4bInv.push(ops.filter(x => x.col === 'inventory').length); return _s4bOrig(ops, o); }; 0")
    order40 = lambda: ev(page, "placedEnts('S4B Space', 'Rack 40').map(e => e.items[0].id)")
    ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 40', 'A:s4b-39', 0); })()"); page.wait_for_timeout(300)
    o = order40()
    check("R6: an old 1..40 rack takes the move (bottom to top) with no conversion step", o[0] == "s4b-39" and o[1] == "s4b-0" and len(o) == 40 and ev(page, "_s4bInv.reduce((a, b) => a + b, 0)") <= 40)
    check("R6: that first move leaves gaps in the stored numbers", ev(page, "(() => { const p = placedEnts('S4B Space', 'Rack 40').map(e => e.pos); return p.every((x, i) => !i || x - p[i - 1] >= 2) && p.every(x => Number.isInteger(x) && x >= 1 && x <= 999); })()"))
    ev(page, "_s4bInv = []"); ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 40', 'A:s4b-20', 0); })()"); page.wait_for_timeout(300)
    check("R6: moving one item to the top of a 40-item rack now saves 1 asset", ev(page, "_s4bInv") == [1] and order40()[:2] == ["s4b-20", "s4b-39"])
    ev(page, "_s4bInv = []"); ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 40', 'A:s4b-5', 20); })()"); page.wait_for_timeout(300)
    check("R6: moving one into the middle saves 1 asset", ev(page, "_s4bInv") == [1] and order40()[20] == "s4b-5")
    # R6 + B6: a Co-Admin's move that needs more than 8 assets goes in parts (8 per part since fix-sync H15, was 9); one that stops part-way leaves the old order, and doing it again finishes it.
    ev(page, """store.commit(Array.from({ length: 15 }, (_, i) => ({ op: 'set', col: 'inventory', id: 's4p-' + String(i).padStart(2, '0'), data: { kind: 'detailed', category: 'S4B Test', brand: 'Test', model: 'Unit',
        internalAssetNo: 'S4P #' + String(i + 1).padStart(2, '0'), itemSpace: 'S4B Space', itemLocation: 'Rack 15', condition: 'Available', qty: 1, rackPos: i + 1, updatedAt: '2026-01-01T00:00:00.000Z' } })))""")
    page.wait_for_function("inventory.filter(a => /^s4p-/.test(a.id)).length === 15")
    order15 = lambda: ev(page, "placedEnts('S4B Space', 'Rack 15').map(e => e.items[0].id)")
    before15 = order15()
    # Saved the way a Co-Admin's is (not trusted: at most 8 assets per part), whoever is signed in here.
    ev(page, "Bundles.setTrusted(() => false); window._s4bParts = []; _s4bInv = []; store._failPart = (p, part) => { _s4bParts.push(part.filter(o => o.col === 'inventory').length); return p === 1; }; 0")
    ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 15', 'A:s4p-14', 0); })()"); page.wait_for_timeout(400)
    ev(page, "store._failPart = null; 0")
    check("R6: a Co-Admin's big rack move is sent in parts of at most 8 assets", ev(page, "_s4bInv[0]") == 15 and ev(page, "_s4bParts")[:2] == [8, 7])
    mid15 = order15()
    check("R6: a rack move that stops part-way keeps the others in order (the moved one part way) and says to press again", [x for x in mid15 if x != "s4p-14"] == before15[:-1]
          and ev(page, "inventory.filter(a => /^s4p-/.test(a.id) && a.rackPos > 15).length") == 8
          and page.locator(".toast.err", has_text="press the same button again").count() >= 1 and ev(page, "new Set(inventory.filter(a => /^s4p-/.test(a.id)).map(a => a.rackPos)).size") == 15)
    ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 15', 'A:s4p-14', 0); })()"); page.wait_for_timeout(400)
    ev(page, "Bundles.setTrusted(() => isAdmin()); 0")
    o15 = order15()
    check("R6: doing the move again finishes it", o15[0] == "s4p-14" and o15[1:] == before15[:-1] and ev(page, "rackOpt.size === 0 || [...rackOpt.keys()].every(id => !/^s4p-/.test(id) || rackPosOf(inventory.find(a => a.id === id)) === inventory.find(a => a.id === id).rackPos)"))
    # A full rack (1..18, no free numbers) has no room to move through: a stop part-way may leave the moved one sharing its old
    # number with a neighbour, but everything still shows in the old order, and pressing again finishes the move.
    ev(page, """store.commit(Array.from({ length: 18 }, (_, i) => ({ op: 'set', col: 'inventory', id: 's4q-' + String(i).padStart(2, '0'), data: { kind: 'detailed', category: 'S4B Test', brand: 'Test', model: 'Unit',
        internalAssetNo: 'S4Q #' + String(i + 1).padStart(2, '0'), itemSpace: 'S4B Space', itemLocation: 'Rack 18', condition: 'Available', qty: 1, rackPos: i + 1, updatedAt: '2026-01-01T00:00:00.000Z' } })))""")
    page.wait_for_function("inventory.filter(a => /^s4q-/.test(a.id)).length === 18")
    order18 = lambda: ev(page, "placedEnts('S4B Space', 'Rack 18').map(e => e.items[0].id)")
    before18 = order18()
    ev(page, "Bundles.setTrusted(() => false); store._failPart = p => p === 1; 0")
    ev(page, "(async () => { try { await rackMoveEnt('S4B Space', 'Rack 18', 'A:s4q-14', 2); } catch (e) {} })()"); page.wait_for_timeout(400)
    ev(page, "store._failPart = null; 0")
    mid18 = order18()
    check("R6: a stopped move in a full rack (no free numbers) still shows the others in order, the moved one between its old and new place",
          [x for x in mid18 if x != "s4q-14"] == [x for x in before18 if x != "s4q-14"] and 2 <= mid18.index("s4q-14") <= 14
          and ev(page, "inventory.filter(a => /^s4q-/.test(a.id) && a.id !== 's4q-14').map(a => a.rackPos).sort((x, y) => x - y).every((p, i, l) => !i || p > l[i - 1])"))
    ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 18', 'A:s4q-14', 2); })()"); page.wait_for_timeout(400)
    ev(page, "Bundles.setTrusted(() => isAdmin()); 0")
    o18 = order18()
    check("R6: ...and pressing again finishes it", o18[2] == "s4q-14" and [x for x in o18 if x != "s4q-14"] == [x for x in before18 if x != "s4q-14"]
          and len(set(ev(page, "inventory.filter(a => /^s4q-/.test(a.id)).map(a => a.rackPos)"))) == 18)
    ev(page, "rackPicture.add('L|S4B Space|Rack 40'); rackState.rack.set('L|S4B Space|Rack 40', true); renderRack()"); page.wait_for_timeout(200)
    pic40 = page.locator(".rack-pic[data-space='S4B Space'][data-loc='Rack 40']")
    nums = pic40.locator(".rack-frame .u-pos").all_inner_texts()
    check("R6: the rack picture numbers the rows 1 to 40 (not the stored numbers)", nums == [str(i) for i in range(1, 41)])
    check("R6: the list's Pos and Place in rack use the same 1, 2, 3", ev(page, "(() => { buildRackNums(); return placedEnts('S4B Space', 'Rack 40').map(e => shownPos(e.items[0])).join(); })()") == ",".join(str(i) for i in range(1, 41)))
    ev(page, "store.commit([{ op: 'set', col: 'inventory', id: 's4b-new', data: { kind: 'detailed', category: 'S4B Test', brand: 'Test', model: 'Unit', internalAssetNo: 'S4B #new', itemSpace: 'S4B Space', itemLocation: 'Rack 40', condition: 'Available', qty: 1 } }])")
    page.wait_for_function("inventory.some(a => a.id === 's4b-new')")
    ev(page, "_s4bInv = []"); ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 40', 'A:s4b-new', 40); })()"); page.wait_for_timeout(300)
    check("R6: placing a new item at the bottom saves 1 asset", ev(page, "_s4bInv") == [1] and order40()[-1] == "s4b-new")
    ev(page, "store.commit([{ op: 'set', col: 'inventory', id: 's4b-un', data: { kind: 'detailed', category: 'S4B Test', brand: 'Test', model: 'Unit', internalAssetNo: 'S4B #un', itemSpace: 'S4B Space', itemLocation: 'Rack 40', condition: 'Available', qty: 1 } }])")
    page.wait_for_function("inventory.some(a => a.id === 's4b-un')")
    if not ev(page, "arrangeOn()"):
        page.click("#view-rack .edit-toggle"); page.wait_for_timeout(200)
    ev(page, "renderRack()"); page.wait_for_timeout(150)
    page.locator(".rack-unplaced [data-rackact=place][data-ek='A:s4b-un']").click(); page.wait_for_selector("#pl-form")
    labs = page.locator("#pl-pos option").all_inner_texts()
    check("R6: Place in rack lists After 1 ... After 41 (the order, not the stored numbers)", labs[1].startswith("After 1 ·") and labs[41].startswith("After 41 ·"))
    page.click("#pl-form [data-close]"); page.wait_for_timeout(100)
    # F6: the move shows before the save comes back, and goes back with a red message if the save fails.
    ev(page, "store.commit = (ops, o) => new Promise(res => setTimeout(res, 1500)).then(() => _s4bOrig(ops, o)); 0")
    pic40.locator(".rack-frame [data-rackact=down][data-ek='A:s4b-20']").click(); page.wait_for_timeout(150)
    check("F6: a rack move shows at once, before the save returns", pic40.locator(".rack-frame .rack-u").nth(1).get_attribute("data-ek") == "A:s4b-20"
          and ev(page, "inventory.find(a => a.id === 's4b-20').rackPos") < ev(page, "inventory.find(a => a.id === 's4b-39').rackPos"))
    check("F6: the arrows stay usable while it saves", pic40.locator(".rack-frame [data-rackact=up][data-ek='A:s4b-20']").is_enabled())
    page.wait_for_timeout(1700)
    check("F6: once saved, the stored order matches what was shown", order40()[:2] == ["s4b-39", "s4b-20"] and ev(page, "rackOpt.size === 0 || [...rackOpt.keys()].every(id => rackPosOf(inventory.find(a => a.id === id)) === inventory.find(a => a.id === id).rackPos)"))
    ev(page, "store.commit = (ops, o) => new Promise((res, rej) => setTimeout(() => rej(Object.assign(new Error('x'), { code: 'permission-denied' })), 300)); 0")
    pic40.locator(".rack-frame [data-rackact=up][data-ek='A:s4b-20']").click(); page.wait_for_timeout(100)
    shown_first = pic40.locator(".rack-frame .rack-u").first.get_attribute("data-ek")
    page.wait_for_timeout(500)
    check("F6: a failed rack move goes back, with a red message", shown_first == "A:s4b-20" and pic40.locator(".rack-frame .rack-u").first.get_attribute("data-ek") == "A:s4b-39"
          and page.locator(".toast.err", has_text="Permission denied").count() >= 1 and ev(page, "rackOpt.size") == 0)
    # F6: a device whose clock is behind saves the same asset after ours came back: its number shows, not ours (no clock compared).
    ev(page, "store.commit = _s4bOrig; 0")
    ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 40', 'A:s4b-20', 0); })()"); page.wait_for_timeout(300)
    ev(page, "store.commit([{ op: 'update', col: 'inventory', id: 's4b-20', data: { rackPos: 998, updatedAt: '2020-01-01T00:00:00.000Z' } }])"); page.wait_for_timeout(400)
    check("F6: a later save from a device with a wrong clock is shown at once, not hidden behind ours", order40()[-1] == "s4b-20"
          and pic40.locator(".rack-frame .rack-u").last.get_attribute("data-ek") == "A:s4b-20" and ev(page, "!rackOpt.has('s4b-20')"))
    ev(page, "(async () => { await rackMoveEnt('S4B Space', 'Rack 40', 'A:s4b-20', 1); })()"); page.wait_for_timeout(300)
    ev(page, "store.commit = _s4bOrig; rackPicture.delete('L|S4B Space|Rack 40'); 0")
    # F6: a shared gear tick shows at once and goes back if the save fails.
    ev(page, "store.commit([{ op: 'set', col: 'shows', id: 'job_s4b', data: { title: 'S4B Crew Show', jobId: 's4b', crewUids: [authUser.uid], status: 'out', showDate: new Date().toLocaleDateString('en-CA'), venue: '', createdBy: myEmail(), createdByName: myName(), createdByUid: authUser.uid, signedOutAt: nowIso(), items: [{ name: 'Cable', qty: 2, accounted: false }, { name: 'Stand', qty: 1, accounted: false }], updatedAt: '2026-01-01T00:00:00.000Z' } }])")
    go(page, "shows"); page.wait_for_function("shows.some(s => s.id === 'job_s4b')")
    ev(page, "showOpen.add('job_s4b'); renderShows()")
    ev(page, "store.commit = (ops, o) => new Promise(res => setTimeout(res, 1200)).then(() => _s4bOrig(ops, o)); 0")
    page.locator("[data-show='job_s4b'][data-i='0']").check(); page.wait_for_timeout(100)
    page.locator("[data-show='job_s4b'][data-i='1']").check(); page.wait_for_timeout(100)
    check("F6: shared ticks show at once, and a second quick tick keeps the first", ev(page, "shows.find(s => s.id === 'job_s4b').items.every(i => !i.accounted)")
          and page.locator("[data-show='job_s4b'][data-i='0']").is_checked() and page.locator("[data-show='job_s4b'][data-i='1']").is_checked() and "2/2 accounted" in page.inner_text(".show-card:has([data-show='job_s4b'])"))
    page.wait_for_timeout(1500)
    check("F6: once saved, the crew's list holds both ticks", ev(page, "store.getDoc('shows', 'job_s4b')")["items"][0]["accounted"] is True and ev(page, "store.getDoc('shows', 'job_s4b')")["items"][1]["accounted"] is True
          and ev(page, "(sharedFlags(shows.find(s => s.id === 'job_s4b')), !(showTickOpt.get('job_s4b') || new Map()).size)"))
    ev(page, "store.commit = (ops, o) => new Promise((res, rej) => setTimeout(() => rej(Object.assign(new Error('x'), { code: 'permission-denied' })), 300)); 0")
    page.locator("[data-show='job_s4b'][data-i='0']").uncheck(); page.wait_for_timeout(100)
    was = page.locator("[data-show='job_s4b'][data-i='0']").is_checked()
    page.wait_for_timeout(500)
    check("F6: a failed tick goes back, with a red message", was is False and page.locator("[data-show='job_s4b'][data-i='0']").is_checked() and page.locator(".toast.err", has_text="Permission denied").count() >= 1)
    ev(page, "store.commit = _s4bOrig; 0")
    # F6: someone with a wrong clock re-ticks a line after our untick came back: their tick shows (no clock compared).
    page.locator("[data-show='job_s4b'][data-i='1']").uncheck(); page.wait_for_timeout(300)
    ev(page, "store.commitPlain([{ op: 'update', col: 'shows', id: 'job_s4b', data: { items: [{ name: 'Cable', qty: 2, accounted: true }, { name: 'Stand', qty: 1, accounted: true }], updatedAt: '2020-01-01T00:00:00.000Z' } }])")
    page.wait_for_timeout(400)
    check("F6: a later tick from a device with a wrong clock is shown at once, not hidden behind ours", page.locator("[data-show='job_s4b'][data-i='1']").is_checked()
          and ev(page, "sharedFlags(shows.find(s => s.id === 'job_s4b'))[1]") is True)
    # F6: the list was signed in meanwhile (the screen still had it out): nothing is saved, so the tick is not shown as saved.
    ev(page, "window._s4bStale = JSON.parse(JSON.stringify(shows.find(s => s.id === 'job_s4b'))); store.commitPlain([{ op: 'update', col: 'shows', id: 'job_s4b', data: { status: 'in', updatedAt: '2026-01-02T00:00:00.000Z' } }])")
    page.wait_for_timeout(200)
    ev(page, "saveSharedTicks(_s4bStale, 1, false)"); page.wait_for_timeout(300)
    check("F6: a tick on a list signed in meanwhile is not shown as saved, and says so", ev(page, "sharedFlags(shows.find(s => s.id === 'job_s4b'))[1]") is True
          and ev(page, "store.getDoc('shows', 'job_s4b')")["items"][1]["accounted"] is True and page.locator(".toast.err", has_text="was not saved").count() >= 1)
    # F5: someone else's tick changes only that row and the counters: no redraw, scroll, open locations and focus stay.
    go(page, "check"); page.wait_for_timeout(250)
    page.click("[data-check-tab=current]"); page.wait_for_timeout(200)
    r0 = ev(page, "curRound() && curRound().id")
    check("F5: an open round to test with", bool(r0))
    ev(page, "(() => { const r = curRound(); roundScope(r).forEach(a => { rackState.check.set(`L|${dv(a.itemSpace) || UNASSIGNED}|${dv(a.itemLocation) || UNASSIGNED}`, true); }); renderCheck(); })()"); page.wait_for_timeout(150)
    tgt = ev(page, "(() => { const b = [...document.querySelectorAll('#check-container .check-box')].find(x => !x.checked); return b ? b.dataset.id : null; })()")
    other = ev(page, f"(() => {{ const b = [...document.querySelectorAll('#check-container .check-box')].find(x => x.dataset.id !== {tgt!r}); return b ? b.dataset.id : null; }})()")
    check("F5: two rows to test with", bool(tgt) and bool(other))
    ev(page, "document.querySelectorAll('#check-container .rack-loc, #check-container .rack-space').forEach(el => { el.dataset.s4b = '1'; }); 0")
    ev(page, "document.querySelector('#view-check').appendChild(Object.assign(document.createElement('div'), { id: 'spacer4b', style: 'height:3000px' })); setScrollY(300); 0"); page.wait_for_timeout(150)
    page.locator(f".check-box[data-id={other!r}]").focus()
    y0 = ev(page, "getScrollY()"); done0 = ev(page, "roundDone(curRound())")
    banner0 = page.inner_text("#check-round")
    ev(page, f"""(() => {{ const r = curRound(); return store.commit([{{ op: 'merge', col: 'checkTicks', id: r.id + '_' + tickShard({tgt!r}, r.shards), data: {{ roundId: r.id, shard: tickShard({tgt!r}, r.shards), last: {tgt!r},
        ticks: {{ [{tgt!r}]: {{ checked: true, at: nowIso(), by: 'farah@example.com', byName: 'Checker Two', byUid: 'u-other' }} }} }} }}]); }})()""")
    page.wait_for_timeout(250)
    row = page.locator(f"#check-container tr:has(.check-box[data-id={tgt!r}])")
    check("F5: another checker's tick shows on that row with their name", row.locator(".check-box").is_checked() and "Checker Two" in row.inner_text() and "is-checked" in (row.get_attribute("class") or ""))
    check("F5: the tree was not redrawn (rows, locations and spaces are the same elements)", ev(page, "[...document.querySelectorAll('#check-container .rack-loc, #check-container .rack-space')].every(el => el.dataset.s4b === '1')"))
    check("F5: scroll position and focus did not move", ev(page, "getScrollY()") == y0 and ev(page, "document.activeElement && document.activeElement.dataset.id") == other)
    check("F5: the counters moved on by one", ev(page, "roundDone(curRound())") == done0 + 1 and banner0 != page.inner_text("#check-round")
          and f"{done0 + 1}/" in page.inner_text(".round-chip.active") )
    page.check("#check-unchecked"); page.wait_for_timeout(150)
    ev(page, f"""(() => {{ const r = curRound(); return store.commit([{{ op: 'merge', col: 'checkTicks', id: r.id + '_' + tickShard({tgt!r}, r.shards), data: {{ ticks: {{ [{tgt!r}]: {{ checked: false, at: nowIso(), by: 'farah@example.com', byName: 'Checker Two', byUid: 'u-other' }} }} }} }}]); }})()""")
    page.wait_for_timeout(250)
    check("F5: with Unchecked only on, an untick brings its row back (full redraw)", page.locator(f"#check-container .check-box[data-id={tgt!r}]").count() == 1)
    page.uncheck("#check-unchecked"); page.wait_for_timeout(100)
    ev(page, "document.getElementById('spacer4b').remove(); setScrollY(0)")
    # M4: the html`` building block escapes values by default and leaves its own markup alone
    check("M4: html`` escapes values, keeps raw() and nested html``, joins arrays", ev(page, "String(html`<b>${'<i>&\"'}</b>${raw('<hr>')}${[html`<u>${'x'}</u>`, '<y>']}${null}${false}`)") == '<b>&lt;i&gt;&amp;&quot;</b><hr><u>x</u>&lt;y&gt;')
    # F1: a change to a list the page does not show does not redraw it; nobody is interrupted while typing or in a pop-up.
    ev(page, "window._f1 = {}; Object.keys(VIEWS).forEach(v => { const d = VIEWS[v], o = d.render; d.render = () => { _f1[v] = (_f1[v] || 0) + 1; o(); }; }); 0")
    go(page, "rack"); page.wait_for_timeout(300)
    showDoc = "{ title: 'F1 Show', status: 'out', showDate: new Date().toLocaleDateString('en-CA'), venue: '', createdBy: myEmail(), createdByName: myName(), createdByUid: authUser.uid, signedOutAt: nowIso(), items: [{ name: 'Cable', qty: 1, accounted: false }] }"
    ev(page, "_f1 = {}; 0")
    ev(page, f"store.commit([{{ op: 'set', col: 'shows', id: 'f1-show-1', data: {showDoc} }}])"); page.wait_for_timeout(400)
    check("F1: a new show sign-out does not redraw Rack Layout (it does not show them)", ev(page, "shows.some(s => s.id === 'f1-show-1')") and ev(page, "_f1.rack || 0") == 0)
    ev(page, "_f1 = {}; 0")
    ev(page, "store.commit([{ op: 'update', col: 'inventory', id: 's4b-0', data: { remarks: 'F1 change', updatedAt: nowIso() } }])"); page.wait_for_timeout(400)
    check("F1: a stock change still redraws Rack Layout", ev(page, "_f1.rack || 0") >= 1)
    ev(page, "showModal({ title: 'F1 test', size: 'sm', body: '<form class=\"form-stack\"><div class=\"field\"><input type=\"text\" id=\"f1-box\"></div></form>' }); 0")
    page.click("#f1-box"); page.keyboard.type("Hel")
    ev(page, "_f1 = {}; 0")
    ev(page, "store.commit([{ op: 'update', col: 'inventory', id: 's4b-0', data: { remarks: 'F1 change 2', updatedAt: nowIso() } }])"); page.wait_for_timeout(400)
    page.keyboard.type("lo")
    check("F1: with a pop-up open, the page under it waits and the typing is kept", ev(page, "_f1.rack || 0") == 0 and page.input_value("#f1-box") == "Hello")
    ev(page, "closeDynModal(); 0"); page.wait_for_timeout(700)
    check("F1: the page catches up once the pop-up closes", ev(page, "_f1.rack || 0") >= 1)
    go(page, "availability"); page.wait_for_timeout(300)
    ev(page, "availTab = 'team'; renderAvailability(); 0"); page.wait_for_timeout(200)
    has_av = page.locator("#av-search").count() == 1
    check("F1: the team roster search box is there to test with", has_av)
    if has_av:
        page.click("#av-search"); page.keyboard.type("Ma")
        page.wait_for_timeout(500)
        ev(page, "_f1 = {}; 0")
        ev(page, f"store.commit([{{ op: 'set', col: 'shows', id: 'f1-show-2', data: {showDoc} }}])"); page.wait_for_timeout(400)
        page.keyboard.type("rc")
        check("F1: typing in a box on the page is not interrupted by an incoming change", ev(page, "document.activeElement && document.activeElement.id") == "av-search"
              and page.input_value("#av-search").lower().startswith("marc") and ev(page, "_f1.availability || 0") == 0)
        ev(page, "document.activeElement.blur(); 0")
        page.wait_for_timeout(700)
        check("F1: the page catches up once the box is left", ev(page, "_f1.availability || 0") >= 1 and ev(page, "shows.some(s => s.id === 'f1-show-2')"))
        # F1: the hold lasts only while the box is in use. Cursor left in the box: someone else's change shows within ~7 s, no click.
        ev(page, "availQuery = ''; renderAvailability(); 0"); page.wait_for_timeout(150)
        page.click("#av-search"); page.keyboard.type("Ma")
        ev(page, "_f1 = {}; 0")
        ev(page, f"store.commit([{{ op: 'set', col: 'shows', id: 'f1-show-3', data: {showDoc} }}])")
        for k in "rcus":
            page.wait_for_timeout(450); page.keyboard.type(k)
        typing_ok = ev(page, "document.activeElement && document.activeElement.id") == "av-search" and ev(page, "_f1.availability || 0") == 0 \
            and page.input_value("#av-search") == "Marcus" and ev(page, "document.activeElement.selectionStart") == 6
        page.wait_for_timeout(7000)
        check("F1: while keys are typed the page waits; with the cursor left in the box it catches up within about 7 s, no click needed",
              typing_ok and ev(page, "_f1.availability || 0") >= 1 and ev(page, "shows.some(s => s.id === 'f1-show-3')"))
        check("F1: ...and the box keeps its text and cursor after that", ev(page, "document.activeElement && document.activeElement.id") == "av-search"
              and page.input_value("#av-search") == "Marcus")
        # F1: leaving the box by pressing a button of the page while a redraw is waiting: the press is not lost.
        ev(page, "_f1 = {}; 0"); page.keyboard.type("x")
        ev(page, f"store.commit([{{ op: 'set', col: 'shows', id: 'f1-show-4', data: {showDoc} }}])"); page.wait_for_timeout(200)
        m0 = ev(page, "availMonth")
        bb = page.locator("[data-av-month='1']").bounding_box()
        page.mouse.move(bb["x"] + bb["width"] / 2, bb["y"] + bb["height"] / 2); page.mouse.down(); page.wait_for_timeout(150); page.mouse.up()
        page.wait_for_timeout(500)
        check("F1: a press on a page button that takes the cursor out of a box does its job in that one press (the redraw waits for it)",
              ev(page, "availMonth") == ev(page, f"addMonths({m0!r}, 1)") and ev(page, "_f1.availability || 0") >= 1)
        ev(page, f"availMonth = {m0!r}; 0")
        # F1 with stage 4a's stock follow-up: a stock change does not redraw a page that shows no stock; only the changed row is new.
        ev(page, "document.activeElement && document.activeElement.blur(); 0"); page.wait_for_timeout(700)
        ev(page, "_f1 = {}; window._inv1 = inventory; 0")
        ev(page, "store.commit([{ op: 'update', col: 'inventory', id: 's4b-0', data: { remarks: 'F1 change 3', updatedAt: nowIso() } }])"); page.wait_for_timeout(500)
        check("F1: a stock change leaves a page without stock alone (no redraw); only the changed asset's row is a new object",
              ev(page, "_f1.availability || 0") == 0 and ev(page, "assetById('s4b-0').remarks") == "F1 change 3"
              and ev(page, "inventory.length === _inv1.length && inventory.filter((a, i) => a !== _inv1[i]).map(a => a.id).join()") == "s4b-0")
        ev(page, "availQuery = ''; renderAvailability(); 0")
    ev(page, "store.commit(['f1-show-1', 'f1-show-2', 'f1-show-3', 'f1-show-4'].map(id => ({ op: 'delete', col: 'shows', id })))"); page.wait_for_timeout(200)
    # ===== Fix round C =====
    if page.is_visible("#app-screen"): logout(page)
    login(page, "admin@showbase.com", stay=True); page.wait_for_timeout(300)
    fm = ev(page, "addMonths(thisMonth(), 3)"); fm2 = ev(page, "addMonths(thisMonth(), 4)")
    ev(page, f"""store.commitPlain(['u-crew', 'u-member'].map(u => ({{ op: 'set', col: 'avail', id: u + '_{fm}', data: {{ uid: u, month: '{fm}', name: u === 'u-crew' ? 'Priya' : 'Marcus',
        casualId: '', avail: ['15', '16'], soft: [], conf: [], withdrawn: [], times: {{}}, updatedAt: nowIso(), updatedBy: 'x' }} }})).concat([
        {{ op: 'set', col: 'jobs', id: 'fixc-1', data: {{ kind: 'show', title: 'FixC Show', date: '{fm}-15', month: '{fm}', start: '10:00', end: '12:00', venue: 'LT2', venues: ['LT2'], notes: '', manpower: [{{ role: 'ST', qty: 3 }}], crew: [], crewUids: [] }} }},
        {{ op: 'set', col: 'jobs', id: 'fixc-2', data: {{ kind: 'maint', title: 'FixC Call', date: '{fm}-16', month: '{fm}', start: '10:00', end: '12:00', venue: '', venues: [], notes: '', manpower: [], crew: [], crewUids: [] }} }}]))""")
    go(page, "availability"); page.click("[data-av-tab=team]"); page.wait_for_timeout(150)
    ev(page, f"availMonth = '{fm}'; renderAvailability()"); page.wait_for_timeout(300)
    page.click("[data-av-tab=shows]"); page.wait_for_timeout(150)
    # K6: a search on the Shows tab (a show name, so no person matches it) leaves the add-person list and "Booking…" working
    page.fill("#av-search", "FixC Show"); page.wait_for_timeout(250)
    grp = page.locator(".job-group", has_text="FixC Show")
    if grp.locator(".job-body").count() == 0: grp.locator(".job-head").click(); page.wait_for_timeout(150)
    grp = page.locator(".job-group", has_text="FixC Show")
    opts = grp.locator("[data-jb-person] option").all_inner_texts()
    check("Fix C K6: with a show searched, '+ Add someone free that day' still lists the free people", any("Priya" in o for o in opts) and any("Marcus" in o for o in opts))
    ev(page, "addPersonToJob(monthJobs.find(j => j.id === 'fixc-1'), 'u-crew', 'ST')"); page.wait_for_timeout(300)
    grp = page.locator(".job-group", has_text="FixC Show")
    check("Fix C K6: ...and adding from it books them", ev(page, "monthJobs.find(j => j.id === 'fixc-1').crewUids.includes('u-crew')"))
    grp.locator("tr", has_text="Priya").locator("[data-jb-day]").click(); page.wait_for_timeout(200)
    check("Fix C K6: 'Booking…' opens the booking pop-up while the search is set", page.is_visible("#dm-form"))
    ev(page, "closeDynModal()"); page.wait_for_timeout(100)
    page.fill("#av-search", ""); page.wait_for_timeout(150)
    # K2: changing a role in the show editor after another booker deleted the show says so, and saves nothing
    ev(page, "addPersonToJob(monthJobs.find(j => j.id === 'fixc-2'), 'u-member', 'SE')"); page.wait_for_timeout(300)
    ev(page, "openJobEditor(monthJobs.find(j => j.id === 'fixc-2'))"); page.wait_for_selector("#je-form")
    ev(page, "store.commitPlain([{ op: 'delete', col: 'jobs', id: 'fixc-2' }])"); page.wait_for_timeout(200)
    page.fill("[data-crew-role='0']", "LX"); page.click("#je-form button[type=submit]"); page.wait_for_timeout(300)
    check("Fix C K2: a role change on a show deleted meanwhile is refused in plain words", page.is_visible("#je-form") and "deleted a moment ago" in page.inner_text("#je-error"))
    ev(page, "closeDynModal()"); page.wait_for_timeout(100)
    # K4: deleting a show whose crew changed since the editor opened is refused; reopened, it deletes and frees everyone
    ev(page, "openJobEditor(monthJobs.find(j => j.id === 'fixc-1'))"); page.wait_for_selector("#je-form")
    ev(page, "addPersonToJob(monthJobs.find(j => j.id === 'fixc-1'), 'u-member', 'ST')"); page.wait_for_timeout(300)
    page.click("#je-delete"); dialog_ok(page); page.wait_for_timeout(300)
    check("Fix C K4: deleting a show someone was booked onto meanwhile is refused", ev(page, "store.getDoc('jobs', 'fixc-1').then(j => !!j && j.crewUids.length === 2)")
          and page.is_visible("#je-form") and "open it again" in page.inner_text("#toast-stack"))
    ev(page, "closeDynModal()"); page.wait_for_timeout(100)
    if ev(page, "!!monthJobs.find(j => j.id === 'fixc-1')"):
        ev(page, "openJobEditor(monthJobs.find(j => j.id === 'fixc-1'))"); page.wait_for_selector("#je-form")
        page.click("#je-delete"); dialog_ok(page); page.wait_for_timeout(400)
    check("Fix C K4: reopened, the delete goes through and both people's day is free again", ev(page, f"""Promise.all([store.getDoc('jobs', 'fixc-1'), store.getDoc('avail', 'u-crew_{fm}'), store.getDoc('avail', 'u-member_{fm}')])
        .then(([j, a, b]) => !j && !a.soft.includes('15') && !b.soft.includes('15'))"""))
    # K5 (a): before the month's shows have loaded here, booking onto a show waits
    ev(page, """(() => { const real = store.watchCol; store.watchCol = function (col, q, cb, e) {
        if (col !== 'jobs' || !q || !q.where || q.where[0][0] !== 'month') return real.apply(this, arguments);
        store.watchCol = real; let first = true;
        return real.call(store, col, q, (...a) => { if (first) { first = false; window._fixcRelease = () => cb(...a); return; } cb(...a); }, e); }; })()""")
    page.click("[data-av-tab=team]"); page.wait_for_timeout(100)
    ev(page, f"availMonth = '{fm2}'; renderAvailability()"); page.wait_for_timeout(200)
    ev(page, "openDayModal(rosterPeople().find(r => r.uid === 'u-member'), '20')"); page.wait_for_selector("#dm-form")
    page.fill("#dm-title", "FixC Early"); page.fill("#dm-start", "1000"); page.fill("#dm-end", "1200")
    combo_pick(page, "#dm-venue", "lt2", "LT2"); page.fill("#dm-role", "ST")
    page.click("#dm-form button[type=submit]"); page.wait_for_timeout(250)
    check("Fix C K5: booking onto a show before that month's shows have loaded waits", "Still loading that month's shows" in ev(page, "(document.getElementById('dm-error') || {}).textContent || ''")
          and not ev(page, "store.getAll('jobs').then(r => r.some(j => j.title === 'FixC Early'))"))
    ev(page, "window._fixcRelease && window._fixcRelease()"); page.wait_for_timeout(200)
    if page.is_visible("#dm-form"): page.click("#dm-form button[type=submit]"); page.wait_for_timeout(300)
    check("Fix C K5: ...and once they have, it books", ev(page, "store.getAll('jobs').then(r => r.some(j => j.title === 'FixC Early' && j.crewUids.includes('u-member')))"))
    if page.is_visible("#dm-form"): ev(page, "closeDynModal()")
    # K7: Today's "Shows this week short of crew" moves with the date
    ev(page, "store.commitPlain([{ op: 'set', col: 'jobs', id: 'fixc-wk', data: { kind: 'show', title: 'FixC Week', date: addDays(7), month: addDays(7).slice(0, 7), start: '10:00', end: '12:00', venue: 'LT2', venues: ['LT2'], notes: '', manpower: [{ role: 'ST', qty: 2 }], crew: [], crewUids: [] } }])")
    go(page, "today"); page.wait_for_timeout(300)
    check("Fix C K7: a show 7 days ahead is not in this week's list", "FixC Week" not in page.inner_text("#today-container"))
    ev(page, "window._RealDate = Date; window.Date = class extends _RealDate { constructor(...a) { if (a.length) super(...a); else super(_RealDate.now() + 864e5); } static now() { return _RealDate.now() + 864e5; } }; renderToday()")
    page.wait_for_timeout(300)
    moved = "FixC Week" in page.inner_text("#today-container")
    ev(page, "window.Date = _RealDate; renderToday()"); page.wait_for_timeout(200)
    check("Fix C K7: the next day (after midnight SGT) it is", moved)
    # ===== Fix round A =====
    toasts_fa = lambda: ev(page, "window._fa || []")
    ev(page, "window._fa = []; window._toast0 = toast; toast = (m, ...r) => { _fa.push(m); return _toast0(m, ...r); }; 0")   # every toast shown, in order
    # H2: an import pressed while stock is still loading would save every row as new over the asset already there
    ev(page, "openImportModal(); window._cu = Bundles.catchUp; Bundles.catchUp = () => Promise.resolve(false); window._inv = inventory; inventory = []; invLoaded = false; 0")
    page.set_input_files("#csv-file-input", p4); page.check("input[name=importMode][value=append]"); page.click("#import-go"); page.wait_for_timeout(600)
    check("Fix A H2: an import while stock is still loading is refused with a plain message", "still loading" in ev(page, "document.getElementById('import-error').textContent"))
    ev(page, "invLoaded = true; Bundles.catchUp = _cu; inventory.length || (inventory = _inv); closeImportModal(true); 0"); page.wait_for_timeout(300)
    check("Fix A H2: ...and the asset keeps its rack position and Designation",
          ev(page, f"store.getDoc('inventory', {ids4[0]!r}).then(a => a.rackPos === 3 && a.designation === 'BD 7')"))
    ev(page, "invLoaded = false; openImportModal(); exportDataCSV(); invLoaded = true; invError = true; openImportModal(); invError = false; 0"); page.wait_for_timeout(200)
    check("Fix A H2: the Import and Export buttons wait for stock too (loading, or failed to load)", not page.is_visible("#import-modal")
          and sum("still loading" in t for t in toasts_fa()) >= 2 and any("stock list couldn't be loaded" in t for t in toasts_fa()))
    # H5: renaming or removing a condition matches assets in this device's stock, so it must hold all of it
    fa_cats = ev(page, "[...new Set(inventory.filter(a => !isGeneral(a)).map(a => a.category))].slice(0, 2)")
    fa_c = [ev(page, f"inventory.find(a => a.category === {c!r} && !isGeneral(a)).id") for c in fa_cats]
    ev(page, "saveConditions([...conditionList, { name: 'Fix A cond', short: 'FixA', color: 'warn', retired: false }], 'Condition added', 'Fix A cond')"); page.wait_for_timeout(300)
    ev(page, f"store.commit({[{'op': 'update', 'col': 'inventory', 'id': i, 'data': {'condition': 'Fix A cond'}} for i in fa_c]!r})"); page.wait_for_timeout(300)
    go(page, "branding"); page.wait_for_timeout(200)
    ev(page, "_fa.length = 0; invLoaded = false; 0")
    page.click("tr[data-cd='Fix A cond'] [data-cd-rename]"); page.click("tr[data-cd='Fix A cond'] [data-cd-rm]"); page.wait_for_timeout(200)
    ev(page, "invLoaded = true; 0")
    check("Fix A H5: rename and remove wait while stock is loading", not page.is_visible("#dlg-form") and sum("still loading" in t for t in toasts_fa()) == 2)
    logout(page); login(page, "coadmin@showbase.com"); page.wait_for_timeout(300)
    ev(page, "if (!window._toast0) { window._toast0 = toast; toast = (m, ...r) => { _fa.push(m); return _toast0(m, ...r); }; } window._fa = []; 0")
    # a Co-Admin with the conditions tool who sees one category only (her stock holds only that one)
    ev(page, f"profile = {{ ...profile, viewCats: [{fa_cats[0]!r}], perm: {{ ...(profile.perm || {{}}), admin: {{ ...((profile.perm || {{}}).admin || {{}}), conditions: true }} }} }}; inventory = inventory.filter(a => a.category === {fa_cats[0]!r}); switchView('branding'); 0")
    page.wait_for_timeout(300)
    page.click("tr[data-cd='Fix A cond'] [data-cd-rename]"); page.wait_for_timeout(300)
    if page.is_visible("#dlg-form"):
        page.fill("#dlg-input", "Fix A cond 2"); page.click("#dlg-ok"); page.wait_for_timeout(500)
    check("Fix A H5: a Co-Admin who can't see every category can't rename a condition (asks for an Admin)", any("Ask an Admin" in t for t in toasts_fa()))
    check("Fix A H5: ...and nothing was renamed, on the list or on the hidden asset", ev(page, "store.getDoc('settings', 'conditions').then(d => d.list.some(c => c.name === 'Fix A cond'))")
          and ev(page, f"store.getDoc('inventory', {fa_c[1]!r}).then(a => a.condition)") == "Fix A cond")
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    ev(page, f"store.commit({[{'op': 'update', 'col': 'inventory', 'id': i, 'data': {'condition': 'Available'}} for i in fa_c]!r})"); page.wait_for_timeout(300)
    # H1: a Co-Admin's 10-unit approval stops after part 1 (8 units On Loan since fix-sync H15, was 9), then the page is reloaded (the rest is lost)
    ev(page, "store.commit(Array.from({ length: 10 }, (_, i) => ({ op: 'set', col: 'inventory', id: 'fa-u' + i, data: { kind: 'detailed', category: 'Fix A Loan', brand: 'Shure', model: 'FA58',"
             " internalAssetNo: 'FA58 #' + (i + 1), serialNo: 'FA' + i, itemSpace: 'Mic Store', itemLocation: 'Shelf 1', condition: 'Available', remarks: '-' } })))"); page.wait_for_timeout(300)
    logout(page); login(page, "coadmin@showbase.com"); page.wait_for_timeout(300)
    ev(page, "if (!window._toast0) { window._toast0 = toast; toast = (m, ...r) => { _fa.push(m); return _toast0(m, ...r); }; } window._fa = []; 0")
    fa_p = ev(page, "inventory.filter(a => a.category === 'Fix A Loan' && a.condition === 'Available').map(a => a.id)")
    check("Fix A H1: 10 Available units to lend", len(fa_p) == 10)
    def fa_loan(lid):
        ev(page, f"store.commitPlain([{{ op: 'set', col: 'loans', id: {lid!r}, data: {{ status: 'requested', items: [{{ name: 'Fix A gear', qty: 10 }}], assigned: [], requestedBy: 'member@showbase.com', requestedByName: 'Marcus', requestedByUid: 'u-member', requestedAt: nowIso(), collectDate: today(), returnDate: today(), reason: 'Fix A', history: [] }} }}])")
        page.wait_for_timeout(300)
    def fa_approve(lid, fail):
        ev(page, f"openLoanApprove(loans.find(l => l.id === {lid!r}))"); page.wait_for_selector("#la-form")
        ev(page, f"""(() => {{ const ins = [...document.querySelectorAll("input[data-combo='loanAsset']")];
            {fa_p!r}.forEach(id => {{ if (ins.some(i => i.dataset.assetId === id)) return; const i = ins.find(i => !i.dataset.assetId); if (!i) return;
                i.value = assetLabel(assetById(id)); i.dispatchEvent(new CustomEvent('combo:pick', {{ bubbles: true, detail: {{ data: assetById(id) }} }})); }}); }})()""")
        ev(page, f"store._failPart = {'p => p === 1' if fail else 'null'}; 0"); page.click("#la-form button[type=submit]"); page.wait_for_timeout(700); ev(page, "store._failPart = null; 0")
    fa_reload = lambda: (ev(page, "unfinishedSaves.clear(); closeModal(); closeDynModal(); 0"), page.wait_for_timeout(200))   # what a reload loses
    fa_on = lambda lid: ev(page, f"{fa_p!r}.filter(id => assetById(id).condition === 'On Loan' && assetById(id).wfRef === {lid!r}).length")
    fa_logs = lambda lid, act: ev(page, f"store.getAll('logs').then(r => r.filter(l => l.ticketId === {lid!r} && l.action === {act!r}).map(l => l.assetId))")
    fa_loan("fa-l1"); fa_approve("fa-l1", True); errors[:] = [e for e in errors if "Connection lost" not in e]; fa_reload()
    check("Fix A H1: (setup) the approval stopped with 8 units On Loan and the loan still waiting", fa_on("fa-l1") == 8 and ev(page, "loans.find(l => l.id === 'fa-l1').status") == "requested")
    ev(page, "openLoanApprove(loans.find(l => l.id === 'fa-l1'))"); page.wait_for_selector("#la-form")
    check("Fix A H1: Approve again shows the 8 units already set aside for this loan, picked", "already set aside" in page.inner_text("#la-form")
          and ev(page, "[...document.querySelectorAll(\"input[data-combo='loanAsset']\")].filter(i => i.dataset.assetId).length") == 8)
    ev(page, "closeDynModal()"); page.wait_for_timeout(150)
    fa_approve("fa-l1", False)
    l1 = ev(page, "loans.find(l => l.id === 'fa-l1')"); la1 = fa_logs("fa-l1", "Loan approved")
    check("Fix A H1: ...and approving finishes it: loan approved with all 10 units, each On Loan and logged once", l1["status"] == "approved" and len(l1["assigned"]) == 10
          and fa_on("fa-l1") == 10 and sorted(la1) == sorted(fa_p) and all(u["prevCondition"] == "Available" for u in l1["assigned"]))
    # Receive stopped part-way and reloaded: pressing it again doesn't log or move the first 8 units a second time
    ev(page, "store.commitPlain([{ op: 'update', col: 'loans', id: 'fa-l1', data: { status: 'returnRequested' } }])"); page.wait_for_timeout(300)
    ev(page, "openLoanReceive(loans.find(l => l.id === 'fa-l1'))"); page.wait_for_selector("#rc-form")
    ev(page, "store._failPart = p => p === 1; 0"); page.click("#rc-form button[type=submit]"); page.wait_for_timeout(700); ev(page, "store._failPart = null; 0")
    errors[:] = [e for e in errors if "Connection lost" not in e]; fa_reload()
    ev(page, "openLoanReceive(loans.find(l => l.id === 'fa-l1'))"); page.wait_for_selector("#rc-form"); page.click("#rc-form button[type=submit]"); page.wait_for_timeout(700)
    check("Fix A H1: Receive pressed again after a stop: loan returned, one 'Loan returned' log per unit",
          ev(page, "store.getDoc('loans', 'fa-l1').then(l => l.status)") == "returned" and sorted(fa_logs("fa-l1", "Loan returned")) == sorted(fa_p))
    # A second approval stops the same way; the borrower can't cancel it alone, a loan manager's Reject puts the units back
    fa_loan("fa-l2"); fa_approve("fa-l2", True); errors[:] = [e for e in errors if "Connection lost" not in e]; fa_reload()
    check("Fix A H1: (setup) a second approval stopped with 8 units set aside", fa_on("fa-l2") == 8)
    logout(page); login(page, "member@showbase.com", stay=True); page.wait_for_timeout(300)
    ev(page, "if (!window._toast0) { window._toast0 = toast; toast = (m, ...r) => { _fa.push(m); return _toast0(m, ...r); }; } window._fa = []; 0")
    ev(page, "cancelLoanRequest(loans.find(l => l.id === 'fa-l2')); 0"); page.wait_for_timeout(300)
    check("Fix A H1: the borrower's Cancel request asks for a loan manager instead (units stay put)", not page.is_visible("#dlg-form")
          and any("Ask a loan manager" in t for t in toasts_fa()) and ev(page, "store.getDoc('loans', 'fa-l2').then(l => l.status)") == "requested")
    logout(page); login(page, "coadmin@showbase.com"); page.wait_for_timeout(300)
    ev(page, "window._rj = rejectLoan(loans.find(l => l.id === 'fa-l2')); 0"); dialog_ok(page, "Not this week"); page.wait_for_timeout(500)
    check("Fix A H1: rejecting it puts the 8 set-aside units back to Available", ev(page, f"{fa_p!r}.every(id => assetById(id).condition === 'Available')")
          and ev(page, "store.getDoc('loans', 'fa-l2').then(l => l.status)") == "rejected")
    # H3: setting On Loan on an asset with an open repair ticket warns first (it went straight to the loan form)
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    tk3 = ev(page, "tickets.find(t => { const a = assetById(t.assetId); return a && !isGeneral(a) && a.condition !== 'On Loan'; }).assetId")
    ev(page, f"window._sel = {{ dataset: {{ id: {tk3!r} }}, value: 'On Loan' }}; changeCondition(_sel); 0"); page.wait_for_timeout(300)
    check("Fix A H3: On Loan on an asset with an open repair ticket warns first, pointing to Maintenance",
          page.is_visible("#dlg-form") and "Maintenance" in page.inner_text(".dialog-layer") and not page.is_visible("#cl-form"))
    page.click("#dlg-cancel"); page.wait_for_timeout(300)
    check("Fix A H3: ...Keep it leaves the condition and the fault flag", ev(page, f"assetById({tk3!r}).condition") != "On Loan" and not ev(page, "!!document.querySelector('#cl-form')"))
    # H3: someone else's ticket and loan, which a Member's lists don't hold: the asset's own marks stop hand changes
    xs3 = ev(page, "inventory.filter(a => a.category === 'Fix A Loan').slice(0, 3).map(a => a.id)")
    ev(page, f"""store.commit([
        {{ op: 'set', col: 'maintenance', id: 't-fa3', data: {{ assetId: {xs3[0]!r}, stage: 'request', requestedByUid: 'u-crew', requestedBy: 'crew@showbase.com', assetLabel: 'FA58 #1', faultDescription: 'Fix A', history: [] }} }},
        {{ op: 'update', col: 'inventory', id: {xs3[0]!r}, data: {{ condition: 'Faulty', faultStatus: 'pending', condBefore: 'Available', wfCol: 'maintenance', wfRef: 't-fa3', wfStep: 'request:1' }} }},
        {{ op: 'set', col: 'loans', id: 'l-fa3', data: {{ status: 'collected', requestedByUid: 'u-crew', requestedBy: 'crew@showbase.com', requestedByName: 'Priya', items: [{{ name: 'FA58', qty: 1 }}], assigned: [{{ assetId: {xs3[1]!r}, label: 'FA58 #2' }}], history: [] }} }},
        {{ op: 'update', col: 'inventory', id: {xs3[1]!r}, data: {{ condition: 'On Loan', wfCol: 'loans', wfRef: 'l-fa3', wfStep: 'approved:1' }} }}])""")
    page.wait_for_timeout(300)
    logout(page); login(page, "member@showbase.com"); page.wait_for_timeout(300)
    # (Marcus given condition edits and catalogue lending for this check)
    ev(page, "profile = { ...profile, editCols: [...(profile.editCols || []), 'condition'], perm: { ...(profile.perm || {}), loans: { ...((profile.perm || {}).loans || {}), catalogue: true } } }; 0")
    check("Fix A H3: (setup) Marcus's lists hold neither", ev(page, f"!openTicketFor({xs3[0]!r}) && !openLoanFor({xs3[1]!r}) && !seesAllTickets() && !seesAllLoans()"))
    ev(page, f"openLogMaintenance({xs3[0]!r})"); page.wait_for_selector("#lm-form"); page.wait_for_timeout(200)
    check("Fix A H3: the fault report won't take an asset with someone else's open ticket",
          "open ticket" in ev(page, "document.getElementById('lm-error').textContent") and ev(page, "document.getElementById('lm-count').textContent") == "0")
    ev(page, "closeDynModal(); 0"); page.wait_for_timeout(150)
    refused = []
    for x, nxt in [(xs3[0], "Available"), (xs3[0], "On Loan"), (xs3[1], "Available")]:
        ev(page, f"window._sel = {{ dataset: {{ id: {x!r} }}, value: {nxt!r} }}; changeCondition(_sel); 0"); page.wait_for_timeout(300)
        refused.append(page.is_visible("#dlg-form") and "can't see" in page.inner_text(".dialog-layer") and not page.is_visible("#cl-form"))
        if page.is_visible("#dlg-ok"): page.click("#dlg-ok"); page.wait_for_timeout(200)
    check("Fix A H3: hand changes (Available, On Loan) on those assets are refused, asking for someone who can see it", all(refused))
    check("Fix A H3: ...and nothing changed", ev(page, f"assetById({xs3[0]!r}).condition === 'Faulty' && assetById({xs3[0]!r}).faultStatus === 'pending' && assetById({xs3[1]!r}).condition === 'On Loan'"))
    check("Fix A H3: a finished loan's leftover mark doesn't count", ev(page, f"hiddenPaperwork(assetById({xs3[2]!r}))") == ""
          and ev(page, "inventory.filter(a => a.wfCol === 'loans' && !['On Loan'].includes(a.condition)).every(a => !hiddenPaperwork(a))"))
    logout(page); login(page, "admin@showbase.com"); page.wait_for_timeout(300)
    # H7: two fault reports on one bulk line (3 + 2 units); confirming and closing the first leaves the second's 2 awaiting confirmation
    g7 = ev(page, "(async () => { const id = store.newId('inventory'); await commitOps([{ op: 'set', col: 'inventory', id, data: { kind: 'general', category: 'Cables', brand: 'Generic', model: 'Fix A cable', qty: 20, condition: 'Available', remarks: '-' } }]); return id; })()")
    page.wait_for_timeout(300)
    ev(page, f"(async () => {{ const v = {{ logType: 'Fault', requestedCondition: '', maintDate: today(), newSpace: '', newLocation: '' }};"
             f" await commitOps(newTicketOps({{ ...assetById({g7!r}) }}, {{ ...v, faultDescription: 'Fix A seven A', faultQty: 3 }}, 'request'));"
             f" await commitOps(newTicketOps({{ ...assetById({g7!r}) }}, {{ ...v, faultDescription: 'Fix A seven B', faultQty: 2 }}, 'request')); }})()")
    page.wait_for_timeout(400)
    q7 = lambda: ev(page, f"[assetById({g7!r}).faultyQty, assetById({g7!r}).faultPendingQty]")
    t7 = "tickets.find(t => t.faultDescription === 'Fix A seven A')"
    ev(page, f"openVerifyModal({t7})"); page.wait_for_selector("#vf-form"); page.fill("#vf-notes", "Fix A"); page.click("#vf-form button[type=submit]"); page.wait_for_timeout(500)
    check("Fix A H7: (setup) 5 faulty, 2 still awaiting confirmation after the first is confirmed", q7() == [5, 2])
    ev(page, f"openResolveModal({t7})"); page.wait_for_selector("#rs-form"); page.click("#rs-form button[type=submit]"); page.wait_for_timeout(500)
    check("Fix A H7: closing the confirmed ticket leaves the other report's 2 units awaiting confirmation", q7() == [2, 2])
    # H6: an exported file, edited and imported again, would add every row as a new asset next to the old ones
    p6 = os.path.join(_tf.gettempdir(), "fixa_h6.csv")
    rows6 = ev(page, "inventoryCsvText(inventory.filter(a => a.category === 'Fix A Loan').slice(3, 7))").split("\n")
    rows6[1] = rows6[1].replace('"Shelf 1"', '"Shelf 2"')
    with open(p6, "w") as f:
        f.write("\n".join(rows6))
    n6 = ev(page, "inventory.length")
    ev(page, "openImportModal()"); page.set_input_files("#csv-file-input", p6); page.check("input[name=importMode][value=append]"); page.click("#import-go")
    page.wait_for_selector("#dlg-form"); msg6 = page.inner_text(".dialog-layer")
    check("Fix A H6: re-importing an exported, edited file warns first, with the count and examples", "look like assets already here" in msg6 and "4 new rows" in msg6 and "same serial no (FA" in msg6)
    page.click("#dlg-cancel"); page.wait_for_timeout(400)
    check("Fix A H6: ...and Cancel adds nothing", ev(page, "inventory.length") == n6 and page.is_visible("#import-modal"))
    ev(page, "closeImportModal(true); 0")
    # ===== Stage 5 (B14, B5) =====
    # booking emails the shows script could not send: the booker is told; an older script's reply shows nothing
    ev(page, "closeModal(); Combo.close(); document.querySelectorAll('.toast').forEach(t => t.remove())")
    ev(page, "bookingMailNotice(undefined); bookingMailNotice({}); bookingMailNotice({ sent: 2, unsent: 0, unsentNames: [] })")
    check("Stage 5 B14: no message when every booking email went out, or the shows script is an older one", page.locator(".toast", has_text="could not be sent").count() == 0)
    ev(page, "toast('Stage 5 short toast', '', 300)"); page.wait_for_timeout(700)
    check("Stage 5 B14: toast takes an optional time to stay", page.locator(".toast", has_text="Stage 5 short toast").count() == 0)
    # through the real reply path (stub transport): the script held two emails back because the limit was used up
    ev(page, """(() => { window.__s5 = []; Roster.useTransport(async p => { window.__s5.push(p.notices.length);
        return { ok: true, months: p.months, emails: { sent: 1, unsent: 2, quotaOut: 2, unsentNames: ['Marcus', '<b>Farah</b>'] } }; }, 100);
        Roster.note({ uid: 'u-crew', month: '2031-03', day: 3, now: 'C' }); Roster.push('2031-03'); })()""")
    try:
        page.wait_for_selector(".toast:has-text('could not be sent')", timeout=8000)
        mail_toast = page.locator(".toast", has_text="could not be sent").first.inner_text()
    except Exception:
        mail_toast = ""
    check("Stage 5 B14: booker sees how many booking emails were not sent and to whom (names as text)",
          mail_toast.startswith("2 booking emails could not be sent (Marcus, <b>Farah</b>)") and "Today's email limit is used up" in mail_toast
          and "not be re-sent" in mail_toast and page.locator(".toast b").count() == 0)
    page.wait_for_timeout(5000)
    check("Stage 5 B14: the warning stays up longer than a normal toast", page.locator(".toast", has_text="could not be sent").count() == 1)
    # P3: it stays until dismissed (the reply can arrive while the app is in the background) and newer toasts don't push it out
    ev(page, "for (let i = 0; i < 6; i++) toast('Stage 5 filler ' + i)")
    check("Stage 5 P3: the email warning is not pushed out by newer messages (they still keep only 4)",
          page.locator(".toast", has_text="could not be sent").count() == 1 and page.locator(".toast", has_text="Stage 5 filler").count() == 4)
    page.wait_for_timeout(5500)
    check("Stage 5 P3: ...it stays past 10 s, until dismissed", page.locator(".toast", has_text="could not be sent").count() == 1
          and page.locator(".toast", has_text="Stage 5 filler").count() == 0)
    page.locator(".toast", has_text="could not be sent").locator(".toast-x").click()
    check("Stage 5 P3: ...its close button dismisses it", page.locator(".toast", has_text="could not be sent").count() == 0)
    # a booking still waiting from the last visit (resume) gets the same warning; a failure the script can't explain says "may"
    rk5 = ev(page, "'sb_shows_pending_' + authUser.uid")
    ev(page, f"""(() => {{ document.querySelectorAll('.toast').forEach(t => t.remove()); window.__s5 = [];
        localStorage.setItem({rk5!r}, JSON.stringify({{ months: ['2031-04'], notices: [{{ uid: 'u-crew', month: '2031-04', day: 4, now: 'C' }}] }}));
        Roster.useTransport(async p => {{ window.__s5.push(p.notices.length); return {{ ok: true, months: p.months, emails: {{ sent: 0, unsent: 1, quotaOut: 0, unsentNames: ['Marcus'] }} }}; }}, 100);
        Roster.resume(true); }})()""")
    try:
        page.wait_for_selector(".toast:has-text('could not be sent')", timeout=8000)
        mail_toast = page.locator(".toast", has_text="could not be sent").first.inner_text()
    except Exception:
        mail_toast = ""
    check("Stage 5 B14: a booking resumed at opening also warns; an unexplained failure says the limit MAY be used up",
          ev(page, "window.__s5.join()") == "1" and mail_toast.startswith("1 booking email could not be sent (Marcus)") and "may be used up" in mail_toast)
    # P4: each notice carries the time it was made (t), so the script can tell a re-send from the same day booked again
    ev(page, """(() => { window.__s5t = null; Roster.useTransport(async p => { window.__s5t = p.notices; return { ok: true, months: p.months }; }, 100);
        Roster.note({ uid: 'u-crew', month: '2031-05', day: 5, now: 'C' }); Roster.push('2031-05'); })()""")
    try: page.wait_for_function("!!window.__s5t", timeout=5000)
    except Exception: pass
    check("Stage 5 P4: each booking notice sent to the shows script carries the time it was made",
          ev(page, "!!window.__s5t && window.__s5t.length === 1 && typeof window.__s5t[0].t === 'number' && Math.abs(Date.now() - window.__s5t[0].t) < 60000 && window.__s5t[0].day === 5"))
    ev(page, "Roster.useTransport(null); document.querySelectorAll('.toast').forEach(t => t.remove())")
    # B5: a finished round keeps its totals; its lines go in part records beside it (auditLines/{roundId}_{n})
    go(page, "check"); page.wait_for_timeout(200)
    sp = ev(page, """(() => { const lines = Array.from({ length: 5000 }, (_, i) => ({ id: 'a' + i, label: 'SM58 #' + i + ' (Internal 10' + i + ')', model: 'Shure SM58 Vocal Microphone',
        category: 'Wired Mics', location: 'Rack ' + (i % 40), condition: 'Available', qty: 1, checked: i % 3 > 0, by: 'Farah', at: '2026-11-20T09:15:00.000Z' }));
        const parts = splitLines(lines);
        return [parts.length, Math.max(...parts.map(p => jsonBytes(p))), JSON.stringify([].concat(...parts)) === JSON.stringify(lines), jsonBytes(lines)]; })()""")
    check("Stage 5 B5: a 5,000-asset round's lines are cut into parts well under 1 MiB each, nothing lost", sp[0] >= 2 and sp[1] <= 600000 and sp[2] and sp[3] > 1048576)
    ev(page, "store.commit([{ op: 'set', col: 'audits', id: 'aud-s5a', data: { name: 'S5 parts', venue: 'Warehouse', status: 'open', shards: 1, startedBy: 'x', startedByName: 'X', startedAt: new Date().toISOString() } }])")
    page.wait_for_timeout(300)
    fin = ev(page, """(async () => { const r = audits.find(a => a.id === 'aud-s5a'); const n = roundScope(r).length;
        await finishRound(r, true);
        const d = await store.getDoc('audits', 'aud-s5a'), p = await store.getDoc('auditLines', 'aud-s5a_0');
        return { n, status: d.status, parts: d.summary.parts, inline: 'items' in d.summary, total: d.summary.total, lines: p && p.items.length, rid: p && p.roundId }; })()""")
    check("Stage 5 B5: finishing saves totals in the round and the lines in a part record", fin["n"] > 0 and fin["status"] == "closed" and fin["parts"] == 1 and not fin["inline"]
          and fin["total"] == fin["n"] and fin["lines"] == fin["n"] and fin["rid"] == "aud-s5a")
    page.click("[data-check-tab=history]")
    try: page.wait_for_selector("#check-history tr:has-text('S5 parts')", timeout=4000)
    except Exception: pass
    ev(page, "window.__s5reads = 0; window.__s5get = store.getDoc; store.getDoc = (c, id) => { if (c === 'auditLines') window.__s5reads++; return window.__s5get(c, id); }")
    srow = page.locator("#check-history tr", has_text="S5 parts")
    srow.locator("[data-hist=view]").click(); page.wait_for_selector("#dyn-modal")
    check("Stage 5 B5: History opens the round with its lines read from the parts", page.locator("#dyn-modal .data-table tbody tr").count() == fin["n"])
    with page.expect_download() as dl5:
        page.click("#vr-pdf")
    check("Stage 5 B5: ...the PDF too, without reading the parts again", open(dl5.value.path(), "rb").read(5) == b"%PDF-" and ev(page, "window.__s5reads") == 1)
    ev(page, "store.getDoc = window.__s5get; closeDynModal()")
    srow.locator("[data-hist=delete]").click(); dialog_ok(page); page.wait_for_timeout(300)
    check("Stage 5 B5: deleting the round from History deletes its parts", ev(page, "store.getDoc('auditLines', 'aud-s5a_0')") is None and ev(page, "store.getDoc('audits', 'aud-s5a')") is None)
    check("Stage 5 B5: a round finished before (lines inside the record) still opens", ev(page, "roundLines({ id: 'x', summary: { total: 1, checked: 1, items: [{ label: 'Old line' }] } }).then(l => l[0].label)") == "Old line"
          and ev(page, "roundLines({ id: 'y', summary: { total: 0, checked: 0 } }).then(l => l.length)") == 0)
    # the connection drops during the finish: it is one batch, so nothing is saved, the round stays open, and pressing again completes it
    ev(page, """(() => { const t5 = roundScope({ venue: 'Warehouse' })[0].id; window.__s5tick = t5;
        return store.commit([{ op: 'set', col: 'audits', id: 'aud-s5d', data: { name: 'S5 retry', venue: 'Warehouse', status: 'open', shards: 1, startedAt: new Date().toISOString() } },
        { op: 'set', col: 'checkTicks', id: 'aud-s5d_0', data: { roundId: 'aud-s5d', shard: 0, last: t5, ticks: { [t5]: { checked: true, at: '2026-11-20T09:00:00Z', by: 'x', byName: 'X', byUid: 'u' } } } }]); })()""")
    page.wait_for_timeout(300)
    ev(page, "syncTicks()")
    try: page.wait_for_function("!!checks['aud-s5d_' + window.__s5tick]", timeout=3000)
    except Exception: pass
    rt = ev(page, """(async () => { const real = store.commit; let n = 0;
        store.commit = (ops, o) => ops.some(x => x.col === 'auditLines') && !n++ ? Promise.reject(Object.assign(new Error('Connection lost'), { code: 'unavailable' })) : real(ops, o);
        let msg = ''; try { await finishRound(audits.find(a => a.id === 'aud-s5d'), true); } catch (e) { msg = friendlyError(e); }
        const mid = { msg, status: (await store.getDoc('audits', 'aud-s5d')).status, part: !!(await store.getDoc('auditLines', 'aud-s5d_0')), tick: !!(await store.getDoc('checkTicks', 'aud-s5d_0')) };
        await finishRound(audits.find(a => a.id === 'aud-s5d'), true);
        store.commit = real;
        const d = await store.getDoc('audits', 'aud-s5d'), p = await store.getDoc('auditLines', 'aud-s5d_0');
        return { ...mid, after: d.status, parts: d.summary.parts, lines: p ? p.items.length : 0, total: d.summary.total, verified: d.summary.checked }; })()""")
    check("Stage 5 B5: a finish that fails half way saves nothing (round open, ticks kept, no parts) and says why",
          rt["status"] == "open" and not rt["part"] and rt["tick"] and "No connection" in rt["msg"])
    check("Stage 5 B5: ...pressing again finishes it with every line and the tick", rt["after"] == "closed" and rt["parts"] == 1 and rt["lines"] == rt["total"] > 0 and rt["verified"] == 1)
    ev(page, "store.commit([{ op: 'delete', col: 'audits', id: 'aud-s5d' }, { op: 'delete', col: 'auditLines', id: 'aud-s5d_0' }])")
    # old database rules (no part records yet): the batch with parts is refused; a round that fits is saved the old way
    ev(page, """(() => { window.__s5commit = store.commit; store.commit = (ops, o) => ops.some(x => x.col === 'auditLines')
        ? Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })) : window.__s5commit(ops, o); })()""")
    ev(page, """store.commit([{ op: 'set', col: 'audits', id: 'aud-s5b', data: { name: 'S5 old rules', venue: 'Warehouse', status: 'open', shards: 1, startedAt: new Date().toISOString() } },
        { op: 'set', col: 'checkTicks', id: 'aud-s5b_0', data: { roundId: 'aud-s5b', shard: 0, last: 'demo-1', ticks: {} } }])""")
    page.wait_for_timeout(300)
    old = ev(page, """(async () => { await finishRound(audits.find(a => a.id === 'aud-s5b'), true); const d = await store.getDoc('audits', 'aud-s5b');
        return { status: d.status, items: (d.summary.items || []).length, total: d.summary.total, parts: d.summary.parts || 0, part: !!(await store.getDoc('auditLines', 'aud-s5b_0')) }; })()""")
    check("Stage 5 B5 old rules: a round that fits is saved the old way (lines inside the round)", old["status"] == "closed" and old["items"] == old["total"] > 0 and old["parts"] == 0 and not old["part"])
    # ...and one too big for one record is not finished: a plain message, the round and its ticks kept
    ev(page, """store.commit(Array.from({ length: 25 }, (_, i) => ({ op: 'set', col: 'inventory', id: 's5big' + i, data: { kind: 'detailed', category: 'Cables', brand: 'Generic', model: 'XLR',
        itemSpace: 'S5 Big Store', itemLocation: 'Shelf ' + i + ' ' + 'x'.repeat(30000), condition: 'Available', qty: 1 } })).concat([
        { op: 'set', col: 'audits', id: 'aud-s5c', data: { name: 'S5 too big', venue: 'S5 Big Store', status: 'open', shards: 1, startedAt: new Date().toISOString() } },
        { op: 'set', col: 'checkTicks', id: 'aud-s5c_0', data: { roundId: 'aud-s5c', shard: 0, last: 's5big1', ticks: { s5big1: { checked: true, at: '', by: 'x', byName: 'X', byUid: 'u' } } } }]))""")
    page.wait_for_timeout(500)
    big5 = ev(page, """(async () => { let msg = ''; try { await finishRound(audits.find(a => a.id === 'aud-s5c'), true); } catch (e) { msg = e.message; }
        const d = await store.getDoc('audits', 'aud-s5c'), t = await store.getDoc('checkTicks', 'aud-s5c_0');
        return { msg, status: d.status, tick: !!(t && t.ticks.s5big1) }; })()""")
    check("Stage 5 B5 old rules: a round too big for one record says the new rules must be published, and keeps the round and its ticks",
          "new database rules are published" in big5["msg"] and big5["status"] == "open" and big5["tick"])
    ev(page, """(() => { store.commit = window.__s5commit; return store.commit([{ op: 'delete', col: 'audits', id: 'aud-s5b' }, { op: 'delete', col: 'audits', id: 'aud-s5c' },
        { op: 'delete', col: 'checkTicks', id: 'aud-s5c_0' }].concat(Array.from({ length: 25 }, (_, i) => ({ op: 'delete', col: 'inventory', id: 's5big' + i })))); })()""")
    page.wait_for_timeout(400)
    # P5: two people finish the same round. The second one's save is refused (the round is closed): they are told it was
    # already finished and by whom, not that the database rules need publishing, and the first one's results stay
    ev(page, "document.querySelectorAll('.toast').forEach(t => t.remove()); store.commit([{ op: 'set', col: 'audits', id: 'aud-s5e', data: { name: 'S5 twice', venue: 'Warehouse', status: 'open', shards: 1, startedAt: new Date().toISOString() } }])")
    page.wait_for_timeout(300)
    ev(page, """(() => { window.__s5r = { ...audits.find(a => a.id === 'aud-s5e') };     // still open on the second person's screen
        window.__s5commit = store.commit;
        store.commit = (ops, o) => ops.some(x => x.col === 'audits' && x.id === 'aud-s5e' && x.op === 'update')
            ? Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })) : window.__s5commit(ops, o);
        return window.__s5commit([{ op: 'update', col: 'audits', id: 'aud-s5e', data: { status: 'closed', closedBy: 'farah@x', closedByName: 'Farah', closedAt: new Date().toISOString(),
            summary: { total: 9, checked: 9, discrepancies: 0, parts: 0 } } }]); })()""")
    page.wait_for_timeout(200)
    ev(page, "(() => { window.__p5 = finishRound(window.__s5r); return 1; })()")
    dialog_ok(page)
    try: page.wait_for_selector(".toast:has-text('already finished')", timeout=4000)
    except Exception: pass
    p5 = ev(page, """(async () => { await window.__p5; const d = await store.getDoc('audits', 'aud-s5e');
        const silent = await finishRound(window.__s5r, true).then(() => 'ok', e => e.message);
        return { toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join('|'), by: d.closedByName, total: d.summary.total, inline: 'items' in d.summary, silent }; })()""")
    check("Stage 5 P5: finishing a round someone else just finished says so, by whom (not to publish rules); their results stay",
          "already finished by Farah" in p5["toast"] and "rules" not in p5["toast"] and p5["by"] == "Farah" and p5["total"] == 9 and not p5["inline"])
    check("Stage 5 P5: ...and Start new round over it carries on without an error", p5["silent"] == "ok")
    # someone without History access can't read a closed round at all: that refusal also means it was finished
    ev(page, "document.querySelectorAll('.toast').forEach(t => t.remove()); window.__s5get = store.getDoc; store.getDoc = (c, id) => c === 'audits' && id === 'aud-s5e' ? Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })) : window.__s5get(c, id)")
    ev(page, "(() => { window.__p5 = finishRound(window.__s5r); return 1; })()")
    dialog_ok(page)
    try: page.wait_for_selector(".toast:has-text('already finished')", timeout=4000)
    except Exception: pass
    p5b = ev(page, "(async () => { await window.__p5; store.getDoc = window.__s5get; const d = await store.getDoc('audits', 'aud-s5e'); return { toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join('|'), by: d.closedByName, inline: 'items' in d.summary }; })()")
    check("Stage 5 P5: ...also when the round can't be read back (no History access): told it was finished, nothing overwritten",
          "already finished by someone else" in p5b["toast"] and "rules" not in p5b["toast"] and p5b["by"] == "Farah" and not p5b["inline"])
    ev(page, "store.commit = window.__s5commit; document.querySelectorAll('.toast').forEach(t => t.remove()); store.commit([{ op: 'delete', col: 'audits', id: 'aud-s5e' }])")
    # P6: before the stock list has loaded (or when it failed) a round can't be finished or started: its scope would be empty
    t6 = ev(page, "roundScope({ venue: 'Warehouse' })[0].id")
    ev(page, f"""store.commit([{{ op: 'set', col: 'audits', id: 'aud-s5f', data: {{ name: 'S5 early', venue: 'Warehouse', status: 'open', shards: 1, startedAt: new Date().toISOString() }} }},
        {{ op: 'set', col: 'checkTicks', id: 'aud-s5f_0', data: {{ roundId: 'aud-s5f', shard: 0, last: {t6!r}, ticks: {{ [{t6!r}]: {{ checked: true, at: '', by: 'x', byName: 'X', byUid: 'u' }} }} }} }}])""")
    page.wait_for_timeout(300)
    p6 = ev(page, """(async () => { checkTab = 'current'; selectedRound = 'aud-s5f'; invLoaded = false; renderCheck();
        const banner = $('check-round').textContent, chip = $('check-rounds').textContent;
        let msg = ''; try { await finishRound(audits.find(a => a.id === 'aud-s5f'), true); } catch (e) { msg = e.message; }
        await Promise.race([finishRound(audits.find(a => a.id === 'aud-s5f')), new Promise(ok => setTimeout(ok, 1500))]);
        const asked = !!$('dlg-cancel'); if (asked) $('dlg-cancel').click();      // (an app without the fix asks to confirm)
        const shown = [...document.querySelectorAll('.toast')].map(t => t.textContent).join('|');
        invLoaded = true; invError = true; renderCheck();
        const banner2 = $('check-round').textContent;
        let msg2 = ''; try { await finishRound(audits.find(a => a.id === 'aud-s5f'), true); } catch (e) { msg2 = e.message; }
        const d = await store.getDoc('audits', 'aud-s5f'), t = await store.getDoc('checkTicks', 'aud-s5f_0');
        return { banner, chip, msg, shown, asked, banner2, msg2, status: d.status, tick: !!(t && t.ticks[Object.keys(t.ticks)[0]]) }; })()""")
    check("Stage 5 P6: while the stock is loading the round banner shows no counts (no 0 / 0)",
          "Loading stock" in p6["banner"] and "records verified" not in p6["banner"] and "0/0" not in p6["chip"] and "S5 early" in p6["banner"])
    check("Stage 5 P6: Finish round refuses with a plain message while the stock is loading, or failed to load",
          "still loading" in p6["msg"] and "still loading" in p6["shown"] and not p6["asked"] and "couldn't be loaded" in p6["msg2"] and "not loaded" in p6["banner2"])
    check("Stage 5 P6: ...the round stays open with its ticks", p6["status"] == "open" and p6["tick"])
    ev(page, "invError = false; invLoaded = false; closeDynModal(); startCheckRound()")
    page.wait_for_selector("#nr-form")
    page.select_option("#nr-venue", "Warehouse")
    page.fill("#nr-name", "S5 early start")
    page.click("#nr-form button[type=submit]")
    page.wait_for_timeout(300)
    nr6 = ev(page, "(async () => ({ err: $('nr-error').textContent, made: audits.some(a => a.name === 'S5 early start'), open: (await store.getDoc('audits', 'aud-s5f')).status }))()")
    check("Stage 5 P6: Start new round refuses too, and leaves the open round alone", "still loading" in nr6["err"] and not nr6["made"] and nr6["open"] == "open")
    ev(page, "closeDynModal(); invLoaded = true; invError = false; renderCheck()")
    page.wait_for_timeout(200)
    check("Stage 5 P6: ...once the stock is there the counts come back", "records verified" in ev(page, "$('check-round').textContent"))
    ev(page, "store.commit([{ op: 'delete', col: 'audits', id: 'aud-s5f' }, { op: 'delete', col: 'checkTicks', id: 'aud-s5f_0' }])")
    page.wait_for_timeout(200)
    ev(page, "document.querySelectorAll('.toast').forEach(t => t.remove())")
    # ===== Fix round D (Y5) =====
    # Y5: the equipment pick list (loans, show sign-out) is rebuilt when an Admin changes which conditions count as retired.
    yid = ev(page, "inventory.find(a => !isGeneral(a)).id")
    ev(page, "applyConditions({ list: [...conditionList.filter(c => !isBuiltinCondition(c.name)), { name: 'Y5 Spare', short: 'Y5', color: 'neutral', retired: false }] }); 0")
    ev(page, f"commitOps([{{ op: 'update', col: 'inventory', id: '{yid}', data: {{ model: 'Y5 Unique', condition: 'Y5 Spare' }} }}])"); page.wait_for_timeout(300)
    ev(page, "(() => { const i = document.createElement('input'); i.id = 'y5-eq'; i.setAttribute('data-combo', 'equipment'); i.autocomplete = 'off'; document.body.appendChild(i); })()")
    open_eq = lambda: ev(page, "(() => { const i = document.getElementById('y5-eq'); i.value = 'Y5 Unique'; i.dispatchEvent(new Event('input', { bubbles: true })); const p = document.querySelector('.combo-pop'), t = p.hidden ? '' : p.innerText; Combo.close(); return t; })()")
    y5_before = open_eq()
    ev(page, "applyConditions({ list: [...conditionList.filter(c => !isBuiltinCondition(c.name) && c.name !== 'Y5 Spare'), { name: 'Y5 Spare', short: 'Y5', color: 'neutral', retired: true }] }); 0")
    y5_after = open_eq()
    check("Fix D Y5: an asset in a condition that counts as in use is offered in the equipment list", "Y5 Unique" in y5_before)
    check("Fix D Y5: ...and once that condition counts as retired the list is rebuilt without it", "Y5 Unique" not in y5_after)
    ev(page, "document.getElementById('y5-eq').remove(); applyConditions(settings.conditions); 0")

    # ===== Fix round B (H4, H8, H9, H10, H11, H12) =====
    # H4: nothing of one person's work carries over to the next sign-in on this device
    ev(page, "unfinishedSaves.set('fb-test', [{ op: 'update', col: 'loans', id: 'x', data: {} }]); window.__fbSent = []; Roster.useTransport(async p => { __fbSent.push([authUser && authUser.uid, p.months.slice()]); return { ok: true }; }, 60000); Roster.push('2031-03'); accessSel = 'u-member'; accessDraft = { role: 'Admin' }; accessBase = '{}'; accessQuery = 'zz'; 0")
    ev(page, "window.__fbGetAll = store.getAll; store.getAll = (...a) => new Promise(r => setTimeout(() => r(__fbGetAll.apply(store, a)), 600)); loadFinishedLoans(true); 0")
    logout(page); login(page, "member@showbase.com", stay=True); page.wait_for_timeout(900)
    ev(page, "store.getAll = __fbGetAll; Roster.flush()"); page.wait_for_timeout(200)
    check("Fix B H4: sign-out drops the last person's unfinished saves and access-editor draft", ev(page, "unfinishedSaves.size === 0 && accessSel === null && accessDraft === null && accessQuery === ''"))
    check("Fix B H4: ...their waiting Shows Sheet redraw is not sent with the next person's sign-in, and stays saved for them", ev(page, "__fbSent.length") == 0 and ev(page, "!!localStorage.getItem('sb_shows_pending_u-admin')"))
    check("Fix B H4: ...and a 'load older' answer that arrives after sign-out is dropped", ev(page, "oldLoansAt === 0 && oldLoans.length === 0"))
    ev(page, "localStorage.removeItem('sb_shows_pending_u-admin'); Roster.useTransport(null)")
    # H8: the older-shows copy never wins over the live lists, and Sign in from it reads the list first
    go(page, "shows")
    ev(page, "store.commitPlain([{ op: 'set', col: 'shows', id: 'fbA', data: { title: 'FB old own', status: 'out', showDate: addDays(-90), createdByUid: 'u-member', items: [{ name: 'SM58', qty: 1, accounted: false }], history: [] } },"
             " { op: 'set', col: 'shows', id: 'fbB', data: { title: 'FB old crew', jobId: 'job-zz', crewUids: ['u-member'], status: 'out', showDate: addDays(-90), createdByUid: 'u-admin', items: [{ name: 'XLR', qty: 2, accounted: false }], history: [] } }])")
    page.wait_for_timeout(200); ev(page, "loadOlderShows(true)"); page.wait_for_timeout(300)
    ev(page, "store.commitPlain([{ op: 'update', col: 'shows', id: 'fbA', data: { items: [{ name: 'SM58', qty: 1, accounted: false }, { name: 'DI box', qty: 1, accounted: false }] } },"
             " { op: 'update', col: 'shows', id: 'fbB', data: { items: [{ name: 'XLR', qty: 2, accounted: false }, { name: 'Gaffer', qty: 1, accounted: false }] } }])")
    page.wait_for_timeout(300)
    check("Fix B H8: a live list wins over the older-shows copy", ev(page, "shows.find(s => s.id === 'fbA').items.length") == 2)
    nlogs = lambda: ev(page, "store.getAll('logs').then(r => r.length)")
    n8 = nlogs()
    ev(page, "window._si = signInShow(shows.find(s => s.id === 'fbB')); 0"); dialog_ok(page); page.wait_for_timeout(400)
    d8 = ev(page, "store.getDoc('shows', 'fbB')")
    check("Fix B H8: Sign in from a list known only from the older copy writes nothing (no log either) when it changed, and shows the added line",
          d8["status"] == "out" and len(d8["items"]) == 2 and ev(page, "shows.find(s => s.id === 'fbB').items.length") == 2 and nlogs() == n8)
    ev(page, "window._si = signInShow(shows.find(s => s.id === 'fbB')); 0"); dialog_ok(page); page.wait_for_timeout(400)
    d8 = ev(page, "store.getDoc('shows', 'fbB')")
    check("Fix B H8: ...pressed again it signs in with every line, and the list and its saved copy say signed in",
          d8["status"] == "in" and len(d8["items"]) == 2 and ev(page, "shows.find(s => s.id === 'fbB').status") == "in"
          and ev(page, "Bundles.cachedList(store, oldKey('shows'), async () => []).then(r => r.rows.find(s => s.id === 'fbB').status)") == "in")
    ev(page, "store.commitPlain([{ op: 'set', col: 'shows', id: 'fbC', data: { title: 'FB signed in', jobId: 'job-zz', crewUids: ['u-member'], status: 'in', showDate: today(), createdByUid: 'u-member', items: [{ name: 'XLR', qty: 1, accounted: true }], history: [] } }])")
    n8 = nlogs()
    msg8 = ev(page, "new Promise(res => addGear({ id: 'fbC', title: 'FB signed in' }, [{ name: 'Gaffer', qty: 1 }], res))")
    check("Fix B H8: adding gear to a list signed in meanwhile is refused whole (no line, no log)",
          msg8 == "This list has already been signed in." and len(ev(page, "store.getDoc('shows', 'fbC')")["items"]) == 1 and nlogs() == n8)
    # H9: a page that uses stock waits for it
    logout(page)
    ev(page, "(() => { window.__fbWI = Bundles.watchInventory; Bundles.watchInventory = (s, o, cb, e) => __fbWI(s, o, (...a) => setTimeout(() => cb(...a), 1200), e); })()")
    login(page, "coadmin@showbase.com", stay=True); go(page, "check"); page.wait_for_timeout(100)
    waiting9 = not ev(page, "invLoaded") and page.locator("#view-check > .lists-wait-note").count() == 1 and not page.locator("#view-check button:has-text('Finish round')").first.is_visible()
    page.wait_for_timeout(1500)
    check("Fix B H9: Inventory Check shows Loading… until stock arrives (no Finish round over 0 of 0), then draws",
          waiting9 and ev(page, "invLoaded") and page.locator("#view-check > .lists-wait-note").count() == 0)
    ev(page, "Bundles.watchInventory = __fbWI; 0")
    # H10: entries sharing one time are all reached with "Load older"
    logout(page); login(page, "admin@showbase.com", stay=True)
    ev(page, "(() => { const ops = []; for (let i = 0; i < 60; i++) ops.push({ op: 'set', col: 'logs', id: 'fb-same-' + String(i).padStart(2, '0'), data: { at: '2001-01-01T00:00:00.000Z', action: 'Fix B same time', by: 'x' } });"
             " for (let i = 0; i < 5; i++) ops.push({ op: 'set', col: 'logs', id: 'fb-older-' + i, data: { at: '2000-12-31T00:00:0' + i + '.000Z', action: 'Fix B older', by: 'x' } }); return store.commitPlain(ops); })()")
    ev(page, "startLogs()"); page.wait_for_function("logs.length >= 50", timeout=5000)
    ev(page, "(async () => { for (let k = 0; k < 60 && !logNoMore; k++) { while (logLoading) await new Promise(r => setTimeout(r, 50)); await loadOlderLogs(); } })()"); page.wait_for_timeout(300)
    check("Fix B H10: paging Log History to the end shows every entry once, also 60 sharing one time",
          ev(page, "logs.filter(l => /^fb-(same|older)-/.test(l.id)).length") == 65 and ev(page, "logs.length === new Set(logs.map(l => l.id)).size && logNoMore"))
    # H11: one version for every file; no change markers from a mixed set; a failed start-up says so; a new version is offered
    check("Fix B H11a: every app script and stylesheet this page loaded carries ?v=<version>",
          ev(page, "[...document.querySelectorAll('script[src], link[rel=stylesheet]')].map(e => e.src || e.href).filter(u => u.startsWith(location.origin)).every(u => u.endsWith('?v=' + APP_VERSION))"))
    upd = "The app is updating on this device. Reload the page and try again."
    got = ev(page, """(async () => { window.STORE_KNOWS_FV = false; let m = '';
        try { Fv.union('x'); } catch (e) { m = e.message; }
        const r = await commitOps([{ op: 'read', reads: [['shows', 'fbA']], build: () => [] }]).then(() => 'saved', e => e.message);
        window.STORE_KNOWS_FV = true; return [m, r]; })()""")
    check("Fix B H11b: with an older store.js, no change marker or read step is made", got == [upd, upd])
    check("Fix B H11b: ...with this load's files they work as before", ev(page, "Fv.union('x').__fv") == "union")
    up = browser.new_page(); up.route(re.compile(r".*/js/rack\.js.*"), lambda r: r.abort()); up.goto(BASE); up.wait_for_timeout(1500)
    check("Fix B H11c: a file that did not load shows 'The app is updating' with a Reload button", up.locator("#update-card").is_visible() and up.locator("#update-reload").is_visible())
    up.close()
    up = browser.new_page(); up.goto(BASE); up.wait_for_selector("#login-screen:not(.hidden)")
    up.evaluate("setTimeout(() => { null.x }, 0)"); up.wait_for_timeout(300)
    check("Fix B H11c: a stray error while the sign-in screen is up leaves it as it is", up.is_visible("#login-screen") and up.locator("#update-card").count() == 0)
    up.close()
    ev(page, """(() => { window.__fbFetch = window.fetch; window.fetch = (u, o) => String(u).includes('js/version.js') ? Promise.resolve(new Response('var APP_VERSION = "99.0.0";')) : __fbFetch(u, o); })()""")
    ev(page, "document.dispatchEvent(new Event('visibilitychange'))"); page.wait_for_timeout(200)
    no_bar = page.locator("#update-bar").count() == 0
    ev(page, "checkNewVersion(true)"); page.wait_for_timeout(300)
    check("Fix B H11d: no version check by itself in demo; asked, a newer version on the site shows the Reload bar (no reload by itself)",
          no_bar and page.locator("#update-bar").is_visible() and "new version" in page.inner_text("#update-bar") and page.is_visible("#app-screen"))
    ev(page, "window.fetch = __fbFetch; document.getElementById('update-bar').remove()")
    # H12: Admins see a sign-up stamped by a phone whose clock is 15 minutes slow
    go(page, "users"); page.wait_for_timeout(300)
    ev(page, "store.commitPlain([{ op: 'set', col: 'peopleCopy', id: 'all', data: { rows: Object.fromEntries(users.map(u => { const { id, ...d } = u; return [id, d]; })), mark: new Date().toISOString(), builtAt: new Date().toISOString(), n: users.length } }])")
    page.wait_for_timeout(300)
    ev(page, "(() => { const t = new Date(Date.now() - 15 * 60000).toISOString(); return store.commitPlain([{ op: 'set', col: 'users', id: 'fb-slow', data: { ...newPendingProfile('slow@showbase.com', 'Slow Clock', 'C20999'), createdAt: t, updatedAt: t } }]); })()")
    page.wait_for_timeout(400)
    check("Fix B H12: a sign-up stamped by a phone 15 minutes slow shows for the Admin, once", ev(page, "users.filter(u => u.id === 'fb-slow').length") == 1)
    # ===== Integration (H14) =====
    # H14: the person who started a job's shared list but was taken off the crew is offered no ticks and no "+ Add gear"
    # (the rules refuse them those saves); they can still sign the list in, which the rules allow.
    if page.is_visible("#app-screen"): logout(page)
    login(page, "member@showbase.com", stay=True); page.wait_for_timeout(300)
    ev(page, "store.commitPlain([{ op: 'set', col: 'shows', id: 'job_h14', data: { title: 'H14 Show', showDate: today(), venue: 'LT1', status: 'out', jobId: 'h14', crewUids: ['u-crew'],"
             " items: [{ name: 'H14 Mic', qty: 2, accounted: true }, { name: 'H14 Stand', qty: 1, accounted: false }], createdBy: 'member@showbase.com', createdByName: 'Marcus', createdByUid: 'u-member',"
             " signedOutAt: nowIso(), updatedAt: nowIso() } }])")
    go(page, "shows"); page.wait_for_timeout(300)
    page.click("[data-show-toggle='job_h14']"); page.wait_for_timeout(200)
    h14card = page.locator(".show-card", has=page.locator("[data-show-toggle='job_h14']"))
    check("H14: the starter of a shared list who is off the crew gets no ticks, Tick all or + Add gear, only Sign In",
          h14card.locator("input[type=checkbox]").count() == 0 and h14card.locator("[data-show-add], [data-show-all]").count() == 0
          and h14card.locator("[data-signin='job_h14']").count() == 1 and "only sign it in" in h14card.inner_text())
    h14card.locator("[data-signin='job_h14']").click(); dialog_ok(page); page.wait_for_timeout(400)
    h14 = ev(page, "store.getDoc('shows', 'job_h14')")
    check("H14: ...and signing it in works, with the crew's ticks (1 missing)", h14["status"] == "in" and h14["missingCount"] == 1)
    check("no console / page errors, no native dialogs", not errors)
    if errors:
        print("\n".join(errors[:10]))
    browser.close()

passed = sum(1 for _, ok in results if ok)
print(f"\n{passed}/{len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
