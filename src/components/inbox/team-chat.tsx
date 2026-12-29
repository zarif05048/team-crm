"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ChevronLeft, MessagesSquare, SendHorizontal } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { sendTeamMessage } from "@/app/(app)/inbox/team-chat-actions";
import { useTeam } from "@/components/inbox/team-inbox";
import { BOD, EVERYONE, roomOf, TEAMS, type TeamMessage } from "@/lib/team";
import { cn } from "@/lib/utils";

const PAGE = 50;
const roomOfBod = TEAMS.find((t) => t.key === BOD)?.id;
const zone = { timeZone: "Asia/Kuala_Lumpur" } as const;
const dayFmt = new Intl.DateTimeFormat("en-GB", { ...zone, weekday: "short", day: "numeric", month: "short" });
const timeFmt = new Intl.DateTimeFormat("en-US", { ...zone, hour: "2-digit", minute: "2-digit" });

/** One team's chat, or everyone's, in the place a patient's chat opens. The
 *  newest messages are read when it opens; after that each one arrives live. */
export function TeamChat({ room }: { room: string }) {
  const team = useTeam();
  const [old, setOld] = useState<TeamMessage[] | null>(null);
  const [more, setMore] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  const show = useCallback(({ rows, failed }: Page) => {
    setOld((o) => join(rows, o ?? []));
    if (!failed) setMore(rows.length === PAGE);
    setError(failed ? "The messages could not be loaded." : "");
  }, []);
  // again after the phone was away: messages may have passed while it was
  const again = team?.chat.reads ?? 0;
  useEffect(() => {
    let gone = false;
    void readPage(room).then((page) => { if (!gone) show(page); });
    return () => { gone = true; };
  }, [room, again, show]);

  const messages = join(old ?? [], (team?.chat.arrived ?? []).filter((m) => m.room === room));
  const last = messages.at(-1)?.id;
  useLayoutEffect(() => { if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [last]);

  // read while it is open and on screen
  const markRead = team?.chat.markRead;
  useEffect(() => {
    if (!last || !markRead) return;
    const look = () => { if (document.visibilityState === "visible") markRead(room); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [last, room, markRead]);

  if (!team) return null;
  const { label } = roomOf(room)!;

  const send = () => {
    const body = text.trim();
    if (!body || pending) return;
    setError("");
    start(async () => {
      const r = await sendTeamMessage(room, body).catch(() => ({ error: "Not sent. Check the internet and try again." }));
      if ("error" in r) { setError(r.error); return; }
      atEnd.current = true;
      team.chat.add(r.message);
      setText("");
    });
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 bg-surface px-2.5 sm:gap-3 sm:px-4">
        <Link href="/inbox" aria-label="Back to inbox" className="-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden">
          <ChevronLeft className="h-5 w-5" />
        </Link>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-primary"><MessagesSquare className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-slate-900">{label} chat</p>
          <p className="truncate text-xs text-slate-400">{room === EVERYONE ? "All staff can read this" : room === roomOfBod ? "Only BOD can read this" : "Only this team and BOD can read this"}</p>
        </div>
      </header>

      <div ref={box} onScroll={(e) => { const b = e.currentTarget; atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }}
        className="flex-1 overflow-y-auto bg-slate-50 px-3 py-4 sm:px-4">
        {more && (
          <button type="button" onClick={() => { atEnd.current = false; void readPage(room, messages[0]?.created_at).then(show); }}
            className="mx-auto mb-3 block h-9 rounded-full border border-slate-200 bg-surface px-4 text-xs font-medium text-slate-600 hover:bg-slate-100">
            Earlier messages
          </button>
        )}
        {!team.chat.ready ? <p className="py-10 text-center text-sm text-slate-500">Not switched on yet. An admin runs 2026-12-29_team_chat.sql once in Supabase → SQL Editor.</p>
          : old && !messages.length && !error && <p className="py-10 text-center text-sm text-slate-500">No messages yet. {room === EVERYONE ? "Every staff member with the CRM sees what you write here." : `Write to ${label} here. For a patient, tag them in that patient's note instead.`}</p>}
        <ul className="mx-auto max-w-3xl">
          {messages.map((m, i) => {
            const prev = messages[i - 1], day = dayFmt.format(new Date(m.created_at));
            const newDay = !prev || dayFmt.format(new Date(prev.created_at)) !== day;
            const mine = m.author_id === team.me.id;
            const named = !mine && (newDay || prev.author_id !== m.author_id);
            return (
              <li key={m.id}>
                {newDay && <p className="my-3 text-center text-[11px] font-medium text-slate-400">{day}</p>}
                <div className={cn("flex", mine ? "justify-end" : "justify-start", named || newDay ? "mt-2" : "mt-1")}>
                  <div className={cn("max-w-[85%] rounded-2xl px-3 py-2 text-sm sm:max-w-[70%]",
                    mine ? "bg-brand-600 text-white" : "border border-slate-200 bg-surface text-slate-800")}>
                    {named && <p className="mb-0.5 text-xs font-semibold text-primary">{team.nameOf(m.author_id)}</p>}
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    <p className={cn("mt-0.5 text-right text-[10px]", mine ? "text-white/70" : "text-slate-400")}>{timeFmt.format(new Date(m.created_at))}</p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="shrink-0 border-t border-slate-200 bg-surface p-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
        {error && <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>}
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={2000} disabled={!team.chat.ready}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            placeholder="Message…" aria-label={`Message ${label}`}
            className="field-sizing-content max-h-32 min-h-10 min-w-0 flex-1 resize-none rounded-xl border border-slate-300 bg-surface px-3 py-2 text-base text-slate-800 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm" />
          <button type="button" onClick={send} disabled={pending || !text.trim()} aria-label="Send"
            className="flex h-10 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white disabled:opacity-50">
            <SendHorizontal className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

interface Page { rows: TeamMessage[]; failed: boolean }
async function readPage(room: string, before?: string): Promise<Page> {
  let q = createClient().from("team_messages").select("id, room, author_id, body, created_at").eq("room", room);
  if (before) q = q.lt("created_at", before);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(PAGE);
  // no such table yet: the page says so itself (chat.ready)
  return { rows: ((data ?? []) as TeamMessage[]).reverse(), failed: !!error && !["42P01", "PGRST205"].includes(error.code) };
}
/** Two lists as one, oldest first, each message once. */
function join(a: TeamMessage[], b: TeamMessage[]): TeamMessage[] {
  return [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) => x.created_at.localeCompare(y.created_at));
}
