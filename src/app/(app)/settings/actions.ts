"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CACHE_TAGS, invalidateLookupCache } from "@/lib/data/cache";
import { syncCmsStaff, type StaffSync } from "@/lib/cms-staff";
import { cleanTeams, type TeamKey } from "@/lib/team";
import type { Role } from "@/lib/types";

export type AdminState = { ok: boolean; error?: string };

/** Confirm the caller is a signed-in admin; returns their user id. */
async function requireAdmin(): Promise<
  { userId: string } | { error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (profile?.role !== "admin") return { error: "Admins only." };
  return { userId: user.id };
}

/** Create a team member account (admin only). They sign in with this password. */
export async function createMember(
  fullName: string,
  email: string,
  password: string,
  role: Role,
): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (password.length < 6)
    return { ok: false, error: "Password must be at least 6 characters." };

  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.createUser({
    email: email.trim(),
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName.trim() },
  });
  if (error) return { ok: false, error: error.message };

  // The new-user trigger creates the profile as 'agent'; set name + role.
  await admin
    .from("profiles")
    .update({ full_name: fullName.trim(), role })
    .eq("id", data.user.id);
  // a column newer databases have; ignored where it is missing
  await admin.from("profiles").update({ approved: true }).eq("id", data.user.id);
  invalidateLookupCache(CACHE_TAGS.team);
  return { ok: true };
}

export async function updateMemberRole(
  userId: string,
  role: Role,
): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (userId === auth.userId)
    return { ok: false, error: "You can't change your own role." };

  const admin = createAdminClient();
  const { error } = await admin
    .from("profiles")
    .update({ role })
    .eq("id", userId);
  if (error) return { ok: false, error: error.message };
  invalidateLookupCache(CACHE_TAGS.team);
  return { ok: true };
}

/** Settings → Team members: bring the list up to date with the clinic CMS. */
export async function syncTeam(): Promise<StaffSync> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  return syncCmsStaff();
}

/** The departments someone works in: tags for those reach them too (lib/team.ts). */
export async function setMemberTeams(userId: string, teams: TeamKey[]): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  const { error } = await createAdminClient().from("profiles").update({ teams: cleanTeams(teams) }).eq("id", userId);
  if (error) return { ok: false, error: error.code === "PGRST204" ? "Run 2026-12-29_team_inbox.sql once in Supabase → SQL Editor first." : error.message };
  invalidateLookupCache(CACHE_TAGS.team);
  return { ok: true };
}

export async function removeMember(userId: string): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (userId === auth.userId)
    return { ok: false, error: "You can't remove yourself." };

  const admin = createAdminClient();
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) return { ok: false, error: error.message };
  invalidateLookupCache(CACHE_TAGS.team);
  return { ok: true };
}

export async function createCannedReply(
  title: string,
  body: string,
): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!title.trim() || !body.trim())
    return { ok: false, error: "Title and message are required." };

  const admin = createAdminClient();
  const { error } = await admin.from("canned_replies").insert({
    title: title.trim(),
    body: body.trim(),
    created_by: auth.userId,
  });
  if (error) return { ok: false, error: error.message };
  invalidateLookupCache(CACHE_TAGS.canned);
  return { ok: true };
}

export async function deleteCannedReply(id: string): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };

  const admin = createAdminClient();
  const { error } = await admin.from("canned_replies").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  invalidateLookupCache(CACHE_TAGS.canned);
  return { ok: true };
}

export async function renameNumber(
  id: string,
  displayName: string,
): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!displayName.trim())
    return { ok: false, error: "Name can't be empty." };

  const admin = createAdminClient();
  const { error } = await admin
    .from("whatsapp_numbers")
    .update({ display_name: displayName.trim() })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  invalidateLookupCache(CACHE_TAGS.numbers);
  return { ok: true };
}

/** Settings → Channels: stop a Facebook page or TikTok account feeding the
 *  inbox. The page is told to stop sending; the chats already stored stay. */
export async function disconnectChannel(id: string): Promise<AdminState> {
  const auth = await requireAdmin();
  if ("error" in auth) return { ok: false, error: auth.error };
  const admin = createAdminClient();
  const { data: acc } = await admin.from("channel_accounts").select("id, provider, external_id").eq("id", id).maybeSingle();
  if (!acc) return { ok: false, error: "That channel is no longer connected." };
  if (acc.provider === "facebook") {
    // best effort: a page whose access was already removed cannot be told
    try {
      const { accessTokenFor } = await import("@/lib/social/accounts");
      const { unsubscribePage } = await import("@/lib/social/facebook");
      await unsubscribePage(acc.external_id, await accessTokenFor("facebook", acc.external_id, admin));
    } catch (e) { console.warn("[settings] unsubscribe page:", (e as Error).message); }
  }
  // through the connection service: it stops handing this account's messages on
  const { askService, service } = await import("@/lib/social/service");
  if (service()) {
    try { await askService("/api/unlink", { provider: acc.provider, id: acc.external_id }); }
    catch (e) { console.error("[settings] unlink:", (e as Error).message); return { ok: false, error: "The connection service did not answer, so nothing was disconnected. Please try again." }; }
  }
  const { error } = await admin.from("channel_accounts").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
