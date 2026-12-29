"use client";

import { useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ConversationList } from "@/components/inbox/conversation-list";
import { MessageResults } from "@/components/inbox/message-results";
import { InboxChatsProvider } from "@/components/inbox/inbox-chats";
import { useInboxSearch } from "@/components/inbox/use-inbox-search";
import { lineLabel } from "@/components/ui/line-badge";
import { ResizableSplit } from "@/components/resizable-split";
import { TeamList, TeamNav, TeamProvider, viewLabel, type TeamView } from "@/components/inbox/team-inbox";
import { INBOX_MIN, TEAM_MIN, THREAD_MIN, RESIZE_HANDLE_WIDTH } from "@/lib/panel-size";
import { NotifyBar } from "@/components/notifications/notify-bar";
import { EVERYONE, roomOf, type TeamPerson } from "@/lib/team";
import { BRAND } from "@/lib/brand";
import type { ConversationListRow } from "@/lib/data/conversations";

/* The owner's six choices, in this order (13 Nov 2026). A choice gathers every
   line it names: "Facebook Dungun" is the page's Messenger AND its post
   comments. Each is matched on the line's badge label (line-badge.tsx). */
const GROUPS = [
  { key: "wa", label: "WhatsApp", lines: ["WhatsApp"] },
  { key: "gr", label: "Google Review", lines: ["Review"] },
  { key: "fb", label: "Facebook", lines: ["Facebook", "FB Comment"] },
  { key: "ig", label: "Instagram", lines: ["Instagram", "IG Comment"] },
].flatMap((g) => BRAND.clinics.map((c) => ({
  key: `${g.key}-${c.key}`, label: `${g.label} ${c.branch}`, match: (l: string) => g.lines.some((n) => l === `${n} · ${c.branch}`),
})));
const groupOf = (label: string) => GROUPS.find((g) => g.match(label))?.key ?? null;

/**
 * Responsive master/detail shell.
 * - Desktop (>=lg): list and thread side by side.
 * - Narrow screens: show the list on /inbox, or the open thread on /inbox/[id].
 *
 * A line filter bar lets staff view one WhatsApp line at a time (Marketing /
 * Dungun / Paka / Official) or all together. Filtering is client-side over the
 * already-loaded list, so switching lines is instant and survives the inbox's
 * realtime refreshes (this component stays mounted).
 *
 * The search box above it works the same way for the loaded chats, and falls
 * back to a debounced server search for anyone older than the newest 200 (see
 * useInboxSearch). The line filter applies to both sets.
 */
