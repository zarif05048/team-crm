// Google reviews into the inbox (owner, 12 Nov 2026: "can connect google
// review with crm"). Google has no free push for new reviews (it would need a
// paid Pub/Sub topic), so they are fetched: every 10 minutes from Supabase's
// own scheduler (supabase/migrations/2026-11-13_google_reviews.sql), once a
// day from the Vercel cron as a fallback, and right after an account connects.
// Each run reads the newest 50 reviews of every connected profile; a review
// already in the inbox is refused by its id, so a run that finds nothing new
// writes nothing.
import { createAdminClient } from "@/lib/supabase/admin";
import type { BotTrigger } from "@/lib/ai/bot";
import { accessTokenForRow, listAccountsWithTokens, noteAccountError, type ChannelAccount } from "./accounts";
import { googleReviewEvents, type GoogleReview } from "./events";
import { unseal } from "./seal";
import { isViaService } from "./service";
import { listGoogleReviews } from "./google";
import { ingestSocialEvent } from "./ingest";
import { messageId } from "./lines";

/* Reviews of a profile connected through the shared connection service are not
   fetched here: the service reads them and hands them over
   (api/webhooks/connect). Google lets them be kept for 30 days
   (removeOldServiceReviews). */
type Admin = ReturnType<typeof createAdminClient>;

export interface ReviewSync { profiles: number; seen: number; failed: string[]; triggers: BotTrigger[] }

/** The new ones among these reviews, into the inbox. */
export async function storeReviews(admin: Admin, row: Pick<ChannelAccount, "external_id" | "clinic" | "name">, reviews: GoogleReview[], result: Pick<ReviewSync, "seen" | "triggers">): Promise<void> {
  // oldest first, so each thread's messages arrive in the order they happened
  const events = [...reviews].reverse().flatMap((r) => googleReviewEvents(row.external_id, r));
  result.seen += events.length;
  /* Only what is not stored yet. Every run reads the newest 50 reviews, and
     nearly all of them are already here; handing each to ingest anyway cost
     ~4 Supabase requests apiece just to be refused — some 57,000 a day at
     one run every 10 minutes, on the free plan's request-log quota
     (memory: supabase-free-quota). One query says which are new. */
  const ids = events.map((ev) => messageId("greviews", ev.messageId));
  const stored = new Set<string>();
  if (ids.length) {
    const { data: have, error } = await admin.from("messages").select("wa_message_id").in("wa_message_id", ids);
    if (error) throw new Error(`checking stored reviews: ${error.message}`);
    for (const m of (have as { wa_message_id: string }[] | null) ?? []) stored.add(m.wa_message_id);
  }
  for (const ev of events) {
    if (stored.has(messageId("greviews", ev.messageId))) continue;
    const trigger = await ingestSocialEvent(admin, { provider: "google", external_id: row.external_id, clinic: row.clinic, name: row.name }, ev);
    if (trigger) result.triggers.push(trigger);
  }
}

export async function syncGoogleReviews(admin: Admin = createAdminClient()): Promise<ReviewSync> {
  const rows = await listAccountsWithTokens(admin, "google");
  const result: ReviewSync = { profiles: rows.length, seen: 0, failed: [], triggers: [] };
  for (const row of rows) {
    try {
      const token = await accessTokenForRow(admin, row);
      if (isViaService(token)) continue;
      await storeReviews(admin, row, await listGoogleReviews(token, row.external_id), result);
    } catch (e) {
      const err = e as Error & { reconnect?: boolean };
      result.failed.push(`${row.name ?? row.external_id}: ${err.message}`);
      await noteAccountError("google", row.external_id, `Reading reviews failed: ${err.message}`, !!err.reconnect);
    }
  }
  return result;
}

const SERVICE_KEEP_DAYS = 28;
/** Daily: Google's reviews that came through the connection service leave the
 *  inbox before 30 days (they stay on Google). The service hands over none older
 *  than 25 days, so one removed here does not come back. Each review is its own
 *  contact, and its thread goes with it. */
export async function removeOldServiceReviews(admin: Admin = createAdminClient()): Promise<number> {
  const rows = await listAccountsWithTokens(admin, "google");
  if (!rows.length || !rows.every((r) => !r.refresh_token && isViaService(unseal(r.access_token)))) return 0;
  const { count, error } = await admin.from("contacts").delete({ count: "exact" }).like("wa_id", "gr:%").lt("created_at", new Date(Date.now() - SERVICE_KEEP_DAYS * 86_400_000).toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}
