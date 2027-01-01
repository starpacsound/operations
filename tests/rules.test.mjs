// Firestore security-rules tests (v5.1). Runs against the local emulator:
//   npm run test:rules
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc as setRaw, updateDoc as updateRaw, deleteDoc, collection, getDocs, query, where, orderBy, limit, writeBatch as batchRaw, serverTimestamp } from "firebase/firestore";
import firebase from "firebase/compat/app";
import "firebase/compat/firestore";

// v7.3.4: the app puts the database's own time on every booking and a month on every gear list. So do the saves of these checks, unless a check
// says otherwise itself (chg / month in the data; undefined = leave it out).
const dress = (ref, d, whole) => {
    const col = ref.path.split("/")[0], out = { ...d };
    if (col === "bookings" && !("chg" in d)) out.chg = serverTimestamp();
    if (col === "shows" && whole && !("month" in d)) out.month = d.jobId ? String(d.showDate || "2026-11-10").slice(0, 7) : "";
    Object.keys(out).forEach(k => { if (out[k] === undefined) delete out[k]; });
    return out;
};
const setDoc = (ref, d, o) => o ? setRaw(ref, dress(ref, d, false), o) : setRaw(ref, dress(ref, d, true));
const updateDoc = (ref, d, ...more) => typeof d === "string" ? updateRaw(ref, d, ...more) : updateRaw(ref, dress(ref, d, false));
const writeBatch = db => { const b = batchRaw(db), me = { set: (r, d, o) => (o ? b.set(r, dress(r, d, false), o) : b.set(r, dress(r, d, true)), me), update: (r, d, ...m) => (typeof d === "string" ? b.update(r, d, ...m) : b.update(r, dress(r, d, false)), me), delete: r => (b.delete(r), me), commit: () => b.commit() }; return me; };

const env = await initializeTestEnvironment({
    projectId: "demo-showbase",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") }
});

const ROW = ["internalAssetNo", "qty", "assetNo", "serialNo", "code", "itemSpace", "itemLocation", "condition", "yearOfPurchase", "remarks", "software", "ips"];
const ALL = ["category", "brand", "model", "description", ...ROW];
const MODS = {
    catalogue: ["view", "addDetailed", "addGeneral", "import", "export", "delete"], rack: ["view"],
    check: ["view", "report", "rounds", "review", "history", "deleteHistory"],
    maintenance: ["view", "submit", "viewAll", "viewWork", "verify", "repair"],
    loans: ["view", "request", "viewAll", "manage", "catalogue"], shows: ["view", "signOut", "viewAll"], avail: ["view", "edit", "viewAll", "book"], events: ["view", "viewAll"], logs: ["view", "pdf"], net: ["view", "manage"]
};
const permAll = v => Object.fromEntries(Object.entries(MODS).map(([m, fs]) => [m, Object.fromEntries(fs.map(f => [f, v]))]));
const permWith = (base, o) => { const p = JSON.parse(JSON.stringify(base)); Object.entries(o).forEach(([m, fs]) => Object.assign(p[m], fs)); return p; };
const CO = permWith(permAll(true), { catalogue: { delete: false } });
const MEM = permWith(permAll(false), { catalogue: { view: true }, rack: { view: true }, check: { view: true, report: true },
    maintenance: { view: true, submit: true }, loans: { view: true, request: true }, shows: { view: true, signOut: true }, avail: { view: true, edit: true }, events: { view: true } });
const prof = (email, role, extra = {}) => ({
    email, displayName: "", role, status: "active", isPrimary: false, perm: role === "Member" ? MEM : CO,
    viewCols: ROW, editCols: role === "Member" ? [] : ALL, viewCats: [], editCats: [], ...extra
});

await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put("users/primary", prof("primary@x.com", "Admin", { isPrimary: true }));
    await put("users/admin2", prof("admin2@x.com", "Admin"));
    await put("users/co", prof("co@x.com", "Co-Admin"));
    await put("users/co2", prof("co2@x.com", "Co-Admin", { perm: permWith(CO, { net: { manage: false } }) }));
    await put("users/coRO", prof("coro@x.com", "Co-Admin", { editCols: [] }));
    await put("users/verifier", prof("ver@x.com", "Member", { perm: permWith(MEM, { maintenance: { viewAll: true, verify: true } }) }));
    await put("users/repairer", prof("rep@x.com", "Member", { perm: permWith(MEM, { maintenance: { viewWork: true, repair: true } }) }));
    await put("users/lender", prof("lend@x.com", "Member", { editCols: ["condition"], perm: permWith(MEM, { loans: { catalogue: true } }) }));
    await put("users/bulk", prof("bulk@x.com", "Member", { perm: permWith(MEM, { catalogue: { addGeneral: true } }) }));
    await put("users/mem", prof("mem@x.com", "Member", { displayName: "M", casualId: "C1" }));
    await put("users/mem2", prof("mem2@x.com", "Member"));
    await put("users/memAll", prof("memall@x.com", "Member", { perm: permWith(MEM, { shows: { viewAll: true } }) }));
    await put("users/avAll", prof("avall@x.com", "Member", { perm: permWith(MEM, { avail: { view: true, edit: true, viewAll: true } }) }));
    await put("users/evAll", prof("evall@x.com", "Member", { perm: permWith(MEM, { events: { view: true, viewAll: true } }) }));
    await put("users/condMem", prof("cond@x.com", "Member", { editCols: ["condition"] }));
    await put("users/crew", prof("crew@x.com", "Member", {
        viewCols: ["internalAssetNo", "itemLocation"], editCols: ["itemSpace", "itemLocation", "remarks"],
        viewCats: ["Wired Mics", "Wireless Mics"], editCats: ["Wired Mics"],
        perm: permWith(MEM, { loans: { view: false, request: false }, check: { view: false, report: false } })
    }));
    await put("users/v3", { email: "v3@x.com", role: "Co-Admin", status: "active", tabs: { logs: true }, can: { manageMaintenance: true }, viewCols: ROW, editCols: [], viewCats: [], editCats: [] });
    await put("users/pend", { ...prof("pend@x.com", "Member"), status: "pending" });
    await put("users/tmp", prof("tmp@x.com", "Member", { mustChangePassword: true }));
    await put("users/tmp2", prof("tmp2@x.com", "Member"));
    // v5.4 Admin tools handed to Co-Admins
    await put("users/coNoArr", prof("conoarr@x.com", "Co-Admin", { editCols: [], perm: permWith(CO, { rack: { arrange: false } }) }));
    await put("users/coCond", prof("cocond@x.com", "Co-Admin", { perm: { ...CO, admin: { conditions: true, resetPw: false } } }));
    await put("users/coPw", prof("copw@x.com", "Co-Admin", { perm: { ...CO, avail: { view: true, edit: true, viewAll: false, book: false }, admin: { conditions: false, resetPw: true } } }));
    await put("users/coAlert", prof("coalert@x.com", "Co-Admin", { perm: { ...CO, avail: { ...CO.avail, softAlert: true } } }));   // v7.0
    await put("users/memTool", prof("memtool@x.com", "Member", { perm: { ...MEM, admin: { conditions: true, resetPw: true } } }));
    await put("users/mem3", prof("mem3@x.com", "Member"));
    await put("settings/app", { appName: "Showbase", logo: "" });
    await put("settings/venues", { list: ["LT1", "The Arc"] });
    await put("crewRoles/all", { roles: { mem: ["SE", "ST"] }, updatedAt: "2026-10-01T00:00:00Z", updatedBy: "x" });
    await put("reminders/R1", { month: "2026-11", uids: ["mem"], byUid: "co", byName: "C", at: "now" });
    await put("reminders/R2", { month: "2026-11", uids: ["mem2"], byUid: "co", byName: "C", at: "now" });
    await put("jobs/J1", { kind: "show", date: "2026-11-05", month: "2026-11", title: "ABC", start: "14:00", end: "17:00", venue: "LT1", manpower: [],
        crew: [{ uid: "mem", name: "M", role: "ST" }, { uid: "co", name: "C", role: "SE" }], crewUids: ["mem", "co"] });
    await put("avail/mem_2026-11", { uid: "mem", month: "2026-11", name: "M", casualId: "C1", roles: ["SE"], avail: ["03", "04", "05"], soft: ["04"], conf: ["05"], withdrawn: [] });
    await put("inventory/wired1", { category: "Wired Mics", model: "SM58", serialNo: "S1", itemLocation: "Cab 2", condition: "Available", yearOfPurchase: "2024" });
    await put("inventory/wl1", { category: "Wireless Mics", model: "EW-DX", serialNo: "W1", itemLocation: "Shelf", condition: "Available" });
    await put("inventory/spk1", { category: "Speakers", model: "UPQ", serialNo: "M1", itemLocation: "Bay A", condition: "Available" });
    await put("maintenance/t1", { stage: "request", assetId: "spk1", requestedByUid: "mem" });
    await put("maintenance/t2", { stage: "confirmed", assetId: "wl1", requestedByUid: "mem2" });
    await put("loans/L1", { status: "requested", requestedByUid: "mem", assigned: [] });
    await put("loans/L2", { status: "approved", requestedByUid: "mem", assigned: [{ assetId: "wl1" }] });
    await put("loans/L3", { status: "collected", requestedByUid: "mem", assigned: [], returnDate: "", returnTbc: true, history: [] });
    await put("shows/S1", { status: "out", createdByUid: "mem", items: [{ name: "SM58", qty: 2, accounted: false }] });
    // v5.3 job-linked sign-outs
    const job = (crewUids) => ({ kind: "show", date: "2026-11-06", month: "2026-11", title: "J", start: "14:00", end: "17:00", venue: "LT1", manpower: [], crew: crewUids.map(u => ({ uid: u, name: u, role: "ST" })), crewUids });
    await put("jobs/J3", job(["mem"]));
    await put("jobs/J4", job(["mem", "mem2"]));
    await put("jobs/J5", job(["mem"]));
    const jshow = (jobId, crewUids, by) => ({ title: "J", titleLower: "j", showDate: "2026-11-06", venue: "LT1", jobId, crewUids, createdByUid: by, status: "out",
        items: [{ name: "SM58", qty: 2, accounted: false }, { name: "XLR", qty: 4, accounted: false }], missingCount: 0, history: [] });
    await put("shows/job_J4", jshow("J4", ["mem", "mem2"], "mem"));
    await put("shows/job_J5", jshow("J5", [], "co"));
    await put("audits/R1", { status: "open", venue: "Mic Store", name: "Oct" });
    await put("audits/R0", { status: "closed", venue: "Warehouse", name: "Sep", summary: { total: 3, checked: 2 } });
    await put("discrepancies/d1", { status: "pending", byUid: "mem", assetId: "spk1", proposed: { itemLocation: "Bay B" } });
    await put("logs/l1", { action: "x", byUid: "primary", at: "2026-01-01" });
});

const as = (id, email, verifiedEmail = true) => env.authenticatedContext(id, { email: email || `${id}@x.com`, email_verified: verifiedEmail }).firestore();
const anon = env.unauthenticatedContext().firestore();
const results = [];
async function t(name, p) {
    try { await p; results.push([name, true]); console.log("PASS", name); }
    catch (e) { results.push([name, false]); console.log("FAIL", name, "-", String(e.message).split("\n")[0]); }
}
const nowT = (min = 0) => new Date(Date.now() + min * 60000).toISOString();
const mem = as("mem"), mem2 = as("mem2"), co = as("co"), coRO = as("coRO");

// ---------- branding / sign-up ----------
await t("v7.3.2: anyone can read the sign-in screen's name and logo", assertSucceeds(getDoc(doc(anon, "settings/brand"))));
await t("v7.3.2: ...but not the settings with the Sheet and script addresses", assertFails(getDoc(doc(anon, "settings/app"))));
await t("v7.3.2: ...nor someone still waiting for approval", assertFails(getDoc(doc(as("pend"), "settings/app"))));
await t("v7.3.2: approved people read them", assertSucceeds(getDoc(doc(mem, "settings/app"))));
await t("v7.3.2: a member can't change the sign-in screen", assertFails(setDoc(doc(mem, "settings/brand"), { appName: "X" })));
await t("v7.3.2: an Admin can, and only the public boxes", assertSucceeds(setDoc(doc(as("primary"), "settings/brand"), { appName: "X", idleMinutes: 15 })));
await t("v7.3.2: ...a sign-out time that isn't a number, or a picture that is too big, is refused", assertFails(setDoc(doc(as("primary"), "settings/brand"), { appName: "X", idleMinutes: "x" })).then(() => assertFails(setDoc(doc(as("primary"), "settings/brand"), { appName: "X", logo: "x".repeat(400001) }))));
await t("v7.3.2: ...nothing private slips in", assertFails(setDoc(doc(as("primary"), "settings/brand"), { appName: "X", showsSheetId: "abc" })));
await t("member can't change branding", assertFails(setDoc(doc(mem, "settings/app"), { appName: "Hacked" })));
await t("admin edits role templates", assertSucceeds(setDoc(doc(as("admin2"), "settings/roles"), { Member: { perm: { logs: { view: true } } } }, { merge: true })));
const pendingProfile = email => ({ email, displayName: "N", casualId: "C12345", role: "Member", status: "pending", isPrimary: false,
    perm: {}, viewCols: [], editCols: [], viewCats: [], editCats: [], createdAt: "now", updatedAt: "now" });
await t("self sign-up as pending Member", assertSucceeds(setDoc(doc(as("newbie", "newbie@x.com"), "users/newbie"), pendingProfile("newbie@x.com"))));
await t("full-time staff sign up with no Casual ID", assertSucceeds(setDoc(doc(as("ft", "ft@x.com"), "users/ft"), { ...pendingProfile("ft@x.com"), casualId: "" })));
for (const [k, v] of [["createdAt", "x".repeat(700000)], ["updatedAt", "x".repeat(41)], ["viewCats", ["x".repeat(700000)]], ["editCats", ["a"]]]) await t(`v7.3.4: a sign-up can't carry anything big or extra (${k})`, assertFails(setDoc(doc(as("evil", "evil@x.com"), "users/evil"), { ...pendingProfile("evil@x.com"), [k]: v })));
await t("self sign-up can't grant itself features", assertFails(setDoc(doc(as("evil", "evil@x.com"), "users/evil"), { ...pendingProfile("evil@x.com"), perm: { loans: { manage: true } } })));
await t("can't sign up on the reserved username domain", assertFails(setDoc(doc(as("fake", "fake@showbase.local"), "users/fake"), pendingProfile("fake@showbase.local"))));
await t("sign-up rejects a malformed Casual ID", assertFails(setDoc(doc(as("bad", "bad@x.com"), "users/bad"), { ...pendingProfile("bad@x.com"), casualId: "c 1<script>" })));
await t("member can't change own Casual ID", assertFails(updateDoc(doc(mem, "users/mem"), { casualId: "C99999" })));
await t("temp-password account can't read inventory", assertFails(getDocs(collection(as("tmp"), "inventory"))));
await t("temp-password account can't write logs", assertFails(setDoc(doc(as("tmp"), "logs/tmp1"), { action: "x", byUid: "tmp" })));
await t("temp-password account can't re-set the flag to true", assertFails(updateDoc(doc(as("tmp"), "users/tmp"), { mustChangePassword: true, passwordChangedAt: "now" })));
await t("v7.3.2: a temp-password account can't clear its own flag (the backup script does, once the password is changed)", assertFails(updateDoc(doc(as("tmp"), "users/tmp"), { mustChangePassword: false, passwordChangedAt: "now" })));
await t("member can't flag someone else for reset", assertFails(updateDoc(doc(mem, "users/tmp2"), { mustChangePassword: true })));
await t("admin flags a user for reset", assertSucceeds(updateDoc(doc(as("primary"), "users/tmp2"), { mustChangePassword: true, tempPasswordSetAt: "now", tempPasswordSetBy: "primary@x.com" })));
await t("admin can't flag the primary admin", assertFails(updateDoc(doc(as("admin2"), "users/primary"), { mustChangePassword: true })));
await t("admin corrects a Casual ID", assertSucceeds(updateDoc(doc(as("primary"), "users/mem2"), { casualId: "C55555" })));
await t("self sign-up as Admin blocked", assertFails(setDoc(doc(as("evil", "evil@x.com"), "users/evil"), { ...pendingProfile("evil@x.com"), role: "Admin" })));
await t("sign-up works before the email is verified", assertSucceeds(setDoc(doc(as("newbie2", "newbie2@x.com", false), "users/newbie2"), pendingProfile("newbie2@x.com"))));
await t("approved but unverified account can't read data", assertFails(getDocs(collection(as("mem", "mem@x.com", false), "inventory"))));
await t("unverified user can't claim to be verified", assertFails(updateDoc(doc(as("pend", "pend@x.com", false), "users/pend"), { emailVerified: true, emailVerifiedAt: "now" })));
await t("verified user records verification on their profile", assertSucceeds(updateDoc(doc(as("pend"), "users/pend"), { emailVerified: true, emailVerifiedAt: "now" })));
await t("pending user can't read inventory", assertFails(getDocs(collection(as("pend"), "inventory"))));
await t("member can't grant themselves features", assertFails(updateDoc(doc(mem, "users/mem"), { "perm.loans.manage": true })));
await t("v3 profile without perm map has no v4 features", assertFails(getDocs(collection(as("v3"), "logs"))));

// ---------- catalogue ----------
await t("member can't edit inventory", assertFails(updateDoc(doc(mem, "inventory/wired1"), { itemLocation: "X" })));
await t("member can't add a detailed asset", assertFails(setDoc(doc(mem, "inventory/new"), { kind: "detailed", category: "Cables", model: "X" })));
await t("general-only user adds a general asset", assertSucceeds(setDoc(doc(as("bulk"), "inventory/g1"), { kind: "general", category: "Cables", model: "XLR 3m", qty: 20 })));
await t("general-only user can't add a detailed asset", assertFails(setDoc(doc(as("bulk"), "inventory/d1"), { kind: "detailed", category: "Cables", model: "X" })));
await t("co-admin edits Year of Purchase", assertSucceeds(updateDoc(doc(co, "inventory/wired1"), { yearOfPurchase: "2025" })));
await t("condition-only member can't edit Year of Purchase", assertFails(updateDoc(doc(as("condMem"), "inventory/wired1"), { yearOfPurchase: "2020" })));
await t("condition-only member edits condition", assertSucceeds(updateDoc(doc(as("condMem"), "inventory/wired1"), { condition: "Deployed" })));
await t("co-admin can't delete assets", assertFails(deleteDoc(doc(co, "inventory/spk1"))));

// ---------- maintenance: submit vs view vs verify vs repair ----------
await t("member submits a request", assertSucceeds(setDoc(doc(mem, "maintenance/m1"), { stage: "request", assetId: "spk1", requestedByUid: "mem" })));
await t("member sees own tickets", assertSucceeds(getDocs(query(collection(mem, "maintenance"), where("requestedByUid", "==", "mem")))));
await t("member can't list everyone's requests", assertFails(getDocs(collection(mem, "maintenance"))));
await t("member can't read someone else's ticket", assertFails(getDoc(doc(mem, "maintenance/t2"))));
await t("member can't file straight to confirmed", assertFails(setDoc(doc(mem, "maintenance/m2"), { stage: "confirmed", requestedByUid: "mem" })));
await t("verifier lists all requests", assertSucceeds(getDocs(query(collection(as("verifier"), "maintenance"), where("stage", "in", ["request", "confirmed", "repairing"])))));
await t("repairer can't verify a request", assertFails(updateDoc(doc(as("repairer"), "maintenance/t1"), { stage: "confirmed" })));
await t("verifier verifies a request", assertSucceeds(updateDoc(doc(as("verifier"), "maintenance/t1"), { stage: "confirmed" })));
await t("verifier can't send to repair", assertFails(updateDoc(doc(as("verifier"), "maintenance/t2"), { stage: "repairing" })));
await t("repairer sends to repair", assertSucceeds(updateDoc(doc(as("repairer"), "maintenance/t2"), { stage: "repairing", vendor: "A" })));

// ---------- workflow path ----------
await t("read-only co-admin can't edit inventory directly", assertFails(updateDoc(doc(coRO, "inventory/spk1"), { condition: "Faulty" })));
{
    const b = writeBatch(coRO);
    b.set(doc(coRO, "maintenance/t9"), { stage: "confirmed", assetId: "spk1", requestedByUid: "coRO" });
    b.update(doc(coRO, "inventory/spk1"), { condition: "Faulty", itemLocation: "Faulty bin", wfCol: "maintenance", wfRef: "t9", wfStep: "confirmed:1" });
    await t("…but can move it as part of a maintenance ticket", assertSucceeds(b.commit()));
}
await t("workflow path can't change other fields", assertFails(updateDoc(doc(coRO, "inventory/spk1"), { model: "HACK", wfCol: "maintenance", wfRef: "t9", wfStep: "x:2" })));
await t("workflow path needs a real document", assertFails(updateDoc(doc(coRO, "inventory/spk1"), { condition: "Sold", wfCol: "maintenance", wfRef: "nope", wfStep: "x:3" })));
await t("member can't use the workflow path", assertFails(updateDoc(doc(mem, "inventory/spk1"), { condition: "Sold", wfCol: "maintenance", wfRef: "t1", wfStep: "x:5" })));
// v5.10: a fault report marks the asset Faulty (awaiting confirmation) at once.
{
    await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "inventory/spk1"), { condition: "Available" }));
    const b = writeBatch(mem);
    b.set(doc(mem, "maintenance/fm1"), { stage: "request", assetId: "spk1", requestedByUid: "mem" });
    b.update(doc(mem, "inventory/spk1"), { condition: "Faulty", faultStatus: "pending", condBefore: "Available", wfCol: "maintenance", wfRef: "fm1", wfStep: "request:1" });
    await t("fault report: member marks the asset Faulty together with their own report", assertSucceeds(b.commit()));
}
await t("fault report: only to Faulty", assertFails(updateDoc(doc(mem, "inventory/spk1"), { condition: "Sold", faultStatus: "pending", wfCol: "maintenance", wfRef: "fm1", wfStep: "request:2" })));
await t("fault report: nothing else changes with it", assertFails(updateDoc(doc(mem, "inventory/spk1"), { condition: "Faulty", faultStatus: "pending", model: "HACK", wfCol: "maintenance", wfRef: "fm1", wfStep: "request:3" })));
await t("fault report: must be the member's own report", assertFails(updateDoc(doc(mem, "inventory/spk1"), { condition: "Faulty", faultStatus: "pending", wfCol: "maintenance", wfRef: "t2", wfStep: "request:4" })));
await t("fault report: member can't mark it confirmed", assertFails(updateDoc(doc(mem, "inventory/spk1"), { condition: "Faulty", faultStatus: "confirmed", wfCol: "maintenance", wfRef: "fm1", wfStep: "request:5" })));
await t("fault report: another member can't use that report", assertFails(updateDoc(doc(as("mem2"), "inventory/spk1"), { condition: "Faulty", faultStatus: "pending", wfCol: "maintenance", wfRef: "fm1", wfStep: "request:6" })));
await t("fault report: a verifier puts the condition back on reject", assertSucceeds(updateDoc(doc(as("verifier"), "inventory/spk1"), { condition: "Available", faultStatus: "", condBefore: "", wfCol: "maintenance", wfRef: "fm1", wfStep: "rejected:7" })));

