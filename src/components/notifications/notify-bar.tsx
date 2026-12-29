"use client";

import { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";
import { pushState, subscribeDevice, type PushState } from "@/lib/push/device";

const HIDE = "crm-notify-bar-hidden";
const SAY: Partial<Record<PushState, string>> = {
  ask: "Get a pop-up on this device when someone tags you.",
  "add-to-home": "For pop-ups on an iPhone: press Share, then Add to Home Screen, and open the CRM from that icon.",
  blocked: "Pop-ups are blocked on this device. Allow notifications for the CRM in the phone or browser settings.",
};

/** Above the inbox until this device gets pop-ups, or the person closes it. */
export function NotifyBar() {
  const [state, setState] = useState<PushState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let hidden = false;
    try { hidden = localStorage.getItem(HIDE) === "1"; } catch { /* shown again next time */ }
    if (hidden) return;
    const look = () => setState(pushState());
    look();
    // answered in the browser's own question, or in the phone's settings
    const id = setTimeout(look, 4000);
    document.addEventListener("visibilitychange", look);
    return () => { clearTimeout(id); document.removeEventListener("visibilitychange", look); };
  }, []);

  if (!state || !SAY[state]) return null;

  const turnOn = async () => {
    setBusy(true);
    setError("");
    try {
      if (await Notification.requestPermission() === "granted") {
        await subscribeDevice();
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification("Pop-ups are on", { body: "You will see one like this when a colleague tags you.", icon: "/icons/icon-192.png" });
      }
      setState(pushState());
    } catch (e) {
      setError(e instanceof Error ? e.message : "It did not work. Try again.");
    } finally { setBusy(false); }
  };
  const close = () => {
    try { localStorage.setItem(HIDE, "1"); } catch { /* until the next visit */ }
    setState(null);
  };

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <Bell className="h-4 w-4 shrink-0 text-amber-600" />
      <p className="min-w-0 flex-1">{error || SAY[state]}</p>
      {state === "ask" && (
        <button type="button" onClick={turnOn} disabled={busy}
          className="h-9 shrink-0 rounded-lg bg-brand-600 px-3 text-xs font-semibold text-white disabled:opacity-60">
          {busy ? "…" : "Turn on"}
        </button>
      )}
      <button type="button" onClick={close} aria-label="Hide this" className="flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-amber-700 hover:bg-amber-100">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
