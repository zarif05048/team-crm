"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Tag as TagIcon, X, Plus } from "lucide-react";
import {
  addTag,
  removeMinorSurgeryTags,
  removeTag,
  setMinorSurgeryCategory,
} from "@/app/(app)/inbox/[id]/actions";
import {
  formatConversationTags,
  MINOR_SURGERY_CATEGORIES,
  type MinorSurgeryCategory,
} from "@/lib/minor-surgery";
import type { Tag } from "@/lib/types";
import { tagTextColor } from "@/lib/tag-contrast";

export function TagBar({
  conversationId,
  tags,
  fallbackText,
}: {
  conversationId: string;
  tags: Tag[];
  /** Optional combined message/note text to resolve legacy `minor-surgery` tags before backfill. */
  fallbackText?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const displayTags = formatConversationTags(tags, fallbackText);

  const submit = () => {
    const name = value.trim();
    if (!name) {
      setAdding(false);
      return;
    }
    start(async () => {
      await addTag(conversationId, name);
      setValue("");
      setAdding(false);
      router.refresh();
    });
  };

  const remove = (tagId: string, isMinorSurgery?: boolean) => {
    start(async () => {
      if (isMinorSurgery) await removeMinorSurgeryTags(conversationId);
      else await removeTag(conversationId, tagId);
      router.refresh();
    });
  };

  const changeCategory = (category: MinorSurgeryCategory) => {
    start(async () => {
      await setMinorSurgeryCategory(conversationId, category);
      router.refresh();
    });
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-200 bg-surface px-2.5 py-1.5 sm:px-4">
      <TagIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      {displayTags.map((t) => {
        const fg = tagTextColor(t.color);
        if (t.minorSurgeryCategory) {
          return (
            <span
              key={t.id}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
              style={{ backgroundColor: t.color, color: fg }}
            >
              <select
                aria-label="Minor surgery category"
                value={t.minorSurgeryCategory}
                disabled={pending}
                onChange={(e) => changeCategory(e.target.value as MinorSurgeryCategory)}
                className="cursor-pointer bg-transparent pr-0.5 text-[11px] font-medium focus:outline-none"
                style={{ color: fg }}
              >
                {MINOR_SURGERY_CATEGORIES.map((c) => (
                  <option key={c.key} value={c.key} className="bg-white text-slate-900">
                    {c.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => remove(t.id, true)}
                disabled={pending}
                className="rounded-full hover:bg-black/20"
                aria-label={`Remove ${t.name}`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          );
        }
        return (
          <span
            key={t.id}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-white"
            style={{ backgroundColor: t.color, color: fg }}
          >
            {t.name}
            <button
              type="button"
              onClick={() => remove(t.id)}
              disabled={pending}
              className="rounded-full hover:bg-black/20"
              aria-label={`Remove ${t.name}`}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        );
      })}

      {adding ? (
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={submit}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
            if (e.key === "Escape") {
              setValue("");
              setAdding(false);
            }
          }}
          placeholder="tag name…"
          className="h-7 w-28 rounded border border-slate-300 px-2 text-base focus:border-brand-500 focus:outline-none sm:h-6 sm:w-24 sm:px-1.5 sm:text-[11px]"
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={pending}
          className="inline-flex items-center gap-0.5 rounded border border-dashed border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-500 hover:bg-slate-100"
        >
          <Plus className="h-3 w-3" /> Tag
        </button>
      )}
    </div>
  );
}
