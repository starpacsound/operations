// Firestore security-rules tests (v5.1). Runs against the local emulator:
//   npm run test:rules
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, orderBy, limit, writeBatch } from "firebase/firestore";
import firebase from "firebase/compat/app";
import "firebase/compat/firestore";

const env = await initializeTestEnvironment({
    projectId: "demo-showbase",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") }
});

const ROW = ["internalAssetNo", "qty", "assetNo", "serialNo", "code", "itemSpace", "itemLocation", "condition", "yearOfPurchase", "remarks"];
const ALL = ["category", "brand", "model", "description", ...ROW];
const MODS = {
    catalogue: ["view", "addDetailed", "addGeneral", "import", "export", "delete"], rack: ["view"],
    check: ["view", "report", "rounds", "review", "history", "deleteHistory"],
    maintenance: ["view", "submit", "viewAll", "viewWork", "verify", "repair"],
    loans: ["view", "request", "viewAll", "manage", "catalogue"], shows: ["view", "signOut", "viewAll"], avail: ["view", "edit", "viewAll", "book"], events: ["view", "viewAll"], logs: ["view", "pdf"]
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
    await put("users/coRO", prof("coro@x.com", "Co-Admin", { editCols: [] }));
    await put("users/verifier", prof("ver@x.com", "Member", { perm: permWith(MEM, { maintenance: { viewAll: true, verify: true } }) }));
    await put("users/repairer", prof("rep@x.com", "Member", { perm: permWith(MEM, { maintenance: { viewWork: true, repair: true } }) }));
    await put("users/lender", prof("lend@x.com", "Member", { editCols: ["condition"], perm: permWith(MEM, { loans: { catalogue: true } }) }));
    await put("users/bulk", prof("bulk@x.com", "Member", { perm: permWith(MEM, { catalogue: { addGeneral: true } }) }));
    await put("users/mem", prof("mem@x.com", "Member", { displayName: "M", casualId: "C1" }));
    await put("users/mem2", prof("mem2@x.com", "Member"));
    await put("users/memAll", prof("memall@x.com", "Member", { perm: permWith(MEM, { shows: { viewAll: true } }) }));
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
const mem = as("mem"), mem2 = as("mem2"), co = as("co"), coRO = as("coRO");

// ---------- branding / sign-up ----------
await t("anyone can read branding", assertSucceeds(getDoc(doc(anon, "settings/app"))));
await t("member can't change branding", assertFails(setDoc(doc(mem, "settings/app"), { appName: "Hacked" })));
await t("admin edits role templates", assertSucceeds(setDoc(doc(as("admin2"), "settings/roles"), { Member: { perm: { logs: { view: true } } } }, { merge: true })));
const pendingProfile = email => ({ email, displayName: "N", casualId: "C12345", role: "Member", status: "pending", isPrimary: false,
    perm: {}, viewCols: [], editCols: [], viewCats: [], editCats: [], createdAt: "now", updatedAt: "now" });
await t("self sign-up as pending Member", assertSucceeds(setDoc(doc(as("newbie", "newbie@x.com"), "users/newbie"), pendingProfile("newbie@x.com"))));
await t("full-time staff sign up with no Casual ID", assertSucceeds(setDoc(doc(as("ft", "ft@x.com"), "users/ft"), { ...pendingProfile("ft@x.com"), casualId: "" })));
await t("self sign-up can't grant itself features", assertFails(setDoc(doc(as("evil", "evil@x.com"), "users/evil"), { ...pendingProfile("evil@x.com"), perm: { loans: { manage: true } } })));
await t("can't sign up on the reserved username domain", assertFails(setDoc(doc(as("fake", "fake@showbase.local"), "users/fake"), pendingProfile("fake@showbase.local"))));
await t("sign-up rejects a malformed Casual ID", assertFails(setDoc(doc(as("bad", "bad@x.com"), "users/bad"), { ...pendingProfile("bad@x.com"), casualId: "c 1<script>" })));
await t("member can't change own Casual ID", assertFails(updateDoc(doc(mem, "users/mem"), { casualId: "C99999" })));
await t("temp-password account can't read inventory", assertFails(getDocs(collection(as("tmp"), "inventory"))));
await t("temp-password account can't write logs", assertFails(setDoc(doc(as("tmp"), "logs/tmp1"), { action: "x", byUid: "tmp" })));
await t("temp-password account can't re-set the flag to true", assertFails(updateDoc(doc(as("tmp"), "users/tmp"), { mustChangePassword: true, passwordChangedAt: "now" })));
await t("temp-password account clears its own flag", assertSucceeds(updateDoc(doc(as("tmp"), "users/tmp"), { mustChangePassword: false, passwordChangedAt: "now" })));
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

// ---------- loans ----------
await t("member requests a loan", assertSucceeds(setDoc(doc(mem, "loans/L9"), { status: "requested", requestedByUid: "mem", assigned: [], items: [], borrowerName: "Choir" })));
await t("member can't create an already-out loan", assertFails(setDoc(doc(mem, "loans/L10"), { status: "collected", source: "catalogue", requestedByUid: "mem", assigned: [] })));
await t("restricted user without request permission can't request", assertFails(setDoc(doc(as("crew"), "loans/L11"), { status: "requested", requestedByUid: "crew", assigned: [] })));
{
    const lender = as("lender");
    const b = writeBatch(lender);
    b.set(doc(lender, "loans/C1"), { status: "collected", source: "catalogue", requestedByUid: "lender", borrowerName: "Drama Club", assigned: [{ assetId: "wired1" }] });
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
await t("member lists own shows", assertSucceeds(getDocs(query(collection(mem, "shows"), where("createdByUid", "==", "mem")))));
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
await t("member withdraws a soft booking", assertSucceeds(updateDoc(doc(mem, "avail/mem_2026-11"), { avail: ["03", "05", "09"], soft: [], withdrawn: ["04"], updatedAt: "t" })));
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
await t("crew member lists their shows", assertSucceeds(getDocs(query(collection(mem, "jobs"), where("crewUids", "array-contains", "mem")))));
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
await t("member ticks an asset in an open round", assertSucceeds(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wired1", ticks: { wired1: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("another member ticks a different asset in the same record", assertSucceeds(tickSet(mem2, "R1_0", { roundId: "R1", shard: 0, last: "wl1", ticks: { wl1: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem2" } } })));
await t("both ticks are kept", assertSucceeds(getDoc(doc(mem, "checkTicks/R1_0")).then(d => { if (!d.data().ticks.wired1 || !d.data().ticks.wl1) throw new Error("lost a tick"); })));
await t("member unticks their asset", assertSucceeds(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wired1", ticks: { wired1: { checked: false, at: "t2", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("anyone with the tab can re-tick someone else's asset (as themselves)", assertSucceeds(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wl1", ticks: { wl1: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("a save can't change a tick other than `last`", assertFails(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "wired1", ticks: { wired1: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" }, zz9: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("can't tick as someone else", assertFails(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "x9", ticks: { x9: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "co" } } })));
await t("record id must match round + shard", assertFails(tickSet(mem, "R1_7", { roundId: "R1", shard: 0, last: "x9", ticks: { x9: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("shard must be below the round's record count", assertFails(tickSet(mem, "R1_1", { roundId: "R1", shard: 1, last: "x9", ticks: { x9: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("no extra fields in a tick", assertFails(tickSet(mem, "R1_0", { roundId: "R1", shard: 0, last: "x9", ticks: { x9: { checked: true, byUid: "mem", note: "hi" } } })));
await t("can't tick a finished round", assertFails(tickSet(mem, "R0_0", { roundId: "R0", shard: 0, last: "wired1", ticks: { wired1: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "mem" } } })));
await t("user without the Check tab can't tick", assertFails(tickSet(as("crew"), "R1_0", { roundId: "R1", shard: 0, last: "wl2", ticks: { wl2: { checked: true, at: "t", by: "x@x.com", byName: "X", byUid: "crew" } } })));
await t("member reads a round's tick records", assertSucceeds(getDocs(query(collection(mem, "checkTicks"), where("roundId", "in", ["R1"])))));
await t("member can't clear a round's ticks", assertFails(deleteDoc(doc(mem, "checkTicks/R1_0"))));
await t("co-admin clears a round's ticks when finishing", assertSucceeds(deleteDoc(doc(co, "checkTicks/R1_0"))));
await t("co-admin finishes a round", assertSucceeds(updateDoc(doc(co, "audits/R1"), { status: "closed", summary: { total: 1, checked: 1 } })));
await t("finished rounds can't be edited", assertFails(updateDoc(doc(co, "audits/R1"), { summary: { total: 9, checked: 9 } })));
await t("co-admin reads history", assertSucceeds(getDocs(collection(co, "audits"))));
await t("member can't delete history", assertFails(deleteDoc(doc(mem, "audits/R0"))));
await t("co-admin deletes a history record", assertSucceeds(deleteDoc(doc(co, "audits/R0"))));
await t("member reports a discrepancy", assertSucceeds(setDoc(doc(mem, "discrepancies/d9"), { status: "pending", byUid: "mem", assetId: "spk1" })));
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
await t("month copy: member can't read it", assertFails(getDoc(doc(mem, "availMonths/2026-11"))));
await t("month copy: member can't write it", assertFails(setDoc(doc(mem, "availMonths/2026-12"), { month: "2026-12", rows: {}, mark: "", builtAt: "", n: 0 })));
await t("month copy: id must match the month", assertFails(setDoc(doc(co, "availMonths/2026-12"), { month: "2026-11", rows: {}, mark: "", builtAt: "", n: 0 })));
await t("month copy: booker queries only changed avail docs",
    assertSucceeds(getDocs(query(collection(co, "avail"), where("month", "==", "2026-11"), where("updatedAt", ">", "2026-10-01")))));

// ---------- v5.1: people copy + updatedAt on profiles ----------
await t("people: member stamps updatedAt with their last-seen/name change", assertSucceeds(updateDoc(doc(mem, "users/mem"), { displayName: "M2", updatedAt: "2026-10-21T01:00:00Z" })));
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
await t("job show: crew lists their shared lists", assertSucceeds(getDocs(query(collection(mem2, "shows"), where("crewUids", "array-contains", "mem2"), where("showDate", ">=", "2026-10-01")))));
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
await t("tools: ... and can undo the flag if the reset fails", assertSucceeds(updateDoc(doc(as("coPw"), "users/mem3"), { mustChangePassword: false })));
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

// ===== Stage 2 (R2, R3, R4) =====
// Every new query shape the app now runs, as each role that runs it, against the UNCHANGED rules.
await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put("audits/H1", { status: "closed", venue: "Warehouse", name: "Aug", closedAt: "2026-08-30T10:00:00Z", summary: { total: 1, checked: 1, items: [] } });
    await put("audits/H2", { status: "closed", venue: "Mic Store", name: "Jul", closedAt: "2026-07-30T10:00:00Z", summary: { total: 1, checked: 0, items: [] } });
    await put("discrepancies/s2d", { status: "approved", byUid: "mem", assetId: "spk1", at: "2026-11-20T10:00:00Z" });
    await put("loans/s2L", { status: "returned", requestedByUid: "mem", assigned: [] });
    await put("shows/s2S", { status: "in", createdByUid: "mem", showDate: "2026-06-01", items: [] });
    await put("reminders/s2R", { month: "2026-12", uids: ["mem"], byUid: "co", byName: "C", at: "now" });
    await put("jobs/s2J", { kind: "show", date: "2026-05-02", month: "2026-05", title: "Old", crew: [{ uid: "mem", name: "M", role: "ST" }], crewUids: ["mem"] });
    await put("avail/co_2026-11", { uid: "co", month: "2026-11", name: "C", casualId: "", avail: [], soft: [], conf: [], withdrawn: [] });
});
const s2 = { mem, co, admin: as("primary") };
const OPEN_ST = ["request", "confirmed", "repairing"], LOAN_OPEN = ["requested", "approved", "collected", "returnRequested"], LOAN_DONE = ["returned", "rejected", "cancelled"];
const MONTHS = ["2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05"];
const q2 = (db, col, ...c) => getDocs(query(collection(db, col), ...c));
// R3: open rounds live for anyone with the tab; finished rounds load on the History tab (newest first, then older), only with history.
for (const [who, db] of Object.entries(s2)) await t(`s2 ${who}: open rounds only`, assertSucceeds(q2(db, "audits", where("status", "==", "open"))));
for (const who of ["co", "admin"]) {
    await t(`s2 ${who}: history, newest finished rounds`, assertSucceeds(q2(s2[who], "audits", orderBy("closedAt", "desc"), limit(20))));
    await t(`s2 ${who}: history, load older rounds`, assertSucceeds(q2(s2[who], "audits", where("closedAt", "<", "2026-08-01"), orderBy("closedAt", "desc"), limit(20))));
}
await t("s2 member without history: can't list finished rounds", assertFails(q2(mem, "audits", orderBy("closedAt", "desc"), limit(20))));
// R4: a submitter's own open tickets
await t("s2 member: own open tickets", assertSucceeds(q2(mem, "maintenance", where("requestedByUid", "==", "mem"), where("stage", "in", OPEN_ST))));
await t("s2 member: not someone else's open tickets", assertFails(q2(mem, "maintenance", where("requestedByUid", "==", "mem2"), where("stage", "in", OPEN_ST))));
// R4: a reporter's own reports of the last 90 days
await t("s2 member: own recent discrepancy reports", assertSucceeds(q2(mem, "discrepancies", where("byUid", "==", "mem"), where("at", ">=", "2026-09-01"))));
await t("s2 member: not someone else's reports", assertFails(q2(mem2, "discrepancies", where("byUid", "==", "mem"), where("at", ">=", "2026-09-01"))));
// R4: a borrower's own open loans live, own finished loans on request
await t("s2 member: own open loans", assertSucceeds(q2(mem, "loans", where("requestedByUid", "==", "mem"), where("status", "in", LOAN_OPEN))));
await t("s2 member: own finished loans (Load all finished loans)", assertSucceeds(q2(mem, "loans", where("requestedByUid", "==", "mem"), where("status", "in", LOAN_DONE))));
await t("s2 member: not someone else's loans", assertFails(q2(mem2, "loans", where("requestedByUid", "==", "mem"), where("status", "in", LOAN_OPEN))));
// R4: own sign-outs of the last 60 days, own still signed out, and older ones on request
await t("s2 member: own recent sign-outs", assertSucceeds(q2(mem, "shows", where("createdByUid", "==", "mem"), where("showDate", ">=", "2026-09-30"))));
await t("s2 member: own sign-outs still out", assertSucceeds(q2(mem, "shows", where("createdByUid", "==", "mem"), where("status", "==", "out"))));
await t("s2 member: own older sign-outs", assertSucceeds(q2(mem, "shows", where("createdByUid", "==", "mem"), where("showDate", "<", "2026-09-30"))));
await t("s2 member: older shared lists of their shows", assertSucceeds(q2(mem, "shows", where("crewUids", "array-contains", "mem"), where("showDate", "<", "2026-09-30"))));
await t("s2 member: not someone else's sign-outs", assertFails(q2(mem2, "shows", where("createdByUid", "==", "mem"), where("status", "==", "out"))));
// R4: own availability for a set of months (every role that marks days), and one older month by id
for (const [who, db] of Object.entries(s2)) {
    const u = who === "admin" ? "primary" : who;
    await t(`s2 ${who}: own availability for the live months`, assertSucceeds(q2(db, "avail", where("uid", "==", u), where("month", "in", MONTHS))));
}
await t("s2 member: an older month of own availability", assertSucceeds(getDoc(doc(mem, "avail/mem_2026-11"))));
await t("s2 member: not someone else's months", assertFails(q2(mem2, "avail", where("uid", "==", "mem"), where("month", "in", MONTHS))));
// A month with no record yet has no owner to check, so a Member's read of it is refused: the app takes that as "no record"
// (shell.js › loadMyAvailMonth) and the save that follows is a plain create.
await t("s2 member: reading an own month that has no record is refused", assertFails(getDoc(doc(mem, "avail/mem_2031-07"))));
let memNow = {};
await env.withSecurityRulesDisabled(async ctx => { memNow = (await getDoc(doc(ctx.firestore(), "users/mem"))).data(); });
await t("s2 member: ...and creating that month is allowed", assertSucceeds(setDoc(doc(mem, "avail/mem_2031-07"),
    { uid: "mem", month: "2031-07", name: memNow.displayName || "", casualId: memNow.casualId || "", avail: ["05"], soft: [], conf: [], withdrawn: [], updatedAt: "now", updatedBy: "mem@x.com" })));
await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), "avail/mem_2031-07")));
// R4: reminders from this month on (bookers all, members their own)
for (const who of ["co", "admin"]) await t(`s2 ${who}: reminders from this month on`, assertSucceeds(q2(s2[who], "reminders", where("month", ">=", "2026-11"), limit(500))));
await t("s2 member: own reminders from this month on", assertSucceeds(q2(mem, "reminders", where("uids", "array-contains", "mem"), where("month", ">=", "2026-11"))));
await t("s2 member: can't list all reminders", assertFails(q2(mem, "reminders", where("month", ">=", "2026-11"), limit(500))));
// R4: own jobs from a start date, and older ones on request (every role is booked on jobs)
for (const [who, db] of Object.entries(s2)) {
    const u = who === "admin" ? "primary" : who;
    await t(`s2 ${who}: own jobs from the live start date`, assertSucceeds(q2(db, "jobs", where("crewUids", "array-contains", u), where("date", ">=", "2026-09-01"))));
    await t(`s2 ${who}: own older jobs (Load older shows)`, assertSucceeds(q2(db, "jobs", where("crewUids", "array-contains", u), where("date", "<", "2026-09-01"))));
}
await t("s2 member: not someone else's jobs", assertFails(q2(mem2, "jobs", where("crewUids", "array-contains", "mem"), where("date", ">=", "2026-09-01"))));

await t("disabled user loses access", (async () => {
    await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "users/co"), { status: "disabled" }));
    await assertFails(getDocs(collection(as("co"), "inventory")));
})());

