// Specific minor-surgery categories shown on conversation bubbles across the
// Minor-surgery pipeline, inbox list, and thread tag bar (owner, 2026-12-05):
//   1. Sunat
//   2. Chalazion
//   3. Lump and Bumps
//   4. Others
//
// Plain data + pure helpers with zero server imports so both Server and Client
// Components, the AI bot, and offline tests share one source of truth.

import { MINOR_SURGERY_TAG } from "@/lib/pipelines";
import type { Tag } from "@/lib/types";

export type MinorSurgeryCategory = "sunat" | "chalazion" | "lump-and-bumps" | "others";

export interface MinorSurgeryMeta {
  key: MinorSurgeryCategory;
  /** Stored tag name in public.tags (namespaced so it never collides with ad-hoc tags). */
  tag: string;
  /** Human-readable bubble text shown in Pipeline, Inbox, and TagBar. */
  label: string;
  color: string;
}

export const MINOR_SURGERY_CATEGORIES: readonly MinorSurgeryMeta[] = [
  { key: "sunat", tag: "minor-surgery:sunat", label: "Sunat", color: "#0d9488" },
  { key: "chalazion", tag: "minor-surgery:chalazion", label: "Chalazion", color: "#7c3aed" },
  { key: "lump-and-bumps", tag: "minor-surgery:lump-and-bumps", label: "Lump and Bumps", color: "#ea580c" },
  { key: "others", tag: "minor-surgery:others", label: "Minor Surgery (Others)", color: "#4f46e5" },
] as const;

export const MINOR_SURGERY_BY_KEY: Record<MinorSurgeryCategory, MinorSurgeryMeta> = {
  sunat: MINOR_SURGERY_CATEGORIES[0],
  chalazion: MINOR_SURGERY_CATEGORIES[1],
  "lump-and-bumps": MINOR_SURGERY_CATEGORIES[2],
  others: MINOR_SURGERY_CATEGORIES[3],
};

export const MINOR_SURGERY_SUBTAG_NAMES = MINOR_SURGERY_CATEGORIES.map((c) => c.tag);
const SUBTAG_MAP = new Map<string, MinorSurgeryMeta>(
  MINOR_SURGERY_CATEGORIES.map((c) => [c.tag, c]),
);

export const isMinorSurgeryCategory = (s: unknown): s is MinorSurgeryCategory =>
  typeof s === "string" && s in MINOR_SURGERY_BY_KEY;

export function minorSurgeryMetaFromTagName(name: string): MinorSurgeryMeta | null {
  return SUBTAG_MAP.get(name.trim().toLowerCase()) ?? null;
}

/** Match a manually typed tag name (e.g. "Sunat", "Chalazion", "Lump and Bumps") to a category. */
export function minorSurgeryCategoryFromLabel(name: string): MinorSurgeryCategory | null {
  const n = name.trim().toLowerCase();
  if (SUBTAG_MAP.has(n)) return SUBTAG_MAP.get(n)!.key;
  if (n === "sunat" || n === "khatan") return "sunat";
  if (n === "chalazion") return "chalazion";
  if (n === "lump and bumps" || n === "lumps and bumps" || n === "lump & bumps") return "lump-and-bumps";
  if (n === "minor surgery (others)" || n === "minor-surgery (others)") return "others";
  return null;
}

// Keep in sync with public.classify_minor_surgery(text) in
// supabase/migrations/2026-12-05_minor_surgery_subtags.sql.
const SUNAT_RE = /\bsunat|khatan|circumcis|smart\s*klamp|\bklamp|\bclamp\b|sunathon/i;
const CHALAZION_RE = /chalazion|ketumbit|bintit|\bstye\b/i;
const LUMP_BUMPS_RE =
  /lipoma|\bcyst|\bsista|ketumbuhan|benjol|ketulan|ganglion|\blump|\bbump|ketuat|kutil|\bwart|tahi\s*lalat|\bmole\b|skin\s*tag|sebaceous|nodul|\bbiji\s+(di|kat|dekat|pada|bawah|belakang|leher|tangan|kaki|kepala|badan|muka)\b/i;

