"""Browser checks for v7.3 in demo mode: lending by the piece, and the control ticks for Co-Admins and Members.
Run: python3 tests/e2e_controls.py "http://127.0.0.1:8766/index.html?demo"   (needs CHROME or Playwright's own browser)"""
import os, sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
results, errors = [], []


def check(name, ok):
    results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name)


def login(page, who, view=None):
    page.click(f"[data-demo='{who}@showbase.com']"); page.wait_for_selector("#app-screen:not(.hidden)"); page.wait_for_timeout(250)
    if view: page.evaluate(f"switchView('{view}')"); page.wait_for_timeout(250)


def logout(page):
    page.evaluate("doSignOut()"); page.wait_for_selector("#login-screen:not(.hidden)")


def toasts(page): return page.evaluate("(document.getElementById('toast-stack') || {}).innerText || ''")


def asset(page, i): return page.evaluate(f"JSON.parse(JSON.stringify(assetById('{i}')))")


def fresh(browser, w=1280, h=900):
    ctx = browser.new_context(bypass_csp=True, viewport={"width": w, "height": h}); page = ctx.new_page(); page.set_default_timeout(8000)
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.on("dialog", lambda d: (errors.append("native dialog: " + d.message), d.dismiss()))
    page.goto(URL); page.wait_for_selector("#login-screen:not(.hidden)")
    return ctx, page


def lending(browser):
    ctx, page = fresh(browser); login(page, "admin", "loans")
    # a borrower asks for 10 pieces; a list signed out for a show holds 4 of the same
    page.evaluate("""async () => { const a = assetById('gen-1'), n = equipName(a);
        const base = { requestedByUid: 'u-member', requestedBy: 'member@showbase.com', requestedByName: 'Marcus', borrowerName: 'Choir', source: 'request', requestedAt: nowIso(), collectDate: today(), returnDate: addDays(3), returnTbc: false, reason: '', status: 'requested', assigned: [], history: [] };
        await store.commit([{ op: 'set', col: 'loans', id: 'LP', data: { ...base, items: [{ name: n, brand: a.brand, model: a.model, category: a.category, qty: 10 }] } },
            { op: 'set', col: 'shows', id: 'SP', data: { title: 'Jazz Night', showDate: today(), status: 'out', items: [{ name: n, qty: 4, accounted: false }], createdBy: 'admin@showbase.com', createdByUid: 'u-admin', createdAt: nowIso() } }]); }""")
    page.wait_for_timeout(400)
    page.click("[data-loan=approve][data-id=LP]"); page.wait_for_selector("#la-form")
    check("one general line that fits is filled in, with the pieces asked for", page.locator("#la-form .slot").count() == 1 and page.input_value("#la-form [data-pieces]") == "10")
    check("...and says how many are free and out on a show", "24 available, 4 of these are out on Jazz Night" in page.inner_text("#la-form"))
    page.fill("#la-form [data-pieces]", "25"); page.click("#la-form button[type=submit]"); page.wait_for_timeout(150)
    check("more pieces than there are is refused", "only 24 pieces available" in page.inner_text("#la-error"))
    page.fill("#la-form [data-pieces]", "10"); page.click("#la-form button[type=submit]"); page.wait_for_selector("#la-form", state="detached")
    a = asset(page, "gen-1")
    check("approving lends 10 pieces, the line stays Available", a["loanQty"] == 10 and a["condition"] == "Available" and a["qty"] == 24)
    page.evaluate("switchView('catalogue'); openDrawers.add(groupKeyOf(assetById('gen-1'))); renderCatalogue()"); page.wait_for_timeout(300)
    check("the catalogue reads 14 available and 10 on loan", "14 available · 10 on loan" in page.inner_text("#view-catalogue"))
    # a second loan from the catalogue on the same line
    page.evaluate("openCatalogueLoan(assetById('gen-1'))"); page.wait_for_selector("#cl-form")
    page.fill("#cl-who", "Drama Club"); page.keyboard.press("Escape") if page.locator(".combo-pop:not(.hidden)").count() else None
    page.click("#cl-form button[type=submit]"); page.wait_for_timeout(150)
    check("lending from the catalogue asks how many", "Type how many pieces, 1 to 14" in page.inner_text("#cl-error"))
    page.fill("#cl-qty", "4"); page.click("#cl-form button[type=submit]"); page.wait_for_selector("#cl-form", state="detached")
    check("two loans share the line", asset(page, "gen-1")["loanQty"] == 14)
    # the borrower side and a part return
    page.evaluate("switchView('loans')"); page.click("[data-loan=collected][data-id=LP]"); page.click("#dlg-ok"); page.wait_for_timeout(300)
    page.click("[data-loan=receive][data-id=LP]"); page.wait_for_selector("#rc-form")
    page.fill("#rc-back-0", "6"); page.fill("#rc-lost-0", "1"); page.wait_for_timeout(50)
    check("the check-in window works out what is still out", page.inner_text("#rc-form [data-left]") == "3" and "still out" in page.inner_text("#rc-form button[type=submit]"))
    page.click("#rc-form button[type=submit]"); page.wait_for_selector("#rc-form", state="detached"); page.wait_for_timeout(400)
    a = asset(page, "gen-1")
    check("6 back, 1 lost, 3 still out: the loan stays open and the total drops by 1", a["qty"] == 23 and a["loanQty"] == 7 and page.evaluate("loans.find(l => l.id === 'LP').status") == "collected" and "3 still out" in page.inner_text("#loans-container"))
    page.click("[data-loan=receive][data-id=LP]"); page.wait_for_selector("#rc-form"); page.click("#rc-form button[type=submit]"); page.wait_for_selector("#rc-form", state="detached")
    check("the rest back closes it", page.evaluate("loans.find(l => l.id === 'LP').status") == "returned" and asset(page, "gen-1")["loanQty"] == 4)
    # inventory check: pieces on loan aren't missing
    page.evaluate("switchView('check'); openDiscrepancy('gen-1')"); page.wait_for_selector("#dc-form")
    check("a count starts at what should be on the shelf", page.input_value("#dc-qty") == "19" and "4 on loan are added" in page.inner_text("#dc-form"))
    page.fill("#dc-note", "One short"); page.fill("#dc-qty", "18"); page.click("#dc-form button[type=submit]"); page.wait_for_selector("#dc-form", state="detached")
    check("...and the report counts the pieces on loan", page.evaluate("discrepancies.find(d => d.assetId === 'gen-1' && d.status === 'pending').proposed.qty") == 22)
    ctx.close()


