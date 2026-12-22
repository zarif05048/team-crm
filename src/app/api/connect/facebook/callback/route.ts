import { branchesText } from "@/lib/brand";
import { createAdminClient } from "@/lib/supabase/admin";
import { adminId, backToSettings, callbackUrl, chosenBranch, webhookUrl } from "@/lib/social/connect";
import { noCodeMessage } from "@/lib/social/connect-guide";
import { claimPage, ensureInstagramWebhook, ensurePageWebhook, facebookPagesFromCode, fetchLinkedInstagram, subscribePage } from "@/lib/social/facebook";
import { assignBranches } from "@/lib/social/connect-guide";
import { saveAccount } from "@/lib/social/accounts";
import { CLINICS, clinicFromName } from "@/lib/social/lines";
import { readState } from "@/lib/social/seal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Facebook sends the admin back here. Each page they allowed whose name says
 *  Dungun or Paka is connected: its messages switched on, its token stored
 *  sealed. A page that names neither clinic is left alone and said so. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const uid = await adminId();
  const state = readState(url.searchParams.get("state"));
  const back = state?.via === "instagram" ? "instagram" : "facebook";
  if (!uid || !state || state.p !== "facebook" || state.uid !== uid) {
    return backToSettings("error", "That Facebook sign-in was not started from here, or it took too long. Try Connect again.", back);
  }
  const code = url.searchParams.get("code");
  if (!code) {
    return backToSettings("error", noCodeMessage(url.searchParams), back);
  }

  try {
    const pages = await facebookPagesFromCode(code, callbackUrl("facebook"));
    if (!pages.length) return backToSettings("error", "Facebook returned no pages — tick the clinic pages when it asks which ones to allow.", back);
    await ensurePageWebhook(webhookUrl("facebook"));
    const admin = createAdminClient();
    const connected: string[] = [], skipped: string[] = [], failed: string[] = [];
    let igConnected = 0;
    for (const { item: page, clinic } of assignBranches(pages, clinicFromName, chosenBranch(state.clinic))) {
      if (!clinic) { skipped.push(page.name); continue; }
      try {
        await claimPage("facebook", page.id, page.name, page.accessToken);
        await subscribePage(page.id, page.accessToken);
        await saveAccount(admin, {
          provider: "facebook", externalId: page.id, clinic, name: page.name, accessToken: page.accessToken, connectedBy: uid,
        });
        connected.push(`${page.name} (${CLINICS[clinic].branch})`);
        // Also connect any Instagram Professional account linked to this Facebook page
        const ig = await fetchLinkedInstagram(page.id, page.accessToken);
        if (ig) {
          const igLabel = ig.username ? `@${ig.username}` : (ig.name || page.name);
          try {
            await claimPage("instagram", ig.id, igLabel, page.accessToken);
            await saveAccount(admin, {
              provider: "instagram", externalId: ig.id, clinic, name: igLabel, accessToken: page.accessToken, connectedBy: uid,
            });
            igConnected++;
            connected.push(`Instagram ${igLabel} (${CLINICS[clinic].branch})`);
          } catch (igErr) {
            const msg = (igErr as Error).message;
            failed.push(`Instagram ${igLabel}: ${msg.includes("channel_accounts_provider_check")
              ? "run the 2026-12-20_instagram_channel.sql migration in Supabase first"
              : msg}`);
          }
        }
      } catch (e) {
        failed.push(`${page.name}: ${(e as Error).message}`);
      }
    }
    if (igConnected > 0) {
      await ensureInstagramWebhook(webhookUrl("facebook")).catch((e) => {
        console.warn("[instagram] webhook subscription skipped:", (e as Error).message);
      });
    }
    const parts = [
      connected.length ? `Connected: ${connected.join(", ")}.` : "",
      skipped.length ? `Left alone, because the name does not say ${branchesText("or")} (choose the branch before you connect): ${skipped.join(", ")}.` : "",
      failed.length ? `Failed — ${failed.join("; ")}.` : "",
    ].filter(Boolean).join(" ");
    return backToSettings(connected.length ? "ok" : "error", parts || "No page was connected.", back);
  } catch (e) {
    return backToSettings("error", `Facebook: ${(e as Error).message}`, back);
  }
}