// ===== Stage 3 (B4, B6, B7, B8, M11) =====
// B6: big saves by non-Admins, sent through the app's real chunk() + commitTx (bundles.js), with the op lists the app builds.
const S3 = { n: 0 };
const s3id = i => "s3a" + String(i).padStart(2, "0");
await (async () => {     // 80 assets in their own category, saved by an Admin (one bundle)
    const ops = Array.from({ length: 80 }, (_, i) => ({ op: "set", col: "inventory", id: s3id(i), data: { kind: "detailed", category: "S3 Mics", brand: "Shure", model: "ULXD",
        serialNo: "S3-" + i, itemSpace: "Store", itemLocation: "Rack A", condition: "Available", remarks: "-" } }));
    await save(as("primary"), ops, true);
})();
const s3now = () => new Date().toISOString();
const s3log = (by, action, assetId, extra) => ({ op: "set", col: "logs", id: "s3l" + (++S3.n), data: { at: s3now(), by: by + "@x.com", byUid: by, action, assetId, changes: [], note: "", ...extra } });
// maintenance.js newTicketOps (mode "request") for detailed assets
const s3fault = (by, from, n) => Array.from({ length: n }, (_, k) => { const i = from + k, tid = "s3t" + (++S3.n); return [
    { op: "set", col: "maintenance", id: tid, data: { assetId: s3id(i), stage: "request", requestedByUid: by, faultDescription: "No signal", history: [{ stage: "request", at: s3now() }] } },
    { op: "update", col: "inventory", id: s3id(i), data: { condition: "Faulty", faultStatus: "pending", condBefore: "Available", wfCol: "maintenance", wfRef: tid, wfStep: "request:" + S3.n, updatedAt: s3now(), updatedBy: by } },
    s3log(by, "Maintenance request", s3id(i), { ticketId: tid })]; }).flat();
