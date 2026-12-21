// The version number lives in ONE place, public/js/version.js. This fails if package.json, the README header,
// sw.js, the page or Settings fall out of step with it.  Run: node tests/version.test.cjs   (no npm install needed)
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name + (ok || !detail ? "" : ` (${detail})`)); };

const ctx = {};
vm.createContext(ctx);
vm.runInContext(read("public/js/version.js"), ctx);
const v = ctx.APP_VERSION;
check("version.js sets APP_VERSION like 6.3.0", typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v), String(v));

const pkg = JSON.parse(read("package.json")).version;
check("package.json version matches version.js", pkg === v, `package.json ${pkg}, version.js ${v}`);

const head = (read("README.md").split(/\r?\n/)[0].match(/\(v(\d+\.\d+(?:\.\d+)?)\)\s*$/) || [])[1];
const short = String(v).split(".").slice(0, 2).join(".");
check("README header names the same version", head === v || head === short, `README header v${head}, version.js ${v}`);

// The service worker: no number typed into it, it reads version.js, and it really ends up with that number.
const sw = read("public/sw.js");
check("sw.js has no version number of its own", !/showbase-v\d/.test(sw) && !/VERSION\s*=\s*["'`][^"'`]*\d+\.\d+/.test(sw));
check("sw.js takes its version from version.js", /importScripts\(["']js\/version\.js["']\)/.test(sw) && /APP_VERSION/.test(sw));
(() => {
    // Run sw.js the way a browser would, with a stand-in importScripts, and read the name it gives its saved copy.
    const opened = [];
    const swCtx = {
        self: { addEventListener() {}, skipWaiting() {}, clients: { claim() {} }, location: { origin: "https://example.invalid" } },
        caches: { open: n => { opened.push(n); return Promise.resolve({ addAll: () => Promise.resolve(), put: () => Promise.resolve() }); }, keys: () => Promise.resolve([]), match: () => Promise.resolve(undefined) },
        importScripts: f => vm.runInContext(read(path.join("public", f)), swCtx),
        URL, fetch: () => Promise.reject(new Error("offline")), console
    };
    vm.createContext(swCtx);
    let name = null, err = "";
    try { vm.runInContext(sw + "\n;globalThis.__name = VERSION;", swCtx); name = swCtx.__name; } catch (e) { err = String(e); }
    check("the service worker names its saved copy showbase-v<version>", name === "showbase-v" + v, err || `got ${name}`);
})();

// The page: version.js loads before every other app file, and Settings prints the number from it.
const html = read("public/index.html");
const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m => m[1]).filter(u => !/^(https?:)?\/\//.test(u));
const at = srcs.findIndex(u => u.split("?")[0] === "js/version.js");
const firstApp = srcs.findIndex(u => /^js\//.test(u));
check("index.html loads version.js before the other app files", at >= 0 && at === firstApp, `version.js is script ${at}, first js/ file is ${firstApp}`);
check("index.html loads version.js once", srcs.filter(u => u.split("?")[0] === "js/version.js").length === 1);
const admin = read("public/js/admin.js");
check("Settings prints APP_VERSION (admin.js), with no number typed in", /app-version/.test(admin) && /APP_VERSION/.test(admin) && !/Showbase version \d/.test(admin));
const shell = read("public/js/shell.js");
check("the page registers sw.js and asks for uncached update checks", /serviceWorker\.register\(\s*["']sw\.js["']\s*,\s*\{\s*updateViaCache:\s*["']none["']\s*\}\s*\)/.test(shell));

// Nothing else in the app carries its own copy of the number.
const stray = ["public/manifest.webmanifest", "public/js/shell.js", "public/js/core.js", "public/js/admin.js"].filter(f => read(f).includes(v));
check("no other app file has the version typed into it", !stray.length, stray.join(", "));

console.log(`\n${pass}/${pass + fail} version checks passed`);
process.exit(fail ? 1 : 0);
