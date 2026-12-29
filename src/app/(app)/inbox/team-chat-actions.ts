"use server";

import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { asPerson, getCurrentProfile } from "@/lib/data/team";
import { mayEnter, roomOf, type TeamMessage } from "@/lib/team";
import { tellRoom } from "@/lib/tag-people";

/** One message in a team's chat, or the Everyone chat (lib/team.ts). */
export async function sendTeamMessage(room: string, body: string): Promise<{ error: string } | { message: TeamMessage }> {
  const text = body.trim().slice(0, 2000);
  if (!roomOf(room) || !text) return { error: "Nothing to send." };
  const supabase = await createClient();
  const user = await getCurrentProfile();
  if (!user) return { error: "Not signed in." };
  if (!mayEnter(room, asPerson(user))) return { error: "Only that team can write here." };
  const { data, error } = await supabase.from("team_messages")
    .insert({ room, author_id: user.id, body: text }).select("id, room, author_id, body, created_at").single();
  if (error) return { error: ["42P01", "PGRST205"].includes(error.code) ? "Team chat is not switched on yet." : error.message };
  after(() => tellRoom(supabase, user.id, room, text)); // sending does not wait for the phones
  return { message: data as TeamMessage };
}