def act(page, who, view=None):
    logout(page); login(page, who, view); page.wait_for_timeout(150)


def ticks(page, uid, perm, **more):
    """An Admin's save of someone's ticks (merged over what they have)."""
    page.evaluate("""async ([uid, perm, more]) => { const u = await store.getDoc('users', uid), p = effectivePerm(u); Object.entries(perm).forEach(([m, fs]) => Object.assign(p[m], fs));
        await store.commitPlain([{ op: 'merge', col: 'users', id: uid, data: { perm: p, permV: 2, ...more } }]); }""", [uid, perm, more]); page.wait_for_timeout(150)


def controls(browser):
    ctx, page = fresh(browser); login(page, "admin", "users")
    seen = lambda sel: page.locator(sel).filter(visible=True).count()
    # ---------- the People & Access page, as an Admin ----------
    page.click("[data-acc-pick='u-coadmin']")
    check("new powers start unticked for a Co-Admin, the pieces of old ones ticked", page.evaluate("""() => { const p = effectivePerm(users.find(u => u.id === 'u-coadmin'));
        return !p.shows.others && !p.avail.publish && Object.keys(p.admin).filter(k => p.admin[k]).length === 0 && p.loans.approve && p.loans.receive && p.avail.confirm && p.avail.jobs && p.check.roundStart && p.maintenance.fix; }"""))
    for k in ("admin.approve", "admin.names", "admin.disable", "admin.ticks", "admin.brand", "admin.idle", "shows.others"): page.check(f"[data-acc-f='{k}']")
    page.uncheck("[data-acc-f='loans.receive']"); page.click("#acc-save"); page.wait_for_timeout(400)
    u = page.evaluate("store.getDoc('users', 'u-coadmin')")
    check("ticks are saved on the person", u["perm"]["admin"]["approve"] and u["perm"]["shows"]["others"] and u["perm"]["loans"]["receive"] is False and u["permV"] == 2)
    check("...with the Member template kept whole, so a Co-Admin's approval can be checked against it", page.evaluate("store.getDoc('settings', 'roles')").get("Member", {}).get("perm", {}).get("avail", {}).get("edit") is True)
    # own templates
    page.click("[data-acc-pick='u-crew']"); page.check("[data-acc-f='catalogue.export']"); page.click("[data-acc-act=saveas]"); page.wait_for_timeout(200)
    page.fill("#dlg-input", "Senior crew"); page.click("#dlg-ok"); page.wait_for_timeout(400)
    check("a set of ticks can be kept under a name", page.evaluate("ownTemplates().map(t => t.name + ':' + t.role).join()") == "Senior crew:Member" and "Senior crew" in page.inner_text("#acc-items"))
    if page.evaluate("accessDirty()"): page.click("[data-acc-act=discard]"); page.wait_for_timeout(200)
    page.click("[data-acc-pick^='own:']"); page.wait_for_timeout(200); page.click("[data-acc-act=give]"); page.wait_for_selector("#ow-form")
    page.check("#ow-form input[value='u-ken']"); page.click("#ow-form button[type=submit]"); page.wait_for_timeout(300)
    if page.locator("#dlg-ok").filter(visible=True).count(): page.click("#dlg-ok"); page.wait_for_timeout(300)
    k = page.evaluate("store.getDoc('users', 'u-ken')")
    check("...and given to people, without touching their role or name", k["perm"]["catalogue"]["export"] is True and k["role"] == "Member" and k["displayName"] == "Ken (new crew)")
    # ---------- a Co-Admin with some of the Admin tools ----------
    act(page, "coadmin", "users")
    check("a Co-Admin sees the parts of the page they were given, for Members only", seen("#users-pending") and seen("#users-access") and page.locator("[data-acc-pick='u-admin'], [data-acc-pick^='tpl:'], [data-acc-pick^='own:'], [data-acc-pick='u-coadmin'], #acc-role").count() == 0 and page.locator("[data-acc-pick='u-member']").count() == 1)
    check("...sign-ups can only become Members", page.evaluate("[...document.querySelectorAll('[data-role-for]')].every(s => s.options.length === 1 && s.value === 'Member')"))
    page.locator("[data-uact=approve]:not([disabled])").first.click(); page.wait_for_timeout(300)
    if page.locator("#dlg-ok").filter(visible=True).count(): page.click("#dlg-ok"); page.wait_for_timeout(300)
    n = page.evaluate("store.getAll('users').then(r => r.find(u => u.email === 'newhire@showbase.com'))")
    check("approving gives the ticks of the Member template", n["status"] == "active" and n["role"] == "Member" and n["perm"]["avail"]["edit"] is True and not n["perm"]["admin"]["approve"])
    page.click("[data-acc-pick='u-member']"); page.wait_for_timeout(150)
    check("a Member's Admin tools stay locked", page.evaluate("[...document.querySelectorAll('[data-acc-f^=\"admin.\"]')].filter(c => c.dataset.accF !== 'admin.conditions').every(c => c.disabled)"))
    page.click("[data-acc-act=casual]"); page.wait_for_selector("#nm-form"); page.fill("#nm-name", "Marcus Lee"); page.click("#nm-form button[type=submit]"); page.wait_for_timeout(400)
    check("a Member's name can be corrected", page.evaluate("store.getDoc('users', 'u-member')")["displayName"] == "Marcus Lee")
    page.evaluate("switchView('branding')"); page.wait_for_timeout(200)
    check("Settings shows only the ticked parts", seen("#br-form") == 1 and page.locator("#back-panel").count() == 0 and page.evaluate("document.querySelectorAll('#branding-form [data-venue-card], #branding-form #guides-url').length") == 0)
    page.evaluate("switchView('loans')"); page.wait_for_timeout(200)
    check("unticking Receive takes only that button away", page.locator("[data-loan=approve]").count() >= 1 and page.locator("[data-loan=receive], [data-gact=receive]").count() == 0)
    # someone else's show
    page.evaluate("switchView('shows')"); page.wait_for_timeout(300)
    s = page.evaluate("shows.find(s => s.status === 'out' && !s.jobId && !myList(s))")
    check("a show signed out by someone else can be signed in", s is not None and page.evaluate("id => canSignIn(shows.find(s => s.id === id))", s["id"]))
    if not page.locator(f"[data-signin='{s['id']}']").count(): page.click(f"[data-show-toggle='{s['id']}']"); page.wait_for_timeout(200)
    page.click(f"[data-show-all='{s['id']}']"); page.wait_for_timeout(200); page.click(f"[data-signin='{s['id']}']"); page.wait_for_selector("#dlg-ok")
    check("...after a question that names whose show it is", f"signing this in for {s['createdByName']}'s show. Continue?" in page.inner_text("body"))
    page.click("#dlg-ok"); page.wait_for_timeout(400)
    if page.locator("#dlg-ok").filter(visible=True).count(): page.click("#dlg-ok"); page.wait_for_timeout(400)
    d = page.evaluate("id => store.getDoc('shows', id)", s["id"]); lg = page.evaluate("store.getAll('logs').then(r => r.filter(l => /signed in/i.test(l.action)).map(l => l.note + ' ' + l.by).join('|'))")
    check("...and it is on record who did it, for whom", d["status"] == "in" and f"for {s['createdByName']}'s show" in lg)
    # ---------- the last day of access ----------
    act(page, "admin")
    page.evaluate("store.commitPlain([{ op: 'merge', col: 'users', id: 'u-coadmin', data: { accessUntil: addDays(-1) } }])"); page.wait_for_timeout(200); logout(page)
    page.click("[data-demo='coadmin@showbase.com']"); page.wait_for_timeout(500)
    check("after the last day of access the app stays shut and says so", "access has ended" in page.inner_text("body").lower() and page.locator("#app-screen:not(.hidden)").count() == 0)
    page.evaluate("doSignOut()"); page.wait_for_timeout(200); login(page, "admin")
    page.evaluate("store.commitPlain([{ op: 'merge', col: 'users', id: 'u-coadmin', data: { accessUntil: today() } }])"); page.wait_for_timeout(200)
    act(page, "coadmin"); check("...on the day itself they still get in", page.locator("#app-screen:not(.hidden)").count() == 1)
    # ---------- how far back ----------
    act(page, "admin", "branding")
    check("how far back starts without a limit", page.evaluate("backLimit()") == -1 and page.locator("#back-panel").count() == 1)
    page.evaluate("store.commitPlain([{ op: 'merge', col: 'settings', id: 'app', data: { backMember: 0 } }])"); page.wait_for_timeout(200)
    act(page, "member", "events")
    check("a Member's calendar stops at the limit", page.locator("[data-ev-month='-1']").is_disabled() and page.evaluate("firstMonthSeen()") == page.evaluate("thisMonth()"))
    act(page, "coadmin", "events"); check("...a Co-Admin's does not", not page.locator("[data-ev-month='-1']").is_disabled())
    # ---------- what a Member's own screens show ----------
    act(page, "admin"); ticks(page, "u-member", {"events": {"crew": False, "notes": False}, "loans": {"ownCancel": False, "ownMove": False}, "avail": {"withdraw": False}})
    act(page, "member", "events"); page.evaluate("openEventModal(allKnownJobs().find(j => (j.crewUids || []).includes('u-member') && j.crew.length > 1))"); page.wait_for_timeout(200)
    t = page.inner_text("#modal-host"); check("a Member without See the other crew sees no other names on their show", "Farah" not in t and "Priya" not in t and len(t) > 40)
    page.evaluate("closeDynModal(); switchView('loans')"); page.wait_for_timeout(200)
    check("...and without the loan steps has no Cancel, Collected or Return button", page.locator("[data-loan=cancel], [data-loan=collected], [data-loan=return]").count() == 0)
    act(page, "admin"); ticks(page, "u-member", {"rack": {"arrange": True}, "net": {"view": True, "manage": True}, "guides": {"manage": True}})
    act(page, "member"); check("a Member can be given racks, networks and guides on purpose", page.evaluate("[can('rack', 'arrange'), canManageNets(), gdCanManage()].every(Boolean)"))
    # ---------- booking without Confirm ----------
    act(page, "admin"); ticks(page, "u-coadmin", {"avail": {"confirm": False, "jobs": False, "jobsDelete": False}}, accessUntil="")
    act(page, "coadmin", "events"); check("a Co-Admin without the pieces of Book people can't confirm or create", page.evaluate("!mayConfirm() && !mayJobs() && canBook()") and page.locator("[data-jb-new]").filter(visible=True).count() == 0)
    # ---------- one summary email at Publish ----------
    act(page, "admin", "availability"); page.evaluate("availMonth = '2027-04'; availDay = 0; switchView('availability'); store.commitPlain([{ op: 'merge', col: 'settings', id: 'availability', data: { emailOnBooking: false } }]); 0"); page.wait_for_timeout(500)
    if not page.locator("[data-av-publish]").count(): page.evaluate("availTab = 'team'; renderAvailability()"); page.wait_for_timeout(300)
    check("the summary tick is off and waits while booking emails are off", page.locator("#av-summary").is_disabled() and not page.locator("#av-summary").is_checked())
    page.evaluate("store.commitPlain([{ op: 'merge', col: 'settings', id: 'availability', data: { emailOnBooking: true } }]); 0"); page.wait_for_timeout(500)
    page.check("#av-summary"); page.click("[data-av-publish='2027-04']"); page.wait_for_timeout(300)
    if page.locator("#dlg-ok").filter(visible=True).count(): page.click("#dlg-ok")
    page.wait_for_timeout(900)
    check("ticked, Publish hands the summary to the Shows script (demo: a note)", "no emails are sent" in toasts(page) and page.evaluate("monthPublished('2027-04')"))
    page.click("[data-av-publish='2027-04']"); page.wait_for_timeout(300)
    if page.locator("#dlg-ok").filter(visible=True).count(): page.click("#dlg-ok")
    page.wait_for_timeout(700); check("...and the tick is off again the next time", not page.locator("#av-summary").is_checked())
    ctx.close()


