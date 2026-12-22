import { ShieldAlert } from "lucide-react";
import { getCurrentProfile } from "@/lib/data/team";
import { createAdminClient } from "@/lib/supabase/admin";
import { BotManager } from "@/components/bot/bot-manager";
import { realChanges, type BotLog, type BotRow } from "@/lib/bot-page";

// the test chat waits for the AI
export const maxDuration = 60;

export default async function BotPage() {
  const profile = await getCurrentProfile();
  if (profile?.role !== "admin") {
    return (
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
          <ShieldAlert className="h-7 w-7" />
        </div>
        <p className="font-medium text-slate-700">Admins only</p>
        <p className="mt-1 max-w-xs text-sm text-slate-500">Only an admin can change what the bot says.</p>
      </div>
    );
  }

  const db = createAdminClient();
  const [rules, log] = await Promise.all([
    db.from("bot_rules").select("id, kind, scope, title, body, priority, active, updated_by, updated_at").order("priority").order("id"),
    db.from("bot_rules_log").select("id, rule_id, action, before, after, changed_by, changed_at").order("id", { ascending: false }).limit(60),
  ]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center border-b border-slate-200 bg-surface px-4 sm:px-6">
        <h1 className="text-base font-semibold text-slate-900">Bot</h1>
      </header>
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {rules.error ? (
          <p role="alert" className="mx-auto max-w-3xl rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            The bot&apos;s rules could not be read. Reload the page. If it stays like this, the rules table is missing from the database.
          </p>
        ) : (
          <BotManager rows={(rules.data ?? []) as BotRow[]} log={realChanges((log.data ?? []) as BotLog[]).slice(0, 30)} />
        )}
      </div>
    </div>
  );
}