// a save whose connection drops at the given transaction (the earlier ones went through)
const flaky = (db, failAt) => { let n = 0; return new Proxy(db, { get(tg, k) {
    if (k === "runTransaction") return fn => (++n === failAt ? Promise.reject(Object.assign(new Error("Connection lost"), { code: "unavailable" })) : tg.runTransaction(fn));
    const v = tg[k]; return typeof v === "function" ? v.bind(tg) : v; } }); };
const s3state = async (from, n) => { let faulty = 0, tickets = 0; for (let i = from; i < from + n; i++) { const d = await raw("inventory/" + s3id(i)); if (d.condition === "Faulty") { faulty++; if (await raw("maintenance/" + d.wfRef)) tickets++; } } return { faulty, tickets }; };
const s3inStep = async (from, n) => { const b = await raw("invBundles/" + await bundleOf(s3id(from))); for (let i = from; i < from + n; i++) { const d = await raw("inventory/" + s3id(i)); if (JSON.stringify(b.items[s3id(i)], Object.keys(d).sort()) !== JSON.stringify(d, Object.keys(d).sort())) return false; } return true; };
let s3at = 0;
for (const n of [1, 10, 11, 12]) {
    const from = s3at; s3at += n;
    await t(`B6: a Member's fault report over ${n} asset(s) is saved whole (each part carries its own tickets)`, (async () => {
        await assertSucceeds(save(mem, s3fault("mem", from, n)));
        const st = await s3state(from, n);
        if (st.faulty !== n || st.tickets !== n || !(await s3inStep(from, n))) throw new Error(JSON.stringify(st));
    })());
}
await t("B6: a fault report stopped part-way leaves whole assets + tickets, and the rest finishes it with nothing doubled", (async () => {
    const from = s3at; s3at += 12;
    const ops = s3fault("mem", from, 12);
    B.index.clear(); B.setTrusted(() => false);
    let err = null;
    try { await B.commitTx(flaky(mem, 2), NS, ops); } catch (e) { err = e; }
    if (!err || !err.partial || err.partial.done !== 8) throw new Error("no partial info");
    const mid = await s3state(from, 12);
    if (mid.faulty !== 8 || mid.tickets !== 8 || !(await s3inStep(from, 12))) throw new Error("mid " + JSON.stringify(mid));
    await assertSucceeds(save(mem, err.partial.rest));
    const end = await s3state(from, 12);
    const logs = (await Promise.all(ops.filter(o => o.col === "logs").map(o => raw("logs/" + o.id)))).filter(Boolean).length;
    if (end.faulty !== 12 || end.tickets !== 12 || logs !== 12) throw new Error("end " + JSON.stringify(end) + " logs " + logs);
})());
await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "loans/S3L"), { status: "requested", requestedByUid: "mem", assigned: [], history: [] }));
const s3approve = (from, n) => [{ op: "update", col: "loans", id: "S3L", data: { status: "approved", assigned: Array.from({ length: n }, (_, k) => ({ assetId: s3id(from + k) })), history: [{ status: "approved" }] } },
    ...Array.from({ length: n }, (_, k) => [{ op: "update", col: "inventory", id: s3id(from + k), data: { condition: "On Loan", wfCol: "loans", wfRef: "S3L", wfStep: "approved:" + (++S3.n), updatedAt: s3now(), updatedBy: "coro@x.com" } },
        s3log("coRO", "Loan approved", s3id(from + k), { ticketId: "S3L" })]).flat()];