// v5.13: a fault report on a general asset names how many units are faulty.
{
    const b = writeBatch(mem);
    b.set(doc(mem, "maintenance/fq1"), { stage: "request", assetId: "g1", requestedByUid: "mem", faultQty: 2 });
    b.update(doc(mem, "inventory/g1"), { faultyQty: 2, faultPendingQty: 2, wfCol: "maintenance", wfRef: "fq1", wfStep: "request:1" });
    await t("unit fault report: member reports 2 faulty units of a general asset", assertSucceeds(b.commit()));
}
{
    const b = writeBatch(mem);
    b.set(doc(mem, "maintenance/fq2"), { stage: "request", assetId: "g1", requestedByUid: "mem", faultQty: 1 });
    b.update(doc(mem, "inventory/g1"), { faultyQty: 5, faultPendingQty: 5, wfCol: "maintenance", wfRef: "fq2", wfStep: "request:2" });
    await t("unit fault report: counts must go up by exactly the report's units", assertFails(b.commit()));
}
{
    const b = writeBatch(mem);
    b.set(doc(mem, "maintenance/fq3"), { stage: "request", assetId: "g1", requestedByUid: "mem", faultQty: 100 });
    b.update(doc(mem, "inventory/g1"), { faultyQty: 102, faultPendingQty: 102, wfCol: "maintenance", wfRef: "fq3", wfStep: "request:3" });
    await t("unit fault report: can't report more units than the asset holds", assertFails(b.commit()));
}
await t("unit fault report: needs the member's own report", assertFails(updateDoc(doc(mem, "inventory/g1"), { faultyQty: 3, faultPendingQty: 3, wfCol: "maintenance", wfRef: "t2", wfStep: "request:4" })));
await t("unit fault report: nothing else changes with it", assertFails(updateDoc(doc(mem, "inventory/g1"), { faultyQty: 4, faultPendingQty: 4, qty: 99, wfCol: "maintenance", wfRef: "fq1", wfStep: "request:5" })));
await t("unit fault report: a verifier confirms 1 of the 2 units", assertSucceeds(updateDoc(doc(as("verifier"), "inventory/g1"), { faultyQty: 1, faultPendingQty: 0, wfCol: "maintenance", wfRef: "fq1", wfStep: "confirmed:6" })));

// ================= v7.3: the 47 controls. A tick a profile doesn't have reads as its default; the database holds each one.
{
    const TPL = { perm: { catalogue: { view: true }, avail: { view: true, edit: true }, loans: { view: true, request: true }, shows: { view: true, signOut: true } }, permV: 2, viewCols: ["qty"], editCols: [], viewCats: [], editCats: [] };
    const CO = { catalogue: { view: true }, avail: { view: true, edit: true, viewAll: true, book: true }, loans: { view: true, request: true, viewAll: true, manage: true }, shows: { view: true, signOut: true, viewAll: true }, maintenance: { view: true, verify: true, repair: true }, check: { view: true, rounds: true } };
    const mk = (id, role, perm, more) => ({ email: id + "@x.com", displayName: id, role, status: "active", emailVerified: true, perm, viewCols: [], editCols: [], viewCats: [], editCats: [], ...more });
    const plus = (mod, more) => ({ ...CO, [mod]: { ...(CO[mod] || {}), ...more } });
    const NOW = new Date().toISOString(), day = n => new Date(Date.now() + 8 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
    const seed = f => env.withSecurityRulesDisabled(c => f(c.firestore()));
    await seed(async db => {
        const put = (p, d) => setDoc(doc(db, p), d);
        await setDoc(doc(db, "settings/roles"), { Member: TPL }, { mergeFields: ["Member"] });
        await put("users/coPlain", mk("coPlain", "Co-Admin", CO));
        for (const k of ["approve", "names", "disable", "ticks", "brand", "colours", "idle", "crewRoles", "importSource", "venues", "mails"]) await put("users/co_" + k, mk("co_" + k, "Co-Admin", plus("admin", { [k]: true })));
        await put("users/co_publish", mk("co_publish", "Co-Admin", plus("avail", { publish: true })));
        await put("users/co_others", mk("co_others", "Co-Admin", plus("shows", { others: true })));
        for (const [k, m] of [["confirm", "avail"], ["jobs", "avail"], ["jobsDelete", "avail"], ["roles", "avail"], ["remind", "avail"], ["approve", "loans"], ["receive", "loans"], ["cancel", "loans"], ["send", "maintenance"], ["fix", "maintenance"], ["roundStart", "check"], ["roundFinish", "check"]]) await put("users/no_" + k, mk("no_" + k, "Co-Admin", plus(m, { [k]: false })));
        const M = TPL.perm;
        await put("users/m1", mk("m1", "Member", M)); await put("users/m2", mk("m2", "Member", M));
        await put("users/mTools", mk("mTools", "Member", { ...M, admin: Object.fromEntries(["approve", "names", "disable", "ticks", "brand", "venues", "mails", "importSource"].map(k => [k, true])), avail: { ...M.avail, publish: true, book: true } }, { permV: 2 }));
        await put("users/mOld", mk("mOld", "Member", { ...M, shows: { view: true, viewAll: true, others: true }, rack: { arrange: true }, net: { manage: true }, admin: { conditions: true }, avail: { softAlert: true } }));
        await put("users/mNew", mk("mNew", "Member", { ...M, shows: { view: true, viewAll: true, others: true }, rack: { arrange: true }, net: { manage: true }, admin: { conditions: true }, avail: { softAlert: true } }, { permV: 2 }));
        await put("users/mOff", mk("mOff", "Member", { ...M, avail: { view: true, edit: true, withdraw: false, push: false }, loans: { view: true, request: true, ownCancel: false, ownMove: false, ownDate: false }, shows: { view: true, signOut: true, shared: false, sharedIn: false, venue: false } }));
        await put("users/pend1", mk("pend1", "Member", {}, { status: "pending" })); await put("users/pend2", mk("pend2", "Member", {}, { status: "pending" })); await put("users/pend3", mk("pend3", "Member", {}, { status: "pending", emailVerified: false }));
        await put("users/off1", mk("off1", "Member", M, { status: "disabled" }));
        await put("users/ended", mk("ended", "Member", M, { accessUntil: day(-1) })); await put("users/lastDay", mk("lastDay", "Member", M, { accessUntil: day(0) }));
    });
    const U = (who, id, d) => updateDoc(doc(as(who), "users/" + id), { ...d, updatedAt: NOW }), S = (who, d) => updateDoc(doc(as(who), "settings/app"), { ...d, updatedBy: who + "@x.com", updatedAt: NOW });
    const okd = { status: "active", approvedBy: "x", approvedAt: NOW, ...TPL };
    // ---- 4: approve, as Members only, with the template
    await t("control 4: without the tick a Co-Admin can't approve", assertFails(U("coPlain", "pend1", okd)));
    await t("control 4: with it, not as Co-Admin", assertFails(U("co_approve", "pend1", { ...okd, role: "Co-Admin" })));
    await t("control 4: ...not as Admin", assertFails(U("co_approve", "pend1", { ...okd, role: "Admin" })));
    await t("control 4: ...not with other ticks than the Member template", assertFails(U("co_approve", "pend1", { ...okd, perm: { ...TPL.perm, avail: { view: true, edit: true, book: true } } })));
    await t("control 4: ...not before the email is verified", assertFails(U("co_approve", "pend3", okd)));
    await t("control 4: as a Member with the template it works", assertSucceeds(U("co_approve", "pend1", okd)));
    await t("control 4: ...and so does Reject", assertSucceeds(U("co_approve", "pend2", { status: "rejected" })));
    await t("control 4: an approver lists the waiting sign-ups", assertSucceeds(getDocs(query(collection(as("co_approve"), "users"), where("status", "==", "pending")))));
    await t("control 4: a plain Co-Admin doesn't", assertFails(getDocs(query(collection(as("coPlain"), "users"), where("status", "==", "pending")))));
    // ---- 5, 6, 7
    await t("control 5: names, without the tick", assertFails(U("coPlain", "m1", { displayName: "New" })));
    await t("control 5: with it a Member's name and Casual ID", assertSucceeds(U("co_names", "m1", { displayName: "New", casualId: "C1" })));
    await t("control 5: ...not a Co-Admin's", assertFails(U("co_names", "coPlain", { displayName: "New" })));
    await t("control 5: ...not their own", assertFails(U("co_names", "co_names", { displayName: "New" })));
    await t("control 5: ...and nothing else with it", assertFails(U("co_names", "m1", { displayName: "New", email: "ad@x.com" })));
    await t("control 6: disable, without the tick", assertFails(U("coPlain", "m2", { status: "disabled" })));
    await t("control 6: with it a Member", assertSucceeds(U("co_disable", "m2", { status: "disabled" })));
    await t("control 6: ...and back", assertSucceeds(U("co_disable", "m2", { status: "active" })));
    await t("control 6: ...not a Co-Admin", assertFails(U("co_disable", "coPlain", { status: "disabled" })));
    await t("control 6: ...not an Admin", assertFails(U("co_disable", "admin2", { status: "disabled" })));
    await t("control 6: ...and a waiting sign-up isn't let in this way", assertFails(U("co_disable", "pend3", { status: "active" })));
    const newPerm = { perm: { ...TPL.perm, avail: { view: true, edit: true, viewAll: true } }, permV: 2 };
    await t("control 7: ticks, without the tick", assertFails(U("coPlain", "m2", newPerm)));
    await t("control 7: with it a Member's", assertSucceeds(U("co_ticks", "m2", newPerm)));
    await t("control 7: ...not their own", assertFails(U("co_ticks", "co_ticks", newPerm)));
    await t("control 7: ...not a Co-Admin's", assertFails(U("co_ticks", "coPlain", newPerm)));
    await t("control 7: ...never the role", assertFails(U("co_ticks", "m2", { ...newPerm, role: "Admin" })));
    await t("control 7: ...no Co-Admin tool may wait in a Member's profile", assertFails(U("co_ticks", "m2", { perm: { ...TPL.perm, admin: { resetPw: true } } })));
    await t("control 7: ...nor Publish", assertFails(U("co_ticks", "m2", { perm: { ...TPL.perm, avail: { publish: true } } })));
    await t("control 7: ...the last day of access stays with Admins", assertFails(U("co_ticks", "m2", { accessUntil: "2030-01-01" })));
    // a Member never gets these, whatever the profile says
    await t("a Member with the Co-Admin tools forged in: can't approve", assertFails(U("mTools", "pend3", { ...okd })));
    await t("...can't change ticks", assertFails(U("mTools", "m1", newPerm)));
    await t("...can't publish", assertFails(S("mTools", { publishedMonths: ["2027-05"] })));
    await t("...can't change the name", assertFails(S("mTools", { appName: "X" })));
    // ---- 2, 8, 10 to 13: one field each of the app's settings
    for (const [who, field] of [["co_brand", { appName: "Star" }], ["co_colours", { sheetColors: { THT: "#112233" }, appColors: { A: "#112233" } }], ["co_idle", { idleMinutes: 30 }], ["co_crewRoles", { crewRoleList: ["SE"] }], ["co_importSource", { sheetImportGeneral: "https://docs.google.com/x" }], ["co_publish", { publishedMonths: ["2027-01", "2027-05"] }]]) {
        await t(`${who}: a plain Co-Admin can't`, assertFails(S("coPlain", field)));
        await t(`${who}: its own setting`, assertSucceeds(S(who, field)));
        await t(`${who}: not together with a script address`, assertFails(S(who, { ...field, sheetImportUrl: "https://evil" })));
        await t(`${who}: not the pause switch or another tick's setting`, assertFails(S(who, { ...field, bookingPaused: true })));
    }
    await t("settings the sign-in page shows: the name with the brand tick", assertSucceeds(setDoc(doc(as("co_brand"), "settings/brand"), { appName: "Star" }, { merge: true })));
    await t("...not by a plain Co-Admin", assertFails(setDoc(doc(as("coPlain"), "settings/brand"), { appName: "X" }, { merge: true })));
    await t("control 3: booking emails", assertSucceeds(setDoc(doc(as("co_mails"), "settings/availability"), { emailOnBooking: true, updatedBy: "x", updatedAt: NOW }, { merge: true })));
    await t("...not by a plain Co-Admin", assertFails(setDoc(doc(as("coPlain"), "settings/availability"), { emailOnBooking: false }, { merge: true })));
    await seed(db => setDoc(doc(db, "settings/venues"), { list: ["A", "B"], colors: { A: "#111111" } }));
    await t("control 9: venues can't be removed by a plain Co-Admin", assertFails(setDoc(doc(as("coPlain"), "settings/venues"), { list: ["A"], colors: { A: "#111111" } })));
    await t("control 9: with the tick they can, and colours changed", assertSucceeds(setDoc(doc(as("co_venues"), "settings/venues"), { list: ["A"], colors: { A: "#222222" } })));
    // ---- 16 to 27: pieces of the big ticks
    const H = [];
    await seed(async db => {
        await setDoc(doc(db, "avail/m1_2026-12"), { uid: "m1", month: "2026-12", name: "m1", casualId: "", avail: ["05", "06", "07"], soft: ["06"], conf: ["07"], withdrawn: [] });
        await setDoc(doc(db, "avail/mOff_2026-12"), { uid: "mOff", month: "2026-12", name: "mOff", casualId: "", avail: ["05", "06"], soft: ["06"], conf: [], withdrawn: [] });
        await setDoc(doc(db, "jobs/jC"), { kind: "show", date: "2026-12-06", month: "2026-12", title: "T", crew: [], crewUids: ["mOff", "m1"] });
        await setDoc(doc(db, "jobs/jD"), { kind: "show", date: "2026-12-06", month: "2026-12", title: "T", crew: [], crewUids: [] });
        const L = more => ({ requestedByUid: "m1", source: "request", items: [], assigned: [], assetIds: [], history: H, returnTbc: false, returnDate: "2026-12-30", ...more });
        for (const [k, s] of [["lR", "requested"], ["lA", "approved"], ["lC", "collected"], ["lB", "returnRequested"]]) { await setDoc(doc(db, "loans/" + k), L({ status: s })); await setDoc(doc(db, "loans/off" + k), L({ status: s, requestedByUid: "mOff" })); }
        await setDoc(doc(db, "loans/offT"), L({ status: "collected", requestedByUid: "mOff", returnTbc: true, returnDate: "" }));
        await setDoc(doc(db, "maintenance/tk1"), { stage: "confirmed", assetId: "x", requestedByUid: "m1" });
        await setDoc(doc(db, "audits/rnd"), { status: "open", name: "R" });
        await setDoc(doc(db, "shows/job_jC"), { jobId: "jC", crewUids: ["mOff", "m1"], createdByUid: "admin", status: "out", items: [{ name: "a", qty: 1 }], venue: "A", showDate: "2026-12-06" });
        await setDoc(doc(db, "shows/own1"), { createdByUid: "m1", status: "out", items: [{ name: "a", qty: 1 }], venue: "A", showDate: "2026-12-06" });
    });
    const av = (who, d) => updateDoc(doc(as(who), "avail/m1_2026-12"), { ...d, updatedAt: NOW, updatedBy: who });
    await t("control 16: without Confirm a booker soft books", assertSucceeds(av("no_confirm", { soft: ["05", "06"] })));
    await t("control 16: ...can't confirm", assertFails(av("no_confirm", { conf: ["06", "07"], soft: ["05"] })));
    await t("control 16: ...or undo a confirmed day", assertFails(av("no_confirm", { conf: [] })));
    await t("control 16: whoever has Book people keeps confirming", assertSucceeds(av("coPlain", { conf: ["06", "07"], soft: ["05"] })));
    const jd = { kind: "show", date: "2026-12-09", month: "2026-12", title: "N", crew: [], crewUids: [] };
    await t("control 17: no new show without the tick", assertFails(setDoc(doc(as("no_jobs"), "jobs/jN"), jd)));
    await t("control 17: ...no new title", assertFails(updateDoc(doc(as("no_jobs"), "jobs/jD"), { title: "X" })));
    await t("control 17: ...but still putting people on", assertSucceeds(updateDoc(doc(as("no_jobs"), "jobs/jD"), { crew: [{ uid: "m1" }], crewUids: ["m1"], updatedBy: "x", updatedAt: NOW })));
    await t("control 18: no delete without the tick", assertFails(deleteDoc(doc(as("no_jobsDelete"), "jobs/jD"))));
    await t("control 18: whoever has Book people still deletes", assertSucceeds(deleteDoc(doc(as("coPlain"), "jobs/jD"))));
    const cr = who => setDoc(doc(as(who), "crewRoles/all"), { roles: {}, updatedAt: NOW, updatedBy: who });
    await t("control 19: crew roles need the tick", assertFails(cr("no_roles"))); await t("control 19: ...kept by Book people", assertSucceeds(cr("coPlain")));
    const rm = who => setDoc(doc(as(who), "reminders/r_" + who), { month: "2027-01", uids: ["m1"], byUid: who, byName: who, at: NOW });
    await t("control 20: reminders need the tick", assertFails(rm("no_remind"))); await t("control 20: ...kept by Book people", assertSucceeds(rm("coPlain")));
    const ln = (who, id, d) => updateDoc(doc(as(who), "loans/" + id), { history: [{ x: who }], ...d });
    await t("control 21: approve needs its piece", assertFails(ln("no_approve", "lR", { status: "approved" })));
    await t("control 21: reject too", assertFails(ln("no_approve", "lR", { status: "rejected" })));
    await t("control 21: ...receiving is still there", assertSucceeds(ln("no_approve", "lB", { status: "returned" })));
    await t("control 22: receive needs its piece", assertFails(ln("no_receive", "lC", { status: "returned" })));
    await t("control 22: ...a part check-in too", assertFails(ln("no_receive", "lC", { recv: 1 })));
    await t("control 22: ...approving is still there", assertSucceeds(ln("no_receive", "lR", { status: "approved" })));
    await t("control 23: cancelling an approved loan needs its piece", assertFails(ln("no_cancel", "lA", { status: "cancelled" })));
    await t("control 23: ...changing the return date too", assertFails(ln("no_cancel", "lC", { returnDate: "2026-12-31" })));
    await t("control 23: kept by the big tick", assertSucceeds(ln("coPlain", "lA", { status: "cancelled" })));
    const tk = (who, stage) => updateDoc(doc(as(who), "maintenance/tk1"), { stage });
    await t("control 24: send to repair needs its piece", assertFails(tk("no_send", "repairing"))); await t("control 25: mark repaired needs its piece", assertFails(tk("no_fix", "closed")));
    await t("control 24: without Mark repaired, sending still works", assertSucceeds(tk("no_fix", "repairing"))); await t("control 25: without Send, marking repaired still works", assertSucceeds(tk("no_send", "closed")));
    const rd = (who, id) => setDoc(doc(as(who), "audits/" + id), { status: "open", name: "N" });
    await t("control 26: start a round needs its piece", assertFails(rd("no_roundStart", "r1"))); await t("control 26: ...kept without Finish", assertSucceeds(rd("no_roundFinish", "r2")));
    await t("control 27: finish needs its piece", assertFails(updateDoc(doc(as("no_roundFinish"), "audits/rnd"), { status: "closed" }))); await t("control 27: ...kept without Start", assertSucceeds(updateDoc(doc(as("no_roundStart"), "audits/rnd"), { status: "closed" })));
    // ---- 29 to 39: what every Member could do, now a tick
    const wd = (who, days) => updateDoc(doc(as(who), `avail/${who}_2026-12`), { soft: [], withdrawn: days, updatedAt: new Date().toISOString(), updatedBy: who });
    await t("control 29: unticked, no withdrawing", assertFails(wd("mOff", ["06"]))); await t("control 29: everyone else still can", assertSucceeds(wd("m1", ["05"])));
    await t("control 29: ...free days can still be changed", assertSucceeds(updateDoc(doc(as("mOff"), "avail/mOff_2026-12"), { avail: ["05", "06", "09"], updatedAt: NOW, updatedBy: "x" })));
    await t("control 35: unticked, no cancelling", assertFails(ln("mOff", "offlR", { status: "cancelled" })));
    await t("control 36: unticked, no Collected", assertFails(ln("mOff", "offlA", { status: "collected" }))); await t("control 36: ...no Return", assertFails(ln("mOff", "offlC", { status: "returnRequested" })));
    await t("control 37: unticked, no return date", assertFails(ln("mOff", "offT", { returnTbc: false, returnDate: "2026-12-31" })));
    const sh = (who, id, d) => updateDoc(doc(as(who), "shows/" + id), { ...d, updatedAt: NOW, updatedBy: who }), two = [{ name: "a", qty: 1 }, { name: "b", qty: 1 }], signIn = { status: "in", items: [{ name: "a", qty: 1 }], signedInAt: NOW, signedInBy: "x", missingCount: 0, history: [] };
    await t("control 32: unticked, no adding to the shared list", assertFails(sh("mOff", "job_jC", { items: two }))); await t("control 33: unticked, no signing it in", assertFails(sh("mOff", "job_jC", signIn)));
    await t("control 32: other crew still add", assertSucceeds(sh("m1", "job_jC", { items: two })));
    await t("control 34: unticked, no new venue", assertFails(setDoc(doc(as("mOff"), "settings/venues"), { list: ["A", "New"], colors: { A: "#222222" } }))); await t("control 34: others still add one", assertSucceeds(setDoc(doc(as("m1"), "settings/venues"), { list: ["A", "New"], colors: { A: "#222222" } })));
    const ps = who => setDoc(doc(as(who), "prefs/" + who), { pushToken: "abc", pushAt: NOW });
    await t("control 39: unticked, no phone alerts", assertFails(ps("mOff"))); await t("control 39: others can", assertSucceeds(ps("m1")));
    // ---- 1, 40 to 45
    await t("control 1: a Co-Admin can't sign in someone else's list", assertFails(sh("coPlain", "own1", signIn)));
    await t("control 1: with the tick: add and tick", assertSucceeds(sh("co_others", "own1", { items: two })));
    await t("control 1: ...lines can't be dropped", assertFails(sh("co_others", "own1", { items: [] })));
    await t("control 1: ...nor the owner changed", assertFails(sh("co_others", "own1", { createdByUid: "co_others" })));
    await t("control 40: an old forgotten tick opens nothing for a Member", assertFails(getDoc(doc(as("mOld"), "shows/own1")))); await t("control 40: ticked since then it does", assertSucceeds(getDoc(doc(as("mNew"), "shows/own1"))));
    await t("control 41: ...the old tick doesn't sign in", assertFails(sh("mOld", "own1", { ...signIn, items: two }))); await t("control 41: the new one does", assertSucceeds(sh("mNew", "own1", { ...signIn, items: two })));
    const rk = who => updateDoc(doc(as(who), "inventory/g1"), { rackPos: 5, updatedAt: NOW, updatedBy: who }), nw = who => setDoc(doc(as(who), "settings/networks"), { list: [], updatedAt: NOW, updatedBy: who }), cd = who => setDoc(doc(as(who), "settings/conditions"), { list: [], updatedAt: NOW, updatedBy: who }), al = who => getDocs(collection(as(who), "alerts"));
    for (const [no, f] of [["42 racks", rk], ["43 networks", nw], ["44 conditions", cd], ["45 softbook alerts", al]]) { await t(`control ${no}: the old tick opens nothing`, assertFails(f("mOld"))); await t(`control ${no}: ticked since then`, assertSucceeds(f("mNew"))); }
    // ---- how far back people see
    const mth = n => { const d = new Date(Date.now() + 8 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
    const limit = (m, c) => seed(db => updateDoc(doc(db, "settings/app"), { backMember: m, backCo: c }));
    await seed(async db => {
        await setDoc(doc(db, "settings/app"), { publishedMonths: [0, -1, -2, -3, -4].map(mth) }, { merge: true });
        for (const n of [0, -1, -2, -3]) {
            await setDoc(doc(db, "jobs/bk" + n), { kind: "show", date: mth(n) + "-05", month: mth(n), title: "T", crew: [], crewUids: ["m1"] });
            await setDoc(doc(db, "shows/bk" + n), { createdByUid: "m1", status: "in", items: [], venue: "A", showDate: mth(n) + "-05" });
        }
        await setDoc(doc(db, "shows/bkOut"), { createdByUid: "m1", status: "out", items: [], venue: "A", showDate: mth(-3) + "-06" });
    });
    const J = (who, n) => getDoc(doc(as(who), "jobs/bk" + n)), H2 = (who, n) => getDoc(doc(as(who), "shows/bk" + n));
    const jq = (who, ms) => getDocs(query(collection(as(who), "jobs"), where("crewUids", "array-contains", "m1"), where("month", "in", ms)));
    const sq = (who, from) => getDocs(query(collection(as(who), "shows"), where("createdByUid", "==", "m1"), where("month", "in", ["", mth(-1), mth(0)]), where("showDate", ">=", from)));
    await t("how far back: no limit, an old show opens", assertSucceeds(J("m1", -3))); await t("...and an old gear list", assertSucceeds(H2("m1", -3)));
    await limit(1, 2);
    await t("Members 1 month back: last month opens", assertSucceeds(J("m1", -1))); await t("...two months back doesn't", assertFails(J("m1", -2)));
    await t("...the gear list of last month opens", assertSucceeds(H2("m1", -1))); await t("...two months back doesn't", assertFails(H2("m1", -2)));
    await t("...gear still out opens however old", assertSucceeds(getDoc(doc(as("m1"), "shows/bkOut"))));
    await t("...their list of shows for the open months", assertSucceeds(jq("m1", [mth(-1), mth(0)]))); await t("...not with an older month in it", assertFails(jq("m1", [mth(-2), mth(0)])));
    await t("...their gear lists from the first open month", assertSucceeds(sq("m1", mth(-1) + "-01"))); await t("...not from before it", assertFails(sq("m1", mth(-2) + "-01")));
    await t("...what is still out, whatever the date", assertSucceeds(getDocs(query(collection(as("m1"), "shows"), where("createdByUid", "==", "m1"), where("month", "==", ""), where("status", "==", "out")))));
    await t("Co-Admins 2 months back: that month opens", assertSucceeds(J("coPlain", -2))); await t("...the one before doesn't", assertFails(J("coPlain", -3)));
    await t("...the days ahead, asked by date (Today page)", assertSucceeds(getDocs(query(collection(as("coPlain"), "jobs"), where("date", ">=", day(0)), where("date", "<=", day(6))))));
    await t("...one month, asked by month", assertSucceeds(getDocs(query(collection(as("coPlain"), "jobs"), where("month", "==", mth(-1))))));
    await t("...an Admin sees everything", assertSucceeds(J("primary", -3)));
    await limit(0, 0);
    await t("this month only: this month opens", assertSucceeds(J("m1", 0))); await t("...last month doesn't", assertFails(J("m1", -1)));
    await limit(-1, -1);
    await t("back to no limit", assertSucceeds(J("m1", -3)));
    await seed(db => updateDoc(doc(db, "settings/app"), { publishedMonths: [] }));       // the months just published are real ones (this month and before): the checks below have hidden months of their own
    await t("a Co-Admin can't lift the limit", assertFails(S("co_brand", { backCo: 12 })));
    // ---- a last day of access
    await t("access end date: the day after it the database is shut", assertFails(getDoc(doc(as("ended"), "settings/app")))); await t("...on the last day itself it is open", assertSucceeds(getDoc(doc(as("lastDay"), "settings/app"))));
    await t("...their own profile still opens, so the app can say why", assertSucceeds(getDoc(doc(as("ended"), "users/ended"))));
    await t("...and they can't move the date", assertFails(U("lastDay", "lastDay", { accessUntil: "" })));
}

await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "settings/venues"), { list: ["LT1", "The Arc"] }));

