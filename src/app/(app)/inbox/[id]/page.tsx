import { BRAND, clinicIn } from "@/lib/brand";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { LineBadge } from "@/components/ui/line-badge";
import { MarkRead } from "@/components/inbox/mark-read";
import { Timeline } from "@/components/inbox/timeline";
import { Composer } from "@/components/inbox/composer";
import { ThreadToolbar } from "@/components/inbox/thread-toolbar";
import {
  ThreadSearchBar,
  ThreadSearchProvider,
  ThreadSearchToggle,
} from "@/components/inbox/thread-search";
import { TagBar } from "@/components/inbox/tag-bar";
import {
  getConversation,
  getMessages,
  THREAD_SEARCH_MESSAGE_LIMIT,
} from "@/lib/data/conversations";
import { getNotes } from "@/lib/data/notes";
import { asPerson, getCurrentProfile, getTeamMembers } from "@/lib/data/team";
import { mayEnter, roomOf, TEAMS } from "@/lib/team";
import { TeamChat } from "@/components/inbox/team-chat";
import { TeamBar } from "@/components/inbox/team-inbox";
import { getCannedReplies } from "@/lib/data/canned";
import { getWhatsappNumbers } from "@/lib/data/numbers";
import { isWindowOpen } from "@/lib/types";
import { contactName, contactPhone } from "@/lib/contact-phone";
import { isWeb } from "@/lib/webchat";
import { SOCIAL, socialLineOf, socialWindowOpen, windowClosedNote } from "@/lib/social/lines";
import { ThemeToggle } from "@/components/theme-controls";

