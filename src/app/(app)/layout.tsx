import { redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/data/team";
import { WorkspaceLayout } from "@/components/workspace-layout";
import { AttentionAlerts } from "@/components/notifications/attention-alerts";
import { PushSetup } from "@/components/notifications/push-setup";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await getCurrentProfile();
  // Profile is created by a DB trigger on signup; if missing or signed out, bounce.
  if (!profile) redirect("/login?cms=none");

  return (
    <>
      <WorkspaceLayout profile={profile}>{children}</WorkspaceLayout>
      <AttentionAlerts />
      <PushSetup />
    </>
  );
}