// v7.3 (B29): a general asset is lent by the piece: only a loan step of someone who runs loans moves the count.
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "inventory/gL"), { kind: "general", category: "Cables", condition: "Available", qty: 10, faultyQty: 1 });
    await setDoc(doc(db, "loans/pL"), { status: "returnRequested", requestedByUid: "mem", source: "request", items: [], assigned: [{ assetId: "gL", lent: 4, qty: 4 }], assetIds: ["gL"], history: [], recv: 0 });
    await setDoc(doc(db, "users/pLoans"), { ...(await getDoc(doc(db, "users/verifier"))).data(), role: "Co-Admin", viewCats: [], perm: { loans: { view: true, manage: true } } });
});
const lender = as("pLoans"), piece = more => ({ loanOut: { pL: 4 }, loanQty: 4, wfCol: "loans", wfRef: "pL", wfStep: "approved:1", ...more });
await t("lending by the piece: a loan manager lends 4 of 10", assertSucceeds(updateDoc(doc(lender, "inventory/gL"), piece())));
await t("lending by the piece: not more than there is", assertFails(updateDoc(doc(lender, "inventory/gL"), piece({ loanOut: { pL: 10 }, loanQty: 10, wfStep: "approved:2" }))));
await t("lending by the piece: a member can't move the count", assertFails(updateDoc(doc(mem, "inventory/gL"), piece({ loanQty: 0, loanOut: {}, wfStep: "returned:3" }))));
await t("lending by the piece: a repair step can't move it either", assertFails(updateDoc(doc(as("verifier"), "inventory/gL"), piece({ loanQty: 0, loanOut: {}, wfCol: "maintenance", wfRef: "fq1", wfStep: "closed:4" }))));
await t("lending by the piece: a detailed asset has no such count", assertFails(updateDoc(doc(lender, "inventory/spk1"), piece({ wfStep: "approved:5" }))));
await t("part of a loan back: it goes on loan again, counted", assertSucceeds(updateDoc(doc(lender, "loans/pL"), { status: "collected", recv: 1, assigned: [{ assetId: "gL", lent: 4, qty: 2 }] })));
await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "loans/pL"), { status: "returnRequested" }));
await t("...a loan doesn't go back a step without a check-in", assertFails(updateDoc(doc(lender, "loans/pL"), { status: "collected" })));
await t("...and the borrower can't do it", assertFails(updateDoc(doc(mem, "loans/pL"), { status: "collected", recv: 2 })));
await t("lending by the piece: 2 back", assertSucceeds(updateDoc(doc(lender, "inventory/gL"), piece({ loanOut: { pL: 2 }, loanQty: 2, wfStep: "returned:6" }))));

// ---------- loans ----------
await t("member requests a loan", assertSucceeds(setDoc(doc(mem, "loans/L9"), { status: "requested", requestedByUid: "mem", assigned: [], items: [], borrowerName: "Choir" })));
await t("member can't create an already-out loan", assertFails(setDoc(doc(mem, "loans/L10"), { status: "collected", source: "catalogue", requestedByUid: "mem", assigned: [] })));
await t("restricted user without request permission can't request", assertFails(setDoc(doc(as("crew"), "loans/L11"), { status: "requested", requestedByUid: "crew", assigned: [] })));
{
    const lender = as("lender");
    const b = writeBatch(lender);
    b.set(doc(lender, "loans/C1"), { status: "collected", source: "catalogue", requestedByUid: "lender", borrowerName: "Drama Club", assigned: [{ assetId: "wired1" }], assetIds: ["wired1"] });
    b.update(doc(lender, "inventory/wired1"), { condition: "On Loan", wfCol: "loans", wfRef: "C1", wfStep: "lent:1" });
    await t("catalogue lender creates a linked loan + sets On Loan", assertSucceeds(b.commit()));
}
await t("member reads own loans", assertSucceeds(getDocs(query(collection(mem, "loans"), where("requestedByUid", "==", "mem")))));
await t("member can't list everyone's loans", assertFails(getDocs(collection(mem, "loans"))));
await t("member can't approve own loan", assertFails(updateDoc(doc(mem, "loans/L1"), { status: "approved" })));
await t("member marks approved loan collected", assertSucceeds(updateDoc(doc(mem, "loans/L2"), { status: "collected", collectedAt: "now", history: [] })));
await t("member starts a return", assertSucceeds(updateDoc(doc(mem, "loans/L2"), { status: "returnRequested", returnRequestedAt: "now", returnNote: "", history: [] })));
await t("manager closes a loan", assertSucceeds(updateDoc(doc(co, "loans/L2"), { status: "returned" })));

// ---------- shows ----------
await t("member signs out a show", assertSucceeds(setDoc(doc(mem, "shows/S9"), { status: "out", createdByUid: "mem", venue: "LT1", items: [] })));
await t("show needs a venue", assertFails(setDoc(doc(mem, "shows/S8"), { status: "out", createdByUid: "mem", items: [] })));
await t("show venue can't be blank", assertFails(setDoc(doc(mem, "shows/S7"), { status: "out", createdByUid: "mem", venue: "", items: [] })));
await t("member lists own shows", assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "==", "")))));
await t("member with viewAll ticked still can't list all (Member lock)", assertFails(getDocs(collection(as("memAll"), "shows"))));
await t("member can't read another member's show", assertFails(getDoc(doc(mem2, "shows/S1"))));
await t("co-admin lists all shows", assertSucceeds(getDocs(collection(co, "shows"))));
// ---------- availability ----------
const av = (u, extra = {}) => ({ uid: u, month: "2026-12", name: "M", casualId: "C1", avail: ["01"], soft: [], conf: [], withdrawn: [], updatedAt: "now", updatedBy: "x", ...extra });
await t("member creates own month", assertSucceeds(setDoc(doc(mem, "avail/mem_2026-12"), av("mem"))));
await t("member can't create someone else's month", assertFails(setDoc(doc(mem, "avail/mem2_2026-12"), av("mem2"))));
await t("member can't book themselves on create", assertFails(setDoc(doc(mem2, "avail/mem2_2026-12"), av("mem2", { conf: ["01"] }))));
await t("member can't put someone else's name on their availability", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { name: "Somebody Else", updatedAt: "t" })));
await t("member can't put a fake Casual ID on their availability", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { casualId: "SC9999", updatedAt: "t" })));
await t("sign-up name length is capped", assertFails(setDoc(doc(as("long1", "long1@x.com"), "users/long1"), { ...pendingProfile("long1@x.com"), displayName: "x".repeat(61) })));
await t("member adds a free day", assertSucceeds(updateDoc(doc(mem, "avail/mem_2026-11"), { avail: ["03", "04", "05", "09"], updatedAt: "t" })));
await t("member sets available hours for a day", assertSucceeds(updateDoc(doc(mem, "avail/mem_2026-11"), { times: { "09": "18:00-23:00" }, updatedAt: "t" })));
await t("member can't drop a confirmed day", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { avail: ["03", "04"], updatedAt: "t" })));
await t("member can't confirm themselves", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { conf: ["05", "09"] })));
await t("member can't soft-book themselves", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { soft: ["04", "09"] })));
await t("member can't change roles", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { roles: ["SE", "ST"] })));
await t("member withdraws a soft booking", assertSucceeds(updateDoc(doc(mem, "avail/mem_2026-11"), { avail: ["03", "05", "09"], soft: [], withdrawn: ["04"], updatedAt: nowT() })));
await t("member can't hide a withdrawal", assertFails(updateDoc(doc(mem, "avail/mem_2026-11"), { withdrawn: [] })));
await t("other member can't read my availability", assertFails(getDoc(doc(mem2, "avail/mem_2026-11"))));
await t("member reads own availability", assertSucceeds(getDocs(query(collection(mem, "avail"), where("uid", "==", "mem")))));
await t("co-admin reads the month grid", assertSucceeds(getDocs(query(collection(co, "avail"), where("month", "==", "2026-11")))));
await t("co-admin confirms a booking", assertSucceeds(updateDoc(doc(co, "avail/mem_2026-11"), { conf: ["05", "09"], withdrawn: [], updatedAt: "t" })));
await t("co-admin can't rename people", assertFails(updateDoc(doc(co, "avail/mem_2026-11"), { name: "X" })));
await t("member can't read crew roles (not even their own)", assertFails(getDoc(doc(mem, "crewRoles/all"))));
await t("member can't tick crew roles", assertFails(setDoc(doc(mem, "crewRoles/all"), { roles: { mem: ["SE", "ST", "CRS"] } }, { merge: true })));
await t("co-admin reads crew roles (one record)", assertSucceeds(getDoc(doc(co, "crewRoles/all"))));
await t("co-admin ticks a crew role in the app", assertSucceeds(setDoc(doc(co, "crewRoles/all"), { roles: { mem: ["SE", "ST", "NEW"] }, updatedAt: "now", updatedBy: "co@x.com" }, { merge: true })));
await t("crew roles record takes no other fields", assertFails(setDoc(doc(co, "crewRoles/all"), { roles: {}, perm: {} }, { merge: true })));
await t("crew roles live only in crewRoles/all", assertFails(setDoc(doc(co, "crewRoles/other"), { roles: {} })));
await t("old per-person rosterRoles records are gone", assertFails(getDoc(doc(co, "rosterRoles/mem"))));
await t("crew member reads their show (with teammates)", assertSucceeds(getDoc(doc(mem, "jobs/J1"))));
await t("crew member lists their shows of a month", assertSucceeds(getDocs(query(collection(mem, "jobs"), where("crewUids", "array-contains", "mem"), where("month", "==", "2026-11")))));
await t("member not on the show can't read it", assertFails(getDoc(doc(mem2, "jobs/J1"))));
await t("member can't list everyone's shows", assertFails(getDocs(collection(mem, "jobs"))));
await t("member with 'see every event' lists the month's shows", assertSucceeds(getDocs(query(collection(as("evAll"), "jobs"), where("month", "==", "2026-11")))));
await t("'see every event' doesn't allow editing shows", assertFails(updateDoc(doc(as("evAll"), "jobs/J1"), { start: "15:00" })));
await t("member can't change show details", assertFails(updateDoc(doc(mem, "jobs/J1"), { start: "15:00" })));
await t("member can't create a show", assertFails(setDoc(doc(mem, "jobs/J9"), { kind: "show", crewUids: ["mem"], month: "2026-11" })));
await t("co-admin edits show details for everyone", assertSucceeds(updateDoc(doc(co, "jobs/J1"), { start: "15:00" })));
await t("co-admin lists the month's shows", assertSucceeds(getDocs(query(collection(co, "jobs"), where("month", "==", "2026-11")))));
await t("member can't read remembered show names", assertFails(getDoc(doc(mem, "settings/rosterLists"))));
await t("co-admin saves remembered show names", assertSucceeds(setDoc(doc(co, "settings/rosterLists"), { titles: ["ABC"] }, { merge: true })));
await t("co-admin sends an availability reminder", assertSucceeds(setDoc(doc(co, "reminders/R9"), { month: "2026-12", uids: ["mem", "mem2"], byUid: "co", byName: "C", at: "now" })));
await t("reminder must be signed by the sender", assertFails(setDoc(doc(co, "reminders/R8"), { month: "2026-12", uids: ["mem"], byUid: "primary", byName: "P", at: "now" })));
await t("member can't send reminders", assertFails(setDoc(doc(mem, "reminders/R7"), { month: "2026-12", uids: ["mem2"], byUid: "mem", byName: "M", at: "now" })));
await t("member reads reminders naming them", assertSucceeds(getDocs(query(collection(mem, "reminders"), where("uids", "array-contains", "mem")))));
await t("member can't read someone else's reminder", assertFails(getDoc(doc(mem, "reminders/R2"))));
await t("reminders can't be edited", assertFails(updateDoc(doc(co, "reminders/R1"), { uids: [] })));
await t("co-admin lists active people (for 'not filled yet')", assertSucceeds(getDocs(query(collection(co, "users"), where("status", "==", "active")))));
await t("co-admin can't read pending / disabled profiles", assertFails(getDoc(doc(co, "users/pend"))));
await t("member can't list people", assertFails(getDocs(query(collection(mem, "users"), where("status", "==", "active")))));
await t("member marks a month 'not available'", assertSucceeds(updateDoc(doc(mem, "avail/mem_2026-11"), { noAvail: true, updatedAt: "t" })));
await t("member can't turn booking emails on", assertFails(setDoc(doc(mem, "settings/availability"), { emailOnBooking: true })));
await t("admin turns booking emails on", assertSucceeds(setDoc(doc(as("primary"), "settings/availability"), { emailOnBooking: true })));

// ---------- shared venue list ----------
// ---------- v5.23: networks list + software / IP fields ----------
const netDoc = { list: [{ name: "Control", start: "192.168.1.0", end: "192.168.1.255" }], updatedAt: "t", updatedBy: "a@x.com" };
await t("admin saves the networks list", assertSucceeds(setDoc(doc(as("primary"), "settings/networks"), netDoc)));
await t("co-admin with the Networks tick saves it", assertSucceeds(setDoc(doc(co, "settings/networks"), netDoc)));
await t("co-admin without the Networks tick can't", assertFails(setDoc(doc(as("co2"), "settings/networks"), netDoc)));
// v7.3: equipment kits and venue cards
const kitDoc = { kits: { k1: "Basic vocal kit\n4\tSM58\n8\tXLR 5m" }, updatedAt: "2026-12-27T00:00:00Z", updatedBy: "x" };
const cardDoc = { name: "LT1", bay: "Level 1, gate B", lift: "", meet: "", mrt: "Boon Lay", park: "", map: "https://maps.app.goo.gl/x", note: "", updatedAt: "2026-12-27T00:00:00Z", updatedBy: "x" };
await t("admin saves kits and a venue card", assertSucceeds((async () => { await setDoc(doc(as("primary"), "settings/kits"), kitDoc); await setDoc(doc(as("primary"), "venueCards/lt1"), cardDoc); })()));
await t("member reads kits and venue cards", assertSucceeds((async () => { await getDoc(doc(mem, "settings/kits")); await getDoc(doc(mem, "venueCards/lt1")); })()));
await t("co-admins and members can't change kits", assertFails(setDoc(doc(co, "settings/kits"), kitDoc)));
await t("co-admins and members can't change a venue card", assertFails(setDoc(doc(mem, "venueCards/lt1"), cardDoc)));
await t("more than 30 kits are refused", assertFails(setDoc(doc(as("primary"), "settings/kits"), { ...kitDoc, kits: Object.fromEntries(Array.from({ length: 31 }, (_, i) => ["k" + i, "x"])) })));
await t("a venue card can't be huge", assertFails(setDoc(doc(as("primary"), "venueCards/lt1"), { ...cardDoc, note: "x".repeat(4000) })));
await t("a map link must be https", assertFails(setDoc(doc(as("primary"), "venueCards/lt1"), { ...cardDoc, map: "javascript:alert(1)" })));
await t("a venue card holds only its own fields", assertFails(setDoc(doc(as("primary"), "venueCards/lt1"), { ...cardDoc, doorCode: "1234" })));
await t("member reads the networks list", assertSucceeds(getDoc(doc(mem, "settings/networks"))));
await t("member can't change the networks list", assertFails(setDoc(doc(mem, "settings/networks"), netDoc)));
await t("networks list can't carry other fields", assertFails(setDoc(doc(as("primary"), "settings/networks"), { ...netDoc, x: 1 })));
await t("pending user can't read the networks list", assertFails(getDoc(doc(as("pend"), "settings/networks"))));
await t("co-admin saves software + IPs with their dates", assertSucceeds(updateDoc(doc(co, "inventory/wired1"), { software: "v 2.1", softwareAt: "t", ips: "192.168.1.20 Control", ipsAt: "t", updatedAt: "t", updatedBy: "co@x.com" })));
await t("someone who can't edit anything can't set software or its date", assertFails(updateDoc(doc(coRO, "inventory/wired1"), { software: "v 9", softwareAt: "u", updatedAt: "u", updatedBy: "coro@x.com" })));
await t("a date alone can't be forged by a member with no edit rights", assertFails(updateDoc(doc(mem, "inventory/wired1"), { ipsAt: "u", updatedAt: "u", updatedBy: "mem@x.com" })));

// ---------- asset conditions ----------
const condList = { list: [{ name: "Upgraded", short: "Upgr", color: "warn", retired: false }], updatedAt: "t", updatedBy: "a@x.com" };
await t("admin saves the condition list", assertSucceeds(setDoc(doc(as("primary"), "settings/conditions"), condList)));
await t("member reads the condition list", assertSucceeds(getDoc(doc(mem, "settings/conditions"))));
await t("member can't change conditions", assertFails(setDoc(doc(mem, "settings/conditions"), condList)));
await t("co-admin can't change conditions", assertFails(setDoc(doc(co, "settings/conditions"), condList)));
await t("pending user can't read conditions", assertFails(getDoc(doc(as("pend"), "settings/conditions"))));
await t("condition list can't carry other fields", assertFails(setDoc(doc(as("primary"), "settings/conditions"), { ...condList, x: 1 })));

