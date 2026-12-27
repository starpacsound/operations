"use strict";
// v7.3 (S25): another website may not show the app inside its own page (it could lay its own buttons over it). Nothing is drawn there.
if (window.top !== window.self) {
    let ours = false;
    try { ours = window.top.location.origin === window.location.origin; } catch (e) { /* another website: the browser refuses the question */ }
    if (!ours) { document.documentElement.style.display = "none"; throw new Error("Showbase opens in its own tab only."); }
}
(() => {
  const call = (code, el, e) => {
    const id = /^document\.getElementById\('([\w-]+)'\)\.click\(\)$/.exec(code); if (id) return document.getElementById(id[1]).click();
    const m = /^(\w+)\(([^)]*)\)$/.exec(code.trim()); if (m && m[1] === "renderRackSoon") return renderRackSoon(); if (m && m[1] === "renderCheckSoon") return renderCheckSoon(); if (!m || typeof window[m[1]] !== "function") throw new Error("Unknown action: " + code);
    const args = m[2] ? m[2].split(",").map(a => { a = a.trim(); return a === "event" ? e : a === "this.checked" ? el.checked : a === "true" ? true : a === "false" ? false : /^\d+$/.test(a) ? +a : a.replace(/^'|'$/g, ""); }) : [];
    return window[m[1]](...args);
  };
  // Buttons drawn later may only ask for these six actions, so slipped-in HTML can't call anything else.
  const DO = { gdLoad: () => gdLoad(true), clearAllFilters: () => clearAllFilters(), clearLoanFilters: () => clearLoanFilters(), finishRound: () => finishRound(), gdForget: () => gdForget(), ipDelRow: i => ipDelRow(i), swDelRow: i => swDelRow(i) };
  document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-do]"); if (b && Object.hasOwn(DO, b.dataset.do)) { e.preventDefault(); DO[b.dataset.do](+b.dataset.i); } });
  ["click", "change", "input", "submit"].forEach(t => document.querySelectorAll(`[data-on-${t}]`).forEach(el => el.addEventListener(t, e => call(el.getAttribute("data-on-" + t), el, e))));
})();