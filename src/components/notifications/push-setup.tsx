"use client";

import { useEffect } from "react";
import { isApplePhone, pushState, subscribeDevice } from "@/lib/push/device";

/**
 * Registers this browser for Web Push so pop-ups appear even when the CRM is
 * closed. Runs silently on mount for logged-in staff. Best effort: the bar above
 * the inbox (NotifyBar) is where a person turns it on, or sees why it is off.
 */
export function PushSetup() {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // an iPhone refuses a request nobody pressed for; NotifyBar has the button
        if (pushState() === "ask" && !isApplePhone()) await Notification.requestPermission();
        if (!cancelled && pushState() === "on") await subscribeDevice();
      } catch {
        // a failure here never breaks the CRM
      }
    })();
    return () => { cancelled = true; };
  }, []);
  return null;
}
