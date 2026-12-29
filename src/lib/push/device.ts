// Notifications on the device in hand (browser only). A tag reaches a phone
// through these, with the CRM closed.

/** iPhone or iPad: notifications only from the Home Screen app, and only once asked by a press. */
export const isApplePhone = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const fromHomeScreen = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export type PushState = "on" | "ask" | "blocked" | "add-to-home" | "unsupported";
export function pushState(): PushState {
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) return "unsupported";
  if (isApplePhone() && !fromHomeScreen()) return "add-to-home";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || typeof Notification === "undefined") return "unsupported";
  return Notification.permission === "granted" ? "on" : Notification.permission === "denied" ? "blocked" : "ask";
}

/** Hand this device's address to the server, under the account signed in now. */
export async function subscribeDevice(): Promise<void> {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription()
    // the VAPID public key goes in as the base64url string it is
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY });
  const res = await fetch("/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub),
  });
  if (!res.ok) throw new Error(`The CRM did not save this device (${res.status})`);
}
