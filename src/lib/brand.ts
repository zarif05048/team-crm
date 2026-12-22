// WHICH CLINIC THIS CRM BELONGS TO (22 Dec 2026).
//
// Every clinic business runs this same code on its own Vercel and its own
// Supabase. NEXT_PUBLIC_CRM_BRAND (JSON, made by scripts/new-brand.mjs) says
// whose it is: the name, the bot's name, the branches and their WhatsApp
// numbers. Without it this is Klinik Hijraa's own CRM, exactly as before.
//
// Nothing anywhere else may name Hijraa, Dungun, Paka or Hana on a screen or
// in a message: read BRAND. What Klinik Hijraa alone has (its facts, posters,
// sunat form, surgery list) sits behind `BRAND.home`.
//
// Pure and safe in the browser. Whether the settings fit the keys on the
// server is lib/brand-check.ts.

export interface Clinic {
  /** in line ids and addresses: "fb:dungun:123", /chat/dungun */
  key: string;
  /** as the clinic's own CMS names the branch */
  branch: string;
  clinic: string;
  /** as people read it: "013-923 7548" */
  whatsapp: string;
  waLink: string;
  site: string;
  /** another clinic's facts for its bot; Hijraa's are in ai/knowledge.ts */
  address?: string;
  phone?: string;
  hours?: string;
}
export interface Brand {
  home: boolean;
  /** the clinic business's code in the CMS */
  code: string;
  name: string;
  /** the AI assistant's name; "" when it has none */
  bot: string;
  /** an image address; "" shows the name in words */
  logo: string;
  clinics: Clinic[];
}

const HIJRAA: Brand = {
  home: true,
  code: "HIJRAA",
  name: "Klinik Hijraa",
  bot: "Hana",
  logo: "/logo.png",
  clinics: [
    { key: "dungun", branch: "Dungun", clinic: "Klinik Hijraa 24 Jam Dungun", whatsapp: "013-923 7548", waLink: "https://wa.me/60139237548", site: "https://hijraadungun.github.io/" },
    { key: "paka", branch: "Paka", clinic: "Klinik Hijraa 24 Jam Paka", whatsapp: "018-592 5343", waLink: "https://wa.me/60185925343", site: "https://hijraapaka.github.io/" },
  ],
};

/** A CRM whose settings are there but unreadable: nobody's, and the bot stays
 *  silent (brand-check.ts) — never Klinik Hijraa by default. */
const UNREADABLE: Brand = { home: false, code: "", name: "Clinic", bot: "", logo: "", clinics: [] };

const text = (v: unknown, max = 200) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const web = (v: unknown) => (/^https:\/\/[^\s"'<>]+$/.test(text(v, 300)) ? text(v, 300) : "");

/** "013-923 7548" / "+60 13…" → "https://wa.me/60139237548"; "" when it is not a phone number. */
export function waLinkOf(phone: string): string {
  const d = phone.replace(/\D/g, "").replace(/^0/, "60");
  return /^\d{10,15}$/.test(d) ? `https://wa.me/${d}` : "";
}

/** The settings as a brand, or what is wrong with them. */
export function parseBrand(json: string): { brand: Brand } | { problem: string } {
  let b: Record<string, unknown>;
  try { b = JSON.parse(json); } catch { return { problem: "the settings are not valid JSON" }; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return { problem: "the settings are not valid JSON" };
  const code = text(b.code, 20).toUpperCase(), name = text(b.name, 80);
  if (!/^[A-Z0-9_-]+$/.test(code) || code === HIJRAA.code) return { problem: "code must be the clinic's own code in the CMS" };
  if (!name) return { problem: "name is missing" };
  const clinics: Clinic[] = [];
  for (const raw of Array.isArray(b.clinics) ? (b.clinics as Record<string, unknown>[]) : []) {
    const branch = text(raw?.branch, 40), whatsapp = text(raw?.whatsapp, 30), waLink = waLinkOf(whatsapp);
    const key = text(raw?.key, 30) || branch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!branch || !/^[a-z0-9-]+$/.test(key)) return { problem: "every clinic needs a branch name" };
    if (!waLink) return { problem: `${branch}: whatsapp is not a phone number` };
    if (clinics.some((c) => c.key === key)) return { problem: `${branch} is listed twice` };
    clinics.push({
      key, branch, whatsapp, waLink, clinic: text(raw.clinic, 80) || `${name} ${branch}`, site: web(raw.site) || waLink,
      address: text(raw.address), phone: text(raw.phone, 30), hours: text(raw.hours),
    });
  }
  if (!clinics.length) return { problem: "clinics is empty" };
  return { brand: { home: false, code, name, bot: text(b.bot, 20), logo: web(b.logo), clinics } };
}

const set = process.env.NEXT_PUBLIC_CRM_BRAND?.trim();
const parsed = set ? parseBrand(set) : { brand: HIJRAA };
export const BRAND: Brand = "brand" in parsed ? parsed.brand : UNREADABLE;
export const BRAND_PROBLEM: string | null = "problem" in parsed ? parsed.problem : null;

export const clinicOf = (key: string): Clinic | undefined => BRAND.clinics.find((c) => c.key === key);

/** The clinic a line, a page or a profile name mentions. "Kemaman Baru" is not
 *  "Kemaman"; a name that mentions two is the later one in the list. */
export function clinicIn(name: string | null | undefined): Clinic | null {
  const n = (name ?? "").toLowerCase();
  const said = BRAND.clinics.filter((c) => n.includes(c.branch.toLowerCase()));
  const own = said.filter((c) => !said.some((o) => o !== c && o.branch.toLowerCase().includes(c.branch.toLowerCase())));
  return own.at(-1) ?? null;
}

/** "Dungun & Paka" */
export const branchesText = (join = "&") => {
  const names = BRAND.clinics.map((c) => c.branch);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} ${join} ${names.at(-1)}` : names[0] ?? "";
};

/** Where this CRM lives (server only: the browser knows its own address). */
export const publicBase = () =>
  (process.env.PUBLIC_BASE_URL ??
    (BRAND.home ? "https://team-crm-one.vercel.app" : `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL ?? "localhost"}`)
  ).replace(/\/+$/, "");
