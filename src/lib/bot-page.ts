// The Bot page (/bot): how its boxes map to rows of bot_rules (22 Dec 2026).
//
// The page adds no table. A box is a row whose title starts with the section's
// word ("Promotion: Jom Sunat"), a clinic fact is a row titled "Opening hours
// — Kemaman", and anything else (written by the owner's agent) shows under
// "Other rules" and can be edited just the same. Pure: used in the browser, on
// the server and in the tests.
import { BRAND, type Brand } from "./brand";
import { flyersIn, MAX_CHARS, validUntil, withoutFlyers } from "./ai/bot-rules";

export interface BotRow {
  id: number;
  kind: string;
  scope: string;
  title: string;
  body: string;
  priority: number;
  active: boolean;
  updated_by: string;
  updated_at: string;
}
export interface BotLog {
  id: number;
  rule_id: number | null;
  action: string;
  before: Partial<BotRow> | null;
  after: Partial<BotRow> | null;
  changed_by: string;
  changed_at: string;
}

export const SECTIONS = [
  { key: "promotion", word: "Promotion", kind: "knowledge", label: "Promotions", ends: true,
    hint: "What is on offer, the price, who it is for and any conditions. Give it an end date and the bot stops mentioning it by itself.",
    title: "Name of the promotion", body: "e.g. Free blood sugar test with any consultation. One per person." },
  { key: "panel", word: "Panel", kind: "knowledge", label: "Panels and insurance", ends: false,
    hint: "Which panels and insurers you accept, and what the patient should bring.",
    title: "Panel or insurer", body: "e.g. Accepted at every branch. Bring your IC and staff card." },
  { key: "policy", word: "Policy", kind: "rule", label: "Policies", ends: false,
    hint: "Appointments or walk-in, payment methods, late arrivals, refunds, MC.",
    title: "What it is about", body: "e.g. Walk-in only, no appointment needed." },
  { key: "question", word: "Question", kind: "knowledge", label: "Common questions", ends: false,
    hint: "A question patients often ask, and the answer you want them to get.",
    title: "The question", body: "The answer" },
  { key: "style", word: "How to reply", kind: "rule", label: "How it should reply", ends: false,
    hint: "Tone and manners. The medical safety rules stay whatever is written here.",
    title: "Short name", body: "e.g. Keep answers under five lines." },
] as const;
export type SectionKey = (typeof SECTIONS)[number]["key"] | "other";

export const FACTS = [
  { key: "address", word: "Address", label: "Address" },
  { key: "phone", word: "Telephone", label: "Telephone" },
  { key: "hours", word: "Opening hours", label: "Opening hours" },
] as const;
export type FactKey = (typeof FACTS)[number]["key"] | "name";
/** The bot's own name is a row too; its value is the row's whole text. */
export const NAME_TITLE = "Your name (use only this one when you introduce yourself)";
export const factTitle = (key: FactKey, branch: string) =>
  key === "name" ? NAME_TITLE : `${FACTS.find((f) => f.key === key)!.word} — ${branch}`;
export const isFact = (title: string, b: Brand = BRAND) =>
  title === NAME_TITLE || b.clinics.some((c) => FACTS.some((f) => title === factTitle(f.key, c.branch)));

/** Pictures of one box: enough for a flyer in two languages and a price list. */
export const MAX_FLYERS = 3;

/** A row as its box: which section, and the title without the section's word. */
export function boxOf(row: Pick<BotRow, "title" | "body">): { section: SectionKey; title: string; text: string; until: string; flyers: string[] } {
  const s = SECTIONS.find((x) => row.title.startsWith(`${x.word}: `));
  const until = validUntil(row.body) ?? "";
  return {
    section: s?.key ?? "other",
    title: s ? row.title.slice(s.word.length + 2) : row.title,
    text: withoutFlyers(until ? row.body.replace(/\r\n/g, "\n").replace(/\n?Valid until: \d{4}-\d{2}-\d{2}\s*$/, "") : row.body),
    until,
    flyers: flyersIn(row.body),
  };
}

export interface BoxInput { section: SectionKey; title: string; text: string; until: string; scope: string; flyers?: string[] }

/** The box as a row, or what is wrong with it in words the page can show. */
export function rowOf(box: BoxInput, b: Brand = BRAND): { row: Pick<BotRow, "title" | "body" | "scope"> & { kind?: string } } | { error: string } {
  const s = SECTIONS.find((x) => x.key === box.section);
  const name = String(box.title ?? "").replace(/\s+/g, " ").trim(), text = String(box.text ?? "").replace(/\r\n/g, "\n").trim();
  const until = String(box.until ?? "").trim();
  if (!name) return { error: "Give it a short title." };
  if (!text) return { error: "Write what the bot should know or do." };
  if (until && (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(until)))) return { error: "The end date is not a date." };
  const flyers = [...new Set((box.flyers ?? []).map(String))];
  if (flyers.length > MAX_FLYERS) return { error: `Up to ${MAX_FLYERS} pictures in one box.` };
  if (flyers.some((u) => flyersIn(`Flyer: ${u}`)[0] !== u)) return { error: "A picture was not uploaded properly. Remove it and add it again." };
  if (!scopes(b).some((x) => x.value === box.scope)) return { error: "Choose which bots should use it." };
  const title = s ? `${s.word}: ${name}` : name;
  if (title.length > 120) return { error: "The title is too long. Keep it under 100 letters." };
  const body = [text, ...flyers.map((u) => `Flyer: ${u}`), ...(until ? [`Valid until: ${until}`] : [])].join("\n");
  if (body.length > 3000) return { error: "That is too long for one box (3,000 letters). Split it into two." };
  return { row: { title, body, scope: box.scope, ...(s ? { kind: s.kind } : {}) } };
}

/** Which bots a box is for, as the database names them. */
export const scopes = (b: Brand = BRAND) => [
  { value: "all", label: "All bots" },
  ...(b.clinics.length > 1 ? b.clinics.map((c) => ({ value: c.branch.toLowerCase(), label: `${c.branch} only` })) : []),
  { value: "whatsapp", label: "WhatsApp only" },
  { value: "webchat", label: "Website chat only" },
  { value: "marketing", label: "Promotions line only" },
];

/** A bot leaves out what does not fit in its instructions, without a word. So
 *  the page counts first: the fullest any one bot would be, 0 to 1 and over. */
export function fullness(rows: Pick<BotRow, "scope" | "title" | "body" | "active">[], b: Brand = BRAND): number {
  const bots = [["all", "whatsapp", "marketing"], ...b.clinics.flatMap((c) => [["all", "whatsapp", c.branch.toLowerCase()], ["all", "webchat", c.branch.toLowerCase()]])];
  return Math.max(...bots.map((reads) => rows.filter((r) => r.active && reads.includes(r.scope))
    .reduce((n, r) => n + r.title.length + r.body.length + r.body.split("\n").length * 2 + 4, 0))) / MAX_CHARS;
}

const same = (a: Partial<BotRow>, b: Partial<BotRow>) =>
  (["title", "body", "scope", "kind", "active", "priority"] as const).every((k) => a[k] === b[k]);
/** What people changed. Leaves out the entry a delete makes only to sign itself. */
export const realChanges = (log: BotLog[]) => log.filter((l) => !(l.before && l.after && same(l.before, l.after)));