export default async function ThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const [{ id }, { q }] = await Promise.all([params, searchParams]);
  if (roomOf(id)) { // a team's own chat, not a patient's
    const me = await getCurrentProfile();
    if (!me || !mayEnter(id, asPerson(me))) redirect("/inbox");
    return <TeamChat key={id} room={id} />;
  }
  // Opened from a message hit in the inbox search: the match can be much older
  // than the usual 300-message window, so load deeper for this one render.
  const searchQuery = (q ?? "").slice(0, 100);
  const [conversation, messages, notes, members, cannedReplies, allNumbers] =
    await Promise.all([
      getConversation(id),
      getMessages(
        id,
        searchQuery ? THREAD_SEARCH_MESSAGE_LIMIT : undefined,
      ),
      getNotes(id),
      getTeamMembers(),
      getCannedReplies(),
      getWhatsappNumbers(),
    ]);
  if (!conversation) notFound();

  // Google web chat: the visitor has no WhatsApp, so the reply stays on this
  // thread (no line picker) and there is no 24h window (lib/webchat.ts).
  const webChat = isWeb(conversation.whatsapp_number.phone_number_id);

  // Facebook Messenger / TikTok (lib/social): the reply stays on this thread
  // too, inside that provider's own window (24 h / 48 h) — no template reopens it.
  const social = socialLineOf(conversation.whatsapp_number.phone_number_id);

  // Lines staff can send from: the clinic bot lines (Dungun / Paka / Marketing).
  const sendableLines = webChat || social ? [] : allNumbers
    .filter((n) => n.phone_number_id.startsWith("unofficial:") && n.is_active !== false)
    .map((n) => ({ id: n.id, display_name: n.display_name }));

  const name = contactName(conversation.contact);
  // Bridged threads (unofficial marketing number, delivered by the sender
  // program) have no Meta 24h-window rule — always open for free-text replies.
  const bridged = webChat || (conversation.whatsapp_number.phone_number_id?.startsWith("unofficial:") ?? false);
  // a comment can always be answered publicly — the 7 days are for the private message
  const comments = social?.provider === "fbcomments" || social?.provider === "igcomments";
  // a Google review can be answered any time
  const review = social?.provider === "greviews";
  const windowOpen = bridged || comments || review || (social
    ? socialWindowOpen(social.provider, conversation.last_inbound_at)
    : isWindowOpen(conversation.last_inbound_at));
  const windowHours = social ? SOCIAL[social.provider].windowHours : 24;
  const memberNames = Object.fromEntries([
    ...TEAMS.map((t) => [t.id, t.label]),
    ...members.map((m) => [m.id, m.full_name ?? m.email ?? "Unknown"]),
  ]);

  return (
    <ThreadSearchProvider key={conversation.id} initialQuery={searchQuery}>
      <div className="flex min-w-0 flex-1 flex-col">
        <MarkRead
          conversationId={conversation.id}
          lastMessageAt={messages.length ? messages[messages.length - 1].created_at : null}
          unreadCount={conversation.unread_count}
        />
        {/* Thread header */}
        <header className="flex min-h-14 shrink-0 items-center gap-1.5 border-b border-slate-200 bg-surface px-2.5 py-1.5 sm:h-14 sm:gap-3 sm:px-4 sm:py-0">
          <Link
            href="/inbox"
            className="-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 active:bg-slate-200/70 lg:hidden"
            aria-label="Back to inbox"
          >
            <ChevronLeft className="h-5 w-5" />
          </Link>
          <Avatar name={name} className="h-8 w-8 sm:h-9 sm:w-9" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <p className="truncate text-sm font-semibold text-slate-900">{name}</p>
              <LineBadge displayName={conversation.whatsapp_number.display_name} />
            </div>
            <p className="truncate text-xs text-slate-400">
              {webChat && !conversation.contact.phone_number ? "No phone provided — reply in web chat"
                : social && !conversation.contact.phone_number ? `${SOCIAL[social.provider].app} — no phone given`
                  : contactPhone(conversation.contact)}
              <span className="hidden sm:inline"> · via {conversation.whatsapp_number.display_name}</span>
            </p>
          </div>
          <ThreadSearchToggle />
          <ThemeToggle className="lg:hidden" />
          <span
            className={
              windowOpen
                ? bridged
                  ? "hidden shrink-0 whitespace-nowrap rounded-full bg-brand-50 px-2 py-1 text-xs font-medium text-primary sm:inline-flex"
                  : "shrink-0 whitespace-nowrap rounded-full bg-brand-50 px-2 py-1 text-xs font-medium text-primary"
                : "shrink-0 whitespace-nowrap rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700"
            }
          >
            {bridged ? "Always open" : comments ? "Post comment" : review ? "Google review — public reply" : windowOpen ? `${windowHours}h window open` : "Window closed"}
          </span>
        </header>

        <ThreadSearchBar />

        <ThreadToolbar
          conversationId={conversation.id}
          assignedTo={conversation.assigned_to}
          status={conversation.status}
          stage={conversation.stage}
          botEnabled={conversation.bot_enabled ?? true}
          isStaffChat={conversation.tags.some((t) =>
            ["staff", "with staff"].includes(t.name.toLowerCase()),
          )}
          members={members}
          patientName={name}
          defaultBranch={(clinicIn(conversation.whatsapp_number.display_name) ?? BRAND.clinics[0])?.branch.toUpperCase() ?? ""}
        />

        <TagBar
          conversationId={conversation.id}
          tags={conversation.tags}
          fallbackText={[
            ...notes.map((n) => n.body),
            ...messages.filter((m) => m.direction === "inbound").map((m) => m.body ?? ""),
          ].join("\n")}
        />

        <Timeline
          conversationId={conversation.id}
          messages={messages}
          notes={notes}
          memberNames={memberNames}
          lineId={conversation.whatsapp_number.id}
          botLine={conversation.whatsapp_number.phone_number_id?.startsWith("unofficial:") ?? false}
        />

        <TeamBar conversationId={conversation.id} />

        <Composer
          conversationId={conversation.id}
          windowOpen={windowOpen}
          members={members}
          cannedReplies={cannedReplies}
          currentNumberId={conversation.whatsapp_number.id}
          sendableLines={sendableLines}
          closedNote={social ? windowClosedNote(social.provider) : undefined}
          commentThread={comments}
          commentDmLabel={social?.provider === "igcomments" ? "Instagram DM" : "Messenger"}
        />
      </div>
    </ThreadSearchProvider>
  );
}
