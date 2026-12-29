"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Check, Search, SendHorizontal, X } from "lucide-react";
import { forwardMessages } from "@/app/(app)/inbox/[id]/actions";
import { searchChats } from "@/app/(app)/inbox/actions";
import { useInboxChats } from "@/components/inbox/inbox-chats";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { LineBadge } from "@/components/ui/line-badge";
import { contactName, contactPhone } from "@/lib/contact-phone";
import {
  forwardContent,
  forwardPreview,
  MAX_FORWARD_CHATS,
  takesForwards,
  type ForwardContent,
} from "@/lib/forward";
import { phoneCandidates } from "@/lib/search";
import { cn } from "@/lib/utils";
import type { ConversationListRow } from "@/lib/data/conversations";
import type { Message } from "@/lib/types";

const RECENT = 40;

/** "Forward to…" — recent chats first, anyone else by name or phone number. */
export function ForwardDialog({
  conversationId,
  lineId,
  botLine,
  messages,
  onClose,
  onDone,
}: {
  conversationId: string;
  lineId: string;
  botLine: boolean;
  messages: Message[];
  onClose: () => void;
  /** everything went: close, and say so in the chat */
  onDone: (said: string) => void;
}) {
  const recent = useInboxChats();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; rows: ConversationListRow[] }>({ query: "", rows: [] });
  const [chosen, setChosen] = useState<ConversationListRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ name: string; why: string }[] | null>(null);
  const [went, setWent] = useState(0);
  const [pending, start] = useTransition();
  const searchRef = useRef<HTMLInputElement>(null);

  const contents = useMemo(
    () => messages.map((m) => forwardContent(m, botLine)).filter((c): c is ForwardContent => typeof c !== "string"),
    [messages, botLine],
  );
  const lineBound = contents.some((c) => c.kind === "original");
  const q = query.trim().toLowerCase();

  // Chats older than the inbox's newest 200, asked for once typing settles.
  useEffect(() => {
    if (q.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const rows = await searchChats(q).catch(() => []);
      if (!cancelled) setFound({ query: q, rows });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [q]);

  useEffect(() => {
    // on a phone the keyboard would cover the recent chats
    if (window.matchMedia("(hover: hover)").matches) searchRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows = useMemo(() => {
    const phones = q ? phoneCandidates(q) : [];
    const here = recent.filter((c) => !q
      || [c.contact.name, c.contact.profile_name].some((n) => n?.toLowerCase().includes(q))
      || phones.some((p) => (c.contact.phone_number ?? "").includes(p)));
    const seen = new Set(here.map((c) => c.id));
    const older = q.length >= 2 && found.query === q ? found.rows.filter((c) => !seen.has(c.id)) : [];
    return [...here, ...older]
      .filter((c) => c.id !== conversationId && takesForwards(c.contact.wa_id) && (!lineBound || c.whatsapp_number_id === lineId))
      .slice(0, q ? 60 : RECENT);
  }, [recent, found, q, conversationId, lineBound, lineId]);
  const searching = q.length >= 2 && found.query !== q;

  const toggle = (c: ConversationListRow) => {
    setError(null);
    if (chosen.some((x) => x.id === c.id)) setChosen(chosen.filter((x) => x.id !== c.id));
    else if (chosen.length >= MAX_FORWARD_CHATS) setError(`Up to ${MAX_FORWARD_CHATS} chats at a time, as on WhatsApp.`);
    else setChosen([...chosen, c]);
  };

  const send = () => {
    setError(null);
    start(async () => {
      try {
        const res = await forwardMessages(conversationId, messages.map((m) => m.id), chosen.map((c) => c.id));
        if (!res.chats) { setError(res.error ?? "Not sent."); return; }
        const nameOf = (id: string) => contactName(chosen.find((c) => c.id === id)!.contact);
        const bad = res.chats.filter((c) => c.error);
        const good = res.chats.filter((c) => !c.error);
        if (!bad.length) { onDone(`Forwarded to ${good.map((c) => nameOf(c.id)).join(", ")}`); return; }
        setWent(good.length);
        setFailed(bad.map((c) => ({
          name: nameOf(c.id),
          why: c.sent ? `${c.sent} of ${messages.length} sent, then: ${c.error}` : c.error!,
        })));
      } catch {
        setError("No answer from the server. Open the chats to see what was sent before trying again.");
      }
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Forward to"
        className="flex h-[88dvh] w-full max-w-md flex-col rounded-t-2xl bg-surface shadow-xl sm:h-[min(40rem,90dvh)] sm:rounded-2xl"
      >
        <div className="flex items-center gap-2 px-4 pb-2 pt-3">
          <p className="flex-1 text-sm font-semibold text-slate-900">
            {failed ? "Not everything was sent" : "Forward to"}
          </p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {failed ? (
          <>
            <div className="flex-1 overflow-y-auto px-4 text-sm">
              {went > 0 && <p className="mb-3 text-slate-600">Sent to {went} other chat{went > 1 ? "s" : ""}.</p>}
              <ul className="space-y-2">
                {failed.map((f, i) => (
                  <li key={i} className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
                    <span className="font-medium">{f.name}</span>
                    <br />
                    {f.why}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex justify-end px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
              <Button onClick={() => onDone(went ? `Forwarded to ${went} chat${went > 1 ? "s" : ""}` : "Nothing was forwarded")}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <div className="relative mx-4 mb-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name or phone number…"
                aria-label="Search chats"
                className="h-10 w-full rounded-lg border border-slate-300 bg-surface pl-8 pr-3 text-base text-slate-800 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm"
              />
            </div>
            {lineBound && (
              <p className="px-4 pb-2 text-xs text-slate-500">
                Photos and files patients send stay on the WhatsApp line they came to, so only that line&apos;s chats are shown.
              </p>
            )}

            <ul className="flex-1 overflow-y-auto border-y border-slate-200">
              {rows.map((c) => {
                const on = chosen.some((x) => x.id === c.id);
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      disabled={pending}
                      onClick={() => toggle(c)}
                      className={cn("flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-slate-50", on && "bg-brand-50")}
                    >
                      <Avatar name={contactName(c.contact)} className="h-9 w-9" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">{contactName(c.contact)}</span>
                        <span className="flex items-center gap-1.5">
                          <LineBadge displayName={c.whatsapp_number?.display_name} />
                          {c.contact.phone_number && <span className="truncate text-xs text-slate-500">{contactPhone(c.contact)}</span>}
                        </span>
                      </span>
                      <span
                        aria-hidden
                        className={cn(
                          "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border",
                          on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-400",
                        )}
                      >
                        {on && <Check className="h-3.5 w-3.5" />}
                      </span>
                    </button>
                  </li>
                );
              })}
              {!rows.length && (
                <li className="px-4 py-8 text-center text-sm text-slate-500">
                  {searching ? "Searching…" : "No chat with that name or number."}
                </li>
              )}
            </ul>

            <div className="px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
              <div className="max-h-24 space-y-1 overflow-y-auto rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">
                {contents.map((c, i) => (
                  <p key={i} className="line-clamp-2 break-words">{forwardPreview(c)}</p>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-slate-500">
                Sent as the clinic&apos;s own message, without who wrote it. Check it has no IC, result or other private detail.
              </p>
              {error && <p role="alert" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{error}</p>}
              <div className="mt-2 flex items-center gap-3">
                <p className="min-w-0 flex-1 truncate text-sm text-slate-700">
                  {chosen.map((c) => contactName(c.contact)).join(", ")}
                </p>
                <Button disabled={!chosen.length || pending} onClick={send}>
                  <SendHorizontal className="h-4 w-4" />
                  {pending ? "Sending…" : chosen.length > 1 ? `Send to ${chosen.length}` : "Send"}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
