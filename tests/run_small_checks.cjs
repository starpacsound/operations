// Runs every small check in this folder (tests/*.test.cjs), one after another, and fails if any of them fails.
// It finds the files itself, so a new check is picked up without anyone having to add it to a list. GitHub runs
// this before it publishes the site (.github/workflows/deploy-pages.yml), so the Guides and Sheet import checks,
// and any added later, always hold a release back when they fail.
// Run: node tests/run_small_checks.cjs   (no npm install needed)
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const dir = __dirname;
const first = ["version.test.cjs", "release_gate.test.cjs"];        // the release's own checks lead the report
const files = fs.readdirSync(dir).filter(f => f.endsWith(".test.cjs")).sort();
const order = [...first.filter(f => files.includes(f)), ...files.filter(f => !first.includes(f))];

if (!order.length) { console.log("No tests/*.test.cjs files found"); process.exit(1); }

const failed = [];
let checks = 0;
for (const f of order) {
    const r = spawnSync(process.execPath, [path.join(dir, f)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    // The summary is the last line a check prints on its normal output. Some checks also print an error they caused
    // on purpose (a refused sign-in, for example) on the error channel; that is shown only when the file fails.
    const lines = (r.stdout || "").trim().split("\n");
    const summary = lines[lines.length - 1] || "(no output)";
    const n = (summary.match(/^(\d+)\/(\d+)\b/) || [])[2];
    const ok = r.status === 0;
    if (ok && n) checks += +n;
    console.log(`${ok ? "PASS" : "FAIL"} ${f}: ${summary}`);
    if (!ok) {
        failed.push(f);
        const bad = lines.filter(l => /^FAIL\b/.test(l));
        console.log((bad.length ? bad : [...lines.slice(-15), ...(r.stderr || "").trim().split("\n").slice(-15)]).map(l => "       " + l).join("\n"));
    }
}
console.log(`\n${order.length - failed.length}/${order.length} small check files passed (${checks} checks in the files that passed)`);
if (failed.length) console.log("Failed: " + failed.join(", "));
process.exit(failed.length ? 1 : 0);
