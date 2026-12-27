// v7.0 checks: per-show status, call times, hide/publish months, softbook alerts, phone notifications, colours, Sheet choice.
// Run: node tests/v70.test.cjs   (no npm install needed)
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };
const grab = (file, startRe, endRe) => { const s = read(file), i = s.search(startRe); if (i < 0) throw new Error("missing " + startRe); const rest = s.slice(i), j = rest.search(endRe); return rest.slice(0, j + rest.slice(j).indexOf("\n") + 1); };

// call times
const ctx = { uniq: a => [...new Set(a.filter(Boolean))] };
vm.createContext(ctx);
vm.runInContext(grab("public/js/jobs.js", /^function parseTime/m, /^}$/m), ctx);
vm.runInContext(grab("public/js/jobs.js", /^function fmtTime/m, /^}$/m), ctx);
vm.runInContext(grab("public/js/jobs.js", /^function parseCallTimes/m, /^}$/m), ctx);
vm.runInContext(grab("public/js/jobs.js", /^const fmtCallTimes/m, /\n/), ctx);
const P = t => vm.runInContext(`parseCallTimes(${JSON.stringify(t)})`, ctx);
check("call times: one window", JSON.stringify(P("0330-1200").list) === JSON.stringify([{ from: "03:30", to: "12:00" }]));
check("call times: two labelled windows", (() => { const r = P("Setup/1430-1830, Strike/2200-0000").list; return r.length === 2 && r[0].label === "Setup" && r[1].label === "Strike" && r[1].to === "00:00"; })());
check("call times: three windows refused", !!P("0100-0200, 0300-0400, 0500-0600").error);
check("call times: nonsense refused", !!P("morning").error && !!P("2500-2600").error);
check("call times: empty = none", P("").list.length === 0);
check("call times print back as typed", vm.runInContext(`fmtCallTimes(parseCallTimes("Setup/1430-1830, Strike/2200-0000").list)`, ctx) === "Setup/1430-1830, Strike/2200-0000");

// publish / hide
const c2 = { settings: { app: null }, can: () => false };
vm.createContext(c2);
vm.runInContext(grab("public/js/core.js", /^const PUBLISH_FROM/m, /^const memberBlind/m), c2);
const q = e => vm.runInContext(e, c2);
check("months before Jan 2027 are always visible", q('monthPublished("2026-12")') === true);
check("Jan 2027 starts hidden", q('monthPublished("2027-01")') === false);
c2.settings.app = { publishedMonths: ["2027-01"] };
check("...and shows once published", q('monthPublished("2027-01")') === true && q('monthPublished("2027-02")') === false);
check("a member is blind in a hidden month, a booker never", q('memberBlind("2027-02")') === true && (c2.can = () => true, q('memberBlind("2027-02")')) === false);

const jobs = read("public/js/jobs.js"), avail = read("public/js/availability.js"), today = read("public/js/today.js"), rules = read("firestore.rules"), perms = read("public/js/perms.js");
check("per-show status: each crew entry keeps its own Soft/Confirmed", /e\.st === "S" \|\| e\.st === "C"\) \? e\.st : st/.test(jobs));
check("a show is confirmed only when everyone on it is", /const showConfirmed = /.test(jobs) && /live\.every\(c => crewStatus\(j, c\.uid\) === "C"\)/.test(jobs));
check("Confirm all button on the show editor", /id="je-confirm-all"/.test(jobs));
check("withdrawing from a soft booking leaves a note for the Today page", /col: "alerts"/.test(avail) && /softAlertsHtml\(\)/.test(today));
check("alerts close with an X saved in the person's own record", /closeSoftAlert/.test(today) && /col: "prefs"/.test(today));
check("the alert needs a permission (off for everyone but Admins; a Member's old value doesn't count)", /key: "softAlert"/.test(perms) && /MEMBER_OPENED = \[[^\]]*"avail\.softAlert"/.test(perms) && /avail: \{ softAlert: false/.test(perms));
check("rules: alerts and prefs blocks exist", /match \/alerts\/\{alertId\}/.test(rules) && /match \/prefs\/\{userId\}/.test(rules));
check("booking banner has an X and no Got it button", /booking-bar-x/.test(avail) && !/Got it/.test(avail));
check("phone notifications: service worker shows pushes", /addEventListener\("push"/.test(read("public/sw.js")) && /notificationclick/.test(read("public/sw.js")));
check("Shows script manifest asks for the messaging scope", /firebase\.messaging/.test(read("apps-script/shows/appsscript.json")));
check("Settings: colours, Sheet choice, crew roles panels", /coloursPanelHtml/.test(read("public/js/admin.js")) && /sheetPanelHtml/.test(read("public/js/admin.js")));
check("Shows script uses the Sheet picked in Settings", /pickedId/.test(read("apps-script/shows/Code.gs")));
check("gear pre-list on the show form and shown to the crew", /je-gearplan/.test(jobs) && /gearPlanHtml/.test(read("public/js/events.js")));
console.log(`\n${pass}/${pass + fail} v7.0 checks passed`);
process.exit(fail ? 1 : 0);
