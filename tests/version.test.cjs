// The version number lives in ONE place, public/js/version.js (M8). This fails if package.json, the README header
// or sw.js disagree with it.  Run: node tests/version.test.cjs   (no npm install needed)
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
check("version.js sets APP_VERSION like 5.20.0", typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v), v);
const pkg = JSON.parse(read("package.json")).version;
check("package.json version matches version.js", pkg === v, `package.json ${pkg}, version.js ${v}`);
const head = (read("README.md").split("\n")[0].match(/\(v(\d+\.\d+(?:\.\d+)?)\)\s*$/) || [])[1];
const short = String(v).split(".").slice(0, 2).join(".");
check("README header names the same version", head === v || head === short, `README header v${head}, version.js ${v}`);
const sw = read("public/sw.js");
check("sw.js takes its version from version.js", /importScripts\(["']js\/version\.js["']\)/.test(sw) && /APP_VERSION/.test(sw) && !/showbase-v\d/.test(sw));
const html = read("public/index.html");
check("index.html loads version.js before the app files", html.indexOf('src="js/version.js') > 0 && html.indexOf('src="js/version.js') < html.indexOf('src="js/core.js'));
// H11a: every app script and stylesheet URL carries ?v=<APP_VERSION>, so an upload never mixes new and old saved files.
const refs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"|<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(m => m[1] || m[2]).filter(u => !/^(https?:)?\/\//.test(u));
const bad = refs.filter(u => !/^(js|vendor|css)\//.test(u) || u.split("?v=")[1] !== v);
check("index.html: every js/, vendor/ and css/ file carries ?v=" + v, refs.length >= 25 && !bad.length, bad.length ? bad.join(", ") : `${refs.length} found`);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
