// Signing in from the clinic CMS (22 Dec 2026).
//
// The CMS sends a signed-in staff member here with a one-minute note saying who
// they are (klinik-hijraa-cms server/src/crm.js crmPass). It is signed with a
// key derived from CMS_REMINDER_TOKEN — the key this clinic's CRM already holds
// for the price list — so a note written for one clinic is worthless at
// another's CRM. SERVER ONLY.
//
// A session opened this way lasts one day (DAY_COOKIE, checked by the proxy on
// every request). A Supabase session renews itself for ever, and someone who has
// left the clinic loses the CMS, not this app — so they must come back through
// the CMS each day.
import crypto from "node:crypto";

export interface CmsPass {
  brand: string;
  sid: string; // "<clinic business>-<staff id>"
  name: string;
  role: "admin" | "agent";
  dept: string; // their role in the CMS, which names their team (lib/team.ts); "" from an older CMS
  guest: boolean; // the provider's superadmin, not this clinic's staff (lib/cms-account.ts)
  branch: string; // the branch they work at, as the CMS names it; "" = all, or an older CMS
  portal: boolean; // came from the Staff Portal on their own phone, for this shift only
  until: number; // when their shift's access ends (unix seconds); 0 = the usual day
}

export const DAY_COOKIE = "crm_cms_day";
/** The chat a signed-out person was opening (a pop-up they tapped), for after they sign in. */
export const NEXT_COOKIE = "crm_next";
export const chatPath = (p: string | undefined) => (/^\/inbox\/[0-9a-f-]{36}$/.test(p ?? "") ? p! : null);
export const DAY_SECONDS = 24 * 60 * 60;

const hmac = (key: string, text: string) =>
  crypto.createHmac("sha256", key).update(text).digest("hex");
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const secret = () => process.env.CMS_REMINDER_TOKEN || "";
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The note, or null when it is not ours, not whole, or past its minute. */
export function readCmsPass(pass: string | null | undefined): CmsPass | null {
  const [body, sig, extra] = String(pass ?? "").split(".");
  if (!secret() || !body || !sig || extra !== undefined) return null;
  if (!same(sig, hmac(hmac(secret(), "crm-pass-v1"), body))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof p.exp !== "number" || p.exp < nowSeconds()) return null;
    if (!/^\d+-\d+$/.test(String(p.sid))) return null;
    return {
      brand: String(p.brand ?? ""),
      sid: String(p.sid),
      name: String(p.name ?? "").trim().slice(0, 80) || "Clinic staff",
      role: p.role === "admin" ? "admin" : "agent",
      dept: String(p.dept ?? "").slice(0, 40),
      guest: p.guest === true,
      branch: String(p.branch ?? "").slice(0, 120),
      portal: p.portal === true,
      until: Number(p.until) > 0 ? Math.floor(Number(p.until)) : 0,
    };
  } catch {
    return null;
  }
}

/** "until.signature": this account may use its session until then — a day, or sooner when `end` says so. */
export function dayPass(userId: string, end = 0): string {
  const day = nowSeconds() + DAY_SECONDS;
  const until = end ? Math.min(end, day) : day;
  return `${until}.${hmac(hmac(secret(), "crm-day-v1"), `${userId}:${until}`)}`;
}
export function dayPassOk(value: string | undefined, userId: string): boolean {
  const [until, sig] = String(value ?? "").split(".");
  if (!secret() || !/^\d+$/.test(until) || !sig || Number(until) < nowSeconds()) return false;
  return same(sig, hmac(hmac(secret(), "crm-day-v1"), `${userId}:${until}`));
}
