import type { SupabaseClient } from "@supabase/supabase-js";
import { getTeamPeople } from "@/lib/data/team";
import { sendPushToAll } from "@/lib/push/send";
import { contactName } from "@/lib/contact-phone";
import { usesCms } from "@/lib/cms-staff";
import { canEditNote, idsFor, roomIds, roomOf, taggables, tagRoutes, tagsIn, type TeamPerson } from "@/lib/team";

/**
 * Save an internal note and put the chat in the inbox of everyone it tags, with
 * a pop-up on their devices. `picked`: ids chosen from the "@" list, which
 * settle two people of one name. Clinical teams are told by the CMS, on the
 * Staff Portal of whoever is on shift. `told`: a line for the writer about that.
 * SERVER ONLY.
 */
export async function noteAndTag(
  supabase: SupabaseClient, userId: string, conversationId: string, text: string, picked: string[],
): Promise<{ error?: string; told?: string }> {
  const people = await getTeamPeople();
  const me: TeamPerson = people.find((p) => p.id === userId) ?? { id: userId, name: "A teammate", teams: [] };
  const to = tagsIn(text, taggables(people), picked);

  const { data, error } = await supabase.rpc("add_team_note", {
    p_conversation_id: conversationId, p_body: text, p_to: to, p_me: idsFor(me),
  });
  let reached: string[] = Array.isArray(data) ? data : [];
  if (error) {
    // PGRST202: 2026-12-29_team_inbox.sql has not been run here — keep the note itself
    if (error.code !== "PGRST202") return { error: error.message };
    const saved = await supabase.from("notes").insert({ conversation_id: conversationId, author_id: userId, body: text, mentions: to });
    if (saved.error) return { error: saved.error.message };
    reached = to;
  }

  return tellTagged(supabase, conversationId, me, people, reached, text);
}

/** Change the words of one's own note. Whoever the new words tag as well is
 *  told; a tag taken out leaves that inbox. SERVER ONLY. */
export async function changeNote(
  supabase: SupabaseClient, userId: string, noteId: string, text: string,
): Promise<{ error?: string; told?: string }> {
  const [people, { data: note }] = await Promise.all([getTeamPeople(), supabase.from("notes").select("*").eq("id", noteId).maybeSingle()]);
  if (!note || !canEditNote(note, userId)) return { error: "This note cannot be changed." };
  const all = taggables(people), was = tagsIn(note.body, all, note.mentions), now = tagsIn(text, all, note.mentions);
  const { data, error } = await supabase.rpc("change_note", {
    p_id: noteId, p_body: text, p_add: now.filter((id) => !was.includes(id)), p_drop: was.filter((id) => !now.includes(id)),
  });
  if (error) return { error: error.message };
  const me = people.find((p) => p.id === userId) ?? { id: userId, name: "A teammate", teams: [] };
  return tellTagged(supabase, note.conversation_id, me, people, Array.isArray(data) ? data : [], text);
}

/** A pop-up for whoever a note reached. The note is already saved. */
async function tellTagged(
  supabase: SupabaseClient, conversationId: string, me: TeamPerson, people: TeamPerson[], reached: string[], text: string,
): Promise<{ told?: string }> {
  const routes = tagRoutes(reached, people, me.id);
  if (!routes.clinics.length && !routes.sids.length && !routes.without.length) return {};
  try {
    const { data: conv } = await supabase.from("conversations")
      .select("contact:contacts(name, profile_name, phone_number, wa_id)").eq("id", conversationId).maybeSingle();
    const contact = conv?.contact as unknown as Parameters<typeof contactName>[0] | undefined;
    const title = `${me.name} tagged you${contact ? ` — ${contactName(contact)}` : ""}`, body = text.slice(0, 180);
    const duty = await tell(routes, { title, body, chat: conversationId, tag: `team-${conversationId}`, from: me.portal });
    if (duty) return { told: toldLine(duty) };
  } catch (e) {
    console.error("[tag] push:", e instanceof Error ? e.message : e); // the note is saved; the inbox has it
  }
  return {};
}

/** Tell people who are on shift through the CMS, the rest on their CRM devices. */
async function tell(routes: ReturnType<typeof tagRoutes>, { title, body, chat, tag, from }: { title: string; body: string; chat: string; tag: string; from?: string }) {
  const duty = routes.clinics.length || routes.sids.length
    ? await tellOnShift({ clinics: routes.clinics, sids: routes.sids, from, chat, title, body }) : null;
  const devices = duty ? routes.devices : routes.without;
  if (devices.length) await sendPushToAll({ title, body, url: `/inbox/${chat}`, tag, kind: "staff" }, devices);
  return duty;
}

/** A team chat's message, to the phones of whoever it is for (team.ts roomIds). SERVER ONLY. */
export async function tellRoom(supabase: SupabaseClient, userId: string, room: string, text: string): Promise<void> {
  try {
    const week = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [people, wrote] = await Promise.all([getTeamPeople(),
      supabase.from("team_messages").select("author_id").eq("room", room).gt("created_at", week).order("created_at", { ascending: false }).limit(200)]);
    const me = people.find((p) => p.id === userId);
    const writers = (wrote.data ?? []).map((w) => w.author_id as string | null).filter((w) => w !== null);
    await tell(tagRoutes(roomIds(room, writers, people), people, userId), {
      title: `${me?.name ?? "A teammate"} — ${roomOf(room)?.label} chat`, body: text.slice(0, 180), chat: room, tag: `room-${room}`, from: me?.portal });
  } catch (e) {
    console.error("[team chat] push:", e instanceof Error ? e.message : e); // the message is saved
  }
}

type Duty = { people: number; reached: number };
/** Ask the CMS to notify whoever is on shift (its server/src/crm.js). Null: it
 *  is not switched on there, or could not be reached. */
async function tellOnShift(tag: Record<string, unknown>): Promise<Duty | null> {
  if (!usesCms()) return null;
  try {
    const res = await fetch(`${process.env.CMS_URL!.replace(/\/$/, "")}/api/bot/crm-tag`, {
      method: "POST", headers: { "x-reminder-token": process.env.CMS_REMINDER_TOKEN!, "Content-Type": "application/json" },
      body: JSON.stringify(tag), cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
    const r = res.ok ? await res.json() : null;
    return r?.on === true ? { people: Number(r.people) || 0, reached: Number(r.reached) || 0 } : null;
  } catch (e) {
    console.error("[tag] CMS:", e instanceof Error ? e.message : e);
    return null;
  }
}
const toldLine = ({ people, reached }: Duty) =>
  !people ? "Saved. Nobody is on shift there in the schedule right now, so no phone was notified."
    : !reached ? "Saved. The staff on shift have not turned on Staff Portal notifications, so no phone was notified."
      : `Notified ${reached} on shift.`;
