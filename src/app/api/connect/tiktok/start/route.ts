import { NextResponse } from "next/server";
import { adminId, backToSettings, callbackUrl } from "@/lib/social/connect";
import { isSocialClinic } from "@/lib/social/lines";
import { signState } from "@/lib/social/seal";
import { tiktokAuthorizeUrl } from "@/lib/social/tiktok";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings → Channels → "Connect TikTok · Dungun / Paka": off to TikTok's own
 *  sign-in. The clinic is chosen here — a TikTok account's name does not say. */
export async function GET(request: Request) {
  const back = "tiktok", uid = await adminId();
  if (!uid) return backToSettings("error", "Only an admin can connect a channel.", back);
  const clinic = new URL(request.url).searchParams.get("clinic");
  if (!isSocialClinic(clinic)) return backToSettings("error", "Choose which clinic the TikTok account belongs to.", back);
  try {
    return NextResponse.redirect(await tiktokAuthorizeUrl(callbackUrl("tiktok"), signState({ uid, p: "tiktok", clinic })));
  } catch (e) {
    return backToSettings("error", (e as Error).message, back);
  }
}
