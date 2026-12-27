// =====================================================================
// Service worker (v5.3): lets phones install the app and opens it quickly.
// Opening the app always asks the server for the page itself and for js/version.js (so an upload reaches people at once).
// v7.2: when the server still has this same version, the other files come from the saved copy instead of each being asked
// about again. Files are always asked about when: the version is different, the copy is from the first 30 minutes after this
// version arrived (the site's own servers may still hand out old files then), it is more than a day old, or it is
// js/config.js (edited by hand without a new version). Without a connection the saved copy is used, as before.
// Firebase, Google and other sites are never touched: live data always comes straight from Firestore.
// The version comes from js/version.js (the one place it is written): a new number there clears old saved copies.
// Browsers compare this file AND the files it imports when they check for an update, so changing version.js is enough.
// =====================================================================
importScripts("js/version.js");
const VERSION = "showbase-v" + APP_VERSION;

self.addEventListener("install", e => {
    e.waitUntil(caches.open(VERSION).then(c => c.addAll(["./", "./index.html", "./manifest.webmanifest", "./icons/icon-192.png"])).catch(() => {}));
    self.skipWaiting();
});

// When this version was first installed here: kept as a small record beside the files.
const SETTLE_MS = 30 * 60 * 1000, DAY_MS = 24 * 3600 * 1000, SAME_FOR_MS = 60 * 1000;
const STAMP = "./__installed";
let sameUntil = 0;        // until when "the server has this same version" counts (one opening of the page)
async function installedAt() {
    const c = await caches.open(VERSION), hit = await c.match(STAMP);
    if (hit) return +(await hit.text()) || 0;
    const now = Date.now();
    await c.put(STAMP, new Response(String(now)));
    return now;
}
async function checkVersion() {
    sameUntil = 0;
    try {
        const r = await fetch("js/version.js", { cache: "no-cache" });
        const m = r.ok && (await r.text()).match(/APP_VERSION\s*=\s*"(\d+\.\d+\.\d+)"/);
        if (m && m[1] === APP_VERSION) sameUntil = Date.now() + SAME_FOR_MS;
    } catch (e) { /* no connection: the saved copy is used further down */ }
}
const alwaysAsk = url => /\/(js\/(version|config)\.js|sw\.js|index\.html)?$/.test(url.pathname);
// The saved copy, when it can be trusted without asking the server.
async function trusted(req, url) {
    if (Date.now() > sameUntil || alwaysAsk(url)) return null;
    const hit = await (await caches.open(VERSION)).match(req);
    if (!hit) return null;
    const at = Date.parse(hit.headers.get("date") || ""), now = Date.now();
    return at && at > (await installedAt()) + SETTLE_MS && now - at < DAY_MS ? hit : null;
}

self.addEventListener("activate", e => {
    e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("showbase-v") && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
    const req = e.request;
    const url = new URL(req.url);
    if (req.method !== "GET" || url.origin !== self.location.origin) return;   // Firestore, Auth, fonts, Apps Script: straight to the network
    e.respondWith((async () => {
        try {
            if (req.mode === "navigate") await Promise.all([checkVersion(), installedAt()]);
            else { const own = await trusted(req, url); if (own) return own; }
            // "no-cache" = always check with the server (cheap when nothing changed), so nobody runs an old version.
            const res = await fetch(req, { cache: "no-cache" });
            if (res.ok && res.type === "basic") {
                const copy = res.clone();
                caches.open(VERSION).then(c => c.put(req, copy)).catch(() => {});
            }
            return res;
        } catch (err) {
            const hit = await caches.match(req, { ignoreSearch: req.mode === "navigate" });
            if (hit) return hit;
            if (req.mode === "navigate") { const home = await caches.match("./index.html"); if (home) return home; }
            throw err;
        }
    })());
});

// v7.0: phone notifications (Firebase Cloud Messaging). The Shows script sends a short message ({title, body, url}) to the phone of a person who was booked.
self.addEventListener("push", e => {
    let d = {};
    try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
    const m = d.data || d.notification || d;
    e.waitUntil(self.registration.showNotification(m.title || "Your bookings were updated", { body: m.body || "", icon: "icons/icon-192.png", badge: "icons/icon-192.png", data: { url: m.url || "./" } }));
});
self.addEventListener("notificationclick", e => {
    e.notification.close();
    const url = (e.notification.data && e.notification.data.url) || "./";
    e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
        const open = list.find(c => "focus" in c);
        return open ? open.focus() : self.clients.openWindow(url);
    }));
});