await t("member reads venues", assertSucceeds(getDoc(doc(mem, "settings/venues"))));
await t("member adds a venue", assertSucceeds(setDoc(doc(mem, "settings/venues"), { list: ["LT1", "The Arc", "LT2"] }, { merge: true })));
await t("member can't remove venues", assertFails(setDoc(doc(mem, "settings/venues"), { list: ["LT1"] }, { merge: true })));
await t("member can't add other keys", assertFails(setDoc(doc(mem, "settings/venues"), { list: ["LT1", "The Arc", "LT2"], x: 1 }, { merge: true })));
await t("member adds a venue with its colour", assertSucceeds(setDoc(doc(mem, "settings/venues"), { list: ["LT1", "The Arc", "LT2", "LT3"], colors: { LT3: "#4e9be6" } }, { merge: true })));
await t("member can't recolour a venue", assertFails(setDoc(doc(mem, "settings/venues"), { colors: { LT3: "#ffffff" } }, { merge: true })));
await t("admin recolours a venue", assertSucceeds(setDoc(doc(as("primary"), "settings/venues"), { colors: { LT3: "#ffffff" } }, { merge: true })));
await t("admin removes a venue", assertSucceeds(setDoc(doc(as("primary"), "settings/venues"), { list: ["LT1"] })));
await t("pending user can't read venues", assertFails(getDoc(doc(as("pend"), "settings/venues"))));
await t("member can't list all shows", assertFails(getDocs(collection(mem, "shows"))));
await t("other member can't sign in my show", assertFails(updateDoc(doc(mem2, "shows/S1"), { status: "in" })));
await t("member signs in own show", assertSucceeds(updateDoc(doc(mem, "shows/S1"), { status: "in", items: [], signedInAt: "now", signedInBy: "mem@x.com", missingCount: 1, history: [] })));

