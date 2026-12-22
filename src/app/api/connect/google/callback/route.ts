import { branchesText } from "@/lib/brand";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { adminId, backToSettings, callbackUrl, chosenBranch } from "@/lib/social/connect";
import { googleProfilesFromService, googleTokensFromCode, listGoogleLocations } from "@/lib/social/google";
import { VIA_SERVICE, VIA_SERVICE_THANKS, askService } from "@/lib/social/service";
import { assignBranches } from "@/lib/social/connect-guide";
import { saveAccount } from "@/lib/social/accounts";
import { CLINICS, clinicFromName } from "@/lib/social/lines";
import { readState } from "@/lib/social/seal";
import { syncGoogleReviews } from "@/lib/social/reviews";
import { runBotReply } from "@/lib/ai/bot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Google sends the admin back here. Each Business Profile the account
 *  manages whose name says Dungun or Paka is connected, its renewal token
 *  stored sealed, and its recent reviews are brought in straight away. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const uid = await adminId();
  const state = readState(url.searchParams.get("state"));
  const back = "google";
  if (!uid || !state || state.p !== "google" || state.uid !== uid) {
    return backToSettings("error", "That Google sign-in was not started from here, or it took too long. Try Connect again.", back);
  }
  const code = url.searchParams.get("code");
  if (!code) return backToSettings("error", url.searchParams.get("error") === "access_denied" ? "Google sign-in was cancelled." : url.searchParams.get("error_description") || "Google sign-in did not finish.", back);

  try {
    const shared = await googleProfilesFromService(code), thanks = state.thanks === "1";
    // through the connection service, this CRM holds no Google key at all
    const t = shared ? { accessToken: thanks ? VIA_SERVICE_THANKS : VIA_SERVICE, refreshToken: null, expiresAt: null } : await googleTokensFromCode(code, callbackUrl("google"));
    if (!shared && !t.refreshToken) return backToSettings("error", "Google gave no renewal token. Remove this CRM from the Google account's third-party access, then connect again.", back);
    const locations = shared?.locations ?? await listGoogleLocations(t.accessToken);
    if (!locations.length) return backToSettings("error", "That Google account manages no Business Profile. Sign in with the account that manages the clinic's profile.", back);
    const admin = createAdminClient();
    const connected: string[] = [], skipped: string[] = [], failed: string[] = [], ids: string[] = [];
    for (const { item: loc, clinic } of assignBranches(locations.map((l) => ({ ...l, name: l.title })), clinicFromName, chosenBranch(state.clinic))) {
      if (!clinic) { skipped.push(loc.title); continue; }
      try { if (shared) await askService("/api/link", { provider: "google", id: loc.id, name: loc.title, grant: shared.grant, thanks }); }
      catch (e) { failed.push(`${loc.title}: ${(e as Error).message}`); continue; }
      ids.push(loc.id);
      await saveAccount(admin, {
        provider: "google", externalId: loc.id, clinic, name: loc.title,
        accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt, connectedBy: uid,
      });
      connected.push(`${loc.title} (${CLINICS[clinic].branch})`);
    }
    if (connected.length) {
      // the latest reviews now, not in ten minutes
      after(async () => {
        if (shared) { for (const location of ids) await askService("/api/google/read", { location }).catch((e) => console.error("[google-reviews] first read:", (e as Error).message)); return; }
        const r = await syncGoogleReviews(admin);
        console.log(`[google-reviews] first sync: ${r.seen} seen, ${r.triggers.length} for the bot, ${r.failed.length} failed`);
        for (const t of r.triggers) await runBotReply(t);
      });
    }
    const parts = [
      connected.length ? `Connected: ${connected.join(", ")}. Recent reviews are coming into the inbox.` : "",
      skipped.length ? `Left alone, because the name does not say ${branchesText("or")} (choose the branch before you connect): ${skipped.join(", ")}.` : "",
      failed.length ? `Failed: ${failed.join("; ")}` : "",
    ].filter(Boolean).join(" ");
    return backToSettings(connected.length ? "ok" : "error", parts || "No profile was connected.", back);
  } catch (e) {
    return backToSettings("error", `Google: ${(e as Error).message}`, back);
  }
}
