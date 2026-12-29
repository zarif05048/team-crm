"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Check, ChevronLeft, MessagesSquare, MoreVertical, Pencil, SendHorizontal, Trash2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { sendTeamMessage } from "@/app/(app)/inbox/team-chat-actions";
import { useTeam } from "@/components/inbox/team-inbox";
import { BOD, EVERYONE, joinMessages, roomOf, TEAMS, type TeamMessage } from "@/lib/team";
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
  const [menu, setMenu] = useState<{ id: string; sure?: boolean } | null>(null); // one's own message, pressed; `sure`: asked to delete it
  const [editing, setEditing] = useState<TeamMessage | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  const show = useCallback(({ rows, failed }: Page) => {
    setOld((o) => joinMessages(rows, o ?? []));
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

  const messages = joinMessages(old ?? [], (team?.chat.arrived ?? []).filter((m) => m.room === room));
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

  const stopEditing = () => { setEditing(null); setText(""); };
  /** New words for one's own message, or null to delete it (2026-12-29_team_edit.sql). */
  const change = (id: string, body: string | null) => {
    setError("");
    start(async () => {
      const { data, error: e } = await createClient().rpc("change_team_message", { p_id: id, p_body: body });
      if (e || !data?.[0]) { setError(`Not ${body === null ? "deleted" : "changed"}. Check the internet and try again.`); return; }
      team.chat.add(data[0] as TeamMessage);
      setMenu(null);
      if (editing?.id === id) stopEditing();
    });
  };

  const send = () => {
    const body = text.trim();
    if (!body || pending) return;
    if (editing) { if (body === editing.body) stopEditing(); else change(editing.id, body); return; }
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
                <div className={cn("flex items-center gap-1", mine ? "justify-end" : "justify-start", named || newDay ? "mt-2" : "mt-1")}>
                  {mine && !m.deleted_at && m.edited_at !== undefined && (menu?.id === m.id ? (
                    <div className="flex shrink-0 items-center gap-1">
                      {menu.sure ? <>
                        <Act onClick={() => change(m.id, null)} disabled={pending} danger><Trash2 className="h-3.5 w-3.5" /> Delete for all</Act>
                        <Act onClick={() => setMenu(null)}>Keep</Act>
                      </> : <>
                        <Act onClick={() => { setEditing(m); setText(m.body); setMenu(null); input.current?.focus(); }}><Pencil className="h-3.5 w-3.5" /> Edit</Act>
                        <Act onClick={() => setMenu({ id: m.id, sure: true })}><Trash2 className="h-3.5 w-3.5" /> Delete</Act>
                        <button type="button" onClick={() => setMenu(null)} aria-label="Close" className="flex h-9 w-7 items-center justify-center text-slate-400"><X className="h-4 w-4" /></button>
                      </>}
                    </div>
                  ) : (
                    <button type="button" onClick={() => setMenu({ id: m.id })} aria-label="Edit or delete this message" title="Edit or delete"
                      className="flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/60 hover:text-slate-600">
                      <MoreVertical className="h-4 w-4" />
                    </button>
                  ))}
                  <div className={cn("min-w-0 max-w-[85%] rounded-2xl px-3 py-2 text-sm sm:max-w-[70%]", editing?.id === m.id && "ring-2 ring-amber-400",
                    m.deleted_at ? "border border-dashed border-slate-300 text-slate-400" : mine ? "bg-brand-600 text-white" : "border border-slate-200 bg-surface text-slate-800")}>
                    {named && <p className="mb-0.5 text-xs font-semibold text-primary">{team.nameOf(m.author_id)}</p>}
                    <p className={cn("whitespace-pre-wrap break-words", m.deleted_at && "italic")}>{m.deleted_at ? "Message deleted" : m.body}</p>
                    <p className={cn("mt-0.5 text-right text-[10px]", mine && !m.deleted_at ? "text-white/70" : "text-slate-400")}>{m.edited_at && !m.deleted_at ? "edited · " : ""}{timeFmt.format(new Date(m.created_at))}</p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="shrink-0 border-t border-slate-200 bg-surface p-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
        {error && <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>}
        {editing && (
          <p className="mx-auto mb-2 flex max-w-3xl items-center gap-2 rounded-lg bg-amber-50 pl-3 text-xs text-amber-900">
            <Pencil className="h-3.5 w-3.5 shrink-0" /> <span className="min-w-0 flex-1 truncate">Editing: {editing.body}</span>
            <button type="button" onClick={stopEditing} className="h-9 shrink-0 px-3 font-semibold">Cancel</button>
          </p>
        )}
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea ref={input} value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={2000} disabled={!team.chat.ready}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } else if (e.key === "Escape" && editing) stopEditing(); }}
            placeholder="Message…" aria-label={`Message ${label}`}
            className="field-sizing-content max-h-32 min-h-10 min-w-0 flex-1 resize-none rounded-xl border border-slate-300 bg-surface px-3 py-2 text-base text-slate-800 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm" />
          <button type="button" onClick={send} disabled={pending || !text.trim()} aria-label={editing ? "Save the change" : "Send"}
            className="flex h-10 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white disabled:opacity-50">
            {editing ? <Check className="h-4 w-4" /> : <SendHorizontal className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}

function Act({ danger, ...p }: React.ComponentProps<"button"> & { danger?: boolean }) {
  return <button type="button" {...p} className={cn("inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium disabled:opacity-60",
    danger ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 bg-surface text-slate-600 hover:bg-slate-100")} />;
}

interface Page { rows: TeamMessage[]; failed: boolean }
async function readPage(room: string, before?: string): Promise<Page> {
  let q = createClient().from("team_messages").select("*").eq("room", room);
  if (before) q = q.lt("created_at", before);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(PAGE);
  // no such table yet: the page says so itself (chat.ready)
  return { rows: ((data ?? []) as TeamMessage[]).reverse(), failed: !!error && !["42P01", "PGRST205"].includes(error.code) };
}