// ---------- inventory check: rounds, ticks, history ----------
await t("member reads open rounds", assertSucceeds(getDocs(query(collection(mem, "audits"), where("status", "==", "open")))));
await t("member can't read check history", assertFails(getDoc(doc(mem, "audits/R0"))));
await t("member can't start a round", assertFails(setDoc(doc(mem, "audits/R2"), { status: "open", venue: "Warehouse" })));
await t("co-admin starts a round", assertSucceeds(setDoc(doc(co, "audits/R2"), { status: "open", venue: "Warehouse", name: "Oct" })));
const tickSet = (who, id, data) => setDoc(doc(who, "checkTicks/" + id), data, { merge: true });
await t("member ticks an asset in an open round", assertSucceeds(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wired1", ticks: { wired1: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("another member ticks a different asset in the same record", assertSucceeds(tickSet(mem2, "R1_0", { roundId: "R1", shard: 0, last: "wl1", ticks: { wl1: { checked: true, at: "t", by: "mem2@x.com", byName: "mem2", byUid: "mem2" } } })));
await t("both ticks are kept", assertSucceeds(getDoc(doc(mem, "checkTicks/R1_0")).then(d => { if (!d.data().ticks.wired1 || !d.data().ticks.wl1) throw new Error("lost a tick"); })));
await t("member unticks their asset", assertSucceeds(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wired1", ticks: { wired1: { checked: false, at: "t2", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("anyone with the tab can re-tick someone else's asset (as themselves)", assertSucceeds(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wl1", ticks: { wl1: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("a save can't change a tick other than `last`", assertFails(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wired1", ticks: { wired1: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" }, zz9: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("can't tick as someone else", assertFails(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "x9", ticks: { x9: { checked: true, at: "t", by: "co@x.com", byName: "X", byUid: "co" } } })));
await t("record id must match round + shard", assertFails(tickSet(mem, "R1_7", { roundId: "R1", shard: 0, last: "x9", ticks: { x9: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("shard must be below the round's record count", assertFails(tickSet(mem, "R1_1", { roundId: "R1", shard: 1, last: "x9", ticks: { x9: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("no extra fields in a tick", assertFails(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "x9", ticks: { x9: { checked: true, byUid: "mem", note: "hi" } } })));
await t("can't tick a finished round", assertFails(tickSet(mem, "R0_0", { roundId: "R0", shard: 0, last: "wired1", ticks: { wired1: { checked: true, at: "t", by: "mem@x.com", byName: "M", byUid: "mem" } } })));
await t("user without the Check tab can't tick", assertFails(tickSet(as("crew"), "R1_0", { roundId: "R1", shard: 0, last: "wl2", ticks: { wl2: { checked: true, at: "t", by: "crew@x.com", byName: "X", byUid: "crew" } } })));
await t("member reads a round's tick records", assertSucceeds(getDocs(query(collection(mem, "checkTicks"), where("roundId", "in", ["R1"])))));
await t("member can't clear a round's ticks", assertFails(deleteDoc(doc(mem, "checkTicks/R1_0"))));
await t("co-admin clears a round's ticks when finishing", assertSucceeds(deleteDoc(doc(co, "checkTicks/R1_0"))));
await t("co-admin finishes a round", assertSucceeds(updateDoc(doc(co, "audits/R1"), { status: "closed", summary: { total: 1, checked: 1 } })));
await t("finished rounds can't be edited", assertFails(updateDoc(doc(co, "audits/R1"), { summary: { total: 9, checked: 9 } })));
await t("co-admin reads history", assertSucceeds(getDocs(collection(co, "audits"))));
await t("member can't delete history", assertFails(deleteDoc(doc(mem, "audits/R0"))));
await t("co-admin deletes a history record", assertSucceeds(deleteDoc(doc(co, "audits/R0"))));
await t("member reports a discrepancy", assertSucceeds(setDoc(doc(mem, "discrepancies/d9"), { status: "pending", byUid: "mem", assetId: "spk1", note: "Wrong shelf", proposed: { itemLocation: "Bay C" }, current: { itemLocation: "Bay A" } })));
await t("member can't approve a discrepancy", assertFails(updateDoc(doc(mem, "discrepancies/d1"), { status: "approved" })));

// ---------- restricted rows ----------
const crew = as("crew");
await t("restricted: unfiltered inventory query denied", assertFails(getDocs(collection(crew, "inventory"))));
await t("restricted: scoped query allowed", assertSucceeds(getDocs(query(collection(crew, "inventory"), where("category", "in", ["Wired Mics", "Wireless Mics"])))));
await t("restricted: edit row outside edit categories denied", assertFails(updateDoc(doc(crew, "inventory/wl1"), { itemLocation: "X" })));

// ---------- admins ----------
const admin2 = as("admin2"), primary = as("primary");
await t("member can't read Log History", assertFails(getDocs(collection(mem, "logs"))));
await t("co-admin reads Log History", assertSucceeds(getDocs(collection(co, "logs"))));
await t("member can't forge a log entry", assertFails(setDoc(doc(mem, "logs/lm2"), { action: "x", byUid: "primary" })));
// v6.3: the log is append-only. Nobody may change a line once written: not its writer, not a Co-Admin, not an Admin.
await t("a log line can't be edited by a Co-Admin", assertFails(updateDoc(doc(co, "logs/l1"), { action: "changed" })));
await t("a log line can't be edited by an Admin", assertFails(updateDoc(doc(admin2, "logs/l1"), { action: "changed" })));
await t("a log line can't be edited by the primary Admin who wrote it", assertFails(updateDoc(doc(primary, "logs/l1"), { note: "changed" })));
await t("a log line can't be overwritten with a fresh copy either", assertFails(setDoc(doc(primary, "logs/l1"), { action: "y", byUid: "primary", at: "2026-01-02" })));
await t("admin toggles a single feature", assertSucceeds(updateDoc(doc(admin2, "users/mem2"), { "perm.catalogue.export": true })));
await t("admin can't edit the primary admin", assertFails(updateDoc(doc(admin2, "users/primary"), { role: "Member" })));
await t("non-primary admin can't reset the log", assertFails(deleteDoc(doc(admin2, "logs/l1"))));
await t("primary admin can reset the log", assertSucceeds(deleteDoc(doc(primary, "logs/l1"))));
{
    const b = writeBatch(admin2);
    for (let i = 0; i < 40; i++) b.set(doc(admin2, `inventory/imp${i}`), { kind: "detailed", category: "Cables", model: "XLR", condition: "Available" });
    await t("admin imports 40 assets in one batch", assertSucceeds(b.commit()));
}
// ---------- v5.0: inventory bundles + recent changes + month copies ----------
// Saves go through the app's real transaction code (public/js/bundles.js).
// Loaded in this realm (not a vm context) so its objects are plain objects to the Firestore SDK.
const B = new Function(readFileSync(new URL("../public/js/bundles.js", import.meta.url), "utf8") + "\nreturn Bundles;")();
const NS = firebase.firestore;
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    const all = (await getDocs(collection(db, "inventory"))).docs.map(d => ({ id: d.id, ...d.data() }));
    const { bundles, meta } = B.build(all, 0);
    for (const [bid, b] of Object.entries(bundles)) await setDoc(doc(db, "invBundles/" + bid), b);
    await setDoc(doc(db, "invMeta/changes"), meta);
});
const raw = async p => { let out; await env.withSecurityRulesDisabled(async c => { out = (await getDoc(doc(c.firestore(), p))).data(); }); return out; };
const save = (who, ops, trusted = false) => { B.index.clear(); B.setTrusted(() => trusted); return B.commitTx(who, NS, ops); };
const metaSeq = async () => (await raw("invMeta/changes")).seq;
const bundleOf = async id => { const m = await raw("invMeta/changes"); const inv = await raw("inventory/" + id);
    return Object.keys(m.bundles).find(b => m.bundles[b].cat === inv.category); };

await t("bundles: co-admin edit saves asset + bundle + change record together", (async () => {
    const s0 = await metaSeq();
    await assertSucceeds(save(co, [{ op: "update", col: "inventory", id: "wired1", data: { yearOfPurchase: "2023" } }]));
    const b = await raw("invBundles/" + await bundleOf("wired1"));
    if (b.items.wired1.yearOfPurchase !== "2023" || await metaSeq() !== s0 + 1) throw new Error("bundle or seq not updated");
})());
await t("bundles: member with condition rights edits through the bundle path",
    assertSucceeds(save(as("condMem"), [{ op: "update", col: "inventory", id: "wired1", data: { condition: "On Repair" } }])));
await t("bundles: workflow write (maintenance) goes through the bundle path", assertSucceeds(save(coRO, [
    { op: "set", col: "maintenance", id: "tb1", data: { stage: "confirmed", assetId: "spk1", requestedByUid: "coRO" } },
    { op: "update", col: "inventory", id: "spk1", data: { condition: "On Repair", wfCol: "maintenance", wfRef: "tb1", wfStep: "repairing:77" } }])));
await t("bundles: member can't write a bundle entry that doesn't match the asset", (async () => {
    const bid = await bundleOf("wired1");
    const cm = as("condMem");
    await assertFails(cm.runTransaction(async tx => {
        await tx.get(cm.collection("invMeta").doc("changes"));
        tx.update(cm.collection("inventory").doc("wired1"), { condition: "Available" });
        tx.update(cm.collection("invBundles").doc(bid), new NS.FieldPath("items", "wired1", "condition"), "Faulty", "v", 99, "last", ["wired1"]);
    }));
})());
await t("bundles: member can't edit a bundle on its own", (async () => {
    const bid = await bundleOf("wired1");
    await assertFails(updateDoc(doc(mem, "invBundles/" + bid), { "items.wired1.itemLocation": "Gone", last: ["wired1"] }));
})());
await t("bundles: member can't add an asset to a bundle by hand", (async () => {
    const bid = await bundleOf("wired1");
    await assertFails(updateDoc(doc(mem, "invBundles/" + bid), { "items.fake1": { category: "Wired Mics", model: "Fake" }, last: ["fake1"] }));
})());
await t("bundles: non-Admin bulk add is split into saves of 10 and passes", assertSucceeds(save(as("bulk"),
    Array.from({ length: 13 }, (_, i) => ({ op: "set", col: "inventory", id: "gb" + i, data: { kind: "general", category: "Cables", model: "Tape " + i, qty: 1 } })))));
await t("bundles: a non-Admin write changing 11 entries at once is refused", (async () => {
    const ops = Array.from({ length: 11 }, (_, i) => ({ op: "set", col: "inventory", id: "gx" + i, data: { kind: "general", category: "Cables", model: "X", qty: 1 } }));
    B.index.clear(); B.setTrusted(() => true);           // pretend to be trusted so the client doesn't split it
    await assertFails(B.commitTx(as("bulk"), NS, ops));
})());
await t("bundles: category change moves the asset between bundles", (async () => {
    const from = await bundleOf("wl1");
    await assertSucceeds(save(co, [{ op: "update", col: "inventory", id: "wl1", data: { category: "Wired Mics" } }]));
    const old = await raw("invBundles/" + from), now = await raw("invBundles/" + await bundleOf("wl1"));
    if ("wl1" in old.items || !now.items.wl1) throw new Error("not moved");
})());
await t("bundles: admin delete removes the bundle entry", (async () => {
    const bid = await bundleOf("imp3");
    await assertSucceeds(save(as("primary"), [{ op: "delete", col: "inventory", id: "imp3" }], true));
    if ("imp3" in (await raw("invBundles/" + bid)).items) throw new Error("still in bundle");
})());
await t("bundles: restricted person reads their category's bundle", (async () => assertSucceeds(getDoc(doc(crew, "invBundles/" + await bundleOf("wired1")))))());
await t("bundles: restricted person can't read another category's bundle", (async () => assertFails(getDoc(doc(crew, "invBundles/" + await bundleOf("spk1")))))());
await t("bundles: members read the change record", assertSucceeds(getDoc(doc(mem, "invMeta/changes"))));
await t("bundles: change record can't skip ahead", (async () => {
    const m = await raw("invMeta/changes");
    await assertFails(setDoc(doc(mem, "invMeta/changes"), { ...m, seq: m.seq + 5 }));
})());
await t("bundles: members can't delete the change record", assertFails(deleteDoc(doc(mem, "invMeta/changes"))));
await t("month copy: booker saves a copy of the month", assertSucceeds(setDoc(doc(co, "availMonths/2026-11"),
    { month: "2026-11", rows: { "mem_2026-11": { uid: "mem" } }, mark: "2026-10-01T00:00:00Z", builtAt: "2026-10-21T00:00:00Z", n: 1 })));
const mCopy = o => setDoc(doc(co, "availMonths/2026-11"), { month: "2026-11", rows: { "mem_2026-11": { uid: "mem" } }, mark: nowT(), builtAt: nowT(), n: 1, ...o });
await t("v7.3.2: month copy: one dated ahead is refused (it would hide later changes)", assertFails(mCopy({ mark: nowT(60) })));
await t("v7.3.2: month copy: ...one with a wrong count", assertFails(mCopy({ n: 9 })));
await t("v7.3.2: month copy: ...and one with a date that isn't one", assertFails(mCopy({ builtAt: "soon" })));
await t("v7.3.2: the change record can't lose the bundles", (async () => { const m = await raw("invMeta/changes"); await assertFails(setDoc(doc(mem, "invMeta/changes"), { ...m, seq: m.seq + 1, bundles: {} })); })());
await t("month copy: member can't read it", assertFails(getDoc(doc(mem, "availMonths/2026-11"))));
await t("month copy: a Member who may only look (See everyone's availability) reads it, and can't overwrite it", assertSucceeds(getDoc(doc(as("avAll"), "availMonths/2026-11"))));
await t("...nor by hand", assertFails(setDoc(doc(as("avAll"), "availMonths/2026-11"), { month: "2026-11", rows: {}, mark: nowT(), builtAt: nowT(), n: 0 })));
await t("...nor the copy of a published month's bookings", assertFails(setDoc(doc(as("avAll"), "bookingMonths/2027-01"), { month: "2027-01", rows: {}, mark: nowT(), builtAt: nowT(), n: 0, by: "chg" })));
await t("month copy: member can't write it", assertFails(setDoc(doc(mem, "availMonths/2026-12"), { month: "2026-12", rows: {}, mark: "", builtAt: "", n: 0 })));
await t("month copy: id must match the month", assertFails(setDoc(doc(co, "availMonths/2026-12"), { month: "2026-11", rows: {}, mark: "", builtAt: "", n: 0 })));
await t("month copy: booker queries only changed avail docs",
    assertSucceeds(getDocs(query(collection(co, "avail"), where("month", "==", "2026-11"), where("updatedAt", ">", "2026-10-01")))));

// ---------- v5.1: people copy + updatedAt on profiles ----------
await t("people: member stamps updatedAt with their last-seen change", assertSucceeds(updateDoc(doc(mem, "users/mem"), { lastSeen: nowT(), updatedAt: nowT() })));
await t("v7.3.2: a member can't rename themself (to look like an Admin)", assertFails(updateDoc(doc(mem, "users/mem"), { displayName: "Boss", updatedAt: nowT() })));
await t("people: member still can't sneak a role change in with updatedAt", assertFails(updateDoc(doc(mem, "users/mem"), { role: "Admin", updatedAt: "2026-10-21T01:00:00Z" })));
await t("people: admin saves the full people copy", assertSucceeds(setDoc(doc(admin2, "peopleCopy/all"),
    { rows: { mem: { email: "mem@x.com", status: "active" }, pend: { email: "pend@x.com", status: "pending" } }, mark: "2026-10-21T00:00:00Z", builtAt: "2026-10-21T00:00:00Z", n: 2 })));
await t("people: admin lists only people changed since the copy", assertSucceeds(getDocs(query(collection(admin2, "users"), where("updatedAt", ">", "2026-10-20")))));
await t("people: co-admin can't read the full copy (it has pending people)", assertFails(getDoc(doc(co, "peopleCopy/all"))));
await t("people: co-admin can't write the full copy", assertFails(setDoc(doc(co, "peopleCopy/all"), { rows: {}, mark: "", builtAt: "", n: 0 })));
await t("people: co-admin saves and reads the active copy", (async () => {
    await assertSucceeds(setDoc(doc(co, "peopleCopy/active"), { rows: { mem: { status: "active" } }, mark: "2026-10-21T00:00:00Z", builtAt: "2026-10-21T00:00:00Z", n: 1 }));
    await assertSucceeds(getDoc(doc(co, "peopleCopy/active")));
})());
await t("people: co-admin lists active people changed since", assertSucceeds(getDocs(query(collection(co, "users"), where("status", "==", "active"), where("updatedAt", ">", "2026-10-20")))));
await t("people: co-admin can't list all changed people", assertFails(getDocs(query(collection(co, "users"), where("updatedAt", ">", "2026-10-20")))));
await t("people: member can't read the active copy", assertFails(getDoc(doc(mem, "peopleCopy/active"))));
await t("people: copy rejects extra fields", assertFails(setDoc(doc(admin2, "peopleCopy/all"), { rows: {}, mark: "", builtAt: "", n: 0, perm: {} })));
await t("people: only the two copy names exist", assertFails(setDoc(doc(admin2, "peopleCopy/other"), { rows: {}, mark: "", builtAt: "", n: 0 })));
await t("logs: Load older reads the next page", assertSucceeds(getDocs(query(collection(as("primary"), "logs"), where("at", "<", "2026-10-21"), orderBy("at", "desc"), limit(50)))));

// ---------- v5.3: show sign-outs linked to a calendar job, shared with its crew ----------
const newJobShow = (jobId, crewUids, by) => ({ title: "J", titleLower: "j", showDate: "2026-11-06", venue: "LT1", jobId, crewUids, createdByUid: by, status: "out",
    items: [{ name: "SM58", qty: 1, accounted: false }], missingCount: 0, history: [] });
const J4items = [{ name: "SM58", qty: 2, accounted: false }, { name: "XLR", qty: 4, accounted: false }];
await t("job show: crew member creates the job's shared sign-out", assertSucceeds(setDoc(doc(mem, "shows/job_J1"), newJobShow("J1", ["mem", "co"], "mem"))));
await t("job show: someone not on the crew can't create it", assertFails(setDoc(doc(mem2, "shows/job_J3"), newJobShow("J3", ["mem"], "mem2"))));
await t("job show: id must be job_<jobId>", assertFails(setDoc(doc(mem, "shows/X1"), newJobShow("J3", ["mem"], "mem"))));
await t("job show: crew list must match the job", assertFails(setDoc(doc(mem, "shows/job_J3"), newJobShow("J3", ["mem", "mem2"], "mem"))));
await t("job show: a plain sign-out can't carry a crew list", assertFails(setDoc(doc(mem, "shows/S5"), { status: "out", createdByUid: "mem", venue: "LT1", items: [], crewUids: ["mem", "mem2"] })));
await t("job show: second press can't overwrite the first", assertFails(setDoc(doc(as("co"), "shows/job_J1"), newJobShow("J1", ["mem", "co"], "co"))));
await t("job show: teammate (not the creator) reads it", assertSucceeds(getDoc(doc(mem2, "shows/job_J4"))));
await t("job show: crew lists their shared lists", assertSucceeds(getDocs(query(collection(mem2, "shows"), where("crewUids", "array-contains", "mem2"), where("month", "in", ["2026-10", "2026-11", "2026-12"])))));
await t("job show: can't list someone else's shared lists", assertFails(getDocs(query(collection(mem2, "shows"), where("crewUids", "array-contains", "mem")))));
await t("job show: not on the crew, can't read it", assertFails(getDoc(doc(as("memAll"), "shows/job_J4"))));
await t("job show: teammate adds gear", assertSucceeds(updateDoc(doc(mem2, "shows/job_J4"), { items: [...J4items, { name: "DI box", qty: 2, accounted: false }], updatedAt: "t", updatedBy: "mem2@x.com" })));
await t("job show: teammate ticks an item back in", assertSucceeds(updateDoc(doc(mem2, "shows/job_J4"), { items: [{ ...J4items[0], accounted: true }, J4items[1], { name: "DI box", qty: 2, accounted: false }], updatedAt: "t" })));
await t("job show: lines can't be dropped", assertFails(updateDoc(doc(mem2, "shows/job_J4"), { items: [J4items[0]] })));
await t("job show: teammate can't rename it", assertFails(updateDoc(doc(mem2, "shows/job_J4"), { title: "Other" })));
await t("job show: teammate can't add people to the crew list", assertFails(updateDoc(doc(mem2, "shows/job_J4"), { crewUids: ["mem", "mem2", "memAll"] })));
await t("job show: crew member re-syncs the list's crew to the job", assertSucceeds(updateDoc(doc(mem, "shows/job_J5"), { crewUids: ["mem"], updatedAt: "t" })));
await t("job show: booker removes someone from the job and the list together", (async () => {
    const b = writeBatch(co);
    b.update(doc(co, "jobs/J4"), { crew: [{ uid: "mem", name: "mem", role: "ST" }], crewUids: ["mem"] });
    b.update(doc(co, "shows/job_J4"), { crewUids: ["mem"], updatedAt: "t" });
    await assertSucceeds(b.commit());
    await assertFails(getDoc(doc(mem2, "shows/job_J4")));
})());
await t("job show: removed teammate can't sign it in", assertFails(updateDoc(doc(mem2, "shows/job_J4"), { status: "in", signedInAt: "t", signedInBy: "x", missingCount: 0 })));
await t("job show: teammate signs it in", assertSucceeds(updateDoc(doc(co, "shows/job_J1"), { status: "in", items: [], signedInAt: "now", signedInBy: "co@x.com", missingCount: 0, history: [] })));
await t("job show: nothing changes once signed in", assertFails(updateDoc(doc(mem, "shows/job_J1"), { items: [{ name: "X", qty: 1 }] })));

// ---------- v5.3: loan return date TBC ----------
await t("loan TBC: member requests a loan with no return date", assertSucceeds(setDoc(doc(mem, "loans/L19"), { status: "requested", requestedByUid: "mem", assigned: [], returnDate: "", returnTbc: true, items: [] })));
await t("loan TBC: someone else can't set the date", assertFails(updateDoc(doc(mem2, "loans/L3"), { returnDate: "2026-12-01", returnTbc: false, history: [] })));
await t("loan TBC: borrower can't change anything else with it", assertFails(updateDoc(doc(mem, "loans/L3"), { returnDate: "2026-12-01", returnTbc: false, status: "returned" })));
await t("loan TBC: date must be a real date", assertFails(updateDoc(doc(mem, "loans/L3"), { returnDate: "soon", returnTbc: false })));
await t("loan TBC: borrower sets the return date later", assertSucceeds(updateDoc(doc(mem, "loans/L3"), { returnDate: "2026-12-01", returnTbc: false, history: [{ status: "collected" }] })));
await t("loan TBC: once dated, the borrower can't move it again", assertFails(updateDoc(doc(mem, "loans/L3"), { returnDate: "2027-01-01", returnTbc: false })));

// ---------- v5.4: Admin tools for chosen Co-Admins ----------
const condList2 = { list: [{ name: "Upgraded", short: "Upgr", color: "orange", retired: false }], updatedAt: "t", updatedBy: "c@x.com" };
await t("tools: Co-Admin with 'Edit asset conditions' saves the list", assertSucceeds(setDoc(doc(as("coCond"), "settings/conditions"), condList2)));
await t("tools: Co-Admin without it can't", assertFails(setDoc(doc(as("coPw"), "settings/conditions"), condList2)));
await t("tools: a Member ticked for it still can't", assertFails(setDoc(doc(as("memTool"), "settings/conditions"), condList2)));
await t("tools: conditions right doesn't open branding", assertFails(setDoc(doc(as("coCond"), "settings/app"), { appName: "X" })));
await t("tools: Co-Admin with 'Reset passwords' lists active people", assertSucceeds(getDocs(query(collection(as("coPw"), "users"), where("status", "==", "active")))));
await t("tools: ... and reads the active people copy", assertSucceeds(getDoc(doc(as("coPw"), "peopleCopy/active"))));
await t("tools: Co-Admin flags a member for a password reset", assertSucceeds(updateDoc(doc(as("coPw"), "users/mem3"), { mustChangePassword: true, tempPasswordSetAt: "t", tempPasswordSetBy: "copw@x.com" })));
await t("tools: ... but can not take the flag off again (only the person can, or an Admin)", assertFails(updateDoc(doc(as("coPw"), "users/mem3"), { mustChangePassword: false })));
await t("tools: can't flag an Admin", assertFails(updateDoc(doc(as("coPw"), "users/admin2"), { mustChangePassword: true })));
await t("tools: can't flag a pending sign-up", assertFails(updateDoc(doc(as("coPw"), "users/pend"), { mustChangePassword: true })));
await t("tools: can't change anything else on the profile", assertFails(updateDoc(doc(as("coPw"), "users/mem3"), { mustChangePassword: true, role: "Co-Admin" })));
await t("tools: Co-Admin without the right can't flag anyone", assertFails(updateDoc(doc(as("coCond"), "users/mem3"), { mustChangePassword: true })));
await t("tools: a Member ticked for it can't flag anyone", assertFails(updateDoc(doc(as("memTool"), "users/mem3"), { mustChangePassword: true })));

// v5.18: rack positions. A read-only Co-Admin may set only the position (unless the right is ticked off); a Member never.
await t("rack position: read-only Co-Admin can arrange", assertSucceeds(updateDoc(doc(coRO, "inventory/spk1"), { rackPos: 3, updatedAt: "now", updatedBy: "coro@x.com" })));
await t("rack position: take out with 0", assertSucceeds(updateDoc(doc(coRO, "inventory/spk1"), { rackPos: 0, updatedAt: "now", updatedBy: "coro@x.com" })));
await t("rack position: nothing else may change with it", assertFails(updateDoc(doc(coRO, "inventory/spk1"), { rackPos: 3, model: "HACK", updatedAt: "now", updatedBy: "coro@x.com" })));
await t("rack position: must be a whole number 0-999", assertFails(updateDoc(doc(coRO, "inventory/spk1"), { rackPos: 1000, updatedAt: "now", updatedBy: "coro@x.com" })));
await t("rack position: not a negative or text", assertFails(updateDoc(doc(coRO, "inventory/spk1"), { rackPos: "top", updatedAt: "now", updatedBy: "coro@x.com" })));
await t("rack position: right unticked, Co-Admin can't", assertFails(updateDoc(doc(as("coNoArr"), "inventory/spk1"), { rackPos: 2, updatedAt: "now", updatedBy: "conoarr@x.com" })));
await t("rack position: a Member can't", assertFails(updateDoc(doc(mem, "inventory/spk1"), { rackPos: 2, updatedAt: "now", updatedBy: "mem@x.com" })));
await t("rack position: Admin can", assertSucceeds(updateDoc(doc(as("primary"), "inventory/spk1"), { rackPos: 2, updatedAt: "now", updatedBy: "primary@x.com" })));

// ===== v6.4 (change 1): old CSV re-imports =====
// Its rules checks go between this line and the "end" line.
// A repeat import now sends `update` with only the file's columns that differ, plus updatedAt / updatedBy, and
// softwareAt / ipsAt when Software / IPs change. Rows not in yet are still `set` on a new id.
{
    const V64 = { category: "Consoles", model: "CL5", serialNo: "YS1", itemLocation: "Bay 1", remarks: "-", condition: "Available",
        software: "V2.14.1 Console OS", softwareAt: "2026-01-02", ips: "192.168.1.20 Control", ipsAt: "2026-01-03", rackPos: 3, faultyQty: 0, updatedAt: "t0", updatedBy: "x" };
    await env.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore();
        for (const id of ["imp64a", "imp64b", "imp64c"]) await setDoc(doc(db, `inventory/${id}`), V64);
        // a Co-Admin with the import and add ticks who may not edit Item Location or Software
        await setDoc(doc(db, "users/co64"), prof("co64@x.com", "Co-Admin", { editCols: ALL.filter(k => k !== "itemLocation" && k !== "software") }));
        // a Co-Admin limited to some categories (sees Wired Mics only; editCats [] = no extra limit)
        await setDoc(doc(db, "users/co64cat"), prof("co64cat@x.com", "Co-Admin", { viewCats: ["Wired Mics"], editCats: [] }));
    });
    const ad = as("primary"), co64 = as("co64"), coCat = as("co64cat");
    const stamp = by => ({ updatedAt: "t1", updatedBy: by });
    await t("v6.4 import: Admin's update of the changed columns is accepted",
        assertSucceeds(updateDoc(doc(ad, "inventory/imp64a"), { itemLocation: "Bay 2", ...stamp("primary@x.com") })));
    await t("v6.4 import: Admin's Software change with its date is accepted",
        assertSucceeds(updateDoc(doc(ad, "inventory/imp64a"), { software: "V2.15 Console OS", softwareAt: "t1", ...stamp("primary@x.com") })));
    await t("v6.4 import: Co-Admin (import + add ticks, all columns) updates Location, Remarks, Software, IPs and their dates",
        assertSucceeds(updateDoc(doc(co, "inventory/imp64b"), { itemLocation: "Bay 2", remarks: "Checked", software: "V3", softwareAt: "t1", ips: "10.0.0.1 Desk", ipsAt: "t1", ...stamp("co@x.com") })));
    await t("v6.4 import: ...the rack position and fault count it didn't send are still there",
        (async () => { const d = (await getDoc(doc(co, "inventory/imp64b"))).data(); if (d.rackPos !== 3 || d.faultyQty !== 0 || d.serialNo !== "YS1") throw new Error("lost"); })());
    await t("v6.4 import: Co-Admin's update of a column they may edit is accepted",
        assertSucceeds(updateDoc(doc(co64, "inventory/imp64c"), { remarks: "Checked", ...stamp("co64@x.com") })));
    await t("v6.4 import: a column they may not edit is refused (the app leaves it as it is)",
        assertFails(updateDoc(doc(co64, "inventory/imp64c"), { itemLocation: "Bay 2", ...stamp("co64@x.com") })));
    await t("v6.4 import: ...and so is a save that mixes it with columns they may edit",
        assertFails(updateDoc(doc(co64, "inventory/imp64c"), { remarks: "Again", itemLocation: "Bay 2", ...stamp("co64@x.com") })));
    await t("v6.4 import: Software they may not edit is refused, with or without its date (the app leaves it)",
        Promise.all([assertFails(updateDoc(doc(co64, "inventory/imp64c"), { software: "V9", softwareAt: "t2", ...stamp("co64@x.com") })),
            assertFails(updateDoc(doc(co64, "inventory/imp64c"), { softwareAt: "t2", ...stamp("co64@x.com") }))]));
    await t("v6.4 import: the v6.2 whole-record save over an asset with a rack position is refused for a Co-Admin (why v6.2 repeat imports failed for them)",
        assertFails(setDoc(doc(co, "inventory/imp64c"), { category: "Consoles", model: "CL5", serialNo: "YS1", itemLocation: "Bay 1", remarks: "-", condition: "Available", software: "", ips: "", ...stamp("co@x.com") })));
    await t("v6.4 import: a new row (set on a new id, with Software and its date) is accepted for that Co-Admin",
        assertSucceeds(setDoc(doc(co64, "inventory/imp64new"), { kind: "detailed", category: "Consoles", model: "CL5", serialNo: "YS9", software: "V1", softwareAt: "t1", ...stamp("co64@x.com") })));
    await t("v6.4 import: someone limited to some categories can't write over an asset in a category they can't see",
        assertFails(setDoc(doc(coCat, "inventory/imp64c"), { kind: "detailed", category: "Wired Mics", model: "CL5", ...stamp("co64cat@x.com") })));
}
// ----- end of the v6.4 rules checks -----

// ===== v6.5 (change 2): two bookers at once =====
// Its rules checks go between this line and the "end" line.
// Booking saves now send list changes (arrayUnion / arrayRemove) and some read a record inside the save (one transaction).
// They go through the app's real code: store.js commitReadTx (read steps) and Bundles.toFs (markers), with the ops built by
// jobs.js's own jobCrewOp / dayStateOp. The rules are unchanged: they judge the record as it will be after the write.
const V5 = await (async () => {
    const S = new Function("Bundles", "ReadStats", "location", readFileSync(new URL("../public/js/store.js", import.meta.url), "utf8") + "\nreturn { commitReadTx, fvToFs };")(B, { add() {} }, { search: "" });
    const js = readFileSync(new URL("../public/js/jobs.js", import.meta.url), "utf8");
    const fn = name => { const i = js.indexOf("function " + name + "("); let d = 0; for (let k = js.indexOf("{", i); ; k++) { if (js[k] === "{") d++; if (js[k] === "}" && !--d) return js.slice(i, k + 1); } };
    const gone = js.match(/^const SHOW_GONE = .*$/m)[0];
    const dayState = (doc, day) => !doc ? "" : (doc.conf || []).includes(day) ? "C" : (doc.soft || []).includes(day) ? "S" : (doc.avail || []).includes(day) ? "A" : "";
    const ops = new Function("Fv", "uniq", "myEmail", "nowIso", "dayState", "jobShowCrewOps", "availMonth",
        `${gone}\n${fn("jobCrewOp")}\n${fn("dayStateOp")}\nreturn { jobCrewOp, dayStateOp };`)(
        B.Fv, a => [...new Set(a.filter(Boolean))], () => "booker@x.com", () => new Date().toISOString(), dayState,
        // shows.js jobShowCrewOps: only a show with a sign-out list still out has one to keep in step (here V5A)
        (jobId, crewUids) => jobId === "V5A" ? [{ op: "update", col: "shows", id: "job_" + jobId, data: { crewUids: crewUids.slice(), updatedAt: "t", updatedBy: "booker@x.com" } }] : [], "2026-11");
    // what store.js does with a list without a read step: one batch, markers as Firestore transforms
    const batch = async (who, list) => { const b = who.batch(); list.forEach(o => { const ref = who.collection(o.col).doc(o.id), data = S.fvToFs(o.data, NS);
        if (o.op === "set") b.set(ref, data); else if (o.op === "merge") b.set(ref, data, { merge: true }); else if (o.op === "update") b.update(ref, data); else b.delete(ref); }); await b.commit(); };
    // Each booker saves under their own name, as in the app: two people with one name, saving in the same millisecond, look like one person's save sent twice.
    const names = new Map(), named = (who, list) => { if (!names.has(who)) names.set(who, `booker${names.size}@x.com`); const by = o => o.data && o.data.updatedBy ? { ...o, data: { ...o.data, updatedBy: names.get(who) } } : o;
        return list.map(o => o.op === "read" ? { ...o, build: d => (o.build(d) || []).map(by) } : by(o)); };
    const save = (who, l) => ((list = named(who, l)) => list.some(o => o.op === "read") ? S.commitReadTx(who, NS, list) : batch(who, list))();
    return { ...ops, save };
})();
const FV = B.Fv;
const v5row = (uid, d) => ({ uid, name: uid, casualId: "", doc: d ? { id: `${uid}_2026-11`, ...d } : null });
const v5job = (title, crewUids) => ({ kind: "show", date: "2026-11-10", month: "2026-11", title, start: "14:00", end: "17:00", venue: "LT1", manpower: [],
    crew: crewUids.map(u => ({ uid: u, name: u, role: "ST" })), crewUids });
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "avail/mem_2026-11"), { uid: "mem", month: "2026-11", name: "M", casualId: "C1", avail: ["09", "10", "11", "12"], soft: [], conf: ["12"], withdrawn: [] });
    await setDoc(doc(db, "jobs/V5A"), v5job("V5 Show A", []));
    await setDoc(doc(db, "jobs/V5B"), v5job("V5 Show B", ["mem2"]));
    await setDoc(doc(db, "shows/job_V5A"), { title: "V5", titleLower: "v5", showDate: "2026-11-10", venue: "LT1", jobId: "V5A", crewUids: [], createdByUid: "co", status: "out", items: [], missingCount: 0, history: [] });
    await setDoc(doc(db, "avail/mem2_2026-11"), { uid: "mem2", month: "2026-11", name: "", casualId: "", avail: ["10"], soft: ["10"], conf: [], withdrawn: [] });
});
const v5mem = await raw("avail/mem_2026-11");
// Reads inside a save need read permission on each record read.
await t("v6.5: a booker may read another person's month record (read inside a booking save)", assertSucceeds(getDoc(doc(coRO, "avail/mem_2026-11"))));
await t("v6.5: ...and a month record that doesn't exist yet", assertSucceeds(getDoc(doc(coRO, "avail/mem3_2026-11"))));
await t("v6.5: a booker may read a show inside a save (also one deleted meanwhile)", assertSucceeds(coRO.runTransaction(async tx => {
    await tx.get(coRO.collection("jobs").doc("V5A")); await tx.get(coRO.collection("jobs").doc("V5GONE")); await tx.get(coRO.collection("avail").doc("mem3_2026-11")); })));
await t("v6.5: a member's own day saves read nothing inside the save; they may still read their own record", assertSucceeds(getDoc(doc(mem, "avail/mem_2026-11"))));
await t("v6.5: a member can't read someone else's record inside a save", assertFails(mem.runTransaction(async tx => { await tx.get(mem.collection("avail").doc("mem2_2026-11")); })));
// Booker writes: the same shapes jobs.js builds
await t("v6.5: two bookers book different days for one person from the same old copy: both stay", (async () => {
    await Promise.all([V5.save(coRO, [V5.dayStateOp(v5row("mem", v5mem), "09", "S", "2026-11")]), V5.save(as("coCond"), [V5.dayStateOp(v5row("mem", v5mem), "10", "C", "2026-11")])]);
    const d = await raw("avail/mem_2026-11");
    if (!d.soft.includes("09") || !d.conf.includes("10") || !d.conf.includes("12") || d.avail.length !== 4) throw new Error(JSON.stringify(d));
})());
await t("v6.5: a booking that must find the day free reads the month inside the save (K5) and passes the rules", assertSucceeds(V5.save(coRO, [V5.dayStateOp(v5row("mem", v5mem), "11", "S", "2026-11", true)])));
await t("v6.5: booking someone with no month record yet creates it inside the save (B8)", (async () => {
    await assertSucceeds(V5.save(coRO, [V5.dayStateOp(v5row("mem3", null), "10", "S", "2026-11")]));
    const d = await raw("avail/mem3_2026-11");
    if (!d || d.soft.join() !== "10" || d.uid !== "mem3") throw new Error(JSON.stringify(d));
})());
await t("v6.5: two bookers add different people to one show at once: both stay, and its sign-out list matches", (async () => {
    await Promise.all([V5.save(coRO, [V5.jobCrewOp("V5A", "mem", { uid: "mem", name: "M", casualId: "C1", role: "ST" })]),
        V5.save(as("coCond"), [V5.jobCrewOp("V5A", "mem2", { uid: "mem2", name: "N", casualId: "", role: "SE" })])]);
    const j = await raw("jobs/V5A"), s = await raw("shows/job_V5A");
    if (j.crewUids.length !== 2 || j.crew.length !== 2 || s.crewUids.join() !== j.crewUids.join()) throw new Error(JSON.stringify({ j: j.crewUids, s: s.crewUids }));
})());
await t("v6.5: taking someone off a show clears their stored day when their month isn't loaded (B8)", (async () => {
    await assertSucceeds(V5.save(coRO, [V5.jobCrewOp("V5B", "mem2", null), V5.dayStateOp(v5row("mem2", null), "10", "", "2026-11")]));
    const d = await raw("avail/mem2_2026-11");
    if (d.soft.length || !d.avail.includes("10") || (await raw("jobs/V5B")).crewUids.length) throw new Error(JSON.stringify(d));
})());
await t("v6.5: the show editor's role change on the stored crew passes the rules", assertSucceeds(V5.save(coRO, [{ op: "read", reads: [["jobs", "V5A"]],
    build: ([d]) => [{ op: "update", col: "jobs", id: "V5A", data: { notes: "x", crew: d.crew.map(c => ({ ...c, role: "SE" })), updatedAt: "t", updatedBy: "coro@x.com" } }] }])));
await t("v6.5: deleting a show read inside the save (K4) passes the rules", assertSucceeds(V5.save(coRO, [{ op: "read", reads: [["jobs", "V5B"]], build: ([d]) => d ? [{ op: "delete", col: "jobs", id: "V5B" }] : [] }])));
await t("v6.5: two bookers ticking crew roles for one person at once: both stay", (async () => {
    const tick = (who, r) => V5.save(who, [{ op: "merge", col: "crewRoles", id: "all", data: { roles: { mem: FV.union(r) }, updatedAt: "t", updatedBy: "booker" } }]);
    await Promise.all([tick(coRO, "V5X"), tick(as("coCond"), "V5Y")]);
    const r = (await raw("crewRoles/all")).roles.mem;
    if (!r.includes("V5X") || !r.includes("V5Y")) throw new Error(r.join());
})());
// Still refused where it was refused before
await t("v6.5: a member can't add people to a show, even read inside the save", assertFails(V5.save(mem, [V5.jobCrewOp("V5A", "mem", { uid: "mem", name: "M", role: "ST" })])));
await t("v6.5: a member can't book themselves with a list change", assertFails(V5.save(mem, [V5.dayStateOp(v5row("mem", v5mem), "10", "S", "2026-11")])));
await t("v6.5: a member can't tick crew roles with a list change", assertFails(V5.save(mem, [{ op: "merge", col: "crewRoles", id: "all", data: { roles: { mem: FV.union("SE") } } }])));
await t("v6.5: a booker still can't rename people through a booking save", assertFails(V5.save(coRO, [{ op: "update", col: "avail", id: "mem_2026-11", data: { soft: FV.union("11"), name: "X" } }])));
await t("v6.5: someone without booking rights can't book with a list change", assertFails(V5.save(as("coPw"), [V5.dayStateOp(v5row("mem", v5mem), "11", "C", "2026-11")])));
// Member writes: availability.js saveMine sends only the days changed, with the member's own name stamp
const v5me = { name: "M", casualId: "C1", updatedAt: "t", updatedBy: "mem@x.com" };
await t("v6.5: a member adds a free day as a list change while keeping a booker's bookings", (async () => {
    await assertSucceeds(V5.save(mem, [{ op: "update", col: "avail", id: "mem_2026-11", data: { avail: FV.union("20"), times: { "20": "09:00-18:00" }, ...v5me } }]));
    const d = await raw("avail/mem_2026-11");
    if (!d.avail.includes("20") || !d.soft.includes("09") || !d.conf.includes("10")) throw new Error(JSON.stringify(d));
})());
await t("v6.5: a member withdraws from one soft day as list changes", assertSucceeds(V5.save(mem, [{ op: "update", col: "avail", id: "mem_2026-11",
    data: { avail: FV.remove("09"), soft: FV.remove("09"), withdrawn: FV.union("09"), ...v5me, updatedAt: nowT() } }])));
await t("v6.5: a member can't drop a confirmed day with a list change", assertFails(V5.save(mem, [{ op: "update", col: "avail", id: "mem_2026-11", data: { avail: FV.remove("10"), ...v5me } }])));
await t("v6.5: a member can't add a soft booking for themselves with a list change", assertFails(V5.save(mem, [{ op: "update", col: "avail", id: "mem_2026-11", data: { soft: FV.union("20"), ...v5me } }])));
await t("v6.5: a member can't hide a withdrawal with a list change", assertFails(V5.save(mem, [{ op: "update", col: "avail", id: "mem_2026-11", data: { withdrawn: FV.remove("09"), ...v5me } }])));
await t("v6.5: a member can't change someone else's month with a list change", assertFails(V5.save(mem, [{ op: "update", col: "avail", id: "mem2_2026-11", data: { avail: FV.union("21"), ...v5me } }])));
// ----- end of the v6.5 rules checks -----

// ===== v6.8 (change 5: big saves and stock sync) rules checks =====
// B6: a Member's fault report over 12 assets goes through the app's real save code (bundles.js commitTx) in parts that
// each pass the rules: every asset travels with its own ticket. (v6.7 sent 10 assets first and all tickets last: refused.)
{
    const ids = Array.from({ length: 12 }, (_, i) => "fr" + i);
    await env.withSecurityRulesDisabled(async c => {
        const db = c.firestore();
        for (const id of ids) await setDoc(doc(db, "inventory/" + id), { category: "Speakers", model: "UPQ", serialNo: id, condition: "Available" });
    });
    const report = who => ids.flatMap((id, i) => [
        { op: "set", col: "maintenance", id: "frt" + i, data: { stage: "request", assetId: id, requestedByUid: who } },
        { op: "update", col: "inventory", id, data: { condition: "Faulty", faultStatus: "pending", condBefore: "Available", wfCol: "maintenance", wfRef: "frt" + i, wfStep: "request:1", updatedAt: "t", updatedBy: "mem@x.com" } },
        { op: "set", col: "logs", id: "frl" + i, data: { at: nowT(), ticketId: "frt" + i, assetLabel: "UPQ", category: "Speakers", action: "Maintenance request", assetId: id, byUid: who, by: "mem@x.com", byName: "M", note: "", changes: [] } }]);
    await t("v6.8 B6: a member's 12-asset fault report is saved in parts that each pass the rules", (async () => {
        await assertSucceeds(save(mem, report("mem")));
        for (const id of ids) if ((await raw("inventory/" + id)).condition !== "Faulty") throw new Error(id + " not saved");
        const m = await raw("invMeta/changes"), b = await raw("invBundles/" + Object.keys(m.bundles).find(k => m.bundles[k].cat === "Speakers"));
        if (!ids.every(id => b.items[id] && b.items[id].condition === "Faulty")) throw new Error("bundle copy not in step");
    })());
    // The shape v6.7 sent first (assets whose tickets come in a later part) is refused, which is why the parts changed.
    await t("v6.8 B6: assets sent without their new tickets are refused (the v6.7 first part)", (async () => {
        await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); for (const id of ids.slice(0, 2)) await updateDoc(doc(db, "inventory/" + id), { condition: "Available", faultStatus: "" }); });
        const first = report("mem").filter(o => o.col === "inventory" && ["fr0", "fr1"].includes(o.id)).map(o => ({ ...o, data: { ...o.data, wfRef: "frx" + o.id, wfStep: "request:2" } }));
        await assertFails(save(mem, first));
    })());
}
// ----- end of the v6.8a rules checks -----

// ===== v6.8 (change 6: opening and redraw) rules checks =====
// R4: the bounded own lists a Member now starts, and the Load older reads, are allowed; someone else's are not.
const OPEN_ST = ["request", "confirmed", "repairing"], OPEN_LN = ["requested", "approved", "collected", "returnRequested"];
await t("v6.8 R4: member lists own open tickets", assertSucceeds(getDocs(query(collection(mem, "maintenance"), where("requestedByUid", "==", "mem"), where("stage", "in", OPEN_ST)))));
await t("v6.8 R4: member can't list someone else's open tickets", assertFails(getDocs(query(collection(mem, "maintenance"), where("requestedByUid", "==", "mem2"), where("stage", "in", OPEN_ST)))));
await t("v6.8 R4: member lists own open loans", assertSucceeds(getDocs(query(collection(mem, "loans"), where("requestedByUid", "==", "mem"), where("status", "in", OPEN_LN)))));
await t("v6.8 R4: member loads own finished loans", assertSucceeds(getDocs(query(collection(mem, "loans"), where("requestedByUid", "==", "mem"), where("status", "in", ["returned", "rejected", "cancelled"])))));
await t("v6.8 R4: member can't load everyone's finished loans", assertFails(getDocs(query(collection(mem, "loans"), where("status", "in", ["returned", "rejected", "cancelled"])))));
await t("v6.8 R4: member reads one own loan that just closed", assertSucceeds(getDoc(doc(mem, "loans/L1"))));
await t("v6.8 R4: member lists own reports of the last 90 days", assertSucceeds(getDocs(query(collection(mem, "discrepancies"), where("byUid", "==", "mem"), where("at", ">=", "2026-09-16")))));
await t("v6.8 R4: member can't list someone else's reports", assertFails(getDocs(query(collection(mem, "discrepancies"), where("byUid", "==", "mem2"), where("at", ">=", "2026-09-16")))));
await t("v6.8 R4: member lists own recent sign-outs", assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "==", ""), where("showDate", ">=", "2026-10-16")))));
await t("v6.8 R4: member lists own sign-outs still out", assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "==", ""), where("status", "==", "out")))));
await t("v7.3.4: ...and with them the shared lists they started, of the open months", assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "in", ["", "2026-10", "2026-11", "2026-12"]), where("showDate", ">=", "2026-10-16")))));
await t("v7.3.4: ...the same for what is still out, and for older ones", Promise.all([assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "in", ["", "2026-10", "2026-11"]), where("status", "==", "out")))),
    assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "in", ["2026-08", "2026-09", "2026-10"]))))]));