await t("B6: a Co-Admin's 12-unit loan approval stopped part-way: units saved, loan still waiting, the rest finishes it", (async () => {
    const from = s3at; s3at += 12;
    const ops = s3approve(from, 12);
    B.index.clear(); B.setTrusted(() => false);
    let err = null;
    try { await B.commitTx(flaky(coRO, 2), NS, ops); } catch (e) { err = e; }
    if (!err || !err.partial) throw new Error("no partial info");
    if ((await raw("loans/S3L")).status !== "requested") throw new Error("loan moved before its units");
    await assertSucceeds(save(coRO, err.partial.rest));
    let onLoan = 0; for (let i = from; i < from + 12; i++) if ((await raw("inventory/" + s3id(i))).condition === "On Loan") onLoan++;
    const logs = (await Promise.all(ops.filter(o => o.col === "logs").map(o => raw("logs/" + o.id)))).filter(Boolean).length;
    if ((await raw("loans/S3L")).status !== "approved" || onLoan !== 12 || logs !== 12 || !(await s3inStep(from, 12))) throw new Error(`loan ${(await raw("loans/S3L")).status} onLoan ${onLoan} logs ${logs}`);
})());
await t("B6: a Co-Admin numbers 12 assets in a rack (rack positions only)", (async () => {
    const from = s3at; s3at += 12;
    await assertSucceeds(save(coRO, Array.from({ length: 12 }, (_, k) => ({ op: "update", col: "inventory", id: s3id(from + k), data: { rackPos: k + 1, updatedAt: s3now(), updatedBy: "coro@x.com" } }))));
    if ((await raw("inventory/" + s3id(from + 11))).rackPos !== 12 || !(await s3inStep(from, 12))) throw new Error("not saved");
})());
await t("B6: a Co-Admin's condition rename over 14 assets saves the assets, then the list", (async () => {
    // admin.js: assets first (no wf fields), then settings/conditions + one log line
    const ids = Array.from({ length: 14 }, (_, k) => s3id(k));
    for (const id of ids) await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "inventory/" + id), { condition: "Upgraded" }));
    B.index.clear();
    const ops = [...ids.map(id => ({ op: "update", col: "inventory", id, data: { condition: "Spare" } })),
        { op: "set", col: "settings", id: "conditions", data: { list: [{ name: "Spare", short: "Sp", color: "warn", retired: false }], updatedAt: s3now(), updatedBy: "cocond@x.com" } },
        s3log("coCond", "Condition renamed", "")];
    await assertSucceeds(save(as("coCond"), ops));
    if ((await raw("settings/conditions")).list[0].name !== "Spare" || (await raw("inventory/" + ids[13])).condition !== "Spare") throw new Error("not saved");
})());

