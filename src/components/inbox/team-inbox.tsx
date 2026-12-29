"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AtSign, Banknote, Boxes, Check, Handshake, IdCard, Inbox, Megaphone, Stethoscope } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Avatar } from "@/components/ui/avatar";
import { LineBadge } from "@/components/ui/line-badge";
import { contactName } from "@/lib/contact-phone";
import { cn, formatTime } from "@/lib/utils";
import { idsFor, TEAMS, unseen, viewIds, viewItems, type TeamItem, type TeamKind, type TeamPerson } from "@/lib/team";

/* The Team column (owner, 29 Dec 2026): each department's inbox, and each
   person's own, holding the chats they were tagged in and nobody has marked
   done. Read once, then again only when a tag changes — never on the inbox's
   own refreshes, which run on every message. */

export type TeamView = "all" | "mine" | string;

interface TeamState {
  items: TeamItem[];
  /** the database script has been run */
  ready: boolean;
  me: TeamPerson;
  nameOf: (id: string | null) => string;
  finish: (conversationId: string, ids: string[]) => Promise<void>;
  seen: (conversationId: string) => void;
  reload: () => void;
}
const TeamContext = createContext<TeamState | null>(null);
export const useTeam = () => useContext(TeamContext);

export function TeamProvider({ me, people, children }: { me: TeamPerson; people: TeamPerson[]; children: ReactNode }) {
  const [items, setItems] = useState<TeamItem[]>([]);
  const [ready, setReady] = useState(true);

  const load = useCallback(async () => {
    const { data, error } = await createClient().from("team_items")
      .select("conversation_id, to_id, from_id, body, seen_by, done_at, updated_at, conversation:conversations(contact:contacts(wa_id, name, profile_name, phone_number), whatsapp_number:whatsapp_numbers(display_name))")
      .is("done_at", null).order("updated_at", { ascending: false }).limit(200);
    // 42P01 / PGRST205: no such table yet. Anything else is a bad moment: keep what is on screen.
    if (error) { if (["42P01", "PGRST205"].includes(error.code)) setReady(false); return; }
    setReady(true);
    setItems(data as unknown as TeamItem[]);
  }, []);

  useEffect(() => {
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false, stale = false, read = 0;
    const again = () => { stale = false; read = Date.now(); void load(); };
    const changed = () => {
      if (document.visibilityState === "hidden") { stale = true; return; }
      if (timer) clearTimeout(timer);
      timer = setTimeout(again, 800);
    };
    // back from another app: a phone drops the live connection while it is away
    const onVisible = () => { if (document.visibilityState === "visible" && (stale || Date.now() - read > 60_000)) again(); };
    document.addEventListener("visibilitychange", onVisible);
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (cancelled) return;
      if (session?.access_token) await supabase.realtime.setAuth(session.access_token);
      if (cancelled) return;
      channel = supabase.channel("team-items")
        .on("postgres_changes", { event: "*", schema: "public", table: "team_items" }, changed)
        .subscribe();
      again();
    })();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      if (channel) supabase.removeChannel(channel);
    };
  }, [load]);

  const finish = useCallback(async (conversationId: string, ids: string[]) => {
    const mine = (i: TeamItem) => i.conversation_id === conversationId && ids.includes(i.to_id);
    setItems((all) => all.filter((i) => !mine(i)));
    const { error } = await createClient().from("team_items")
      .update({ done_at: new Date().toISOString(), done_by: me.id })
      .eq("conversation_id", conversationId).in("to_id", ids).is("done_at", null);
    if (error) void load(); // not saved: it comes back
  }, [load, me.id]);

  const seen = useCallback((conversationId: string) => {
    const ids = idsFor(me);
    setItems((all) => all.map((i) => i.conversation_id === conversationId && ids.includes(i.to_id) && !i.seen_by.includes(me.id)
      ? { ...i, seen_by: [...i.seen_by, me.id] } : i));
    void createClient().rpc("team_seen", { p_conversation_id: conversationId, p_me: ids }).then(({ error }) => {
      if (error) console.error("[team] seen:", error.message);
    });
  }, [me]);

  const value = useMemo<TeamState>(() => {
    const names = new Map<string, string>([...TEAMS.map((t) => [t.id, t.label] as const), ...people.map((p) => [p.id, p.name] as const)]);
    return { items, ready, me, nameOf: (id) => (id && names.get(id)) || "Someone", finish, seen, reload: load };
  }, [items, ready, me, people, finish, seen, load]);
  return <TeamContext.Provider value={value}>{children}</TeamContext.Provider>;
}

const ICON: Record<TeamKind, typeof Inbox> = { clinical: Stethoscope, panel: Handshake, hr: IdCard, finance: Banknote, stock: Boxes, marketing: Megaphone };
export const viewLabel = (view: TeamView) =>
  view === "mine" ? "Tagged me" : TEAMS.find((t) => t.id === view)?.label ?? "Inbox";

