// v6.8 (change 7): check rounds and the rack, against fakes (no browser, no Firebase).   Run: node tests/rounds.test.cjs
// Loads public/js/rack.js in a sandbox with small stand-ins for the app around it, then drives finishRound, History and
// the rack moves the way the page does. Every save goes through a fake commitOps that records the ops (one call = one
// save); store.getDoc records every read.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const RACK = process.env.RACK_JS || path.join(__dirname, "../public/js/rack.js");

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

function sandbox() {
    const listeners = {};               // element id -> { event: handler }
    const el = id => ({ id, classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, innerHTML: "", value: "", checked: false, dataset: {},
        addEventListener(ev, fn) { (listeners[id] = listeners[id] || {})[ev] = fn; }, querySelector: () => null, querySelectorAll: () => [] });
    const els = {};
    const S = {
        commits: [], reads: [], txReads: [], toasts: [], confirms: 0, queries: [], getAllFail: null, getAllRows: null,
        commitFail: null,               // (ops) => error to throw, or null
        docs: {},                       // "col/id" -> doc for store.getDoc
        getDocFail: null,               // (col, id) => error to throw, or null
        listeners
    };
    const ctx = {
        console, Promise, Map, Set, Array, Object, String, Number, JSON, Math, Date, Error, TextEncoder, Intl, setTimeout, clearTimeout,
        $: id => els[id] || (els[id] = el(id)),
        document: { addEventListener() {}, querySelectorAll: () => [], querySelector: () => null },
        inventory: [], checks: {}, discrepancies: [], audits: [],
        RETIRED: ["Decommissioned"], invLoaded: true, invError: false,
        can: () => true, tabOn: () => true,
        stockNotReady: () => ctx.invError ? "The stock list couldn't be loaded. Check your connection, then reload the page." : !ctx.invLoaded ? "Stock is still loading. Try again in a moment." : "",
        dv: v => v === undefined || v === null ? "" : String(v),
        units: a => +a.qty || 1, assetLabel: a => a.internalAssetNo || a.id, equipName: a => a.model || "", subKeyOf: a => a.model || "",
        myEmail: () => "co@x.com", myName: () => "Farah", nowIso: () => "2026-12-15T10:00:00.000Z",
        makeLog: (action, a, ch, note) => ({ op: "set", col: "logs", id: "log-" + (S.commits.length), data: { action, note } }),
        uiConfirm: async () => { S.confirms++; return true; },
        toast: (msg, kind) => { S.toasts.push({ msg, kind }); },
        friendlyError: e => (e && e.code === "permission-denied") ? "Permission denied - your account isn't allowed to make that change." : (e && e.message) || String(e),
        // a read step is worked out here as the store does, from S.docs and the ticks on screen, and recorded as the writes it builds
        commitOps: async list => {
            const ops = list.flatMap(o => o.op !== "read" ? [o] : o.build(o.reads.map(([c, id], i) => { S.txReads.push(c + "/" + id);
                return c === "checkTicks" ? (i === 1 ? { ticks: S.lateTicks || ctx.checks } : null) : S.docs[c + "/" + id] ? { id, ...S.docs[c + "/" + id] } : null; })));
            const e = S.commitFail && S.commitFail(ops); if (e) throw e; S.commits.push(ops); },
        store: {
            getDoc: async (col, id) => { S.reads.push(col + "/" + id); const e = S.getDocFail && S.getDocFail(col, id); if (e) throw e; const d = S.docs[col + "/" + id]; return d ? { id, ...JSON.parse(JSON.stringify(d)) } : null; },
            getAll: async (col, q) => { S.queries.push({ col, q }); const e = S.getAllFail && S.getAllFail(col, q); if (e) throw e; return S.getAllRows ? S.getAllRows(col, q) : []; },
            newId: () => "new-id",
            // the closing mark (v7.3.5): worked out from the stored round, kept apart from the save that finishes it
            commitPlain: async list => { list.forEach(o => o.build(o.reads.map(([c, id]) => S.docs[c + "/" + id] || null)).forEach(w => { (S.marks = S.marks || []).push(w); if (S.onMark) S.onMark(w); })); return { built: [] }; }
        },
        renderCheck() {}, renderRack() {}, currentView: "check",
        showModal() {}, closeDynModal() {}, progressHtml: () => "", num0: v => Number(v) || 0, esc: s => String(s), fmtDateTime: s => String(s), fmtDate: s => String(s),
        newReport: async () => { const rep = { tables: [], facts() {}, heading() {}, table(t) { rep.tables.push(t); }, save() {} }; S.lastReport = rep; return rep; },
        pdfDate: s => String(s), pdfText: s => String(s), condClass: () => "",
        lc: v => String(v === undefined || v === null ? "" : v).toLowerCase(), meta: () => ({ updatedAt: "2026-12-15T10:00:00.000Z", updatedBy: "co@x.com" }),
        assetById: id => (ctx.byId && ctx.byId.src === ctx.inventory ? ctx.byId : (ctx.byId = { src: ctx.inventory, m: new Map(ctx.inventory.map(a => [a.id, a])) })).m.get(id) || null, nowMs: () => Date.parse("2026-12-15T10:00:00.000Z"), requestRender() { S.renders = (S.renders || 0) + 1; },
        ticksReady: () => true, tickMap: rows => Object.assign({}, ...rows.map(r => r.ticks)), seesAllStock: () => S.allStock !== false, plural: (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`, syncTicks() {}, authUser: { uid: "co" },
        isChecked: id => !!(ctx.checks[`R1_${id}`] && ctx.checks[`R1_${id}`].checked)
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(RACK, "utf8") + `
        if (typeof CLOSING_WAIT !== "undefined") CLOSING_WAIT = 1;
        this.finishRound = finishRound; this.buildAuditPdf = buildAuditPdf; this.renderRoundBanner = renderRoundBanner;
        this.R3 = typeof loadRoundHistory === "undefined" ? null : { loadRoundHistory, keepJustFinished, mergeAudits, resetRoundHistory, renderCheckHistory,
            setLive: rows => { auditsLive = rows; }, setTab: t => { checkTab = t; }, state: () => histState, hist: () => roundHist };
        this.roundLines = typeof roundLines === "undefined" ? async r => ((r.summary || {}).items || []).slice() : roundLines;   // v6.7 had none
        this.ROUND_LINES = typeof ROUND_LINES === "undefined" ? null : ROUND_LINES;
        this.splitLines = typeof splitLines === "undefined" ? null : splitLines;
        renderRack = function () {};   // the page itself is not drawn here
        this.rack = { rackPosOf, placedEnts, rackMoveEnt, applyRackOrder, shownPos: a => (typeof buildRackNums === "function" ? (buildRackNums(), shownPos(a)) : (buildDrawerPos(), shownPos(a))) };
        this.jsonBytes = typeof jsonBytes === "undefined" ? (v => Buffer.byteLength(JSON.stringify(v))) : jsonBytes;`, ctx);
    S.ctx = ctx;
    return S;
}

// A venue round over n assets in "Warehouse", every third one not ticked.
function seed(S, n, roundExtra) {
    const ctx = S.ctx;
    ctx.inventory = Array.from({ length: n }, (_, i) => ({ id: "asset" + String(i).padStart(15, "0"), internalAssetNo: "SM58 #" + i + " (Internal 10" + i + ")",
        model: "Shure SM58 Vocal Microphone", category: "Wired Mics", itemSpace: "Warehouse", itemLocation: "Rack " + (i % 40) + " / Drawer " + (i % 7), condition: "Available" }));
    const r = { id: "R1", name: "Nov", venue: "Warehouse", status: "open", shards: 2, startedAt: "2026-12-01T00:00:00.000Z", ...(roundExtra || {}) };
    ctx.audits = [r];
    ctx.checks = {};
    ctx.inventory.forEach((a, i) => { if (i % 3) ctx.checks[`R1_${a.id}`] = { checked: true, at: "2026-12-02T00:00:00.000Z", by: "co@x.com", byName: "Farah" }; });
    S.docs["audits/R1"] = r;
    return r;
}
const denied = () => Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" });
const lastToast = S => (S.toasts[S.toasts.length - 1] || {}).msg || "";

(async () => {
    // ---------------------------------------------------------------- B5: a round of any size can be finished
    {
        const S = sandbox(), r = seed(S, 300);
        await S.ctx.finishRound(r);
        const ops = S.commits[0] || [], up = ops.find(o => o.col === "audits");
        check("B5: a round that fits is finished the old way: one save, lines inside the round, no part records",
            S.commits.length === 1 && up && up.op === "update" && Array.isArray(up.data.summary.items) && up.data.summary.items.length === 300
            && up.data.summary.parts === undefined && !ops.some(o => o.col === "auditLines"));
        check("B5: ...with the log line and every tick record cleared in the same save", ops.some(o => o.col === "logs") && ops.filter(o => o.col === "checkTicks" && o.op === "delete").length === 2);
        check("B5: ...and the totals as before", up && up.data.status === "closed" && up.data.summary.total === 300 && up.data.summary.checked === 200 && up.data.closedByName === "Farah");
    }
    {
        const S = sandbox(), r = seed(S, 5000);
        await S.ctx.finishRound(r);
        const ops = S.commits[0] || [], up = ops.find(o => o.col === "audits"), parts = ops.filter(o => o.col === "auditLines");
        const all = [].concat(...parts.map(p => p.data.items));
        check("B5: a 5,000-asset round (over 1 MiB of lines) is finished in ONE save: totals in the round, lines in part records",
            S.commits.length === 1 && up && up.data.status === "closed" && up.data.summary.items === undefined && up.data.summary.parts === parts.length && parts.length >= 2);
        check("B5: ...each part is well under 1 MiB and named {roundId}_{n} with its number", parts.every((p, n) => p.op === "set" && p.id === `R1_${n}` && p.data.roundId === "R1" && p.data.part === n
            && Object.keys(p.data).sort().join() === "items,part,roundId" && S.ctx.jsonBytes(p.data) < 700000));
        check("B5: ...every line is kept once, in order", all.length === 5000 && new Set(all.map(i => i.id)).size === 5000 && all.filter(i => i.checked).length === up.data.summary.checked);
        check("B5: ...the log line and the tick deletes are in the same save", ops.some(o => o.col === "logs") && ops.filter(o => o.col === "checkTicks").length === 2);
        check("B5: ...writes for 5,000 assets: 1 round + " + parts.length + " parts + 1 log (+ the tick records deleted as before)", ops.filter(o => o.op !== "delete").length === 2 + parts.length);
        check("B5: ...finishing reads nothing extra", S.reads.length === 0);
        // History: View / PDF read the parts once per session, then reuse them
        const closed = { ...r, status: "closed", summary: up.data.summary };
        parts.forEach(p => { S.docs["auditLines/" + p.id] = p.data; });
        S.reads.length = 0;
        const lines = await S.ctx.roundLines(closed), again = await S.ctx.roundLines(closed);
        check("B5: History reads a part-round's lines: one read per part, once", lines.length === 5000 && again.length === 5000 && S.reads.length === parts.length && S.reads.every(x => /^auditLines\/R1_\d+$/.test(x)));
        await S.ctx.buildAuditPdf(closed);
        check("B5: ...the PDF lists every line from the parts without reading them again", S.reads.length === parts.length && S.lastReport.tables.some(t => t.body.length === 5000));
        // History delete removes the parts in the same save
        S.ctx.audits = [closed];
        const del = S.listeners["check-history"] && S.listeners["check-history"].click;
        S.commits.length = 0;
        if (del) await del({ target: { closest: sel => sel === "[data-hist]" ? { dataset: { hist: "delete", id: "R1" } } : null } });
        const dops = S.commits[0] || [];
        check("B5: deleting a part-round from History deletes the round and all its parts in one save",
            dops.some(o => o.col === "audits" && o.op === "delete") && dops.filter(o => o.col === "auditLines" && o.op === "delete").map(o => o.id).join() === parts.map(p => p.id).join());
    }
    {
        // a part went missing: say so, and try again next time (never show a short list as if it were whole)
        const S = sandbox();
        S.docs["auditLines/R9_0"] = { roundId: "R9", part: 0, items: [{ id: "a" }] };
        const r = { id: "R9", status: "closed", summary: { total: 2, checked: 1, parts: 2 } };
        let threw = false; try { await S.ctx.roundLines(r); } catch (e) { threw = /could not be found/.test(e.message); }
        S.docs["auditLines/R9_1"] = { roundId: "R9", part: 1, items: [{ id: "b" }] };
        const ok = await S.ctx.roundLines(r).catch(() => null);
        check("B5: a missing part is an error, not a short list; the next try reads again", threw && ok && ok.length === 2);
        const old = await S.ctx.roundLines({ id: "R8", status: "closed", summary: { total: 1, checked: 1, items: [{ id: "c" }] } });
        check("B5: a round finished by an older app (lines inside) opens with no extra read", old.length === 1 && S.reads.filter(x => x.includes("R8")).length === 0);
    }
    {
        // old database rules (before v6.8) refuse the part records; the round is still open
        const S = sandbox(), r = seed(S, 5000);
        S.commitFail = ops => ops.some(o => o.col === "auditLines") ? denied() : null;
        await S.ctx.finishRound(r);
        check("B5 old rules: a round too big for one record is not saved, and the message says to publish the new rules",
            S.commits.length === 0 && /publish/.test(lastToast(S)) && /Nothing is lost/.test(lastToast(S)) && S.toasts.slice(-1)[0].kind === "err");
        check("B5 old rules: ...one read of the round (this error path only) to tell it from a round already finished", S.reads.join() === "audits/R1");
    }
    {
        const S = sandbox(), r = seed(S, 300);
        S.commitFail = ops => ops.some(o => o.col === "auditLines") ? denied() : null;
        await S.ctx.finishRound(r);
        check("B5 old rules: a round that fits finishes as before (no part records are tried)", S.commits.length === 1 && /saved to History/.test(lastToast(S)));
    }
    {
        // old rules, and lines over the part limit that still fit one record the v6.7 way: saved the v6.7 way
        const S = sandbox(), r = seed(S, 300), L = S.ctx.ROUND_LINES;
        if (L) L.inlineMax = 500;
        S.commitFail = ops => ops.some(o => o.col === "auditLines") ? denied() : null;
        await S.ctx.finishRound(r);
        const up = ((S.commits[0] || []).find(o => o.col === "audits") || {}).data || {};
        check("B5 old rules: lines over the part limit that still fit one record are saved inside the round, as v6.7 did",
            !!L && S.commits.length === 1 && Array.isArray((up.summary || {}).items) && up.summary.items.length === 300 && !("parts" in up.summary) && /saved to History/.test(lastToast(S)));
    }
    {
        // the limit is the size of the lines, not their count
        const S = sandbox(); seed(S, 10);
        const L = S.ctx.ROUND_LINES;
        if (L) { L.inlineMax = 500; L.partBytes = 1000; }
        await S.ctx.finishRound(S.ctx.audits[0]);
        const parts = (S.commits[0] || []).filter(o => o.col === "auditLines");
        check("B5: parts are cut by size (a 10-line round over the limit goes in several parts, none over the part size)",
            !!L && parts.length > 1 && parts.every(p => S.ctx.jsonBytes(p.data.items) <= 1000 + 400) && [].concat(...parts.map(p => p.data.items)).length === 10);
    }

    // ---------------------------------------------------------------- P5: someone else finished it first
    {
        const S = sandbox(), r = seed(S, 300);
        S.docs["audits/R1"] = { ...r, status: "closed", closedByName: "Eugene" };
        S.commitFail = () => denied();
        await S.ctx.finishRound(r);
        check("P5: finishing a round someone else just finished names who did, instead of blaming the rules",
            /already finished by Eugene/.test(lastToast(S)) && !/Permission denied/.test(lastToast(S)) && S.reads.join() === "audits/R1");
        S.toasts.length = 0;
        let threw = false; try { await S.ctx.finishRound(r, true); } catch (e) { threw = true; }
        check("P5: ...and Start new round over it carries on quietly (the old round is closed, which is all it needs)", !threw && S.toasts.length === 0);
    }
    {
        // without History access only open rounds can be read: a refused read means the round is closed now
        const S = sandbox(), r = seed(S, 300);
        S.ctx.can = (m, f) => !(m === "check" && f === "history");
        S.commitFail = () => denied();
        S.getDocFail = () => denied();
        await S.ctx.finishRound(r);
        check("P5: someone without History access is told it was already finished by someone else", /already finished by someone else/.test(lastToast(S)) && !/History/.test(lastToast(S)));
    }
    {
        // a refusal on a round that is still open (the person lost the right meanwhile): the plain refusal, as before
        const S = sandbox(), r = seed(S, 300);
        S.commitFail = () => denied();
        await S.ctx.finishRound(r);
        check("P5: a round still open that is refused shows the plain refusal (as v6.7)", /Permission denied/.test(lastToast(S)));
    }
    {
        const S = sandbox(), r = seed(S, 300);
        S.docs["audits/R1"] = null;
        S.commitFail = () => denied();
        await S.ctx.finishRound(r);
        check("P5: a round someone deleted meanwhile says it is no longer open", /no longer open/.test(lastToast(S)));
    }

    // ---------------------------------------------------------------- P6: a round waits for the stock list
    for (const [label, loaded, error] of [["still loading", false, false], ["failed to load", true, true]]) {
        const S = sandbox(), r = seed(S, 30);
        S.ctx.invLoaded = loaded; S.ctx.invError = error;
        await S.ctx.finishRound(r);
        check(`P6: stock ${label}: Finish round saves nothing, asks nothing, and says why`, S.commits.length === 0 && S.confirms === 0 && /Stock|stock list/.test(lastToast(S)) && S.toasts.slice(-1)[0].kind === "err");
        let threw = false; try { await S.ctx.finishRound(r, true); } catch (e) { threw = true; }
        check(`P6: stock ${label}: Start new round over an open one stops before finishing it`, threw && S.commits.length === 0);
        S.ctx.renderRoundBanner();
        const html = S.ctx.$("check-round").innerHTML;
        check(`P6: stock ${label}: the banner shows the round but no counts and no Finish button`, html.includes("Nov") && !html.includes("records verified") && !html.includes("finishRound"));
    }
    {
        const S = sandbox(), r = seed(S, 30);
        S.ctx.renderRoundBanner();
        check("P6: once stock has loaded the banner shows the counts and Finish as before", /20 \/ 30/.test(S.ctx.$("check-round").innerHTML) && S.ctx.$("check-round").innerHTML.includes("finishRound"));
    }

    // ---------------------------------------------------------------- R3: finished rounds load only on the History tab
    {
        const shell = fs.readFileSync(path.join(__dirname, "../public/js/shell.js"), "utf8");
        const line = (shell.match(/live\("audits", "audits",[^\n]*/) || [""])[0];
        check("R3: at opening only open rounds are listened to, for everyone (History holders too)", /^live\("audits", "audits", \{ where: \[\["status", "==", "open"\]\] \}/.test(line) && !/can\("check", "history"\)/.test(line));
    }
    {
        const S = sandbox(), R = S.ctx.R3;
        const closed = n => Array.from({ length: n }, (_, i) => ({ id: "H" + i, status: "closed", name: "H" + i, venue: "V", closedAt: "2026-11-" + String(30 - i).padStart(2, "0") + "T00:00:00Z", summary: { total: 1, checked: 1 } }));
        const hist = closed(25);
        S.getAllRows = (col, q) => {
            let rows = hist.slice().sort((a, b) => b.closedAt.localeCompare(a.closedAt));
            const w = q && q.where && q.where[0];
            if (w) rows = rows.filter(r => r.closedAt < w[2]);
            return q && q.limit ? rows.slice(0, q.limit) : rows;
        };
        if (R) R.setTab("history");
        if (R) { R.setLive([{ id: "O1", status: "open", venue: "V", name: "Open" }]); R.mergeAudits(); }
        if (R) R.renderCheckHistory();
        await new Promise(r => setTimeout(r, 5));
        const q1 = S.queries[0] || {};
        check("R3: opening History reads the newest 20 finished rounds (one query, by closedAt)", !!R && S.queries.length === 1 && q1.col === "audits" && q1.q.limit === 20
            && JSON.stringify(q1.q.orderBy) === JSON.stringify(["closedAt", "desc"]) && S.ctx.audits.filter(a => a.status === "closed").length === 20);
        check("R3: ...the open round is still there, and History offers Load older rounds", !!R && S.ctx.audits.some(a => a.id === "O1") && /data-hist-older/.test(S.ctx.$("check-history").innerHTML));
        if (R) await R.loadRoundHistory(false);
        check("R3: opening History again reads nothing more", S.queries.length === 1);
        if (R) await R.loadRoundHistory(true);
        const q2 = S.queries[1] || {};
        check("R3: Load older rounds reads only the older ones, then says there are no more", !!R && q2.q && q2.q.where[0][1] === "<" && S.ctx.audits.filter(a => a.status === "closed").length === 25
            && R.state() === "all" && !/data-hist-older/.test(S.ctx.$("check-history").innerHTML));
        // someone else finishes the open round while History is loaded: it leaves the open list and is read once into History
        S.docs["audits/O1"] = { id: "O1", status: "closed", venue: "V", name: "Open", closedAt: "2026-12-01T00:00:00Z", summary: { total: 1, checked: 0 } };
        if (R) { R.keepJustFinished([{ id: "O1" }]); R.setLive([]); R.keepJustFinished([]); R.mergeAudits(); }
        await new Promise(r => setTimeout(r, 5));
        check("R3: a round someone else finishes leaves the open list and is read once into History", !!R && !S.ctx.audits.some(a => a.id === "O1" && a.status === "open")
            && S.ctx.audits.some(a => a.id === "O1" && a.status === "closed") && S.reads.filter(x => x === "audits/O1").length === 1);
    }
    {
        // fallback: the ordered read fails (e.g. refused or no signal): once, the old read of every round; never a loop
        const S = sandbox(), R = S.ctx.R3;
        if (R) R.setTab("history");
        S.getAllFail = (col, q) => q && q.orderBy ? Object.assign(new Error("index"), { code: "failed-precondition" }) : null;
        S.getAllRows = () => [{ id: "H1", status: "closed", closedAt: "2026-11-01", summary: { total: 1, checked: 1 } }, { id: "O2", status: "open" }];
        if (R) await R.loadRoundHistory(false);
        check("R3 fallback: if the newest-20 read fails, History reads every round once, as v6.7 did", !!R && S.queries.length === 2 && !S.queries[1].q && S.ctx.audits.some(a => a.id === "H1") && R.state() === "all");
        const S2 = sandbox(), R2 = S2.ctx.R3;
        if (R2) R2.setTab("history");
        S2.getAllFail = () => Object.assign(new Error("offline"), { code: "unavailable" });
        if (R2) { R2.renderCheckHistory(); await new Promise(r => setTimeout(r, 5)); for (let i = 0; i < 3; i++) { R2.renderCheckHistory(); await new Promise(r => setTimeout(r, 5)); } }
        check("R3 fallback: when both reads fail, History says so with Try again, and redraws never read again", !!R2 && S2.queries.length === 2 && R2.state() === "error"
            && /data-hist-retry/.test(S2.ctx.$("check-history").innerHTML) && S2.toasts.length === 1);
        S2.getAllFail = null; S2.getAllRows = () => [];
        if (R2) await R2.loadRoundHistory(false);
        check("R3 fallback: Try again reads again", S2.queries.length === 3 && R2.state() === "all");
    }

    // ---------------------------------------------------------------- R6 / F6: rack moves
    const rackOf = (S, nums) => { S.ctx.inventory = nums.map((n, i) => ({ id: "k" + i, internalAssetNo: "Amp " + i, itemSpace: "Store", itemLocation: "Rack A", condition: "Available", rackPos: n, updatedAt: "2026-12-01T00:00:00.000Z" })); };
    const saved = S => [].concat(...S.commits).filter(o => o.col === "inventory");
    const order = S => S.ctx.rack.placedEnts("Store", "Rack A").map(e => e.items[0].id).join(",");
    {
        // an old rack numbered 1..40: moving the bottom one to the top saved all 40 in v6.7
        const S = sandbox(); rackOf(S, Array.from({ length: 40 }, (_, i) => i + 1));
        await S.ctx.rack.rackMoveEnt("Store", "Rack A", "A:k39", 0);
        const n1 = saved(S).length;
        S.ctx.inventory.forEach(a => { const o = saved(S).find(x => x.id === a.id); if (o) a.rackPos = o.data.rackPos; });   // the save comes back
        const ok1 = order(S) === ["k39", ...Array.from({ length: 39 }, (_, i) => "k" + i)].join(",");
        S.commits.length = 0;
        await S.ctx.rack.rackMoveEnt("Store", "Rack A", "A:k20", 5);
        S.ctx.inventory.forEach(a => { const o = saved(S).find(x => x.id === a.id); if (o) a.rackPos = o.data.rackPos; });
        // nothing fits above number 1, so this first move renumbers the rack once (never more saves than v6.7), with gaps
        check(`R6: in an old 1..40 rack a move to the top saves no more than before (${n1} of 40) and keeps the order`, ok1 && n1 > 0 && n1 <= 40);
        check(`R6: ...and the next move saves one asset (${saved(S).length})`, saved(S).length === 1 && S.ctx.rack.placedEnts("Store", "Rack A")[5].items[0].id === "k20");
        check("R6: every stored number stays a whole number from 1 to 999 (the rules)", S.ctx.inventory.every(a => Number.isInteger(a.rackPos) && a.rackPos >= 1 && a.rackPos <= 999));
        check("R6: the position shown is the place in the order (1 = top), not the stored number", S.ctx.rack.shownPos(S.ctx.inventory[39]) === 1 && S.ctx.rack.shownPos(S.ctx.inventory[20]) === 6);
    }
    {
        // a rack saved with gaps: a move saves only the moved asset
        const S = sandbox(); rackOf(S, Array.from({ length: 40 }, (_, i) => (i + 1) * 10));
        await S.ctx.rack.rackMoveEnt("Store", "Rack A", "A:k39", 0);
        check("R6: in a rack with gaps, moving the bottom one to the top saves just that one asset", saved(S).length === 1 && saved(S)[0].id === "k39" && saved(S)[0].data.rackPos > 0 && saved(S)[0].data.rackPos < 10);
        S.commits.length = 0;
        await S.ctx.rack.rackMoveEnt("Store", "Rack A", "A:k5", -1);
        check("R6: taking one out saves just that one (number 0)", saved(S).length === 1 && saved(S)[0].data.rackPos === 0);
    }
    {
        // F6: the move shows before the save comes back, and goes back if the save fails
        const S = sandbox(); rackOf(S, [10, 20, 30]);
        let release, fail = false;
        S.ctx.commitOps = ops => new Promise((res, rej) => { release = () => fail ? rej(denied()) : res(); });
        const p = S.ctx.rack.rackMoveEnt("Store", "Rack A", "A:k2", 0);
        check("F6: a rack move shows at once, before the save comes back", order(S) === "k2,k0,k1");
        release(); await p;
        check("F6: ...and stays once the save is back", order(S) === "k2,k0,k1");
        S.ctx.inventory[2].rackPos = S.ctx.rack.rackPosOf(S.ctx.inventory[2]); S.ctx.inventory[2].updatedAt = "2026-12-15T10:00:00.000Z";
        fail = true;
        const p2 = S.ctx.rack.rackMoveEnt("Store", "Rack A", "A:k0", 0);
        const during = order(S);
        release(); await p2;
        check("F6: a move whose save fails shows at once, then goes back, with the red message", during === "k0,k2,k1" && order(S) === "k2,k0,k1" && (S.toasts.slice(-1)[0] || {}).kind === "err");
    }

    // ----- end of the B5 / P5 / P6 / R3 / R6 / F6 checks -----
    console.log(`\n${pass}/${pass + fail} round and rack checks passed`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); console.log(`\n${pass}/${pass + fail + 1} round and rack checks passed`); process.exit(1); });