// B4: a repeat import updates only the columns in the file (an update, not a set), through the column-edit rules.
await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "inventory/wired1"), { rackPos: 4 }));
await t("B4: a person who edits only some columns updates them on a repeat import; rack position stays", (async () => {
    B.index.clear();
    await assertSucceeds(save(crew, [{ op: "update", col: "inventory", id: "wired1", data: { itemLocation: "Cab 9", remarks: "re-imported", updatedAt: s3now(), updatedBy: "crew@x.com" } }]));
    const d = await raw("inventory/wired1"), b = await raw("invBundles/" + await bundleOf("wired1"));
    if (d.itemLocation !== "Cab 9" || d.rackPos !== 4 || b.items.wired1.rackPos !== 4 || b.items.wired1.itemLocation !== "Cab 9") throw new Error("not merged");
})());
await t("B4: ...but not a column they can't edit", assertFails(save(crew, [{ op: "update", col: "inventory", id: "wired1", data: { condition: "Sold", updatedAt: s3now(), updatedBy: "crew@x.com" } }])));

// B7: two people saving at the same moment, from the same screen copy. Nothing is lost.
const FV = B.Fv;
await save(as("primary"), [{ op: "set", col: "inventory", id: "s3g", data: { kind: "general", category: "S3 Mics", brand: "Generic", model: "XLR", qty: 10, faultyQty: 1, faultPendingQty: 0, condition: "Available" } }], true);
await t("B7: two Members report faulty units of one general asset from the same screen copy: both count", (async () => {
    const rep = (who, n) => [{ op: "set", col: "maintenance", id: "s3q" + who, data: { stage: "request", assetId: "s3g", requestedByUid: who, faultQty: n } },
        { op: "update", col: "inventory", id: "s3g", data: { faultyQty: FV.add(n), faultPendingQty: FV.add(n), wfCol: "maintenance", wfRef: "s3q" + who, wfStep: "request:" + who, updatedAt: s3now(), updatedBy: who } }];
    B.index.clear(); B.setTrusted(() => false);
    const first = rep("mem", 2), second = rep("mem2", 3);    // both built before either is saved
    await B.commitTx(mem, NS, first);
    await B.commitTx(mem2, NS, second);
    const d = await raw("inventory/s3g"), b = await raw("invBundles/" + await bundleOf("s3g"));
    if (d.faultyQty !== 6 || d.faultPendingQty !== 5 || b.items.s3g.faultyQty !== 6) throw new Error(`faulty ${d.faultyQty} pending ${d.faultPendingQty} bundle ${b.items.s3g.faultyQty}`);
})());
await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "loans/S3H"), { status: "approved", requestedByUid: "mem", assigned: [], history: [{ status: "approved", at: "t0" }] });
    await setDoc(doc(db, "jobs/S3J"), { kind: "show", date: "2026-12-10", month: "2026-12", title: "S3", crew: [{ uid: "mem", name: "M", role: "ST" }], crewUids: ["mem"] });
    await setDoc(doc(db, "shows/job_S3J"), { title: "S3", jobId: "S3J", crewUids: ["mem"], createdByUid: "mem", status: "out", venue: "LT1", items: [], history: [] });
    await setDoc(doc(db, "jobs/S3K"), { kind: "show", date: "2026-12-11", month: "2026-12", title: "S3K", crew: [], crewUids: ["mem", "mem2"] });
    await setDoc(doc(db, "shows/job_S3K"), { title: "S3K", jobId: "S3K", crewUids: ["mem", "mem2"], createdByUid: "mem", status: "out", venue: "LT1",
        items: [{ name: "SM58", qty: 2, accounted: false }, { name: "XLR", qty: 4, accounted: false }], history: [] });
    await setDoc(doc(db, "avail/mem2_2026-12"), { uid: "mem2", month: "2026-12", name: "", casualId: "", avail: ["10", "12"], soft: ["10"], conf: [], withdrawn: [] });
    await setDoc(doc(db, "jobs/S3B"), { kind: "show", date: "2026-12-10", month: "2026-12", title: "S3B", crew: [{ uid: "mem2", name: "N", role: "ST" }], crewUids: ["mem2"] });
});
const both = (a, b) => Promise.all([a, b]);
await t("B7: a loan's history: the borrower's step and a manager's note at once both stay", (async () => {
    await both(save(mem, [{ op: "update", col: "loans", id: "S3H", data: { status: "collected", collectedAt: "t1", history: FV.union({ status: "collected", at: "t1" }) } }]),
        save(coRO, [{ op: "update", col: "loans", id: "S3H", data: { history: FV.union({ status: "approved", at: "t2", note: "label added" }) } }]));
    const h = (await raw("loans/S3H")).history;
    if (h.length !== 3) throw new Error("history " + h.length);
})());
await t("B7: two bookers booking different days for one person at once: both stay", (async () => {
    const book = (who, day, kind) => save(who, [{ op: "update", col: "avail", id: "mem_2026-12", data: { avail: FV.union(day), soft: kind === "S" ? FV.union(day) : FV.remove(day),
        conf: kind === "C" ? FV.union(day) : FV.remove(day), withdrawn: FV.remove(day), updatedAt: s3now(), updatedBy: "booker" } }]);
    await both(book(coRO, "07", "S"), book(as("coCond"), "08", "C"));
    const d = await raw("avail/mem_2026-12");
    if (!d.soft.includes("07") || !d.conf.includes("08") || !d.avail.includes("01")) throw new Error(JSON.stringify(d));
})());
await t("B7: a member marking a free day while a booker soft-books them for another: both stay", (async () => {
    // availability.js saveMine sends only the day it adds, with the member's own name stamp
    const me = await raw("users/mem");
    await both(save(coRO, [{ op: "update", col: "avail", id: "mem_2026-12", data: { avail: FV.union("15"), soft: FV.union("15"), conf: FV.remove("15"), withdrawn: FV.remove("15"), updatedAt: s3now(), updatedBy: "booker" } }]),
        save(mem, [{ op: "update", col: "avail", id: "mem_2026-12", data: { avail: FV.union("16"), times: { "16": "09:00-18:00" }, updatedAt: s3now(), updatedBy: "mem@x.com", name: me.displayName || "", casualId: me.casualId || "" } }]));
    const d = await raw("avail/mem_2026-12");
    if (!d.soft.includes("15") || !d.avail.includes("15") || !d.avail.includes("16") || !d.soft.includes("07")) throw new Error(JSON.stringify(d));
})());
await t("B7: a member withdrawing from a soft booking takes only that day out", (async () => {
    const me = await raw("users/mem");
    await assertSucceeds(save(mem, [{ op: "update", col: "avail", id: "mem_2026-12", data: { avail: FV.remove("15"), soft: FV.remove("15"), withdrawn: FV.union("15"), times: { "16": "09:00-18:00" },
        updatedAt: s3now(), updatedBy: "mem@x.com", name: me.displayName || "", casualId: me.casualId || "" } }]));
    const d = await raw("avail/mem_2026-12");
    if (d.soft.includes("15") || !d.soft.includes("07") || !d.withdrawn.includes("15") || !d.conf.includes("08")) throw new Error(JSON.stringify(d));
})());
await t("B7: a member still can't add a soft booking for themselves that way", assertFails(save(mem, [{ op: "update", col: "avail", id: "mem_2026-12", data: { soft: FV.union("20"), updatedAt: s3now(), updatedBy: "mem@x.com" } }])));
await t("B7: two crew adding venues at sign-out at once: both stay", (async () => {
    const add = (who, v) => save(who, [{ op: "merge", col: "settings", id: "venues", data: { list: FV.union(v), colors: { [v]: "#123456" } } }]);
    await both(add(mem, "S3 Hall A"), add(mem2, "S3 Hall B"));
    const l = (await raw("settings/venues")).list;
    if (!l.includes("S3 Hall A") || !l.includes("S3 Hall B")) throw new Error(l.join());
})());
// jobs.js jobCrewOp: the job's crew is read inside the save, and the shared sign-out list gets the same crew
const crewAdd = (jobId, uid) => ({ op: "read", reads: [["jobs", jobId]], build: ([d]) => { const crewUids = [...new Set([...(d.crewUids || []), uid])];
    return [{ op: "update", col: "jobs", id: jobId, data: { crew: [...(d.crew || []).filter(c => c.uid !== uid), { uid, name: uid, role: "ST" }], crewUids } },
        { op: "update", col: "shows", id: "job_" + jobId, data: { crewUids, updatedAt: s3now(), updatedBy: "x" } }]; } });
