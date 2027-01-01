"""Browser checks for v7.3.6 in demo mode: the phone's Back button, Tab inside pop-ups, tablet tables, the fifth weekday; for v7.3.7: a lent item stays lent, Maintenance in progress.
Run: python3 tests/e2e_v736.py "http://127.0.0.1:8766/index.html?demo"   (needs CHROME or Playwright's own browser)"""
import os, sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
results, errors = [], []


def check(name, ok):
    results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name)


def login(page, who, view=None):
    page.click(f"[data-demo='{who}@showbase.com']"); page.wait_for_selector("#app-screen:not(.hidden)"); page.wait_for_timeout(250)
    if view: page.evaluate(f"switchView('{view}')"); page.wait_for_timeout(250)


def fresh(browser, w=1280, h=900):
    ctx = browser.new_context(bypass_csp=True, viewport={"width": w, "height": h}); page = ctx.new_page(); page.set_default_timeout(8000)
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.on("dialog", lambda d: (errors.append("native dialog: " + d.message), d.dismiss()))
    page.goto("about:blank"); page.goto(URL); page.wait_for_selector("#login-screen:not(.hidden)")
    return ctx, page


def back(page):
    page.evaluate("history.back()"); page.wait_for_timeout(200)


def in_app(page): return page.url.startswith("http") and page.is_visible("#app-screen")


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)

    # ---------- the phone's Back button ----------
    ctx, page = fresh(browser, 390, 800)
    login(page, "member", "maintenance")
    n = page.evaluate("history.length")
    page.evaluate("openLogMaintenance()"); page.wait_for_selector("#lm-form"); page.wait_for_timeout(100)
    back(page)
    check("Back closes an empty pop-up and stays in the app", in_app(page) and page.locator("#dyn-modal").count() == 0 and page.evaluate("currentView") == "maintenance")
    page.evaluate("openLogMaintenance()"); page.wait_for_selector("#lm-form"); page.click("#lm-desc"); page.keyboard.type("Hums on channel 3"); page.wait_for_timeout(100)
    back(page)
    check("Back with something typed asks first", in_app(page) and "Discard what you typed?" in page.inner_text("#dialog-host") and page.input_value("#lm-desc") == "Hums on channel 3")
    back(page)
    check("Back on that question keeps editing", in_app(page) and page.locator("#dialog-host > *").count() == 0 and page.input_value("#lm-desc") == "Hums on channel 3")
    back(page); page.click("#dlg-ok"); page.wait_for_timeout(500)
    check("Discard closes the form", page.locator("#dyn-modal").count() == 0 and in_app(page))
    check("the extra step is taken away again", not page.evaluate("!!(history.state && history.state.layer)"))
    page.evaluate("openLogMaintenance()"); page.wait_for_selector("#lm-form"); page.click("#dyn-modal .icon-btn[data-close]"); page.wait_for_timeout(500)
    check("closed with the cross: no step is left behind, however often", page.locator("#dyn-modal").count() == 0 and not page.evaluate("!!(history.state && history.state.layer)"))
    page.evaluate("openLogMaintenance()"); page.wait_for_timeout(80); page.evaluate("closeDynModal(); switchView('loans')"); page.wait_for_timeout(600)
    check("a save that closes the pop-up and opens another page stays on that page", page.evaluate("currentView") == "loans" and page.evaluate("location.hash") == "#loans")
    page.evaluate("closeDynModal(); openLogMaintenance(); closeDynModal(); openLogMaintenance()"); page.wait_for_timeout(500)
    check("one pop-up after another: still open", page.locator("#lm-form").count() == 1 and page.evaluate("history.state.layer") == 1)
    back(page); check("...and one Back closes it", page.locator("#dyn-modal").count() == 0 and in_app(page))
    page.evaluate("document.getElementById('app-screen').classList.add('nav-open')"); page.wait_for_timeout(100); back(page)
    check("Back closes the menu", in_app(page) and not page.evaluate("document.getElementById('app-screen').classList.contains('nav-open')"))
    page.evaluate("uiConfirm({ title: 'Sure?' }).then(v => window._ans = v); 0"); page.wait_for_timeout(100); back(page)
    check("Back on a question means no", page.evaluate("window._ans") is False and in_app(page))
    page.evaluate("document.getElementById('app-screen').classList.add('nav-open')"); page.wait_for_timeout(80)
    page.evaluate("switchView('guides'); gdOpenReader({ id: 'x', name: 'Test guide', updated: Date.now() }).catch(() => 0); 0"); page.wait_for_timeout(500)
    was = page.is_visible("#gd-reader"); back(page)
    check("a guide opened from the menu: one Back closes it and leaves no step behind", was and not page.is_visible("#gd-reader") and in_app(page) and not page.evaluate("!!(history.state && (history.state.layer || history.state.gd))"))
    page.evaluate("switchView('maintenance')"); page.wait_for_timeout(300)
    page.wait_for_timeout(500); back(page); page.wait_for_timeout(400)
    check("with nothing open, Back leaves as before", page.url == "about:blank")
    ctx.close()

    ctx, page = fresh(browser, 390, 800)
    login(page, "member", "loans"); page.evaluate("openLoanRequest()"); page.wait_for_selector("#dyn-modal"); page.wait_for_timeout(100)
    page.evaluate("doSignOut()"); page.wait_for_selector("#login-screen:not(.hidden)"); page.wait_for_timeout(700)
    check("signed out with a pop-up open: no step and no page name left for the next person", page.evaluate("location.hash === '' && !(history.state && history.state.layer)"))
    login(page, "member"); check("...who starts on Today", page.evaluate("currentView") == "today")
    page.evaluate("openLogMaintenance()"); page.wait_for_selector("#lm-form"); page.wait_for_timeout(700)
    check("Report a fault from Today: the stock can be searched and the conditions are there", page.evaluate("invLoaded && inventory.length > 0 && document.querySelectorAll('#lm-cond option').length === CONDITIONS.length && document.querySelector('#lm-cond').value === 'Faulty'"))
    ctx.close()

    # ---------- Tab stays inside ----------
    ctx, page = fresh(browser)
    login(page, "admin", "maintenance")
    page.evaluate("openLogMaintenance()"); page.wait_for_selector("#lm-form"); page.wait_for_timeout(150)
    inside = "document.getElementById('dyn-modal').contains(document.activeElement)"
    ok = True
    for _ in range(45): page.keyboard.press("Tab"); ok = ok and page.evaluate(inside)
    check("45 times Tab never leaves the pop-up", ok)
    ok = True
    for _ in range(25): page.keyboard.press("Shift+Tab"); ok = ok and page.evaluate(inside)
    check("...nor Shift+Tab", ok)
    page.evaluate("closeDynModal(); uiConfirm({ title: 'Sure?' }); 0"); page.wait_for_timeout(100)
    ok = True
    for _ in range(6): page.keyboard.press("Tab"); ok = ok and page.evaluate("document.getElementById('dialog-host').contains(document.activeElement)")
    check("...nor on a question", ok)
    page.keyboard.press("Escape"); page.wait_for_timeout(100); page.keyboard.press("Tab"); page.keyboard.press("Tab")
    check("with nothing open Tab works as always", page.evaluate("document.activeElement !== document.body"))

    # ---------- tablets: buttons in view ----------
    page.set_viewport_size({"width": 768, "height": 1024})
    away = """[...document.querySelectorAll('.view:not(.hidden) .table-scroll button')].filter(b => { const r = b.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < 0); }).length"""
    for v in ("check", "maintenance", "users"):
        page.evaluate(f"switchView('{v}')"); page.wait_for_timeout(300)
        check(f"768 px, {v}: every button of the tables is in view", page.evaluate(away) == 0)
    ctx.close()

    # ---------- the fifth weekday ----------
    # (the months of 2038, which has 2027's calendar: days that are past are never planned, so months of 2027 would fail this from February 2027)
    ctx, page = fresh(browser)
    login(page, "member", "availability")
    r = page.evaluate("""(() => { const prev = { month: '2038-02', avail: ['06', '13', '20', '27', '01'], times: { '27': '14:00-23:00' }, own: true };
        const a = multiDayPlan('2038-05', null, prev, 'last'), b = multiDayPlan('2038-03', null, prev, 'last'), c = multiDayPlan('2038-08', null, { ...prev, month: '2038-05', avail: ['29', '22'] }, 'last');
        return [a.left, a.add.map(x => x[0]), b.left, c.left]; })()""")
    check("a fifth Saturday that last month didn't have is named, not dropped in silence", r[0] == ["29"] and "22" in r[1] and "29" not in r[1])
    check("...only for weekdays that were marked, and not when last month had a fifth one", r[2] == [] and r[3] == [])
    r = page.evaluate("""(() => { const prev = { month: '2038-01', avail: ['02', '09', '16', '23', '30', '31'], times: {}, own: true };
        const a = multiDayPlan('2038-02', null, prev, 'last'), b = multiDayPlan('2038-05', null, { ...prev, month: '2038-01', avail: ['30', '29'] }, 'last');
        return [a.lost, a.add.map(x => x[0]), b.lost]; })()""")
    check("last month's fifth Saturday that this month doesn't have is named too", r[0] == ["30", "31"] and r[1] == ["06", "13", "20", "27"])
    check("...and only the weekday that has no fifth one", r[2] == ["29"])
    ctx.close()

    # ---------- a check report from the Catalogue belongs to the open round ----------
    ctx, page = fresh(browser)
    login(page, "member", "catalogue")
    r = page.evaluate("""(async () => { const off = !listOn.has('audits'), rows = await store.getAll('audits', { where: [['status', '==', 'open']] }), o = rows[0];
        const a = inventory.find(x => o.scopeType === 'item' ? inItemScope(x, o.category, o.model) : inVenue(x, o.venue)), b = inventory.find(x => rows.every(q => q.scopeType === 'item' ? !inItemScope(x, q.category, q.model) : !inVenue(x, q.venue)));
        return [off, (await roundOf(a)).id === o.id, b ? await roundOf(b) : null]; })()""")
    check("a check report sent from the Asset Catalogue is counted in its open round", r == [True, True, None])

    # ---------- a typed reason isn't dropped by one Back ----------
    page.evaluate("(() => { window._q = 'open'; uiConfirm({ title: 'Why?', input: { label: 'Reason' } }).then(v => { window._q = v; }); })()")
    page.fill("#dlg-input", "a long reason"); page.wait_for_timeout(100)
    page.evaluate("history.back()"); page.wait_for_timeout(400)
    check("Back on a question with a typed reason: it stays and says so", page.input_value("#dlg-input") == "a long reason" and "once more" in page.inner_text("#dlg-err"))
    page.mouse.click(5, 5); page.evaluate("history.back()"); page.wait_for_timeout(400)
    check("...the second Back leaves it", page.evaluate("window._q") is False and page.locator("#dlg-input").count() == 0)
    ctx.close()

    # ---------- v7.3.7: a lent item reported and repaired stays lent ----------
    ctx, page = fresh(browser)
    login(page, "admin", "maintenance"); page.wait_for_timeout(500)
    on = page.evaluate("(inventory.find(a => !isGeneral(a) && a.condition === 'Available' && !a.faultStatus) || {}).id")
    page.evaluate("id => openCatalogueLoan(assetById(id), () => {})", on); page.fill("#cl-who", "Wei Ling"); page.click("#cl-form button[type=submit]"); page.wait_for_timeout(500)
    lent = page.evaluate("id => [assetById(id).condition, !!openLoanFor(id)]", on)
    page.evaluate("id => openLogMaintenance(id)", on); page.wait_for_selector("#lm-form")
    check("a fault form doesn't offer On Loan: only a loan makes an item lent", "On Loan" not in page.evaluate("[...document.querySelectorAll('#lm-cond option')].map(o => o.value)"))
    page.fill("#lm-desc", "Crackles"); page.check("input[name=lm-mode][value=confirm]"); page.click("#lm-form button[type=submit]"); page.wait_for_timeout(500)
    bad = page.evaluate("id => assetById(id).condition", on)
    page.evaluate("id => openResolveModal(tickets.find(t => t.assetId === id && t.stage === 'confirmed'))", on); page.wait_for_selector("#rs-form"); page.click("#rs-form button[type=submit]"); page.wait_for_timeout(500)
    if page.locator("#rs-form").count() and page.locator("#rs-notes").count(): page.fill("#rs-notes", "Soldered"); page.click("#rs-form button[type=submit]"); page.wait_for_timeout(500)
    check("a lent item that is reported and repaired goes back to On Loan, not to Available", lent == ["On Loan", True] and bad == "Faulty" and page.evaluate("id => [assetById(id).condition, !!openLoanFor(id)]", on) == ["On Loan", True])

    # "Set back to On Loan" left on the screen while the loan is received: nothing is saved (the unit would be On Loan with no loan)
    on2 = page.evaluate("(inventory.find(a => !isGeneral(a) && a.condition === 'Available' && !a.faultStatus && !openLoanFor(a.id)) || {}).id")
    page.evaluate("id => openCatalogueLoan(assetById(id), () => {})", on2); page.fill("#cl-who", "Jun"); page.click("#cl-form button[type=submit]"); page.wait_for_timeout(500)
    page.evaluate("id => updateAsset(id, { condition: 'Available' })", on2); page.wait_for_timeout(300)
    page.evaluate("id => openCatalogueLoan(assetById(id), () => {})", on2); page.wait_for_selector("#dlg-ok")
    page.evaluate("id => openLoanReceive(openLoanFor(id))", on2); page.wait_for_selector("#rc-form"); page.evaluate("document.querySelector('#rc-form button[type=submit]').click()"); page.wait_for_timeout(500)
    page.click("#dlg-ok"); page.wait_for_timeout(500)
    check("...and 'Set back to On Loan' pressed after the loan was received changes nothing", page.evaluate("id => !openLoanFor(id) && assetById(id).condition === 'Available'", on2))

    # ---------- v7.3.7: Settings > Maintenance ----------
    page.evaluate("switchView('branding')"); page.wait_for_selector("#upkeep-panel")
    page.fill("#upkeep-back", "3:30 PM"); page.click("[data-upkeep=now]"); page.click("#dlg-ok"); page.wait_for_timeout(500)
    check("Maintenance: an Admin goes on working, with a bar, and booking is paused", page.is_visible("#upkeep-bar") and page.locator("#upkeep-screen").count() == 0 and page.evaluate("settings.app.bookingPaused === true"))
    cover = page.evaluate("""(() => { const was = profile.role; profile.role = 'Member'; Upkeep.sync(); const el = document.getElementById('upkeep-screen');
        const r = [!!el, el ? el.innerText : '', document.getElementById('app-screen').inert]; profile.role = was; Upkeep.sync(); return [...r, !!document.getElementById('upkeep-screen'), document.getElementById('app-screen').inert]; })()""")
    check("...everybody else sees the message with the time, and the page under it can't be used", cover[0] and "Maintenance in progress" in cover[1] and "3:30 PM" in cover[1] and cover[2])
    check("...and nothing stays locked for an Admin", cover[3] is False and cover[4] is False)
    page.click("#upkeep-off"); page.wait_for_selector("#dlg-ok"); page.click("#dlg-ok"); page.wait_for_timeout(500)
    check("Finish: the bar goes and booking is open again", page.locator("#upkeep-bar").count() == 0 and page.evaluate("!settings.app.bookingPaused && settings.app.maint.on === false"))
    ctx.close()

    check("no errors on the pages", not errors)
    if errors: print("\n".join(errors[:6]))
    browser.close()

passed = sum(1 for _, ok in results if ok)
print(f"\n{passed}/{len(results)} v7.3.6 and v7.3.7 checks passed")
sys.exit(0 if passed == len(results) else 1)
