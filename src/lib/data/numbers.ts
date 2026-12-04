import { getCachedWhatsappNumbers } from "@/lib/data/cache";
import type { WhatsappNumber } from "@/lib/types";

/** Connected WhatsApp Business numbers (cached 5m; invalidated on Settings edits). */
export async function getWhatsappNumbers(): Promise<WhatsappNumber[]> {
  return getCachedWhatsappNumbers();
}