await t("v7.3.4: ...never with a hidden month in the question", assertFails(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "in", ["", "2026-12", "2027-09"]), where("showDate", ">=", "2026-10-16")))));
await t("v6.8 R4: member loads own older sign-outs", assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem"), where("month", "==", ""), where("showDate", "<", "2026-10-16")))));
await t("v6.8 R4: member loads their shows' older crew lists", assertSucceeds(getDocs(query(collection(mem, "shows"), where("crewUids", "array-contains", "mem"), where("month", "in", ["2026-08", "2026-09", "2026-10"])))));
await t("v6.8 R4: member can't load someone else's older sign-outs", assertFails(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem2"), where("showDate", "<", "2026-10-16")))));
await t("v6.8 R4: member reads reminders naming them from this month on", assertSucceeds(getDocs(query(collection(mem, "reminders"), where("uids", "array-contains", "mem"), where("month", ">=", "2026-11")))));
await t("v6.8 R4: member can't read reminders naming someone else", assertFails(getDocs(query(collection(mem, "reminders"), where("uids", "array-contains", "mem2"), where("month", ">=", "2026-11")))));
// H12: an Admin follows pending sign-ups live; nobody else may run that listener.
await t("v6.8 H12: admin lists pending sign-ups", assertSucceeds(getDocs(query(collection(as("admin2"), "users"), where("status", "==", "pending")))));
await t("v6.8 H12: a Co-Admin (bookings, password tool) can't list pending sign-ups", assertFails(getDocs(query(collection(co, "users"), where("status", "==", "pending")))));
await t("v6.8 H12: a member can't list pending sign-ups", assertFails(getDocs(query(collection(mem, "users"), where("status", "==", "pending")))));
await t("v6.8 H12: a pending sign-up can't list the other sign-ups", assertFails(getDocs(query(collection(as("pend"), "users"), where("status", "==", "pending")))));
// ----- end of the v6.8b rules checks -----

// ===== v6.8 (change 7: check rounds, rack and backup) rules checks =====
// B5: a big finished round's lines go in part records (auditLines/{roundId}_{n}) written in the same batch that closes it.
const c7line = (i, checked) => ({ id: "asset" + String(i).padStart(15, "0"), label: "SM58 #" + i + " (Internal 10" + i + ")", model: "Shure SM58 Vocal Microphone",
    category: "Wired Mics", location: "Rack " + (i % 40) + " / Drawer " + (i % 7), condition: "Available", qty: 1, checked,
    by: checked ? "Farah Binte Abdullah" : "", at: checked ? "2026-11-20T09:15:00.000Z" : "" });
const c7lines = n => Array.from({ length: n }, (_, i) => c7line(i, i % 3 !== 0));
const c7big = c7lines(5000);
const c7bytes = Buffer.byteLength(JSON.stringify(c7big));
// cut as the app cuts them (rack.js splitLines: 600 KB of JSON per part)
const c7split = items => { const parts = [[]]; let size = 0; items.forEach(i => { const b = Buffer.byteLength(JSON.stringify(i)) + 1;
    if (size + b > 600000 && parts[parts.length - 1].length) { parts.push([]); size = 0; } parts[parts.length - 1].push(i); size += b; }); return parts; };
await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put("users/coDelNo", prof("codelno@x.com", "Co-Admin", { perm: permWith(CO, { check: { deleteHistory: false } }) }));
    for (const id of ["C7a", "C7b", "C7c", "C7d", "C7e"]) await put("audits/" + id, { status: "open", venue: "Warehouse", name: "Nov", shards: 1 });
    await put("checkTicks/C7a_0", { roundId: "C7a", shard: 0, ticks: {}, last: "" });
    await put("audits/C7old", { status: "closed", venue: "Warehouse", name: "Oct", closedAt: "2026-10-30T10:00:00Z", summary: { total: 1, checked: 1, parts: 1 } });
    await put("auditLines/C7old_0", { roundId: "C7old", part: 0, items: [c7line(1, true)] });
});
const c7rejects = async (p, re) => { try { await p; } catch (e) { if (re.test(String(e.message))) return; throw new Error("refused for another reason: " + e.message); } throw new Error("was accepted"); };
const c7finish = (who, rid, parts, extra = {}) => {
    const b = writeBatch(who);
    b.update(doc(who, "audits/" + rid), { status: "closed", closedAt: "2026-11-20T10:00:00Z", summary: { total: 5000, checked: 3333, discrepancies: 0, parts: parts.length }, ...extra });
    parts.forEach((p, n) => b.set(doc(who, `auditLines/${rid}_${n}`), { roundId: rid, part: n, items: p }));
    b.delete(doc(who, `checkTicks/${rid}_0`));
    return b.commit();
};
await t(`v6.8c B5 bug: a 5,000-asset round with its lines inside the record can't be finished (${Math.round(c7bytes / 1024)} KB > 1 MiB)`,
    c7rejects(updateDoc(doc(co, "audits/C7a"), { status: "closed", closedAt: "2026-11-20T10:00:00Z", summary: { total: 5000, checked: 3333, discrepancies: 0, items: c7big } }),
        /maximum|too large|exceeds|size/i));
await t(`v6.8c B5: the same round finishes with its lines in ${c7split(c7big).length} part records, in one batch`, assertSucceeds(c7finish(co, "C7a", c7split(c7big))));
await t("v6.8c B5: history readers read the parts", assertSucceeds(getDoc(doc(co, "auditLines/C7a_1")).then(d => { if (!d.data().items.length) throw new Error("empty part"); })));
await t("v6.8c B5: members without check history can't read the parts", assertFails(getDoc(doc(mem, "auditLines/C7a_0"))));
await t("v6.8c B5: a part can't be written for a round that is not being finished in the same batch", assertFails(setDoc(doc(co, "auditLines/C7b_0"), { roundId: "C7b", part: 0, items: [] })));
await t("v6.8c B5: ...nor added to a round already finished", assertFails(setDoc(doc(co, "auditLines/C7old_1"), { roundId: "C7old", part: 1, items: [] })));
await t("v6.8c B5: ...nor changed afterwards", assertFails(updateDoc(doc(co, "auditLines/C7a_0"), { items: [] })));
await t("v6.8c B5: ...nor overwritten whole afterwards", assertFails(setDoc(doc(co, "auditLines/C7a_0"), { roundId: "C7a", part: 0, items: [] })));
await t("v6.8c B5: a part beyond the round's count is refused", assertFails(c7finish(co, "C7b", [[c7line(1, true)], [c7line(2, true)]], { summary: { total: 2, checked: 2, parts: 1 } })));
await t("v6.8c B5: a part under another round's id is refused", assertFails((() => { const b = writeBatch(co);
    b.update(doc(co, "audits/C7c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co, "auditLines/C7b_0"), { roundId: "C7c", part: 0, items: [] }); return b.commit(); })()));
await t("v6.8c B5: a part for another round than the one being finished is refused", assertFails((() => { const b = writeBatch(co);
    b.update(doc(co, "audits/C7c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co, "auditLines/C7b_0"), { roundId: "C7b", part: 0, items: [] }); return b.commit(); })()));
await t("v6.8c B5: a part with extra fields is refused", assertFails((() => { const b = writeBatch(co);
    b.update(doc(co, "audits/C7c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co, "auditLines/C7c_0"), { roundId: "C7c", part: 0, items: [], note: "x" }); return b.commit(); })()));
await t("v6.8c B5: a part whose number is text is refused", assertFails((() => { const b = writeBatch(co);
    b.update(doc(co, "audits/C7c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co, "auditLines/C7c_0"), { roundId: "C7c", part: "0", items: [] }); return b.commit(); })()));
await t("v6.8c B5: a batch that leaves the round open can't add parts", assertFails((() => { const b = writeBatch(co);
    b.update(doc(co, "audits/C7c"), { name: "x", summary: { parts: 1 } }); b.set(doc(co, "auditLines/C7c_0"), { roundId: "C7c", part: 0, items: [] }); return b.commit(); })()));
await t("v6.8c B5: ...while the same batch without the extras is accepted", assertSucceeds((() => { const b = writeBatch(co);
    b.update(doc(co, "audits/C7c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co, "auditLines/C7c_0"), { roundId: "C7c", part: 0, items: [] }); return b.commit(); })()));
await t("v6.8c B5: a member can't write parts (no check.rounds)", assertFails(c7finish(mem, "C7d", [[c7line(1, true)]], { summary: { total: 1, checked: 1, parts: 1 } })));
await t("v6.8c B5: a member can't delete parts", assertFails(deleteDoc(doc(mem, "auditLines/C7old_0"))));
await t("v6.8c B5: a Co-Admin without delete-history can't delete parts", assertFails(deleteDoc(doc(as("coDelNo"), "auditLines/C7old_0"))));
await t("v6.8c B5: deleting a round from History deletes its parts in the same batch", assertSucceeds((() => { const b = writeBatch(co);
    b.delete(doc(co, "audits/C7a")); c7split(c7big).forEach((p, n) => b.delete(doc(co, `auditLines/C7a_${n}`))); return b.commit(); })()));
// 12,000 assets: 6 parts in one batch, still under the rules' look-up limit (the emulator takes at most about 4 MB a request,
// so the planned 20,000 (about 5 MB, under Firestore's 10 MiB a batch) can't be tried here). Never waits more than 2 minutes.
const c7huge = c7split(c7lines(12000));
const c7timeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("no answer in " + ms / 1000 + " s")), ms))]);
await t(`v6.8c B5: a 12,000-asset round finishes in one batch (${c7huge.length} parts)`, c7timeout(assertSucceeds(c7finish(co, "C7e", c7huge, { summary: { total: 12000, checked: 8000, discrepancies: 0, parts: c7huge.length } })), 120000));
// The rules from before (the same file without the auditLines block): what the new app meets if it is uploaded first.
const c7oldRules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8").replace(/\n    \/\/ ---------- B5 \(v6\.8\):[\s\S]*?(?=\n    \/\/ ---------- ticks:)/, "\n");
await t("v6.8c B5: the old-rules copy really lacks the auditLines block (test set-up)", Promise.resolve().then(() => { if (/auditLines/.test(c7oldRules)) throw new Error("block not removed"); }));
const envOld = await initializeTestEnvironment({ projectId: "demo-showbase-oldrules", firestore: { rules: c7oldRules } });
await envOld.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/co"), prof("co@x.com", "Co-Admin"));
    for (const id of ["O1", "O2"]) await setDoc(doc(db, "audits/" + id), { status: "open", venue: "Warehouse", name: "Nov", shards: 1 });
});
const coOld = envOld.authenticatedContext("co", { email: "co@x.com", email_verified: true }).firestore();
await t("v6.8c B5 old rules: part records are refused as a whole batch", assertFails(c7finish(coOld, "O1", [[c7line(1, true)]], { summary: { total: 1, checked: 1, parts: 1 } })));
await t("v6.8c B5 old rules: ...nothing was saved, the round is still open", envOld.withSecurityRulesDisabled(async ctx => {
    if ((await getDoc(doc(ctx.firestore(), "audits/O1"))).data().status !== "open") throw new Error("half saved");
}));
await t("v6.8c B5 old rules: a round that fits is finished the old way (lines inside the round), as the app does", assertSucceeds(updateDoc(doc(coOld, "audits/O1"),
    { status: "closed", closedAt: "2026-11-20T10:00:00Z", summary: { total: 2000, checked: 1333, discrepancies: 0, items: c7lines(2000) } })));
await t("v6.8c P5 old and new rules: finishing a round someone else already finished is refused (the app then reads it once and names who)",
    assertFails(updateDoc(doc(coOld, "audits/O1"), { status: "closed", summary: { total: 1, checked: 1, items: [] } })));
await envOld.cleanup();
// ----- end of the v6.8c rules checks -----

// ===== v6.8 (change 8: small bugs and the rest) rules checks =====
// B1: a Co-Admin profile saved before v5.18 (no rack.arrange, no Calendar / Networks / Guides rows): the rules read the
// missing arrange tick as on and every other missing tick as off; small_fixes.test.cjs checks the screen reads it the same.
await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "users/coOld"), prof("coold@x.com", "Co-Admin", { editCols: [], perm: {
    catalogue: { view: true, addDetailed: true, addGeneral: true }, rack: { view: true }, avail: { view: true, edit: true, viewAll: true } } })));
const coOldProf = as("coOld");
await t("v6.8 B1: an older Co-Admin (no arrange tick stored) may arrange racks", assertSucceeds(updateDoc(doc(coOldProf, "inventory/spk1"), { rackPos: 4, updatedAt: "now", updatedBy: "coold@x.com" })));
await t("v6.8 B1: ...but a missing Delete tick is off", assertFails(deleteDoc(doc(coOldProf, "inventory/spk1"))));
await t("v6.8 B1: ...and a missing Networks tick is off", assertFails(setDoc(doc(coOldProf, "settings/networks"), netDoc)));
// ----- end of the v6.8d rules checks -----

// ----- v7.0 rules checks: softbook change alerts and each person's own small record -----
const alertDoc = (u, extra = {}) => ({ uid: u, name: "M", month: "2027-01", day: "05", titles: "ABC", at: nowT(), ...extra });
await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "bookings/mem_2027-01"), { uid: "mem", month: "2027-01", name: "M", casualId: "C1", soft: ["05"], conf: ["06"], withdrawn: [], shows: {}, updatedAt: "t", updatedBy: "x" }));
await t("v7.3.2: a softbook-change note needs a real soft booking (none that day)", assertFails(setDoc(doc(as("mem"), "alerts/a5"), alertDoc("mem", { day: "20" }))));
await t("v7.3.2: ...a confirmed day is no soft booking", assertFails(setDoc(doc(as("mem"), "alerts/a6"), alertDoc("mem", { day: "06" }))));
await t("v7.3.2: ...and the time is now", assertFails(setDoc(doc(as("mem"), "alerts/a7"), alertDoc("mem", { at: nowT(-600) }))));
await t("v7.3.2: no note about a month that is still hidden (the answer would tell them they are booked)", assertFails(setDoc(doc(as("mem"), "alerts/a1"), alertDoc("mem"))));
const openJan = on => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "settings/app"), { publishedMonths: on ? firebase.firestore.FieldValue.arrayUnion("2027-01") : firebase.firestore.FieldValue.arrayRemove("2027-01") }, { merge: true }));
await openJan(true);
await t("v7.0: a member can leave a softbook-change note under their own name", assertSucceeds(setDoc(doc(as("mem"), "alerts/a1"), alertDoc("mem"))));
await t("v7.0: ...but not under someone else's name", assertFails(setDoc(doc(as("mem"), "alerts/a2"), alertDoc("mem2"))));
await t("v7.0: ...nor with extra fields", assertFails(setDoc(doc(as("mem"), "alerts/a3"), alertDoc("mem", { sneaky: 1 }))));
await t("v7.0: ...nor with a bad month", assertFails(setDoc(doc(as("mem"), "alerts/a4"), alertDoc("mem", { month: "next" }))));
await openJan(false);
await t("v7.0: a member cannot read the notes", assertFails(getDoc(doc(as("mem"), "alerts/a1"))));
await t("v7.0: an Admin reads them", assertSucceeds(getDoc(doc(as("primary"), "alerts/a1"))));
await t("v7.0: a Co-Admin without the tick cannot read them", assertFails(getDoc(doc(as("co"), "alerts/a1"))));
await t("v7.0: a Co-Admin with the tick can", assertSucceeds(getDoc(doc(as("coAlert"), "alerts/a1"))));
await t("v7.0: ...and can list the recent ones", assertSucceeds(getDocs(query(collection(as("coAlert"), "alerts"), where("at", ">=", "2026-12-01")))));
await t("v7.0: notes are never edited", assertFails(updateDoc(doc(as("mem"), "alerts/a1"), { titles: "x" })));
await t("v7.0: only an Admin removes a note", assertFails(deleteDoc(doc(as("coAlert"), "alerts/a1"))) );
await t("v7.0: ...an Admin can", assertSucceeds(deleteDoc(doc(as("primary"), "alerts/a1"))));
await t("v7.0: a person writes and reads their own small record", assertSucceeds(setDoc(doc(as("co"), "prefs/co"), { dismissed: ["a1"] })) .then(() => assertSucceeds(getDoc(doc(as("co"), "prefs/co")))));
await t("v7.0: ...not someone else's", assertFails(setDoc(doc(as("co"), "prefs/coAlert"), { dismissed: [] })));
await t("v7.0: ...nor anything beyond its three fields", assertFails(setDoc(doc(as("co"), "prefs/co"), { dismissed: [], role: "Admin" })));
await t("v7.0: ...nor a list longer than 200", assertFails(setDoc(doc(as("co"), "prefs/co"), { dismissed: Array.from({ length: 201 }, (_, i) => "x" + i) })));
await t("v7.0: nobody else can read someone's record", assertFails(getDoc(doc(as("primary"), "prefs/co"))));
// ----- end of the v7.0 rules checks -----

// ---------- v7.3: hidden months, ticks saved together, a first save that looks before it writes ----------
const vJob = (month, crewUids) => ({ kind: "show", date: month + "-05", month, title: "V73", start: "14:00", end: "17:00", venue: "LT1", manpower: [], crew: crewUids.map(uid => ({ uid, name: uid, role: "ST" })), crewUids });
const draft = (uid, month, more = {}) => ({ uid, month, name: uid, casualId: "", soft: ["05"], conf: [], withdrawn: [], shows: {}, updatedAt: "now", updatedBy: "co@x.com", ...more });
const publish = months => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "settings/app"), { appName: "Showbase", publishedMonths: months }));
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "jobs/H27a"), vJob("2027-01", ["mem"]));
    await setDoc(doc(db, "jobs/H27b"), vJob("2027-02", ["mem", "mem2"]));
    await setDoc(doc(db, "bookings/mem_2027-02"), draft("mem", "2027-02"));
    await setDoc(doc(db, "avail/mem_2027-02"), { uid: "mem", month: "2027-02", name: "mem", avail: ["05"], soft: [], conf: [], updatedAt: "now" });
    await deleteDoc(doc(db, "avail/mem2_2026-11"));
});
await publish(["2027-01"]);
const myJobsIn = (who, uid, months) => getDocs(query(collection(who, "jobs"), where("crewUids", "array-contains", uid), where("month", "in", months)));
const myJobsOf = (who, uid, month) => getDocs(query(collection(who, "jobs"), where("crewUids", "array-contains", uid), where("month", "==", month)));
await t("v7.3: crew read their show in a published month", assertSucceeds(getDoc(doc(mem, "jobs/H27a"))));
await t("v7.3: crew can't read their show in a hidden month", assertFails(getDoc(doc(mem, "jobs/H27b"))));
await t("v7.3: months before 2027 need no publishing", assertSucceeds(myJobsOf(mem, "mem", "2026-11")));
await t("v7.3: crew list their shows of one published month", assertSucceeds(myJobsOf(mem, "mem", "2027-01")));
await t("v7.3: ...and of several open months at once", assertSucceeds(myJobsIn(mem, "mem", ["2026-11", "2026-12", "2027-01"])));
await t("v7.3: crew can't list a hidden month", assertFails(myJobsOf(mem, "mem", "2027-02")));
await t("v7.3: ...nor slip it in between open ones", assertFails(myJobsIn(mem, "mem", ["2026-11", "2027-02"])));
await t("v7.3: ...nor ask for all their shows at once and find it there", assertFails(getDocs(query(collection(mem, "jobs"), where("crewUids", "array-contains", "mem")))));
await t("v7.3: 'see every event' can't list a hidden month", assertFails(getDocs(query(collection(as("evAll"), "jobs"), where("month", "==", "2027-02")))));
await t("v7.3: ...a published one is fine", assertSucceeds(getDocs(query(collection(as("evAll"), "jobs"), where("month", "==", "2027-01")))));
// "See everyone's availability" without "Book people": a Co-Admin still sees hidden months, a Member only published ones
await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); for (const [id, role] of [["seesMem", "Member"], ["seesCo", "Co-Admin"]]) await setDoc(doc(db, "users/" + id), { email: id + "@x.com", displayName: id, casualId: "", role, status: "active", permV: 2, perm: { avail: { view: true, edit: true, viewAll: true } } }); });
for (const m of ["2027-01", "2027-02"]) for (const col of ["jobs", "bookings"]) {
    const ask = who => getDocs(query(collection(as(who), col), where("month", "==", m))), open = m === "2027-01";
    await t(`v7.3.2: a Member who sees everyone's availability: ${col} of a ${open ? "published" : "hidden"} month`, open ? assertSucceeds(ask("seesMem")) : assertFails(ask("seesMem")));
    await t(`v7.3.2: ...a Co-Admin with only that tick: ${col}`, assertSucceeds(ask("seesCo")));
}
await t("v7.3.2: ...the app's one question whether these rules are in place gets an answer", assertSucceeds(getDoc(doc(as("seesMem"), "bookings/check"))).then(() => assertFails(getDoc(doc(as("mem"), "bookings/check")))));
await t("v7.3.2: ...nor the saved copy of a hidden month's bookings", assertFails(getDoc(doc(as("seesMem"), "bookingMonths/2027-02"))));
await t("v7.3.2: ...nor one person's record in it", assertFails(getDoc(doc(as("seesMem"), "bookings/mem_2027-02"))));
// a booker who may not confirm: confirmed days saved out of date order are still "left as they are"
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "users/noConf"), { email: "noconf@x.com", displayName: "N", casualId: "", role: "Co-Admin", status: "active", permV: 2, perm: { avail: { view: true, viewAll: true, book: true, confirm: false } } });
    await setDoc(doc(db, "bookings/seesCo_2027-02"), draft("seesCo", "2027-02", { soft: [], conf: ["20", "25", "15"] }));
});
const noConf = conf => setDoc(doc(as("noConf"), "bookings/seesCo_2027-02"), draft("seesCo", "2027-02", { soft: ["10"], conf }));
await t("v7.3.2: without Confirm bookings, a soft booking beside confirmed days in any order", assertSucceeds(noConf(["15", "20", "25"])));
await t("v7.3.2: ...a confirmed day can't be added or dropped", assertFails(noConf(["15", "20", "25", "26"])).then(() => assertFails(noConf(["15", "20"]))));
await t("v7.3: a booker lists a hidden month", assertSucceeds(getDocs(query(collection(co, "jobs"), where("month", "==", "2027-02")))));
await t("v7.3: a booker edits a show in a hidden month", assertSucceeds(updateDoc(doc(co, "jobs/H27b"), { start: "15:00" })));
await t("v7.3: a member can't read their own kept-apart bookings", assertFails(getDoc(doc(mem, "bookings/mem_2027-02"))));
await t("v7.3: ...nor find them with a query", assertFails(getDocs(query(collection(mem, "bookings"), where("uid", "==", "mem")))));
await t("v7.3: ...nor write them", assertFails(setDoc(doc(mem, "bookings/mem_2027-02"), draft("mem", "2027-02"))));
await t("v7.3: ...but still reads their own free days of that month", assertSucceeds(getDoc(doc(mem, "avail/mem_2027-02"))));
await t("v7.3: a booker reads a month's kept-apart bookings", assertSucceeds(getDocs(query(collection(co, "bookings"), where("month", "==", "2027-02")))));
await t("v7.3: a booker keeps a booking apart", assertSucceeds(setDoc(doc(co, "bookings/mem2_2027-02"), draft("mem2", "2027-02"))));
await t("v7.3: ...in a published month too, in the same place", assertSucceeds(setDoc(doc(co, "bookings/mem2_2027-01"), draft("mem2", "2027-01"))));
await t("v7.3: ...nor in a month before 2027", assertFails(setDoc(doc(co, "bookings/mem2_2026-12"), draft("mem2", "2026-12"))));
await t("v7.3: ...nor under someone else's record name", assertFails(setDoc(doc(co, "bookings/mem_2027-02"), draft("mem2", "2027-02"))));
await t("v7.3: ...nor with extra fields", assertFails(setDoc(doc(co, "bookings/mem2_2027-02"), draft("mem2", "2027-02", { note: "x" }))));
await t("v7.3: only an Admin deletes a kept-apart record", assertFails(deleteDoc(doc(co, "bookings/mem2_2027-02"))));
await t("v7.3: a booker saves the grid's copy of a hidden month", assertSucceeds(setDoc(doc(co, "bookingMonths/2027-02"), { month: "2027-02", rows: {}, mark: nowT(), builtAt: nowT(), n: 0 })));
await t("v7.3: a member can't read that copy", assertFails(getDoc(doc(mem, "bookingMonths/2027-02"))));
await publish(["2027-01", "2027-02"]);
await t("v7.3: once published, crew read the show", assertSucceeds(getDoc(doc(mem, "jobs/H27b"))));
await t("v7.3.1: once published, the person reads their own bookings", assertSucceeds(getDoc(doc(mem, "bookings/mem_2027-02"))));
await t("v7.3.1: ...an answer also comes when there are none yet", assertSucceeds(getDoc(doc(as("lender"), "bookings/lender_2027-02"))));
await t("v7.3.1: ...never someone else's", assertFails(getDoc(doc(mem2, "bookings/mem_2027-02"))));
await t("v7.3.1: the person can't book themselves", assertFails(updateDoc(doc(mem, "bookings/mem_2027-02"), { conf: ["28"] })));
await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "bookings/mem_2027-01"), draft("mem", "2027-01", { soft: ["05"], conf: ["09"], shows: { "05": "P5", "09": "P9" } })));
await t("v7.3.4: a member can't take a confirmed day's show off their own booking", assertFails(updateDoc(doc(mem, "bookings/mem_2027-01"), { shows: { "05": "P5" }, updatedAt: nowT() })));
await t("v7.3.4: ...not together with a withdrawal from another day either", assertFails(updateDoc(doc(mem, "bookings/mem_2027-01"), { soft: [], withdrawn: ["05"], shows: {}, updatedAt: nowT() })));
await t("v7.3.4: ...nor put a show on the day they leave", (async () => { await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "bookings/mem_2027-01"), { shows: { "09": "P9" } })); try { await assertFails(updateDoc(doc(mem, "bookings/mem_2027-01"), { soft: [], withdrawn: ["05"], shows: { "05": "JUNK", "09": "P9" }, updatedAt: nowT() })); } finally { await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "bookings/mem_2027-01"), { shows: { "05": "P1", "09": "P9" } })); } })());
await t("v7.3.4: ...nor mark a confirmed day as withdrawn", assertFails(updateDoc(doc(mem, "bookings/mem_2027-01"), { withdrawn: ["09"], updatedAt: nowT() })));
await t("v7.3.4: ...the soft day alone goes, the confirmed one stays", assertSucceeds(updateDoc(doc(mem, "bookings/mem_2027-01"), { soft: [], withdrawn: ["05"], shows: { "09": "P9" }, updatedAt: nowT() })));
await env.withSecurityRulesDisabled(async c => { await deleteDoc(doc(c.firestore(), "bookings/mem_2027-01")); });
await t("v7.3.4: a withdrawal without the database's own time (it would stay hidden from the bookers) is refused", assertFails(updateRaw(doc(mem, "bookings/mem_2027-02"), { soft: [], withdrawn: draft("mem", "2027-02").soft, updatedAt: nowT() })));
await t("v7.3.4: ...and with a time of one's own", assertFails(updateDoc(doc(mem, "bookings/mem_2027-02"), { soft: [], withdrawn: draft("mem", "2027-02").soft, updatedAt: nowT(), chg: new Date("2026-10-01T00:00:00Z") })));
await t("v7.3.1: ...but can withdraw from a soft booking", assertSucceeds(updateDoc(doc(mem, "bookings/mem_2027-02"), { soft: [], withdrawn: draft("mem", "2027-02").soft, updatedAt: nowT() })));
await t("v7.3.1: a booking can't be put in the person's own month record any more", assertFails(updateDoc(doc(co, "avail/mem_2027-02"), { soft: ["27"] })));
await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "avail/mem_2027-02"), { avail: ["07"], soft: ["07"], withdrawn: [] }));
await t("v7.3.1: a soft booking still saved the old way can be withdrawn from", assertSucceeds(updateDoc(doc(mem, "avail/mem_2027-02"), { avail: [], soft: [], withdrawn: ["07"], updatedAt: nowT() })));
await t("v7.3.1: a crew member may ask whether a gear list was started (it wasn't)", assertSucceeds(getDoc(doc(mem, "shows/job_H27a"))));
await t("v7.3.1: ...and start it", assertSucceeds(setDoc(doc(mem, "shows/job_H27a"), { title: "V73", titleLower: "v73", showDate: "2027-01-05", venue: "LT1", createdByUid: "mem", status: "out", items: [{ name: "x", qty: 1, accounted: false }], missingCount: 0, history: [], jobId: "H27a", crewUids: ["mem"] })));
await t("v7.3.1: ...but still can't read someone else's list", assertFails(getDoc(doc(mem2, "shows/job_H27a"))));
await t("v7.3.1: no bookings record for a month before 2027 or after 2035", assertFails(setDoc(doc(co, "bookings/mem2_2036-01"), draft("mem2", "2036-01"))));
await t("v7.3.4: a tab from before this version is told that it is old", assertFails(getDoc(doc(mem, "release/rules-7-3-2"))));
// v7.3.2: one show per person per day. A show's crew can only grow by someone whose day is given to that show.
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "jobs/P1"), vJob("2027-03", []));
    await setDoc(doc(db, "jobs/P2"), vJob("2027-03", []));
    await setDoc(doc(db, "jobs/PM"), { ...vJob("2027-03", []), kind: "maint" });
    await setDoc(doc(db, "jobs/PO"), vJob("2026-12", []));
});
const crewOf = uids => ({ crew: uids.map(uid => ({ uid, name: uid, role: "ST" })), crewUids: uids });
const book = (job, uids, uid, shows, more = {}) => { const b = writeBatch(co); if (uid) b.set(doc(co, `bookings/${uid}_2027-03`), draft(uid, "2027-03", { shows })); b.update(doc(co, `jobs/${job}`), { ...crewOf(uids), ...more }); return b.commit(); };
await t("v7.3.2: nobody is put on a show without their day", assertFails(book("P1", ["mem"], null)));
await t("v7.3.2: ...nor with the day given to another show", assertFails(book("P1", ["mem"], "mem", { "05": "P2" })));
await t("v7.3.2: ...nor with another day", assertFails(book("P1", ["mem"], "mem", { "06": "P1" })));
await t("v7.3.2: a booking with its day goes through", assertSucceeds(book("P1", ["mem"], "mem", { "05": "P1" })));
await t("v7.3.2: the same person can't be put on a second show that day", assertFails(book("P2", ["mem"], null)));
await t("v7.3.2: ...nor by handing the taken day over", assertFails(book("P2", ["mem"], "mem", { "05": "P2" })));
await t("v7.3.2: a maintenance call may share the day", assertSucceeds(book("PM", ["mem"], null)));
await t("v7.3.2: ...but can't be turned into a show afterwards", assertFails(updateDoc(doc(co, "jobs/PM"), { kind: "show" })));
await t("v7.3.2: a show keeps its date", assertFails(updateDoc(doc(co, "jobs/P1"), { date: "2027-03-06" })));
await t("v7.3.2: ...and its month", assertFails(updateDoc(doc(co, "jobs/P1"), { month: "2027-04" })));
await t("v7.3.2: a show before 2027 can't be moved into it with its crew", assertFails(updateDoc(doc(co, "jobs/PO"), { date: "2027-03-05", month: "2027-03", ...crewOf(["mem2"]) })));
await t("v7.3.2: two people can't be slipped in at once", assertFails(book("P2", ["mem2", "lender"], "mem2", { "05": "P2" })));
await t("v7.3.2: other details of the show can be changed", assertSucceeds(updateDoc(doc(co, "jobs/P1"), { start: "16:00", title: "Renamed" })));
await t("v7.3.2: taken off, the day is free and another show can have them", assertSucceeds((async () => { await book("P1", [], "mem", {}); await book("P2", ["mem"], "mem", { "05": "P2" }); })()));
await t("v7.3.2: before 2027 nothing changes", assertSucceeds(updateDoc(doc(co, "jobs/PO"), crewOf(["mem2"]))));
await t("v7.3.2: a new show with its first person", assertSucceeds((async () => { const b = writeBatch(co); b.set(doc(co, "bookings/mem2_2027-03"), draft("mem2", "2027-03", { shows: { "05": "PN" } })); b.set(doc(co, "jobs/PN"), vJob("2027-03", ["mem2"])); await b.commit(); })()));
await t("v7.3.2: an approved person may ask for this version's rules", Promise.all([assertSucceeds(getDoc(doc(mem, "release/rules-7-3-7"))), assertSucceeds(getDoc(doc(mem, "release/rules-7-3-6")))]));       // the app before this one goes on meanwhile
await t("v7.3.2: ...not for any other name", assertFails(getDoc(doc(mem, "release/rules-9"))));
await t("v7.3.2: ...and a person with a temporary password may not", assertFails(getDoc(doc(as("tmp"), "release/rules-7-3-7"))));
await t("v7.3: a person may ask whether they have a record for a month yet", assertSucceeds(getDoc(doc(mem2, "avail/mem2_2026-11"))));
await t("v7.3: ...not whether someone else has", assertFails(getDoc(doc(mem2, "avail/mem_2026-11"))));

