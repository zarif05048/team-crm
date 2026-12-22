// Everything the CRM says in the clinic's name, gathered as plain data: the
// bot's instructions and tools, the channel notes, the fixed sentences, the
// line names. test-brand.mjs reads it for Klinik Hijraa and for another clinic.
// Real modules, transpiled; anything that is not ours (Supabase, Next, React)
// is a stand-in, so nothing is sent or read anywhere.
import { existsSync, readFileSync } from "node:fs";
import crypto from "node:crypto";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

const ROOT = resolve(import.meta.dirname, "..");
const stand = () => new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : stand()), apply: () => stand(), construct: () => stand() });

export function loader(env) {
  const cache = new Map();
  const find = (p) => [p, `${p}.ts`, `${p}.tsx`, `${p}.js`, `${p}.mjs`, join(p, "index.ts")].find((f) => /\.[a-z]+$/.test(f) && existsSync(f));
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} };
    cache.set(file, mod);
    const js = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, allowJs: true } }).outputText;
    const require = (id) => {
      if (id === "node:crypto") return crypto;
      const at = id.startsWith("@/") ? find(join(ROOT, "src", id.slice(2))) : id.startsWith(".") ? find(resolve(dirname(file), id)) : null;
      return at && !/lib[\\/]supabase/.test(at) ? load(at) : stand();
    };
    // module-level lists a file keeps to itself, handed out for the probe
    const extra = ["TOOLS", "LEAFLETS", "STICKER_THANKS", "GROUPS"].map((n) => `try { module.exports.__${n} = ${n}; } catch {}`).join("\n");
    vm.runInNewContext(`${js}\n${extra}`, { module: mod, exports: mod.exports, require, process: { env }, Buffer, URL, console, Date, JSON, Math, Object, Number, String, RegExp, Set, Map, Array, Error, Intl, Promise, fetch: () => Promise.reject(new Error("offline")), AbortSignal, setTimeout });
    return mod.exports;
  };
  return (p) => load(find(join(ROOT, "src", p)));
}

export async function probe(env, clinics) {
  const src = loader(env);
  const lines = src("lib/social/lines"), web = src("lib/webchat"), bot = src("lib/ai/bot"), badge = src("components/ui/line-badge");
  const pricing = src("lib/ai/pricing"), send = src("lib/social/send"), shell = src("components/inbox/inbox-shell");
  const prompt = bot.systemPromptFor ? bot.systemPromptFor() : src("lib/ai/knowledge").BOT_SYSTEM_PROMPT;
  const out = { prompt, tools: bot.__TOOLS, leaflets: bot.__LEAFLETS, sticker: bot.__STICKER_THANKS, notes: {}, names: {}, fixed: {}, badge: {}, groups: [] };
  for (const c of clinics) {
    for (const p of ["facebook", "fbcomments", "instagram", "igcomments", "tiktok", "greviews"]) {
      out.notes[`${p}:${c}`] = lines.socialChatNote(lines.lineId(p, c, "1"));
      out.names[`${p}:${c}`] = lines.lineName(p, c);
      out.badge[lines.lineName(p, c)] = [badge.lineLabel(lines.lineName(p, c)), badge.lineTone(lines.lineName(p, c))];
    }
    out.notes[`web:${c}`] = web.webChatNote(`web:${c}`);
    out.names[`web:${c}`] = web.webClinicOf(`web:${c}`);
    out.fixed[c] = [lines.withWhatsappLink("Boleh.", c), send.publicAck?.(c), send.publicAnswer?.("Boleh.", c)];
  }
  const branches = clinics.map((c) => lines.CLINICS[c].branch);
  for (const n of [...branches.flatMap((b) => [`Klinik ${b}`, `WhatsApp ${b} (bot)`, `Google Chat · ${b}`]), "Marketing (Dungun & Paka)", "Klinik lain", ""]) {
    out.badge[n] = [badge.lineLabel(n), badge.lineTone(n)];
    out.fixed[`from:${n}`] = lines.clinicFromName(n);
  }
  out.groups = shell.__GROUPS.map((g) => [g.key, g.label, Object.values(out.badge).map(([l]) => l).filter((l) => g.match(l))]);
  out.pricing = pricing.buildPricingSection({ version: "1", services: [{ name: "ECG", category: "INVESTIGATION", price: 50, open: false }], medications: [], consult: { ranges: [{ from: "08:00", to: "22:00", fee: 35 }], weekend_ph: 50 } });
  out.medicine = await pricing.lookupMedication("x");
  out.intro = lines.stripIntro("Hai! Saya Hana, pembantu AI Klinik. Boleh datang.");
  return JSON.parse(JSON.stringify(out));
}
