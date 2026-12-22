// Which commit this deployment runs. scripts/ship.mjs waits for its own commit
// here before it calls a change live, and rolls back if it never arrives.
// Public on purpose (left out of the proxy matcher): a commit id, whose CRM it
// is, and whether its settings fit together (lib/brand-check.ts) — nothing else.
import { BRAND } from "@/lib/brand";
import { brandProblem } from "@/lib/brand-check";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { sha: process.env.VERCEL_GIT_COMMIT_SHA ?? null, clinic: BRAND.code || null, botReady: !brandProblem() },
    { headers: { "cache-control": "no-store" } },
  );
}
