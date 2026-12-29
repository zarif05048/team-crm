"use server";

import { createClient } from "@/lib/supabase/server";
import { getAuthUser } from "@/lib/supabase/auth";
import {
  searchConversations,
  searchMessages,
  type ConversationListRow,
  type MessageHit,
} from "@/lib/data/conversations";

export interface InboxSearchResults {
  /** Chats matched by the person: name, profile name, phone. */
  conversations: ConversationListRow[];
  /** Individual messages whose TEXT matched. */
  messages: MessageHit[];
}

/** Chats by the person's name or phone — the forward window's search. */
export async function searchChats(query: string): Promise<ConversationListRow[]> {
  const supabase = await createClient();
  if (!(await getAuthUser(supabase))) return [];
  return searchConversations(query);
}

/**
 * Inbox search, server half. Two things the browser cannot do over the loaded
 * list: chats older than the newest 200 it holds, and the text of every message
 * ever sent (see searchMessages — needs the pg_trgm migration).
 */
export async function searchInbox(query: string): Promise<InboxSearchResults> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { conversations: [], messages: [] };

  const [conversations, messages] = await Promise.all([
    searchConversations(query),
    searchMessages(query),
  ]);
  return { conversations, messages };
}
