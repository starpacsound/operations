// =====================================================================
// v7.0: phone notifications (Firebase Cloud Messaging, free). Each person turns them on once, on their own phone:
// the app asks the phone's permission, gets this phone's notification address and saves it in the person's own small
// record (prefs/{uid}, 1 write). The Shows script sends a short message to that phone when a booker books the person.
// Works only once an Admin has done the one-time set-up (config.js fcmVapidKey, see STEPS-v7.0). iPhone: needs the app
// added to the Home Screen first (iOS 16.4 or newer).
// =====================================================================
const Push = (() => {
    const vapid = () => (window.APP_CONFIG && window.APP_CONFIG.fcmVapidKey) || "";
    const supported = () => "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
    const configured = () => !!vapid() && store && store.mode === "cloud";
    const state = () => !supported() ? "unsupported" : Notification.permission;            // "granted" | "denied" | "default" | "unsupported"
    const loadSdk = () => new Promise((ok, no) => {
        if (window.firebase && firebase.messaging) return ok();
        const s = document.createElement("script");
        s.src = "https://www.gstatic.com/firebasejs/10.12.5/firebase-messaging-compat.js";
        s.onload = () => ok(); s.onerror = () => no(new Error("Couldn't load the notification library. Check your connection."));
        document.head.appendChild(s);
    });
    async function enable() {
        if (!supported()) throw new Error("This browser can't show phone notifications. On iPhone, add the app to the Home Screen first.");
        if (!vapid()) throw new Error("Notifications are not set up yet. Ask an Admin.");
        const perm = await Notification.requestPermission();
        if (perm !== "granted") throw new Error("Notifications are blocked for this app. Allow them in your phone's settings, then try again.");
        await loadSdk();
        const reg = await navigator.serviceWorker.ready;
        const token = await firebase.messaging().getToken({ vapidKey: vapid(), serviceWorkerRegistration: reg });
        if (!token) throw new Error("This phone didn't give a notification address. Try again.");
        await commitOps([{ op: "merge", col: "prefs", id: authUser.uid, data: { pushToken: token, pushAt: nowIso() } }]);
        return token;
    }
    async function disable() { await commitOps([{ op: "merge", col: "prefs", id: authUser.uid, data: { pushToken: "", pushAt: nowIso() } }]); }
    return { supported, configured, state, enable, disable };
})();
