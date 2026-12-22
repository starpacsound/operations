"""v6.9 / v7.0 browser checks in offline demo mode (?demo): Settings panels, publish months, softbook alerts.
Run:  python3 -m http.server 8765 --directory public   then   python3 tests/e2e_v70.py"""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
results, errors = [], []


def check(name, cond):
    results.append((name, bool(cond))); print(("PASS " if cond else "FAIL ") + name)


def login(page, email):
    page.click(f"[data-demo='{email}']")
    page.wait_for_selector("#app-screen:not(.hidden)")
    page.wait_for_selector("#view-today:not(.hidden)", timeout=5000)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/opt/pw-browsers/chromium", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, color_scheme="dark")
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.goto(BASE); page.wait_for_selector("#login-screen:not(.hidden)")
    login(page, "admin@showbase.com")
    page.click(".nav-item[data-view=branding]"); page.wait_for_selector("#cr-list")
    check("Settings has Crew roles, Colours and Shows Google Sheet panels", page.is_visible("#cr-save") and page.is_visible("#col-save") and page.is_visible("#shs-save"))
    page.fill("#cr-list", "SE\nFOH\nMON"); page.click("#cr-save"); page.wait_for_timeout(300)
    check("saving roles replaces the list everywhere", page.evaluate("crewRoles().join()") == "SE,FOH,MON" and page.evaluate("crewRoleChoices().join()") == "SE,FOH,MON")
    page.fill("#cr-list", "SE\nWAYTOOLONGROLENAME"); page.click("#cr-save")
    check("a role over 12 characters is refused", "12 characters" in page.inner_text("#cr-error"))
    page.fill("#shs-url", "not a sheet"); page.click("#shs-save")
    check("a bad Sheet link is refused", "doesn't look like" in page.inner_text("#shs-error"))
    page.fill("#shs-url", "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0"); page.click("#shs-save"); page.wait_for_timeout(300)
    check("a Sheet link is saved as its id", page.evaluate("settings.app.showsSheetId") == "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789")
    page.evaluate("document.querySelector('[data-col-key=S]').value = '#112233'; document.querySelector('[data-col-key=S]').dispatchEvent(new Event('input'))")
    page.click("#col-save"); page.wait_for_timeout(300)
    check("saved roster colours are applied at once", page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--av-s').trim()") == "#112233")
    check("Sheet colours are saved too", page.evaluate("settings.app.sheetColors.TBC") == "#ff9900")
    page.click("#col-reset"); page.wait_for_timeout(300)
    check("Back to the standard colours clears them", page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--av-s').trim()") != "#112233")

    # publish / hide a month
    page.click(".nav-item[data-view=availability]"); page.wait_for_timeout(200)
    page.click("[data-av-tab=team]"); page.wait_for_timeout(200)
    page.evaluate("availMonth = '2027-03'; renderAvailability()"); page.wait_for_timeout(300)
    check("a Jan 2027+ month shows as hidden with a Publish button", "is hidden" in page.inner_text("#avail-container") and page.locator("[data-av-publish='2027-03']").count() == 1)
    page.click("[data-av-publish='2027-03']"); page.wait_for_timeout(300)
    check("Publish makes it visible to members", page.evaluate("monthPublished('2027-03')") is True and page.evaluate("memberBlind('2027-03')") is False)
    page.evaluate("availMonth = '2026-12'; renderAvailability()"); page.wait_for_timeout(200)
    check("months before 2027 have no Publish bar", page.locator("[data-av-publish]").count() == 0)

    # softbook alert on Today
    page.evaluate("store.commitPlain([{ op: 'set', col: 'alerts', id: 'al1', data: { uid: 'u-member', name: 'Marcus', month: '2099-01', day: '10', titles: 'Jazz Night', at: new Date().toISOString() } }])")
    page.click(".nav-item[data-view=today]"); page.wait_for_timeout(500)
    check("Admin sees the softbook change alert on Today", "Marcus" in page.inner_text("#today-container") and page.locator("[data-softalert-x='al1']").count() == 1)
    page.click("[data-softalert-x='al1']"); page.wait_for_timeout(400)
    check("the X closes it", page.locator("[data-softalert='al1']").count() == 0)
    check("...and it is remembered in the person's own record", page.evaluate("store.getDoc('prefs', 'u-admin').then(d => (d.dismissed || []).includes('al1'))"))
    # per-show crew editor: status, own call times, intern, gear note, Confirm all
    page.click(".nav-item[data-view=availability]"); page.wait_for_timeout(200)
    page.click("[data-av-tab=team]"); page.wait_for_timeout(300)
    jid = page.evaluate("store.getAll('jobs').then(r => { const j = r.filter(x => x.kind === 'show' && (x.crew || []).length).sort((a, b) => b.date.localeCompare(a.date))[0]; return j ? j.id : null; })")
    page.evaluate(f"store.getAll('jobs').then(r => {{ const j = r.find(x => x.id === '{jid}'); availMonth = j.month; renderAvailability(); watchMonthJobs(); }})"); page.wait_for_timeout(400)
    page.evaluate(f"store.getDoc('jobs', '{jid}').then(j => openJobEditor(j))"); page.wait_for_selector("#je-form")
    check("the show editor lists status, call times, intern and gear note per person", page.locator("[data-crew-st]").count() >= 1 and page.locator("[data-crew-ct]").count() >= 1 and page.locator("[data-crew-intern]").count() >= 1 and page.locator("[data-crew-gear]").count() >= 1)
    page.click("#je-confirm-all"); page.wait_for_timeout(100)
    check("Confirm all sets every person to Confirmed", all(v == "C" for v in page.evaluate("[...document.querySelectorAll('[data-crew-st]')].map(x => x.value)")))
    page.fill("[data-crew-ct='0']", "Setup/1430-1830, Strike/2200-0000"); page.check("[data-crew-intern='0']"); page.fill("[data-crew-gear='0']", "x2 HH")
    page.fill("#je-sheetnote", "musician bringing own KB"); page.fill("#je-gearplan", "4x SM58\n2x DI box")
    page.click("#je-form button[type=submit]"); page.wait_for_timeout(300)
    if page.is_visible("#dlg-form"): page.click("#dlg-ok")        # "Update for everyone?" when several people are booked
    page.wait_for_timeout(400)
    j = page.evaluate(f"store.getDoc('jobs', '{jid}')")
    c0 = j["crew"][0]
    check("each person's status, call times, intern and gear note are saved on the show", c0.get("st") == "C" and len(c0.get("ct", [])) == 2 and c0["ct"][0]["label"] == "Setup" and c0.get("intern") is True and c0.get("gear") == "x2 HH")
    check("the line under the show and the gear pre-list are saved", j.get("sheetNote") == "musician bringing own KB" and j.get("gearPlan") == ["4x SM58", "2x DI box"])
    page.evaluate(f"store.getDoc('jobs', '{jid}').then(j => openJobEditor(j))"); page.wait_for_selector("#je-form")
    page.fill("[data-crew-ct='0']", "not a time"); page.click("#je-form button[type=submit]"); page.wait_for_timeout(200)
    check("a bad call time is refused in plain words", "not a call time" in page.inner_text("#je-error"))
    page.click("[data-close]"); page.wait_for_timeout(100)
    page.reload(); page.wait_for_selector("#login-screen:not(.hidden)")
    check("no console or page errors", not errors)
    browser.close()

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)}/{len(results)} v7.0 browser checks passed")
for e in errors[:5]: print("ERR", e[:200])
sys.exit(1 if bad else 0)
