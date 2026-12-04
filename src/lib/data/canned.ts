import { getCachedCannedReplies } from "@/lib/data/cache";
import type { CannedReply } from "@/lib/types";

/** Team-shared quick replies, newest first (cached 5m; invalidated on Settings edits). */
export async function getCannedReplies(): Promise<CannedReply[]> {
  return getCachedCannedReplies();
}
