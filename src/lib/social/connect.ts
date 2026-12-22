// Shared by the "Connect" routes (app/api/connect/*): only a signed-in admin
// may start or finish connecting a Facebook page or TikTok account.
import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/data/team";
import { clinicOf, publicBase } from "@/lib/brand";

// publicBase: the address the providers send people back to — fixed, because
// each provider only accepts a redirect address registered with it.
export const callbackUrl = (provider: "facebook" | "tiktok" | "google") => `${publicBase()}/api/connect/${provider}/callback`;
export const webhookUrl = (provider: "facebook" | "tiktok") => `${publicBase()}/api/webhooks/${provider}`;

export async function adminId(): Promise<string | null> {
  const profile = await getCurrentProfile();
  return profile?.role === "admin" ? profile.id : null;
}

/** The branch chosen before Connect, for a page whose name does not say one. */
export const chosenBranch = (v: string | null | undefined) => (clinicOf(v ?? "") ? String(v) : null);

/** Back to Settings → Channels with one line saying what happened, and on
 *  which platform — the setup helper opens there when it went wrong. */
export function backToSettings(kind: "ok" | "error", message: string, from: "facebook" | "instagram" | "tiktok" | "google") {
  // in the server log too: the banner is only seen by whoever connected
  (kind === "ok" ? console.log : console.error)(`[connect] ${kind}: ${message.slice(0, 300)}`);
  const u = new URL(`${publicBase()}/settings`);
  u.searchParams.set(kind === "ok" ? "channel_ok" : "channel_error", message.slice(0, 300));
  u.searchParams.set("channel", from);
  u.hash = "channels";
  return NextResponse.redirect(u);
}
