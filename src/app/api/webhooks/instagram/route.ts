// Instagram webhooks (comments + DMs) share the exact same Meta signature
// verification and handler as /api/webhooks/facebook, so either callback URL
// works in the Meta App Dashboard.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export { GET, POST } from "../facebook/route";
