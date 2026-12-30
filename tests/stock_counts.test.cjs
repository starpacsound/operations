// v7.3.2: stock that stays right when two people work at once, when the signal drops, and on the free plan. The real app files
// run in a sandbox with a small fake page; saves go to a fake database that works each change out on the stored record, as the
// real save does.   Run: node tests/stock_counts.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = f => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
const any = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : any(), apply: () => any(), construct: () => any(), set: () => true });
const clone = o => JSON.parse(JSON.stringify(o));
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

const mem = new Map();
const localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
const els = {};
const el = id => els[id] || (els[id] = { id, value: "", innerHTML: "", textContent: "", dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] });
const store = { mode: "cloud", newId: () => "n" + Math.random().toString(36).slice(2), getAll: async () => [] };
const ctx = { console: { log: console.log, warn() {}, error() {} }, setTimeout, clearTimeout, setInterval, Promise, Map, Set, WeakMap, JSON, Date, Math, Object, Array, String, Number, RegExp, Error, Symbol, Intl, TextEncoder,
    document: { getElementById: el, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, createElement: () => el("x"), documentElement: any(), body: any() },
    window: any(), navigator: any(), localStorage, Combo: any(), Backup: any(), Bundles: any(), firebase: any(), APP_CONFIG: {}, createStore: () => store, Blob: class {} };
vm.createContext(ctx);
for (const f of ["perms.js", "core.js", "inventory.js", "maintenance.js", "loans.js", "shows.js", "logs.js", "rack.js"]) vm.runInContext(read(f), ctx, { filename: f });
vm.runInContext("globalThis.__set = (n, v) => eval(n + ' = v'); globalThis.__get = n => eval(n);", ctx);
const set = (n, v) => ctx.__set(n, v), run = js => vm.runInContext(js, ctx);

let stored = {}, toasts = [], dialogs = [], answers = [], logged = [];
ctx.toast = m => toasts.push(m);
ctx.uiConfirm = async o => { dialogs.push(o); return answers.length ? answers.shift() : true; };
["requestRender", "renderShows", "renderLoans", "closeDynModal"].forEach(k => { ctx[k] = () => {}; });
// the save: everything is checked and worked out on what is stored, then written together
ctx.commitOps = async ops => {
    const next = clone(stored), logs = [];
    ops.forEach(o => {
        if (o.col === "logs") return void logs.push(o.data);
        const key = o.col + "/" + o.id, cur = next[key];
        if (o.must) Object.entries(o.must).forEach(([k, v]) => { if (!cur || !(Array.isArray(v) ? v : [v]).some(x => String(x) === String(cur[k] === undefined ? "" : cur[k]))) throw new Error(`${o.mustSay} was changed by someone else a moment ago.`); });
        if (o.op === "set") next[key] = clone(o.data);
        else if (o.op === "delete") delete next[key];
        else { const d = o.make ? o.make({ id: o.id, ...clone(cur) }) : o.data; if (d) next[key] = { ...cur, ...clone(d) }; }
    });
    stored = next; logged.push(...logs);
};
const screen = () => {        // the lists as this person sees them
    const of = col => Object.entries(stored).filter(([k]) => k.startsWith(col + "/")).map(([k, d]) => ({ id: k.slice(col.length + 1), ...clone(d) }));
    set("inventory", of("inventory")); set("tickets", of("maintenance")); set("loans", of("loans")); set("discrepancies", of("discrepancies")); set("shows", of("shows"));
};
const start = docs => { stored = clone(docs); toasts = []; dialogs = []; answers = []; logged = []; screen(); };
const asset = id => stored["inventory/" + id];
set("invLoaded", true); set("authUser", { uid: "u1", email: "ad@x.com" });
set("profile", { role: "Admin", status: "active", email: "ad@x.com", displayName: "Ad", perm: {} });
const bulk = more => ({ kind: "general", category: "Cables", brand: "Generic", model: "XLR", condition: "Available", qty: 10, itemSpace: "Store", itemLocation: "Bay 1", ...more });
const mic = more => ({ kind: "detailed", category: "Mics", brand: "Shure", model: "SM58", internalAssetNo: "SM58 #1", condition: "Available", itemSpace: "Store", itemLocation: "Bay 2", ...more });

