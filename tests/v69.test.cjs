// v6.9 checks: crew role list from Settings, compulsory manpower, break per show, roster colours only, no Maps link, faster sign-in.
// Run: node tests/v69.test.cjs   (no npm install needed)
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name); };

// --- pull single top-level definitions out of the app files and run them ---
const grab = (file, startRe, endRe) => { const s = read(file), i = s.search(startRe); if (i < 0) throw new Error("missing " + startRe); const rest = s.slice(i), j = rest.search(endRe); return rest.slice(0, j + rest.slice(j).indexOf("\n") + 1); };
const ctx = { window: { APP_CONFIG: { crewRoles: ["SE", "ST", "CRS", "NEW"] } }, settings: { app: null }, crewRoleMap: { u1: ["OLD"] } };
vm.createContext(ctx);
vm.runInContext("const uniq = arr => Array.from(new Set(arr.filter(Boolean)));", ctx);
vm.runInContext(grab("public/js/core.js", /const crewRoles = /, /const crewRoleChoices = /), ctx);
vm.runInContext(grab("public/js/jobs.js", /function manpowerProblem/, /^}$/m), ctx);
vm.runInContext("const jobsFn = { crewRoles, crewRoleChoices, manpowerProblem };", ctx);
const J = vm.runInContext("jobsFn", ctx);

check("before Settings is used the config.js roles are the list", J.crewRoles().join() === "SE,ST,CRS,NEW");
check("before Settings is used old ticks still show as extra columns", J.crewRoleChoices().includes("OLD"));
ctx.settings.app = { crewRoleList: ["SE", "FOH", "MON"] };
check("a saved list replaces the config.js one", J.crewRoles().join() === "SE,FOH,MON");
check("a saved list hides roles that were deleted (even ones still ticked)", J.crewRoleChoices().join() === "SE,FOH,MON");
ctx.settings.app = { crewRoleList: [] };
check("an empty saved list is respected (not the config.js fallback)", J.crewRoles().length === 0);
ctx.settings.app = { crewRoleList: ["SE", "FOH"] };
check("manpower: none given is refused", !!J.manpowerProblem([]) && !!J.manpowerProblem([{ role: "", qty: 1 }]));
check("manpower: a role not on the list is refused", /not a crew role/.test(J.manpowerProblem([{ role: "XX", qty: 1 }])));
check("manpower: zero people is refused", !!J.manpowerProblem([{ role: "SE", qty: 0 }]));
check("manpower: role and number accepted (any letter case)", J.manpowerProblem([{ role: "se", qty: 2 }, { role: "FOH", qty: 1 }]) === "");

// --- source checks ---
const jobs = read("public/js/jobs.js"), avail = read("public/js/availability.js"), shell = read("public/js/shell.js"), today = read("public/js/today.js"), events = read("public/js/events.js"), css = read("public/css/base.css");
check("Maps link is gone from Today and the calendar", !/google\.com\/maps|mapsUrl|Google Maps/.test(today + events));
check("roster cells carry no show letters", /\$\{wd \? "!" : off \? "\?" : ""\}<\/td>/.test(avail) && !/slice\(0, 2\)\.toUpperCase/.test(avail));
check("both manpower fields are marked required", (jobs.match(/Manpower needed \*/g) || []).length === 2 && !/Manpower needed <span/.test(jobs));
check("both show forms save the break", /breakH: \+\$r\("#dm-break"\)/.test(jobs) && /breakH: \+\$r\("#je-break"\)/.test(jobs));
check("repeat copies keep the break", /breakH: \+j\.breakH \|\| 0/.test(jobs));
check("phone/iPad: 16px boxes kept and the rest scaled down", /pointer: coarse[\s\S]*font-size: 16px !important[\s\S]*html \{ font-size: 90%; \}/.test(css));
check("date boxes are kept inside their column on touch screens", /input\[type="date"\][\s\S]{0,200}max-width: 100%/.test(css));
check("sign-in: the profile is listened to straight away (no separate read first)", !/await store\.ensureProfile/.test(shell) && /profileMade/.test(shell));
check("sign-in shows a percentage", /loadStep\(15/.test(shell) && /id="loading-pct"/.test(read("public/index.html")));

// --- Shows script: break per show ---
const code = read("apps-script/shows/Code.gs");
check("Shows script prints the break per show as (1H)", /\+j\.breakH > 0 \? ' \(' \+ \(\+j\.breakH\) \+ 'H\)'/.test(code));
check("Shows script still understands an old '1H' note", /j\.notes && \/\^\\\(\?\\d\+/.test(code));

console.log(`\n${pass}/${pass + fail} v6.9 checks passed`);
process.exit(fail ? 1 : 0);
