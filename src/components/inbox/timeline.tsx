"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, CheckCheck, Forward, Lock, Paperclip, X } from "lucide-react";
import { cn, formatFullTime, formatTime } from "@/lib/utils";
import { ForwardDialog } from "@/components/inbox/forward-dialog";
import { useThreadSearch } from "@/components/inbox/thread-search";
import { useThreadRealtime } from "@/components/inbox/use-thread-realtime";
import { Button } from "@/components/ui/button";
import { Highlight } from "@/components/ui/highlight";
import { forwardContent, isFileNote, isWhatsappFile, MAX_FORWARD_MESSAGES } from "@/lib/forward";
import type { Message } from "@/lib/types";
import type { NoteWithAuthor } from "@/lib/data/notes";

type Item =
  | { kind: "message"; at: string; data: Message }
  | { kind: "note"; at: string; data: NoteWithAuthor };

const itemKey = (item: Item) =>
  item.kind === "message" ? `m-${item.data.id}` : `n-${item.data.id}`;

/** Everything in-conversation search looks at for this item. */
const searchableText = (item: Item) =>
  item.kind === "message"
    ? (item.data.body ?? "")
    : `${item.data.body} ${item.data.author?.full_name ?? ""}`;

export function Timeline({
  conversationId,
  messages: serverMessages,
  notes: serverNotes,
  memberNames,
  lineId,
  botLine,
}: {
  conversationId: string;
  messages: Message[];
  notes: NoteWithAuthor[];
  memberNames: Record<string, string>;
  /** the line this chat is on, and whether it is one of the WhatsApp bot lines */
  lineId: string;
  botLine: boolean;
}) {
  // Forwarding, as on WhatsApp: pick messages here, then the chats in the
  // dialog. Null = not picking. Ids belong to the chat they were picked in.
  const [picked, setPicked] = useState<{ chat: string; ids: string[] } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const picking = picked?.chat === conversationId ? picked.ids : null;
  const stopPicking = () => { setPicked(null); setChoosing(false); setHint(null); };
  const toggle = (m: Message) => {
    const c = forwardContent(m, botLine);
    if (typeof c === "string") { setHint(c); return; }
    const now = picking ?? [];
    if (now.includes(m.id)) { setHint(null); setPicked({ chat: conversationId, ids: now.filter((id) => id !== m.id) }); return; }
    if (now.length >= MAX_FORWARD_MESSAGES) { setHint(`Up to ${MAX_FORWARD_MESSAGES} messages at a time.`); return; }
    setHint(null);
    setPicked({ chat: conversationId, ids: [...now, m.id] });
  };
  const bottomRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement | null>());
  const { open, query, activeKey, reportMatches } = useThreadSearch();
  // Anything that arrives while the thread is open is rendered straight from
  // the realtime payload, without waiting for the server round trip.
  const { messages, notes } = useThreadRealtime(
    conversationId,
    serverMessages,
    serverNotes,
  );

  const items = useMemo<Item[]>(
    () =>
      [
        ...messages.map((m) => ({
          kind: "message" as const,
          at: m.created_at,
          data: m,
        })),
        ...notes.map((n) => ({
          kind: "note" as const,
          at: n.created_at,
          data: n,
        })),
      ].sort((a, b) => a.at.localeCompare(b.at)),
    [messages, notes],
  );

  // Matching happens here because this is where the thread's items live; the
  // search bar (in the header) gets the count and navigation from the context.
  const matchKeys = useMemo(
    () =>
      query
        ? items
            .filter((i) => searchableText(i).toLowerCase().includes(query))
            .map(itemKey)
        : [],
    [items, query],
  );

  useEffect(() => {
    reportMatches(matchKeys);
  }, [matchKeys, reportMatches]);

  // Jump to the selected match.
  useEffect(() => {
    if (!activeKey) return;
    itemRefs.current
      .get(activeKey)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [activeKey]);

  // New messages scroll to the bottom — but not while the user is reading a
  // search hit further up the thread.
  useEffect(() => {
    if (open) return;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [items.length, open]);

  if (items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
        No messages yet.
      </div>
    );
  }

  return (
    <>
    <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto bg-slate-50 px-3 py-4 sm:px-6">
      {items.map((item) => {
        const key = itemKey(item);
        return (
          <div
            key={key}
            ref={(el) => {
              itemRefs.current.set(key, el);
            }}
          >
            {item.kind === "message" ? (
              <MessageBubble
                m={item.data}
                query={query}
                active={activeKey === key}
                botLine={botLine}
                picking={picking !== null}
                picked={picking?.includes(item.data.id) ?? false}
                onPick={() => toggle(item.data)}
              />
            ) : (
              <NoteCard
                note={item.data}
                memberNames={memberNames}
                query={query}
                active={activeKey === key}
              />
            )}
          </div>
        );
      })}
      <div ref={bottomRef} />
    </div>
    {(picking || hint) && (
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-t border-slate-200 bg-surface px-3 py-1.5 sm:px-4">
        <button
          type="button"
          onClick={stopPicking}
          aria-label="Stop forwarding"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
        <p role="status" className="min-w-0 flex-1 text-sm text-slate-700">
          {hint ?? (picking?.length ? `${picking.length} selected` : "Tap the messages to forward")}
        </p>
        {picking && (
          <Button size="sm" disabled={!picking.length} onClick={() => setChoosing(true)}>
            <Forward className="h-4 w-4" />
            Forward
          </Button>
        )}
      </div>
    )}
    {choosing && picking && picking.length > 0 && (
      <ForwardDialog
        conversationId={conversationId}
        lineId={lineId}
        botLine={botLine}
        messages={messages.filter((m) => picking.includes(m.id))}
        onClose={() => setChoosing(false)}
        onDone={(said) => { stopPicking(); setHint(said); }}
      />
    )}
    </>
  );
}

