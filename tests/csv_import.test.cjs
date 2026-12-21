// v6.4: "Import from device" over assets that are already here (old CSV re-imports), the CSV formula guard, and
// the stock-not-ready guard on import, export and the two "from Sheet" imports. No browser, no Firebase: the real
// app files run in a sandbox with a small fake page, and every save is caught instead of sent.
// Run: node tests/csv_import.test.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DIR = process.env.CSV_TEST_JS_DIR || path.join(__dirname, "..", "public", "js");   // a copy of the files, for mutation checks
const read = f => fs.readFileSync(path.join(DIR, f), "utf8");

// ---------------------------------------------------------------- a small fake page
// Anything the import code doesn't look at answers with a harmless do-nothing value.
const any = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : any(), apply: () => any(), construct: () => any(), set: () => true });
const els = {};
const classList = () => { const s = new Set(); return { add: c => s.add(c), remove: c => s.delete(c), toggle: (c, on) => (on === undefined ? !s.has(c) : on) ? s.add(c) : s.delete(c), contains: c => s.has(c) }; };
const el = id => els[id] || (els[id] = { id, value: "", textContent: "", innerHTML: "", disabled: false, checked: false, files: [], classList: classList(), style: {}, dataset: {}, addEventListener() {}, setAttribute() {}, querySelector: () => any() });
const modes = { append: { value: "append", checked: true, disabled: false }, replace: { value: "replace", checked: false, disabled: false } };
const document = {
    getElementById: el, addEventListener() {}, querySelectorAll: () => [], createElement: () => el("x" + Math.random()),
    querySelector(sel) {
        if (sel === 'input[name="importMode"]:checked') return modes.append.checked ? modes.append : modes.replace;
        const m = /value="(\w+)"/.exec(sel);
        return m && modes[m[1]] ? modes[m[1]] : any();
    },
    documentElement: any(), body: any()
};
class Blob { constructor(parts) { this.text = parts.join(""); } }
const ctx = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Math, Object, Array, String, Number, RegExp, Error, Symbol, Blob,
    document, window: any(), navigator: any(), localStorage: any(), Combo: any(), Backup: any(), Bundles: any(), firebase: any(), APP_CONFIG: {},
    createStore: () => ({ mode: "demo", newId: () => "new-" + Math.random().toString(36).slice(2) }) };
vm.createContext(ctx);
for (const f of ["perms.js", "core.js", "inventory.js", "net.js", "sheetimport.js", "maintenance.js"]) vm.runInContext(read(f), ctx, { filename: f });
// set / read the app's own `let` variables (inventory, profile, invLoaded …) from here
vm.runInContext("globalThis.__set = (n, v) => eval(n + ' = v'); globalThis.__get = n => eval(n);", ctx);
const set = (n, v) => ctx.__set(n, v), get = n => ctx.__get(n);
const run = js => vm.runInContext(js, ctx);
// the app's top-level consts aren't properties of the sandbox: read them by name when first used
// (a name the app doesn't have answers with a do-nothing function, so a missing helper fails its checks, not the run)
const C = new Proxy({}, { get: (t, k) => { try { return run(k); } catch (e) { return () => undefined; } } });

// ---------------------------------------------------------------- what the app does, caught
let dialogs = [], toasts = [], written = [], answers = [], saved = null, stored = {};
ctx.uiConfirm = async opts => { dialogs.push(opts); return answers.length ? answers.shift() : true; };
ctx.toast = (m, kind) => { toasts.push(m); };
ctx.saveFile = async (name, blob) => { saved = blob.text; };
ctx.requestRender = () => {};
ctx.showModal = () => {};
// commitOps is where every save goes: keep the ops and apply them to a fake database, then hand the list back as the
// stock listener would.
ctx.commitOps = async ops => {
    written.push(...ops);
    ops.filter(o => o.col === "inventory").forEach(o => {
        if (o.op === "delete") delete stored[o.id];
        else if (o.op === "update") stored[o.id] = { ...stored[o.id], ...o.data };
        else stored[o.id] = { ...o.data };
    });
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
};
const clone = o => JSON.parse(JSON.stringify(o));
const invOps = () => written.filter(o => o.col === "inventory");
const byNo = no => get("inventory").find(a => a.internalAssetNo === no);
const permAll = v => C.permAll(v);
const ADMIN = { role: "Admin", status: "active", email: "admin@x.com", displayName: "Ad", perm: {} };
const coAdmin = extra => ({ role: "Co-Admin", status: "active", email: "co@x.com", displayName: "Co", perm: permAll(true),
    viewCols: [...C.ROW_KEYS], editCols: [...C.ALL_FIELD_KEYS], viewCats: [], editCats: [], ...(extra || {}) });
