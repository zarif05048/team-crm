// TikTok direct messages into the inbox — from TikTok's own webhook
// (api/webhooks/tiktok) or handed on by the connection service
// (api/webhooks/connect). Whoever calls this has checked the signature.
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runBotReply } from "@/lib/ai/bot";
import { parseTikTokWebhook, type TtWebhookBody } from "./events";
import { findAccount } from "./accounts";
import { ingestSocialEvent } from "./ingest";

/** How long an "account wrote" event waits before it is read: a message this
 *  CRM sent comes back as one, and must find its own row already stored. */
const ECHO_DELAY_MS = 3000;

export async function takeTikTokMessages(body: TtWebhookBody): Promise<void> {
  const admin = createAdminClient();
  for (const ev of parseTikTokWebhook(body)) {
    const acc = await findAccount(admin, "tiktok", ev.accountId);
    if (!acc) continue;   // an account that is not connected here
    if (ev.direction === "out") {
      after(async () => {
        await new Promise((r) => setTimeout(r, ECHO_DELAY_MS));
        await ingestSocialEvent(admin, acc, ev).catch((e) => console.error("[tiktok] echo error:", e));
      });
      continue;
    }
    const trigger = await ingestSocialEvent(admin, acc, ev);
    if (trigger) after(() => runBotReply(trigger));
  }
}