/** The column on a computer; the same choices as a row that slides, above the list on a phone. */
export function TeamNav({ view, onView, people, row = false }: {
  view: TeamView; onView: (v: TeamView) => void; people: TeamPerson[]; row?: boolean;
}) {
  const team = useTeam();
  if (!team) return null;
  const { items, me } = team;
  const choices = [
    { key: "all", label: "All chats", icon: Inbox, n: 0, fresh: false },
    { key: "mine", label: "Tagged me", icon: AtSign },
    ...TEAMS.map((t) => ({ key: t.id, label: t.label, icon: ICON[t.kind] })),
  ].map((c) => {
    if (c.key === "all") return { ...c, n: 0, fresh: false };
    const ids = viewIds(c.key, me, people);
    const own = c.key === "mine" || me.teams.some((k) => TEAMS.find((t) => t.key === k)?.id === c.key);
    return { ...c, n: viewItems(items, ids).length, fresh: own && unseen(items, ids, me.id) > 0 };
  });
  return (
    <nav aria-label="Team inboxes" className={row
      ? "flex shrink-0 gap-1.5 overflow-x-auto border-b border-slate-200 px-3 py-2 lg:hidden"
      : "flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2"}>
      {choices.map(({ key, label, icon: Icon, n, fresh }) => (
        <button key={key} type="button" onClick={() => onView(key)} aria-pressed={view === key}
          className={cn("flex shrink-0 items-center gap-2 text-sm font-medium transition-colors",
            row ? "h-10 rounded-full border px-3" : "w-full rounded-lg px-2.5 py-2 text-left",
            n > 0 && "font-bold",
            view === key ? "border-brand-200 bg-brand-100 text-primary" : "border-slate-200 text-slate-600 hover:bg-slate-100")}>
          <Icon className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {n > 0 && (
            // glaring on purpose (owner, 29 Dec 2026): red until Done, and beating while it is new to this person
            <span title={fresh ? "New for you" : "Waiting"} className={cn("inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-[#e60012] px-1.5 text-xs font-extrabold text-white shadow-[0_0_0_3px_rgba(230,0,18,0.25)]",
              fresh && "motion-safe:animate-pulse")}>{n > 99 ? "99+" : n}</span>
          )}
        </button>
      ))}
    </nav>
  );
}

/** One inbox's chats: who tagged, what they wrote, and Done. */
export function TeamList({ view, people }: { view: TeamView; people: TeamPerson[] }) {
  const pathname = usePathname();
  const team = useTeam();
  if (!team) return null;
  if (!team.ready) return <Empty title="Not switched on yet" text="An admin runs 2026-12-29_team_inbox.sql once in Supabase → SQL Editor." />;
  const ids = viewIds(view, team.me, people);
  const rows = viewItems(team.items, ids);
  if (!rows.length) return <Empty title="Nothing waiting"
    text={view === "mine" ? "Chats where a colleague tags you, or your team, appear here." : `Write @${viewLabel(view).replace(/\s/g, "")} in a chat's note and it appears here.`} />;
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((i) => {
        const name = i.conversation?.contact ? contactName(i.conversation.contact as Parameters<typeof contactName>[0]) : "Chat";
        const fresh = team.items.some((x) => x.conversation_id === i.conversation_id && idsFor(team.me).includes(x.to_id) && !x.seen_by.includes(team.me.id));
        return (
          <li key={i.conversation_id} className={cn("flex items-start gap-1 pr-2", pathname === `/inbox/${i.conversation_id}` ? "bg-brand-50" : "hover:bg-slate-50")}>
            <Link href={`/inbox/${i.conversation_id}`} className="flex min-w-0 flex-1 gap-3 py-3 pl-4">
              <Avatar name={name} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <p className={cn("truncate text-sm text-slate-900", fresh ? "font-bold" : "font-medium")}>{name}</p>
                  <span className="shrink-0 text-xs text-slate-400" suppressHydrationWarning>{formatTime(i.updated_at)}</span>
                </div>
                <p className={cn("line-clamp-2 break-words text-sm", fresh ? "font-semibold text-slate-800" : "text-slate-500")}>
                  <span className="text-amber-700">{team.nameOf(i.from_id)}: </span>{i.body}
                </p>
                <div className="mt-1"><LineBadge displayName={i.conversation?.whatsapp_number?.display_name} /></div>
              </div>
            </Link>
            <DoneButton onClick={() => team.finish(i.conversation_id, ids)} label={`Done with ${name}`} className="mt-2" />
          </li>
        );
      })}
    </ul>
  );
}

/** Above an open chat's reply box: whose inbox it is waiting in. Opening the chat counts as seeing it. */
export function TeamBar({ conversationId }: { conversationId: string }) {
  const team = useTeam();
  const here = team?.items.filter((i) => i.conversation_id === conversationId) ?? [];
  const isNew = !!team && here.some((i) => idsFor(team.me).includes(i.to_id) && !i.seen_by.includes(team.me.id));
  const seen = team?.seen;
  useEffect(() => { if (isNew) seen?.(conversationId); }, [isNew, seen, conversationId]);
  if (!team || !here.length) return null;
  return (
    <ul className="max-h-28 shrink-0 divide-y divide-amber-100 overflow-y-auto border-t border-amber-200 bg-amber-50 px-3 text-xs text-amber-900">
      {here.map((i) => (
        <li key={i.to_id} className="flex items-center gap-2 py-1">
          <AtSign className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <p className="min-w-0 flex-1 truncate">
            Waiting for <b>{i.to_id === team.me.id ? "you" : team.nameOf(i.to_id)}</b> · tagged by {i.from_id === team.me.id ? "you" : team.nameOf(i.from_id)}
          </p>
          <DoneButton onClick={() => team.finish(conversationId, [i.to_id])} label={`Done for ${team.nameOf(i.to_id)}`} />
        </li>
      ))}
    </ul>
  );
}

function DoneButton({ onClick, label, className }: { onClick: () => void; label: string; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className={cn("inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-surface px-2 text-xs font-medium text-slate-600 hover:bg-slate-100", className)}>
      <Check className="h-3.5 w-3.5" /> Done
    </button>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="px-6 py-10 text-center">
      <p className="text-sm font-medium text-slate-600">{title}</p>
      <p className="mt-1 text-xs text-slate-400">{text}</p>
    </div>
  );
}