(async () => {
    // ------------------------------------------------ faulty pieces: "2 fewer", never "the new total"
    start({ "inventory/x": bulk({ faultyQty: 5 }) });
    const op = (more, id) => run(`(m, id) => wfAssetOps(assetById("x"), { faultyQty: 0 }, "maintenance", id, "closed", pieces(m)).ops`)(more, id);
    const a = op({ faultyQty: -2 }, "t1"), b = op({ faultyQty: -2 }, "t2");       // two people, same old screen
    await ctx.commitOps(a); await ctx.commitOps(b);
    check("B4: two repairs of 2 pieces closed at once from the same screen: 5 faulty become 1", asset("x").faultyQty === 1);
    let err = "";
    start({ "inventory/x": bulk({ faultyQty: 8 }) });
    const c1 = op({ faultyQty: 2, faultPendingQty: 2 }, "t1"), c2 = op({ faultyQty: 2, faultPendingQty: 2 }, "t2");
    await ctx.commitOps(c1); try { await ctx.commitOps(c2); } catch (e) { err = e.message; }
    check("B4: more pieces than are left can't be reported, and nothing is saved", asset("x").faultyQty === 10 && /only 0 usable pieces/.test(err));

    // ------------------------------------------------ coming back from a loan
    const back = (l, cond, id = "m") => run(`(l, c, id) => wfAssetOps(assetById(id), { condition: c }, "loans", l.id, "returned", unitBack(l, c)).ops`)(l, cond, id);
    start({ "inventory/m": mic({ condition: "On Loan", wfCol: "loans", wfRef: "NEW" }) });
    await ctx.commitOps(back({ id: "OLD" }, "Available"));
    check("B3: receiving an old loan leaves a unit that is out on a newer loan alone", asset("m").condition === "On Loan" && asset("m").wfRef === "NEW");
    start({ "inventory/m": mic({ condition: "Faulty", faultStatus: "pending", condBefore: "On Loan", wfCol: "maintenance", wfRef: "T" }) });
    await ctx.commitOps(back({ id: "OLD" }, "Available"));
    check("B3: a fault reported while it was out stays, and rejecting it later won't say On Loan", asset("m").condition === "Faulty" && asset("m").faultStatus === "pending" && asset("m").condBefore === "Available");
    start({ "inventory/m": mic({ condition: "On Loan", wfCol: "loans", wfRef: "OLD" }) });
    await ctx.commitOps(back({ id: "OLD" }, "Available"));
    check("B3: a unit still out on this loan comes back", asset("m").condition === "Available");
    start({ "loans/L": { status: "cancelled", history: [], items: [], assigned: [] } });
    err = ""; try { await ctx.commitOps([{ op: "update", col: "loans", id: "L", ...run(`loanMust({ status: "approved" })`), data: { status: "collected" } }]); } catch (e) { err = e.message; }
    check("B10: a loan cancelled meanwhile can't be collected from an old screen", /This loan was changed/.test(err) && stored["loans/L"].status === "cancelled");

    // ------------------------------------------------ routine work, and editing at the same time
    start({ "inventory/m": mic() });
    await ctx.commitOps(run(`newTicketOps(assetById("m"), { logType: "Cleaning", faultDescription: "Dusty", requestedCondition: "" }, "request")`));
    check("B26: a Member's routine report doesn't mark the asset Faulty", asset("m").condition === "Available" && !asset("m").faultStatus);
    start({ "inventory/m": mic() });
    stored["inventory/m"].itemLocation = "Bay 9";                                 // someone else moved it; this screen hasn't seen it
    answers = [false];
    let ok = await run(`updateAsset("m", { itemLocation: "Bay 3" })`);
    check("B6: the same box changed by someone else is asked about, and Keep theirs keeps it", ok === false && dialogs.length === 1 && /Bay 9/.test(dialogs[0].message) && asset("m").itemLocation === "Bay 9");
    answers = [true]; ok = await run(`updateAsset("m", { itemLocation: "Bay 3" })`);
    check("B6: ...and Save mine saves it", asset("m").itemLocation === "Bay 3");
    start({ "inventory/m": mic() }); stored["inventory/m"].itemLocation = "Bay 9";
    await run(`updateAsset("m", { remarks: "New grille" })`);
    check("B6: another box saves without a question and leaves the move alone", !dialogs.length && asset("m").itemLocation === "Bay 9" && asset("m").remarks === "New grille");
    check("B35: a quantity of 0, blank or half a piece is refused", ["0", "", "1.5", "-3"].every(v => run(`(v) => qtyProblem(null, v)`)(v)) && !run(`qtyProblem(null, "7")`));
    start({ "inventory/x": bulk({ faultyQty: 4 }) });
    check("...and never fewer than the faulty pieces", /4 pieces/.test(run(`qtyProblem(assetById("x"), "3")`)));
    check("Codex 40: a quantity change is kept in the history", run(`logWanted(classifyChange([{ field: "qty" }]))`) === true && run(`logWanted(classifyChange([{ field: "remarks" }]))`) === false);

    // ------------------------------------------------ what may be promised
    start({ "inventory/x": bulk({ faultyQty: 3 }), "shows/s1": { status: "out", title: "Gala", items: [{ name: "XLR", qty: 4 }] }, "shows/s2": { status: "out", title: "Mine", items: [{ name: "XLR", qty: 2 }] } });
    const e0 = run("equipmentList()")[0];
    check("Codex 14: faulty pieces aren't offered: 7 of 10", e0.available === 7 && e0.total === 10);
    const short = (n, here) => run(`(n, here) => gearShort("${e0.name}", n, new Map(equipmentList().map(e => [lc(e.name), e])), here)`)(n, here);
    if (process.env.SHOW) console.log(e0.name, "|", short(1, "s2"), "|", short(2, "s2"));
    check("Codex 14: what is on this list already counts too", !short(1, "s2") && /About 1 of 10 free, 6 already out on “Gala” and this list|About 1 of 10 free, 6 already out on this list and “Gala”/.test(short(2, "s2")));
    check("S10: a line holds 1 to 999", run(`[lineQty("1000000000"), lineQty("0"), lineQty("x"), lineQty("12")].join()`) === "999,1,1,12");

    // ------------------------------------------------ general assets lent by the piece (B29)
    const lend = (id, n, step) => run(`(id, n, s) => wfAssetOps(assetById("x"), {}, "loans", id, s, loanPieces(id, n)).ops`)(id, n, step || "approved");
    start({ "inventory/x": bulk({ faultyQty: 1 }) });
    const l1 = lend("L1", 4), l2 = lend("L2", 3), l3 = lend("L3", 4);         // three people, same old screen: 9 free
    await ctx.commitOps(l1); await ctx.commitOps(l2);
    check("B29: two loans share one line, the line stays Available", asset("x").loanQty === 7 && asset("x").loanOut.L1 === 4 && asset("x").loanOut.L2 === 3 && asset("x").condition === "Available" && asset("x").qty === 10);
    let e1 = ""; try { await ctx.commitOps(l3); } catch (er) { e1 = er.message; }
    check("B29: more pieces than are left can't be lent, and nothing is saved", /only 2 pieces left to lend/.test(e1) && asset("x").loanQty === 7);
    await ctx.commitOps(l1);
    check("B29: the same step twice counts once", asset("x").loanQty === 7);
    screen();
    check("B29: the line reads what is available and what is on loan", /2 available · <b>7 on loan<\/b> · <b>1 faulty/.test(run(`unitsNote(assetById("x"))`)));
    check("B29: the equipment list offers only what is left", run("equipmentList()")[0].available === 2);
    check("B29: the quantity can't go under the pieces on loan and faulty", /can't be less than 8/.test(run(`qtyProblem(assetById("x"), "7")`)) && !run(`qtyProblem(assetById("x"), "8")`));
    check("B29: an asset with pieces on loan can't be deleted", /7 pieces on loan/.test(run(`openPaperwork([assetById("x")])`).join()));
    let e2 = ""; try { await ctx.commitOps(run(`wfAssetOps(assetById("x"), { faultyQty: 0 }, "maintenance", "t", "request", pieces({ faultyQty: 3 })).ops`)); } catch (er) { e2 = er.message; }
    check("B29: pieces on loan can't be reported faulty from the shelf", /only 2 usable/.test(e2));
    // checking in: 10 lent, 6 back, 1 lost, 3 still out; then the rest
    const page = v => ({ querySelector: s => ({ value: String(v[s] === undefined ? "" : v[s]) }) });
    const receive = (id, v) => run("(l, r) => receiveOps(r, l, 0, 'rc', '')")(run(`loans.find(l => l.id === "${id}")`), page(v));
    start({ "inventory/x": bulk({ qty: 20, loanQty: 12, loanOut: { L1: 10, L2: 2 } }), "loans/L1": { status: "returnRequested", borrowerName: "Choir", requestedBy: "m@x.com", items: [{ name: "XLR", qty: 10 }], assigned: [{ assetId: "x", label: "XLR", lent: 10, qty: 10 }], assetIds: ["x"], history: [] } });
    const first = receive("L1", { "#rc-back-0": 6, "#rc-lost-0": 1 }), second = receive("L1", { "#rc-back-0": 10, "#rc-lost-0": 0 });
    await ctx.commitOps(first.ops); screen();
    const L = () => stored["loans/L1"];
    check("B29: part back: the loan stays open with 3 still out", first.out === 3 && L().status === "collected" && L().assigned[0].qty === 3 && L().assigned[0].lost === 1 && L().recv === 1);
    check("B29: ...the lost piece leaves the total, the other loan is untouched", asset("x").qty === 19 && asset("x").loanOut.L1 === 3 && asset("x").loanOut.L2 === 2 && asset("x").loanQty === 5);
    check("B29: ...and the loan says so", /3 still out/.test(run("loanItemsText(loans[0])")));
    let e3 = ""; try { await ctx.commitOps(second.ops); } catch (er) { e3 = er.message; }
    check("B29: a second person checking in from an old screen is told", /changed by someone else/.test(e3) && asset("x").loanQty === 5);
    let e4 = ""; try { receive("L1", { "#rc-back-0": 3, "#rc-lost-0": 1 }); } catch (er) { e4 = er.message; }
    check("B29: back and lost can't be more than what is out", /together 3 at most/.test(e4));
    check("B29: nothing back is nothing to save", !receive("L1", { "#rc-back-0": 0, "#rc-lost-0": 0 }).ops.length);
    await ctx.commitOps(receive("L1", { "#rc-back-0": 3, "#rc-lost-0": 0 }).ops); screen();
    check("B29: the rest back closes the loan", L().status === "returned" && asset("x").loanQty === 2 && !("L1" in asset("x").loanOut) && asset("x").qty === 19);
    // lent the old way (the whole line On Loan): closes the old way
    start({ "inventory/x": bulk({ condition: "On Loan", wfCol: "loans", wfRef: "O", wfStep: "approved:1" }), "loans/O": { status: "collected", items: [], assigned: [{ assetId: "x", label: "XLR", prevCondition: "Available" }], assetIds: ["x"], history: [] } });
    await ctx.commitOps(receive("O", { "#rc-cond-0": "Available", "#rc0-space": "Store", "#rc0-loc": "Bay 1" }).ops);
    check("B29: a loan from before this version closes the old way", stored["loans/O"].status === "returned" && asset("x").condition === "Available" && asset("x").loanQty === undefined && asset("x").qty === 10);
    // an approval that stopped half way: its pieces are set aside, and rejecting puts them back
    start({ "inventory/x": bulk({ loanQty: 4, loanOut: { R: 4 } }), "loans/R": { status: "requested", items: [], assigned: [], history: [] } });
    await ctx.commitOps(run(`releaseAsideOps(loans[0], "rejected")`));
    check("B29: rejecting a half-saved approval puts its pieces back", asset("x").loanQty === 0);
    answers = ["Changed plans"];
    start({ "inventory/x": bulk({ loanQty: 4, loanOut: { V: 4 } }), "loans/V": { status: "approved", items: [], assigned: [{ assetId: "x", label: "XLR", lent: 4, qty: 4 }], assetIds: ["x"], history: [] } });
    answers = ["Changed plans"]; await run("voidLoan(loans[0])");
    check("B29: cancelling an approved loan puts its pieces back", stored["loans/V"].status === "cancelled" && asset("x").loanQty === 0);

    // ------------------------------------------------ check reports
    const rep = more => ({ status: "pending", assetId: "m", assetLabel: "SM58 #1", proposed: { itemLocation: "Bay 5" }, current: { itemLocation: "Bay 2" }, ...more });
    const ck = d => run("(d) => discCheck(d, assetById(d.assetId))")(d);
    start({ "inventory/m": mic(), "inventory/x": bulk({ faultyQty: 4 }) });
    check("S8: an honest report has no warnings", !ck(rep()).warn.length && !ck(rep()).stop.length);
    check("S8: a report naming another asset is called out", /calls it “Desk 7”, but it would change SM58 #1/.test(ck(rep({ assetLabel: "Desk 7" })).warn[0]));
    check("S8: boxes of the asset that a report can't change are left out", Object.keys(ck(rep({ proposed: { itemLocation: "Bay 5", faultyQty: 0, category: "X" } })).p).join() === "itemLocation");
    stored["inventory/m"].itemLocation = "Bay 8"; screen();
    check("Codex 18: a value that changed since is called out", /was Bay 2 when reported and is Bay 8 now/.test(ck(rep()).warn[0]));
    check("B34: a count below the faulty pieces is stopped", ck(rep({ assetId: "x", assetLabel: "", proposed: { qty: 2 } })).stop.length === 1);
    check("B34: On Loan or Faulty can't be set from a report", ck(rep({ proposed: { condition: "On Loan" } })).stop.length === 1);
    start({ "inventory/m": mic({ condition: "On Loan" }), "loans/L": { status: "collected", borrowerName: "Choir", assigned: [{ assetId: "m" }], items: [], history: [] } });
    check("B34: an open loan is mentioned", /open loan to Choir/.test(ck(rep()).warn.join()));

    // ------------------------------------------------ asset history
    const all = Array.from({ length: 45 }, (_, i) => ({ id: "l" + i, at: "2026-12-01T00:00:" + String(59 - (i === 20 ? 19 : i)).padStart(2, "0"), assetId: "m", action: "Condition change", by: "a@x.com", changes: [] }));
    const asked = []; let html = "", press = null;
    store.getAll = async (col, q) => { asked.push(q); const last = (q.where[1] || [])[2]; return all.filter(l => !last || l.at <= last).slice(0, q.limit); };
    const list = { get innerHTML() { return html; }, set innerHTML(v) { html = v; } };
    ctx.showModal = () => ({ querySelector: () => list, addEventListener: (ev, f) => { press = () => f({ target: { closest: () => true } }); } });
    start({ "inventory/m": mic() });
    check("Asset History: nothing is read before the button is pressed", asked.length === 0);
    run(`openAssetHistory("m")`); await tick();
    check("Asset History: the newest 20, for this asset only", asked.length === 1 && asked[0].limit === 20 && asked[0].where[0].join() === "assetId,==,m" && (html.match(/<li>/g) || []).length === 20);
    press(); await tick(); press(); await tick();
    check("Asset History: older pages join on without gaps or doubles, and it says when the record starts", (html.match(/<li>/g) || []).length === 45 && /history starts on/.test(html));
    const co = more => ({ role: "Co-Admin", status: "active", email: "c@x.com", perm: { catalogue: { view: true } }, viewCols: [], editCols: [], viewCats: [], editCats: [], ...more });
    const sees = p => { set("profile", p); const r = run("canSeeHistory()"); set("profile", { role: "Admin", status: "active", email: "ad@x.com", displayName: "Ad", perm: {} }); return r; };
    check("Asset History: on for a Co-Admin who never had the tick, off once unticked", sees(co()) === true && sees(co({ perm: { catalogue: { view: true, history: false } } })) === false);
    check("Asset History: off for Members and for people limited to some categories", sees(co({ role: "Member" })) === false && sees(co({ viewCats: ["Mics"] })) === false);

    // ------------------------------------------------ a day's room for imports
    const team = { d: null, refuse: true };
    store.commitPlain = async ([o]) => { if (team.refuse) throw Object.assign(new Error("no"), { code: "permission-denied" }); o.build([team.d]).forEach(w => { team.d = clone(w.data); }); return { built: [] }; };
    check("Codex 27: an import may use 12,000 saves a day", run("importRoom()") === 12000);
    run("importUsed(9000)");
    check("...what was used today is remembered on the device", run("importRoom()") === 3000);
    answers = [true]; dialogs = [];
    check("...a bigger one is cut to what is left, after asking", await run("importShare(8000)") === 3000 && /goes on where it stopped/.test(dialogs[0].message));
    check("...a small one just goes ahead", await run("importShare(200)") === 200 && dialogs.length === 1);
    run("importUsed(2950)"); toasts = [];
    check("...and with no room left it says when to go on", await run("importShare(500)") === 0 && /used up/.test(toasts[0]));
    // v7.3.5: one allowance for the whole team (with the rules that know the record)
    run("localStorage.removeItem(IMPORT_DAY_KEY)"); team.refuse = false; answers = [true]; dialogs = [];
    await run("importTake(9000)");
    check("Codex 7: what one device took is gone for the next one", team.d.n === 9000 && await run("importShare(8000)") === 3000);
    const no = await run("importTake(3500).then(() => '', e => e.message)");
    check("...two at the same moment can't take more than there is", /Someone else is importing/.test(no) && team.d.n === 9000);
    run("importGiveBack(4000)"); await tick(); check("...what a stopped import didn't save is given back", team.d.n === 5000);
    team.d.until = "2020-01-01T00:00:00.000Z"; check("...and a new day starts from nothing", await run("importShare(11000)") === 11000);

    // ------------------------------------------------ the stock list when the signal drops (bundles.js)
    const bx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, TextEncoder };
    vm.createContext(bx); vm.runInContext(read("bundles.js") + "\nthis.Bundles = Bundles;", bx);
    const B = bx.Bundles, gear = [["a1", "Cables"], ["a2", "Cables"], ["m1", "Mics"]].map(([id, category]) => ({ id, category, model: id }));
    const built = B.build(gear, 0), docs = { inventory: Object.fromEntries(gear.map(({ id, ...d }) => [id, d])), invBundles: clone(built.bundles), invMeta: { changes: clone(built.meta) } };
    let down = false, watcher = null;
    const fake = { mode: "demo", getDoc: async (col, id) => { if (down) throw Object.assign(new Error("offline"), { code: "unavailable" }); const d = docs[col][id]; return d ? { id, ...clone(d) } : null; },
        watchDoc: (col, id, cb) => { watcher = () => cb(clone(docs.invMeta.changes)); setTimeout(watcher, 0); return () => {}; }, watchCol: () => () => {} };
    let rows = [], info = {};
    B.timing.retry = 60;
    B.resetCache(); const stop = B.watchInventory(fake, { uid: "u", cats: [] }, (r, i) => { rows = r; info = i; }); await tick();
    check("Stock list: a normal opening is complete", rows.length === 3 && info.short === "");
    const change = (id, patch, note) => { docs.inventory[id] = { ...docs.inventory[id], ...patch }; const m = docs.invMeta.changes, bid = Object.keys(docs.invBundles).find(b => docs.invBundles[b].items[id]);
        docs.invBundles[bid].items[id] = { ...docs.invBundles[bid].items[id], ...patch }; m.seq++; m.bundles[bid].v = m.seq; docs.invBundles[bid].v = m.seq; if (note) m.recent.push({ s: m.seq, b: bid, id }); else m.recent = [{ s: m.seq, b: "", id: "" }]; };
    down = true; change("a1", { model: "NEW" }, true); watcher(); await tick();
    check("B1: a change whose record can't be fetched keeps the old copy, and the list says it isn't whole", rows.length === 3 && info.short === "part" && rows.find(r => r.id === "a1").model === "a1");
    down = false; await tick(120);
    check("B1: it is asked for again by itself and then is right", rows.find(r => r.id === "a1").model === "NEW" && info.short === "");
    down = true; change("m1", { model: "NEW2" }, false); watcher(); await tick();
    check("B1: a group that can't be downloaded stays as it was, nothing disappears", rows.length === 3 && info.short === "part");
    down = false; await tick(120);
    check("B1: ...and comes in afterwards", rows.find(r => r.id === "m1").model === "NEW2" && info.short === "");
    stop();
    const twoBack = B.made([{ op: "update", col: "inventory", id: "g", make: a => ({ loanQty: a.loanQty - 4 }) }, { op: "set", col: "logs", id: "l", data: {} }, { op: "update", col: "inventory", id: "g", make: a => ({ loanQty: a.loanQty - 3, qty: a.qty - 1 }) }], () => ({ qty: 20, loanQty: 7 }));
    check("two loans of one item received in one save: the second starts from what the first left", twoBack.length === 3 && twoBack[0].data.loanQty === 3 && twoBack[2].data.loanQty === 0 && twoBack[2].data.qty === 19);
    const wide = B.build(Array.from({ length: 700 }, (_, i) => ({ id: "w" + i, category: "Notes", remarks: "舞台".repeat(300) })), 0);
    check("Codex 28: Chinese text is counted in bytes, so a group stays under the 1 MB limit", Object.values(wide.bundles).every(x => Buffer.byteLength(JSON.stringify(x)) < 1000000));
    const again = B.build(gear, 5, "b");
    check("B21: a rebuild writes its groups beside the ones in use", Object.keys(again.bundles).every(k => !built.bundles[k]) && again.meta.seq === 6);

    set("invShort", "part");
    check("B1: whole-stock jobs wait while the list isn't whole", /couldn't be loaded/.test(run("stockNotReady()")));
    set("invShort", "");
    check("...and go on afterwards", run("stockNotReady()") === "");

    // two files using one name for a top-level value stops the second file from loading at all
    const seen = {}, twice = [];
    fs.readdirSync(path.join(__dirname, "..", "public", "js")).filter(f => f.endsWith(".js") && f !== "config.js").forEach(f =>
        [...read(f).matchAll(/^(?:const|let|class) (?:\{([^}]*)\}|([\w$]+))/gm)].forEach(m => (m[1] ? m[1].split(",").map(s => s.trim()) : [m[2]]).forEach(n => { if (seen[n]) twice.push(`${n} (${seen[n]}, ${f})`); seen[n] = f; })));
    check("no name is declared by two files" + (twice.length ? ": " + twice.join("; ") : ""), !twice.length);

    console.log(`\n${pass}/${pass + fail} stock count checks passed`);
    process.exit(fail ? 1 : 0);
})();