def two_at_once(browser):
    """What the review of the finished build found: saves that start from a screen a moment old, and names that are not what they seem."""
    ctx, page = fresh(browser); login(page, "admin", "loans")
    # two loans of the same general item, received together
    page.evaluate("""async () => { const a = assetById('gen-1'), n = equipName(a), one = q => ({ requestedByUid: 'u-member', requestedBy: 'member@showbase.com', requestedByName: 'Marcus', borrowerName: 'Choir', source: 'request', requestedAt: nowIso(),
        collectDate: today(), returnDate: addDays(3), returnTbc: false, reason: 'Concert', status: 'collected', history: [], items: [{ name: n, qty: q }], assetIds: ['gen-1'], assigned: [{ assetId: 'gen-1', name: n, label: n, lent: 1, qty: q }] });
        await store.commit([{ op: 'set', col: 'loans', id: 'T1', data: one(3) }, { op: 'set', col: 'loans', id: 'T2', data: one(3) }]);
        await store.commit([{ op: 'update', col: 'inventory', id: 'gen-1', data: { loanQty: 6, loanOut: { T1: 3, T2: 3 } } }]); }"""); page.wait_for_timeout(400)
    btn = page.locator("[data-loan-group]", has_text="eceive").first
    btn.click(); page.click("#rm-form button[type=submit]"); page.wait_for_selector("#rm-form", state="detached"); page.wait_for_timeout(300); a = asset(page, "gen-1")
    check("two loans of one item received together: no piece stays behind as on loan", (a.get("loanQty") or 0) == 0 and a["qty"] == 24 and page.evaluate("['T1', 'T2'].every(i => loans.find(l => l.id === i).status === 'returned')"))
    # one's own sign-out list, changed from another phone
    page.evaluate("""store.commitPlain([{ op: 'set', col: 'shows', id: 'OWN', data: { title: 'Own List', showDate: today(), status: 'out', items: [{ name: 'Cable', qty: 4, accounted: false }, { name: 'Tape', qty: 1, accounted: false }], createdBy: 'admin@showbase.com', createdByUid: 'u-admin', createdAt: nowIso(), signedOutAt: nowIso() } }]); switchView('shows'); showOpen.add('OWN'); 0""")
    page.wait_for_timeout(400); page.click("[data-show='OWN'][data-i='0']"); page.wait_for_timeout(150)
    grow = lambda q, more="": page.evaluate(f"store.commitPlain([{{ op: 'update', col: 'shows', id: 'OWN', data: {{ items: [{{ name: 'Cable', qty: {q}, accounted: false }}, {{ name: 'Tape', qty: 1, accounted: false }}{more}] }} }}]); 0")
    was = page.is_checked("[data-show='OWN'][data-i='0']"); grow(6); page.wait_for_timeout(300)
    check("own list: gear added to a ticked line unticks it", was and not page.is_checked("[data-show='OWN'][data-i='0']"))
    page.click("[data-signin='OWN']"); page.wait_for_selector("#dlg-ok"); grow(6, ", { name: 'Mic', qty: 2, accounted: false }"); page.wait_for_timeout(200); page.click("#dlg-ok"); page.wait_for_timeout(400)
    s = page.evaluate("store.getDoc('shows', 'OWN')")
    check("...and gear added while the question is open is never wiped: the sign-in is asked for again", s["status"] == "out" and len(s["items"]) == 3 and "Gear was added to this list" in toasts(page))
    page.click("[data-signin='OWN']"); page.click("#dlg-ok"); page.wait_for_timeout(400)
    check("...then goes through", page.evaluate("store.getDoc('shows', 'OWN')")["status"] == "in")
    # Hide cut off half-way
    page.evaluate("""async () => { await store.commitPlain([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: ['2027-05'] } }, { op: 'set', col: 'jobs', id: 'HL', data: { kind: 'show', date: '2027-05-05', month: '2027-05', title: 'H', start: '10:00', end: '11:00', venue: 'LT1', manpower: [], crew: [{ uid: 'u-member', name: 'Marcus', role: 'ST', st: 'C' }], crewUids: ['u-member'] } },
        { op: 'set', col: 'shows', id: 'job_HL', data: { jobId: 'HL', month: '2027-05', title: 'H', showDate: '2027-05-05', status: 'out', items: [], crewUids: ['u-member'], createdByUid: 'u-admin', createdBy: 'admin@showbase.com', createdAt: nowIso() } }]);
        window.__c = store.commit; store.commit = (ops, o) => ops.some(x => x.op === 'read' && x.reads.some(r => r[0] === 'shows')) ? Promise.reject(Object.assign(new Error('cut off'), { code: 'unavailable' })) : window.__c(ops, o); }"""); page.wait_for_timeout(200)
    page.evaluate("setMonthPublishedNow('2027-05', false)"); page.wait_for_timeout(300)
    half = page.evaluate("[ListCrew.waiting().join(), localStorage.getItem('sb_listcrew')]")
    page.evaluate("store.commit = window.__c; window.dispatchEvent(new Event('online')); 0"); page.wait_for_timeout(500)
    check("Hide cut off half-way: what is left is remembered and finished by itself", half[0] == "2027-05" and "2027-05" in (half[1] or "") and page.evaluate("store.getDoc('shows', 'job_HL')")["crewUids"] == [] and page.evaluate("ListCrew.waiting().length") == 0)
    # Hide pressed while Publish is still updating the lists, and a Hide left over from the last time the app was open
    page.evaluate("""() => { const g = store.getAll; window.__g = g; store.getAll = async (c, o) => { if (c === 'shows') await new Promise(r => setTimeout(r, 500)); return g(c, o); }; setMonthPublishedNow('2027-05', true); setTimeout(() => setMonthPublishedNow('2027-05', false), 200); }"""); page.wait_for_timeout(2200)
    check("Hide pressed while Publish is still at work is finished too", page.evaluate("store.getDoc('shows', 'job_HL')")["crewUids"] == [] and page.evaluate("ListCrew.waiting().length") == 0 and not page.evaluate("monthPublished('2027-05')"))
    page.evaluate("async () => { store.getAll = window.__g; await store.commitPlain([{ op: 'merge', col: 'shows', id: 'job_HL', data: { crewUids: ['u-member'] } }]); ListCrew.stop(); localStorage.setItem('sb_listcrew', JSON.stringify({ '2027-05': false })); }")
    act(page, "admin"); page.wait_for_timeout(500)
    check("...and one left over is finished when the app is opened again", page.evaluate("store.getDoc('shows', 'job_HL')")["crewUids"] == [] and not page.evaluate("localStorage.getItem('sb_listcrew')"))
    # the people list on screen is not the real account
    page.evaluate("switchView('users')"); page.wait_for_timeout(200)
    page.evaluate("() => { const u = users.find(x => x.id === 'u-coadmin'); u.role = 'Member'; u.displayName = 'Marcus'; resetPasswordFor(u); }"); page.wait_for_selector("#dlg-ok"); page.click("#dlg-ok"); page.wait_for_timeout(400)
    u = page.evaluate("store.getDoc('users', 'u-coadmin')")
    check("a password reset is stopped when the list shows someone as who they are not", not u.get("mustChangePassword") and "Nothing was changed. The list on this screen was not up to date" in toasts(page))
    page.evaluate("async () => { await store.commitPlain([{ op: 'update', col: 'users', id: 'u-coadmin', data: { displayName: 'Farah' } }]); }"); page.wait_for_timeout(200)
    page.click("[data-acc-pick='u-coadmin']"); page.evaluate("() => { const u = users.find(x => x.id === 'u-coadmin'); u.displayName = 'Marcus'; accessDraft.role = 'Admin'; }")
    page.evaluate("saveAccess()"); page.wait_for_timeout(300); page.evaluate("saveAccess()"); page.wait_for_timeout(300)
    check("...pressing Save a second time doesn't push the choice through", page.evaluate("store.getDoc('users', 'u-coadmin')")["role"] == "Co-Admin" and page.evaluate("accessDraft.role") == "Co-Admin")
    page.evaluate("store.commitPlain([{ op: 'update', col: 'users', id: 'u-ken', data: { mustChangePassword: true } }]); 0"); page.wait_for_timeout(200)
    no = page.evaluate("saveUser(users.find(x => x.id === 'u-ken'), { role: 'Admin' }, 'Role changed', '')")
    check("nobody becomes an Admin while someone else still knows their password", no is False and page.evaluate("store.getDoc('users', 'u-ken')")["role"] == "Member")
    # a crew role that is really markup, and a loan with a broken date
    page.evaluate("store.commitPlain([{ op: 'merge', col: 'crewRoles', id: 'all', data: { roles: { 'u-crew': ['<i id=zz>x</i>'], 'u-member': ['<i id=zz>x</i>'], 'u-ken': ['<i id=zz>x</i>'] } } }]); store.commitPlain([{ op: 'set', col: 'avail', id: 'u-crew_2027-05', data: { uid: 'u-crew', month: '2027-05', name: 'Priya', avail: ['05'], soft: [], conf: [], withdrawn: [], updatedAt: nowIso() } }]); availMonth = '2027-05'; switchView('availability'); 0"); page.wait_for_timeout(300); page.click(".sub-tabs >> text=Shows & manpower"); page.wait_for_timeout(500)
    page.click("[data-jb-toggle='HL']"); page.wait_for_timeout(300)
    check("a crew role is shown as plain words, whatever is in it", "<i id=zz>" in page.evaluate("[...document.querySelectorAll('[data-jb-person]')].map(s => s.textContent).join()") and page.locator("#zz").count() == 0)
    page.evaluate("store.commitPlain([{ op: 'merge', col: 'loans', id: 'T3', data: { status: 'collected', borrowerName: 'X', items: [], assigned: [], history: [], collectedAt: 'soon', collectDate: 'soon', returnDate: '', returnTbc: true, requestedByUid: 'u-member', requestedAt: 'bad' } }]); switchView('today'); 0"); page.wait_for_timeout(300)
    check("a loan with a broken date doesn't stop the Today page", "Good" in page.inner_text("#view-today") or len(page.inner_text("#view-today")) > 40)
    # a Member who sees everyone's availability, but doesn't book
    ticks(page, "u-member", {"avail": {"viewAll": True}}); act(page, "member", "availability"); page.evaluate("availMonth = '2027-05'; availTab = 'team'; switchView('availability'); 0"); page.wait_for_timeout(500)
    check("a Member with See everyone's availability sees no bookings in a hidden month", page.evaluate("canSeeAll() && !seesHidden() && memberBlind('2027-05') && !memberBlind('2026-12') && !monthJobs.length"))
    ctx.close()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)
    lending(browser)
    controls(browser)
    two_at_once(browser)
    check("no page errors", not errors)
    if errors: print("\n".join(errors[:8]))
    browser.close()

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)}/{len(results)} lending and control checks passed")
sys.exit(1 if bad else 0)
