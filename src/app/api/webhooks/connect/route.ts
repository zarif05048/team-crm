import { NextResponse, after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runBotReply, type BotTrigger } from "@/lib/ai/bot";
import { findAccount, noteAccountError } from "@/lib/social/accounts";
import type { GoogleReview, TtWebhookBody } from "@/lib/social/events";
import { takeMetaMessages, type MetaBody } from "@/lib/social/meta-inbox";
import { storeReviews } from "@/lib/social/reviews";
import { sentByService } from "@/lib/social/service";
import { takeTikTokMessages } from "@/lib/social/tiktok-inbox";

// What the shared connection service hands on: this clinic's own Facebook and
// Instagram messages, its TikTok messages, its Google reviews, and word that a sign-in has ended.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Handed =
  | { kind: "meta"; appId: string; body: MetaBody }
  | { kind: "tiktok"; body: TtWebhookBody }
  | { kind: "google"; location: string; reviews: GoogleReview[] }
  | { kind: "problem"; provider: "google"; id: string; message: string; ended: boolean };

export async function POST(request: Request) {
  const raw = await request.text();
  if (!sentByService("/api/webhooks/connect", raw, request.headers)) return new NextResponse("Invalid signature", { status: 401 });
  let h: Handed;
  try { h = JSON.parse(raw); } catch { return new NextResponse("Bad request", { status: 400 }); }
  try {
    if (h.kind === "meta") await takeMetaMessages(h.body, [String(h.appId)]);
    else if (h.kind === "tiktok") await takeTikTokMessages(h.body);
    else if (h.kind === "problem") await noteAccountError(h.provider, String(h.id), String(h.message).slice(0, 300), h.ended === true);
    else if (h.kind === "google") {
      const admin = createAdminClient(), row = await findAccount(admin, "google", String(h.location));
      const got = { seen: 0, triggers: [] as BotTrigger[] };
      if (row && Array.isArray(h.reviews)) await storeReviews(admin, row, h.reviews, got);
      if (got.triggers.length) after(async () => { for (const t of got.triggers) await runBotReply(t); });
    }
  } catch (e) {
    // not taken: the service keeps it and tries again. One already stored is refused by its id
    console.error("[connect] not taken:", (e as Error).message);
    return new NextResponse("Try again", { status: 503 });
  }
  return new NextResponse("OK");
}
