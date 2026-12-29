import { createClient } from "@/lib/supabase/server";
import { getAuthUser } from "@/lib/supabase/auth";
import { isGuest, portalSid } from "@/lib/cms-account";
import { getCachedProfiles } from "@/lib/data/cache";
import { BOD, cleanTeams, type TeamPerson } from "@/lib/team";
import type { Profile } from "@/lib/types";

/** All team members, for assignment dropdowns and @mention pickers. */
export async function getTeamMembers(): Promise<
  Pick<Profile, "id" | "full_name" | "email" | "role" | "teams">[]
> {
  const profiles = (await getCachedProfiles()).filter((p) => !isGuest(p.email));
  return profiles.map(({ id, full_name, email, role, teams }) => ({
    id,
    full_name,
    email,
    role,
    teams,
  }));
}

/** The same people as "@" in a note knows them (lib/team.ts). */
export async function getTeamPeople(): Promise<TeamPerson[]> {
  return (await getCachedProfiles()).filter((p) => !isGuest(p.email)).map(asPerson);
}
export const asPerson = (p: Profile): TeamPerson => ({ id: p.id, name: p.full_name || p.email || "Unknown", teams: [...cleanTeams(p.teams), ...(p.role === "admin" ? [BOD] : [])],
  ...(portalSid(p.email) && { portal: portalSid(p.email)! }) });

/** The currently signed-in member's profile (uses local JWT claims + cached team list). */
export async function getCurrentProfile(): Promise<Profile | null> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return null;

  const profiles = await getCachedProfiles();
  const cached = profiles.find((p) => p.id === user.id);
  if (cached) return cached;

  // Fallback for a brand-new signup not yet in the 5-minute cache.
  const { data } = await supabase
    .from("profiles")
    .select("id, email, full_name, role, created_at")
    .eq("id", user.id)
    .single();
  return (data as Profile) ?? null;
}
