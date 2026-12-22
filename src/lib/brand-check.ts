// Do this CRM's settings belong together? SERVER ONLY.
//
// The dangerous mistake is a new clinic's CRM started without its settings: it
// would answer that clinic's patients as Klinik Hijraa. So the bot runs only
// when the settings, the CMS key and the database all name the same clinic;
// otherwise it stays silent and staff see why (the banner in the app layout).
import { BRAND, BRAND_PROBLEM } from "./brand";

/** Klinik Hijraa's own Supabase project (its address is public, not a key). */
const HOME_PROJECT = "ewwzmyzegmjoiqstbjbn";

/** What is wrong, or null when the bot may speak. */
export function brandProblem(): string | null {
  if (BRAND_PROBLEM) return `NEXT_PUBLIC_CRM_BRAND: ${BRAND_PROBLEM}`;
  const token = process.env.CMS_REMINDER_TOKEN ?? "";
  const keyCode = /^brand\.([^.]+)\./.exec(token)?.[1] ?? null;
  const homeData = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").includes(HOME_PROJECT);
  if (BRAND.home) {
    if (keyCode) return `This CRM carries ${keyCode}'s CMS key but has no NEXT_PUBLIC_CRM_BRAND`;
    return homeData ? null : "This CRM has its own database but no NEXT_PUBLIC_CRM_BRAND";
  }
  if (homeData) return `${BRAND.name}'s CRM is pointed at Klinik Hijraa's database`;
  if (token && !keyCode) return `CMS_REMINDER_TOKEN is not ${BRAND.name}'s key`;
  if (keyCode && keyCode !== BRAND.code) return `CMS_REMINDER_TOKEN is ${keyCode}'s key, not ${BRAND.code}'s`;
  return null;
}
