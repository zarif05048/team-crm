"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { notifyInboxChange } from "@/components/inbox/realtime-refresh";
import { mergeMessages } from "@/lib/social/live-messages";
import type { Message } from "@/lib/types";
import type { NoteWithAuthor } from "@/lib/data/notes";

/**
 * Paint new messages, delivery-tick updates, and notes in the OPEN thread the
 * moment Realtime delivers them, directly from the event payload.
 *
 * Free-tier Supabase egress care:
 * - Delivery status updates (sent -> delivered -> read) are applied in memory
 *   without calling notifyInboxChange(), eliminating 2-3 full router.refresh()
 *   cycles per outbound message on every open device.
 * - New message inserts ALREADY update public.conversations via the
 *   messages_touch_conversation trigger, which RealtimeRefresh already hears;
 *   so messages INSERT does not need to schedule a duplicate refresh here.
 * - Only notes (which do not update conversations) and message deletes call
 *   notifyInboxChange().
 */

interface LiveRows {
  /** Which conversation these rows belong to — stale ones are ignored. */
  conversationId: string;
  messages: Record<string, Message>;
  notes: Record<string, NoteWithAuthor>;
}

const EMPTY: Pick<LiveRows, "messages" | "notes"> = { messages: {}, notes: {} };

export function useThreadRealtime(
  conversationId: string,
  serverMessages: Message[],
  serverNotes: NoteWithAuthor[],
): { messages: Message[]; notes: NoteWithAuthor[] } {
  const [live, setLive] = useState<LiveRows>(() => ({
    conversationId,
    ...EMPTY,
  }));

  // Rows from a thread we've navigated away from are dropped on read, so
  // switching conversations needs no state reset.
  const current = live.conversationId === conversationId ? live : EMPTY;

  useEffect(() => {
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;

    type Payload = { eventType: string; new: unknown; old: unknown };

    const apply = (key: "messages" | "notes") => (payload: Payload) => {
      setLive((prev) => {
        const base =
          prev.conversationId === conversationId
            ? prev
            : { conversationId, ...EMPTY };
        const rows = { ...base[key] } as Record<string, { id: string }>;
        if (payload.eventType === "DELETE") {
          const gone = (payload.old as { id?: string } | null)?.id;
          if (!gone || !(gone in rows)) return prev;
          delete rows[gone];
        } else {
          const row = payload.new as { id?: string } | null;
          if (!row?.id) return prev;
          rows[row.id] = row as { id: string };
        }
        return { ...base, [key]: rows };
      });

      // Notes don't touch conversations, so they need a refresh to pick up
      // author profiles. Message INSERTs already fire a conversations Realtime
      // event via trigger, and message UPDATEs (delivery ticks) are merged
      // directly in memory above — no server refresh required.
      if (key === "notes" || payload.eventType === "DELETE") {
        notifyInboxChange();
      }
    };

    (async () => {
      // RLS applies to the realtime socket too — authenticate before subscribing.
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (cancelled) return;
      if (session?.access_token) {
        await supabase.realtime.setAuth(session.access_token);
      }

      channel = supabase
        .channel(`thread:${conversationId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "messages",
            filter: `conversation_id=eq.${conversationId}`,
          },
          apply("messages"),
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "notes",
            filter: `conversation_id=eq.${conversationId}`,
          },
          apply("notes"),
        )
        .subscribe((status) => {
          console.log(`[realtime] thread ${conversationId}:`, status);
        });
    })();

    return () => {
      cancelled = true;
      if (channel) supabase.removeChannel(channel);
    };
  }, [conversationId]);

  const messages = useMemo(
    () => mergeMessages(serverMessages, current.messages),
    [serverMessages, current.messages],
  );
  const notes = useMemo(
    () => mergeNotes(serverNotes, current.notes),
    [serverNotes, current.notes],
  );
  return { messages, notes };
}

/** Server notes, plus any live note the server hasn't returned yet, each as last edited. */
function mergeNotes(
  server: NoteWithAuthor[],
  live: Record<string, NoteWithAuthor>,
): NoteWithAuthor[] {
  const known = new Set(server.map((r) => r.id));
  const extra = Object.values(live).filter((r) => !known.has(r.id));
  const now = server.map((r) => (live[r.id]?.edited_at ?? "") > (r.edited_at ?? "") ? { ...r, ...live[r.id] } : r);
  if (extra.length === 0) return now;
  return [...now, ...extra].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
}
