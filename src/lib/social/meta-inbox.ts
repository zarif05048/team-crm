// Facebook and Instagram messages into the inbox — from Meta's own webhook
// (api/webhooks/facebook) or handed on by the connection service
// (api/webhooks/connect). Whoever calls this has checked the signature.
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runBotReply, type BotTrigger } from "@/lib/ai/bot";
import { completeComment, parseFacebookWebhook, parseInstagramWebhook, parseTakenBack, type FbWebhookBody, type IgWebhookBody } from "./events";
import { accessTokenFor, findAccount, type ChannelAccount } from "./accounts";
import { ingestSocialEvent, removeTakenBack } from "./ingest";
import { facebookComment, facebookUserName, instagramMediaPermalink, instagramUserName } from "./facebook";

export type MetaBody = FbWebhookBody & IgWebhookBody;

/** `appIds`: the apps this CRM sends through, so its own sends are not taken for a staff member's. */
export async function takeMetaMessages(body: MetaBody, appIds: string[]): Promise<void> {
  const admin = createAdminClient();
  const accounts = new Map<string, ChannelAccount | null>();
  const triggers: BotTrigger[] = [];
  const events = body.object === "instagram"
    ? parseInstagramWebhook(body, appIds)
    : parseFacebookWebhook(body, appIds);
  for (const came of events) {
    let ev = came;
    const isIg = ev.provider === "instagram" || ev.provider === "igcomments";
    const accountProvider = isIg ? "instagram" : "facebook";
    const key = `${accountProvider}:${ev.accountId}`;
    if (!accounts.has(key)) accounts.set(key, await findAccount(admin, accountProvider, ev.accountId));
    const acc = accounts.get(key);
    if (!acc) continue;   // a page / Instagram account that is not connected here
    if (ev.provider === "fbcomments" && (ev.nameless || ev.wordless)) {
      const token = await accessTokenFor("facebook", acc.external_id, admin).catch(() => null);
      const whole = completeComment(ev, token ? await facebookComment(ev.messageId, token) : null);
      if (!whole) continue;
      ev = whole;
    }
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
  // after the messages: one sent and taken back at once arrives in one delivery
  for (const t of parseTakenBack(body)) {
    if (await findAccount(admin, t.provider === "instagram" ? "instagram" : "facebook", t.accountId)) await removeTakenBack(admin, t);
  }
  if (triggers.length) {
    after(async () => { for (const t of triggers) await runBotReply(t); });
  }
}