await t("B7: two bookers adding different people to one show at once: both stay (and its sign-out list matches)", (async () => {
    await both(save(coRO, [crewAdd("S3J", "mem2")]), save(as("coCond"), [crewAdd("S3J", "memAll")]));
    const j = await raw("jobs/S3J"), sh = await raw("shows/job_S3J");
    if (j.crewUids.join() !== [...j.crewUids].join() || !["mem", "mem2", "memAll"].every(u => j.crewUids.includes(u) && j.crew.some(c => c.uid === u)) || sh.crewUids.join() !== j.crewUids.join())
        throw new Error(JSON.stringify({ j: j.crewUids, s: sh.crewUids }));
})());
// shows.js saveSharedTicks: the list is read inside the save and only that line's tick changes
const tickOp = (i, on) => ({ op: "read", reads: [["shows", "job_S3K"]], build: ([d]) => [{ op: "update", col: "shows", id: "job_S3K",
    data: { items: d.items.map((it, k) => k === i ? { ...it, accounted: on } : it), updatedAt: s3now(), updatedBy: "x" } }] });
await t("B7: two crew ticking different gear lines at once: both ticks stay", (async () => {
    await both(save(mem, [tickOp(0, true)]), save(mem2, [tickOp(1, true)]));
    const it = (await raw("shows/job_S3K")).items;
    if (!it[0].accounted || !it[1].accounted) throw new Error(JSON.stringify(it));
})());
await t("B7: two bookers ticking crew roles for one person at once: both stay", (async () => {
    const tick = (who, r) => save(who, [{ op: "merge", col: "crewRoles", id: "all", data: { roles: { mem: FV.union(r) }, updatedAt: s3now(), updatedBy: "booker" } }]);
    await both(tick(coRO, "CRS"), tick(as("coCond"), "S3R"));
    const r = (await raw("crewRoles/all")).roles.mem;
    if (!r.includes("CRS") || !r.includes("S3R")) throw new Error(r.join());
})());
// B8: jobs.js dayStateOp when the person's month isn't loaded: read their record inside the save and clear the day only if booked
await t("B8: taking someone off a show clears their booked day even when their month isn't loaded", (async () => {
    const clear = { op: "read", reads: [["avail", "mem2_2026-12"]], build: ([d]) => !d || !(d.soft.includes("10") || d.conf.includes("10")) ? []
        : [{ op: "update", col: "avail", id: "mem2_2026-12", data: { soft: FV.remove("10"), conf: FV.remove("10"), withdrawn: FV.remove("10"), updatedAt: s3now(), updatedBy: "coro@x.com" } }] };
    const off = { op: "read", reads: [["jobs", "S3B"]], build: ([d]) => [{ op: "update", col: "jobs", id: "S3B", data: { crew: d.crew.filter(c => c.uid !== "mem2"), crewUids: d.crewUids.filter(u => u !== "mem2") } }] };
    await assertSucceeds(save(coRO, [off, clear]));
    const d = await raw("avail/mem2_2026-12");
    if (d.soft.includes("10") || !d.avail.includes("10") || (await raw("jobs/S3B")).crewUids.length) throw new Error(JSON.stringify(d));
})());
// M11: the change record
await t("M11: a member can't drop a bundle from the change record", (async () => {
    const m = await raw("invMeta/changes"); const bundles = { ...m.bundles }; delete bundles[Object.keys(bundles)[0]];
    await assertFails(setDoc(doc(mem, "invMeta/changes"), { ...m, seq: m.seq + 1, bundles }));
})());
await t("M11: a member can't rewrite more than 20 bundles in one save", (async () => {
    const m = await raw("invMeta/changes"); const bundles = { ...m.bundles };
    for (let i = 0; i < 21; i++) bundles["fake-" + i] = { cat: "X", v: m.seq + 1, n: 0, sz: 0 };
    await assertFails(setDoc(doc(mem, "invMeta/changes"), { ...m, seq: m.seq + 1, bundles }));
})());
await t("M11: an ordinary member save still moves the change record on", (async () => {
    const s0 = await metaSeq(); B.index.clear();
    await assertSucceeds(save(as("condMem"), [{ op: "update", col: "inventory", id: "wired1", data: { condition: "Available" } }]));
    if (await metaSeq() !== s0 + 1) throw new Error("seq");
})());
// ===== Stage 4a (B11) =====
// The save path may now look up an asset (or its category's bundles) inside the transaction when this browser's copy
// can't vouch for where it lives; that must work for a person who sees only some categories, also for a brand-new asset.
await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "users/addCrew"), prof("addcrew@x.com", "Member", {
    viewCats: ["Wired Mics"], editCats: ["Wired Mics"], editCols: ["remarks"], perm: permWith(MEM, { catalogue: { addDetailed: true, addGeneral: true } }) })));
await t("stage 4a: a person seeing some categories adds an asset when the save has to look it up", (async () => {
    const s0 = await metaSeq();
    await assertSucceeds(save(as("addCrew"), [{ op: "set", col: "inventory", id: "s4new", data: { category: "Wired Mics", model: "S4", kind: "detailed" } }]));
    const b = await raw("invBundles/" + await bundleOf("s4new")), m = await raw("invMeta/changes");
    if (!b.items.s4new || m.seq !== s0 + 1 || m.recent[0].b !== "") throw new Error("not saved into its bundle, or no list marker");
})());
await t("stage 4a: ...and edits it the same way", assertSucceeds(save(as("addCrew"), [{ op: "update", col: "inventory", id: "s4new", data: { remarks: "x" } }])));