await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "audits/R73"), { status: "open", venue: "Warehouse", name: "v7.3", shards: 2 }));
const tk = (uid, more = {}) => ({ checked: true, at: "t", by: uid + "@x.com", byName: ({ mem: "M" })[uid] || uid, byUid: uid, ...more });
const group = (uid, ids, more = {}) => ({ roundId: "R73", shard: 0, last: ids[ids.length - 1], many: ids, ticks: Object.fromEntries(ids.map(i => [i, tk(uid)])), ...more });
const ten = Array.from({ length: 10 }, (_, i) => "g" + i);
await t("v7.3: ten ticks saved together, new record", assertSucceeds(tickSet(mem, "R73_0", group("mem", ten))));
await t("v7.3: ten more on the same record", assertSucceeds(tickSet(mem2, "R73_0", group("mem2", ten.map(x => "h" + x)))));
await t("v7.3: a single tick afterwards, as older pages save it", assertSucceeds(tickSet(mem, "R73_0", { roundId: "R73", shard: 0, last: "solo", ticks: { solo: tk("mem") } })));
await t("v7.3: eleven at once are refused", assertFails(tickSet(mem, "R73_0", group("mem", Array.from({ length: 11 }, (_, i) => "k" + i)))));
await t("v7.3: one tick in the group in someone else's name is refused", assertFails(tickSet(mem, "R73_0", group("mem", ["p1", "p2", "p3"], { ticks: { p1: tk("mem"), p2: tk("co"), p3: tk("mem") } }))));
await t("v7.3: a changed tick the group doesn't name is refused", assertFails(tickSet(mem, "R73_0", group("mem", ["q1", "q2"], { ticks: { q1: tk("mem"), q2: tk("mem"), hg3: tk("mem", { checked: false }) } }))));
await t("v7.3: the last group's names can't cover a later single save", assertFails(tickSet(mem, "R73_0", { roundId: "R73", shard: 0, last: "solo", ticks: { solo: tk("mem"), hg3: tk("co", { checked: false }) } })));
await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "audits/R73"), { status: "closed" }));
await t("v7.3: a group can't be saved into a finished round", assertFails(tickSet(mem, "R73_0", group("mem", ["z1", "z2"]))));
// v7.3.2 (B10, B32): a loan only moves forward, whoever presses, and from whatever old screen
await env.withSecurityRulesDisabled(async c => { const db = c.firestore();
    for (const s of ["requested", "approved", "collected", "returnRequested", "returned", "cancelled", "rejected"]) await setDoc(doc(db, "loans/ST_" + s), { status: s, requestedByUid: "mem", items: [], assigned: [], assetIds: [], history: [], source: "request" });
    for (let i = 0; i < 3; i++) await setDoc(doc(db, "logs/AH" + i), { at: "2026-12-0" + (i + 1), assetId: "spk1", action: "Condition change", category: "Speakers", byUid: "x", by: "x@x.com" });
    await setDoc(doc(db, "users/coHist"), prof("cohist@x.com", "Co-Admin", { perm: permWith(permWith(CO, { logs: { view: false } }), { catalogue: { history: false } }) }));
    await setDoc(doc(db, "users/coNoLog"), prof("conolog@x.com", "Co-Admin", { perm: permWith(CO, { logs: { view: false } }) }));
    await setDoc(doc(db, "users/coCats"), prof("cocats@x.com", "Co-Admin", { viewCats: ["Wired Mics"], perm: permWith(CO, { logs: { view: false } }) }));
    await setDoc(doc(db, "users/memHist"), prof("memhist@x.com", "Member", { perm: permWith(MEM, { catalogue: { history: true } }) }));
    for (const n of ["A", "B", "C"]) await setDoc(doc(db, "discrepancies/DR" + n), { status: "pending", byUid: "mem", assetId: "spk1", note: "n", proposed: { itemLocation: "Bay B" } });
});
const step = (who, from, to) => updateDoc(doc(who, "loans/ST_" + from), { status: to });
for (const [from, to] of [["cancelled", "collected"], ["cancelled", "approved"], ["returned", "collected"], ["returned", "approved"], ["rejected", "approved"], ["collected", "cancelled"], ["collected", "approved"], ["requested", "collected"], ["requested", "returned"]])
    await t(`v7.3.2: a loan can't go from ${from} to ${to}`, assertFails(step(co, from, to)));
await t("v7.3.2: ...not even an Admin", assertFails(step(as("admin2"), "returned", "requested")));
await t("v7.3.2: the normal steps work", assertSucceeds((async () => { await step(co, "requested", "approved"); await step(co, "requested", "collected"); await step(co, "requested", "returnRequested"); await step(co, "requested", "returned"); })()));
await t("v7.3.2: an approved loan can be cancelled before it is collected", assertSucceeds(step(co, "approved", "cancelled")));
await t("v7.3.2: a finished loan can still be annotated", assertSucceeds(updateDoc(doc(co, "loans/ST_rejected"), { history: [{ note: "x" }] })));
const hist = (who, id, n = 20) => getDocs(query(collection(who, "logs"), where("assetId", "==", id), orderBy("at", "desc"), limit(n)));
await t("v7.3.2: a Co-Admin without the Log tab reads one asset's history (On when never ticked)", assertSucceeds(hist(as("coNoLog"), "spk1")));
await t("v7.3.2: ...not the whole log", assertFails(getDocs(query(collection(as("coNoLog"), "logs"), orderBy("at", "desc"), limit(20)))));
await t("v7.3.2: ...not entries that are about no asset", assertFails(hist(as("coNoLog"), "")));
await t("v7.3.2: ...and only a page at a time", assertFails(hist(as("coNoLog"), "spk1", 500)));
await t("v7.3.2: unticked for a Co-Admin, it is refused", assertFails(hist(as("coHist"), "spk1")));
await t("v7.3.2: refused for a person limited to some categories", assertFails(hist(as("coCats"), "spk1")));
await t("v7.3.2: refused for a Member", assertFails(hist(mem, "spk1")));
await t("v7.3.2: a Member with the tick reads it", assertSucceeds(hist(as("memHist"), "spk1")));
const disc = (id, more) => setDoc(doc(mem, "discrepancies/" + id), { status: "pending", byUid: "mem", assetId: "spk1", note: "n", proposed: { qty: 3 }, current: {}, ...more });
await t("v7.3.2: a check report with a count", assertSucceeds(disc("DN1", {})));
await t("v7.3.2: ...not with an impossible one", assertFails(disc("DN2", { proposed: { qty: 1e9 } })));
await t("v7.3.2: ...not with other fields of the asset", assertFails(disc("DN3", { proposed: { faultyQty: 0 } })));
await t("v7.3.2: ...not without an asset", assertFails(disc("DN4", { assetId: "" })));
const answer = (id, d) => updateDoc(doc(co, "discrepancies/" + id), d);
await t("v7.3.2: a reviewer answers a report", assertSucceeds(answer("DRA", { status: "approved", reviewedBy: "co@x.com", reviewedAt: "now", reviewNote: "" })));
await t("v7.3.2: ...once", assertFails(answer("DRA", { status: "rejected" })));
await t("v7.3.2: ...and can't point it at another asset", assertFails(answer("DRB", { status: "approved", assetId: "wired1" })));
await t("v7.3.2: ...or change what it said", assertFails(answer("DRC", { status: "approved", proposed: { qty: 1 } })));
// chg: the database's own time of the last save (what phones that keep a copy ask by)
await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "shows/CHG"), { title: "C", showDate: nowT().slice(0, 10), venue: "LT1", createdByUid: "mem", status: "out", items: [{ name: "x", qty: 1, accounted: false }], missingCount: 0, history: [] }));
const signIn = chg => updateDoc(doc(mem, "shows/CHG"), { status: "in", items: [{ name: "x", qty: 1, accounted: true }], signedInAt: nowT(), signedInBy: "m", updatedAt: nowT(), updatedBy: "m", ...(chg === undefined ? {} : { chg }) });
await t("v7.3.2: a made-up save time is refused", assertFails(signIn(new Date(Date.now() - 86400000))));
await t("v7.3.2: the database's own time is taken", assertSucceeds(signIn(firebase.firestore.FieldValue.serverTimestamp())));
await t("v7.3.2: a kept copy asks only for what is newer", assertSucceeds(getDocs(query(collection(as("primary"), "shows"), where("chg", ">", new Date(Date.now() - 600000))))));
// ----- end of the v7.3 rules checks -----

