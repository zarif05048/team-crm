import { revalidateTag, unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanTeams } from "@/lib/team";
import type { CannedReply, Profile, Tag, WhatsappNumber } from "@/lib/types";

/**
 * Shared short-TTL cache (5 minutes) for tiny, rarely-changing clinic lookup
 * tables: whatsapp_numbers, profiles, canned_replies, and tags.
 *
 * Every caller sits behind proxy.ts + authenticated (app) routes, and all four
 * tables already allow SELECT for every authenticated teammate under RLS.
 * Caching them in the Next.js Data Cache eliminates 4-5 redundant Supabase
 * queries on every single inbox/thread/pipeline realtime refresh.
 */
const LOOKUP_TTL_SECONDS = 300;

export const CACHE_TAGS = {
  numbers: "crm-numbers",
  team: "crm-team",
  canned: "crm-canned",
  tags: "crm-tags",
} as const;

export type LookupCacheTag = (typeof CACHE_TAGS)[keyof typeof CACHE_TAGS];

export function invalidateLookupCache(tag: LookupCacheTag): void {
  try {
    revalidateTag(tag, { expire: 0 });
  } catch {
    // Safe no-op outside a Next.js request context (e.g. offline scripts/tests).
  }
}

export const getCachedWhatsappNumbers = unstable_cache(
  async (): Promise<WhatsappNumber[]> => {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("whatsapp_numbers")
      .select(
        "id, phone_number_id, waba_id, display_name, phone_display, is_active, created_at",
      )
      .order("created_at", { ascending: true });
    if (error) {
      console.error("[cache] whatsapp_numbers:", error.message);
      return [];
    }
    return (data as WhatsappNumber[]) ?? [];
  },
  ["crm-lookup-numbers-v1"],
  { revalidate: LOOKUP_TTL_SECONDS, tags: [CACHE_TAGS.numbers] },
);

export const getCachedProfiles = unstable_cache(
  async (): Promise<Profile[]> => {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("profiles")
      .select("*")
      .order("full_name", { ascending: true });
    if (error) {
      console.error("[cache] profiles:", error.message);
      return [];
    }
    // `approved`: a column newer databases have; ignored where it is missing
    return ((data as (Profile & { approved?: boolean })[]) ?? [])
      .filter((p) => p.approved !== false)
      .map(({ id, email, full_name, role, teams, created_at }) => ({ id, email, full_name, role, teams: cleanTeams(teams), created_at }));
  },
  ["crm-lookup-profiles-v3"],
  { revalidate: LOOKUP_TTL_SECONDS, tags: [CACHE_TAGS.team] },
);

export const getCachedCannedReplies = unstable_cache(
  async (): Promise<CannedReply[]> => {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("canned_replies")
      .select("id, title, body, created_by, created_at")
      .order("created_at", { ascending: false });
    if (error) {
      console.error("[cache] canned_replies:", error.message);
      return [];
    }
    return (data as CannedReply[]) ?? [];
  },
  ["crm-lookup-canned-v1"],
  { revalidate: LOOKUP_TTL_SECONDS, tags: [CACHE_TAGS.canned] },
);

export const getCachedTags = unstable_cache(
  async (): Promise<Tag[]> => {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("tags")
      .select("id, name, color")
      .order("name", { ascending: true });
    if (error) {
      console.error("[cache] tags:", error.message);
      return [];
    }
    return (data as Tag[]) ?? [];
  },
  ["crm-lookup-tags-v1"],
  { revalidate: LOOKUP_TTL_SECONDS, tags: [CACHE_TAGS.tags] },
);