// ===== Fix round A =====
// H1: a Co-Admin's 10-unit approval stopped after part 1 (8 units On Loan for the loan, loan still "requested"), then a
// reload. Approving again sends only the units not yet set aside plus the loan; rejecting instead puts the 8 back. Ops as loans.js builds them.
// (fix-sync H15: a non-Admin part holds at most 8 assets, was 9.)
const FA_PART = 8;
await (async () => {
    const ops = Array.from({ length: 20 }, (_, i) => ({ op: "set", col: "inventory", id: s3id(80 + i), data: { kind: "detailed", category: "S3 Mics", brand: "Shure", model: "ULXD",
        serialNo: "FA-" + i, itemSpace: "Store", itemLocation: "Rack A", condition: "Available", remarks: "-" } }));
    await save(as("primary"), ops, true);
})();
const faApprove = (lid, from, n) => [{ op: "update", col: "loans", id: lid, data: { status: "approved", assigned: Array.from({ length: n }, (_, k) => ({ assetId: s3id(from + k), prevCondition: "Available" })), history: [{ status: "approved" }] } },
    ...Array.from({ length: n }, (_, k) => [{ op: "update", col: "inventory", id: s3id(from + k), data: { condition: "On Loan", wfCol: "loans", wfRef: lid, wfStep: "approved:" + (++S3.n), updatedAt: s3now(), updatedBy: "coro@x.com" } },
        s3log("coRO", "Loan approved", s3id(from + k), { ticketId: lid })]).flat()];
const faStop = async (lid, from) => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "loans/" + lid), { status: "requested", requestedByUid: "mem", assigned: [], history: [] }));
    B.index.clear(); B.setTrusted(() => false);
    let err = null;
    try { await B.commitTx(flaky(coRO, 2), NS, faApprove(lid, from, 10)); } catch (e) { err = e; }
    let onLoan = 0; for (let i = from; i < from + 10; i++) if ((await raw("inventory/" + s3id(i))).wfRef === lid) onLoan++;
    if (!err || !err.partial || onLoan !== FA_PART || (await raw("loans/" + lid)).status !== "requested") throw new Error(`setup: not stopped after ${FA_PART} units (${onLoan})`);
};
await t("Fix A H1: approving again after a stopped approval saves the last units and the loan (the 8 set aside aren't sent again)", (async () => {
    await faStop("FAL1", 80);
    const all = faApprove("FAL1", 80, 10), rest = Array.from({ length: 10 - FA_PART }, (_, k) => s3id(80 + FA_PART + k));
    await assertSucceeds(save(coRO, all.filter(o => o.col === "loans" || rest.includes(o.id) || (o.data && rest.includes(o.data.assetId)))));
    const l = await raw("loans/FAL1");
    let onLoan = 0; for (let i = 80; i < 90; i++) if ((await raw("inventory/" + s3id(i))).condition === "On Loan") onLoan++;
    if (l.status !== "approved" || l.assigned.length !== 10 || onLoan !== 10 || !(await s3inStep(80, 10))) throw new Error(`loan ${l.status} onLoan ${onLoan}`);
})());
await t("Fix A H1: rejecting a loan with 8 units set aside by a stopped approval puts them back to Available", (async () => {
    await faStop("FAL2", 90);
    const ops = [{ op: "update", col: "loans", id: "FAL2", data: { status: "rejected", rejectReason: "no", rejectedBy: "coro@x.com", rejectedAt: s3now(), history: [{ status: "rejected" }] } },
        s3log("coRO", "Loan rejected", "", { ticketId: "FAL2" }),
        ...Array.from({ length: FA_PART }, (_, k) => ({ op: "update", col: "inventory", id: s3id(90 + k), data: { condition: "Available", wfCol: "loans", wfRef: "FAL2", wfStep: "rejected:" + (++S3.n), updatedAt: s3now(), updatedBy: "coro@x.com" } }))];
    await assertSucceeds(save(coRO, ops));
    let avail = 0; for (let i = 90; i < 100; i++) if ((await raw("inventory/" + s3id(i))).condition === "Available") avail++;
    if ((await raw("loans/FAL2")).status !== "rejected" || avail !== 10 || !(await s3inStep(90, 10))) throw new Error("avail " + avail);
})());
await t("Fix A H1: ...but the borrower can't move those units themselves (the app asks them to get a loan manager)", (async () => {
    await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "inventory/" + s3id(90)), { condition: "On Loan", wfCol: "loans", wfRef: "FAL2", wfStep: "approved:x" }));
    await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "loans/FAL2"), { status: "requested" }));
    await assertFails(save(mem, [{ op: "update", col: "loans", id: "FAL2", data: { status: "cancelled", cancelledAt: s3now(), history: [{ status: "cancelled" }] } },
        { op: "update", col: "inventory", id: s3id(90), data: { condition: "Available", wfCol: "loans", wfRef: "FAL2", wfStep: "cancelled:1", updatedAt: s3now(), updatedBy: "mem@x.com" } }]));
})());
// ===== Stage 5 (B5) =====
const co5 = as("co5");
// A finished round's lines go in part records (auditLines/{roundId}_{n}) written in the same batch that closes the round.
const s5line = (i, checked) => ({ id: "asset" + String(i).padStart(15, "0"), label: "SM58 #" + i + " (Internal 10" + i + ")", model: "Shure SM58 Vocal Microphone",
    category: "Wired Mics", location: "Rack " + (i % 40) + " / Drawer " + (i % 7), condition: "Available", qty: 1, checked,
    by: checked ? "Farah Binte Abdullah" : "", at: checked ? "2026-11-20T09:15:00.000Z" : "" });
const s5lines = n => Array.from({ length: n }, (_, i) => s5line(i, i % 3 !== 0));
const s5big = s5lines(5000);
const s5bytes = Buffer.byteLength(JSON.stringify(s5big));
await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put("users/co5", prof("co5@x.com", "Co-Admin"));     // "co" is disabled by the check before the Stage 3 block
    for (const id of ["B5a", "B5b", "B5c", "B5d"]) await put("audits/" + id, { status: "open", venue: "Warehouse", name: "Nov", shards: 1 });
    await put("audits/B5old", { status: "closed", venue: "Warehouse", name: "Oct", closedAt: "2026-10-30T10:00:00Z", summary: { total: 1, checked: 1, parts: 1 } });
    await put("auditLines/B5old_0", { roundId: "B5old", part: 0, items: [s5line(1, true)] });
});
const s5rejects = async (p, re) => { try { await p; } catch (e) { if (re.test(String(e.message))) { console.log("  (refused with: " + String(e.message).split("\n")[0].slice(0, 160) + ")"); return; } throw new Error("refused for another reason: " + e.message); } throw new Error("was accepted"); };
// the bug: 5,000 lines inside the round's own record are over Firestore's 1 MiB per record, so the round can't be finished
await t(`s5 B5 bug: finishing a 5,000-asset round with its lines inside the record fails (${Math.round(s5bytes / 1024)} KB > 1 MiB)`,
    s5rejects(updateDoc(doc(co5, "audits/B5a"), { status: "closed", closedAt: "2026-11-20T10:00:00Z", summary: { total: 5000, checked: 3333, discrepancies: 0, items: s5big } }),
        /maximum|too large|exceeds|size/i));
