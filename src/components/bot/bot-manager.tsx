"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { History, Lock, Pencil, Plus, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FlyerPicker } from "@/components/bot/flyer-picker";
import { BotTestChat } from "@/components/bot/bot-test-chat";
import { deleteBox, putBack, saveBox, saveFact, setBoxActive, type BotState } from "@/app/(app)/bot/actions";
import { BRAND } from "@/lib/brand";
import { flyersIn, todayMy, withoutFlyers } from "@/lib/ai/bot-rules";
import { boxOf, factTitle, FACTS, fullness, isFact, NAME_TITLE, scopes, SECTIONS, type BotLog, type BotRow, type BoxInput, type SectionKey } from "@/lib/bot-page";
import { cn, formatFullTime } from "@/lib/utils";

const area = "w-full resize-y rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30";
const card = "rounded-xl border border-slate-200 bg-surface";
export type Draft = { box: BoxInput; id?: number; seen?: string };
const scopeLabel = (v: string) => scopes().find((s) => s.value === v)?.label ?? v;

export function BotManager({ rows, log }: { rows: BotRow[]; log: BotLog[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const act = (work: () => Promise<BotState>, done: string, after?: () => void) =>
    start(async () => {
      setNotice(null);
      const r = await work().catch((): BotState => ({ ok: false, error: "No connection. It was not saved." }));
      setNotice(r.ok ? { ok: true, text: done } : { ok: false, text: r.error });
      if (r.ok) { after?.(); router.refresh(); }
    });

  const boxes = rows.filter((r) => !isFact(r.title)).map((row) => ({ row, ...boxOf(row) }));
  const full = fullness(rows);
  const other = boxes.filter((b) => b.section === "other");

  const listOf = (key: SectionKey) => boxes.filter((b) => b.section === key);
  const open = (section: SectionKey) => { setNotice(null); setDraft({ box: { section, title: "", text: "", until: "", scope: "all", flyers: [] } }); };
  const edit = (b: (typeof boxes)[number]) => {
    setNotice(null);
    setDraft({ id: b.row.id, seen: b.row.updated_at, box: { section: b.section, title: b.title, text: b.text, until: b.until, scope: b.row.scope, flyers: b.flyers } });
  };

  const list = (key: SectionKey) => (
    <ul className="divide-y divide-slate-100">
      {listOf(key).map((b) => {
        if (draft?.id === b.row.id) return <li key={b.row.id} className="p-4">{form}</li>;
        const over = !!b.until && b.until < todayMy();
        return (
          <li key={b.row.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-3">
            <div className={cn("min-w-0 flex-1", (!b.row.active || over) && "opacity-60")}>
              <p className="break-words text-sm font-medium text-slate-800">{b.title || "(no title)"}</p>
              <p className="line-clamp-3 whitespace-pre-line break-words text-xs text-slate-500">{b.text}</p>
              <p className="mt-1 text-xs text-slate-500">
                {!b.row.active ? "Off · " : over ? "Ended · " : ""}{scopeLabel(b.row.scope)}
                {b.until && ` · until ${b.until.split("-").reverse().join("/")}`}
              </p>
              {b.flyers.length > 0 && (
                <div className="mt-2 flex gap-2">
                  {b.flyers.map((u, i) => (
                    <a key={u} href={u} target="_blank" rel="noopener noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={u} alt={`Flyer ${i + 1} of ${b.title}`} loading="lazy" className="h-16 w-16 rounded-lg border border-slate-200 object-cover" />
                    </a>
                  ))}
                </div>
              )}
            </div>
            <div className="-ml-3 flex shrink-0 items-center gap-1 sm:ml-0">
              <Button size="sm" variant="ghost" disabled={pending} className="min-h-10"
                onClick={() => act(() => setBoxActive(b.row.id, b.row.updated_at, !b.row.active), b.row.active ? "Turned off." : "Turned on.")}>
                {b.row.active ? "Turn off" : "Turn on"}
              </Button>
              <button type="button" disabled={pending} onClick={() => edit(b)} aria-label={`Edit ${b.title}`}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100">
                <Pencil className="h-4 w-4" />
              </button>
              <button type="button" disabled={pending} aria-label={`Delete ${b.title}`}
                onClick={() => { if (confirm(`Delete "${b.title}"? You can put it back from the history.`)) act(() => deleteBox(b.row.id, b.row.updated_at), "Deleted. You can put it back from the history."); }}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-600">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );

  const set = (f: Partial<BoxInput>) => setDraft((d) => d && { ...d, box: { ...d.box, ...f } });
  const section = SECTIONS.find((s) => s.key === draft?.box.section);
  const form = draft && (
    <form className="flex flex-col gap-3" onSubmit={(e) => {
      e.preventDefault();
      act(() => saveBox(draft.box, draft.id ? { id: draft.id, seen: draft.seen! } : undefined), "Saved. The bots are using it now.", () => setDraft(null));
    }}>
      <Input autoFocus aria-label={section?.title ?? "Title"} placeholder={section?.title ?? "Title"} maxLength={100} value={draft.box.title} onChange={(e) => set({ title: e.target.value })} />
      <textarea aria-label="What the bot should know or do" placeholder={section?.body ?? "What the bot should know or do"} rows={4} maxLength={2950} className={area}
        value={draft.box.text} onChange={(e) => set({ text: e.target.value })} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-slate-500">Used by
          <select value={draft.box.scope} onChange={(e) => set({ scope: e.target.value })} className="h-10 rounded-lg border border-slate-300 bg-surface px-3 text-sm text-slate-900">
            {scopes().map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
        {(section?.ends || draft.box.until) && (
          <label className="flex flex-col gap-1 text-xs text-slate-500">Last day (optional)
            <Input type="date" value={draft.box.until} onChange={(e) => set({ until: e.target.value })} className="w-44" />
          </label>
        )}
      </div>
      {(draft.box.section === "promotion" || !!draft.box.flyers?.length) && (
        <FlyerPicker urls={draft.box.flyers ?? []} busy={uploading} setBusy={setUploading}
          onChange={(next) => setDraft((d) => d && { ...d, box: { ...d.box, flyers: next(d.box.flyers ?? []) } })} />
      )}
      {notice && !notice.ok && <p role="alert" className="text-sm text-red-600">{notice.text}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || uploading || !draft.box.title.trim() || !draft.box.text.trim()}>{pending ? "Saving…" : "Save"}</Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => { setDraft(null); setNotice(null); }}>Cancel</Button>
      </div>
      <p className="text-xs text-slate-500">You can try this in the <a href="#test-chat" className="font-medium text-brand-600 underline">test chat</a> before you save it.</p>
    </form>
  );

  return (
    <div className="mx-auto grid max-w-6xl items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <div>
          <a href="#test-chat" className="mb-3 inline-flex h-10 items-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-slate-700 lg:hidden">Go to the test chat</a>
          <p className="text-sm text-slate-600">
            What you write here is used by every bot you choose, within about a minute. Prices, medicines and the doctor rota come from the CMS.
          </p>
          <p className="mt-2 flex items-start gap-2 text-sm text-slate-600">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            The bot never diagnoses, chooses or doses medicine, and always sends emergencies to 999 or the nearest clinic. Nothing written here can change that.
          </p>
          {full > 0.8 && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              The bot&apos;s instructions are {Math.min(Math.round(full * 100), 100)}% full. {full > 1 ? "Some of them are being left out. Shorten or delete a few." : "Shorten or delete what you no longer need."}
            </p>
          )}
        </div>
        {notice && (notice.ok || !draft) && (
          <p role={notice.ok ? "status" : "alert"} className={cn("sticky top-0 z-10 rounded-lg border px-3 py-2 text-sm shadow-sm", notice.ok ? "border-slate-300 bg-surface font-medium text-slate-900" : "border-red-200 bg-red-50 text-red-700")}>{notice.text}</p>
        )}

        <section className={card}>
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-800">Name and branches</h2>
            <p className="text-xs text-slate-500">Leave a box empty to keep what the bot was set up with.</p>
          </header>
          <div className="flex flex-col gap-5 p-4">
            <Fact label="Bot's name" value={rows.find((r) => r.title === NAME_TITLE)?.body ?? ""} fallback={BRAND.bot} pending={pending}
              save={(v) => act(() => saveFact("name", null, v), "Saved. The bots are using it now.")} />
            {BRAND.clinics.map((c) => (
              <fieldset key={c.key} className="flex flex-col gap-3">
                <legend className="mb-2 text-sm font-medium text-slate-800">{c.branch}</legend>
                {FACTS.map((f) => (
                  <Fact key={f.key} label={f.label} pending={pending} fallback={c[f.key] ?? ""}
                    value={rows.find((r) => r.title === factTitle(f.key, c.branch))?.body ?? ""}
                    save={(v) => act(() => saveFact(f.key, c.branch, v), "Saved. The bots are using it now.")} />
                ))}
              </fieldset>
            ))}
          </div>
        </section>

        {SECTIONS.map((s) => (
          <section key={s.key} className={card}>
            <header className="flex items-start gap-3 border-b border-slate-100 px-4 py-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-slate-800">{s.label}</h2>
                <p className="text-xs text-slate-500">{s.hint}</p>
              </div>
              <Button size="sm" variant="secondary" disabled={pending} className="min-h-10" onClick={() => open(s.key)} aria-label={`Add to ${s.label}`}><Plus className="h-4 w-4" /> Add</Button>
            </header>
            {draft && !draft.id && draft.box.section === s.key && <div className="border-b border-slate-100 p-4">{form}</div>}
            {listOf(s.key).length ? list(s.key) : <p className="px-4 py-4 text-sm text-slate-500">Nothing yet.</p>}
          </section>
        ))}

        {other.length > 0 && (
          <section className={card}>
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-slate-800">Other rules</h2>
              <p className="text-xs text-slate-500">Written outside this page.</p>
            </header>
            {list("other")}
          </section>
        )}

        <section className={card}>
          <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
            <History className="h-4 w-4 text-slate-500" />
            <h2 className="text-sm font-semibold text-slate-800">History</h2>
          </header>
          {!log.length && <p className="px-4 py-4 text-sm text-slate-500">No changes yet.</p>}
          <ul className="divide-y divide-slate-100">
            {log.map((l) => {
              const now = l.after ?? l.before ?? {};
              const title = isFact(now.title ?? "") ? (now.title === NAME_TITLE ? "Bot's name" : now.title) : now.title;
              const what = l.action === "insert" ? "Added" : l.action === "delete" ? "Deleted"
                : l.before?.active !== l.after?.active ? (l.after?.active ? "Turned on" : "Turned off") : "Changed";
              return (
                <li key={l.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm text-slate-800"><span className="font-medium">{what}</span> {title}</p>
                    <p className="text-xs text-slate-500">{l.changed_by || "Unknown"} · {formatFullTime(l.changed_at)}</p>
                    {l.before?.body && (
                      <details className="mt-1 text-xs text-slate-600">
                        <summary className="cursor-pointer py-1">What it said before</summary>
                        <p className="whitespace-pre-line break-words rounded-lg bg-slate-50 p-2">{withoutFlyers(l.before.body)}{flyersIn(l.before.body).length ? "\n(with a flyer)" : ""}</p>
                      </details>
                    )}
                  </div>
                  {l.before && (
                    <Button size="sm" variant="ghost" disabled={pending} className="min-h-10 shrink-0"
                      onClick={() => { if (confirm(`Put "${title}" back as it was before this change?`)) act(() => putBack(l.id), "Put back as it was."); }}>
                      <Undo2 className="h-4 w-4" /> Put back
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      <BotTestChat draft={draft && draft.box.title.trim() && draft.box.text.trim() ? draft : null} />
    </div>
  );
}

function Fact({ label, value, fallback, pending, save }: { label: string; value: string; fallback: string; pending: boolean; save: (v: string) => void }) {
  const [text, setText] = useState(value);
  const [was, setWas] = useState(value);
  if (was !== value) { setWas(value); setText(value); }   // saved, or put back from the history
  const changed = text.trim() !== value;
  return (
    <form className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3" onSubmit={(e) => { e.preventDefault(); if (changed) save(text); }}>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-row sm:items-center sm:gap-3">
        <span className="sm:w-28 sm:shrink-0">{label}</span>
        <Input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder={fallback || (BRAND.home ? "Built in" : "Not given: the bot asks staff")} />
      </label>
      {changed && <Button type="submit" size="sm" disabled={pending} className="min-h-10 self-start sm:self-auto">Save</Button>}
    </form>
  );
}
