"use client";

import { useEffect } from "react";
import { markConversationRead } from "@/app/(app)/inbox/[id]/actions";

/**
 * Marks the open conversation as read — only when it actually has unread
 * messages. Skipping the write when unreadCount === 0 avoids firing an
 * unnecessary conversations UPDATE + Realtime broadcast to every open staff
 * device on every click of an already-read thread.
 */
export function MarkRead({
  conversationId,
  lastMessageAt,
  unreadCount,
}: {
  conversationId: string;
  lastMessageAt: string | null;
  unreadCount: number;
}) {
  useEffect(() => {
    if (unreadCount <= 0) return;
    markConversationRead(conversationId).catch(() => {});
  }, [conversationId, lastMessageAt, unreadCount]);

  return null;
}
