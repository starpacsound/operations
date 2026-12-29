"""v6.9 / v7.0 / v7.1.1 browser checks in offline demo mode (?demo): Settings panels, publish months, softbook alerts.
Run:  python3 -m http.server 8765 --directory public   then   python3 tests/e2e_v70.py"""
import os
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/index.html?demo"
CHROME = os.environ.get("CHROME") or None        # None = the browser Playwright installed (as on GitHub)
results, errors = [], []


def check(name, cond):
    results.append((name, bool(cond))); print(("PASS " if cond else "FAIL ") + name)


def login(page, email):
    page.click(f"[data-demo='{email}']")
    page.wait_for_selector("#app-screen:not(.hidden)")
    page.wait_for_selector("#view-today:not(.hidden)", timeout=5000)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = browser.new_context(bypass_csp=True, viewport={"width": 1280, "height": 900}, color_scheme="dark")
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
    check("Sheet colours are saved too (TBC text is yellow by default)", page.evaluate("settings.app.sheetColors.TBC_TX") == "#ffff00")
    check("the Colours panel has a card per venue with background band, show block and text", page.locator("[data-col-card]").count() == 6 and page.locator("[data-col-card='THT'] input[type=color]").count() == 3)
    page.evaluate("document.querySelector('[data-col-key=THT_BG]').value = '#102030'; document.querySelector('[data-col-key=THT_BG]').dispatchEvent(new Event('input', { bubbles: true }))")
    check("the venue card preview follows the boxes", page.evaluate("document.querySelector('[data-col-card=THT] .col-prev').style.background") in ("rgb(16, 32, 48)", "#102030"))
    # Save colours redraws every published month in the Shows Sheet at once
    page.evaluate("window.__sent = []; Roster.useTransport(async p => { window.__sent.push(p.months.slice()); return { ok: true, months: p.months }; }, 50)")
    page.evaluate("commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: ['2027-02', '2027-03'] } }])"); page.wait_for_timeout(300)
    page.click("#col-save"); page.wait_for_timeout(1200)
    check("Save colours re-sends the published months to the Shows Sheet", page.evaluate("window.__sent.flat().sort().join()") == "2027-02,2027-03")
    page.evaluate("Roster.useTransport(null); commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [] } }])"); page.wait_for_timeout(300)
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
    page.check("#je-ctok")
    page.fill("#je-sheetnote", "musician bringing own KB"); page.fill("[data-plan-qty='0']", "4"); page.fill("[data-plan-name='0']", "SM58"); page.click("[data-plan-add]")
    page.fill("[data-plan-qty='1']", "2"); page.fill("[data-plan-name='1']", "DI box"); page.keyboard.press("Escape") if page.locator(".combo-pop:not([hidden])").count() else None
    page.click("#je-form button[type=submit]"); page.wait_for_timeout(300)
    if page.is_visible("#dlg-form"): page.click("#dlg-ok")        # "Update for everyone?" when several people are booked
    page.wait_for_timeout(400)
    j = page.evaluate(f"store.getDoc('jobs', '{jid}')")
    c0 = j["crew"][0]
    check("each person's status, call times, intern and gear note are saved on the show", c0.get("st") == "C" and len(c0.get("ct", [])) == 2 and c0["ct"][0]["label"] == "Setup" and c0.get("intern") is True and c0.get("gear") == "x2 HH")
    check("Call time confirmed is saved on the show", j.get("ctOk") is True)
    check("the line under the show and the gear pre-list are saved", j.get("sheetNote") == "musician bringing own KB" and j.get("gearPlan") == ["4x SM58", "2x DI box"])
    # v7.1: the show's status is visible and changeable on the show itself, without opening Edit
    page.click("[data-av-tab=shows]"); page.wait_for_timeout(300)
    check("each show shows its status and a button on the list, without opening Edit", page.locator(f"[data-jb-id='{jid}']").count() == 1)
    page.evaluate(f"setShowStatus(monthJobs.find(x => x.id === '{jid}'), 'S')"); page.wait_for_timeout(500)
    check("Set to not confirmed: everyone on the show is Soft", all(c.get("st") == "S" for c in page.evaluate(f"store.getDoc('jobs', '{jid}')")["crew"]))
    page.click(f"[data-jb-setst='C'][data-jb-id='{jid}']"); page.wait_for_timeout(500)
    j2 = page.evaluate(f"store.getDoc('jobs', '{jid}')")
    check("Confirm all on the list: everyone Confirmed and the show remembers it", all(c.get("st") == "C" for c in j2["crew"]) and j2.get("showSt") == "C")
    check("...and the button then offers to set it back to not confirmed", page.locator(f"[data-jb-setst='S'][data-jb-id='{jid}']").count() == 1)
    page.evaluate(f"store.getDoc('jobs', '{jid}').then(j => openJobEditor(j))"); page.wait_for_selector("#je-form")
    check("the show editor has a Show status choice set to Confirmed", page.input_value("#je-showst") == "C")
    page.select_option("#je-showst", "S")
    check("choosing Not confirmed there sets everyone Soft in the list", all(v == "S" for v in page.evaluate("[...document.querySelectorAll('[data-crew-st]')].map(x => x.value)")))
    page.select_option("#je-showst", "C")
    page.fill("[data-crew-ct='0']", "not a time"); page.click("#je-form button[type=submit]"); page.wait_for_timeout(200)
    check("a bad call time is refused in plain words", "not a call time" in page.inner_text("#je-error"))
    page.click("[data-close]"); page.wait_for_timeout(100)
    if page.is_visible("#dlg-form"): page.click("#dlg-ok")      # v7.3: "Discard what you typed?"

    # ---------- v7.1.1 ----------
    # A show this month with Marcus (soft) and Farah; Marcus then withdraws. old = an entry from before v7.0 (no status of its own).
    def show(sid, day, old):
        page.evaluate("""async ([sid, day, old]) => {
            const m = addMonths(thisMonth(), 1), date = m + '-' + day;
            await commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [m] } }]);
            const ppl = [['u-member', 'Marcus', 'ST'], ['u-coadmin', 'Farah (Co-Admin)', 'SE']];
            await store.commitPlain([{ op: 'set', col: 'jobs', id: sid, data: { kind: 'show', date, month: m, title: 'Show ' + sid, start: '14:00', end: '17:00', venue: 'LT1', venues: ['LT1'], manpower: [{ role: 'ST', qty: 1 }],
                notes: 'first', crew: ppl.map(p => ({ uid: p[0], name: p[1], casualId: '', role: p[2], ...(old ? {} : { st: 'S' }) })), crewUids: ppl.map(p => p[0]) } }]);
            for (const p of ppl) {
                const id = p[0] + '_' + m, d = (await store.getDoc('avail', id)) || { uid: p[0], month: m, name: p[1], casualId: '', avail: [], soft: [], conf: [], withdrawn: [] }, wd = p[0] === 'u-member';
                const not = k => (d[k] || []).filter(x => x !== day);
                await store.commitPlain([{ op: 'set', col: 'avail', id, data: { ...d, avail: wd ? not('avail') : [...not('avail'), day], soft: wd ? not('soft') : [...not('soft'), day], conf: not('conf'), withdrawn: wd ? [...not('withdrawn'), day] : not('withdrawn'), updatedAt: new Date().toISOString() } }]);
            }
            availMonth = m; renderAvailability(); watchMonthJobs();
        }""", [sid, day, old]); page.wait_for_timeout(500)

    def edit(sid):
        page.evaluate(f"openJobEditor(monthJobs.find(j => j.id === '{sid}'))"); page.wait_for_selector("#je-form")

    def save():
        page.click("#je-form button[type=submit]"); page.wait_for_timeout(250)
        if page.is_visible("#dlg-form") and "for everyone" in page.inner_text("#dialog-host"): page.click("#dlg-ok")
        page.wait_for_timeout(400)

    def state(sid, uid):
        return page.evaluate("([sid, uid]) => crewStatus(monthJobs.find(j => j.id === sid), uid)", [sid, uid])

    for old in (True, False):
        sid, what = ("w-old", "a show from before v7.0") if old else ("w-new", "a newer show")
        show(sid, "21" if old else "22", old)
        edit(sid)
        check(f"v7.1.1 fix 1: {what}: the Edit window says Withdrew, with no status to pick, and counts 1 booked",
              "Withdrew" in page.inner_text("#je-crew") and page.locator("[data-crew-st]").count() == 1 and "Booked (1)" in page.inner_text("#je-form"))
        page.fill("#je-notes", "a note"); save()
        check(f"v7.1.1 fix 1: {what}: a notes edit leaves the withdrawn person withdrawn", state(sid, "u-member") == "W" and page.evaluate(f"store.getDoc('jobs', '{sid}').then(j => j.notes)") == "a note")
        edit(sid); page.click("#je-confirm-all"); save()
        check(f"v7.1.1 fix 1: {what}: Confirm all in the Edit window confirms the others only", state(sid, "u-member") == "W" and state(sid, "u-coadmin") == "C")
        edit(sid); page.select_option("#je-showst", "S"); page.select_option("#je-showst", "C"); page.fill("#je-notes", "b"); save()
        check(f"v7.1.1 fix 1: {what}: Show status Confirmed leaves them withdrawn too", state(sid, "u-member") == "W" and state(sid, "u-coadmin") == "C")
    # Farah withdraws while the Edit window is open
    page.evaluate("setShowStatus(monthJobs.find(j => j.id === 'w-new'), 'S')"); page.wait_for_timeout(400)
    edit("w-new"); page.click("#je-confirm-all")
    page.evaluate("""async () => { const id = 'u-coadmin_' + availMonth, col = availMonth < '2027-01' ? 'avail' : 'bookings', d = await store.getDoc(col, id), no = k => (d[k] || []).filter(x => x !== '22');
        await store.commitPlain([{ op: 'update', col, id, data: { ...(col === 'avail' ? { avail: no('avail') } : {}), soft: no('soft'), conf: no('conf'), withdrawn: [...(d.withdrawn || []), '22'], updatedAt: new Date().toISOString() } }]); }""")
    save()
    check("v7.1.1 fix 1: someone who withdraws while the window is open is not booked again by the save", state("w-new", "u-coadmin") == "W")

    # fix 3: two people editing one show
    show("two", "23", False)
    edit("two"); page.fill("#je-notes", "my note")
    page.evaluate("store.commitPlain([{ op: 'update', col: 'jobs', id: 'two', data: { end: '18:30', sheetNote: 'theirs' } }])"); page.wait_for_timeout(200)
    save()
    j = page.evaluate("store.getDoc('jobs', 'two')")
    check("v7.1.1 fix 3: only the box I changed is saved; a colleague's end time and note line stay", j["notes"] == "my note" and j["end"] == "18:30" and j["sheetNote"] == "theirs")

    def clash(mine, theirs, keep_mine):
        edit("two"); page.fill("#je-notes", mine); page.fill("#je-start", "1300" if keep_mine else "1200")
        page.evaluate("n => store.commitPlain([{ op: 'update', col: 'jobs', id: 'two', data: { notes: n } }])", theirs); page.wait_for_timeout(200)
        save(); said = page.inner_text("#dialog-host")
        page.click("#dlg-ok" if keep_mine else "#dlg-cancel"); page.wait_for_timeout(500)
        return said, page.evaluate("store.getDoc('jobs', 'two')")
    said, j = clash("mine 2", "theirs 2", True)
    check("v7.1.1 fix 3: the same box changed by both: both versions are shown", "mine 2" in said and "theirs 2" in said and "Notes" in said)
    check("v7.1.1 fix 3: Keep mine saves mine", j["notes"] == "mine 2" and j["start"] == "13:00")
    said, j = clash("mine 3", "theirs 3", False)
    check("v7.1.1 fix 3: Keep theirs keeps theirs and still saves my other box", j["notes"] == "theirs 3" and j["start"] == "12:00")

    # fix 2: hidden month and the message when the Sheet does not answer
    page.evaluate("""() => { window.__sent = []; window.__down = false;
        Roster.useTransport(async p => { window.__sent.push(p); if (window.__down) throw new Error('no answer'); return { ok: true, months: p.months }; }, 30);
        Roster.RETRIES.splice(0, 5, 20, 20, 20, 20, 20); }""")
    page.click("[data-av-tab=team]"); page.evaluate("availMonth = addMonths(thisMonth(), 2); renderAvailability(); watchMonthJobs()"); page.wait_for_timeout(300)
    m2 = page.evaluate("availMonth")
    page.evaluate("commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [] } }])"); page.wait_for_timeout(200)
    page.evaluate("async () => { const r = rosterPeople().find(x => x.uid === 'u-member'); await saveDay(r, '11', 'S', null, []); }"); page.wait_for_timeout(300)
    check("v7.1.1 fix 2: booking in a hidden month sends nothing", page.evaluate("window.__sent.length") == 0)
    page.evaluate("window.__down = true"); page.click(f"[data-av-publish='{m2}']"); page.wait_for_selector("#shows-sheet-bar", timeout=5000)
    check("v7.1.1 fix 6: Publish while the Sheet is down: six tries, then a message with Try again", page.evaluate("window.__sent.length") == 6 and page.is_visible("#shows-sheet-retry"))
    page.evaluate("window.__down = false; window.__sent = []"); page.click("#shows-sheet-retry"); page.wait_for_timeout(300)
    s1 = page.evaluate("window.__sent")
    check("v7.1.1 check A: Try again sends the published month, with no booking notices, and the message closes", len(s1) == 1 and s1[0]["months"] == [m2] and not s1[0]["notices"] and page.locator("#shows-sheet-bar").count() == 0)
    page.evaluate("window.__down = true; window.__sent = []"); page.evaluate("async () => { const r = rosterPeople().find(x => x.uid === 'u-member'); await saveDay(r, '12', 'C', null, []); }")
    page.wait_for_selector("#shows-sheet-bar", timeout=5000)
    page.click(f"[data-av-publish='{m2}']"); page.wait_for_timeout(500)
    page.evaluate("window.__down = false; window.__sent = []"); page.click("#shows-sheet-retry"); page.wait_for_timeout(400)
    s2 = page.evaluate("window.__sent")
    check("v7.1.1 check A: Hide again before Try again: the waiting update and its notice are cancelled, only the hide goes", len(s2) == 1 and s2[0]["months"] == [m2] and not s2[0]["notices"] and page.evaluate(f"monthPublished('{m2}')") is False)
    page.evaluate("Roster.useTransport(null)")

    # fix 4: shared gear list
    page.evaluate("""() => store.commitPlain([{ op: 'set', col: 'shows', id: 'job_two', data: { title: 'Show two', month: thisMonth(), titleLower: 'show two', showDate: today(), venue: 'LT1', createdByUid: 'u-member', createdBy: 'member@showbase.com', createdByName: 'Marcus',
        signedOutAt: new Date().toISOString(), status: 'out', items: ['A', 'B', 'C'].map(n => ({ name: 'Item ' + n, qty: 1, accounted: false })), missingCount: 0, history: [], jobId: 'two', crewUids: ['u-member', 'u-admin'] } }])""")
    page.click(".nav-item[data-view=shows]"); page.wait_for_timeout(200)
    if not page.locator("[data-signin='job_two']").count(): page.click("[data-show-toggle='job_two']")
    # a colleague ticks A and adds a line; this screen is held on the old copy (as when the news has not arrived yet)
    page.evaluate("""() => { const old = shows.find(s => s.id === 'job_two'); return store.commitPlain([{ op: 'update', col: 'shows', id: 'job_two', data: {
        items: [...old.items.map((x, i) => i === 0 ? { ...x, accounted: true } : x), { name: 'Item D', qty: 2, accounted: false }] } }]).then(() => saveSharedTicks(old, { 1: true })); }"""); page.wait_for_timeout(300)
    it = page.evaluate("store.getDoc('shows', 'job_two').then(s => s.items)")
    check("v7.1.1 fix 4: my tick, made on an old copy of the list, keeps the colleague's tick and new line", [x["accounted"] for x in it] == [True, True, False, False] and len(it) == 4)
    page.evaluate("() => { const old = shows.find(s => s.id === 'job_two'); signInShow({ ...old, items: old.items.slice(0, 3) }); }"); page.wait_for_selector("#dlg-form")
    check("v7.1.1 fix 4: Sign In counts the line a colleague just added", "Item D" in page.inner_text("#dialog-host") and "2 missing" in page.inner_text("#dialog-host"))
    page.evaluate("store.getDoc('shows', 'job_two').then(s => store.commitPlain([{ op: 'update', col: 'shows', id: 'job_two', data: { items: s.items.map((x, i) => i === 2 ? { ...x, accounted: true } : x) } }]))"); page.wait_for_timeout(200)
    page.click("#dlg-ok"); page.wait_for_timeout(400)
    check("v7.1.1 fix 4: the list changed while the question was open: it asks again with the new list", page.is_visible("#dlg-form") and "1 missing" in page.inner_text("#dialog-host"))
    page.click("#dlg-ok"); page.wait_for_timeout(300)
    sd = page.evaluate("store.getDoc('shows', 'job_two')")
    check("v7.1.1 fix 4: ...and signs in with nothing dropped", sd["status"] == "in" and len(sd["items"]) == 4 and sd["missingCount"] == 1)

    page.reload(); page.wait_for_selector("#login-screen:not(.hidden)")
    check("no console or page errors", not errors)
    browser.close()

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)}/{len(results)} v7.0 browser checks passed")
for e in errors[:5]: print("ERR", e[:200])
sys.exit(1 if bad else 0)
