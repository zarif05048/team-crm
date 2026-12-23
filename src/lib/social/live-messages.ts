// The open chat: what the server sent, with what Realtime has brought since. Pure.
import type { Message } from "@/lib/types";
import { isTakenBackNote } from "./lines";

const STATUS_RANK: Record<string, number> = {
  received: 1,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

/**
 * Merge server messages with live realtime rows:
 * - New messages not yet returned by the server are appended in timestamp order.
 * - For existing messages, monotonic delivery-status upgrades (sent -> delivered -> read)
 *   from live UPDATE payloads are applied in memory without triggering a refresh.
 * - A message its writer took back loses its words and picture at once, on
 *   whichever side the note is seen first, and never gets them back.
 */
export function mergeMessages(
  server: Message[],
  live: Record<string, Message>,
): Message[] {
  const liveValues = Object.values(live);
  if (liveValues.length === 0) return server;

  let changed = false;
  const known = new Set<string>();
  const updated = server.map((row) => {
    known.add(row.id);
    const hit = live[row.id];
    if (!hit) return row;
    if (isTakenBackNote(hit.body) && !isTakenBackNote(row.body)) {
      changed = true;
      return { ...row, type: hit.type, body: hit.body, media_url: null };
    }
    const serverRank = STATUS_RANK[row.status ?? ""] ?? 0;
    const liveRank = STATUS_RANK[hit.status ?? ""] ?? 0;
    if (liveRank > serverRank && hit.status !== row.status) {
      changed = true;
      return { ...row, status: hit.status };
    }
    return row;
  });

  const extra = liveValues.filter((r) => !known.has(r.id));
  if (extra.length === 0) return changed ? updated : server;
  return [...updated, ...extra].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
}
