// Unit tests for the booking saves in public/js/jobs.js and the member's own day saves in public/js/availability.js
// (no browser, no Firebase): the real functions run against a fake Firestore transaction (bundles.js commitTx).
// Run: node tests/bookings.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..", "public", "js");
const bsrc = fs.readFileSync(path.join(root, "bundles.js"), "utf8");
// JOBS_SRC / AVAIL_SRC=<path> run the same checks against another copy (e.g. the baseline, to see which checks fail there).
const jsrc = fs.readFileSync(process.env.JOBS_SRC || path.join(root, "jobs.js"), "utf8");
const asrc = fs.readFileSync(process.env.AVAIL_SRC || path.join(root, "availability.js"), "utf8");
// One top-level function (or `const name = ...;` line) of a file, as written.
const grab = (src, name) => {
    const c = src.match(new RegExp(`^const ${name} = .*$`, "m"));
    if (c) return c[0];
    const i = src.indexOf("function " + name + "(");
    if (i < 0) return "";
    const s = src.lastIndexOf("\n", i) + 1;
    let d = 0;
    for (let k = src.indexOf("{", i); k < src.length; k++) {
        if (src[k] === "{") d++;
        if (src[k] === "}" && !--d) return src.slice(s, k + 1);
    }
};

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const clone = o => JSON.parse(JSON.stringify(o));

// A fake Firestore: runTransaction gets / sets / updates documents kept in `docs` ("col/id" -> data).
function fakeDb(docs) {
    const FieldPath = function (...p) { this.p = p; };
    const ns = { FieldPath, FieldValue: { delete: () => ({ __del: 1 }), increment: n => ({ __inc: n }), arrayUnion: (...v) => ({ __au: v }), arrayRemove: (...v) => ({ __ar: v }) } };
    const put = (o, k, v) => {
        if (v && v.__au) o[k] = [...(o[k] || []), ...v.__au.filter(e => !(o[k] || []).includes(e))];
        else if (v && v.__ar) o[k] = (o[k] || []).filter(y => !v.__ar.includes(y));
        else o[k] = clone(v);
    };
    const db = { ns, docs, reads: 0, collection: c => ({ doc: id => ({ path: c + "/" + id }) }),
        async runTransaction(fn) {
            const w = [];
            const t = { get: async r => { db.reads++; return { exists: r.path in docs, data: () => clone(docs[r.path]) }; },
                set: (r, d) => w.push(["set", r.path, d]), update: (r, d) => w.push(["update", r.path, d]), delete: r => w.push(["delete", r.path]) };
            await fn(t);
            w.forEach(([op, p, d]) => {
                if (op === "update" && !(p in docs)) throw new Error("NOT_FOUND " + p);
                if (op === "delete") { delete docs[p]; return; }
                if (op === "set") docs[p] = {};
                Object.entries(d).forEach(([k, v]) => put(docs[p], k, v));
            });
        } };
    return db;
}
const dayStateOf = (doc, day) => !doc ? "" : (doc.conf || []).includes(day) ? "C" : (doc.soft || []).includes(day) ? "S" : (doc.avail || []).includes(day) ? "A" : "";

// ---------------------------------------------------------------- jobs.js: booking saves
function jobsWorld(docs) {
    const db = fakeDb(docs);
    const w = { db, notes: [], pushed: [], toasts: [] };
    const ctx = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Math, Object, Array, String,
        ReadStats: { add() {}, rule() {}, script() {} }, myEmail: () => "booker@x.com", nowIso: () => "2026-11-29T01:00:00Z",
        uniq: a => Array.from(new Set(a.filter(Boolean))), jobShowCrewOps: () => [], availMonth: "2026-12", availGrid: [], monthJobs: [], myJobs: [],
        dayState: dayStateOf, AV_STATE: { "": "Not available", A: "Available", S: "Soft booked", C: "Confirmed" },
        jobDate: (m, day) => `${m}-${day}`, jobDay: j => j.date.slice(8), fmtDay: (m, day) => `${day} ${m}`, fmtRange: () => "", plural: (n, x) => `${n} ${x}`,
        crewRoleOf: (j, uid) => ((j.crew || []).find(c => c.uid === uid) || {}).role || "", listAddOps: () => [], venuesAddOps: () => [],
        jobsOfPerson: () => [], store: { newId: () => "N" + Math.random().toString(36).slice(2, 8) },
        makeLog: (action, a, ch, note) => ({ op: "set", col: "logs", id: "L" + Math.random().toString(36).slice(2, 8), data: { action, label: a.label, note } }),
        Roster: { note: n => w.notes.push(n), push: m => w.pushed.push(m) },
        toast: (msg, kind) => w.toasts.push([msg, kind || ""]), friendlyError: e => String((e && e.message) || e),
        uiConfirm: async () => true };
    ctx.commitOps = ops => ctx.Bundles.commitTx(db, db.ns, ops);
    vm.createContext(ctx);
    const fns = ["SHOW_GONE", "jobCrewOp", "dayStateOp", "sendNotes", "saveDay", "removeFromJob", "deleteJob"].map(n => grab(jsrc, n)).join("\n");
    vm.runInContext(bsrc + "\nthis.Bundles = Bundles; var Fv = Bundles.Fv;\n" + fns
        + "\nthis.saveDay = saveDay; this.removeFromJob = removeFromJob; this.deleteJob = deleteJob; this.jobCrewOp = jobCrewOp;", ctx);
    w.ctx = ctx;
    return w;
}
const member = () => ({ uid: "mem", month: "2026-12", name: "M", casualId: "C1", avail: ["12"], soft: [], conf: [], withdrawn: [] });

