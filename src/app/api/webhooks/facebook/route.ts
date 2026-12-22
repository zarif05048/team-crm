import { NextResponse } from "next/server";
import { after } from "next/server";
import { verifySignature } from "@/lib/whatsapp/verify";
import { createAdminClient } from "@/lib/supabase/admin";
import { runBotReply, type BotTrigger } from "@/lib/ai/bot";
import { parseFacebookWebhook, parseInstagramWebhook, type FbWebhookBody, type IgWebhookBody } from "@/lib/social/events";
import { accessTokenFor, findAccount, type ChannelAccount } from "@/lib/social/accounts";
import { appKeys } from "@/lib/social/apps";
import { verifyToken } from "@/lib/social/seal";
import { ingestSocialEvent } from "@/lib/social/ingest";
import { facebookUserName, instagramMediaPermalink, instagramUserName, ownAppIds } from "@/lib/social/facebook";

// Messenger messages for the connected Facebook pages (lib/social). Node
// runtime (node:crypto), never cached; the bot reply runs after the 200.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Meta's verification handshake — the same verify token as the WhatsApp webhook. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === verifyToken()) {
    return new NextResponse(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(request: Request) {
  const raw = await request.text();
  // signed by the pages' own app, or — until the pages are moved — the WhatsApp app
  const sig = request.headers.get("x-hub-signature-256");
  const secrets = [process.env.META_APP_SECRET, (await appKeys("meta").catch(() => null))?.secret].filter((s): s is string => !!s);
  if (!secrets.some((s) => verifySignature(raw, sig, s))) {
    console.warn("[facebook] invalid webhook signature");
    return new NextResponse("Invalid signature", { status: 401 });
  }
  let body: FbWebhookBody & IgWebhookBody;
  try { body = JSON.parse(raw); } catch { return new NextResponse("Bad request", { status: 400 }); }

  try {
    const admin = createAdminClient();
    const accounts = new Map<string, ChannelAccount | null>();
    const triggers: BotTrigger[] = [];
    const appIds = await ownAppIds();
    const events = body.object === "instagram"
      ? parseInstagramWebhook(body, appIds)
      : parseFacebookWebhook(body, appIds);
    for (const ev of events) {
      const isIg = ev.provider === "instagram" || ev.provider === "igcomments";
      const accountProvider = isIg ? "instagram" : "facebook";
      const key = `${accountProvider}:${ev.accountId}`;
      if (!accounts.has(key)) accounts.set(key, await findAccount(admin, accountProvider, ev.accountId));
      const acc = accounts.get(key);
      if (!acc) continue;   // a page / Instagram account that is not connected here
      // Extra self-reply guard for IG comments: skip if commenter handle matches our own @username
      if (ev.provider === "igcomments" && ev.userName && acc.name) {
        if (ev.userName.toLowerCase() === acc.name.replace(/^@/, "").toLowerCase()) continue;
      }
      if (ev.provider === "igcomments" && ev.postId && !ev.postUrl) {
        const permalink = await instagramMediaPermalink(ev.postId, await accessTokenFor("instagram", acc.external_id, admin)).catch(() => null);
        if (permalink) ev.postUrl = permalink;
      }
      const trigger = await ingestSocialEvent(admin, acc, ev, async () => {
        const token = await accessTokenFor(accountProvider, acc.external_id, admin);
        return isIg ? instagramUserName(ev.userId, token) : facebookUserName(ev.userId, token);
      });
      if (trigger) triggers.push(trigger);
    }
    if (triggers.length) {
      after(async () => { for (const t of triggers) await runBotReply(t); });
    }
  } catch (err) {
    // still 200: Meta retries a failed webhook for hours, and a retry of a
    // message already stored is refused by its id anyway
    console.error("[meta] ingest error:", err);
  }
  return new NextResponse("OK", { status: 200 });
}
