// The clinic's own app at each company: Meta (Facebook pages and Instagram),
// Google (reviews) and TikTok. The keys come from the server's settings when
// they are there (Klinik Hijraa's), otherwise from what an admin saved in
// Settings → Channels (table channel_apps, the secret sealed). A key never
// goes to the browser.
//
// A clinic with no app of its own can connect Facebook, Instagram and Google
// through the shared connection service (./service): "from" then says so, and
// there is no id or secret here.
import { createAdminClient } from "@/lib/supabase/admin";
import { BRAND } from "../brand";
import { seal, unseal } from "./seal";
import { service } from "./service";

export type AppKind = "meta" | "google" | "tiktok";
export const APP_KINDS: AppKind[] = ["meta", "google", "tiktok"];
export interface AppKeys { id: string; secret: string; configId: string; from: "server" | "crm" | "service" }

/* Klinik Hijraa has two Meta apps (owner, 12 Nov 2026): "Team CRM" carries the
   WhatsApp line, and "Hijraa Pages Inbox" the Facebook pages — a separate app,
   so Meta's App Review of the page permissions never touches the WhatsApp
   line. The pages use the second once its secret, FB_APP_SECRET, is on the
   server. App and configuration ids are identifiers, not secrets. */
const HOME = {
  whatsapp: { id: "1013631327812903", config: "2210627403187183" },
  pages: { id: "1495824135726475", config: "4841726776106155" },
};
/** The app the WhatsApp line runs on; "" when there is none. */
export const whatsappAppId = () => process.env.META_APP_ID || (BRAND.home ? HOME.whatsapp.id : "");

/** The keys in the server's settings; null unless they are complete. */
export function serverKeys(kind: AppKind): AppKeys | null {
  const e = process.env;
  const [id, secret, configId] =
    kind === "google" ? [e.GOOGLE_BP_CLIENT_ID, e.GOOGLE_BP_CLIENT_SECRET, ""]
    : kind === "tiktok" ? [e.TIKTOK_APP_ID, e.TIKTOK_APP_SECRET, ""]
    : e.FB_APP_SECRET ? [e.FB_APP_ID || (BRAND.home ? HOME.pages.id : ""), e.FB_APP_SECRET, e.FB_APP_LOGIN_CONFIG_ID || (BRAND.home ? HOME.pages.config : "")]
    : [whatsappAppId(), e.META_APP_SECRET, e.FB_LOGIN_CONFIG_ID || (BRAND.home ? HOME.whatsapp.config : "")];
  return id && secret && (kind !== "meta" || configId) ? { id, secret, configId: configId ?? "", from: "server" } : null;
}

interface Row { provider: AppKind; app_id: string; secret: string; config_id: string | null }
const cache = new Map<AppKind, { at: number; keys: AppKeys | null }>();
const KEEP_MS = 60_000, KEEP_NONE_MS = 15_000;

/** The keys to use, or null when this clinic has not set the app up. `fresh`:
 *  read them now — for a person connecting, who may have saved them just now. */
export async function appKeys(kind: AppKind, fresh = false): Promise<AppKeys | null> {
  const own = serverKeys(kind);
  if (own) return own;
  const hit = cache.get(kind), shared: AppKeys | null = kind !== "tiktok" && service() ? { id: "", secret: "", configId: "", from: "service" } : null;
  if (!fresh && hit && Date.now() - hit.at < (hit.keys ? KEEP_MS : KEEP_NONE_MS)) return hit.keys;
  const { data, error } = await createAdminClient().from("channel_apps").select("provider, app_id, secret, config_id").eq("provider", kind).maybeSingle();
  if (error) { console.error("[social] channel_apps:", error.message); return hit?.keys ?? shared; }
  const row = data as Row | null;
  const keys: AppKeys | null = row ? { id: row.app_id, secret: unseal(row.secret), configId: row.config_id ?? "", from: "crm" } : shared;
  cache.set(kind, { at: Date.now(), keys });
  return keys;
}

const NAMES: Record<AppKind, string> = { meta: "Facebook", google: "Google", tiktok: "TikTok" };
/** The keys, or an error an admin can act on. */
export async function needKeys(kind: AppKind, fresh = false): Promise<AppKeys> {
  const k = await appKeys(kind, fresh);
  if (!k) throw new Error(`${NAMES[kind]} is not set up yet. Open Settings → Channels and follow the setup steps.`);
  return k;
}

/** What the Settings screen shows: is it set up, where, and the app's id — never a secret. */
export interface AppStatus { ready: boolean; from: AppKeys["from"] | null; id: string }
export async function appStatuses(): Promise<Record<AppKind, AppStatus>> {
  const out = {} as Record<AppKind, AppStatus>;
  await Promise.all(APP_KINDS.map(async (kind) => {
    const k = await appKeys(kind, true).catch(() => null);
    out[kind] = { ready: !!k, from: k?.from ?? null, id: k?.id ?? "" };
  }));
  return out;
}

export async function saveKeys(kind: AppKind, k: { id: string; secret: string; configId: string }, by: string): Promise<void> {
  const { error } = await createAdminClient().from("channel_apps").upsert({
    provider: kind, app_id: k.id, secret: seal(k.secret), config_id: k.configId || null, updated_by: by, updated_at: new Date().toISOString(),
  }, { onConflict: "provider" });
  cache.delete(kind);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}
export async function removeKeys(kind: AppKind): Promise<void> {
  const { error } = await createAdminClient().from("channel_apps").delete().eq("provider", kind);
  cache.delete(kind);
  if (error) throw new Error(error.message);
}

const GRAPH = "https://graph.facebook.com";
/** Ask the company whether the keys are right. Null when they are, or when it
 *  could not be checked (TikTok has no such question: the sign-in tells). */
export async function checkKeys(kind: AppKind, k: { id: string; secret: string }, redirectUri: string): Promise<string | null> {
  const signal = AbortSignal.timeout(15_000);
  try {
    if (kind === "meta") {
      const r = await fetch(`${GRAPH}/${process.env.WHATSAPP_API_VERSION || "v21.0"}/${encodeURIComponent(k.id)}?fields=id`, { headers: { Authorization: `Bearer ${k.id}|${k.secret}` }, signal });
      if (r.ok || r.status >= 500) return null;
      return "Facebook did not accept that App ID and App secret together. Copy both again from App settings → Basic.";
    }
    if (kind === "google") {
      // a made-up code: Google says "invalid_client" for wrong keys, and "invalid_grant" for right ones
      const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", signal, body: new URLSearchParams({ code: "check", client_id: k.id, client_secret: k.secret, redirect_uri: redirectUri, grant_type: "authorization_code" }) });
      const e = ((await r.json().catch(() => ({}))) as { error?: string }).error;
      if (e === "invalid_client" || e === "unauthorized_client") return "Google did not accept that Client ID and Client secret together. Copy both again from the OAuth client.";
      if (e === "redirect_uri_mismatch") return "Google knows this client, but the return address is missing from it. Add it under Authorised redirect URIs, then save here again.";
    }
  } catch (e) { console.warn("[social] keys not checked:", (e as Error).message); }
  return null;
}