(async () => {
    // K2: booking someone onto a show another booker deleted a moment ago.
    {
        const docs = { "avail/mem_2026-12": member() };
        const w = jobsWorld(docs);
        const row = { uid: "mem", name: "M", casualId: "C1", doc: { id: "mem_2026-12", ...clone(docs["avail/mem_2026-12"]) } };
        const gone = { id: "J1", kind: "show", title: "Gone show", date: "2026-12-12", month: "2026-12", crew: [], crewUids: [] };
        const ok = await w.ctx.saveDay(row, "12", "S", { job: gone, role: "ST" }, []);
        check("K2: booking onto a show deleted meanwhile is refused", ok === false);
        check("K2: the person is told in a plain sentence", w.toasts.some(([m, k]) => k === "err" && /deleted a moment ago/.test(m)));
        check("K2: their day is not booked and no log is written", docs["avail/mem_2026-12"].soft.length === 0 && !Object.keys(docs).some(k => k.startsWith("logs/")));
        check("K2: no booking notice and no Shows Sheet redraw is queued", w.notes.length === 0 && w.pushed.length === 0);
        // Taking someone off a show that is gone stays silent (nothing to take them off).
        const live = { id: "J2", kind: "show", title: "Live", date: "2026-12-12", month: "2026-12", crew: [{ uid: "mem", role: "ST" }], crewUids: ["mem"] };
        docs["jobs/J2"] = clone(live); docs["avail/mem_2026-12"].soft = ["12"];
        const row2 = { ...row, doc: { id: "mem_2026-12", ...clone(docs["avail/mem_2026-12"]) } };
        const ok2 = await w.ctx.saveDay(row2, "12", "", null, [gone, live]);
        check("K2: clearing a day still works when one of its shows is gone", ok2 === true && docs["jobs/J2"].crewUids.length === 0 && docs["avail/mem_2026-12"].soft.length === 0);
        check("K2: the notice for a save that went through is queued after it", w.notes.length === 1 && w.notes[0].now === "-" && w.pushed.length === 1);
        // A booking that works still queues its notice.
        docs["jobs/J3"] = { kind: "show", title: "New", date: "2026-12-14", month: "2026-12", crew: [], crewUids: [] };
        docs["avail/mem_2026-12"].avail.push("14");
        const row3 = { ...row, doc: { id: "mem_2026-12", ...clone(docs["avail/mem_2026-12"]) } };
        w.notes.length = 0;
        const ok3 = await w.ctx.saveDay(row3, "14", "S", { job: { id: "J3", ...docs["jobs/J3"] }, role: "ST" }, []);
        check("K2: a normal booking is saved and queues its notice", ok3 === true && docs["avail/mem_2026-12"].soft.includes("14") && docs["jobs/J3"].crewUids[0] === "mem"
            && w.notes.length === 1 && w.notes[0].now === "S" && w.notes[0].day === 14);
        // Read inside the save (month record not loaded here): the notice also waits for the save.
        docs["avail/mem_2026-12"].avail.push("16");
        w.notes.length = 0;
        const ok4 = await w.ctx.saveDay({ ...row, doc: null }, "16", "S", { job: gone, role: "ST" }, []);
        check("K2: a refused save whose month was read inside it queues no notice", ok4 === false && w.notes.length === 0 && !docs["avail/mem_2026-12"].soft.includes("16"));
    }

    // K5: two bookers at once put the same person on two shows on one day.
    {
        const docs = { "avail/mem_2026-12": member(),
            "jobs/J1": { kind: "show", title: "First", date: "2026-12-12", month: "2026-12", crew: [], crewUids: [] },
            "jobs/J2": { kind: "show", title: "Second", date: "2026-12-12", month: "2026-12", crew: [], crewUids: [] },
            "jobs/M1": { kind: "maint", title: "Maint", date: "2026-12-12", month: "2026-12", crew: [], crewUids: [] } };
        const w = jobsWorld(docs);
        const row = () => ({ uid: "mem", name: "Marcus", casualId: "C1", doc: { id: "mem_2026-12", ...clone(member()) } });   // both screens: free on the 12th
        const okA = await w.ctx.saveDay(row(), "12", "S", { job: { id: "J1", ...docs["jobs/J1"] }, role: "ST" }, []);
        w.toasts.length = 0; w.notes.length = 0;
        const okB = await w.ctx.saveDay(row(), "12", "S", { job: { id: "J2", ...docs["jobs/J2"] }, role: "ST" }, []);
        check("K5: the first booker's booking is saved", okA === true && docs["jobs/J1"].crewUids.includes("mem"));
        check("K5: the second booker (screen still shows the day free) is refused", okB === false && !docs["jobs/J2"].crewUids.includes("mem")
            && w.toasts.some(([t, k]) => k === "err" && t === "Marcus was booked on that day a moment ago. Check the grid.") && w.notes.length === 0);
        const okC = await w.ctx.saveDay(row(), "12", "S", { job: { id: "M1", ...docs["jobs/M1"] }, role: "ST" }, []);
        check("K5: a maintenance call on top is still allowed", okC === true && docs["jobs/M1"].crewUids.includes("mem"));
        docs["avail/mem_2026-12"] = member(); docs["avail/mem_2026-12"].avail.push("13");
        w.notes.length = 0;
        const reads = w.db.reads;
        const okD = await w.ctx.saveDay({ ...row(), doc: { id: "mem_2026-12", ...clone(docs["avail/mem_2026-12"]) } }, "13", "C", { fresh: { kind: "show", title: "New", start: "10:00", end: "12:00", venue: "", venues: [], notes: "", manpower: [] }, role: "ST" }, []);
        check("K5: a free day is booked onto a new show with one read, and its notice queued", okD === true && docs["avail/mem_2026-12"].conf.includes("13")
            && w.db.reads - reads === 1 && w.notes.length === 1 && w.notes[0].now === "C");
    }

    // K4: deleting a show uses the crew stored now, not the crew the editor opened with.
    {
        const m = "2026-12";
        const docs = { "avail/a_2026-12": { ...member(), uid: "a", avail: ["12"], soft: ["12"] }, "avail/b_2026-12": { ...member(), uid: "b", avail: ["12"], soft: ["12"] },
            "jobs/J1": { kind: "show", title: "Gig", date: "2026-12-12", month: m, crew: [{ uid: "a", name: "A", role: "ST" }, { uid: "b", name: "B", role: "ST" }], crewUids: ["a", "b"] } };
        const w = jobsWorld(docs);
        const opened = { id: "J1", ...clone(docs["jobs/J1"]), crew: [docs["jobs/J1"].crew[0]], crewUids: ["a"] };    // B was booked after the editor opened
        const ok = await w.ctx.deleteJob(opened);
        check("K4: deleting a show whose crew changed since the editor opened is refused", ok === false && "jobs/J1" in docs
            && w.toasts.some(([t, k]) => k === "err" && /open it again/.test(t)));
        check("K4: ...nothing else is written (days, log, notice)", docs["avail/a_2026-12"].soft.includes("12") && !Object.keys(docs).some(k => k.startsWith("logs/")) && w.notes.length === 0);
        const ok2 = await w.ctx.deleteJob({ id: "J1", ...clone(docs["jobs/J1"] || opened) });
        check("K4: with the crew as stored, the show is deleted and both days cleared", ok2 === true && !("jobs/J1" in docs)
            && !docs["avail/a_2026-12"].soft.includes("12") && !docs["avail/b_2026-12"].soft.includes("12") && w.notes.length === 2);
        const logs = Object.keys(docs).filter(k => k.startsWith("logs/")).length;
        w.toasts.length = 0;
        const ok3 = await w.ctx.deleteJob({ id: "J1", kind: "show", title: "Gig", date: "2026-12-12", month: m, crew: [], crewUids: [] });
        check("K4: deleting a show someone else already deleted says so and writes no log", ok3 === false && Object.keys(docs).filter(k => k.startsWith("logs/")).length === logs
            && w.toasts.some(([t, k]) => k === "err" && /already deleted/.test(t)));
    }

    // K1: the member's own day pop-up is open while a booker books them on another day (the real availability.js).
    {
        const sent = [];
        const ctx = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Math, Object, Array, String,
            window: { STORE_KNOWS_FV: true, CORE_KNOWS_FV: true },   // H11b (fix-shell): what store.js / core.js announce on a real page
            document: { addEventListener() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            ReadStats: { add() {}, rule() {}, script() {} }, store: { mode: "demo" },
            authUser: { uid: "mem" }, profile: { role: "Member", casualId: "C1" },
            today: () => "2026-12-01", fmtWhen: v => v, fmtTime: t => t, esc: s => s, plural: (n, x) => n + " " + x,
            uniq: a => Array.from(new Set(a.filter(Boolean))), lc: s => String(s || "").toLowerCase(),
            myEmail: () => "mem@x.com", myName: () => "Mem", nowIso: () => "2026-12-01T02:00:00Z",
            makeLog: a => ({ op: "set", col: "logs", id: "L" + sent.length, data: { action: a } }),
            toast() {}, friendlyError: e => String((e && e.message) || e),
            commitOps: async ops => { sent.push(ops); }, myMonthKnown: () => true, loadMyAvailMonth() {},
            $: () => null, can: () => true, isAdmin: () => false, users: [], reminders: [], availGrid: [], availMine: [] };
        vm.createContext(ctx);
        vm.runInContext(bsrc + "\nthis.Bundles = Bundles; var Fv = Bundles.Fv;\n" + asrc.replace(/^let availMonth = "";/m, 'var availMonth = "";')
            + "\nthis.toggleMyDay = toggleMyDay; this.bulkMine = bulkMine; this.setMonth = m => { availMonth = m; }; this.setMine = a => { availMine = a; };", ctx);
        const B = ctx.Bundles;
        const apply = (stored, ops) => { const o = ops.find(x => x.col === "avail"); return { ...stored, ...B.resolve(clone(o.data), stored) }; };
        const rec = extra => ({ id: "mem_2026-12", uid: "mem", month: "2026-12", avail: [], soft: [], conf: [], withdrawn: [], times: {}, ...extra });
        ctx.setMonth("2026-12");

        // A: hours picker open on the 12th; a booker soft-books the 10th; the member saves "free at 1400-2300".
        let server = rec({ avail: ["05"], times: { "05": "10:00-12:00" } });
        ctx.setMine([clone(server)]);
        let onSave = null;
        ctx.openHoursPicker = o => { onSave = o.onSave; };
        await ctx.toggleMyDay("12");
        server = { ...server, avail: ["05", "10"], soft: ["10"] };
        ctx.setMine([clone(server)]);
        await onSave("14:00-23:00");
        server = apply(server, sent[sent.length - 1]);
        check("K1: saving the hours picker keeps a soft booking added while it was open", server.soft.includes("10") && server.avail.includes("10") && server.avail.includes("12"));
        check("K1: the hours of the day picked are saved, the others kept", server.times["12"] === "14:00-23:00" && server.times["05"] === "10:00-12:00");

        // A2: the member's other device changed the hours of the 05th meanwhile: only the day in the pop-up is written.
        server = rec({ avail: ["05"], times: { "05": "10:00-12:00" } });
        ctx.setMine([clone(server)]);
        await ctx.toggleMyDay("12");
        server = { ...server, avail: ["05", "07"], times: { "05": "09:00-11:00", "07": "18:00-20:00" } };
        ctx.setMine([clone(server)]);
        await onSave("");
        server = apply(server, sent[sent.length - 1]);
        check("K1: hours saved meanwhile for other days are kept", server.times["05"] === "09:00-11:00" && server.times["07"] === "18:00-20:00" && !server.times["12"] && server.avail.join() === "05,07,12");

        // B: "Withdraw?" open on the 5th; a booker soft-books the 20th; the member confirms.
        server = rec({ avail: ["05"], soft: ["05"] });
        ctx.setMine([clone(server)]);
        let release = null;
        ctx.uiConfirm = () => new Promise(r => { release = r; });
        let p = ctx.toggleMyDay("05");
        await new Promise(r => setTimeout(r, 0));
        server = { ...server, avail: ["05", "20"], soft: ["05", "20"] };
        ctx.setMine([clone(server)]);
        release(true); await p;
        server = apply(server, sent[sent.length - 1]);
        check("K1: withdrawing keeps a soft booking added while the question was open", server.soft.join() === "20" && server.avail.join() === "20" && server.withdrawn.join() === "05");

        // C: "Clear" question open; a booker soft-books the 25th (a day the member had not marked).
        server = rec({ avail: ["03", "04"] });
        ctx.setMine([clone(server)]);
        p = ctx.bulkMine("clear");
        await new Promise(r => setTimeout(r, 0));
        server = { ...server, avail: ["03", "04", "25"], soft: ["25"] };
        ctx.setMine([clone(server)]);
        release(true); await p;
        server = apply(server, sent[sent.length - 1]);
        check("K1: Clear keeps a booking added while its question was open", server.soft.join() === "25" && server.avail.join() === "25");
    }

    console.log(`\n${pass}/${pass + fail} booking checks passed`);
    process.exit(fail ? 1 : 0);
})();
