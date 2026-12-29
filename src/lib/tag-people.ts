import type { SupabaseClient } from "@supabase/supabase-js";
import { getTeamPeople } from "@/lib/data/team";
import { sendPushToAll } from "@/lib/push/send";
import { contactName } from "@/lib/contact-phone";
import { idsFor, peopleFor, taggables, tagsIn } from "@/lib/team";

/**
 * Save an internal note and put the chat in the inbox of everyone it tags, with
 * a pop-up on their devices. `picked`: ids chosen from the "@" list, which
 * settle two people of one name. SERVER ONLY.
 */
export async function noteAndTag(
  supabase: SupabaseClient, userId: string, conversationId: string, text: string, picked: string[],
): Promise<string | null> {
  const people = await getTeamPeople();
  const me = people.find((p) => p.id === userId) ?? { id: userId, name: "A teammate", teams: [] };
  const to = tagsIn(text, taggables(people), picked);

  const { data, error } = await supabase.rpc("add_team_note", {
    p_conversation_id: conversationId, p_body: text, p_to: to, p_me: idsFor(me),
  });
  let reached: string[] = Array.isArray(data) ? data : [];
  if (error) {
    // PGRST202: 2026-12-29_team_inbox.sql has not been run here — keep the note itself
    if (error.code !== "PGRST202") return error.message;
    const saved = await supabase.from("notes").insert({ conversation_id: conversationId, author_id: userId, body: text, mentions: to });
    if (saved.error) return saved.error.message;
    reached = to;
  }

  const devices = peopleFor(reached, people).map((p) => p.id).filter((id) => id !== userId);
  if (devices.length) {
    try {
      const { data: conv } = await supabase.from("conversations")
        .select("contact:contacts(name, profile_name, phone_number, wa_id)").eq("id", conversationId).maybeSingle();
      const contact = conv?.contact as unknown as Parameters<typeof contactName>[0] | undefined;
      await sendPushToAll({
        title: `${me.name} tagged you${contact ? ` — ${contactName(contact)}` : ""}`,
        body: text.slice(0, 180), url: `/inbox/${conversationId}`, tag: `team-${conversationId}`, kind: "staff",
      }, devices);
    } catch (e) {
      console.error("[tag] push:", e instanceof Error ? e.message : e); // the note is saved; the inbox has it
    }
  }
  return null;
}