/**
 * Classify a minor-surgery enquiry, booking procedure, or thread transcript
 * into one of the four clinic categories.
 * Priority: Sunat -> Chalazion -> Lump and Bumps -> Others.
 */
export function classifyMinorSurgery(text: string | null | undefined): MinorSurgeryCategory {
  const s = text ?? "";
  if (SUNAT_RE.test(s)) return "sunat";
  if (CHALAZION_RE.test(s)) return "chalazion";
  if (LUMP_BUMPS_RE.test(s)) return "lump-and-bumps";
  return "others";
}

/** Pick the strongest category across multiple texts (messages / notes). */
export function classifyMinorSurgeryTexts(texts: readonly (string | null | undefined)[]): MinorSurgeryCategory {
  let hasLump = false;
  for (const t of texts) {
    if (!t) continue;
    if (SUNAT_RE.test(t)) return "sunat";
    if (CHALAZION_RE.test(t)) return "chalazion";
    if (LUMP_BUMPS_RE.test(t)) hasLump = true;
  }
  return hasLump ? "lump-and-bumps" : "others";
}

const CATEGORY_PRIORITY: Record<MinorSurgeryCategory, number> = {
  sunat: 3,
  chalazion: 2,
  "lump-and-bumps": 1,
  others: 0,
};

/** Find the strongest explicit minor-surgery subtype tag already stored on a conversation. */
export function findMinorSurgerySubtag(tags: readonly Tag[]): MinorSurgeryMeta | null {
  let best: MinorSurgeryMeta | null = null;
  for (const t of tags) {
    const meta = minorSurgeryMetaFromTagName(t.name);
    if (meta && (!best || CATEGORY_PRIORITY[meta.key] > CATEGORY_PRIORITY[best.key])) {
      best = meta;
    }
  }
  return best;
}

/** Display shape for a tag bubble in Pipeline cards, Inbox list, and TagBar. */
export interface DisplayTag {
  id: string;
  name: string;
  color: string;
  /** Present when this bubble represents the conversation's minor-surgery category. */
  minorSurgeryCategory?: MinorSurgeryCategory;
}

/**
 * Turn raw conversation tags into display bubbles:
 * - Replaces the generic `minor-surgery` bubble with the specific category
 *   (`Sunat`, `Chalazion`, `Lump and Bumps`, or `Others`).
 * - Never shows both `minor-surgery` and its subtype tag side by side.
 * - Falls back to classifying `fallbackText` when a thread has `minor-surgery`
 *   but has not been backfilled with a `minor-surgery:*` tag yet.
 */
export function formatConversationTags(
  tags: readonly Tag[],
  fallbackText?: string | null,
): DisplayTag[] {
  const hasBoardTag = tags.some((t) => t.name === MINOR_SURGERY_TAG);
  const explicit = findMinorSurgerySubtag(tags);
  if (!hasBoardTag && !explicit) {
    return tags.map((t) => ({ id: t.id, name: t.name, color: t.color }));
  }

  const resolved = explicit ?? MINOR_SURGERY_BY_KEY[classifyMinorSurgery(fallbackText)];
  const out: DisplayTag[] = [];
  let emitted = false;

  for (const t of tags) {
    const isBoard = t.name === MINOR_SURGERY_TAG;
    const isSub = minorSurgeryMetaFromTagName(t.name) !== null;
    if (isBoard || isSub) {
      if (!emitted) {
        out.push({
          id: `ms:${resolved.key}`,
          name: resolved.label,
          color: resolved.color,
          minorSurgeryCategory: resolved.key,
        });
        emitted = true;
      }
      continue;
    }
    out.push({ id: t.id, name: t.name, color: t.color });
  }
  return out;
}
