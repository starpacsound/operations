// The Release check panel (public/js/release.js): Prepare gear lists never invents a month, and the panel says which versions it needs and found.
// Run: node tests/release_check.test.cjs
const fs = require("fs"), path = require("path"), vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "../public/js/release.js"), "utf8");
let pass = 0, all = 0;
const check = (n, ok) => { all++; if (ok) pass++; console.log((ok ? "PASS " : "FAIL ") + n); };
const clone = x => JSON.parse(JSON.stringify(x));

function world(db, o = {}) {
    const w = { toasts: [], writes: 0, asked: [], stamps: [], box: o.box || {} }, els = {};
    const denied = () => Object.assign(new Error("no"), { code: "permission-denied" });
    const ctx = vm.createContext({ console, Promise, Map, Set, JSON, Date, Math, Object, Array, String, Number, Error, RegExp, setTimeout, clearTimeout, window: { APP_CONFIG: o.urls || {} }, localStorage: { getItem: k => w.box[k] || null, setItem(k, v) { w.box[k] = String(v); }, removeItem(k) { delete w.box[k]; } },
        store: { mode: "cloud", getAll: async c => Object.entries(db[c] || {}).map(([id, d]) => ({ id, ...clone(d) })),
            getDoc: async (c, id) => { w.asked.push(c + "/" + id); if (c === "release") { if ((o.rules || []).includes(id)) return null; throw denied(); } const d = (db[c] || {})[id]; return d ? { id, ...clone(d) } : null; } },
        fetch: async url => ({ json: async () => ({ ok: true, release: (o.scripts || {})[url], ...((o.more || {})[url] || {}) }) }),
        commitOps: async ops => {
            const set = [];
            for (const op of ops) {
                const made = op.op === "read" ? op.build(op.reads.map(([c, id]) => (db[c] || {})[id] ? { id, ...clone(db[c][id]) } : null)) : [op];
                made.forEach(x => { if ((o.refuse || []).includes(x.id)) throw denied(); set.push(x); });
            }
            set.forEach(x => { if (!x.col) return; w.writes++; db[x.col] = db[x.col] || {}; db[x.col][x.id] = { ...(db[x.col][x.id] || {}), ...clone(x.data) }; });
        },
        Bundles: { inGroups: (l, f) => Promise.all(l.map(f)), setStamp: (a, b) => w.stamps.push([a, b]), stamping: () => true, KEPT_COLS: new Set() }, Hidden: { prepare: async (m, tell, paused) => { w.prepared = paused; return { month: m, before: 1, after: 1, filled: 0, twice: [] }; } }, settings: { app: clone((db.settings || {}).app || {}) },
        $: id => els[id] || null, esc: s => String(s), uniq: a => [...new Set(a)], plural: (n, x) => `${n} ${x}${n === 1 ? "" : "s"}`, toast: (t, k) => w.toasts.push([t, k]), isAdmin: () => true, isPrimary: () => !!o.primary, canBook: () => true,
        fmtDate: d => d, fmtDateTime: d => d, monthTitle: m => m, addMonths: (m, n) => { const d = new Date(m + "-01T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); }, thisMonth: () => "2026-12", monthsAhead: () => 6, PUBLISH_FROM: "2027-01", myEmail: () => "a@x", myName: () => "A", nowIso: () => new Date().toISOString(), makeLog: () => ({}), friendlyError: e => e.message, NO_CONNECTION: "No connection", APP_VERSION: "9.9.9" });
    ctx.gearMonthsOn = () => !!ctx.settings.app.gearMonths;
    vm.runInContext(src + "\nthis.R = Release;", ctx);
    return { w, ctx, R: ctx.R, els };
}
const needed = /rules: \["(rules-[\d-]+)"/.exec(src)[1];
const lists = () => ({
    settings: { app: { publishedMonths: [] } },
    jobs: { good: { date: "2027-02-10", month: "2027-02" }, nodate: { title: "Lost its date" }, old: { date: "2026-11-03" } },
    shows: {
        plain: { title: "Workshop", showDate: "2026-12-01" }, has: { title: "Has one", jobId: "good", month: "2027-02" }, job_good: { title: "Gala", jobId: "good", showDate: "2027-02-10" }, job_old: { title: "Older", jobId: "old" },
        job_gone: { title: "Show was deleted", jobId: "gone" }, job_nodate: { title: "Show has no date", jobId: "nodate", signedOutAt: "2026-12-20T00:00:00Z" }, job_bad: { title: "Bad date", jobId: "gone2", showDate: "2027-13-45" }
    }
});

(async () => {
    // ---------- a list whose show is gone or has no date
    const db = lists(), a = world(db, { rules: [needed] }); await a.R.prepareLists();
    check("no gear list ever gets an invented month", !Object.values(db.shows).some(s => s.month === "2026-01" || s.month === "2026-12" || s.month === "2027-13"));
    check("lists that are certain get their month: the show's own, or none for an ordinary sign-out", db.shows.job_good.month === "2027-02" && db.shows.job_old.month === "2026-11" && db.shows.plain.month === "");
    check("uncertain and damaged lists are left exactly as they were", JSON.stringify([db.shows.job_gone, db.shows.job_nodate, db.shows.job_bad]) === JSON.stringify([lists().shows.job_gone, lists().shows.job_nodate, lists().shows.job_bad]));
    check("...and it is not called finished", !db.settings.app.gearMonths && !a.ctx.settings.app.gearMonths && a.w.toasts.some(t => /3 gear lists/.test(t[0])));
    check("the ones to look at are remembered for the Admins (numbers only: everybody can read that record)", [...(db.settings.app.gearUnclear || [])].sort().join() === "job_bad,job_gone,job_nodate" && !/deleted|Bad date/.test(JSON.stringify(db.settings.app)));
    const html = a.R.panelHtml();
    check("the panel shows the totals before and after", /7 gear lists/.test(html) && /1 had/.test(html) && /4 have/.test(html) && /3/.test(html));
    // opened again another day, on another computer
    const b = world(db, { rules: [needed] }); await b.R.loadUnclear(); const later = b.R.panelHtml();
    check("opened again another day, the same lists are still named, with the reason", /Show was deleted/.test(later) && /Show has no date/.test(later) && /Bad date/.test(later) && /no longer|deleted/.test(later) && /data-rc-month/.test(later));
    await b.R.decideList("job_gone", "2027-01"); await b.R.decideList("job_nodate", "2027-13");
    check("an Admin gives one its month; a month that can't be right is refused", db.shows.job_gone.month === "2027-01" && !("month" in db.shows.job_nodate) && !db.settings.app.gearMonths);
    await b.R.decideList("job_nodate", ""); check("...or keeps it for Admins and bookers: the list itself stays as it is", !("month" in db.shows.job_nodate) && db.settings.app.gearKept.join() === "job_nodate" && !db.settings.app.gearMonths);
    await b.R.decideList("job_bad", "2026-12"); check("only when every list is decided is it finished", db.settings.app.gearMonths === true && !db.settings.app.gearUnclear.length);
    const c = world(db, { rules: [needed] }); const n0 = JSON.stringify(db.shows); await c.R.prepareLists();
    check("pressed again: nothing changes, and what was decided stays decided", JSON.stringify(db.shows) === n0 && db.settings.app.gearMonths === true);
    // a list the database refuses
    const d2 = lists(); ["job_gone", "job_nodate", "job_bad"].forEach(k => delete d2.shows[k]); const d = world(d2, { rules: [needed], refuse: ["job_good"] }); await d.R.prepareLists();
    check("a list the database refuses holds up no other, and is kept on the list to look at", d2.shows.job_old.month === "2026-11" && d2.shows.plain.month === "" && d2.settings.app.gearUnclear.join() === "job_good" && !d2.settings.app.gearMonths);
    const f2 = lists(); ["job_gone", "job_nodate", "job_bad"].forEach(k => delete f2.shows[k]); const f = world(f2, { rules: [needed] }); await f.R.prepareLists();
    check("nothing uncertain: finished at once", f2.settings.app.gearMonths === true && !(f2.settings.app.gearUnclear || []).length);

    // ---------- expected and found
    const urls = { sheetsWebAppUrl: "B", showsWebAppUrl: "S" };
    const g = world({ settings: { app: { sheetImportUrl: "I" } } }, { rules: ["rules-7-3-2"], urls, scripts: { B: "7.3.2", S: "7.3.4", I: "1.0" } });
    await g.R.checkAll(false); const lines = g.R.panelHtml();
    check("rules: what this app needs and what is published now", lines.includes(`needs ${needed.replace("rules-", "").replace(/-/g, ".")}`) && /found 7\.3\.2/.test(lines));
    check("scripts: the same for the backup, Shows and import scripts", (lines.match(/needs /g) || []).length >= 4 && /Backup Sheet script[\s\S]*?found 7\.3\.2/.test(lines) && /Shows Sheet script[\s\S]*?found 7\.3\.4/.test(lines) && /Sheet import script[\s\S]*?found 1\.0/.test(lines));
    const h = world({}, { rules: [needed] }); await h.R.checkAll(false);
    check("the right rules are named too", new RegExp(`Database rules[\\s\\S]*?found ${needed.replace("rules-", "").replace(/-/g, "\\.")}`).test(h.R.panelHtml()));
    const k = world({}, { rules: [] }); await k.R.checkAll(false); check("rules from before the versions had names", /found an older version/.test(k.R.panelHtml()));

    await (async () => {     // v7.3.7: on top of 7.3.6, with a new backup and guides script
    const urls = { sheetsWebAppUrl: "B", showsWebAppUrl: "S" }, sheet = { settings: { app: { sheetImportUrl: "I" } } }, at = new Date().toISOString(), scripts = { B: "7.3.7", S: "7.3.4", I: "7.3.5" }, more = { B: { full: at } };
    const a = world(clone(sheet), { rules: ["rules-7-3-6", "rules-7-3-5"], urls, scripts, more });
    await a.R.checkAll(false); const p = a.R.panelHtml();
    check("7.3.7 needs its own rules: the ones of 7.3.6 are named as older, the scripts are right", /Database rules<\/b> is an older version[\s\S]*?needs 7\.3\.7 · found 7\.3\.6/.test(p) && (p.match(/is an older version/g) || []).length === 1);
    check("...while those are in, bookings keep getting the database's own time", JSON.stringify(a.w.stamps) === "[[true,true]]" && JSON.parse(a.w.box.sb_rules_seen).r === "rules-7-3-6");
    for (const from of ["rules-7-3-4", "rules-7-3-5", "rules-7-3-6"]) {
        const seen = JSON.stringify({ r: from, at: 5 }), b = world(clone(sheet), { rules: ["rules-7-3-7", "rules-7-3-6"], urls, scripts, box: { sb_rules_seen: seen }, more });
        await b.R.checkAll(false); const q = b.R.panelHtml();
        check(`...put in: everything matches, and the week since the rules came is not counted from the start again (${from})`, !/older version|✗/.test(q) && b.w.box.sb_rules_seen === seen);
    }
    const c = world({}, { rules: [needed], urls, scripts, more: { B: { full: at, fullFailed: true } } }); await c.R.checkAll(false);
    check("a copy that was not complete is a red line, and says the good one was kept", /✗<\/span> <b>Backup of everything<\/b> the last try was not complete\. last made/.test(c.R.panelHtml()) && /good copy was kept/.test(c.R.panelHtml()));
    const paused = primary => world({ settings: { app: { bookingPaused: true } } }, { rules: [needed], primary }), d = paused(true), e = paused(false);
    await d.R.prepare(); await e.R.prepare();
    check("Prepare months while booking is paused: the Primary Admin may, another Admin may not", d.w.prepared === true && e.w.prepared === undefined && /Primary Admin/.test(e.w.toasts[0][0]));
})();
{   // the files on GitHub carry no key: the owner's own settings stay in Google. Pasted over by mistake, the Release check line turns red.
    for (const f of ["apps-script/Code.gs", "apps-script/shows/Code.gs"]) {
        const src = require("fs").readFileSync(require("path").join(__dirname, "..", f), "utf8");
        const ask = code => { const c = { console, ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: {} }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) } }; require("vm").createContext(c); require("vm").runInContext(code, c); return JSON.parse(require("vm").runInContext("doGet().s", c)).release; };
        check(`${f}: no key in the file, and without the owner's settings it says so`, !/AIza/.test(src) && /settings/.test(ask(src)) && /^\d+\.\d+\.\d+$/.test(ask(src.replace("YOUR-OWN-KEY-STAYS-IN-GOOGLE", "mine"))));
    }
}

console.log(`\n${pass}/${all} Release check checks passed`);
    process.exit(pass === all ? 0 : 1);
})().catch(e => { console.log("FAIL stopped: " + e.stack); process.exit(1); });