// ---------- v7.3.4 ----------
{
    const pri = as("primary"), sg = (d, o) => new Date(d).toISOString(), off = fn => env.withSecurityRulesDisabled(c => fn(c.firestore()));
    const setApp = d => off(db => setDoc(doc(db, "settings/app"), { appName: "Showbase", publishedMonths: ["2027-01"], ...d }));
    await setApp({});
    // --- the stock's change record: nobody blanks it
    const meta = await raw("invMeta/changes"), put = (who, d) => updateRaw(doc(as(who), "invMeta/changes"), { seq: meta.seq + 1, updatedAt: nowT(), ...d }), some = Object.keys(meta.bundles)[0];
    for (const who of ["mem", "co"]) {
        await t(`v7.3.4 stock (${who}): an empty line in the record is refused`, assertFails(put(who, { recent: [null], touched: [some] })));
        await t(`v7.3.4 stock (${who}): a group emptied to nothing is refused`, assertFails(put(who, { ["bundles." + some]: null, touched: [some] })));
        await t(`v7.3.4 stock (${who}): a made-up group is refused`, assertFails(put(who, { "bundles.fake": { cat: "Speakers", v: meta.seq + 1, n: 1, sz: 1 }, touched: ["fake"] })));
        await t(`v7.3.4 stock (${who}): a group said to be newer than it is, is refused`, assertFails(put(who, { ["bundles." + some]: { ...meta.bundles[some], v: meta.seq + 1 }, recent: [{ s: meta.seq + 1, b: some, id: "x" }], touched: [some] })));
        await t(`v7.3.4 stock (${who}): a change line with something else in it is refused`, assertFails(put(who, { ["bundles." + some]: { ...meta.bundles[some], v: meta.seq + 1 }, recent: [{ s: meta.seq + 1, b: some, id: "x", pad: "a".repeat(1000) }], touched: [some] })));
        await t(`v7.3.4 stock (${who}): only the number moved on is refused`, assertFails(put(who, {})));
        await t(`v7.3.4 stock (${who}): dropping the recent changes is refused`, assertFails(put(who, { recent: [], touched: [some] })));
        await t(`v7.3.4 stock (${who}): a group's copy can't be rewritten without its asset`, assertFails(updateRaw(doc(as(who), "invBundles/" + some), { v: meta.seq + 5, last: ["zz"] })));
    }
    await t("v7.3.4 stock: a Co-Admin's own save of 7 assets still goes through (in parts)", (async () => {
        const ids = Array.from({ length: 7 }, (_, i) => "nw" + i);
        await off(async db => { for (const id of ids) await setDoc(doc(db, "inventory/" + id), { category: "Speakers", model: "UPQ", serialNo: id, condition: "Available", itemLocation: "A" }); });
        await assertSucceeds(save(pri, ids.map(id => ({ op: "update", col: "inventory", id, data: { itemLocation: "B", updatedAt: "t", updatedBy: "primary@x.com" } })), true));
        await assertSucceeds(save(co, ids.map(id => ({ op: "update", col: "inventory", id, data: { itemLocation: "C", updatedAt: "t", updatedBy: "co@x.com" } }))));
        const m = await raw("invMeta/changes"); for (const id of ids) if ((await raw("inventory/" + id)).itemLocation !== "C") throw new Error(id);
        if (!Array.isArray(m.touched) || m.touched.length < 1) throw new Error("no touched");
    })());
    // The rules can work out 1,000 things per save: every kind of large save, over several categories, also the first one after a rebuild (an empty list of changes)
    await t("v7.3.4 stock: a Co-Admin changes and moves assets of 6 categories in one save, also right after a rebuild", (async () => {
        const was = await raw("users/co"), cats = ["CA", "CB", "CC", "CD", "CE", "Speakers"], ids = cats.map((_, i) => "wd" + i);
        await off(db => setDoc(doc(db, "users/co"), { ...was, viewCats: [], editCats: [], editCols: ["category", "brand", "model", "itemLocation", "remarks"] }));
        const go = async (id2, fn) => { await off(async db => { const m = await getDoc(doc(db, "invMeta/changes")); await setDoc(doc(db, "invMeta/changes"), { ...m.data(), recent: [] }); }); B.index.clear(); id2.forEach((id, i) => B.index.set(id, "g" + i)); B.setTrusted(() => false); await B.commitTx(co, NS, id2.map(fn)); };
        await save(pri, ids.map((id, i) => ({ op: "set", col: "inventory", id, data: { category: cats[i], model: "W", condition: "Available", itemLocation: "A", updatedAt: "t0", updatedBy: "primary@x.com" } })), true);
        await go(ids, id => ({ op: "update", col: "inventory", id, data: { itemLocation: "B", updatedAt: "t", updatedBy: "co@x.com" } }));
        await go(ids, (id, i) => ({ op: "update", col: "inventory", id, data: { category: cats[(i + 1) % 6], updatedAt: "t2", updatedBy: "co@x.com" } }));
        for (let i = 0; i < 6; i++) { const d = await raw("inventory/" + ids[i]); if (d.itemLocation !== "B" || d.category !== cats[(i + 1) % 6]) throw new Error(ids[i]); }
        await off(db => setDoc(doc(db, "users/co"), was));
    })());
    // --- v7.3.6: own bookings of several published months in one question
    {
        const app = await raw("settings/app"), row = (u, m) => ({ uid: u, month: m, name: u, casualId: "", soft: ["05"], conf: [], withdrawn: [], shows: {}, updatedAt: "t", updatedBy: "x" });
        await off(async db => { await setDoc(doc(db, "settings/app"), { ...app, publishedMonths: ["2027-01", "2027-03"] });
            for (const [u, m] of [["mem", "2027-01"], ["mem", "2027-02"], ["mem", "2027-03"], ["mem2", "2027-01"]]) await setDoc(doc(db, `bookings/${u}_${m}`), row(u, m)); });
        const mine = (who, u, ms) => getDocs(query(collection(who, "bookings"), ...(u ? [where("uid", "==", u)] : []), ...(ms ? [where("month", "in", ms)] : [])));
        await t("v7.3.6 own bookings: published months in one question", (async () => { const r = await mine(mem, "mem", ["2027-01", "2027-03"]); if (r.docs.map(d => d.id).sort().join() !== "mem_2027-01,mem_2027-03") throw new Error(r.docs.map(d => d.id).join()); })());
        await t("v7.3.6 own bookings: one hidden month among them refuses all of it", assertFails(mine(mem, "mem", ["2027-01", "2027-02"])));
        await t("v7.3.6 own bookings: only the hidden month", assertFails(mine(mem, "mem", ["2027-02"])));
        await t("v7.3.6 own bookings: a hidden month without any booking is refused too, so the answer tells nothing", assertFails(mine(mem, "mem", ["2027-01", "2027-06"])));
        await t("v7.3.6 own bookings: without the months", assertFails(mine(mem, "mem", null)));
        await t("v7.3.6 own bookings: somebody else's", assertFails(mine(mem, "mem2", ["2027-01"])));
        await t("v7.3.6 own bookings: everybody's of a published month", assertFails(mine(mem, null, ["2027-01"])));
        await off(async db => { await setDoc(doc(db, "settings/app"), { ...app, publishedMonths: ["2027-01"] }); });
        await t("v7.3.6 own bookings: hidden again, refused at once", assertFails(mine(mem, "mem", ["2027-01", "2027-03"])));
        await off(async db => { await setDoc(doc(db, "settings/app"), app); for (const id of ["mem_2027-01", "mem_2027-02", "mem_2027-03", "mem2_2027-01"]) await deleteDoc(doc(db, "bookings/" + id)); });
    }
    // --- Pause booking: everyone, by the database
    const J = (id, over = {}) => ({ ...vJob("2027-01", []), id: undefined, ...over });
    await off(async db => { await setDoc(doc(db, "jobs/P1"), vJob("2027-01", ["mem"])); await setDoc(doc(db, "bookings/mem_2027-01"), draft("mem", "2027-01", { soft: ["05"], shows: { "05": "P1" } })); await setDoc(doc(db, "avail/mem_2026-12"), { uid: "mem", month: "2026-12", name: "mem", avail: ["05"], soft: [], conf: [], withdrawn: [], updatedAt: "now" }); });
    const tries = who => { const db = as(who); return [["a show changed", () => updateDoc(doc(db, "jobs/P1"), { start: "15:00", updatedAt: nowT() })], ["a show added", () => setDoc(doc(db, "jobs/PN" + who), { ...vJob("2027-01", []) })],
        ["a booking saved", () => updateDoc(doc(db, "bookings/mem_2027-01"), { soft: [], conf: ["05"], updatedAt: nowT(), updatedBy: who + "@x.com" })], ["an Oct-Dec booking", () => updateDoc(doc(db, "avail/mem_2026-12"), { soft: ["05"], updatedAt: nowT(), updatedBy: who + "@x.com" })]]; };
    await setApp({ bookingPaused: true });
    for (const who of ["primary", "co"]) for (const [what, go] of tries(who)) await t(`v7.3.4 pause: ${who}: ${what} is refused`, assertFails(go()));
    await t("v7.3.4 pause: a show deleted by the owner is refused", assertFails(deleteDoc(doc(pri, "jobs/P1"))));
    await t("v7.3.4 pause: publishing is refused", assertFails(updateRaw(doc(pri, "settings/app"), { publishedMonths: ["2027-01", "2027-03"] })));
    await t("v7.3.4 pause: ...and hiding", assertFails(updateRaw(doc(pri, "settings/app"), { publishedMonths: [] })));
    await t("v7.3.4 pause: ...also in the same save that unticks it", (async () => { try { await updateRaw(doc(pri, "settings/app"), { publishedMonths: ["2027-01"], bookingPaused: true, appName: "S" }); } catch (e) { /* either way */ } await assertFails(updateRaw(doc(pri, "settings/app"), { publishedMonths: ["2027-01", "2027-04"] })); })());
    await t("v7.3.4 pause: a booking record deleted by the owner is refused", assertFails(deleteDoc(doc(pri, "bookings/mem_2027-01"))));
    await t("v7.3.4 pause: ...and one of Oct-Dec", assertFails(deleteDoc(doc(pri, "avail/mem_2026-12"))));
    // Prepare months while booking is paused: only the Primary Admin, only the places (which show holds which day)
    await off(db => setDoc(doc(db, "bookings/co_2027-01"), draft("co", "2027-01", { soft: ["08"], conf: ["09"], shows: {} })));
    const place = (db, who, more) => updateDoc(doc(db, "bookings/co_2027-01"), { shows: { "08": "P1" }, updatedAt: nowT(), updatedBy: who + "@x.com", ...more });
    await t("v7.3.5 pause: the Primary Admin gives booked days their show (Prepare months)", assertSucceeds(place(pri, "primary")));
    await t("v7.3.5 pause: ...and takes back a place left over from an old show", assertSucceeds(place(pri, "primary", { shows: {} })));
    for (const [what, more] of [["a soft booking", { soft: ["08", "10"] }], ["a confirmed one", { conf: ["09", "08"] }], ["a withdrawal", { withdrawn: ["08"] }], ["a name", { name: "X" }]]) await t(`v7.3.5 pause: ...but not ${what}`, assertFails(place(pri, "primary", more)));
    await t("v7.3.5 pause: ...no new record either", assertFails(setDoc(doc(pri, "bookings/mem_2027-03"), draft("mem", "2027-03", { shows: { "05": "P1" } }))));
    await t("v7.3.5 pause: another Admin, a Co-Admin or a Member can't", Promise.all([assertFails(place(as("admin2"), "admin2")), assertFails(place(co, "co")), assertFails(place(mem, "mem"))]));
    await t("v7.3.4 pause: a member still marks free days", assertSucceeds(updateDoc(doc(mem, "avail/mem_2026-12"), { avail: ["05", "06"], updatedAt: nowT(), updatedBy: "mem@x.com" })));
    await t("v7.3.4 pause: a member still withdraws, whatever their phone's clock says", assertSucceeds(updateDoc(doc(mem, "bookings/mem_2027-01"), { soft: [], withdrawn: ["05"], shows: {}, updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "mem@x.com" })));
    await t("v7.3.4 pause: a Co-Admin can't untick it", assertFails(updateRaw(doc(co, "settings/app"), { bookingPaused: false })));
    await t("v7.3.4 pause: an Admin can", assertSucceeds(updateRaw(doc(pri, "settings/app"), { bookingPaused: false })));
    for (const who of ["primary", "co"]) for (const [what, go] of tries(who)) if (what !== "an Oct-Dec booking" || who === "primary") await t(`v7.3.4 after the pause: ${who}: ${what} goes through`, assertSucceeds(go()));
    // --- a show's date is a real day, and its month is that day's month
    const day = (date, month) => setDoc(doc(co, "jobs/D" + String(date).replace(/\W/g, "_") + month), { ...vJob("2027-01", []), date, month });
    for (const [d, m, ok] of [["2028-02-29", "2028-02", 1], ["2027-02-29", "2027-02", 0], ["2026-12-31", "2026-12", 1], ["2027-12-31", "2027-12", 1], ["2027-04-31", "2027-04", 0], ["2027-02-05", "2026-12", 0], ["....-..-..", "....-..", 0], ["2027-13-01", "2027-13", 0],
        ["2027-00-10", "2027-00", 0], ["2027-01-00", "2027-01", 0], ["2027-1-05", "2027-1-", 0], ["2036-01-01", "2036-01", 0], [null, "2026-12", 0], ["2027-01-32", "2027-01", 0]]) await t(`v7.3.4 dates: ${d} filed under ${m} is ${ok ? "taken" : "refused"}`, ok ? assertSucceeds(day(d, m)) : assertFails(day(d, m)));
    await t("v7.3.4 dates: a hidden show can't be refiled under an open month", assertFails(updateDoc(doc(co, "jobs/H27b"), { month: "2026-12" })));
    // --- gear lists of hidden months
    await off(async db => { for (const [id, month, status] of [["GH", "2027-06", "out"], ["GO", "2027-01", "out"], ["GN", undefined, "out"]]) await setRaw(doc(db, "shows/" + id), { ...newJobShow("jx", ["mem"], "mem2"), showDate: "2027-06-06", status, ...(month === undefined ? {} : { month }) }); });
    const gq = (who, ...w) => getDocs(query(collection(as(who), "shows"), ...w)), crewIn = where("crewUids", "array-contains", "mem");
    await t("v7.3.4 lists: crew open the list of a published month", assertSucceeds(getDoc(doc(mem, "shows/GO"))));
    await t("v7.3.4 lists: ...not of a hidden month", assertFails(getDoc(doc(mem, "shows/GH"))));
    await t("v7.3.4 lists: ...nor one without a month", assertFails(getDoc(doc(mem, "shows/GN"))));
    await t("v7.3.4 lists: ...nor its starter, if they may not see the month", assertFails(getDoc(doc(mem2, "shows/GH"))));
    await t("v7.3.4 lists: a search over open months works", assertSucceeds(gq("mem", crewIn, where("month", "in", ["", "2026-12", "2027-01"]))));
    await t("v7.3.4 lists: a search with a hidden month in it is refused", assertFails(gq("mem", crewIn, where("month", "in", ["2027-01", "2027-06"]))));
    await t("v7.3.4 lists: a search for everything of mine is refused", assertFails(gq("mem", crewIn)));
    await t("v7.3.4 lists: a search by date is refused", assertFails(gq("mem", crewIn, where("showDate", ">=", "2027-06-01"))));
    await t("v7.3.4 lists: a booker still sees them", assertSucceeds(getDoc(doc(co, "shows/GH"))));
    await setApp({ publishedMonths: [] });
    await t("v7.3.4 lists: just after Hide the list is closed at once", assertFails(getDoc(doc(mem, "shows/GO"))));
    await t("v7.3.4 lists: ...and the search too", assertFails(gq("mem", crewIn, where("month", "in", ["2027-01"]))));
    await setApp({});
    await t("v7.3.4 lists: a list can't be moved to another month by a member", assertFails(updateDoc(doc(mem, "shows/GO"), { month: "" })));
    await t("v7.3.4 lists: an ordinary sign-out can't pass as a show's list", assertFails(setDoc(doc(mem, "shows/GX"), { title: "x", titleLower: "x", showDate: "2026-12-29", venue: "LT1", createdByUid: "mem", status: "out", items: [], missingCount: 0, history: [], month: "2027-01" })));
    await t("v7.3.4 lists: an Admin gives an old list its month (also while paused)", (async () => { await setApp({ bookingPaused: true }); await assertSucceeds(updateDoc(doc(pri, "shows/GN"), { month: "2027-06" })); await setApp({}); })());
    // --- only Admins newly give the three big ticks
    await off(async db => { await setDoc(doc(db, "users/tk"), { ...prof("tk@x.com", "Co-Admin"), permV: 2, emailVerified: true, perm: { ...CO, admin: { ticks: true } } });
        for (const [id, more] of [["tm", {}], ["tb", { avail: { ...MEM.avail, book: true } }]]) await setDoc(doc(db, "users/" + id), { ...prof(id + "@x.com", "Member"), permV: 2, perm: { ...MEM, admin: {}, ...more } }); });
    const give = (id, base, more) => updateDoc(doc(as("tk"), "users/" + id), { perm: { ...MEM, admin: {}, ...base, ...more }, permV: 2 });
    for (const [n, m] of [["Book people", { avail: { ...MEM.avail, book: true } }], ["Delete assets", { catalogue: { ...(MEM.catalogue || {}), delete: true } }], ["Activity Log", { logs: { view: true } }]]) await t(`v7.3.4 ticks: a Co-Admin can't newly give ${n}`, assertFails(give("tm", {}, m)));
    await t("v7.3.4 ticks: ...another tick is fine", assertSucceeds(give("tm", {}, { avail: { ...MEM.avail, viewAll: true } })));
    await t("v7.3.4 ticks: someone who already books keeps it when a Co-Admin changes something else", assertSucceeds(give("tb", { avail: { ...MEM.avail, book: true } }, { shows: { ...(MEM.shows || {}), viewAll: true } })));
    // --- copies, logs, bookings
    await t("v7.3.4 copies: the bookings copy says it goes by the database's time", assertSucceeds(setDoc(doc(co, "bookingMonths/2027-02"), { month: "2027-02", rows: {}, mark: nowT(), builtAt: nowT(), n: 0, by: "chg" })));
    await t("v7.3.4 copies: ...nothing else", assertFails(setDoc(doc(co, "bookingMonths/2027-02"), { month: "2027-02", rows: {}, mark: nowT(), builtAt: nowT(), n: 0, by: "x" })));
    const line = (who, more) => setDoc(doc(as(who), "logs/z" + Math.random().toString(36).slice(2)), { at: nowT(), byUid: who, by: who + "@x.com", byName: "M", action: "Edited", assetId: "a", assetLabel: "A", category: "Speakers", note: "", ticketId: "", changes: [], ...more });
    await t("v7.3.4 log: a line as the app writes it", assertSucceeds(line("mem", B.packLog({ changes: [{ field: "x", from: "1", to: "2" }], note: "", assetLabel: "A" }))));
    await t("v7.3.4 log: a huge line is refused", assertFails(line("mem", { changesText: "x".repeat(20001) })));
    await t("v7.3.4 log: a member can't hide a huge list in it", assertFails(line("mem", { changes: ["x".repeat(500000)] })));
    await t("v7.3.4 log: ...nor a box of their own", assertFails(line("mem", { junk: "x" })));
    await t("v7.3.4 times: 'last seen' holds a time, not a text", assertFails(updateDoc(doc(mem, "users/mem"), { lastSeen: "x".repeat(5000), updatedAt: nowT() })));
}
// ----- end of the v7.3.4 rules checks -----

// ----- v7.3.5: one rebuild at a time, one import allowance -----
{
    const T = new Date().toISOString(), lock = (who, more) => setDoc(doc(as(who), "work/rebuild"), { id: "r1", name: "A", by: who === "pri" ? "primary@x.com" : who + "@x.com", at: T, day: T, done: false, ...more });
    const took = (who, more) => setDoc(doc(as(who), "work/imports"), { until: T, n: 500, by: who + "@x.com", at: T, ...more });
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "users/imp"), { ...prof("imp@x.com", "Co-Admin"), perm: permWith(CO, { catalogue: { import: true } }) }));
    await t("v7.3.5 work: an Admin says they are rebuilding", assertSucceeds(lock("admin2")));
    await t("v7.3.5 work: ...a Co-Admin can't", assertFails(lock("imp")));
    await t("v7.3.5 work: ...nor in someone else's name", assertFails(lock("admin2", { by: "primary@x.com" })));
    await t("v7.3.5 work: whoever may import counts what they take", assertSucceeds(took("imp")));
    await t("v7.3.5 work: ...a Member without the tick can't", assertFails(took("mem")));
    await t("v7.3.5 work: ...no text, no huge number, nothing extra", Promise.all([assertFails(took("imp", { n: "9" })), assertFails(took("imp", { n: 999999 })), assertFails(took("imp", { x: 1 })), assertFails(took("imp", { until: "x".repeat(99) }))]));
    await t("v7.3.5 work: everyone approved may read what a restore used today; only the script writes it", Promise.all([assertSucceeds(getDoc(doc(as("mem"), "work/restore"))), assertFails(setDoc(doc(as("admin2"), "work/restore"), { by: "admin2@x.com", at: T }))]));
    await t("v7.3.5 work: everyone approved may look, nobody deletes", Promise.all([assertSucceeds(getDoc(doc(as("mem"), "work/imports"))), assertFails(deleteDoc(doc(as("imp"), "work/imports"))), assertFails(setDoc(doc(as("admin2"), "work/other"), { by: "admin2@x.com", at: T }))]));
    // a round says it is closing, and stays open for the ticks still on their way
    await t("v7.3.5 rounds: whoever may finish marks a round as closing", (async () => {
        await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "audits/CL"), { name: "x", venue: "V", status: "open", shards: 1, startedAt: T }));
        await assertSucceeds(updateDoc(doc(as("admin2"), "audits/CL"), { closing: T, closingBy: "A" }));
        await assertSucceeds(setDoc(doc(as("mem"), "checkTicks/CL_0"), { roundId: "CL", shard: 0, last: "a1", ticks: { a1: { checked: true, at: T, by: "mem@x.com", byName: "M", byUid: "mem" } } }));
        await assertFails(updateDoc(doc(as("mem"), "audits/CL"), { closing: "" }));
    })());
}

await t("disabled user loses access", (async () => {
    await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "users/co"), { status: "disabled" }));
    await assertFails(getDocs(collection(as("co"), "inventory")));
})());

await env.cleanup();
const passed = results.filter(r => r[1]).length;
console.log(`\n${passed}/${results.length} rules checks passed`);
process.exit(passed === results.length ? 0 : 1);