const as = p => set("profile", p);

function reset(assets) {
    stored = {};
    (assets || []).forEach(a => { stored[a.id] = clone(a); delete stored[a.id].id; });
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
    set("tickets", []); set("loans", []); set("discrepancies", []);
    set("invLoaded", true); set("invError", false);
    set("authUser", { uid: "u1", email: "admin@x.com" });
    as(ADMIN);
}
async function runImport(text, opts) {
    const o = opts || {};
    dialogs = []; toasts = []; written = []; answers = (o.answers || []).slice();
    modes.append.checked = !o.replace; modes.replace.checked = !!o.replace;
    el("import-error").textContent = "";
    el("csv-file-input").files = [{ name: o.name || "stock.csv", text: async () => text }];
    await ctx.parseCSVAndImport();
    return { err: el("import-error").textContent, msg: dialogs.map(d => `${d.title}\n${d.message}`).join("\n---\n") };
}
const csv = rows => rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
async function exportText(list) {
    saved = null; toasts = [];
    ctx.getFiltered = () => list;
    ctx.exportDataCSV();
    await new Promise(r => setTimeout(r, 0));
    return saved;
}

let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// A file in the layout used before v6 (17 columns: no Software or IP columns).
const OLD_HEAD = ["Type", "Category", "Brand", "Model", "Description", "Code", "Serial No.", "Asset No.", "Internal Asset No.", "Quantity", "Item Space", "Item Location", "Condition", "Year of Purchase", "Remarks", "Designation", "Drawer"];
const oldRow = (n, extra) => ({ Type: "Detailed", Category: "Consoles", Brand: "Yamaha", Model: "CL5", Description: "Mixer", Code: "", "Serial No.": `YS${n}`, "Asset No.": `A${n}`,
    "Internal Asset No.": `CL5 #${n}`, Quantity: "1", "Item Space": "Store", "Item Location": "Bay 1", Condition: "Available", "Year of Purchase": "2021", Remarks: "", Designation: `FOH ${n}`, Drawer: "", ...(extra || {}) });
const OLD_ROWS = [oldRow(1), oldRow(2), oldRow(3), { ...oldRow(4), Type: "General", Category: "Cables", Brand: "Generic", Model: "XLR 5m", "Serial No.": "", "Asset No.": "", "Internal Asset No.": "", Quantity: "40", Designation: "" }];
const oldFile = rows => csv([OLD_HEAD, ...rows.map(r => OLD_HEAD.map(h => r[h]))]);

