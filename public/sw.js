// =====================================================================
// Service worker (v5.3): lets phones install the app and opens it quickly.
// Network first for the app's own files: every load asks the server (so an upload reaches people at once)
// and only falls back to the saved copy when there's no connection. Firebase, Google and other sites are
// never touched: live data always comes straight from Firestore.
// The version comes from js/version.js (the one place it is written): a new number there clears old saved copies.
// Browsers compare this file AND the files it imports when they check for an update, so changing version.js is enough.
// =====================================================================
importScripts("js/version.js");
const VERSION = "showbase-v" + APP_VERSION;

self.addEventListener("install", e => {
    e.waitUntil(caches.open(VERSION).then(c => c.addAll(["./", "./index.html", "./manifest.webmanifest", "./icons/icon-192.png"])).catch(() => {}));
    self.skipWaiting();
});

self.addEventListener("activate", e => {
    e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
    const req = e.request;
    const url = new URL(req.url);
    if (req.method !== "GET" || url.origin !== self.location.origin) return;   // Firestore, Auth, fonts, Apps Script: straight to the network
    e.respondWith((async () => {
        try {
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
