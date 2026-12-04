import type { SupabaseClient } from "@supabase/supabase-js";

export interface AuthUser {
  id: string;
  email: string | null;
}

/**
 * Local JWT verification via Supabase getClaims() (ES256 JWKS, cached).
 *
 * Avoids hitting Supabase Auth over the network on every Server Component
 * render, realtime refresh, and routine Server Action — cutting thousands of
 * Auth + gateway log entries per day on the Supabase free plan while still
 * cryptographically verifying the session JWT (same trust model as proxy.ts).
 *
 * Reserve auth.getUser() for admin-only mutations, login/logout, and cron auth.
 */
export async function getAuthUser(
  supabase: SupabaseClient,
): Promise<AuthUser | null> {
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  const sub = String(data.claims.sub);
  const email =
    typeof data.claims.email === "string" ? data.claims.email : null;
  return { id: sub, email };
}
