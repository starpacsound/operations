"""Browser checks for the daily workflow helpers and the phone layout of v7.3, in demo mode.
Run: python3 tests/e2e_daily.py "http://127.0.0.1:8766/index.html?demo"   (needs CHROME or Playwright's own browser)"""
import os, sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
results, errors = [], []


def check(name, ok):
    results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name, flush=True)


def login(page, who, view=None):
    page.click(f"[data-demo='{who}@showbase.com']"); page.wait_for_selector("#app-screen:not(.hidden)"); page.wait_for_timeout(350)
    if view: go(page, view)
    page.evaluate("(() => { window._db = 0; if (window._counting) return; window._counting = true; ['commit', 'commitPlain', 'getDoc', 'getAll', 'watchCol', 'watchDoc', 'query', 'count'].forEach(k => { const f = store[k]; if (typeof f === 'function') store[k] = function (...a) { _db++; return f.apply(this, a); }; }); })()")


def go(page, view): page.evaluate("v => { switchView(v); }", view); page.wait_for_timeout(250)
def logout(page): page.evaluate("doSignOut()"); page.wait_for_selector("#login-screen:not(.hidden)")
def toasts(page): return page.evaluate("(document.getElementById('toast-stack') || {}).innerText || ''")
def db(page): return page.evaluate("(() => { const n = _db; _db = 0; return n; })()")


def fresh(browser, phone=False):
    kw = dict(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True) if phone else dict(viewport={"width": 1280, "height": 900})
    ctx = browser.new_context(bypass_csp=True, **kw); page = ctx.new_page(); page.set_default_timeout(6000)
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.goto(URL); page.wait_for_selector("#login-screen:not(.hidden)")
    return ctx, page


