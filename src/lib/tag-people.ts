import type { SupabaseClient } from "@supabase/supabase-js";
import { getTeamPeople } from "@/lib/data/team";
import { sendPushToAll } from "@/lib/push/send";
import { contactName } from "@/lib/contact-phone";
import { usesCms } from "@/lib/cms-staff";
import { idsFor, taggables, tagRoutes, tagsIn } from "@/lib/team";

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
  const me = people.find((p) => p.id === userId) ?? { id: userId, name: "A teammate", teams: [] };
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

  const routes = tagRoutes(reached, people, userId);
  if (!routes.clinics.length && !routes.sids.length && !routes.without.length) return {};
  try {
    const { data: conv } = await supabase.from("conversations")
      .select("contact:contacts(name, profile_name, phone_number, wa_id)").eq("id", conversationId).maybeSingle();
    const contact = conv?.contact as unknown as Parameters<typeof contactName>[0] | undefined;
    const title = `${me.name} tagged you${contact ? ` — ${contactName(contact)}` : ""}`, body = text.slice(0, 180);
    const duty = routes.clinics.length || routes.sids.length
      ? await tellOnShift({ clinics: routes.clinics, sids: routes.sids, from: me.portal, chat: conversationId, title, body }) : null;
    const devices = duty ? routes.devices : routes.without;
    if (devices.length) await sendPushToAll({ title, body, url: `/inbox/${conversationId}`, tag: `team-${conversationId}`, kind: "staff" }, devices);
    if (duty) return { told: toldLine(duty) };
  } catch (e) {
    console.error("[tag] push:", e instanceof Error ? e.message : e); // the note is saved; the inbox has it
  }
  return {};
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
