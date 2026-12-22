import { NextResponse } from "next/server";
import { adminId, backToSettings, callbackUrl, chosenBranch } from "@/lib/social/connect";
import { facebookAuthorizeUrl } from "@/lib/social/facebook";
import { signState } from "@/lib/social/seal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings → Channels → "Connect Facebook pages": off to Facebook's own
 *  sign-in, where the admin chooses which pages the CRM may answer for. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, clinic = chosenBranch(q.get("clinic"));
  const back = q.get("via") === "instagram" ? "instagram" : "facebook";
  const uid = await adminId();
  if (!uid) return backToSettings("error", "Only an admin can connect a channel.", back);
  try {
    return NextResponse.redirect(await facebookAuthorizeUrl(callbackUrl("facebook"), signState({ uid, p: "facebook", via: back, ...(clinic ? { clinic } : {}) })));
  } catch (e) {
    return backToSettings("error", (e as Error).message, back);
  }
}