def desktop(browser):
    ctx, page = fresh(browser)
    # ---------- find crew ----------
    login(page, "admin", "availability")
    page.evaluate("async () => { const m = addMonths(thisMonth(), 1); await store.commitPlain([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [thisMonth(), m] } },"
                  "{ op: 'set', col: 'jobs', id: 'find1', data: { kind: 'show', title: 'Finder Gig', month: m, date: m + '-20', start: '19:00', end: '01:00', venue: 'LT1', crew: [], crewUids: [], manpower: [{ role: 'SE', qty: 1 }], showSt: 'S' } },"
                  "{ op: 'set', col: 'avail', id: 'u-member_' + m, data: { ...((await store.getDoc('avail', 'u-member_' + m)) || {}), uid: 'u-member', month: m, avail: ['20'], times: { '20': '18:00-23:59' }, name: 'Marcus', updatedAt: new Date(Date.now() + 1000).toISOString() } },"
                  "{ op: 'set', col: 'avail', id: 'u-crew_' + m, data: { uid: 'u-crew', month: m, avail: ['20'], times: { '20': '08:00-12:00' }, soft: [], conf: [], name: 'Priya', updatedAt: new Date(Date.now() + 2000).toISOString() } }]); availMonth = m; availTab = 'shows'; renderAvailability(); }")
    page.wait_for_timeout(600)
    r = page.evaluate("(() => { const j = monthJobs.find(x => x.id === 'find1'), f = crewFor(j, 'SE', rosterPeople()); return { all: [...f.whole, ...f.part, ...f.other].map(p => p.uid + ':' + p.cover), notThen: f.notThen }; })()")
    check("finder: free until midnight covers part of a show that ends at 1 am; free in the morning isn't offered", "u-member:part" in r["all"] and not any(x.startswith("u-crew") for x in r["all"]) and r["notThen"] >= 1)
    db(page)
    page.click("[data-find-crew=find1]"); page.wait_for_selector("#find-lists")
    page.fill("#find-search", "marcus"); page.wait_for_timeout(100)
    check("finder: opens without a database read, and its search works", db(page) == 0 and page.locator("#find-lists li:not(.hidden)").count() == 1)
    page.click("[data-find-pick=u-member]")
    check("finder: says that the hours don't cover it all", "Free 1800" in page.inner_text("#find-confirm") and page.locator("#find-confirm .warn-text").count() >= 1)
    # someone else fills the place in the meantime
    page.evaluate("async () => { await addPersonToJob(monthJobs.find(x => x.id === 'find1'), 'u-coadmin', 'SE'); }"); page.wait_for_timeout(500)
    page.click("[data-find-book]"); page.wait_for_timeout(400)
    check("finder: a place filled a moment ago isn't filled twice", "filled by someone else" in toasts(page) and page.evaluate("monthJobs.find(x => x.id === 'find1').crewUids.join()") == "u-coadmin")
    page.evaluate("async () => { await store.commitPlain([{ op: 'update', col: 'jobs', id: 'find1', data: { manpower: [{ role: 'SE', qty: 2 }] } }]); }"); page.wait_for_timeout(400)
    page.click("[data-find-crew=find1]"); page.click("[data-find-pick=u-member]"); page.click("[data-find-book]"); page.wait_for_timeout(700)
    if page.locator("#dialog-host button").count(): page.locator("#dialog-host .btn-primary, #dialog-host .btn-danger").first.click(); page.wait_for_timeout(600)
    check("finder: books the person", page.evaluate("monthJobs.find(x => x.id === 'find1').crewUids.join()") == "u-coadmin,u-member")
    check("finder: nobody on a show that day is offered for another", page.evaluate("(() => { const j = { ...monthJobs.find(x => x.id === 'find1'), id: 'other', crew: [], crewUids: [] }, f = crewFor(j, 'SE', rosterPeople()); return ![...f.whole, ...f.part, ...f.other].some(p => p.uid === 'u-member'); })()"))

    # ---------- several days ----------
    r = page.evaluate("""(() => { const m = '2027-05', prev = { month: '2027-04', avail: ['03', '24'], times: { '03': '10:00-12:00' }, soft: [], conf: [] };   // 1st and 4th Saturday of April
        const doc = { month: m, avail: ['02'], times: {}, soft: ['08'], conf: [] };
        const we = multiDayPlan(m, doc, null, 'weekend', {}), last = multiDayPlan(m, null, prev, 'last', {}), five = multiDayPlan('2027-06', null, { month: '2027-05', avail: ['29'], times: {}, soft: [], conf: [] }, 'last', {}), ev = multiDayPlan(m, null, null, 'evening', {});
        return [we.add.map(x => x[0]).join(), we.keep.join(), we.booked.join(), last.add.map(x => x.join('=')).join(), five.add.length, ev.add.length, ev.add[0].join('=')]; })()""")
    check("several days: weekends, never a booked day, and marked days stay", r[0] == "01,09,15,16,22,23,29,30" and r[1] == "02")
    check("several days: first Saturday goes to first Saturday; a fifth Saturday with none next month is dropped", r[3] == "01=10:00-12:00,22=" and r[4] == 0)
    check("several days: weekday evenings are 1800 to midnight", r[5] == 21 and r[6] == "03=18:00-23:59")
    logout(page); login(page, "member", "availability"); page.evaluate("availMonth = addMonths(thisMonth(), 2); renderAvailability()"); page.wait_for_timeout(300); db(page)
    page.click("[data-multi-days]"); page.wait_for_selector("#md-form"); page.wait_for_timeout(100)
    n = page.evaluate("+$('md-save').textContent.replace(/\\D/g, '')"); check("several days: nothing is read or saved until Save", db(page) == 0 and n >= 8)
    page.click("#md-save"); page.wait_for_timeout(500); r = [toasts(page), page.evaluate("myAvailDoc(availMonth).avail.length"), db(page)]
    check("several days: Save marks them in one go", f"{n} days saved" in r[0] and r[1] >= n and r[2] <= 2)

    # ---------- pack-down ----------
    go(page, "shows")
    sid = page.evaluate("(shows.find(s => s.status === 'out' && !isJobShow(s)) || {}).id")
    page.evaluate("id => { showOpen.add(id); renderShows(); }", sid); db(page)
    page.click(f"[data-pack='{sid}']"); page.wait_for_selector("#packdown .pd-row")
    page.click("#packdown .pd-row >> nth=0"); page.wait_for_timeout(150)
    check("pack-down: a tick counts, stays in place with Undo, and an own list costs nothing", "2 lines left" in page.inner_text("#pd-count") and "Undo" in page.inner_text("#packdown .pd-row >> nth=0") and db(page) == 0)
    page.click("#packdown .pd-row >> nth=0"); page.wait_for_timeout(100)
    check("pack-down: Undo puts it back", "3 lines left" in page.inner_text("#pd-count"))
    page.click("#packdown .pd-row >> nth=1"); page.keyboard.press("Escape"); page.wait_for_timeout(150)
    check("pack-down: Escape closes it, and the list shows the count", page.locator("#packdown").count() == 0 and "1 of 3 back" in page.inner_text("#shows-container"))
    logout(page); login(page, "member", "shows")
    page.evaluate("id => Pack.open(id)", sid); page.wait_for_timeout(100)
    check("pack-down: an own list keeps its ticks on the device", "2 lines left" in page.inner_text("#pd-count"))
    page.evaluate("Pack.close()")
    # a shared crew list, with the signal gone in the middle of a tick
    page.evaluate("async () => { await store.commitPlain([{ op: 'set', col: 'shows', id: 'job_p1', data: { title: 'Crew list', status: 'out', showDate: today(), venue: 'LT1', jobId: 'p1', month: thisMonth(), crewUids: ['u-member'], createdByUid: 'u-admin', items: [{ name: 'SM58', qty: 4 }, { name: 'XLR 10m', qty: 2 }] } }]); }"); page.wait_for_timeout(400)
    page.evaluate("Pack.open('job_p1')"); page.evaluate("window._ct = store.commit; window._cp = store.commitPlain; window._rt = store.runTicks; let rej; window._gate = new Promise((r, j) => { rej = j; }); _gate.catch(() => {}); window._cut = () => rej(new Error('offline')); ['commit', 'commitPlain'].forEach(k => { store[k] = () => _gate; }); 0")
    page.click("#packdown .pd-row >> nth=0"); page.wait_for_timeout(400)
    t = page.inner_text("#packdown"); check("pack-down: until a shared tick is saved it says so and doesn't count", "Not saved yet" in t and "2 lines left" in t)
    page.evaluate("_cut()"); page.wait_for_timeout(1500)
    page.evaluate("store.commit = _ct; store.commitPlain = _cp; 0")
    t = page.inner_text("#packdown"); check("pack-down: a tick that failed is not shown as back", "2 lines left" in t)
    page.evaluate("Pack.close()")

    # ---------- fault tags ----------
    page.evaluate("openLogMaintenance()"); page.wait_for_selector("#lm-tags")
    check("fault tags become ordinary words", page.evaluate("faultText(['Battery contact', 'RF dropouts'], 'Only on channel 3.')") == "RF dropouts, Battery contact. Only on channel 3.")
    check("fault tags show for a fault and hide for other entries", page.evaluate("(() => { const t = $('lm-type'), b = $('lm-tags'); const a = !b.classList.contains('hidden'); t.value = [...t.options].map(o => o.value).find(v => v !== 'Fault'); t.dispatchEvent(new Event('change', { bubbles: true })); return a && (t.options.length < 2 || b.classList.contains('hidden')); })()"))
    page.evaluate("closeDynModal()")

    # ---------- copy my show details ----------
    t = page.evaluate("(() => { const b = myJobs.find(x => x.kind === 'show' && monthPublished(x.month) && ['S', 'C'].includes(crewStatus(x, 'u-member'))), j = { ...b, notes: 'Ask Aunty 91234567', crewUids: ['u-member', 'u-x'], crew: [{ uid: 'u-member', name: 'Marcus', role: 'SE', st: 'C', gear: 'x2 HH' }, { uid: 'u-x', name: 'Secret Person', role: 'ST', st: 'C' }] }; return [myShowText(j), myShowText({ ...j, month: '2031-01', date: '2031-01-05' }), j.title]; })()")
    check("copy details: my own only, no other names or the general note", t[2] in t[0] and "SGT" in t[0] and "x2 HH" in t[0] and "Secret" not in t[0] and "9123" not in t[0])
    check("copy details: nothing for a month that isn't published", t[1] == "")
    go(page, "today")
    b = page.locator("[data-copy-show]")
    if b.count():
        b.first.click(); page.wait_for_selector("#cp-text")
        check("copy details: the button opens the text to check first", "Role:" in page.input_value("#cp-text")); page.evaluate("closeDynModal()")

    # ---------- frequently used ----------
    logout(page); login(page, "admin", "catalogue")
    page.click("#view-catalogue .group-head[data-group] >> nth=1"); page.wait_for_timeout(300)
    name = page.inner_text("#view-catalogue [data-fav-use] >> nth=0"); db(page)
    page.click("#view-catalogue [data-fav-star] >> nth=0"); page.click("#view-catalogue [data-fav-use] >> nth=0"); page.wait_for_timeout(300)
    check("frequently used: star and open cost nothing and find the item", db(page) == 0 and page.locator("#view-catalogue .group-head[data-group]").count() >= 1 and page.locator("#view-catalogue .fav-star[aria-pressed=true]").count() == 1)
    page.evaluate("clearAllFilters()"); logout(page); login(page, "coadmin", "catalogue")
    check("frequently used: the next person on this device doesn't see it", page.locator("#view-catalogue [data-fav-use]").count() == 0 and page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('sb_fav_u-admin')).length") == 0)

    # ---------- inventory check ----------
    logout(page); login(page, "admin", "check"); page.wait_for_timeout(400); db(page)
    page.click("[data-chk-go=item]"); page.wait_for_timeout(300)
    check("check: next unchecked item is one that isn't ticked", page.evaluate("(() => { const b = document.activeElement; return !!b && b.classList.contains('check-box') && !b.checked; })()"))
    page.click("[data-chk-go=rack]"); page.wait_for_timeout(200); page.click("[data-chk-go=fold]"); page.wait_for_timeout(200); page.click("[data-chk-go=last]"); page.wait_for_timeout(200)
    check("check: the buttons cost no reads or saves", db(page) == 0 and "Last here" in page.inner_text("#check-go"))

    # ---------- handovers ----------
    r = page.evaluate("""(() => { const d = today(), t = addDays(1), y = addDays(-2), L = (id, status, x) => ({ id, status, ...x });
        const g = handoverGroups([L('a', 'approved', { collectDate: d }), L('b', 'approved', { collectDate: t }), L('c', 'collected', { returnDate: d, collectDate: y }), L('d', 'collected', { returnDate: y, collectDate: y }), L('e', 'returnRequested', { returnDate: t, collectDate: y }), L('f', 'approved', { collectDate: y }), L('g', 'returned', { returnDate: d })], d, t);
        return Object.keys(g).map(k => k + ':' + g[k].map(x => x[0].id).join('')).join(' '); })()""")
    check("handovers: each loan once, in its most urgent group", r == "collect:af back:c asked:e late:d tomorrow:b")
    go(page, "loans"); db(page); page.click("#loan-handover"); page.wait_for_timeout(200)
    check("handovers: the button shows them and costs nothing", "Returns expected today" in page.inner_text("#loans-container") and db(page) == 0); page.click("#loan-handover")

    # ---------- compare software ----------
    r = page.evaluate("(() => { const A = (id, v) => ({ id, brand: 'Shure', model: 'AD4D', condition: 'Available', software: v }); const g = swGroups([A('1', '2.1'), A('2', '2.1'), A('3', '2.0'), A('4', '')]); return g.length ? [g[0].top, g[0].differ, g[0].none.length] : null; })()")
    check("compare: the most used version, the different one and the unrecorded one", r == ["V2.1", True, 1])
    go(page, "sw"); page.click("#sw-compare"); page.wait_for_timeout(200); page.click("#sw-compare")

    # ---------- kits and venue cards ----------
    go(page, "shows"); page.evaluate("openNewShow()"); page.wait_for_selector("#sh-form"); db(page)
    page.evaluate("document.querySelector('#sh-search').value = 'SM58'; document.querySelector('#sh-search').dispatchEvent(new Event('combo:commit')); 0"); page.fill("#sh-q-0", "4"); page.click("[data-kit-keep]"); page.fill("#dialog-host input", "Vocal kit"); page.click("#dialog-host .btn-primary"); page.wait_for_timeout(500)
    check("kits: an Admin saves the list on screen as a kit, and the form stays open", "Kit saved" in toasts(page) and page.locator("#sh-form").count() == 1)
    page.evaluate("closeDynModal(); Kits.forget(); openNewShow()"); page.wait_for_selector("#sh-form"); page.wait_for_timeout(200); db(page)
    page.click("[data-kit-open]"); page.wait_for_timeout(300); n = db(page); page.click("[data-kit]"); page.wait_for_timeout(200); page.click("[data-kit-open]"); page.wait_for_timeout(150); page.click("[data-kit]"); page.wait_for_timeout(150)
    check("kits: one read, fills the list, twice adds up, and the quantity can be changed", n == 1 and db(page) == 0 and page.input_value("#sh-q-0") == "8" and page.is_enabled("#sh-q-0"))
    page.evaluate("closeDynModal(); Kits.forget()"); go(page, "branding"); page.click("[data-kits-load]"); page.wait_for_timeout(200); page.click(".kit-row [data-kit-edit]"); page.wait_for_selector("#kit-form"); page.fill("#kit-name", "Vocal kit B"); page.click("#kit-form button[type=submit]"); page.wait_for_timeout(500)
    check("kits: renamed in Settings", "Vocal kit B" in page.inner_text("#kits-body")); page.click("[data-kit-rm]"); page.click("#dlg-ok"); page.wait_for_timeout(500)
    check("kits: removed in Settings", "No kits yet" in page.inner_text("#kits-body"))
    page.click("[data-venue-edit=LT1]"); page.wait_for_selector("#vc-form"); page.fill("#vc-bay", "Gate B"); page.fill("#vc-map", "http://x.y"); page.click("#vc-form button[type=submit]"); page.wait_for_timeout(100); bad = page.is_visible("#vc-error")
    page.fill("#vc-map", "https://maps.app.goo.gl/x"); page.click("#vc-form button[type=submit]"); page.wait_for_timeout(500)
    check("venue card: only an https map link is saved", bad and "card saved" in toasts(page))
    page.evaluate("VenueCards.clear()"); db(page); page.evaluate("openVenueCards(['LT1', 'The Arc'])"); page.wait_for_timeout(400); t = page.inner_text("#vn-cards"); n = db(page); page.evaluate("openVenueCards(['LT1', 'The Arc'])"); page.wait_for_timeout(200)
    check("venue card: one read per venue, then none that day; several venues each have theirs", "Gate B" in t and "Nothing filled in yet" in t and n == 2 and db(page) == 0)
    page.evaluate("closeDynModal()"); go(page, "events")
    if not page.locator("[data-ev-open]").count(): page.click("[data-ev-month='1']"); page.wait_for_timeout(300)      # at the end of a month the demo's shows are all in the next one
    page.locator("[data-ev-open]").first.click(); page.wait_for_timeout(200); page.click("[data-venue-card]"); page.wait_for_timeout(200)
    check("venue card: opens from the show in the calendar", page.locator("#vn-cards").count() == 1); page.evaluate("closeDynModal()")
    r = page.evaluate("async () => { const f = store.getDoc; store.getDoc = () => Promise.reject(Object.assign(new Error('x'), { code: 'permission-denied' })); Kits.forget(); let m = ''; try { await Kits.load(); } catch (e) { m = e.message; } store.getDoc = f; return m; }")
    check("kits: before the new rules are published it says so", "Not switched on yet" in r)

    # ---------- Today and the pages ----------
    go(page, "today"); page.click(".today-tile .btn[data-today-job]"); page.wait_for_timeout(400)
    check("Book crew opens Shows & manpower with that show open", page.evaluate("currentView === 'availability' && availTab === 'shows' && jobOpen.size > 0") and page.locator(".job-group.open").count() == 1)
    go(page, "today"); page.click(".today-list [data-today-show]"); page.wait_for_timeout(300)
    check("a show in the gear tile opens that show", page.evaluate("currentView === 'shows'") and page.locator("#shows-container .show-body, #shows-container [aria-expanded=true]").count() >= 1)
    go(page, "today"); page.click("[data-today-quick=fault]"); page.wait_for_timeout(300)
    check("Report a fault is one press from Today", page.locator("#lm-tags").count() == 1)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    check("closing a window returns to the button that opened it", page.evaluate("(document.activeElement.dataset || {}).todayQuick") == "fault")
    go(page, "rack"); page.click("[data-rackview=pic]"); page.wait_for_timeout(200)
    check("one switch turns every open location into its rack picture", page.locator("#rack-container [data-rackview]").count() == 0 and page.locator("[data-rackview=pic][aria-pressed=true]").count() == 1); page.click("[data-rackview=list]")
    check("dates read the same everywhere", page.evaluate("fmtDate('2026-12-26')").endswith("26 Dec 2026"))
    check("words on the booking colours can be read", page.evaluate("[inkOn('#177a40'), inkOn('#f28b25'), inkOn('#000000'), inkOn('#ffffff')].join()") == "#ffffff,#14181e,#ffffff,#14181e")
    ctx.close()