function MessageBubble({
  m,
  query,
  active,
  botLine,
  picking,
  picked,
  onPick,
}: {
  m: Message;
  query: string;
  active: boolean;
  botLine: boolean;
  /** messages are being picked to forward: a tap anywhere on the row picks */
  picking: boolean;
  picked: boolean;
  onPick: () => void;
}) {
  const outbound = m.direction === "outbound";
  const fromBot = outbound && m.sent_by_bot;
  const blocked = typeof forwardContent(m, botLine) === "string";
  // a photo or file the CRM only has the words of — say that there was one
  const file = isWhatsappFile(m, botLine) && !isFileNote(m.body);
  return (
    <div
      {...(picking ? {
        role: "checkbox", tabIndex: 0, "aria-checked": picked, "aria-disabled": blocked,
        "aria-label": `Forward: ${(m.body ?? "picture").slice(0, 80)}`,
        onClick: onPick,
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); onPick(); } },
      } : {})}
      className={cn(
        "group flex items-center gap-1.5",
        outbound ? "justify-end" : "justify-start",
        picking && "-mx-2 cursor-pointer select-none rounded-lg px-2 py-0.5",
        picked && "bg-brand-100/60",
        picking && blocked && "opacity-50",
      )}
    >
      {picking && (
        <span
          aria-hidden
          className={cn(
            "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border",
            outbound && "mr-auto",
            picked ? "border-brand-600 bg-brand-600 text-white" : "border-slate-400 bg-surface",
          )}
        >
          {picked && <Check className="h-3.5 w-3.5" />}
        </span>
      )}
      {!picking && !blocked && outbound && <ForwardButton onClick={onPick} />}
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm sm:max-w-[75%]",
          outbound
            ? fromBot
              ? "rounded-br-sm bg-bot text-white"
              : "rounded-br-sm bg-brand-600 text-white"
            : "rounded-bl-sm bg-surface text-slate-800",
          active && "ring-2 ring-amber-400 ring-offset-2 ring-offset-slate-50",
        )}
      >
        {m.media_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={m.media_url}
            alt={m.body ?? "Image"}
            className="mb-1 max-h-64 w-full rounded-lg object-contain"
          />
        )}
        {file && (
          <p className="mb-0.5 flex items-center gap-1 text-xs opacity-80">
            <Paperclip className="h-3 w-3" />
            <span>{FILE_WORD[m.type] ?? "File"} — see it on the clinic&apos;s WhatsApp</span>
          </p>
        )}
        <p className="whitespace-pre-wrap break-words">
          <Highlight text={m.body ?? ""} query={query} active={active} />
        </p>
        <p
          className={cn(
            "mt-1 flex items-center justify-end gap-1 text-right text-[10px]",
            outbound ? "text-white" : "text-slate-400",
          )}
          title={formatFullTime(m.created_at)}
          suppressHydrationWarning
        >
          {fromBot ? "🤖 AI · " : ""}
          {formatTime(m.created_at)}
          {outbound && <Ticks status={m.status} />}
        </p>
      </div>
      {!picking && !blocked && !outbound && <ForwardButton onClick={onPick} />}
    </div>
  );
}

const FILE_WORD: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice note", document: "Document" };

/** Beside each bubble: faint on a touch screen, on hover with a mouse. */
function ForwardButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Forward this message"
      title="Forward"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
    >
      <Forward className="h-4 w-4" />
    </button>
  );
}

/**
 * WhatsApp-style delivery ticks: ✓ sent, ✓✓ delivered, blue ✓✓ read.
 * Failed shows a red alert. Bubbles are colored, so "blue" reads as a bright
 * cyan that pops on both the brand-blue and green (bot) backgrounds.
 */
function Ticks({ status }: { status: string | null }) {
  if (status === "failed") {
    return <AlertCircle className="h-3.5 w-3.5 text-red-300" aria-label="failed" />;
  }
  if (status === "read") {
    return <CheckCheck className="h-3.5 w-3.5 text-cyan-300" aria-label="read" />;
  }
  if (status === "delivered") {
    return <CheckCheck className="h-3.5 w-3.5 opacity-80" aria-label="delivered" />;
  }
  if (status === "sent" || status === "pending") {
    return <Check className="h-3.5 w-3.5 opacity-80" aria-label="sent" />;
  }
  return null;
}

function NoteCard({
  note,
  memberNames,
  query,
  active,
}: {
  note: NoteWithAuthor;
  memberNames: Record<string, string>;
  query: string;
  active: boolean;
}) {
  return (
    <div className="flex justify-center">
      <div
        className={cn(
          "max-w-[85%] rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 shadow-sm",
          active && "ring-2 ring-amber-400 ring-offset-2 ring-offset-slate-50",
        )}
      >
        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-amber-700">
          <Lock className="h-3 w-3" />
          {/* A note painted live from Realtime has no author join yet — the
              team list fills the name in until the next refresh. */}
          Internal note ·{" "}
          {note.author?.full_name ??
            (note.author_id ? memberNames[note.author_id] : null) ??
            "Someone"}
        </div>
        <p className="whitespace-pre-wrap break-words">
          <Highlight text={note.body} query={query} active={active} />
        </p>
        {note.mentions.length > 0 && (
          <p className="mt-1 text-[11px] text-amber-600">
            Notifying:{" "}
            {note.mentions
              .map((id) => memberNames[id] ?? "Unknown")
              .join(", ")}
          </p>
        )}
        <p
          className="mt-1 text-right text-[10px] text-amber-500"
          title={formatFullTime(note.created_at)}
          suppressHydrationWarning
        >
          {formatTime(note.created_at)}
        </p>
      </div>
    </div>
  );
}
