"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { announceRulesChanged, formatBotRules, formatFlyers, botRuleScopes, type BotRuleRow } from "@/lib/ai/bot-rules";
import { testBotReply } from "@/lib/ai/bot";
import { aiConfigured } from "@/lib/ai/model";
import { brandProblem } from "@/lib/brand-check";
import { BRAND, clinicOf } from "@/lib/brand";
import { factTitle, fullness, NAME_TITLE, rowOf, type BotRow, type BoxInput, type FactKey } from "@/lib/bot-page";

export type BotState = { ok: true } | { ok: false; error: string };
const COLS = "id, kind, scope, title, body, priority, active, updated_by, updated_at";
const FULL = "The bot's instructions are full, so this would be left out. Shorten or delete something first.";
const CHANGED = "Someone else changed this while you had it open. Reload the page and try again.";

/* bot_rules has no RLS policies: only the service key reads or writes it. So
   every action here checks the person first, then uses that key. */
async function admin(): Promise<{ db: ReturnType<typeof createAdminClient>; by: string } | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };
  const { data: p } = await supabase.from("profiles").select("role, full_name, email").eq("id", user.id).single();
  if (p?.role !== "admin") return { error: "Admins only." };
  return { db: createAdminClient(), by: `${p.full_name || p.email || "Admin"} (CRM)`.slice(0, 80) };
}
type Db = ReturnType<typeof createAdminClient>;

const rowsOf = async (db: Db): Promise<BotRow[]> => {
  const { data, error } = await db.from("bot_rules").select(COLS);
  if (error) throw new Error(error.message);
  return (data ?? []) as BotRow[];
};
const fits = (rows: BotRow[], next: Partial<BotRow> & { id?: number }) => {
  const after = [...rows.filter((r) => r.id !== next.id), { scope: "all", title: "", body: "", active: true, ...rows.find((r) => r.id === next.id), ...next }];
  const now = fullness(after);
  return now <= 1 || now <= fullness(rows);   // making a too-full bot shorter is always allowed
};
async function run(work: (a: { db: Db; by: string }) => Promise<string | null>): Promise<BotState> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  try {
    const error = await work(a);
    if (error) return { ok: false, error };
    await announceRulesChanged(a.db);
    return { ok: true };
  } catch (e) {
    console.error("[bot-page]", e);
    return { ok: false, error: "It was not saved. Please try again." };
  }
}
/** Update one row, only if it is still as the page showed it. */
async function change(db: Db, id: number, seen: string, fields: Partial<BotRow>): Promise<string | null> {
  const { data, error } = await db.from("bot_rules").update(fields).eq("id", id).eq("updated_at", seen).select("id");
  if (error) throw new Error(error.message);
  return data?.length ? null : CHANGED;
}

export async function saveBox(box: BoxInput, existing?: { id: number; seen: string }): Promise<BotState> {
  return run(async ({ db, by }) => {
    const r = rowOf(box);
    if ("error" in r) return r.error;
    const next = { ...r.row, updated_by: by };
    if (!fits(await rowsOf(db), { ...next, id: existing?.id })) return FULL;
    if (existing) return change(db, existing.id, existing.seen, next);
    const { error } = await db.from("bot_rules").insert({ kind: "rule", ...next });
    if (error) throw new Error(error.message);
    return null;
  });
}

export async function setBoxActive(id: number, seen: string, active: boolean): Promise<BotState> {
  return run(async ({ db, by }) => {
    if (active && !fits(await rowsOf(db), { id, active })) return FULL;
    return change(db, id, seen, { active, updated_by: by });
  });
}

export async function deleteBox(id: number, seen: string): Promise<BotState> {
  return run(async ({ db, by }) => {
    // the log signs a delete with the row's last editor, so sign it first
    const bad = await change(db, id, seen, { updated_by: by });
    if (bad) return bad;
    const { error } = await db.from("bot_rules").delete().eq("id", id);
    if (error) throw new Error(error.message);
    return null;
  });
}

/** The bot's name (branch null), or a branch's address, telephone or hours.
 *  Empty takes the row away: the bot goes back to what it was set up with. */
