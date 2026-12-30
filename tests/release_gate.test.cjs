// The release gate: GitHub must run every automatic check before it publishes the site, and publish only when all
// of them pass. This reads .github/workflows/deploy-pages.yml and fails if the gate has been weakened, or if a
// check it relies on (Guides, Sheet import, the walk-through, the rules checks) has gone missing.
// Run: node tests/release_gate.test.cjs   (no npm install needed)
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const has = f => fs.existsSync(path.join(root, f));

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name + (ok || !detail ? "" : ` (${detail})`)); };

const wf = read(".github/workflows/deploy-pages.yml");
const code = wf.split("\n").filter(l => !/^\s*#/.test(l)).join("\n");      // comments can't satisfy a check

// Cut the file into its jobs: under "jobs:", a job starts at a line indented by exactly two spaces.
const jobsAt = code.indexOf("\njobs:\n");
const jobs = {};
if (jobsAt >= 0) {
    let cur = null;
    code.slice(jobsAt + 7).split("\n").forEach(l => {
        const m = l.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
        if (m) { cur = m[1]; jobs[cur] = ""; } else if (cur) jobs[cur] += l + "\n";
    });
}
const head = jobsAt >= 0 ? code.slice(0, jobsAt) : code;
const J = n => jobs[n] || "";

check("the workflow has the three check jobs and the publish job", ["small", "rules", "walk", "deploy"].every(n => n in jobs), Object.keys(jobs).join(", "));

// 1. Small checks: one runner that finds every tests/*.test.cjs by itself.
check("small checks: runs tests/run_small_checks.cjs", /^\s*run:\s*node tests\/run_small_checks\.cjs\s*$/m.test(J("small")));
const runner = has("tests/run_small_checks.cjs") ? read("tests/run_small_checks.cjs") : "";
check("small checks: the runner finds every *.test.cjs itself (no hand-kept list)", /readdirSync\(dir\)/.test(runner) && /endsWith\("\.test\.cjs"\)/.test(runner) && /process\.exit\(failed\.length \? 1 : 0\)/.test(runner));
const expected = ["version", "release_gate", "bundles", "people", "backup_sheet", "shows_sync", "guides_script", "sheet_import_script", "csv_import", "bookings", "roster_queue", "backup_queue", "stock_parts", "opening", "rounds", "small_fixes"];
const missing = expected.filter(n => !has(`tests/${n}.test.cjs`));
check("small checks: the Guides, Sheet import and other v6 check files are all still there", !missing.length, "missing: " + missing.join(", "));
const pkg = JSON.parse(read("package.json"));
const dead = Object.entries(pkg.scripts || {}).map(([k, s]) => [k, (String(s).match(/tests\/[\w.-]+\.(?:cjs|mjs|py)/) || [])[0]]).filter(([, f]) => f && !has(f));
check("every test command in package.json points at a file that exists", !dead.length, dead.map(([k, f]) => `${k} -> ${f}`).join(", "));

// 2. Database rules on the emulator.
check("rules: runs npm run test:rules", /^\s*run:\s*npm run test:rules\s*$/m.test(J("rules")) && /tests\/rules\.test\.mjs/.test(pkg.scripts["test:rules"] || "") && has("tests/rules.test.mjs"));
check("rules: installs Java and the test tools first", /actions\/setup-java@/.test(J("rules")) && /^\s*run:\s*npm (install|ci)\b/m.test(J("rules")));

// 3. Walk-through in demo mode, with its Guides and Sheet import checks.
check("walk-through: runs tests/e2e_demo.py against the demo page", /python tests\/e2e_demo\.py "http:\/\/127\.0\.0\.1:\d+\/index\.html\?demo"/.test(J("walk")) && /playwright install/.test(J("walk")));
check("walk-through: also runs tests/e2e_v70.py (roles, colours, hidden months, shared gear)", /python tests\/e2e_v70\.py "http:\/\/127\.0\.0\.1:\d+\/index\.html\?demo"/.test(J("walk")) && has("tests/e2e_v70.py")
    && /sys\.exit\(1 if bad else 0\)/.test(read("tests/e2e_v70.py")) && (J("walk").match(/\n\s*done\n(?:\s*echo [^\n]*\n)?\s*exit 1\n/g) || []).length === 2);
check("walk-through: the job fails when both tries fail", /\n\s*done\n(?:\s*echo [^\n]*\n)?\s*exit 1\n/.test(J("walk")));
const e2e = has("tests/e2e_demo.py") ? read("tests/e2e_demo.py") : "";
const count = re => (e2e.match(re) || []).length;
check("walk-through: still has its Guides checks", count(/check\("v5\.27:/g) >= 40 && /guidesmanage/.test(e2e), `${count(/check\("v5\.27:/g)} found`);
check("walk-through: still has its Import from Google Sheet checks", count(/check\("v6(?:\.\d)?: [^"]*(?:Sheet|Add |General|row)/g) >= 10 && /data-imp=/.test(e2e), `${count(/check\("v6(?:\.\d)?: [^"]*(?:Sheet|Add |General|row)/g)} found`);
check("walk-through: ends by failing if any check failed", /sys\.exit\(0 if passed == len\(results\) else 1\)/.test(e2e));

// 4. Publishing waits for all three, and nothing lets a failure through.
const needs = (J("deploy").match(/^\s*needs:\s*\[([^\]]*)\]/m) || [, ""])[1].split(",").map(s => s.trim()).filter(Boolean).sort().join(",");
check("publish: waits for small, rules and walk", needs === "rules,small,walk", "needs: " + needs);
const cond = (J("deploy").match(/^\s*if:\s*(.*)$/m) || [, ""])[1];
check("publish: only when all three passed (or the owner ticked the box on a manual run)",
    ["small", "rules", "walk"].every(n => cond.includes(`needs.${n}.result == 'success'`)) && /!cancelled\(\)/.test(cond)
    && /github\.event_name == 'workflow_dispatch' && inputs\.publish_even_if_tests_fail/.test(cond) && !/always\(\)\s*(\}\}|$)/.test(cond), cond);
// A pull request to main is tested by GitHub, and is never published.
check("a pull request to main runs the checks", /\n  pull_request:\n\s+branches:\s*\[main\]\n/.test(head));
check("publish: never for a pull request", /^\$\{\{\s*!cancelled\(\) && github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/main' && \(/.test(cond), cond);
check("a pull request's checks have their own queue, so they cannot cancel a publish run",
    /\nconcurrency:\n\s+group:\s*\$\{\{ github\.event_name == 'pull_request' && format\('checks-\{0\}', github\.ref\) \|\| 'pages' \}\}\n/.test(head));
check("publish: the manual box is off unless ticked", /publish_even_if_tests_fail:\n(?:\s+.*\n)*?\s+default:\s*false/.test(head));
// v7.3: the newest walk-throughs are part of the gate, every tool is one exact version, and the tries fit in the time limit.
["e2e_v73", "e2e_v732", "e2e_v736"].forEach(f => check(`walk-through: also runs tests/${f}.py, which fails when a check fails`,
    new RegExp(`&& timeout \\d+ python tests/${f}\\.py "http`).test(J("walk")) && has(`tests/${f}.py`) && /sys\.exit\(/.test(read(`tests/${f}.py`))));
const uses = [...code.matchAll(/uses:\s*(\S+)/g)].map(m => m[1]);
check("every GitHub tool is pinned to one exact version", uses.length >= 8 && uses.every(u => /@[0-9a-f]{40}$/.test(u)), uses.filter(u => !/@[0-9a-f]{40}$/.test(u)).join(", "));
check("the test tools are exact versions too", /playwright==\d+\.\d+\.\d+/.test(J("walk")) && /run: npm ci /.test(J("rules")) && has("package-lock.json"));
const tries = [...J("walk").matchAll(/timeout (\d+) python/g)].reduce((n, m) => n + 2 * +m[1], 0) / 60, limit = +(J("walk").match(/timeout-minutes:\s*(\d+)/) || [])[1];
check("walk-through: the job's time limit covers every try", limit >= tries + 5, `${tries} min of tries, limit ${limit}`);
check("publish: a second upload never cuts off a publish", /cancel-in-progress:\s*\$\{\{ github\.event_name == 'pull_request' \}\}/.test(head));
const lenient = ["small", "rules", "walk"].filter(n => /continue-on-error:\s*true/.test(J(n)) || /run_small_checks\.cjs.*\|\|/.test(J(n)) || /test:rules.*\|\|/.test(J(n)));
check("no check job is allowed to fail quietly", !lenient.length, lenient.join(", "));
const publishers = Object.keys(jobs).filter(n => /deploy-pages@|upload-pages-artifact@|pages:\s*write/.test(J(n)));
check("only the publish job can publish", publishers.join(",") === "deploy" && !/pages:\s*write/.test(head), publishers.join(", "));
check("publish: sends the public folder", /upload-pages-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+path:\s*public\s*\n/.test(J("deploy")));

// 5. It runs for every upload that could change the site or a check.
const paths = ["public/**", "tests/**", "apps-script/**", "firestore.rules", "package.json", "README.md", ".github/workflows/deploy-pages.yml"];
const notWatched = paths.filter(p => !head.includes(`- "${p}"`));
check("runs on uploads to main that touch the app, the checks, the scripts, the rules or the version", /branches:\s*\[main\]/.test(head) && !notWatched.length, "not watched: " + notWatched.join(", "));

console.log(`\n${pass}/${pass + fail} release gate checks passed`);
process.exit(fail ? 1 : 0);
