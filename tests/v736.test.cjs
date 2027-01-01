// v7.3.6: the read savings. Each keeps an older answer only while the database confirms it.
// Run: node tests/v736.test.cjs
const fs = require("fs"), path = require("path"), vm = require("vm");
const read = f => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const tick = ms => new Promise(r => setTimeout(r, ms || 10));
const H = 3600e3, iso = ms => new Date(Date.now() + ms).toISOString();
const load = () => { const c = vm.createContext({ console: { log() {}, warn() {}, error() {} }, Map, Set, JSON, Date, Promise, setTimeout, clearTimeout, TextEncoder }); vm.runInContext(read("bundles.js") + "\n" + read("people.js") + "\nthis.B = Bundles; this.P = People;", c); return c; };

(async () => {
    // ---------------------------------------------------------------- shared copies. byChg = bookings: their changes carry the database's own time
    const copy = async ({ age, count, changed = 0, people = 100, left = 0, byChg = true, col = "bookings", early = false }) => {
        const { B } = load(), rows = {}, seen = { full: 0, counts: 0, writes: [], rows: [], told: [] }, built = iso(-age);
        for (let i = 0; i < people; i++) rows["u" + i] = { month: "2027-01", updatedAt: iso(-40 * 24 * H) };
        const live = Object.entries(rows).slice(left).map(([id, d]) => ({ id, ...d }));
        const st = { timeOf: x => x, watchDoc: (c, id, cb) => { setTimeout(() => cb({ rows, builtAt: built, mark: built, n: people, ...(byChg ? { by: "chg" } : {}) }, false), 0); return () => {}; },
            watchCol: (c, q, cb) => { const since = (q.where || []).some(w => w[0] === (byChg ? "chg" : "updatedAt")); if (!since) seen.full++; if (since && early) cb(live.slice(0, 1), true); setTimeout(() => cb(since ? live.slice(0, changed).map(r => ({ ...r, updatedAt: iso(0) })) : live, false), 0); return () => {}; },
            commitPlain: async ops => { seen.writes.push(ops[0].data); }, ...(count === "none" ? {} : { count: async () => { seen.counts++; if (count === "error") throw new Error("no"); return count === null ? null : live.length; } }) };
        B.watchCopy(st, { copyCol: "bookingMonths", copyId: "2027-01", liveCol: col, where: [["month", "==", "2027-01"]], canWrite: true, extra: { month: "2027-01" }, byChg }, (r, sure) => { seen.rows = r; seen.told.push([!!sure, seen.counts, seen.full, r.length]); }, () => {}); await tick(40); seen.built = built; return seen;
    };
    // Codex 10: the page may only offer booking once what it shows was confirmed by the database (and counted, for a copy older than a day)
    let s = await copy({ age: 3 * 24 * H, early: true }); check("an older copy is shown at once, but not called checked before the count agrees", s.told.length === 3 && s.told[0][0] === false && s.told[1][0] === false && s.told[2][0] === true && s.told[2][1] === 1 && s.told[2][3] === 100);
    s = await copy({ age: 3 * 24 * H, left: 1 }); check("...a count that differs: checked only with the whole list read again", s.told.slice(0, -1).every(x => !x[0]) && s.told[s.told.length - 1].join() === "true,1,1,99");
    s = await copy({ age: 2 * H, early: true }); check("...a copy of today: checked with the database's first answer, not with this device's memory", s.told.map(x => x[0]).join() === "false,true");
    {   // a colleague's phone saves a newer copy while the roster is open
        const { B } = load(), told = [], inner = []; let outer; const st = { timeOf: x => x, watchDoc: (c, id, cb) => { outer = cb; return () => {}; }, watchCol: (c, q, cb) => { inner.push(cb); return () => {}; }, commitPlain: async () => {}, count: async () => 1 };
        B.watchCopy(st, { copyCol: "bookingMonths", copyId: "2027-01", liveCol: "bookings", where: [], canWrite: false, byChg: true }, (r, ok) => told.push([ok, r.map(x => x.v).join()].join(":")), () => {});
        const doc = (h, v) => ({ rows: { a: { v } }, builtAt: iso(-h * H), mark: iso(-h * H), by: "chg" });
        outer(doc(2, 1), false); inner[0]([], false); outer(doc(1, 2), false); inner[1]([], true); inner[1]([{ id: "a", v: 3 }], false);
        check("...a colleague's newer copy doesn't take the buttons away for a moment", told.join() === "true:1,true:3");
    }
    {   // the page's side of it
        const av = require("fs").readFileSync(require("path").join(__dirname, "../public/js/availability.js"), "utf8"), i = av.indexOf("const bookChecks"), j = av.indexOf("// ---------- New-booking notices"), cbs = [], out = [];
        const c = vm.createContext({ console, Promise, Map, Set, Date, setTimeout, clearTimeout, requestRender() {}, PUBLISH_FROM: "2027-01", canSeeAll: () => true, seesHidden: () => true, memberBlind: () => false, uniq: a => [...new Set(a)], store: {}, Release: { booksStamped: () => true }, Hidden: { COL: "bookings", isOn: () => true, check: async () => true, join: (a, d, id) => ({ id }) },
            Bundles: { watchAvailMonth: (s, m, o, cb, er) => { cbs[0] = cb; cbs[2] = er; return () => {}; }, watchCopy: (s, o, cb) => { cbs[1] = cb; return () => {}; } } });
        vm.runInContext(i < 0 ? "" : av.slice(i, j) + "\nthis.watch = watchBookMonth; this.busy = bookChecking; this.wait = booksChecked;", c);
        const has = !!c.watch, before = has && !c.busy("2027-02"), stop = has && c.watch("2027-02", r => out.push(c.busy("2027-02")), () => {}); await tick(5);
        if (has) { cbs[0]([{ id: "a" }], true); cbs[1]([{ id: "a" }], false); }
        check("the page: what is not checked yet is shown, and booking waits", has && before && out.join() === "true" && c.busy("2027-02") && !c.busy("2027-03"));
        let said = "", through = false; if (has) { await c.wait("2027-02", 60).catch(e => { said = e.message; }); const p = c.wait("2027-02", 2000).then(() => { through = true; }); cbs[1]([{ id: "a" }], true); await p; }
        check("...a booking pressed meanwhile waits for it, and is refused if it takes too long", /still being checked/.test(said) && through && out.join() === "true,false");
        if (has) cbs[2](new Error("x")); let no = ""; if (has) await c.wait("2027-02", 2000).catch(e => { no = e.message; });
        check("...when it can't be checked at all it says so", /couldn't be checked/.test(no)); if (has) stop();
        check("...and another month, or no roster open, is not held up", has && !c.busy("2027-02"));
    }
    {   // the database's own list for this is not made yet: the plain question instead. Its answer can equal this device's memory, so it must ask to be told
        const av = require("fs").readFileSync(require("path").join(__dirname, "../public/js/availability.js"), "utf8"), i = av.indexOf("const bookChecks"), j = av.indexOf("// ---------- New-booking notices"), cb = {};
        const c = vm.createContext({ console, Promise, Map, Set, Date, setTimeout, clearTimeout, requestRender() {}, PUBLISH_FROM: "2027-01", canSeeAll: () => true, seesHidden: () => true, memberBlind: () => false, uniq: a => [...new Set(a)], Release: { booksStamped: () => true }, Hidden: { COL: "bookings", isOn: () => true, check: async () => true, join: (a, d, id) => ({ id }) },
            store: { watchCol: (col, q, f, er, sure) => { f([{ id: "a" }], true); if (sure) f([{ id: "a" }], false); return () => {}; } },      // as Firestore: an equal answer is only reported to who asked for it
            Bundles: { watchAvailMonth: (s, m, o, f) => { f([{ id: "a" }], true); return () => {}; }, watchCopy: (s, o, f, er) => { cb.er = er; return () => {}; } } });
        vm.runInContext(av.slice(i, j) + "\nthis.watch = watchBookMonth; this.busy = bookChecking;", c);
        const stop = c.watch("2027-02", () => {}, () => {}); await tick(5); const err = new Error("index"); err.code = "failed-precondition"; cb.er(err); await tick(5);
        check("...without that index the check still ends, also when nothing changed since", !c.busy("2027-02")); stop();
    }
    s = await copy({ age: 2 * H }); check("a copy of today is used as before, without counting", s.full === 0 && s.counts === 0 && s.rows.length === 100);
    s = await copy({ age: 3 * 24 * H }); check("bookings copied three days ago are used when the count agrees (1 read instead of 100)", s.full === 0 && s.counts === 1 && s.rows.length === 100);
    s = await copy({ age: 3 * 24 * H, left: 1 }); check("a record left the list without a trace: the count differs, so the whole list is read and it is gone", s.full === 1 && s.rows.length === 99);
    s = await copy({ age: 3 * 24 * H, count: null }); check("no count to be had: the whole list, as before", s.full === 1);
    s = await copy({ age: 3 * 24 * H, count: "error" }); check("...also when counting fails", s.full === 1);
    s = await copy({ age: 3 * 24 * H, count: "none" }); check("...and when the app has no way to count", s.full === 1);
    s = await copy({ age: 8 * 24 * H }); check("older than a week: always the whole list", s.full === 1 && s.counts === 0);
    s = await copy({ age: 25 * H, byChg: false }); check("free days and people (the device's own time) are read in full once a day, as before", s.full === 1 && s.counts === 0);
    s = await copy({ age: 2 * H, changed: 10 }); const w10 = s.writes.length; s = await copy({ age: 2 * H, changed: 11 });
    check("a copy is saved again after more than 10 changes", w10 === 0 && s.writes.length === 1 && Date.parse(s.writes[0].mark) > Date.now() - 5000);
    check("...and keeps the day of the last full reading, so a mistake in it can't go on for ever", s.writes[0].builtAt === s.built);
    s = await copy({ age: 3 * 24 * H, changed: 11 }); check("...also an older one, once the count agrees", s.full === 0 && s.writes.length === 1 && s.writes[0].builtAt === s.built);
    s = await copy({ age: 9 * 24 * H }); check("a full reading starts a new day", s.writes.length === 1 && Date.parse(s.writes[0].builtAt) > Date.now() - 5000);

    // ---------------------------------------------------------------- lists kept on the device: older records without the database's time
    const kept = async ({ n, sure = true, off = 0, edit = false }) => {
        const { B } = load(); B.clock.sure = sure; B.clock.off = off;
        const rows = Array.from({ length: n }, (_, i) => ({ id: "l" + i, status: "x", v: 1 })), seen = { full: 0, since: 0, counts: 0, rows: [], from: null };
        const st = { mode: "demo", timeOf: x => x, count: async () => { seen.counts++; return rows.length; },
            watchCol: (c, q, cb) => { const w = (q.where || []).find(x => x[0] === "chg"); if (w) { seen.since++; seen.from = w[2]; } else seen.full++;
                setTimeout(() => cb((w ? rows.filter(r => r.chg > w[2]) : rows).map(r => ({ ...r })), false), 0); return () => {}; } };
        const o = { col: "loans", key: "k", q: { where: [["status", "==", "x"]] }, keep: r => r.status === "x", on: () => true };
        const stop = B.watchKept(st, o, r => { seen.rows = r; }, () => {}); await tick(1600); stop();
        const opened = Date.now();
        if (edit) { rows[0] = { ...rows[0], v: 2, chg: opened - 10 * 60e3 }; }       // changed 10 minutes before: a record written while the first list was on its way
        Object.assign(seen, { full: 0, since: 0, counts: 0, rows: [] });
        const stop2 = B.watchKept(st, o, r => { seen.rows = r; }, () => {}); await tick(60); stop2();
        return seen;
    };
    const [a, b, c, d, e] = await Promise.all([kept({ n: 30 }), kept({ n: 30, sure: false }), kept({ n: 2 }), kept({ n: 30, edit: true }), kept({ n: 30, off: 2 * H })]);
    check("30 older records without a time: the second opening asks only what changed and counts", a.full === 0 && a.since === 1 && a.counts === 1 && a.rows.length === 30);
    check("...not when this device's clock could not be compared with the site's", b.full === 1);
    check("one or two records: the list itself is cheaper than asking twice", c.full === 1 && c.since === 0);
    check("...a change around the first answer is not missed", d.full === 0 && d.rows.find(r => r.id === "l0").v === 2);
    check("...a device with a wrong clock uses the site's time", e.full === 0 && Math.abs(e.from - (Date.now() + 2 * H - 16 * 60e3)) < 10e3);

    // ---------------------------------------------------------------- the store's own listener: told once the server confirms what was here
    const src = require("fs").readFileSync(require("path").join(__dirname, "../public/js/store.js"), "utf8"), at = src.indexOf("        watchCol: (col, q, cb, onErr, sure)"), part = src.slice(at, src.indexOf("\n        },\n", at) + 10);
    const listen = sure => { const got = []; let send, meta;
        const query = () => ({ onSnapshot: (o, f) => { meta = o.includeMetadataChanges; send = f; return () => {}; } });
        new Function("ReadStats", "query", "rows", `return {${part}};`)({ add() {} }, query, s => s.ids).watchCol("shows", {}, (r, c) => got.push(r.join("") + (c ? "c" : "s")), () => {}, sure);
        return { got, meta, snap: (ids, fromCache, changed) => send({ ids, size: ids.length, metadata: { fromCache }, docChanges: () => Array(changed).fill({ doc: { metadata: {} } }) }) }; };
    const L = listen(true); L.snap(["a"], true, 1); L.snap(["a"], false, 0); L.snap(["a"], true, 0); L.snap(["a"], false, 0); L.snap(["a", "b"], false, 1);
    check("a list that waits for the server hears of it once, also when the answer is the same; a short signal drop brings nothing", L.meta === true && L.got.join() === "ac,as,abs");
    check("...and the other lists listen as before", listen(false).meta === false && listen().meta === false);

    console.log(`\n${pass}/${pass + fail} v7.3.6 read checks passed`);
    process.exit(fail ? 1 : 0);
})();