export async function saveFact(key: FactKey, branch: string | null, value: string): Promise<BotState> {
  return run(async ({ db, by }) => {
    const body = value.replace(/\s+/g, " ").trim();
    if (body.length > (key === "name" ? 20 : 300)) return "That is too long.";
    if (key === "name" && body && !/^[\p{L}][\p{L} .'-]*$/u.test(body)) return "Use letters only for the bot's name.";
    if (key !== "name" && !BRAND.clinics.some((c) => c.branch === branch)) return "Unknown branch.";
    const title = key === "name" ? NAME_TITLE : factTitle(key, branch!);
    const rows = await rowsOf(db), row = rows.find((r) => r.title === title);
    if (!body) {
      if (!row) return null;
      const bad = await change(db, row.id, row.updated_at, { updated_by: by });
      if (bad) return bad;
      const { error } = await db.from("bot_rules").delete().eq("id", row.id);
      if (error) throw new Error(error.message);
      return null;
    }
    const next = { title, body, scope: "all", kind: key === "name" ? "rule" : "knowledge", priority: 10, active: true, updated_by: by };
    if (!fits(rows, { ...next, id: row?.id })) return FULL;
    if (row) return change(db, row.id, row.updated_at, next);
    const { error } = await db.from("bot_rules").insert(next);
    if (error) throw new Error(error.message);
    return null;
  });
}

/** Put a line of the history back as it was before that change. */
export async function putBack(logId: number): Promise<BotState> {
  return run(async ({ db, by }) => {
    const { data: log, error } = await db.from("bot_rules_log").select("rule_id, before").eq("id", logId).maybeSingle();
    if (error) throw new Error(error.message);
    const b = log?.before as BotRow | null | undefined;
    if (!b) return "There is nothing older to put back.";
    const old = { kind: b.kind, scope: b.scope, title: b.title, body: b.body, priority: b.priority, active: b.active, updated_by: by };
    const rows = await rowsOf(db);
    // deleted and written again since: the same title is the same box
    const row = rows.find((r) => r.id === log!.rule_id) ?? rows.find((r) => r.title === b.title && r.scope === b.scope);
    if (!fits(rows, { ...old, id: row?.id })) return FULL;
    if (row) return change(db, row.id, row.updated_at, old);
    const { error: e2 } = await db.from("bot_rules").insert(old);
    if (e2) throw new Error(e2.message);
    return null;
  });
}

export type Uploaded = { ok: true; url: string } | { ok: false; error: string };
const BUCKET = "bot-flyers";

/** One flyer, already made a small JPEG by the page. A public bucket: these are
 *  pictures for patients, and WhatsApp, Facebook and the bots fetch them by
 *  address. Files are never deleted, so the history can put an old one back. */
export async function uploadFlyer(form: FormData): Promise<Uploaded> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  const file = form.get("file");
  if (!(file instanceof Blob) || !file.size) return { ok: false, error: "Choose a picture." };
  if (file.size > 950_000) return { ok: false, error: "That picture is too large." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return { ok: false, error: "That file is not a picture." };
  const store = a.db.storage, name = `${crypto.randomUUID()}.jpg`;
  const put = () => store.from(BUCKET).upload(name, bytes, { contentType: "image/jpeg", cacheControl: "31536000" });
  try {
    let { error } = await put();
    if (error) {   // the first flyer of this clinic: the bucket is not there yet
      await store.createBucket(BUCKET, { public: true, fileSizeLimit: 1_000_000, allowedMimeTypes: ["image/jpeg"] });
      ({ error } = await put());
    }
    if (error) throw new Error(error.message);
    return { ok: true, url: store.from(BUCKET).getPublicUrl(name).data.publicUrl };
  } catch (e) {
    console.error("[bot-page] flyer:", e);
    return { ok: false, error: "The picture was not uploaded. Please try again." };
  }
}

export type TestTurn = { from: "patient" | "bot"; text: string };
export type TestReply = { ok: true; reply: string | null; did: string[]; pictures: string[] } | { ok: false; error: string };

/** Ask the bot as a patient would. `draft` is a box not saved yet. */
export async function testBot(clinic: string, turns: TestTurn[], draft?: { box: BoxInput; id?: number }): Promise<TestReply> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error };
  const c = clinicOf(clinic);
  if (!c) return { ok: false, error: "Unknown branch." };
  const problem = brandProblem();
  if (problem) return { ok: false, error: `The bot is not set up yet: ${problem}.` };
  if (!aiConfigured()) return { ok: false, error: "The AI account key is missing, so the bot cannot answer." };
  const said = (Array.isArray(turns) ? turns : []).slice(-20)
    .map((t) => ({ from: t?.from === "bot" ? "bot" as const : "patient" as const, text: String(t?.text ?? "").trim().slice(0, 1500) }))
    .filter((t) => t.text);
  if (said.at(-1)?.from !== "patient") return { ok: false, error: "Write a question first." };
  try {
    let rows = await rowsOf(a.db);
    if (draft) {
      const r = rowOf(draft.box);
      if ("error" in r) return { ok: false, error: `The box you are writing: ${r.error}` };
      const old = rows.find((x) => x.id === draft.id);
      rows = [...rows.filter((x) => x.id !== draft.id),
        { kind: "rule", priority: 100, updated_by: "", updated_at: "", ...old, ...r.row, id: old?.id ?? 0, active: true } as BotRow];
    }
    const reads = botRuleScopes(c.branch);
    const live = rows.filter((r) => r.active && reads.includes(r.scope)) as BotRuleRow[];
    return { ok: true, ...(await testBotReply(clinic, said, formatBotRules(live), formatFlyers(live))) };
  } catch (e) {
    console.error("[bot-page] test failed:", e);
    return { ok: false, error: "The bot did not answer. Please try again in a moment." };
  }
}
