// The clinic's departments, and tagging them or a colleague in a patient chat
// (owner, 29 Dec 2026: a Team column beside the inbox, for Clinical staff /
// Panel / HR / Finance / Stock — "tagged each other in patient chat, it will go
// to the respective staff inbox"). Pure: the screens, the server and the tests
// all read it.
//
// A department has a fixed id shaped like a person's, so a tag is one list of
// ids whoever it names (notes.mentions, team_items.to_id). Never change an id.
// Marketing, and clinical staff per clinic, came the same day.
import { BRAND, clinicIn, type Clinic } from "./brand";

export type TeamKind = "clinical" | "panel" | "hr" | "finance" | "stock" | "marketing" | "bod";
export type TeamKey = string;
/** `clinic`: the branch a clinical team works at, "" when there is only one. */
export interface Team { key: TeamKey; kind: TeamKind; id: string; label: string; clinic?: string }
const id = (n: string) => `7ea30000-0000-4000-8000-${n.padStart(12, "0")}`;

/** Every admin is in this team and nobody else is; it is never chosen or stored (data/team.ts asPerson). */
export const BOD = "bod";

/** Clinical staff are a team per clinic, the rest work for all of them (owner, 29 Dec 2026). */
export const teamsOf = (clinics: readonly Pick<Clinic, "key" | "branch">[]): Team[] => [
  ...(clinics.length > 1
    ? clinics.map((c, i) => ({ key: `clinical-${c.key}`, kind: "clinical" as const, id: id(i ? `1${String(i).padStart(2, "0")}` : "1"), label: `Clinical ${c.branch}`, clinic: c.branch }))
    : [{ key: "clinical", kind: "clinical" as const, id: id("1"), label: "Clinical staff", clinic: "" }]),
  { key: "panel", kind: "panel", id: id("2"), label: "Panel" },
  { key: "hr", kind: "hr", id: id("3"), label: "HR" },
  { key: "finance", kind: "finance", id: id("4"), label: "Finance" },
  { key: "stock", kind: "stock", id: id("5"), label: "Stock" },
  { key: "marketing", kind: "marketing", id: id("6"), label: "Marketing" },
  { key: BOD, kind: "bod", id: id("7"), label: "BOD" },
];
export const TEAMS: readonly Team[] = teamsOf(BRAND.clinics);

export const cleanTeams = (v: unknown): TeamKey[] => (Array.isArray(v) ? TEAMS.map((t) => t.key).filter((k) => k !== BOD && v.includes(k)) : []);

/** The department a clinic CMS role works in (CMS client/src/roles.ts). */
const CMS_ROLE: Record<string, TeamKind> = {
  CLINICAL: "clinical", DOCTOR: "clinical", NURSE: "clinical", RECEPTIONIST: "clinical", PHARMACIST: "clinical",
  PANEL: "panel", HR: "hr", FINANCE: "finance", STOCK: "stock", MARKETING: "marketing", MARKETING_PROJECT: "marketing",
};
/** `branch`: as the CMS names it. Clinical staff of no one branch are in every clinic's team. */
export function teamsOfCmsRole(role: string | null | undefined, branch?: string | null): TeamKey[] {
  const teams = TEAMS.filter((t) => t.kind === CMS_ROLE[String(role ?? "").toUpperCase()]);
  const own = teams.filter((t) => t.key === `clinical-${clinicIn(branch)?.key}`);
  return (own.length ? own : teams).map((t) => t.key);
}

/** `portal`: their CMS id, when the Staff Portal is what notifies them. */
export interface TeamPerson { id: string; name: string; teams: TeamKey[]; portal?: string }

/** Whose inbox and chat a person sees (owner, 29 Dec 2026): their own team's; BOD, every team's.
 *  The database holds the chats to the same rule (2026-12-29_team_private.sql). */
export const teamsSeen = (p: { teams: readonly TeamKey[] }): Team[] => TEAMS.filter((t) => p.teams.includes(BOD) || p.teams.includes(t.key));

/** Whose tags reach this person: their own, and their departments'. */
export const idsFor = (p: { id: string; teams?: readonly TeamKey[] | null }): string[] =>
  [p.id, ...TEAMS.filter((t) => p.teams?.includes(t.key)).map((t) => t.id)];

