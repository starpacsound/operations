// Offline checks of v7.3.4: a damaged stock record, damaged lines, log lines, the time stamp on bookings.
// Run: node tests/v734.test.cjs
const fs = require("fs"), path = require("path");
const read = f => fs.readFileSync(path.join(__dirname, "../public/js", f), "utf8");
const B = new Function(read("bundles.js") + "\nreturn Bundles;")();
let pass = 0, all = 0;
const check = (n, ok) => { all++; if (ok) pass++; else console.log("FAIL " + n); };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
    // ---- a damaged line in the stock's change record
    const good = { seq: 5, updatedAt: "x", bundles: { a: { cat: "Mics", v: 5, n: 2, sz: 9 }, b: { cat: "Cables", v: 3, n: 1, sz: 9 } }, recent: [{ s: 5, b: "a", id: "m1" }] };
    const r0 = B.readMeta(good);
    check("a sound record is used as it is", r0.sound === good && !r0.broken && !r0.bad.length);
    for (const [name, m] of [["an empty group", { ...good, bundles: { ...good.bundles, x: null } }], ["an empty change", { ...good, recent: [null, ...good.recent] }], ["a text for a group", { ...good, bundles: { ...good.bundles, x: "junk" } }],
        ["no groups at all", { ...good, bundles: null }], ["no list of changes", { ...good, recent: "x" }]]) {
        const r = B.readMeta(m);
        check(`${name}: read without stopping, and said to be damaged`, r.broken && r.sound.recent.every(e => e && typeof e.b === "string") && Object.values(r.sound.bundles).every(b => b && b.cat));
    }
    // the app keeps showing the stock it has, and says it can't be relied on; a repair is taken at once
    {
        const docs = { a: { cat: "Mics", v: 5, items: { m1: { category: "Mics", model: "SM58" }, m2: { category: "Mics", model: "SM57" } } }, b: { cat: "Cables", v: 3, items: { c1: { category: "Cables", model: "XLR" } } } };
        let cb = null, got = null;
        const st = { mode: "cloud", watchDoc: (c, i, f) => { cb = f; return () => {}; }, watchCol: () => () => {}, getDoc: async (c, id) => c === "invBundles" && docs[id] ? { id, ...JSON.parse(JSON.stringify(docs[id])) } : null, getAll: async () => [], count: async () => 3 };
        const stop = B.watchInventory(st, { uid: "u", cats: [] }, (rows, info) => { got = { rows, info }; }, e => { got = { err: e }; });
        cb(good, false); await wait(60);
        check("stock: the whole list first", got && got.rows && got.rows.length === 3 && !got.info.short);
        cb({ ...good, seq: 6, bundles: { ...good.bundles, a: null }, recent: [null] }, false); await wait(60);
        check("stock: a group blanked by hand stays on screen, marked as damaged", got.rows.length === 3 && got.info.short === "damaged");
        cb({ ...good, seq: 7 }, false); await wait(60);
        check("stock: once repaired everything is normal again", got.rows.length === 3 && !got.info.short);
        stop();
        let got2 = null; const stop2 = B.watchInventory(st, { uid: "u2", cats: [] }, (rows, info) => { got2 = { rows, info }; }, () => {});
        cb({ ...good, seq: 6, bundles: { ...good.bundles, a: null }, recent: [null] }, false); await wait(60);
        check("stock: a phone opening for the first time then still gets the assets", got2 && got2.rows.length === 3 && got2.info.short === "damaged");
        stop2();
    }

    // ---- damaged lines of gear lists, loans and venues
    const s = { id: "s", items: [{ name: "SM58", qty: 2, accounted: true }, null, { name: "XLR", qty: 5 }], history: [null, { status: "out" }] }, m = B.mend("shows", "s", s);
    check("a damaged gear line keeps its place and is marked", m.items.length === 3 && m.items[1].damaged === true && m.items[1].qty === 0 && m.items[0] === s.items[0] && m.items[2].name === "XLR" && m.history.length === 1);
    check("...the record itself is not touched, and a sound one is passed on as it is", s.items[1] === null && B.mend("shows", "x", { items: [{ name: "a", qty: 1 }], history: [] }).items[0].name === "a" && (d => B.mend("shows", "x", d) === d)({ items: [], history: [] }));
    check("a list that is no list doesn't stop the page", B.mend("shows", "x", { items: "junk" }).items[0].damaged === true);
    const l = B.mend("loans", "l", { items: [{ name: "x", qty: 1 }], assigned: [{ assetId: "a", label: "A" }, null] });
    check("a damaged loan unit is marked", l.assigned.length === 2 && l.assigned[1].damaged === true && !l.items[0].damaged);
    check("empty venues are left out", B.mend("settings", "venues", { list: ["LT1", null, "", "Arc"], colors: {} }).list.join() === "LT1,Arc" && (d => B.mend("settings", "app", d) === d)({ list: [null] }));

    // ---- log lines
    const line = { action: "Edited", note: "n", assetLabel: "A", changes: [{ field: "Remarks", from: "a", to: "b" }] }, p = B.packLog(line);
    check("a log line is kept as text and read back as it was", Array.isArray(p.changes) && p.changes.length === 0 && typeof p.changesText === "string" && JSON.stringify(B.readLog(p).changes) === JSON.stringify(line.changes) && !("changesText" in B.readLog(p)));
    check("an older line still reads", B.readLog(line) === line);
    check("a line with no changes stays small", !("changesText" in B.packLog({ note: "", assetLabel: "", changes: [] })));
    const big = B.packLog({ note: "x".repeat(9000), assetLabel: "y".repeat(3000), changes: Array.from({ length: 200 }, (_, i) => ({ field: "f" + i, from: "\\\"".repeat(2000), to: "é".repeat(4000) })) });
    check("a huge one is cut to what the database takes, and says so", big.note.length <= 4000 && big.assetLabel.length <= 1000 && big.changesText.length <= 20000 && B.readLog(big).changes.length >= 1);
    check("...how many are left out is in the note", /more changes not listed/.test(B.packLog({ note: "", assetLabel: "", changes: Array.from({ length: 70 }, (_, i) => ({ field: "f" + i, from: "", to: "" })) }).note));
    check("damaged text of a line doesn't stop the page", B.readLog({ changesText: "{oops" }).changes.length === 0);

    // ---- which saves carry the database's own time
    const ns = { FieldValue: { serverTimestamp: () => "NOW" } }, has = col => "chg" in B.withChg({ op: "set", col }, { a: 1 }, ns);
    B.setStamp(true, false); check("rules before this version: loans yes, bookings not yet", has("loans") && !has("bookings"));
    B.setStamp(true, true); check("these rules: bookings too", has("loans") && has("bookings"));
    B.setStamp(false, false); check("unknown rules: none", !has("loans") && !has("bookings"));

    // ---- Send the rest: the round goes with every request, and the counts are the true ones
    {
        const av = read("availability.js"), i = av.indexOf("const Summary = (() => {"), code = av.slice(i, av.indexOf("\n})();", i) + 6), asked = [], said = [], box = {};
        let bad = 43;
        const S = new Function("settings", "localStorage", "window", "store", "fetch", "renderAvailability", "nowMs", "toast", "plural", "friendlyError", "esc", code + "\nreturn Summary;")({ availability: { emailOnBooking: true } }, { getItem: k => box[k] || null, setItem: (k, v) => { box[k] = v; } },
            { APP_CONFIG: { showsWebAppUrl: "u" } }, { mode: "cloud", getIdToken: async () => "t" }, async (u, o) => { const b = JSON.parse(o.body); asked.push(b); const n = b.retry ? Math.min(40, bad) : 0; bad -= n;
                return { json: async () => ({ ok: true, sent: n, more: b.retry && bad > 0, ...(bad ? { failed: Array(Math.min(20, bad)).fill("P"), failedCount: bad } : {}) }) }; }, () => {}, () => 123, t => said.push(t), (n, w) => `${n} ${w}`, e => e.message, x => x);
        await S.send("2027-05", 5); const kept = JSON.parse(box.sb_summary_left)["2027-05"];
        check("summary: 43 refused addresses are said and kept as 43", /43 address/.test(said[0]) && /23 more/.test(said[0]) && kept.n === 43 && /43 person/.test(S.leftHtml("2027-05", true)));
        await S.rest("2027-05"); check("summary: Send the rest goes on until all 43 are done", bad === 0 && asked.slice(1).length === 2 && asked.slice(1).every(b => b.retry === true && b.round === 123) && !JSON.parse(box.sb_summary_left)["2027-05"]);
    }

    console.log(`${pass}/${all} v7.3.4 checks passed`);
    process.exit(pass === all ? 0 : 1);
})();
