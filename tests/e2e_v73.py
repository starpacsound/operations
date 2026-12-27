"""v7.2 / v7.3 browser checks in offline demo mode (?demo), on a device set to New York time: hidden months kept apart, publish and hide,
booking and loan races, Inventory Check rows, gear warnings, older months on request, Singapore time.
Run:  python3 -m http.server 8765 --directory public   then   python3 tests/e2e_v73.py"""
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
    page.evaluate("needStock().then(() => { stockHeld = 0; followStock(currentView); })")       # Today itself reads no stock


def logout(page):
    page.evaluate("doSignOut()"); page.wait_for_selector("#login-screen:not(.hidden)")


def doc(page, col, id):
    return page.evaluate("([c, i]) => store.getDoc(c, i)", [col, id])


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = browser.new_context(bypass_csp=True, viewport={"width": 1280, "height": 900}, color_scheme="dark", timezone_id="America/New_York")
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e.stack or e)))
    page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and errors.append(m.text))
    page.goto(BASE); page.wait_for_selector("#login-screen:not(.hidden)")

    # ---------- Singapore time, on a New York device ----------
    sg = "new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())"
    check("today is Singapore's date, not the device's", page.evaluate(f"today() === {sg}"))
    check("times are shown in Singapore time", "02:30" in page.evaluate("fmtDateTime('2026-12-25T18:30:00.000Z')") and "26" in page.evaluate("fmtDateTime('2026-12-25T18:30:00.000Z')"))
    check("a plain date stays that date", "26" in page.evaluate("fmtDate('2026-12-26')") and "26" in page.evaluate("pdfDate('2026-12-26')"))
    check("month sums cross a year end", page.evaluate("addMonths('2026-12', 1) + addMonths('2027-01', -1) + addMonths('2026-12', 14)") == "2027-012026-122028-02")
    check("the day after 31 Dec 23:30 UTC is counted in Singapore", page.evaluate("localDate(new Date('2026-12-31T16:30:00Z'))") == "2027-01-01")

    # ---------- hidden months: bookings kept apart ----------
    login(page, "admin@showbase.com")
    page.evaluate("commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [] } }])"); page.wait_for_timeout(200)
    H = page.evaluate("(() => { let m = addMonths(thisMonth(), 2); return m < '2027-01' ? '2027-01' : m; })()")
    page.click(".nav-item[data-view=availability]"); page.click("[data-av-tab=team]")
    # one booking saved the old way (before v7.3), and one free day of the member's own
    page.evaluate("""m => store.commitPlain([{ op: 'set', col: 'avail', id: 'u-member_' + m, data: { uid: 'u-member', month: m, name: 'Marcus', casualId: 'C20417', avail: ['05', '09'], soft: ['05'], conf: [], withdrawn: [], updatedAt: nowIso(), updatedBy: 'x' } }])""", H)
    page.evaluate("m => { availMonth = m; renderAvailability(); }", H); page.wait_for_timeout(400)
    bar = page.inner_text("#avail-container")
    check("a hidden month says who still has bookings saved the old way", "1 person still has bookings here saved the old way" in bar and page.locator("[data-av-lock]").count() == 1)
    page.click("[data-av-lock]"); page.wait_for_timeout(500)
    a, d = doc(page, "avail", f"u-member_{H}"), doc(page, "bookings", f"u-member_{H}")
    check("Lock them away moves the booking out of the member's own record", a["soft"] == [] and a["conf"] == [] and d["soft"] == ["05"])
    check("...the member's own free days stay", a["avail"] == ["05", "09"])
    check("...and bookers still see it booked", page.evaluate("dayState(availGrid.find(d => d.uid === 'u-member'), '05')") == "S" and "keeps these bookings from members" in page.inner_text("#avail-container"))
    # a new show with crew, booked through the app
    ok = page.evaluate("""async m => { const row = rosterPeople().find(r => r.uid === 'u-member');
        return saveDay(row, '09', 'S', { fresh: { kind: 'show', title: 'Hidden Gala', start: '14:00', end: '17:00', venue: 'LT1', venues: ['LT1'], notes: '', manpower: [{ role: 'SE', qty: 1 }], breakH: 0 }, role: 'SE' }, []); }""", H)
    page.wait_for_timeout(300)
    a, d = doc(page, "avail", f"u-member_{H}"), doc(page, "bookings", f"u-member_{H}")
    check("a new booking in a hidden month never touches the member's own record", ok and a["soft"] == [] and a["conf"] == [] and sorted(d["soft"]) == ["05", "09"])
    # someone with no record at all, on a day they never marked free
    page.evaluate("async m => saveDay(rosterPeople().find(r => r.uid === 'u-crew'), '11', 'C', null, [])", H); page.wait_for_timeout(300)
    check("booking someone with no record of that month makes none in avail", doc(page, "avail", f"u-crew_{H}") is None and doc(page, "bookings", f"u-crew_{H}")["conf"] == ["11"])
    check("...the grid shows them, with a ? for a day they never marked free", page.locator("[data-av-book='u-crew'][data-day='11']").inner_text() == "?")
    check("...and they still count as not having filled the month in", page.evaluate("!monthFilled(availGrid.find(d => d.uid === 'u-crew'))"))
    gid = page.evaluate("monthJobs.find(j => j.title === 'Hidden Gala').id")
    page.evaluate("id => setShowStatus(monthJobs.find(j => j.id === id), 'C')", gid); page.wait_for_timeout(300)
    a, d = doc(page, "avail", f"u-member_{H}"), doc(page, "bookings", f"u-member_{H}")
    check("Confirm all in a hidden month works on the bookings kept apart", d["conf"] == ["09"] and d["soft"] == ["05"] and a["conf"] == [] and page.evaluate("id => crewStatus(monthJobs.find(j => j.id === id), 'u-member')", gid) == "C")
    page.evaluate("async m => saveDay(rosterPeople().find(r => r.uid === 'u-member'), '05', '', null, [])", H); page.wait_for_timeout(300)
    check("clearing a booking there works too", doc(page, "bookings", f"u-member_{H}")["soft"] == [] and page.evaluate("dayState(availGrid.find(d => d.uid === 'u-member'), '05')") == "A")

    # two bookers at once: soft booked without a show, then both put them on a show
    page.evaluate("async m => saveDay(rosterPeople().find(r => r.uid === 'u-member'), '12', 'S', null, [])", H); page.wait_for_timeout(300)
    r = page.evaluate("""async m => { const row = JSON.parse(JSON.stringify(rosterPeople().find(r => r.uid === 'u-member')));
        const f = t => ({ fresh: { kind: 'show', title: t, start: '14:00', end: '17:00', venue: 'LT1', venues: ['LT1'], notes: '', manpower: [{ role: 'SE', qty: 1 }], breakH: 0 }, role: 'SE' });
        return [await saveDay(row, '12', 'S', f('First'), []), await saveDay(row, '12', 'S', f('Second'), [])]; }""", H)
    page.wait_for_timeout(300)
    check("two bookers put the same soft-booked person on two shows: the second is refused", r == [True, False] and page.evaluate("monthJobs.filter(j => j.date.endsWith('-12')).map(j => j.title).join()") == "First")

    # the member's side
    logout(page); login(page, "member@showbase.com")
    seen = page.evaluate("JSON.stringify([myJobs, availMine])")
    check("the member's device holds nothing of the hidden month's shows or bookings", "Hidden Gala" not in seen and page.evaluate("m => { const d = availMine.find(x => x.month === m); return d.soft.length + d.conf.length; }", H) == 0)
    page.evaluate("m => { switchView('availability'); availMonth = m; renderAvailability(); }", H)
    page.evaluate("async m => { const d = myAvailDoc(m); await saveMine(m, { avail: [...d.avail, '20'], times: {} }, [], d); }", H); page.wait_for_timeout(200)
    check("the member can still mark a free day in it, and the booking stays", "20" in doc(page, "avail", f"u-member_{H}")["avail"] and "09" in doc(page, "bookings", f"u-member_{H}")["conf"])

    # first save of a month while a booker made the record a moment ago
    M2 = page.evaluate("m => addMonths(m, 1)", H)
    page.evaluate("""m => { store._quiet = true; const id = 'u-member_' + m; return store.commitPlain([{ op: 'set', col: 'avail', id, data: { uid: 'u-member', month: m, name: 'Marcus', casualId: 'C20417', avail: ['03'], soft: [], conf: ['03'], withdrawn: [], updatedAt: nowIso(), updatedBy: 'b' } }]).then(() => { availMine = availMineSeen = availMine.filter(d => d.id !== id); return saveMine(m, { avail: ['07'], times: { '07': '09:00-12:00' } }, []); }); }""", M2)
    a = doc(page, "avail", f"u-member_{M2}")
    check("a member's first save of a month adds to a record made a moment ago", a["conf"] == ["03"] and a["avail"] == ["03", "07"] and a["times"]["07"] == "09:00-12:00")

    # publish, then hide again
    logout(page); login(page, "admin@showbase.com")
    page.evaluate("window.__sent = []; Roster.useTransport(async p => { window.__sent.push(p); return { ok: true, months: p.months }; }, 50)")
    page.click(".nav-item[data-view=availability]"); page.click("[data-av-tab=team]")
    page.evaluate("m => { availMonth = m; renderAvailability(); }", H); page.wait_for_timeout(300)
    page.click("[data-av-publish]"); page.wait_for_timeout(1200)
    a, d = doc(page, "avail", f"u-member_{H}"), doc(page, "bookings", f"u-member_{H}")
    check("Publish moves nothing: the bookings stay in their own record", a["conf"] == [] and a["soft"] == [] and d["conf"] == ["09"] and d["soft"] == ["12"])
    check("...the grid reads the same, and the month goes to the Shows Sheet once", page.evaluate("dayState(availGrid.find(d => d.uid === 'u-member'), '09')") == "C" and page.evaluate("m => window.__sent.filter(p => (p.months || []).includes(m)).length", H) == 1)
    logout(page); login(page, "member@showbase.com")
    check("once published the member sees the show and the booking", page.evaluate("myJobs.some(j => j.title === 'Hidden Gala')") and page.evaluate("m => dayState(myAvailDoc(m), '09')", H) == "C")
    page.evaluate("m => commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [] } }])", H); page.wait_for_timeout(300)
    check("hidden again while the member's app is open: the show goes at once", not page.evaluate("myJobs.some(j => j.title === 'Hidden Gala')"))
    page.evaluate("m => commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [m] } }])", H); page.wait_for_timeout(300)
    check("...and published while it is open: it appears", page.evaluate("myJobs.some(j => j.title === 'Hidden Gala')") and page.evaluate("m => dayState(myAvailDoc(m), '12')", H) == "S")
    # the member withdraws from a soft booking of a published month
    page.evaluate("m => { switchView('availability'); availTab = 'mine'; availMonth = m; renderAvailability(); toggleMyDay('12'); }", H); page.wait_for_selector("#dlg-ok"); page.click("#dlg-ok"); page.wait_for_timeout(400)
    d = doc(page, "bookings", f"u-member_{H}")
    check("a member can withdraw from a soft booking; the confirmed one stays", d["soft"] == [] and d["withdrawn"] == ["12"] and d["conf"] == ["09"] and page.evaluate("m => dayState(myAvailDoc(m), '12')", H) == "")
    page.evaluate("m => store.commitPlain([{ op: 'set', col: 'shows', id: 'job_' + Object.values([1])[0], data: { title: 'Old list', titleLower: 'old list', showDate: m + '-09', venue: 'LT1', createdByUid: 'u-admin', status: 'out', items: [], missingCount: 0, jobId: 'x1', crewUids: ['u-member'] } }])", H)
    logout(page); login(page, "admin@showbase.com")
    page.click(".nav-item[data-view=availability]"); page.click("[data-av-tab=team]")
    page.evaluate("m => { availMonth = m; renderAvailability(); }", H); page.wait_for_timeout(300)
    page.click("[data-av-publish]"); page.wait_for_timeout(800)
    d = doc(page, "bookings", f"u-member_{H}")
    check("Hide again moves nothing either", d["conf"] == ["09"] and d["withdrawn"] == ["12"] and page.evaluate("m => !monthPublished(m)", H))
    check("...and takes the crew off a gear list already started", doc(page, "shows", "job_1")["crewUids"] == [])
    page.evaluate("async m => { await store.commitPlain([{ op: 'delete', col: 'shows', id: 'job_1' }]); }", H)
    # two Admins publishing different months at the same moment both keep theirs
    page.evaluate("m => { const old = settings.app; settings.app = { ...old, publishedMonths: [] }; return Promise.all([setMonthPublishedNow(m, true), setMonthPublishedNow(addMonths(m, 1), true)]); }", H); page.wait_for_timeout(300)
    check("two months published at once are both published", page.evaluate("m => [m, addMonths(m, 1)].every(x => settings.app.publishedMonths.includes(x))", H))
    page.evaluate("m => commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [] } }])", H); page.wait_for_timeout(200)

    # what the three checkers found (27 Dec)
    page.evaluate("m => { availMonth = addMonths(m, 2); renderAvailability(); }", H); page.wait_for_timeout(300)
    r = page.evaluate("""async m => { m = addMonths(m, 2); const row = () => rosterPeople().find(r => r.uid === 'u-crew'), wait = () => new Promise(r => setTimeout(r, 150));
        const f = (t, kind) => ({ fresh: { kind, title: t, start: kind === 'show' ? '14:00' : '08:00', end: kind === 'show' ? '17:00' : '10:00', venue: 'LT1', venues: ['LT1'], notes: '', manpower: [{ role: 'SE', qty: 1 }], breakH: 0 }, role: 'SE' });
        await saveDay(row(), '03', 'C', f('Conf Show', 'show'), []); await wait();
        await saveDay(row(), '03', 'S', f('Soft Call', 'maint'), jobsOfPerson('u-crew', m + '-03')); await wait();
        const both = dayState(row().doc, '03');
        await deleteJob(monthJobs.find(j => j.title === 'Conf Show')); await wait();
        const left = dayState(row().doc, '03');
        await saveDay(row(), '06', 'C', null, []); await wait();
        await saveDay(row(), '07', 'S', f('Unconfirmed', 'show'), []); await wait();
        await commitOps([{ op: 'set', col: 'jobs', id: 'unc6', data: { ...monthJobs.find(j => j.title === 'Unconfirmed'), id: undefined, date: m + '-06', crew: [], crewUids: [], showSt: 'S' } }]); await wait();
        await addPersonToJob(monthJobs.find(j => j.id === 'unc6'), 'u-crew', 'se'); await wait();
        await saveDay(row(), '09', 'S', null, []); await wait();
        return [both, left, dayState(row().doc, '06')]; }""", H)
    check("a soft call on a confirmed day keeps it confirmed; deleting the show leaves the day as the call is; a day confirmed on its own stays confirmed", r == ["C", "S", "C"])
    page.evaluate("m => commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [addMonths(m, 2)] } }])", H); page.wait_for_timeout(200)
    logout(page); login(page, "crew@showbase.com")
    page.evaluate("m => { switchView('availability'); availTab = 'mine'; availMonth = addMonths(m, 2); renderAvailability(); toggleMyDay('09'); }", H); page.wait_for_selector("#dlg-ok"); page.click("#dlg-ok"); page.wait_for_timeout(400)
    a, d = page.evaluate("m => Promise.all([store.getDoc('avail', 'u-crew_' + addMonths(m, 2)), store.getDoc('bookings', 'u-crew_' + addMonths(m, 2))])", H)
    check("withdrawing does not mark the person's other booked days as days they said they are free", (a or {}).get("avail", []) == [] and d["withdrawn"] == ["09"] and d["conf"] == ["06"])
    logout(page); login(page, "admin@showbase.com")
    page.evaluate("m => commitOps([{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [] } }])", H); page.wait_for_timeout(200)

    # ---------- Today: short of crew ----------
    page.evaluate("""async () => { const date = addDays(2), m = date.slice(0, 7), day = date.slice(8);
        await store.commitPlain([{ op: 'set', col: 'jobs', id: 'short1', data: { kind: 'show', title: 'Short Show', date, month: m, start: '14:00', end: '17:00', venue: 'LT1', manpower: [{ role: 'SE', qty: 1 }], crew: [{ uid: 'u-ken', name: 'Ken', casualId: 'C20900', role: 'SE', st: 'S' }], crewUids: ['u-ken'] } },
            { op: 'set', col: 'avail', id: 'u-ken_' + m, data: { uid: 'u-ken', month: m, name: 'Ken', casualId: 'C20900', avail: [day], soft: [day], conf: [], withdrawn: [], updatedAt: nowIso(), updatedBy: 'x' } },
            ...(m >= '2027-01' ? [{ op: 'merge', col: 'settings', id: 'app', data: { publishedMonths: [m] } }] : [])]); }""")
    page.click(".nav-item[data-view=today]"); page.wait_for_timeout(500)
    check("Today: a full show is not short of crew", "Short Show" not in page.inner_text("#today-container"))
    page.evaluate("(() => { const date = addDays(2), m = date.slice(0, 7), day = date.slice(8); return store.commitPlain([{ op: 'update', col: 'avail', id: 'u-ken_' + m, data: { avail: [], soft: [], withdrawn: [day], updatedAt: nowIso() } }]); })()"); page.wait_for_timeout(400)
    check("...once the person withdraws it is", "Short Show" in page.inner_text("#today-container") and "SE 0/1" in page.inner_text("#today-container"))

    # ---------- loans ----------
    r = page.evaluate("""async () => { const a = inventory.find(x => x.condition === 'Available'), l = { id: 'ln-x' };
        await store.commitPlain([{ op: 'set', col: 'loans', id: 'ln-x', data: { status: 'requested', requestedByUid: 'u-member', requestedBy: 'm', items: [], assigned: [], history: [] } }]);
        const mk = () => { const m = wfAssetOps(a, { condition: 'On Loan' }, 'loans', l.id, 'approved'); m.ops.forEach(o => { o.must = { condition: 'Available' }; o.mustSay = assetLabel(a); }); return m.ops; };
        const first = mk(), second = mk(); await commitOps(first); let said = ''; const logs = (await store.getAll('logs')).length;
        try { await commitOps([{ op: 'update', col: 'loans', id: 'ln-x', must: { status: 'requested' }, mustSay: 'This loan request', data: { status: 'approved' } }, ...second]); } catch (e) { said = e.message; }
        return { said, label: assetLabel(a), status: (await store.getDoc('loans', 'ln-x')).status }; }""")
    check("lending a unit someone else just lent is refused, named, and nothing is saved", r["label"] in r["said"] and "nothing was saved" in r["said"] and r["status"] == "requested")

    # ---------- Inventory Check ----------
    page.click(".nav-item[data-view=check]"); page.wait_for_timeout(300)

    page.evaluate("""() => commitOps([{ op: 'set', col: 'audits', id: 'rd-2', data: { name: 'Second round', venue: 'Cable Store', status: 'open', shards: 1, startedBy: 'x', startedByName: 'x', startedAt: nowIso() } }])"""); page.wait_for_timeout(300)
    page.click("[data-round='rd-2']"); page.wait_for_timeout(200)
    page.evaluate("rackExpandAll('check', true)"); page.wait_for_timeout(200)
    check("only the round on screen is followed", page.evaluate("ticksKey === curRound().id && Object.keys(checks).every(k => k.startsWith(ticksKey + '_'))"))
    page.evaluate("""() => { window.__saves = []; const c = store.commit; store.commit = (ops, o) => { if (ops.some(x => x.col === 'checkTicks')) window.__saves.push(ops); return c(ops, o); };
        window.__trees = 0; const r = renderTree; renderTree = m => { window.__trees++; return r(m); }; }""")
    boxes = page.locator("#check-container .check-box:not(:checked)")
    ids = boxes.evaluate_all("l => l.slice(0, 4).map(x => x.dataset.id)")
    n0 = page.evaluate("Object.values(checks).filter(c => c.checked).length")
    first = page.locator(f"#check-container .check-box[data-id='{ids[0]}']"); first.evaluate("e => { e.closest('tr').__same = 1; }")
    for i in ids:
        page.locator(f"#check-container .check-box[data-id='{i}']").check()
    check("a tick shows at once, before it is saved", page.evaluate("window.__saves.length") == 0 and "is-checked" in (page.locator(f"#check-container .check-box[data-id='{ids[0]}']").evaluate("e => e.closest('tr').className")))
    page.wait_for_timeout(1500)
    saves = page.evaluate("window.__saves.length"); shards = page.evaluate("ids => new Set(ids.map(i => tickShard(i, curRound().shards))).size", ids)
    check("ticks made together are saved together (one save per tick record)", saves == shards and page.evaluate("Object.values(checks).filter(c => c.checked).length") == n0 + 4)
    check("only their rows were redrawn, not the page", page.evaluate("window.__trees") == 0 and first.evaluate("e => e.closest('tr').__same === 1"))
    check("the round's count follows", f"{n0 + 4} /" in page.inner_text("#check-round"))
    page.evaluate("""() => { const r = curRound(), a = roundScope(r).find(x => !isChecked(x.id)); window.__other = a.id; const n = tickShard(a.id, r.shards);
        return store.commitPlain([{ op: 'merge', col: 'checkTicks', id: r.id + '_' + n, data: { roundId: r.id, shard: n, last: a.id, ticks: { [a.id]: { checked: true, at: nowIso(), by: 'x', byName: 'Colleague', byUid: 'u-member' } } } }]); }"""); page.wait_for_timeout(300)
    row = page.evaluate("document.querySelector(`#check-container .check-box[data-id=\"${window.__other}\"]`).closest('tr').innerText")
    check("a colleague's tick appears on its row only", "Colleague" in row and page.evaluate("window.__trees") == 0)
    keep = page.evaluate("Object.values(checks).filter(c => c.checked).length"); old = page.evaluate("curRound().id")
    page.locator("#check-rounds [data-round]:not(.active)").first.click(); page.wait_for_timeout(300)
    check("switching round follows the other one, and the first keeps its bar as last seen", page.evaluate("ticksKey") != old and page.evaluate("id => roundSeen.get(id)", old) == keep)
    page.evaluate("id => finishRound(audits.find(r => r.id === id), true)", old); page.wait_for_timeout(300)
    check("finishing a round that is not on screen counts its stored ticks", doc(page, "audits", old)["summary"]["checked"] == keep)

    # ---------- gear warnings ----------
    page.click(".nav-item[data-view=shows]"); page.wait_for_timeout(300)
    page.evaluate("openNewShow()"); page.wait_for_selector("#sh-form")
    item = page.evaluate("equipmentList().find(e => e.available > 0 && e.available < 9)")
    page.fill("#sh-search", item["name"]); page.press("#sh-search", "Escape"); page.press("#sh-search", "Enter")
    page.wait_for_selector("[data-qty='0']", timeout=3000)
    check("gear within stock has no warning", page.inner_text("[data-short='0']") == "" or "already out" in page.inner_text("[data-short='0']"))
    page.fill("[data-qty='0']", "99")
    check("more than there is: the line says how many are available", f" of {item['total']} free" in page.inner_text("[data-short='0']"))
    page.evaluate("closeDynModal()")

    # ---------- older months of my own ----------
    logout(page)
    old_m = page.evaluate("addMonths(thisMonth(), -4)")
    page.evaluate("m => store.commitPlain([{ op: 'set', col: 'jobs', id: 'old1', data: { kind: 'show', title: 'Old Gig', date: m + '-10', month: m, start: '14:00', end: '17:00', venue: 'LT1', manpower: [], crew: [{ uid: 'u-member', name: 'Marcus', casualId: 'C20417', role: 'SE' }], crewUids: ['u-member'] } }])", old_m)
    login(page, "member@showbase.com")
    check("an old show is not loaded at opening", not page.evaluate("myJobs.some(j => j.id === 'old1')"))
    page.click(".nav-item[data-view=events]"); page.wait_for_timeout(200)
    for _ in range(4):
        page.click("[data-ev-month='-1']"); page.wait_for_timeout(150)
    check("...and appears when the Show Calendar goes back to its month", "Old Gig" in page.inner_text("#events-container"))

    # ---------- stock listener pause ----------
    r = page.evaluate("""async () => { Bundles.timing.away = 100; switchView('today'); const inUse = viewUses('today', 'inventory'); switchView('guides'); await new Promise(r => setTimeout(r, 250));
        const id = inventory[0].id; await store.commit([{ op: 'update', col: 'inventory', id, data: { remarks: 'while away', updatedAt: nowIso(), updatedBy: 'x' } }]);
        await new Promise(r => setTimeout(r, 150)); const before = assetById(id).remarks; switchView('catalogue'); await new Promise(r => setTimeout(r, 400)); return [before, assetById(id).remarks]; }""")
    check("stock changes are not followed on a page without stock, and are there when a stock page opens", r[0] != "while away" and r[1] == "while away")
    browser.close()

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)}/{len(results)} v7.2 / v7.3 checks passed")
if errors:
    print("PAGE ERRORS:"); [print("  " + e[:600]) for e in errors[:10]]
sys.exit(1 if bad or errors else 0)
