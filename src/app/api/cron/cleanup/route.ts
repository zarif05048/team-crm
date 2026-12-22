import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authorizeCron, logCronRun } from "@/lib/cron-auth";
import { moveUnansweredFollowUpsAll } from "@/lib/pipeline-no-response";
import { malaysiaDate } from "@/lib/pipeline-follow-up";
import { renewAllTikTok } from "@/lib/social/accounts";
import { removeOldServiceReviews, syncGoogleReviews } from "@/lib/social/reviews";
import { runBotReply } from "@/lib/ai/bot";

// Node runtime (service-role client) and never cached.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Daily retention cleanup — keeps the free-tier Supabase database small.
 *
 * Deletes patient MESSAGES older than the retention window (default 12 months;
 * override with MESSAGE_RETENTION_DAYS). Contacts, conversations and internal
 * notes are deliberately KEPT — they're few and hold booking/handoff history.
 * Also prunes the transient bridge_outbox queue (sent/failed rows > 30 days).
 *
 * Runs via a Vercel Cron (see vercel.json). Only the Vercel scheduler (which
 * carries CRON_SECRET) and the signed-in clinic owner may start it — see
 * `authorizeCron`. It must never be publicly triggerable: it deletes data.
 * Every attempt, allowed or refused, is recorded in `cron_runs`. Touching the
 * DB daily also keeps the project from hitting Supabase's ~1-week idle pause.
 */
async function runCleanup(request: Request) {
  const auth = await authorizeCron(request);
  if (!auth.ok) {
    await logCronRun({
      job: "cleanup",
      triggeredBy: auth.triggeredBy,
      allowed: false,
      detail: { error: auth.error },
    });
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  const retentionDays = Number(process.env.MESSAGE_RETENTION_DAYS) || 365;
  const msgCutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  const outboxCutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const cronRunsCutoff = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const receiptsCutoff = new Date(Date.now() - 90 * 86_400_000).toISOString();

  const sb = createAdminClient();

  /* Pipeline: Follow Up cards unanswered for 7 days → Not Respond (owner,
     2026-10-10). The board also does this whenever it is opened; running it
     here too means the cards move on days nobody looks. Never allowed to stop
     the cleanup below, and never stopped by it. */
  let noResponse: { moved: number; error?: string };
  try {
    // every board: weight loss and minor surgery (2026-11-09)
    noResponse = await moveUnansweredFollowUpsAll(sb, malaysiaDate(new Date().toISOString()));
  } catch (e) {
    noResponse = { moved: 0, error: e instanceof Error ? e.message : String(e) };
  }

  /* TikTok tokens (lib/social): the access token lasts a day and the token that
     renews it is replaced on every renewal — renewed here daily so a quiet week
     never lets it lapse. Never allowed to stop the cleanup below. */
  let tiktok: { renewed: number; failed: number; error?: string };
  try {
    tiktok = await renewAllTikTok(sb);
  } catch (e) {
    tiktok = { renewed: 0, failed: 0, error: e instanceof Error ? e.message : String(e) };
  }

  // Google reviews: the every-10-minutes run is Supabase's (api/cron/google-reviews); this is the fallback
  let googleReviews: { seen: number; failed: number; error?: string };
  try {
    const r = await syncGoogleReviews(sb);
    for (const t of r.triggers) await runBotReply(t);
    googleReviews = { seen: r.seen, failed: r.failed.length };
    await removeOldServiceReviews(sb);
  } catch (e) {
    googleReviews = { seen: 0, failed: 0, error: e instanceof Error ? e.message : String(e) };
  }

  // Old messages beyond the retention window.
  const { count: messagesDeleted, error: msgErr } = await sb
    .from("messages")
    .delete({ count: "exact" })
    .lt("created_at", msgCutoff);
  if (msgErr) {
    return NextResponse.json({ ok: false, stage: "messages", error: msgErr.message }, { status: 500 });
  }

  // Transient outbox rows that have already been sent or failed.
  const { count: outboxDeleted, error: outErr } = await sb
    .from("bridge_outbox")
    .delete({ count: "exact" })
    .lt("created_at", outboxCutoff)
    .in("status", ["sent", "failed"]);
  // bridge_outbox may not exist on every deploy — don't fail the whole run for it.
  if (outErr && outErr.code !== "42P01") {
    return NextResponse.json({ ok: false, stage: "bridge_outbox", error: outErr.message }, { status: 500 });
  }

  // Prune old cron_runs audit rows (> 14 days) and CMS booking dedupe receipts (> 90 days)
  // so small operational tables never accumulate indefinitely on the 500 MB free DB.
  const { count: cronRunsDeleted } = await sb
    .from("cron_runs")
    .delete({ count: "exact" })
    .lt("created_at", cronRunsCutoff);

  const { count: receiptsDeleted } = await sb
    .from("cms_pipeline_booking_receipts")
    .delete({ count: "exact" })
    .lt("processed_at", receiptsCutoff);

  await logCronRun({
    job: "cleanup",
    triggeredBy: auth.triggeredBy,
    allowed: true,
    detail: {
      retentionDays,
      messagesDeleted: messagesDeleted ?? 0,
      outboxDeleted: outboxDeleted ?? 0,
      cronRunsDeleted: cronRunsDeleted ?? 0,
      receiptsDeleted: receiptsDeleted ?? 0,
      movedToNoResponse: noResponse.moved,
      ...(noResponse.error ? { noResponseError: noResponse.error } : {}),
      tiktokRenewed: tiktok.renewed,
      ...(tiktok.failed || tiktok.error ? { tiktokFailed: tiktok.failed, tiktokError: tiktok.error ?? null } : {}),
      googleReviews,
    },
  });

  return NextResponse.json({
    ok: true,
    triggeredBy: auth.triggeredBy,
    retentionDays,
    messageCutoff: msgCutoff,
    messagesDeleted: messagesDeleted ?? 0,
    outboxDeleted: outboxDeleted ?? 0,
    cronRunsDeleted: cronRunsDeleted ?? 0,
    receiptsDeleted: receiptsDeleted ?? 0,
    movedToNoResponse: noResponse.moved,
    noResponseError: noResponse.error ?? null,
    tiktokRenewed: tiktok.renewed,
    tiktokFailed: tiktok.failed,
    googleReviews,
    ranAt: new Date().toISOString(),
  });
}

// Vercel Cron issues a GET; POST is allowed for manual triggering with the secret.
export const GET = runCleanup;
export const POST = runCleanup;
