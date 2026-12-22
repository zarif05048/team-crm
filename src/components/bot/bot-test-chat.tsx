"use client";

import { useEffect, useRef, useState } from "react";
import { RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { testBot, type TestTurn } from "@/app/(app)/bot/actions";
import type { Draft } from "@/components/bot/bot-manager";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/** Ask the bot as a patient would, with the box being written already in it. */
export function BotTestChat({ draft }: { draft: Draft | null }) {
  const [clinic, setClinic] = useState(BRAND.clinics[0]?.key ?? "");
  const [turns, setTurns] = useState<(TestTurn & { did?: string[]; pictures?: string[] })[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const talk = useRef(0);   // a reply to a chat that was cleared is dropped

  useEffect(() => { if (turns.length || busy) end.current?.scrollIntoView({ block: "nearest" }); }, [turns, busy]);
  const clear = () => { talk.current++; setTurns([]); setBusy(false); setError(""); };

  const ask = async () => {
    const said = text.trim();
    if (!said || busy) return;
    const mine = talk.current, next = [...turns, { from: "patient" as const, text: said }];
    setTurns(next); setText(""); setError(""); setBusy(true);
    const r = await testBot(clinic, next.map(({ from, text: t }) => ({ from, text: t })), draft ? { box: draft.box, id: draft.id } : undefined)
      .catch(() => ({ ok: false as const, error: "The bot took too long or the connection dropped. Try again." }));
    if (mine !== talk.current) return;
    setBusy(false);
    if (r.ok) setTurns([...next, { from: "bot", text: r.reply ?? "", did: r.did, pictures: r.pictures }]);
    else { setError(r.error); setTurns(turns); setText(said); }
  };

  return (
    <section id="test-chat" className="flex flex-col rounded-xl border border-slate-200 bg-surface lg:sticky lg:top-0 lg:max-h-[calc(100dvh-7rem)]">
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="flex-1 text-sm font-semibold text-slate-800">Test chat</h2>
        {BRAND.clinics.length > 1 && (
          <select aria-label="Branch" value={clinic} onChange={(e) => { setClinic(e.target.value); clear(); }} className="h-10 rounded-lg border border-slate-300 bg-surface px-2 text-sm text-slate-900">
            {BRAND.clinics.map((c) => <option key={c.key} value={c.key}>{c.branch}</option>)}
          </select>
        )}
        <button type="button" onClick={clear} aria-label="Start again" title="Start again" className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100">
          <RotateCcw className="h-4 w-4" />
        </button>
      </header>
      <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">
        {draft ? <strong className="font-semibold text-slate-700">Trying the box you are writing, before it is saved. </strong> : null}
        Nothing is sent or booked and staff are not alerted. This is the website chat&apos;s bot. The WhatsApp bots read the same rules but may word things differently.
      </p>
      <div className="flex min-h-48 flex-1 flex-col gap-2 overflow-y-auto p-4" aria-live="polite">
        {!turns.length && !busy && <p className="m-auto text-center text-sm text-slate-500">Ask something a patient would ask.</p>}
        {turns.map((t, i) => (
          <div key={i} className={cn("flex max-w-[88%] flex-col gap-1", t.from === "patient" ? "self-end" : "self-start")}>
            {t.pictures?.map((u) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={u} src={u} alt="Flyer the bot would send" className="max-h-64 w-auto self-start rounded-2xl border border-slate-200" />
            ))}
            {t.text ? (
              <p className={cn("whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm", t.from === "patient" ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-900")}>{t.text}</p>
            ) : <p className="text-sm text-slate-500">The bot sends no message here.</p>}
            {t.did?.map((d) => <p key={d} className="break-words text-xs text-slate-500">{d}</p>)}
          </div>
        ))}
        {busy && <p className="self-start text-sm text-slate-500">Writing a reply…</p>}
        <div ref={end} />
      </div>
      {error && <p role="alert" className="px-4 pb-2 text-sm text-red-600">{error}</p>}
      <form className="flex gap-2 border-t border-slate-100 p-3" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <Input aria-label="Your question" placeholder="Type as a patient…" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" aria-label="Send" disabled={busy || !text.trim()} className="w-11 shrink-0 px-0"><Send className="h-4 w-4" /></Button>
      </form>
    </section>
  );
}
