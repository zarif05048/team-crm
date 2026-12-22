// Verifies adaptive patient-message waiting & opener detection in src/lib/ai/bot.ts.
// Run: node scripts/test-bot-batching.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const compile = (file) =>
  ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const exports = {};
const ctx = vm.createContext({
  exports,
  module: { exports },
  process: { env: {} },
  Date,
  Map,
  Set,
  console: { log() {}, warn() {}, error() {} },
  require(name) {
    if (name === "@anthropic-ai/sdk") return { default: class {} };
    if (name === "./knowledge") return { BOT_SYSTEM_PROMPT: "synthetic" };
    if (name === "./peka-b40") return { isPekaB40Enquiry: () => false };
    if (name === "@/lib/webchat") {
      return {
        webClinicOf: (pid) => (String(pid || "").startsWith("web:") ? { branch: "Dungun" } : null),
        webChatNote: () => null,
      };
    }
    if (name === "@/lib/social/lines") {
      return {
        socialLineOf: (pid) => {
          if (String(pid || "").startsWith("gr:")) return { provider: "greviews", clinic: "dungun", branch: "Dungun" };
          if (String(pid || "").startsWith("fb:")) return { provider: "facebook", clinic: "dungun", branch: "Dungun" };
          return null;
        },
        socialChatNote: () => null,
        REVIEW_AUTO_REPLY_MIN_STARS: 4,
      };
    }
    if (name === "./bot-rules") return { botRules: async () => ({ text: "", flyers: [] }), botRulesSection: async () => "", houseCallBlocked: () => false, HOUSE_CALL_REFUSAL: "" };
    return {};
  },
});
vm.runInContext(compile("src/lib/ai/bot.ts"), ctx);
const { isIncompleteOpener, extraBatchWaitMs } = ctx.module.exports;

// Standalone greetings / openers should wait longer for the patient's real question
for (const msg of [
  "Salam",
  "Assalamualaikum",
  "Assalamualaikum klinik",
  "Hi",
  "Hello admin",
  "Nak tanya",
  "Salam, nak tanya sikit",
  "Tumpang tanya",
  "Boleh tanya?",
  "Hi can I ask",
  "Maaf ganggu",
  "Selamat pagi",
]) {
  assert.equal(isIncompleteOpener(msg), true, `expected incomplete opener: "${msg}"`);
}

// Complete questions should use the normal wait, not the extended opener wait
for (const msg of [
  "Assalamualaikum, klinik buka ke malam ni?",
  "Nak tanya harga Mounjaro",
  "Berapa harga scan baby 4D?",
  "Doktor perempuan ada tak hari ni?",
  "Saya nak booking sunat anak",
  "Ada ubat batuk untuk baby 6 bulan?",
  "Boleh walk in sekarang?",
]) {
  assert.equal(isIncompleteOpener(msg), false, `expected full question: "${msg}"`);
}

// Channel-aware wait windows (on top of 6s initial wait)
assert.equal(extraBatchWaitMs("1244016635452219", "Nak tanya harga Mounjaro"), 6_000, "WhatsApp normal: 6s+6s = 12s");
assert.equal(extraBatchWaitMs("1244016635452219", "Assalamualaikum"), 12_000, "WhatsApp opener: 6s+12s = 18s");
assert.equal(extraBatchWaitMs("fb:dungun:123", "Hi"), 12_000, "Facebook opener: 6s+12s = 18s");
assert.equal(extraBatchWaitMs("web:dungun", "Nak tanya harga Mounjaro"), 0, "Web chat normal: 6s total");
assert.equal(extraBatchWaitMs("web:dungun", "Assalamualaikum"), 4_000, "Web chat opener: 6s+4s = 10s");
assert.equal(extraBatchWaitMs("gr:dungun:accounts/1/locations/2", "Hi"), 0, "Google review: no extra wait");

console.log("PASS  Bot adaptive wait and incomplete-opener detection verified.");
