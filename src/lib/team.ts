// The clinic's departments, and tagging them or a colleague in a patient chat
// (owner, 29 Dec 2026: a Team column beside the inbox, for Clinical staff /
// Panel / HR / Finance / Stock — "tagged each other in patient chat, it will go
// to the respective staff inbox"). Pure: the screens, the server and the tests
// all read it.
//
// A department has a fixed id shaped like a person's, so a tag is one list of
// ids whoever it names (notes.mentions, team_items.to_id). Never change an id.

export const TEAMS = [
  { key: "clinical", id: "7ea30000-0000-4000-8000-000000000001", label: "Clinical staff" },
  { key: "panel", id: "7ea30000-0000-4000-8000-000000000002", label: "Panel" },
  { key: "hr", id: "7ea30000-0000-4000-8000-000000000003", label: "HR" },
  { key: "finance", id: "7ea30000-0000-4000-8000-000000000004", label: "Finance" },
  { key: "stock", id: "7ea30000-0000-4000-8000-000000000005", label: "Stock" },
] as const;
export type TeamKey = (typeof TEAMS)[number]["key"];

export const isTeamKey = (s: unknown): s is TeamKey => TEAMS.some((t) => t.key === s);
export const cleanTeams = (v: unknown): TeamKey[] => (Array.isArray(v) ? TEAMS.map((t) => t.key).filter((k) => v.includes(k)) : []);

/** The department a clinic CMS role works in (CMS client/src/roles.ts). */
const CMS_ROLE: Record<string, TeamKey> = {
  CLINICAL: "clinical", DOCTOR: "clinical", NURSE: "clinical", RECEPTIONIST: "clinical", PHARMACIST: "clinical",
  PANEL: "panel", HR: "hr", FINANCE: "finance", STOCK: "stock",
};
export const teamOfCmsRole = (role: string | null | undefined): TeamKey | null => CMS_ROLE[String(role ?? "").toUpperCase()] ?? null;

export interface TeamPerson { id: string; name: string; teams: TeamKey[] }

/** Whose tags reach this person: their own, and their departments'. */
export const idsFor = (p: { id: string; teams?: readonly TeamKey[] | null }): string[] =>
  [p.id, ...TEAMS.filter((t) => p.teams?.includes(t.key)).map((t) => t.id)];

/** The people behind tagged ids, departments opened up. */
export const peopleFor = (ids: readonly string[], people: readonly TeamPerson[]): TeamPerson[] =>
  people.filter((p) => idsFor(p).some((id) => ids.includes(id)));

export interface Taggable { id: string; name: string; token: string; team: boolean }
const tokenOf = (name: string) => name.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "");
/** Everyone and everything "@" can name, departments first. */
export const taggables = (people: readonly TeamPerson[]): Taggable[] => [
  ...TEAMS.map((t) => ({ id: t.id, name: t.label, token: tokenOf(t.label), team: true })),
  ...people.map((p) => ({ id: p.id, name: p.name, token: tokenOf(p.name), team: false })),
].filter((t) => t.token);

// "@" only at the start of a word: aina@example.com tags nobody
const TAG = /(?<![\p{L}\p{N}._%+-])@([\p{L}\p{N}]+)/gu;
/** Being typed right now: the letters after the last "@", or null. */
export const typingTag = (text: string): string | null =>
  /(?<![\p{L}\p{N}._%+-])@([\p{L}\p{N}]*)$/u.exec(text)?.[1].toLowerCase() ?? null;

/** Who the text tags. Read from the words themselves, so a tag typed by hand
 *  counts and one deleted again does not. `picked` settles two people of one name. */
export function tagsIn(text: string, all: readonly Taggable[], picked: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const [, word] of text.normalize("NFC").matchAll(TAG)) {
    const hits = all.filter((t) => t.token.toLowerCase() === word.toLowerCase());
    const chosen = hits.filter((t) => picked.includes(t.id));
    for (const t of chosen.length ? chosen : hits) out.add(t.id);
  }
  return [...out];
}

/** One tag on one chat: what stands in a department's or a person's inbox. */
export interface TeamItem {
  conversation_id: string;
  to_id: string;
  from_id: string | null;
  body: string;
  seen_by: string[];
  done_at: string | null;
  updated_at: string;
  conversation: {
    contact: { name: string | null; profile_name: string | null; phone_number: string | null } | null;
    whatsapp_number: { display_name: string } | null;
  } | null;
}

/** Whose items a view gathers: "mine", or a department's id — which holds what
 *  its people were tagged in by name as well. */
export function viewIds(view: string, me: TeamPerson, people: readonly TeamPerson[]): string[] {
  if (view === "mine") return idsFor(me);
  const team = TEAMS.find((t) => t.id === view);
  return team ? [team.id, ...people.filter((p) => p.teams.includes(team.key)).map((p) => p.id)] : [];
}
/** A view's chats, newest first — one row a chat, however many it tags. */
export function viewItems(items: readonly TeamItem[], ids: readonly string[]): TeamItem[] {
  const seen = new Set<string>();
  return items.filter((i) => ids.includes(i.to_id))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .filter((i) => !seen.has(i.conversation_id) && !!seen.add(i.conversation_id));
}
/** Chats in a view this person has not opened since they were last tagged. */
export const unseen = (items: readonly TeamItem[], ids: readonly string[], me: string) =>
  new Set(items.filter((i) => ids.includes(i.to_id) && !i.done_at && !i.seen_by.includes(me)).map((i) => i.conversation_id)).size;
