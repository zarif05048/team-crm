// The CRM's team list IS the clinic's CMS accounts (owner, 29 Dec 2026: "all
// team member later to be added as per cms account login … other brand … should
// not be mixed together"). What has to change here for the list to match. Pure.
import { cmsEmail, portalEmail } from "./cms-account";
import { teamsOfCmsRole, type TeamKey } from "./team";

export interface CmsPerson { sid: string; name: string; role: "admin" | "agent"; dept: string; branch: string; portal?: boolean }
export interface Account { id: string; email: string | null; full_name: string | null; role: string; teams?: string[] | null; approved?: boolean }
export interface Wanted { sid: string; email: string; full_name: string; role: "admin" | "agent"; teams: TeamKey[] }

/** The CMS's answer, or null when it is not one to act on: a clinic always has an admin. */
export function readStaff(answer: unknown): { org: number; staff: Wanted[] } | null {
  const a = answer as { org?: unknown; staff?: unknown } | null;
  const org = Number(a?.org);
  if (!(org > 0) || !Array.isArray(a?.staff)) return null;
  const staff = (a.staff as Partial<CmsPerson>[])
    .filter((s) => new RegExp(`^${org}-\\d+$`).test(String(s?.sid)))
    .map((s) => ({
      sid: String(s.sid), email: (s.portal === true ? portalEmail : cmsEmail)(String(s.sid)), full_name: String(s.name ?? "").trim().slice(0, 80) || "Clinic staff",
      role: s.role === "admin" ? "admin" as const : "agent" as const, teams: teamsOfCmsRole(s.dept, s.branch),
    }));
  return staff.some((s) => s.role === "admin") ? { org, staff } : null;
}

export function planStaff({ org, staff }: { org: number; staff: Wanted[] }, have: Account[]) {
  const byEmail = new Map(have.map((h) => [h.email, h]));
  const make: Wanted[] = [], change: { id: string; patch: Record<string, unknown> }[] = [];
  for (const w of staff) {
    const h = byEmail.get(w.email);
    if (!h) { make.push(w); continue; }
    const patch: Record<string, unknown> = {};
    if (h.full_name !== w.full_name) patch.full_name = w.full_name;
    if (h.role !== w.role) patch.role = w.role;
    // a role of no department (an admin) keeps the teams chosen in Settings
    if (w.teams.length && [...w.teams].sort().join() !== [...(h.teams ?? [])].sort().join()) patch.teams = w.teams;
    if (h.approved === false) patch.approved = true;
    if (Object.keys(patch).length) change.push({ id: h.id, patch });
  }
  // left the clinic, or their role no longer opens the CRM: locked out and off
  // the lists, never deleted — their name stays on what they wrote
  const wanted = new Set(staff.map((w) => w.email));
  const shut = have.filter((h) => [`cms-${org}-`, `portal-${org}-`].some((o) => h.email?.startsWith(o)) && !wanted.has(h.email!) && h.approved !== false).map((h) => h.id);
  /** whose department the CMS decides */
  const fixed = staff.filter((w) => w.teams.length).map((w) => w.email);
  return { make, change, shut, fixed };
}