/** The people behind tagged ids, departments opened up. */
export const peopleFor = (ids: readonly string[], people: readonly TeamPerson[]): TeamPerson[] =>
  people.filter((p) => idsFor(p).some((id) => ids.includes(id)));

/** How a tag travels (owner, 29 Dec 2026: clinical "only goes to who currently
 *  working on that shift"; the others "based on who logged in"). `clinics` and
 *  `sids` go through the CMS, which has the roster; `devices` are CRM accounts.
 *  `without`: the devices when the CMS cannot do its part. */
export function tagRoutes(ids: readonly string[], people: readonly TeamPerson[], me: string) {
  const clinical = TEAMS.filter((t) => t.clinic !== undefined && ids.includes(t.id));
  const devices = (to: readonly string[]) => peopleFor(to, people).filter((p) => !p.portal && p.id !== me).map((p) => p.id);
  return {
    clinics: clinical.map((t) => t.clinic!),
    sids: people.filter((p) => p.portal && p.id !== me && ids.includes(p.id)).map((p) => p.portal!),
    devices: devices(ids.filter((id) => !clinical.some((t) => t.id === id))),
    without: devices(ids),
  };
}

/* THE TEAM CHATS (owner, 29 Dec 2026): one for each department, under its own
   id, and one for everyone. Not about a patient, so apart from the notes. */
export const EVERYONE = id("0");
export interface TeamMessage {
  id: string; room: string; author_id: string | null; body: string; created_at: string;
  /** both missing until 2026-12-29_team_edit.sql has been run */
  edited_at?: string | null; deleted_at?: string | null;
}
/** Two lists as one, oldest first: each message once, as it was last changed. */
export function joinMessages(a: readonly TeamMessage[], b: readonly TeamMessage[]): TeamMessage[] {
  const changed = (m: TeamMessage) => m.deleted_at ?? m.edited_at ?? "";
  const by = new Map<string, TeamMessage>();
  for (const m of [...a, ...b]) { const had = by.get(m.id); if (!had || changed(m) >= changed(had)) by.set(m.id, m); }
  return [...by.values()].sort((x, y) => x.created_at.localeCompare(y.created_at));
}
export const roomOf = (room: string): { id: string; label: string; team?: Team } | null => {
  if (room === EVERYONE) return { id: room, label: "Everyone" };
  const team = TEAMS.find((t) => t.id === room);
  return team ? { id: room, label: team.label, team } : null;
};
export const mayEnter = (room: string, p: { teams: readonly TeamKey[] }) => room === EVERYONE || teamsSeen(p).some((t) => t.id === room);
/** The rooms whose messages count as new for this person without their having written there. */
export const roomsFor = (p: { teams?: readonly TeamKey[] | null }): string[] =>
  [EVERYONE, ...TEAMS.filter((t) => p.teams?.includes(t.key)).map((t) => t.id)];
/** Who a message there is for, as tagged ids (tagRoutes): the room's team, and
 *  BOD if they wrote in it lately. `writers`: ids of who did. */
export function roomIds(room: string, writers: readonly string[], people: readonly TeamPerson[]): string[] {
  const inTeam = (p: TeamPerson, t: Team) => p.teams.includes(t.key);
  const team = roomOf(room)?.team;
  if (team) return [team.id, ...people.filter((p) => writers.includes(p.id) && p.teams.includes(BOD) && !inTeam(p, team)).map((p) => p.id)];
  // everyone: clinical staff by the roster, so not by name as well
  const clinical = TEAMS.filter((t) => t.clinic !== undefined);
  return [...TEAMS.map((t) => t.id), ...people.filter((p) => !p.portal && !clinical.some((t) => inTeam(p, t))).map((p) => p.id)];
}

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

/** A person's own note, written by hand: a procedure booking's note is also a row
 *  on the booking sheet, which changing the words here would not change. */
export const canEditNote = (n: { author_id: string | null; body: string; edited_at?: string | null }, me?: string) =>
  !!me && n.author_id === me && n.edited_at !== undefined && !n.body.startsWith("🔪");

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

/** Whose items a department's inbox gathers: its own, and what its people were
 *  tagged in by name — an answer to one of them comes back here too. */
export function viewIds(view: string, people: readonly TeamPerson[]): string[] {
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
