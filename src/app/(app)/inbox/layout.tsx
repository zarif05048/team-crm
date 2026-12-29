import { getConversations } from "@/lib/data/conversations";
import { redirect } from "next/navigation";
import { asPerson, getCurrentProfile, getTeamPeople } from "@/lib/data/team";
import { InboxShell } from "@/components/inbox/inbox-shell";
import { RealtimeRefresh } from "@/components/inbox/realtime-refresh";

export default async function InboxLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [conversations, profile, people] = await Promise.all([getConversations(), getCurrentProfile(), getTeamPeople()]);
  if (!profile) redirect("/login?cms=none");
  return (
    <>
      <RealtimeRefresh />
      <InboxShell conversations={conversations} me={asPerson(profile)} people={people}>{children}</InboxShell>
    </>
  );
}