def phone(browser):
    ctx, page = fresh(browser, True)
    login(page, "admin", "today")
    check("phone: the bar at the bottom has the four pages and More", page.evaluate("[...document.querySelectorAll('#tabbar [data-tab]')].map(b => b.dataset.tab).join()") == "today,availability,shows,catalogue,more")
    wide = []
    for v in page.evaluate("[...document.querySelectorAll('.nav-item[data-view]')].map(x => x.dataset.view).filter(v => canOpenView(v))"):
        go(page, v); page.wait_for_timeout(150)
        if page.evaluate("document.documentElement.scrollWidth") > 391: wide.append(v)
    check("phone: no page slides sideways" + (f" ({', '.join(wide)})" if wide else ""), not wide)
    page.click("#tabbar [data-tab=more]"); page.wait_for_timeout(200)
    check("phone: More opens the full menu", page.evaluate("$('app-screen').classList.contains('nav-open')")); page.keyboard.press("Escape")
    go(page, "maintenance"); page.wait_for_timeout(200)
    check("phone: a table is drawn as cards with their labels", page.locator("table.as-cards td[data-l]").count() > 0 and page.locator("table.as-cards thead").first.is_hidden())
    go(page, "catalogue"); page.wait_for_timeout(200)
    a = page.locator("#filter-category, #view-catalogue .filter-bar select").first.is_visible(); page.click("#view-catalogue .filters-btn"); page.wait_for_timeout(100)
    check("phone: filters wait behind one button", not a and page.locator("#view-catalogue .filter-bar select").first.is_visible())
    page.click("[data-more-tools]"); check("phone: Import and Export are under More", page.locator("#import-wrap").is_visible())
    go(page, "events"); d = page.evaluate("(eventJobs().find(j => j.month === availMonth) || {}).date")
    if d:
        page.click(f"[data-ev-pick='{d}']"); page.wait_for_timeout(150); check("phone: a tapped day lists its shows below", page.locator(".ev-below .ev-row").count() >= 1)
    go(page, "users"); check("phone: people first", page.locator("#acc-pane").is_hidden())
    page.click("#acc-items .acc-item >> nth=3"); page.wait_for_timeout(200); ok = page.locator("#acc-pane").is_visible(); page.click("[data-acc-back]"); page.wait_for_timeout(200)
    check("phone: then the person, and back", ok and page.locator("#acc-pane").is_hidden())
    go(page, "branding"); check("phone: Settings sections are folded", page.locator(".fold-h").count() >= 5 and page.locator(".fold-body:not(.hidden)").count() == 0)
    page.evaluate("openJobEditor(allKnownJobs().find(j => j.kind === 'show'))"); page.wait_for_timeout(300)
    check("phone: a window fills the screen and Save stays in view", page.evaluate("(() => { const m = document.querySelector('#dyn-modal .modal').getBoundingClientRect(), s = [...document.querySelectorAll('#dyn-modal button[type=submit]')].pop().getBoundingClientRect(); return m.width >= 389 && m.height >= 840 && s.bottom <= innerHeight; })()"))
    page.evaluate("closeDynModal()")
    small = page.evaluate("(() => { const out = []; ['today', 'loans', 'shows', 'availability', 'maintenance'].forEach(v => { switchView(v); document.querySelectorAll('#main .view:not(.hidden) .btn').forEach(b => { const r = b.getBoundingClientRect(); if (r.width && r.height < 43.5) out.push(v + ':' + b.textContent.trim().slice(0, 20)); }); }); return out; })()")
    check("phone: buttons are big enough for a finger" + (f" {small[:4]}" if small else ""), not small)
    tiny = page.evaluate("(() => { const s = new Set(); document.querySelectorAll('#main .view:not(.hidden) *').forEach(e => { if (e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 10.9 && e.getBoundingClientRect().width) s.add(e.className || e.tagName); }); return [...s]; })()")
    check("phone: no words smaller than 11 px" + (f" {tiny[:5]}" if tiny else ""), not tiny)
    ctx.close()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)
    part = sys.argv[2] if len(sys.argv) > 2 else ""
    if part != "phone": desktop(browser)
    if part != "desktop": phone(browser)
    check("no page errors", not errors)
    if errors: print("\n".join(errors[:8]))
    browser.close()

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)}/{len(results)} daily workflow checks passed")
sys.exit(1 if bad else 0)
