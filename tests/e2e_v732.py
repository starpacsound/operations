"""Browser checks for v7.3.2 in demo mode: saving, sign-out on shared devices, gear pre-list, crew details, venues.
Run: python3 tests/e2e_v732.py "http://127.0.0.1:8766/index.html?demo"   (needs CHROME or Playwright's own browser)"""
import os, sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
results, errors = [], []


def check(name, ok):
    results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name)


def login(page, who, view=None):
    page.click(f"[data-demo='{who}@showbase.com']"); page.wait_for_selector("#app-screen:not(.hidden)"); page.wait_for_timeout(250)
    if view: page.click(f".nav-item[data-view={view}]"); page.wait_for_timeout(250)


def logout(page):
    page.evaluate("doSignOut()"); page.wait_for_selector("#login-screen:not(.hidden)")


def toasts(page): return page.evaluate("(document.getElementById('toast-stack') || {}).innerText || ''")


def fresh(browser, w=1280, h=900):
    ctx = browser.new_context(bypass_csp=True, viewport={"width": w, "height": h}); page = ctx.new_page(); page.set_default_timeout(8000)
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.on("dialog", lambda d: (errors.append("native dialog: " + d.message), d.dismiss()))
    page.goto(URL); page.wait_for_selector("#login-screen:not(.hidden)")
    return ctx, page


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)
    # ---------- saving ----------
    ctx, page = fresh(browser)
    check("the PDF maker waits until a PDF is made", page.evaluate("!window.jspdf") and page.evaluate("loadPdfMaker().then(() => !!window.jspdf.jsPDF)"))
    login(page, "admin", "catalogue")
    n0 = page.evaluate("inventory.length")
    page.evaluate("window._c = store.commit; store.commit = async (...a) => { await new Promise(r => setTimeout(r, 700)); return _c.apply(store, a); }; openAddItemModal()")
    page.wait_for_selector("#asset-form")
    page.fill("#form-category", "Cables"); page.fill("#form-brand", "Test"); page.fill("#form-model", "Twice tapped"); page.fill("#form-internal-no", "TT-1") if page.locator("#form-internal-no").count() else None
    page.evaluate("(() => { const f = document.getElementById('asset-form'); f.requestSubmit(); f.requestSubmit(); })()"); page.wait_for_timeout(300)
    check("while saving, the button says so and can't be pressed again", "Saving" in page.inner_text("#asset-form") and page.locator("#asset-form button[type=submit]").first.is_disabled())
    page.wait_for_timeout(1500)
    check("two quick presses on Save make one asset", page.evaluate("inventory.length") == n0 + 1)
    page.evaluate("store.commit = _c; 0")
    # no signal: nothing is lost
    page.evaluate("closeModal(); window._pl = store.mode; openAddItemModal()"); page.wait_for_selector("#asset-form")
    page.click("#form-model"); page.keyboard.type("Typed by hand"); page.keyboard.press("Escape"); page.keyboard.press("Escape"); page.wait_for_timeout(150)
    check("Escape on a form with something typed asks first", "Discard what you typed?" in page.inner_text("#dialog-host"))
    page.click("#dlg-cancel"); page.wait_for_timeout(100)
    check("...Keep editing keeps it", page.input_value("#form-model") == "Typed by hand" and page.is_visible("#asset-form"))
    page.evaluate("closeModal()")
    page.click(".nav-item[data-view=branding]"); page.wait_for_timeout(200)
    page.click("#vn-form button[type=submit]"); page.wait_for_timeout(150)
    check("Add venue with an empty box says what is missing", "Type the venue's name first" in toasts(page))
    r = page.evaluate("""async () => { const list = savedVenues(); await store.commitPlain([{ op: 'set', col: 'settings', id: 'venues', data: { list: [...list, 'Added elsewhere'], colors: {} } }]);
        settings.venues = { list, colors: {} }; await saveVenues(l => [...l, 'Added here'], 'Venue added', 'Added here'); return (await store.getDoc('settings', 'venues')).list; }""")
    check("two people adding venues at once both keep theirs", "Added elsewhere" in r and "Added here" in r)
    # ---------- shows: gear pre-list, late shows, delete ----------
    page.evaluate("openJobEditor(null, { kind: 'show', date: addDays(5) })"); page.wait_for_selector("#je-form")
    check("the gear pre-list is a table with SN, Qty, Equipment and Remarks, and one row to type in", page.inner_text("#je-gearplan thead").upper().split() == ["SN", "QTY", "EQUIPMENT", "REMARKS"] and page.locator("[data-plan-name]").count() == 1)
    page.fill("#je-title", "Late Gig"); page.fill("[data-mp-role='0']", "ST"); page.fill("#je-start", "2200"); page.fill("#je-end", "0100"); page.fill("#je-venue", "LT1"); page.press("#je-venue", "Tab")
    page.fill("[data-plan-qty='0']", "4"); page.fill("[data-plan-name='0']", "SM58"); page.fill("[data-plan-note='0']", "2 spare"); page.click("[data-plan-add]"); page.fill("[data-plan-name='1']", "DI box")
    page.click("#je-form button[type=submit]"); page.wait_for_timeout(700)
    j = page.evaluate("store.getAll('jobs').then(r => r.find(x => x.title === 'Late Gig'))")
    check("the pre-list is saved the way older versions read it, remarks behind a bar", j and j["gearPlan"] == ["4x SM58 | 2 spare", "1x DI box"])
    check("an old pre-list line reads as quantity and name", page.evaluate("[planRow('4x SM58'), planRow('DI box'), planRow('XLR 5m x 10')].map(r => r.qty + ':' + r.name).join('|')") == "4:SM58|1:DI box|10:XLR 5m")
    check("a show past midnight: free until midnight is outside the hours, free all day is not", page.evaluate("[outsideHours('18:00-23:59', { start: '22:00', end: '01:00' }), outsideHours('18:00-23:59', { start: '22:00', end: '23:59' })].map(Boolean).join()") == "true,false")
    page.evaluate("(async j => { await store.commitPlain([{ op: 'update', col: 'jobs', id: j.id, data: { month: thisMonth(), crewUids: ['u-member'], crew: [{ uid: 'u-member', name: 'Marcus', casualId: '', role: 'ST', st: 'C', ct: [{ label: 'Setup', from: '18:30', to: '20:00' }], intern: true, gear: 'x2 HH' }] } }]); })(%s)" % __import__("json").dumps(j))
    r = page.evaluate("""async id => { const j = await store.getDoc('jobs', id); await store.commitPlain([{ op: 'set', col: 'shows', id: 'job_' + id, data: { title: 'Late Gig', status: 'out', items: [], showDate: j.date, venue: 'LT1', jobId: id, crewUids: ['u-member'], createdByUid: 'u-admin' } }]);
        const a = await deleteJob(j); await store.commitPlain([{ op: 'delete', col: 'shows', id: 'job_' + id }]); return [a, !!(await store.getDoc('jobs', id))]; }""", j["id"])
    check("a show whose gear is still out can't be deleted", r == [False, True] and "still signed out" in toasts(page))
    logout(page); login(page, "member")
    page.evaluate("(async id => { await store.commitPlain([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [thisMonth(), addMonths(thisMonth(), 1)] } }]); })()"); page.wait_for_timeout(300)
    page.evaluate("id => openEventModal(allKnownJobs().find(x => x.id === id))", j["id"]); page.wait_for_timeout(200)
    t = page.inner_text("#modal-host")
    check("crew see their own call time, Intern and gear note, and the pre-list", "1830" in t and "Intern" in t and "x2 HH" in t and "2 spare" in t)
    page.evaluate("closeDynModal()")
    # ---------- shared computers ----------
    page.click(".nav-item[data-view=catalogue]"); page.wait_for_timeout(300); page.fill("#search-input", "secret search"); page.wait_for_timeout(300)
    page.evaluate("Bundles.wipe && (window._w = 0, window._ow = Bundles.wipe, Bundles.wipe = (...a) => { _w++; return _ow.apply(Bundles, a); }); 0")
    logout(page); page.wait_for_timeout(200)
    check("signing out on a shared computer clears the saved copies and the search box", page.evaluate("_w") == 1 and page.input_value("#search-input") == "")
    page.check("#auth-own"); login(page, "member"); logout(page); page.wait_for_timeout(150)
    check("on a device marked as one's own they stay", page.evaluate("_w") == 1)
    login(page, "coadmin"); page.wait_for_timeout(150)
    check("...until someone else signs in", page.evaluate("_w") == 2)
    logout(page)
    check("before signing in, the app holds only the name, logo, colours and sign-out time", page.evaluate("settings.app === null && Object.keys(settings.brand || {}).filter(k => k !== 'id').every(k => ['appName', 'logo', 'appColors', 'idleMinutes'].includes(k))"))
    # ---------- speed ----------
    login(page, "admin", "catalogue")
    page.evaluate("document.querySelector('.group-head[data-group]').click()"); page.wait_for_timeout(400)
    check("condition choices are there once a row is on screen", page.evaluate("[...document.querySelectorAll('#view-catalogue select.cond-select:not(:disabled)')].slice(0, 1).every(s => s.options.length === CONDITIONS.length || s.options.length === CONDITIONS.length + 1)"))
    r = page.evaluate("""() => { const t0 = performance.now(); $('sort-order').value = [...$('sort-order').options].map(o => o.value).find(v => v.startsWith('location')); renderCatalogue(); return performance.now() - t0; }""")
    check("sorting by location is quick", r < 400)
    # the clock of a wrong device is put right for what is saved
    check("times saved follow the corrected clock", page.evaluate("(() => { Bundles.clock.off = -3600000; const a = Date.now() - Date.parse(nowIso()); Bundles.clock.off = 0; return Math.abs(a - 3600000) < 2000; })()"))
    ctx.close()

    check("no page errors", not errors)
    if errors: print("\n".join(errors[:8]))
    browser.close()

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)}/{len(results)} v7.3.2 checks passed")
sys.exit(1 if bad else 0)