const s5parts = items => { const out = []; for (let i = 0; i < items.length; i += 2000) out.push(items.slice(i, i + 2000)); return out; };
const s5finish = (who, rid, parts, extra = {}) => {
    const b = writeBatch(who);
    b.update(doc(who, "audits/" + rid), { status: "closed", closedAt: "2026-11-20T10:00:00Z", summary: { total: 5000, checked: 3333, discrepancies: 0, parts: parts.length }, ...extra });
    parts.forEach((p, n) => b.set(doc(who, `auditLines/${rid}_${n}`), { roundId: rid, part: n, items: p }));
    b.delete(doc(who, `checkTicks/${rid}_0`));
    return b.commit();
};
await t("s5 B5 fix: the same round finishes with its lines in 3 part records, in one batch", assertSucceeds(s5finish(co5, "B5a", s5parts(s5big))));
await t("s5 B5: history readers read the parts", assertSucceeds(getDoc(doc(co5, "auditLines/B5a_2")).then(d => { if (d.data().items.length !== 1000) throw new Error("wrong part"); })));
await t("s5 B5: members without check history can't read the parts", assertFails(getDoc(doc(mem, "auditLines/B5a_0"))));
await t("s5 B5: a part can't be written for a round that is not being finished in the same batch", assertFails(setDoc(doc(co5, "auditLines/B5b_0"), { roundId: "B5b", part: 0, items: [] })));
await t("s5 B5: ...nor added to a round already finished", assertFails(setDoc(doc(co5, "auditLines/B5old_1"), { roundId: "B5old", part: 1, items: [] })));
await t("s5 B5: ...nor changed afterwards", assertFails(updateDoc(doc(co5, "auditLines/B5a_0"), { items: [] })));
await t("s5 B5: a part beyond the round's count is refused", assertFails(s5finish(co5, "B5b", [[s5line(1, true)], [s5line(2, true)]], { summary: { total: 2, checked: 2, parts: 1 } })));
await t("s5 B5: a part under another round's id is refused", assertFails((() => { const b = writeBatch(co5);
    b.update(doc(co5, "audits/B5c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co5, "auditLines/B5a_7"), { roundId: "B5c", part: 0, items: [] }); return b.commit(); })()));
await t("s5 B5: a part with extra fields is refused", assertFails((() => { const b = writeBatch(co5);
    b.update(doc(co5, "audits/B5c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co5, "auditLines/B5c_0"), { roundId: "B5c", part: 0, items: [], note: "x" }); return b.commit(); })()));
await t("s5 B5: ...while the same batch without them is accepted", assertSucceeds((() => { const b = writeBatch(co5);
    b.update(doc(co5, "audits/B5c"), { status: "closed", summary: { total: 1, checked: 1, parts: 1 } }); b.set(doc(co5, "auditLines/B5c_0"), { roundId: "B5c", part: 0, items: [] }); return b.commit(); })()));
await t("s5 B5: a member can't write parts (no check.rounds)", assertFails(s5finish(mem, "B5d", [[s5line(1, true)]], { summary: { total: 1, checked: 1, parts: 1 } })));
await t("s5 B5: a member can't delete parts", assertFails(deleteDoc(doc(mem, "auditLines/B5old_0"))));
await t("s5 B5: deleting a round from History deletes its parts in the same batch", assertSucceeds((() => { const b = writeBatch(co5);
    b.delete(doc(co5, "audits/B5a")); [0, 1, 2].forEach(n => b.delete(doc(co5, `auditLines/B5a_${n}`))); return b.commit(); })()));
// the rules from before this stage (the same file without the part records): what the new app meets if it is uploaded first
const oldRulesText = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8").replace(/\n    \/\/ ---------- B5:[\s\S]*?(?=\n    \/\/ ---------- ticks:)/, "\n");
const envOld = await initializeTestEnvironment({ projectId: "demo-showbase-oldrules", firestore: { rules: oldRulesText } });
await envOld.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/co"), prof("co@x.com", "Co-Admin"));
    for (const id of ["O1", "O2"]) await setDoc(doc(db, "audits/" + id), { status: "open", venue: "Warehouse", name: "Nov", shards: 1 });
});
const coOld = envOld.authenticatedContext("co", { email: "co@x.com", email_verified: true }).firestore();
await t("s5 B5 old rules: the part records are refused as a whole batch (the app then falls back)", assertFails(s5finish(coOld, "O1", [[s5line(1, true)]], { summary: { total: 1, checked: 1, parts: 1 } })));
await t("s5 B5 old rules: ...nothing was saved, the round is still open", envOld.withSecurityRulesDisabled(async ctx => {
    if ((await getDoc(doc(ctx.firestore(), "audits/O1"))).data().status !== "open") throw new Error("half saved");
}));
await t("s5 B5 old rules: the fallback (lines inside the round, a small round) is accepted", assertSucceeds(updateDoc(doc(coOld, "audits/O1"),
    { status: "closed", closedAt: "2026-11-20T10:00:00Z", summary: { total: 500, checked: 400, discrepancies: 0, items: s5lines(500) } })));
await envOld.cleanup();
// ===== Fix round B (H12) =====
// Admins follow pending sign-ups live (people.js watch with pending); the rules let exactly Admins list them.
await t("H12: an Admin lists pending sign-ups", assertSucceeds(q2(as("admin2"), "users", where("status", "==", "pending"))));
await t("H12: a Co-Admin who books crew can't list pending sign-ups", assertFails(q2(co, "users", where("status", "==", "pending"))));
await t("H12: a Co-Admin who resets passwords can't either", assertFails(q2(as("coPw"), "users", where("status", "==", "pending"))));
await t("H12: a Member can't either", assertFails(q2(mem, "users", where("status", "==", "pending"))));

await env.cleanup();
const passed = results.filter(r => r[1]).length;
console.log(`\n${passed}/${results.length} rules checks passed`);
process.exit(passed === results.length ? 0 : 1);