(async () => {
    // ---------------------------------------------------------------- first import, then the app adds its own data
    reset([]);
    let r = await runImport(oldFile(OLD_ROWS));
    check("setup: a first import of an old-format file adds its 4 rows, with no questions", get("inventory").length === 4 && !r.err && dialogs.length === 0);
    const c1 = byNo("CL5 #1"), gen = get("inventory").find(a => a.kind === "general");
    // In the app: Software and IPs with their dates, a rack position, a faulty-unit count.
    const extra = { software: "V2.14.1 Console OS\nV1.2 Dante", softwareAt: "2026-01-02T03:04:05.000Z", ips: "192.168.1.20 Control\n10.20.5.14 Dante primary", ipsAt: "2026-01-03T00:00:00.000Z", rackPos: 3 };
    stored[c1.id] = { ...stored[c1.id], ...extra };
    stored[gen.id] = { ...stored[gen.id], faultyQty: 2, faultPendingQty: 1, rackPos: 7 };
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
    const before = clone(stored);

    // ---------------------------------------------------------------- B4: the same old file again
    r = await runImport(oldFile(OLD_ROWS));
    check("B4: an old file (no Software / IP columns) imported again saves nothing over the assets", invOps().length === 0);
    check("B4: ...the person is shown New 0, Changed 0, Unchanged 4 first", /New: 0/.test(r.msg) && /Changed: 0/.test(r.msg) && /Unchanged: 4/.test(r.msg));
    check("B4: ...Software, IPs, their dates, rack position and fault counts are all kept", JSON.stringify(stored) === JSON.stringify(before));
    check("B4: ...and nothing to save says so instead of an Import button", dialogs.length === 1 && dialogs[0].confirmText === "OK" && toasts.some(t => /Nothing to import/.test(t)));

    // a Location changed in the app: the file's value goes back, and only that field is written
    stored[c1.id].itemLocation = "Bay 9";
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
    r = await runImport(oldFile(OLD_ROWS));
    const op1 = invOps();
    check("B4: one Location different from the file: one update, only that field (plus who and when)",
        op1.length === 1 && op1[0].op === "update" && op1[0].id === c1.id && JSON.stringify(Object.keys(op1[0].data).sort()) === JSON.stringify(["itemLocation", "updatedAt", "updatedBy"]) && op1[0].data.itemLocation === "Bay 1");
    check("B4: ...shown as Changed 1, Unchanged 3", /Changed: 1/.test(r.msg) && /Unchanged: 3/.test(r.msg));
    check("B4: ...and the asset keeps its Software, IPs, dates and rack position", ["software", "softwareAt", "ips", "ipsAt", "rackPos"].every(k => stored[c1.id][k] === extra[k]));
    check("B4: the log line counts new, changed and unchanged", written.some(o => o.col === "logs" && /0 new, 1 changed, 3 unchanged/.test(o.data.note)));

    // ---------------------------------------------------------------- B4 + v6: a v6 export imported again
    const v6text = await exportText(get("inventory"));
    check("v6 export: has the Software and IP columns, multi-entry joined with |", /"Software Version","IP addresses"/.test(v6text) && v6text.includes('"V2.14.1 Console OS | V1.2 Dante","192.168.1.20 Control | 10.20.5.14 Dante primary"'));
    r = await runImport(v6text);
    check("v6 export re-imported: every row Unchanged, nothing saved", invOps().length === 0 && /Unchanged: 4/.test(r.msg) && /Changed: 0/.test(r.msg) && /New: 0/.test(r.msg));
    check("v6 export re-imported: multi-entry Software and IPs and their dates intact", ["software", "softwareAt", "ips", "ipsAt"].every(k => stored[c1.id][k] === extra[k]));

    // the "-" (nothing) marker on IPs / Software, and a value that starts with "-"
    stored[byNo("CL5 #2").id] = { ...stored[byNo("CL5 #2").id], ips: "-", software: "-" };
    stored[byNo("CL5 #3").id] = { ...stored[byNo("CL5 #3").id], ips: "- spare port\n10.0.0.9 Stage", software: "-beta build" };
    // stored in another spelling than the import writes (no V, leading zeros): the export writes it the import's way
    stored[gen.id] = { ...stored[gen.id], software: "2.14.1 Console OS", ips: "192.168.001.020 Control" };
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
    const t2 = await exportText(get("inventory"));
    r = await runImport(t2);
    check("v6 export re-imported: the '-' marker and entries starting with '-' come back Unchanged", invOps().length === 0 && /Unchanged: 4/.test(r.msg));
    check("v6 export re-imported: Software / IPs stored in another spelling (no V, leading zeros) count as unchanged, not saved", !invOps().some(o => o.id === gen.id) && stored[gen.id].software === "2.14.1 Console OS");
    const back = ctx.csvRowsToItems(ctx.parseCSV(t2)).items.find(i => i.internalAssetNo === "CL5 #3");
    check("v6 export re-imported: '- spare port | 10.0.0.9 Stage' and '-beta build' read back as stored", back.ips === "- spare port\n10.0.0.9 Stage" && back.software === "-beta build");

    // ---------------------------------------------------------------- Software changed in the file: dates
    const swHead = ["Internal Asset No.", "Type", "Category", "Brand", "Model", "Description", "Serial No.", "Asset No.", "Item Space", "Item Location", "Condition", "Year of Purchase", "Software Version"];
    const swRow = (n, sw) => [`CL5 #${n}`, "Detailed", "Consoles", "Yamaha", "CL5", "Mixer", `YS${n}`, `A${n}`, "Store", "Bay 1", "Available", "2021", sw];
    const at1 = stored[c1.id].softwareAt, ipAt1 = stored[c1.id].ipsAt;
    r = await runImport(csv([swHead, swRow(1, "V2.15 Console OS | V1.2 Dante"), swRow(2, "")]));
    const op2 = invOps();
    check("software: a changed Software cell updates software and stamps softwareAt, nothing else",
        op2.length === 1 && op2[0].id === c1.id && op2[0].data.software === "V2.15 Console OS\nV1.2 Dante" && op2[0].data.softwareAt && op2[0].data.softwareAt !== at1
        && JSON.stringify(Object.keys(op2[0].data).sort()) === JSON.stringify(["software", "softwareAt", "updatedAt", "updatedBy"]));
    check("software: the IP date is left alone when IPs aren't in the file", stored[c1.id].ipsAt === ipAt1 && stored[c1.id].ips === extra.ips);
    check("software: an unchanged Software cell ('-' stored, blank in the file) is not saved, its date untouched", !op2.some(o => o.id === byNo("CL5 #2").id));

    // new rows: the dates are set the way the Sheet import and the asset form set them
    r = await runImport(csv([[...swHead, "IP addresses"], [...swRow(50, "V1 Amp"), "10.1.1.1 Amp"], [...swRow(51, ""), ""]]));
    const n50 = invOps().find(o => o.data.internalAssetNo === "CL5 #50"), n51 = invOps().find(o => o.data.internalAssetNo === "CL5 #51");
    check("new rows: Software / IPs in the file get their dates (as the Sheet import and the asset form do)", n50 && n50.op === "set" && !!n50.data.softwareAt && !!n50.data.ipsAt);
    check("new rows: no Software / IPs, no dates", n51 && n51.op === "set" && !("softwareAt" in n51.data) && !("ipsAt" in n51.data));

    // ---------------------------------------------------------------- headerless files (15, 17, 19 columns)
    const FIELDS19 = ["kind", "category", "brand", "model", "description", "code", "serialNo", "assetNo", "internalAssetNo", "qty", "itemSpace", "itemLocation", "condition", "yearOfPurchase", "remarks", "designation", "drawer", "software", "ips"];
    const raw = (a, n) => FIELDS19.slice(0, n).map(k => k === "kind" ? "Detailed" : k === "qty" ? "1" : k === "software" ? C.swToCsv(a.software) : k === "ips" ? C.ipsToCsv(a.ips) : C.dv(a[k]));
    for (const n of [15, 17, 19]) {
        const c = byNo("CL5 #1");
        const rows = [raw(byNo("CL5 #2"), n), raw(c, n)];           // the first line of a headerless file is taken as its header (unchanged behaviour)
        const res = ctx.csvRowsToItems(rows);
        check(`headerless ${n} columns: read with the built-in column order`, res.items.length === 1 && res.items[0].internalAssetNo === "CL5 #1");
        check(`headerless ${n} columns: only the ${n} columns the rows have count as the file's columns`, res.cols && res.cols.size === n && !res.cols.has(FIELDS19[n]));
        r = await runImport(rows.map(x => csv([x])).join("\n"));
        check(`headerless ${n} columns: re-import keeps Designation, Drawer, Software and IPs`, invOps().length === 0
            && ["designation", "drawer", "software", "ips", "softwareAt", "ipsAt"].every(k => stored[c.id][k] === c[k]) && stored[c.id].designation === "FOH 1");
    }

    // ---------------------------------------------------------------- M11: the formula guard
    const risky = { id: "risky", kind: "detailed", category: "Guard", brand: "@Brand", model: '=HYPERLINK("x")', description: "+65 6123 4567", code: "-1+2", serialNo: "-123",
        assetNo: "-", internalAssetNo: "Guard #1", itemSpace: "\tTabbed", itemLocation: "Rack 1", condition: "Available", yearOfPurchase: "2024", remarks: "plain - text",
        designation: "'=already quoted", drawer: "-5", software: "V1 =calc", ips: "-" };
    const gt = await exportText([risky]);
    check("M11: cells starting with = + - @ or a tab are exported with a leading '", gt.includes('"\'=HYPERLINK(""x"")"') && gt.includes('"\'@Brand"') && gt.includes('"\'+65 6123 4567"')
        && gt.includes('"\'-1+2"') && gt.includes('"\'\tTabbed"') && gt.includes('"\'\'=already quoted"'));
    check("M11: plain numbers such as -123 and -5, and ordinary text, are exported as they are", gt.includes('"-123"') && gt.includes('"-5"') && gt.includes('"plain - text"') && gt.includes('"V1 =calc"'));
    const gb = ctx.csvRowsToItems(ctx.parseCSV(gt)).items[0];
    const gk = ["brand", "model", "description", "code", "serialNo", "itemSpace", "itemLocation", "yearOfPurchase", "remarks", "designation", "drawer", "software"];
    check("M11: the guarded export reads back exactly as stored", gk.every(k => gb[k] === risky[k]));
    check("M11: a lone '-' is never guarded, and comes back the same", C.csvGuard("-") === "-" && C.csvUnguard("-") === "-" && C.csvUnguard(C.csvGuard("-5")) === "-5");
    // an export from before the guard (v6.2): cells as they were, unquoted
    const oldExport = csv([["Brand", "Model", "Serial No.", "Remarks", "Designation", "Drawer"], ["@Brand", "=SUM(1)", "-123", "-", "'quoted", "-5"]]);
    const ob = ctx.csvRowsToItems(ctx.parseCSV(oldExport)).items[0];
    check("M11: a file exported before the guard imports the same as it did", ob.brand === "@Brand" && ob.model === "=SUM(1)" && ob.serialNo === "-123" && ob.remarks === "-" && ob.designation === "'quoted" && ob.drawer === "-5");
    check("M11: the import ids of an unguarded old export don't change", ctx.importRowId(ob, 0) === ctx.importRowId({ ...ob }, 0)
        && ctx.importRowId(ctx.csvRowsToItems(ctx.parseCSV(gt)).items[0], 0) === ctx.importRowId(ctx.csvRowsToItems([["Brand", "Model", "Description", "Code", "Serial No.", "Asset No.", "Internal Asset No.", "Item Space", "Item Location", "Condition", "Year of Purchase", "Remarks", "Type", "Category"],
            [risky.brand, risky.model, risky.description, risky.code, risky.serialNo, "", risky.internalAssetNo, risky.itemSpace, risky.itemLocation, "Available", "2024", risky.remarks, "Detailed", "Guard"]]).items[0], 0));

    // ---------------------------------------------------------------- H6: look-alikes
    reset(Object.entries(before).map(([id, d]) => ({ id, ...d })));
    const edited = OLD_ROWS.slice(0, 2).map(x => ({ ...x, "Item Location": "Bay 2" }));   // an export edited by hand: new content, same serials
    r = await runImport(oldFile(edited), { answers: [false] });
    check("H6: new rows with the serial no of an asset already here are named before anything is saved", /look like assets already here/.test(r.msg) && /2 new rows/.test(r.msg) && /same serial no \(YS1\)/.test(r.msg));
    check("H6: ...and Cancel saves nothing", written.length === 0);
    r = await runImport(oldFile([{ ...oldRow(60), "Serial No.": "", "Asset No.": "", "Internal Asset No.": "CL5 #2" }]), { answers: [false] });
    check("H6: an internal no that matches is named too", /same internal no \(CL5 #2\)/.test(r.msg) && written.length === 0);
    r = await runImport(oldFile([oldRow(61)]));
    check("H6: a new row with nothing in common just goes in", dialogs.length === 0 && invOps().length === 1 && invOps()[0].op === "set");

    // ---------------------------------------------------------------- B9: Replace all with open paperwork
    reset(Object.entries(before).map(([id, d]) => ({ id, ...d })).concat([{ id: "other", kind: "detailed", category: "Mics", brand: "Shure", model: "SM58", internalAssetNo: "SM58 #1", condition: "On Loan" }]));
    set("loans", [{ id: "L1", status: "approved", borrowerName: "Ann", assigned: [{ assetId: "other" }] }]);
    r = await runImport(oldFile(OLD_ROWS), { replace: true });
    check("B9: Replace all is refused while an asset it would remove is on an open loan, and says where to close it", /Nothing was imported/.test(r.err) && /SM58 #1/.test(r.err) && /Equipment Loans/.test(r.err));
    check("B9: ...nothing at all is saved", written.length === 0 && !!stored.other);
    set("loans", []); set("tickets", [{ id: "T1", stage: "request", assetId: "other" }]);
    r = await runImport(oldFile(OLD_ROWS), { replace: true });
    check("B9: ...an open repair ticket stops it too", /Nothing was imported/.test(r.err) && /Maintenance/.test(r.err) && written.length === 0);
    set("tickets", []); set("discrepancies", [{ id: "D1", status: "pending", assetId: "other" }]);
    r = await runImport(oldFile(OLD_ROWS), { replace: true });
    check("B9: ...and a check report waiting for review", /Nothing was imported/.test(r.err) && /Inventory Check/.test(r.err) && written.length === 0);
    set("discrepancies", []);
    r = await runImport(oldFile(OLD_ROWS), { replace: true });
    check("B9: with the paperwork closed Replace all goes ahead: removes the rest, keeps the file's assets as they are",
        !stored.other && invOps().filter(o => o.op === "delete").length === 1 && invOps().filter(o => o.op !== "delete").length === 0 && /Removed: 1/.test(r.msg) && stored[c1.id].rackPos === 3);

    // ---------------------------------------------------------------- a condition with an open ticket or loan is left alone
    reset(Object.entries(before).map(([id, d]) => ({ id, ...d })));
    stored[c1.id] = { ...stored[c1.id], condition: "Faulty", faultStatus: "pending", condBefore: "Available" };
    stored[byNo("CL5 #2").id].condition = "Deployed";
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
    set("tickets", [{ id: "T2", stage: "request", assetId: c1.id }]);
    r = await runImport(oldFile(OLD_ROWS));
    check("B4: a condition is left alone while the asset has an open ticket (fault flag stays)", stored[c1.id].condition === "Faulty" && stored[c1.id].faultStatus === "pending" && !invOps().some(o => o.id === c1.id));
    check("B4: ...the person is told", /1 condition left as they are/.test(r.msg));
    check("B4: ...without a ticket the file's condition goes back", stored[byNo("CL5 #2").id].condition === "Available");
    // someone who only sees their own tickets: the asset's own fault flag stands for a ticket they can't see
    set("tickets", []);
    as(coAdmin({ perm: { ...permAll(true), maintenance: { view: true, submit: true } } }));
    r = await runImport(oldFile(OLD_ROWS));
    check("B4: a fault flag from a ticket this person can't see keeps the condition too", stored[c1.id].condition === "Faulty" && !invOps().some(o => o.id === c1.id));

    // ---------------------------------------------------------------- non-Admins change only columns they may edit
    reset(Object.entries(before).map(([id, d]) => ({ id, ...d })));
    stored[c1.id].itemLocation = "Bay 9"; stored[c1.id].remarks = "Scratched";
    set("inventory", Object.entries(stored).map(([id, d]) => ({ id, ...d })));
    as(coAdmin({ editCols: C.ALL_FIELD_KEYS.filter(k => k !== "itemLocation") }));
    r = await runImport(oldFile(OLD_ROWS));
    const op3 = invOps();
    check("non-Admin: a column they can't edit is left as it is, the one they can is changed",
        stored[c1.id].itemLocation === "Bay 9" && op3.length === 1 && op3[0].op === "update" && JSON.stringify(Object.keys(op3[0].data).sort()) === JSON.stringify(["remarks", "updatedAt", "updatedBy"]));
    check("non-Admin: ...and is told", /1 value in columns you can't edit left as they are/.test(r.msg));
    check("non-Admin: a repeat import is a small update, never a whole-record save over an asset", invOps().every(o => o.op !== "set" || !before[o.id]));

    // ---------------------------------------------------------------- H2: wait for stock
    reset(Object.entries(before).map(([id, d]) => ({ id, ...d })));
    set("invLoaded", false); set("inventory", []);                              // what a page still loading holds
    r = await runImport(oldFile(OLD_ROWS));
    check("H2: an import while stock is still loading is refused with a plain message, nothing saved", /still loading/.test(r.err) && written.length === 0);
    set("invLoaded", true); set("invError", true);
    r = await runImport(oldFile(OLD_ROWS));
    check("H2: ...and while the stock list failed to load", /couldn't be loaded/.test(r.err) && written.length === 0);
    toasts = []; el("import-modal").classList.add("hidden");
    ctx.openImportModal(); ctx.exportDataCSV(); ctx.openSheetImport("detailed");
    check("H2: Import from device, Export and the Sheet imports all wait (stock failed)", el("import-modal").classList.contains("hidden") && toasts.filter(t => /couldn't be loaded/.test(t)).length === 3);
    set("invError", false); set("invLoaded", false); toasts = [];
    ctx.openImportModal(); ctx.exportDataCSV(); ctx.openSheetImport("general");
    check("H2: ...and while it is loading", el("import-modal").classList.contains("hidden") && toasts.filter(t => /still loading/.test(t)).length === 3);
    // the Sheet import's own buttons (Check the Sheet, Add) look at the stock list too
    let calls = 0;
    run("globalThis.__si = si");
    ctx.siDemoCall = () => { calls++; return { ok: true, headers: ["Brand", "Model"], rows: [{ n: 2, c: ["Shure", "SM58"], sig: "x" }], truncated: false }; };
    Object.assign(ctx.__si, { kind: "detailed", busy: false, plan: null, gen: 1 });
    await ctx.siCheck();
    check("H2: Check the Sheet while stock is loading reads nothing and says why", calls === 0 && /still loading/.test(ctx.__si.err));
    Object.assign(ctx.__si, { busy: false, plan: { add: [{ id: "imp-x", item: { kind: "detailed", brand: "Shure", model: "SM58" }, r: { n: 2 }, warn: [] }], there: [], problems: [], notes: [] } });
    written = [];
    await ctx.siAdd();
    check("H2: Add from the Sheet while stock is loading saves nothing", written.length === 0 && /still loading/.test(ctx.__si.err));
    set("invLoaded", true);
    calls = 0; await ctx.siCheck();
    check("H2: once stock is in, Check the Sheet works as before", calls === 1 && ctx.__si.step === "preview");

    // people limited to some categories hold only those assets: rows in other categories can't be matched
    reset(Object.entries(before).map(([id, d]) => ({ id, ...d })));
    as(coAdmin({ viewCats: ["Consoles"], editCats: [] }));
    set("inventory", get("inventory").filter(a => a.category === "Consoles"));
    r = await runImport(oldFile(OLD_ROWS));
    check("limited to some categories: rows in a category they can't see are refused, nothing saved", /can't see/.test(r.err) && /Cables/.test(r.err) && written.length === 0);
    r = await runImport(oldFile(OLD_ROWS.slice(0, 3)));
    check("limited to some categories: rows in their own categories import as usual", !r.err && invOps().length === 0 && /Unchanged: 3/.test(r.msg));
    run("globalThis.__plan = siBuildPlan('general', ['Category', 'Brand', 'Model', 'Qty'], [{ n: 2, c: ['Cables', 'Generic', 'XLR 9m', '5'] }, { n: 3, c: ['Consoles', 'Generic', 'Desk lamp', '2'] }], false)");
    check("limited to some categories: the Sheet import skips rows in categories they can't see", ctx.__plan.add.length === 1 && ctx.__plan.problems.length === 1 && /can't see/.test(ctx.__plan.notes[0].text));

    console.log(`\n${pass}/${pass + fail} csv import checks passed`);
    if (fail) process.exit(1);
})().catch(e => { console.error(e); console.log(`\n${pass}/${pass + fail + 1} csv import checks passed`); process.exit(1); });
