import { createAdminClient } from "@/lib/supabase/admin";
import { CACHE_TAGS, invalidateLookupCache } from "@/lib/data/cache";
import { TEAMS } from "@/lib/team";
import { planStaff, readStaff, type Account } from "@/lib/cms-staff-plan";

/** This CRM takes its people from a clinic CMS. */
export const usesCms = () => !!(process.env.CMS_URL && process.env.CMS_REMINDER_TOKEN);

export type StaffSync = { ok: true; changed: number; fixed: string[] } | { ok: false; error: string };

/** Make the team here match the clinic's own CMS accounts (cms-staff-plan.ts).
 *  The key is this brand's, so the answer is this brand's staff. SERVER ONLY. */
export async function syncCmsStaff(): Promise<StaffSync> {
  if (!usesCms()) return { ok: false, error: "This CRM is not joined to a clinic CMS." };
  try {
    const res = await fetch(`${process.env.CMS_URL!.replace(/\/$/, "")}/api/bot/crm-staff`, {
      headers: { "x-reminder-token": process.env.CMS_REMINDER_TOKEN! }, cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
    const list = res.ok ? readStaff(await res.json()) : null;
    if (!list) return { ok: false, error: `The clinic CMS did not give its staff list (${res.status}). Nothing was changed.` };

    const admin = createAdminClient();
    const { data, error } = await admin.from("profiles").select("*").or(`email.like.cms-${list.org}-%,email.like.portal-${list.org}-%`);
    if (error) return { ok: false, error: error.message };
    const { make, change, shut, fixed } = planStaff(list, data as Account[]);
    // which chat is which team's, for the database's own check; ignored where that script has not been run
    await admin.from("team_rooms").upsert(TEAMS.map(({ key, id }) => ({ key, id })));
    const problems: string[] = [];
    const save = async (id: string, patch: Record<string, unknown>) => {
      const { error: e } = await admin.from("profiles").update(patch).eq("id", id);
      if (e) problems.push(e.message);
    };
    for (const w of make) {
      const made = await admin.auth.admin.createUser({
        email: w.email, email_confirm: true, user_metadata: { full_name: w.full_name }, app_metadata: { cms_sid: w.sid },
      });
      if (made.error) { if (made.error.code !== "email_exists") problems.push(made.error.message); continue; }
      await save(made.data.user.id, { full_name: w.full_name, role: w.role, approved: true, ...(w.teams.length && { teams: w.teams }) });
    }
    for (const c of change) await save(c.id, c.patch);
    for (const id of shut) await save(id, { approved: false });
    // their phones stop too: a pop-up carries a patient's name
    if (shut.length) {
      const { error: e } = await admin.from("push_subscriptions").delete().in("profile_id", shut);
      if (e) problems.push(e.message);
    }
    const changed = make.length + change.length + shut.length;
    if (changed) invalidateLookupCache(CACHE_TAGS.team);
    return problems.length ? { ok: false, error: problems[0] } : { ok: true, changed, fixed };
  } catch (e) {
    return { ok: false, error: `The clinic CMS could not be reached: ${e instanceof Error ? e.message : e}` };
  }
}
