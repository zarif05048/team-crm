import { NextResponse } from "next/server";
import { adminId, backToSettings, callbackUrl, chosenBranch } from "@/lib/social/connect";
import { googleAuthorizeUrl } from "@/lib/social/google";
import { signState } from "@/lib/social/seal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings → Channels → "Connect Google reviews": off to Google's own sign-in,
 *  with the Google account that manages the clinics' Business Profiles. */
export async function GET(request: Request) {
  const back = "google", clinic = chosenBranch(new URL(request.url).searchParams.get("clinic"));
  const uid = await adminId();
  if (!uid) return backToSettings("error", "Only an admin can connect a channel.", back);
  try {
    return NextResponse.redirect(await googleAuthorizeUrl(callbackUrl("google"), signState({ uid, p: "google", ...(clinic ? { clinic } : {}) })));
  } catch (e) {
    return backToSettings("error", (e as Error).message, back);
  }
}
