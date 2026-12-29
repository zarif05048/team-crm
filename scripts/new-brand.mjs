// A new clinic business's CRM, ready to set up (docs/NEW_BRAND.md).
//
//   node scripts/new-brand.mjs <settings.json> <folder>
//
// settings.json: { "code": "SIHAT", "name": "Klinik Sihat", "bot": "Aina",
//   "crm": "https://klinik-sihat-crm.vercel.app", "cms": "https://klinik-hijraa.onrender.com",
//   "logo": "https://…", "clinics": [{ "branch": "Kemaman", "whatsapp": "012-345 6789",
//   "phone": "09-858 0000", "address": "…", "hours": "8 pagi – 10 malam setiap hari", "site": "https://…" }] }
//
// Writes setup.sql (the whole database, once, in Supabase → SQL Editor) and
// vercel.env (the settings, with new secrets made here). The folder must be
// OUTSIDE this public repository: both files carry that clinic's secrets.
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import { join, relative, resolve, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const { parseBrand } = await import("../src/lib/brand.ts");

/* What the clinic's WhatsApp bot PC keeps in the same database: is each line
   up, who said STOP, and the bucket its program updates come through. Only the
   service key reads them. Klinik Hijraa's are in its older project. */
const BOT_TABLES = `
create table if not exists public.marketing_worker (
  id text primary key, online boolean not null default false, paired_number text not null default '',
  last_seen timestamptz, note text, sent_today integer not null default 0, daily_cap integer, paused boolean not null default false
);
insert into public.marketing_worker (id) values ('default') on conflict (id) do nothing;
create table if not exists public.marketing_opt_out (
  ic text primary key, reason text, source text, created_at timestamptz not null default now()
);
alter table public.marketing_worker enable row level security;
alter table public.marketing_opt_out enable row level security;
insert into storage.buckets (id, name, public) values ('bot-updates', 'bot-updates', false) on conflict (id) do nothing;
`;

/* New Supabase projects no longer let the API see tables made later unless a box
   was ticked. The CRM needs it (every table has its own access rules), so the
   file switches it on itself, first: what the schema takes away later stays away. */
const API_ACCESS = `alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

/** The whole database for this clinic: the base schema, then every migration in
 *  order, with the clinic's own branches, address and push secret in it. */
export function setupSql(brand, crm, pushSecret) {
  const dir = join(ROOT, "supabase");
  const files = [join(dir, "schema.sql"), ...readdirSync(join(dir, "migrations")).filter((f) => f.endsWith(".sql")).sort().map((f) => join(dir, "migrations", f))];
  const sql = files.map((f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n")).join("\n\n")
    .split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");   // the comments are Klinik Hijraa's history
  const list = (names) => names.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ");
  const out = (sql + BOT_TABLES)
    .replaceAll("https://team-crm-one.vercel.app", crm)
    .replaceAll("__PUSH_NOTIFY_SECRET__", pushSecret)
    .replaceAll("clinic in ('dungun', 'paka')", `clinic in (${list(brand.clinics.map((c) => c.key))})`)
    // each branch's clinical team, by the ids src/lib/team.ts gives them
    .replaceAll("  ('clinical-dungun', '7ea30000-0000-4000-8000-000000000001'),\n  ('clinical-paka', '7ea30000-0000-4000-8000-000000000101'),\n",
      brand.clinics.length < 2 ? "" : brand.clinics.map((c, i) => `  (${list([`clinical-${c.key}`])}, '7ea30000-0000-4000-8000-${(i ? `1${String(i).padStart(2, "0")}` : "1").padStart(12, "0")}'),\n`).join(""))
    .replaceAll("'all', 'whatsapp', 'dungun', 'paka', 'marketing', 'webchat'", list([...new Set(["all", "whatsapp", "marketing", "webchat", ...brand.clinics.flatMap((c) => [c.key, c.branch.toLowerCase()])])]));
  const left = out.split("\n").filter((l) => /hijraa|dungun|paka|team-crm-one|__[A-Z_]+__/i.test(l.replace(/--.*$/, "")));
  if (left.length) throw new Error(`Klinik Hijraa is still named in the database file:\n${left.slice(0, 5).join("\n")}`);
  return `-- ${brand.name} (${brand.code}): the whole CRM database. Run ONCE, in a NEW Supabase project.\n${API_ACCESS}\n${out}\n`;
}

export function kit(settings) {
  const { crm: crmIn, cms: cmsIn, ...rest } = settings;
  delete rest.alert; delete rest.marketing;   // for the bots' own kit (new-brand-bot.mjs)
  const crm = String(crmIn ?? "").replace(/\/+$/, ""), cms = String(cmsIn ?? "").replace(/\/+$/, "");
  for (const [k, v] of [["crm", crm], ["cms", cms]]) if (!/^https:\/\/[a-z0-9.-]+$/i.test(v)) throw new Error(`"${k}" must be an https address`);
  const r = parseBrand(JSON.stringify(rest));
  if ("problem" in r) throw new Error(r.problem);
  const secret = () => crypto.randomBytes(32).toString("base64url");
  const push = secret();
  const ec = crypto.createECDH("prime256v1"); ec.generateKeys();
  const env = [
    `# ${r.brand.name} — Vercel → Settings → Environment Variables. Fill the empty ones. Never put this file in GitHub.`,
    `NEXT_PUBLIC_CRM_BRAND=${JSON.stringify(rest)}`,
    `PUBLIC_BASE_URL=${crm}`,
    "# this clinic's own Supabase project: Settings → API Keys",
    "NEXT_PUBLIC_SUPABASE_URL=", "NEXT_PUBLIC_SUPABASE_ANON_KEY=", "SUPABASE_SERVICE_ROLE_KEY=",
    "# CMS → Settings → Clinic & Branches → All brands → CRM & bots → Copy key",
    `CMS_URL=${cms}`, "CMS_REMINDER_TOKEN=",
    "# this clinic's own OpenRouter account",
    "OPENROUTER_API_KEY=",
    "# the shared connection service, so Facebook, Instagram and Google connect with one sign-in (docs/NEW_BRAND.md); empty: the clinic makes its own apps",
    "CONNECT_URL=", "CONNECT_KEY=",
    "# made for this clinic; leave as they are",
    `CRON_SECRET=${secret()}`, `CHANNEL_TOKEN_KEY=${secret()}`, `PUSH_NOTIFY_SECRET=${push}`,
    `NEXT_PUBLIC_VAPID_PUBLIC_KEY=${ec.getPublicKey("base64url")}`, `VAPID_PRIVATE_KEY=${ec.getPrivateKey("base64url")}`, `VAPID_SUBJECT=${crm}`,
  ].join("\n") + "\n";
  return { brand: r.brand, sql: setupSql(r.brand, crm, push), env };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, folder] = process.argv.slice(2);
  if (!file || !folder) { console.error("node scripts/new-brand.mjs <settings.json> <folder>"); process.exit(1); }
  const to = resolve(folder), rel = relative(ROOT, to);
  if (!rel || (!rel.startsWith("..") && !isAbsolute(rel))) { console.error("Choose a folder outside this repository: it is public, and these files hold secrets."); process.exit(1); }
  if (existsSync(join(to, "vercel.env"))) { console.error("That folder already holds a kit. A new one makes new secrets — choose another folder."); process.exit(1); }
  const k = kit(JSON.parse(readFileSync(resolve(file), "utf8")));
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "setup.sql"), k.sql);
  writeFileSync(join(to, "vercel.env"), k.env);
  console.log(`${k.brand.name}: setup.sql and vercel.env are in ${to}\nNext: docs/NEW_BRAND.md`);
}
