"use client";

import { useRef, useState, useTransition, useMemo } from "react";
import { useRouter } from "next/navigation";
import { AtSign, Send, Lock, MessageSquare, StickyNote, User, Users, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LineBadge } from "@/components/ui/line-badge";
import { cn } from "@/lib/utils";
import { useTeam } from "@/components/inbox/team-inbox";
import { idsFor, taggables, tagsIn, typingTag, type Taggable, type TeamKey } from "@/lib/team";
import type { CannedReply } from "@/lib/types";
import {
  sendReply,
  sendTemplateReply,
  addNote,
} from "@/app/(app)/inbox/[id]/actions";

interface Member {
  id: string;
  full_name: string | null;
  email: string | null;
  teams?: TeamKey[];
}

interface SendableLine {
  id: string;
  display_name: string;
}

type Mode = "reply" | "note";

export function Composer({
  conversationId,
  windowOpen,
  members,
  cannedReplies,
  currentNumberId,
  sendableLines = [],
  closedNote,
  commentThread = false,
  commentDmLabel = "Messenger",
}: {
  conversationId: string;
  windowOpen: boolean;
  members: Member[];
  cannedReplies: CannedReply[];
  currentNumberId?: string;
  sendableLines?: SendableLine[];
  /** Facebook / Instagram / TikTok: what to say when the reply window has closed — there
   *  is no template to reopen those, so no template button either. */
  closedNote?: string;
  /** a Facebook or Instagram post-comment thread: choose a private message or a public reply */
  commentThread?: boolean;
  /** label for the private-reply option on comment threads ("Messenger" or "Instagram DM") */
  commentDmLabel?: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("reply");
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const [mentions, setMentions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [told, setTold] = useState<string | null>(null); // who a tag reached on shift
  const [showCanned, setShowCanned] = useState(false);
  const [pending, start] = useTransition();
  // Which line to send from. Default = this thread's own line when it is one of
  // the bot lines; otherwise the first available bot line.
  const defaultLine =
    currentNumberId && sendableLines.some((l) => l.id === currentNumberId)
      ? currentNumberId
      : (sendableLines[0]?.id ?? "");
  const [fromLine, setFromLine] = useState(defaultLine);
  // comment threads: Facebook allows ONE private message per comment; a public reply any time.
  // Public is the default (owner, 12 Nov 2026: "make by default to reply under comment section").
  const [publicReply, setPublicReply] = useState(true);
  const showLinePicker = sendableLines.length > 1;

  const insertCanned = (body: string) => {
    setText((t) => (t.trim() ? `${t} ${body}` : body));
    setShowCanned(false);
  };

  // Detect a trailing "@query" to drive the mention autocomplete (note mode).
  const everyone = useMemo(
    () => taggables(members.map((m) => ({ id: m.id, name: m.full_name || m.email || "", teams: m.teams ?? [] }))),
    [members],
  );
  const mentionQuery = mode === "note" ? typingTag(text) : null;
  const mentionMatches = mentionQuery === null ? []
    : everyone.filter((t) => t.token.toLowerCase().includes(mentionQuery)).slice(0, 12);
  // who this note will reach, as the server will read it
  const tagged = mode === "note" ? tagsIn(text, everyone, mentions) : [];
  // tagging nobody, it goes back to whoever tagged this person here (add_team_note)
  const team = useTeam();
  const mine = team ? idsFor(team.me) : [];
  const askers = [...new Set((team?.items ?? [])
    .filter((i) => i.conversation_id === conversationId && mine.includes(i.to_id) && i.from_id && i.from_id !== team?.me.id)
    .map((i) => team?.nameOf(i.from_id)))];

  const pickMention = (t: Taggable) => {
    setText((s) => s.replace(/@[\p{L}\p{N}]*$/u, `@${t.token} `));
    setMentions((ms) => (ms.includes(t.id) ? ms : [...ms, t.id]));
    input.current?.focus();
  };
  const openTags = () => {
    setText((s) => (typingTag(s) !== null ? s : `${s}${s && !/\s$/.test(s) ? " " : ""}@`));
    input.current?.focus();
  };

  const submit = () => {
    const body = text.trim();
    if (!body || pending) return;
    setError(null);
    setTold(null);
    start(async () => {
      const res =
        mode === "reply"
          ? await sendReply(conversationId, body, fromLine || undefined, commentThread ? publicReply : undefined)
          : await addNote(conversationId, body, mentions);
      if (res.ok) {
        setText("");
        setMentions([]);
        if (mode === "note") team?.reload();
        if ("told" in res) setTold(res.told ?? null);
        // Sent from a DIFFERENT line -> that reply lives in that line's own
        // thread; jump there so staff see it in context.
        if ("conversationId" in res && res.conversationId && res.conversationId !== conversationId) {
          router.push(`/inbox/${res.conversationId}`);
        }
      } else {
        setError(res.error ?? "Failed.");
      }
    });
  };

  const sendReengagement = () => {
    if (pending) return;
    setError(null);
    start(async () => {
      const res = await sendTemplateReply(conversationId, "hello_world");
      if (!res.ok) setError(res.error ?? "Failed to send template.");
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      // the first suggestion, unless its whole name is already typed
      if (mentionMatches.length && !mentionMatches.some((t) => t.token.toLowerCase() === mentionQuery)) pickMention(mentionMatches[0]);
      else submit();
    }
  };

  const isNote = mode === "note";

  return (
    <footer className="shrink-0 border-t border-slate-200 bg-surface px-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:p-3">
      {/* Compact top bar: mode tabs + quick replies + line picker on one wrapping row */}
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <TabButton
          active={mode === "reply"}
          onClick={() => setMode("reply")}
          icon={<MessageSquare className="h-3.5 w-3.5" />}
          label="Reply"
          tone="emerald"
        />
        <TabButton
          active={mode === "note"}
          onClick={() => setMode("note")}
          icon={<StickyNote className="h-3.5 w-3.5" />}
          label="Note"
          tone="amber"
        />
        {!isNote && windowOpen && cannedReplies.length > 0 && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowCanned((s) => !s)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              <Zap className="h-3.5 w-3.5" /> Quick
            </button>
            {showCanned && (
              <ul className="absolute bottom-full left-0 z-20 mb-1 max-h-64 w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-lg border border-slate-200 bg-surface shadow-lg">
                {cannedReplies.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => insertCanned(r.body)}
                      className="block w-full border-b border-slate-50 px-3 py-2 text-left hover:bg-slate-50"
                    >
                      <span className="text-sm font-medium text-slate-700">
                        {r.title}
                      </span>
                      <span className="block truncate text-xs text-slate-400">
                        {r.body}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {!isNote && windowOpen && showLinePicker && (
          <div className="ml-auto flex items-center gap-1.5">
            <span className="hidden text-[11px] font-medium text-slate-400 sm:inline">
              Send from
            </span>
            <select
              aria-label="Send from line"
              value={fromLine}
              onChange={(e) => setFromLine(e.target.value)}
              className="h-8 max-w-[165px] rounded-lg border border-slate-300 bg-surface px-2 text-base font-medium text-slate-700 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:max-w-none sm:text-xs"
            >
              {sendableLines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.display_name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {!isNote && windowOpen && showLinePicker && fromLine !== currentNumberId && (
        <div className="mb-1.5 flex items-center gap-1 text-[11px] text-amber-600">
          <LineBadge displayName={sendableLines.find((l) => l.id === fromLine)?.display_name} />
          opens a new chat on that line
        </div>
      )}

      {told && <p role="status" className="mb-2 rounded-lg bg-slate-100 px-3 py-1.5 text-xs text-slate-600">{told}</p>}
      {error && (
        <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">
          {error}
        </p>
      )}

      {/* Comment threads: how this reply goes out */}
      {commentThread && mode === "reply" && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-500">Reply as:</span>
          {([[true, "Public reply under the comment"], [false, `Private message (${commentDmLabel})`]] as const).map(([pub, label]) => (
            <button key={label} type="button" onClick={() => setPublicReply(pub)}
              className={publicReply === pub
                ? "rounded-full bg-brand-600 px-2.5 py-1 font-semibold text-white"
                : "rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-200"}>
              {label}
            </button>
          ))}
          <span className="basis-full text-[11px] text-slate-400">
            {publicReply
              ? "Everyone who reads the post sees this — no prices for one person's case, nothing about their health."
              : "One private message per comment, within 7 days. The page also posts a short public note that a message was sent."}
          </span>
        </div>
      )}

      {/* Reply mode, window closed → template path */}
      {mode === "reply" && !windowOpen && closedNote ? (
        <div className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
          <div className="flex items-center gap-2 font-medium">
            <Lock className="h-4 w-4" />
            Reply window closed
          </div>
          <p className="text-xs text-amber-700">{closedNote}</p>
        </div>
      ) : mode === "reply" && !windowOpen ? (
        <div className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
          <div className="flex items-center gap-2 font-medium">
            <Lock className="h-4 w-4" />
            24-hour reply window closed
          </div>
          <p className="text-xs text-amber-700">
            WhatsApp only allows free messages within 24h of the customer&apos;s
            last message. Send an approved template to re-open the chat — or
            switch to an Internal note for your team.
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={sendReengagement}
            disabled={pending}
            className="self-start"
          >
            {pending ? "Sending…" : "Send re-engagement template"}
          </Button>
        </div>
      ) : (
        <div className="relative">
          {/* Mention autocomplete */}
          {mentionMatches.length > 0 && (
            <ul className="absolute bottom-full z-20 mb-1 max-h-64 w-64 max-w-full overflow-y-auto rounded-lg border border-slate-200 bg-surface shadow-lg">
              {mentionMatches.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => pickMention(t)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100"
                  >
                    {t.team ? <Users className="h-4 w-4 shrink-0 text-amber-600" /> : <User className="h-4 w-4 shrink-0 text-slate-400" />}
                    <span className="min-w-0 flex-1 truncate">{t.name}</span>
                    {t.team && <span className="text-xs text-slate-400">Team</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}



          <div className="flex items-end gap-2">
            {isNote && (
              <button type="button" onClick={openTags} aria-label="Tag a team or a colleague" title="Tag a team or a colleague"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-300 text-amber-700 hover:bg-amber-50">
                <AtSign className="h-4 w-4" />
              </button>
            )}
            <textarea
              ref={input}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder={
                isNote
                  ? "Internal note… @ to tag"
                  : "Type a reply…"
              }
              className={cn(
                "max-h-32 min-h-[42px] flex-1 resize-none rounded-xl border px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 sm:min-h-[40px] sm:text-sm",
                isNote
                  ? "border-amber-300 bg-amber-50/40 focus:border-amber-500 focus:ring-amber-500/30"
                  : "border-slate-300 focus:border-brand-500 focus:ring-brand-500/30",
              )}
            />
            <Button
              onClick={submit}
              disabled={pending || !text.trim()}
              variant={isNote ? "secondary" : "primary"}
              className={cn(
                "h-10",
                isNote && "border-amber-400 bg-amber-100 text-amber-800 hover:bg-amber-200",
              )}
            >
              {isNote ? <StickyNote className="h-4 w-4" /> : <Send className="h-4 w-4" />}
              {pending ? "…" : isNote ? "Add note" : "Send"}
            </Button>
          </div>
          {isNote && (
            <p className="mt-1 text-[11px] text-amber-600">
              {tagged.length > 0
                ? `Goes to the inbox of ${tagged.map((id) => everyone.find((t) => t.id === id)?.name).join(", ")}.`
                : askers.length > 0 ? `Goes back to ${askers.join(", ")}. The customer never sees it.`
                : "🔒 Internal — your team sees this, the customer never does."}
            </p>
          )}
        </div>
      )}
    </footer>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  tone,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  tone: "emerald" | "amber";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
        active
          ? tone === "emerald"
            ? "bg-brand-100 text-primary"
            : "bg-amber-100 text-amber-700"
          : "text-slate-500 hover:bg-slate-100",
      )}
    >
      {icon}
      {label}
    </button>
  );
}
