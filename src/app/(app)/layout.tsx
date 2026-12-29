import { redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/data/team";
import { idsFor } from "@/lib/team";
import { portalSid } from "@/lib/cms-account";
import { brandProblem } from "@/lib/brand-check";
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

  const problem = brandProblem();

  return (
    <>
      {problem && (
        <p role="alert" className="bg-amber-100 px-4 py-2 text-center text-xs font-semibold text-amber-900">
          The bot is switched off: this CRM&apos;s setup is not finished. {problem}.
        </p>
      )}
      <WorkspaceLayout profile={profile}>{children}</WorkspaceLayout>
      <AttentionAlerts ids={idsFor({ id: profile.id, teams: profile.teams })} />
      {!portalSid(profile.email) && <PushSetup />}
    </>
  );
}
