"use server";

import { aiConfigured } from "@/lib/ai/model";
import { adminId, callbackUrl } from "@/lib/social/connect";
import { appKeys, checkKeys, removeKeys, saveKeys, serverKeys, APP_KINDS, type AppKind } from "@/lib/social/apps";
import { guideFor, isConnectKey, keyProblem, type ConnectKey } from "@/lib/social/connect-guide";
import { helperReply, type HelperTurn } from "@/lib/social/connect-helper";
import { listAccounts } from "@/lib/social/accounts";
import { clinicOf, publicBase } from "@/lib/brand";

export type KeysState = { ok: true } | { ok: false; error: string };
const isApp = (k: unknown): k is AppKind => APP_KINDS.includes(k as AppKind);

/** The clinic's own app: its id and secret, checked with the company, then kept sealed. */
export async function saveAppKeys(kind: AppKind, given: { id: string; secret: string; configId: string }): Promise<KeysState> {
  const uid = await adminId();
  if (!uid) return { ok: false, error: "Admins only." };
  if (!isApp(kind)) return { ok: false, error: "Unknown platform." };
  if (serverKeys(kind)) return { ok: false, error: "These keys are set on the server, so they cannot be changed here." };
  const k = { id: String(given?.id ?? "").trim(), secret: String(given?.secret ?? "").trim(), configId: String(given?.configId ?? "").trim() };
  const problem = keyProblem(kind, k) ?? await checkKeys(kind, k, callbackUrl(kind === "meta" ? "facebook" : kind));
  if (problem) return { ok: false, error: problem };
  try {
    await saveKeys(kind, k, uid);
    return { ok: true };
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    console.error("[connect] keys not saved:", code, (e as Error).message);
    return { ok: false, error: ["42P01", "PGRST205"].includes(code)
      ? "This CRM's database needs one small update first: run 2026-12-22_channel_apps.sql in Supabase."
      : "The keys were not saved. Please try again." };
  }
}

export async function removeAppKeys(kind: AppKind): Promise<KeysState> {
  if (!await adminId()) return { ok: false, error: "Admins only." };
  if (!isApp(kind)) return { ok: false, error: "Unknown platform." };
  try { await removeKeys(kind); return { ok: true }; } catch (e) { console.error("[connect]", e); return { ok: false, error: "The keys were not removed. Please try again." }; }
}

export type HelpState = { ok: true; text: string; hidden: boolean } | { ok: false; error: string };
/** One answer from the setup helper. What is connected is read here, not taken from the page. */
export async function askConnectHelper(key: ConnectKey, turns: HelperTurn[], lastError = ""): Promise<HelpState> {
  if (!await adminId()) return { ok: false, error: "Admins only." };
  if (!isConnectKey(key)) return { ok: false, error: "Unknown platform." };
  if (!aiConfigured()) return { ok: false, error: "The helper needs this CRM's OpenRouter key, which is not set yet. The steps still work without it." };
  const said = (Array.isArray(turns) ? turns : []).slice(-16)
    .map((t) => ({ from: t.from === "admin" ? "admin" as const : "helper" as const, text: String(t.text ?? "").slice(0, 1200) })).filter((t) => t.text.trim());
  if (said.at(-1)?.from !== "admin") return { ok: false, error: "Type a question first." };
  try {
    const [accounts, keys] = await Promise.all([listAccounts(), appKeys(guideFor(key, publicBase()).app)]);
    const mine = accounts.filter((a) => a.provider === key), name = (a: (typeof mine)[number]) => `${a.name ?? key} (${clinicOf(a.clinic)?.branch ?? a.clinic})`;
    return { ok: true, ...await helperReply(key, {
      ready: !!keys, shared: keys?.from === "service", connected: mine.filter((a) => a.status === "active").map(name),
      broken: mine.filter((a) => a.status !== "active").map((a) => `${name(a)}: ${a.last_error ?? "sign-in ended"}`), error: String(lastError).slice(0, 300),
    }, said) };
  } catch (e) {
    console.error("[connect-helper]", e);
    return { ok: false, error: "The helper did not answer. Please try again." };
  }
}
