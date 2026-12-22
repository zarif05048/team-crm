// The shared connection service (22 Dec 2026): a clinic signs in at
// Facebook, Google or TikTok and presses Allow, with no app of its own to make. The service holds
// the apps' secrets; this CRM holds two settings, CONNECT_URL and CONNECT_KEY
// ("<this clinic's code>.<key>"), and every request either way is signed with
// that key. Without them nothing here is used — Klinik Hijraa's own apps are
// on its server, and those always come first (./apps).
import crypto from "node:crypto";
import { BRAND } from "../brand";

export type Company = "meta" | "google" | "tiktok";

/** The service, or null. A key made for another clinic is not used: its messages would come here. */
export function service(): { url: string; key: string } | null {
  const url = (process.env.CONNECT_URL ?? "").trim().replace(/\/+$/, ""), key = (process.env.CONNECT_KEY ?? "").trim();
  if (!url || !key) return null;
  if (!/^https:\/\/[^/\s]+$/.test(url) && process.env.NODE_ENV === "production") { console.error("[connect] CONNECT_URL is not an https address"); return null; }
  if (key.split(".")[0] !== BRAND.code) { console.error("[connect] CONNECT_KEY belongs to another clinic"); return null; }
  return { url, key };
}
const need = () => { const s = service(); if (!s) throw new Error("The connection service is not set on this CRM."); return s; };
const mac = (key: string, text: string) => crypto.createHmac("sha256", key).update(text).digest("base64url");
const now = () => Math.floor(Date.now() / 1000);

/** Where Connect goes: the service, with a ticket only this CRM can make. */
export function serviceSignIn(company: Company, state: string): string {
  const s = need();
  const ticket = Buffer.from(JSON.stringify({ c: BRAND.code, p: company, s: state, exp: now() + 300 })).toString("base64url");
  return `${s.url}/start?ticket=${ticket}.${mac(s.key, ticket)}`;
}

/** `reconnect`: the clinic's sign-in at the company has ended. */
export class ServiceError extends Error {
  constructor(message: string, readonly status: number, readonly reconnect: boolean) { super(message); }
}
export async function askService<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const s = need(), raw = JSON.stringify(body), at = String(now());
  const r = await fetch(s.url + path, {
    method: "POST", body: raw, signal: AbortSignal.timeout(40_000),
    headers: { "Content-Type": "application/json", "x-connect-clinic": BRAND.code, "x-connect-time": at, "x-connect-signature": mac(s.key, `${at}.${path}.${raw}`) },
  });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string; ended?: boolean };
  if (!r.ok) throw new ServiceError(d.error || `The connection service did not answer (HTTP ${r.status}).`, r.status, !!d.ended);
  return d;
}

/** Did the service send this, just now, for this clinic? */
export function sentByService(path: string, raw: string, headers: Headers): boolean {
  const s = service(), at = headers.get("x-connect-time") ?? "";
  if (!s || !/^\d{10}$/.test(at) || Math.abs(now() - Number(at)) > 300) return false;
  const a = Buffer.from(mac(s.key, `${at}.${path}.${raw}`)), b = Buffer.from(headers.get("x-connect-signature") ?? "");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* A Google profile connected through the service has no key here: Google's
   rules want the service itself to read and answer. Its row in
   channel_accounts holds one of these words where a token would be. */
export const VIA_SERVICE = "via-service", VIA_SERVICE_THANKS = "via-service+thanks";
export const isViaService = (token: string) => token === VIA_SERVICE || token === VIA_SERVICE_THANKS;