export function InboxShell({
  conversations,
  me,
  people,
  children,
}: {
  conversations: ConversationListRow[];
  me: TeamPerson;
  people: TeamPerson[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const threadOpen = pathname !== "/inbox" && pathname.startsWith("/inbox/");

  // the ordinary inbox, or whose tagged chats the list shows (team-inbox.tsx)
  const [chosen, setChosen] = useState<TeamView>("all");
  // An open team chat decides what is lit and listed beside it, however it was
  // opened (a pop-up too). Everyone's has no list, so it takes the whole width.
  const router = useRouter();
  const room = roomOf(pathname.slice("/inbox/".length));
  const everyone = room?.id === EVERYONE;
  const view = room && !everyone ? room.id : chosen;
  const lit = everyone ? EVERYONE : view;
  const setView = (v: TeamView) => {
    setChosen(v === EVERYONE ? "all" : v);
    if (v === EVERYONE) router.push(`/inbox/${EVERYONE}`);
    else if (room) router.push("/inbox"); // leave that chat, or it would stand beside another list
  };

  // "all", one of the six choices ("g:wa-dungun"…), or another line's whatsapp_number.id.
  const [line, setLine] = useState<string>("all");

  // Distinct lines present in the current list, with per-line counts.
  const lines = useMemo(() => {
    const m = new Map<string, { id: string; label: string; count: number }>();
    for (const c of conversations) {
      const id = c.whatsapp_number?.id;
      if (!id) continue;
      const found = m.get(id);
      if (found) found.count++;
      else m.set(id, { id, label: lineLabel(c.whatsapp_number?.display_name), count: 1 });
    }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [conversations]);
  // the six choices with their counts, and the lines none of them covers
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of lines) { const g = groupOf(l.label); if (g) counts.set(g, (counts.get(g) ?? 0) + l.count); }
    return counts;
  }, [lines]);
  const otherLines = lines.filter((l) => !groupOf(l.label));
  const lineIdsOf = (value: string): Set<string> | null => {
    if (value === "all") return null;
    if (value.startsWith("g:")) return new Set(lines.filter((l) => groupOf(l.label) === value.slice(2)).map((l) => l.id));
    return new Set([value]);
  };

  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const { loaded, older, messages, searching } = useInboxSearch(
    conversations,
    query,
  );

  // A line that has gone from the list falls back to "all"; a choice stays (it may show 0).
  const activeLine =
    line === "all" || line.startsWith("g:") || lines.some((l) => l.id === line) ? line : "all";
  const activeIds = lineIdsOf(activeLine);
  const onLine = (rows: ConversationListRow[]) =>
    activeIds === null
      ? rows
      : rows.filter((c) => !!c.whatsapp_number?.id && activeIds.has(c.whatsapp_number.id));

  const filtered = onLine(loaded);
  const olderResults = onLine(older);
  const messageHits =
    activeIds === null
      ? messages
      : messages.filter((m) => !!m.whatsapp_number_id && activeIds.has(m.whatsapp_number_id));
  const searchQuery = query.trim().toLowerCase();
  const noResults =
    searchQuery.length > 0 &&
    filtered.length === 0 &&
    olderResults.length === 0 &&
    messageHits.length === 0 &&
    !searching;

  return (
    <TeamProvider me={me} people={people}>
    <ResizableSplit id="team" label="Resize team and inbox" defaultWidth={216}
      minWidth={TEAM_MIN} maxWidth={280} minRemaining={INBOX_MIN + RESIZE_HANDLE_WIDTH + THREAD_MIN}
      className="w-full"
      leftClassName="hidden flex-col border-r border-slate-200 bg-surface lg:flex"
      left={<>
        <header className="flex h-14 shrink-0 items-center border-b border-slate-200 px-4">
          <h2 className="text-base font-semibold text-slate-900">Team</h2>
        </header>
        <TeamNav view={lit} onView={setView} people={people} />
      </>}>
    <ResizableSplit id="inbox" label="Resize inbox and conversation" defaultWidth={384} alone={everyone}
      minWidth={INBOX_MIN} maxWidth={720} minRemaining={THREAD_MIN}
      className="w-full"
      leftClassName={cn("w-full flex-col border-r border-slate-200 bg-surface", threadOpen ? "hidden lg:flex" : "flex")}
      rightClassName={threadOpen ? "flex" : "hidden lg:flex"}
      left={<>
        <header className="flex h-14 items-center justify-between border-b border-slate-200 px-4">
          <h1 className="text-base font-semibold text-slate-900">{viewLabel(view)}</h1>
          {view === "all" && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">
            {filtered.length + olderResults.length}
          </span>}
        </header>
        {!me.portal && <NotifyBar />}
        <TeamNav view={lit} onView={setView} people={people} row />

        {view !== "all" ? (
          <div className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
            <TeamList view={view} people={people} />
          </div>
        ) : <>
        <div className="border-b border-slate-200 px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              // Not type="search": WebKit adds its own clear button, which
              // would sit next to ours.
              type="text"
              placeholder="Search name or phone number…"
              aria-label="Search conversations"
              className="h-9 w-full rounded-lg border border-slate-300 bg-surface pl-8 pr-8 text-base text-slate-800 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {lines.length > 0 && (
          <div className="border-b border-slate-200 px-3 py-2">
            <select
              value={activeLine}
              onChange={(e) => setLine(e.target.value)}
              aria-label="Filter by channel"
              className="w-full rounded-md border border-slate-300 bg-surface px-2.5 py-1.5 text-base font-medium text-slate-700 shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 sm:text-sm"
            >
              <option value="all">All messages ({conversations.length})</option>
              {GROUPS.map((g, i) => (
                <option key={g.key} value={`g:${g.key}`}>
                  {i + 1}. {g.label} ({groupCounts.get(g.key) ?? 0})
                </option>
              ))}
              {otherLines.length > 0 && (
                <optgroup label="Other lines">
                  {otherLines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label} ({l.count})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        )}

        <div className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
          <ConversationList conversations={filtered} query={searchQuery} />

          {/* Chats older than the newest 200 the inbox holds, found on the
              server. Labelled so it's clear why they appear below the rest. */}
          {olderResults.length > 0 && (
            <>
              <p className="border-y border-slate-100 bg-slate-50 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Older chats
              </p>
              <ConversationList
                conversations={olderResults}
                query={searchQuery}
              />
            </>
          )}

          <MessageResults hits={messageHits} query={searchQuery} />

          {searching && (
            <p className="px-4 py-3 text-xs text-slate-400">
              Searching older chats and messages…
            </p>
          )}

          {noResults && (
            <div className="px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-600">No results</p>
              <p className="mt-1 text-xs text-slate-400">
                Searched names, phone numbers and message text. Try a shorter
                word, or part of the number.
              </p>
            </div>
          )}
        </div>
        </>}
      </>}>
      <InboxChatsProvider value={conversations}>{children}</InboxChatsProvider>
    </ResizableSplit>
    </ResizableSplit>
    </TeamProvider>
  );
}
