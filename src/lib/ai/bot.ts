// AI auto-reply bot: answers patient FAQs on WhatsApp and the Google web chat,
// through OpenRouter (Claude Haiku 5.5, same as the clinic fleet) — see model.ts.
//
// Flow: webhook ingests an inbound message → route schedules runBotReply()
// after the 200 response (next/server `after`) → we wait a moment so rapid
// multi-messages batch into one reply → call Claude with the clinic knowledge
// pack + conversation history → execute any tool calls (booking capture,
// staff handoff) → send the reply through the existing WhatsApp send path and
// record it like any other outbound message (sent_by_bot = true).
//
// The bot never replies when: neither OPENROUTER_API_KEY nor ANTHROPIC_API_KEY is set, the conversation's
// bot_enabled is false (staff took over), or a newer message superseded the
// trigger (that message's own run replies instead).

import Anthropic from "@anthropic-ai/sdk";
import { isPekaB40Enquiry } from "./peka-b40";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendText, sendImage } from "@/lib/whatsapp/send";
import { sendSocial } from "@/lib/social/send";
import { mayThankByItself } from "@/lib/social/accounts";
import { addToTcaList, malaysiaToday } from "@/lib/sheets/tca";
import { BOT_SYSTEM_PROMPT } from "./knowledge";
import { brandPrompt, brandTools } from "./brand-prompt";
import { BRAND, publicBase } from "@/lib/brand";
import { brandProblem } from "@/lib/brand-check";
import { pricingSection, lookupMedication } from "./pricing";
import { botRules, botRulesSection, flyerTool, houseCallBlocked, HOUSE_CALL_REFUSAL, type Flyer } from "./bot-rules";
import { scopedRosterText, guardDutyReply } from "./roster";
import { recordBookingStage } from "@/lib/pipeline-booking";
import { createMessage, aiConfigured } from "./model";
import { webChatNote, webClinicOf, WEB_CLINICS } from "@/lib/webchat";
import { REVIEW_AUTO_REPLY_MIN_STARS, reviewStars, socialChatNote, socialLineOf, stripIntro, withWhatsappLink } from "@/lib/social/lines";
import { buildConversationContext } from "./conversation-context";
import { classifyMinorSurgery, MINOR_SURGERY_BY_KEY } from "@/lib/minor-surgery";

type Admin = ReturnType<typeof createAdminClient>;
type DatedMessage = Anthropic.MessageParam & { sentAt?: string | number };

/** Who/where the bot is talking to — needed by tools that send media. */
interface SendContext {
  waId: string;
  phoneNumber?: string | null;
  phoneNumberId: string;
}

/** Poster/leaflet images the bot can send (served from /public/leaflets). */
const LEAFLETS: Record<string, { file: string; caption: string }> = {
  mounjaro_packages: {
    file: "mounjaro-packages.jpeg",
    caption: "Pakej Rawatan Turun Berat Badan — Mounjaro (Klinik Hijraa Dungun & Paka). Harga sudah termasuk konsultasi doktor dan ubat turun berat badan. Pakej 4x sebulan: semua suntikan di klinik; pen tidak boleh dibawa pulang.",
  },
  wegovy_packages: {
    file: "wegovy-packages.jpeg",
    caption: "Pakej Rawatan Turun Berat Badan — Wegovy (Klinik Hijraa Dungun & Paka). Harga sudah termasuk konsultasi doktor dan ubat turun berat badan. Pakej 4x sebulan: semua suntikan di klinik; pen tidak boleh dibawa pulang.",
  },
  mounjaro_info: {
    file: "mounjaro-info.jpeg",
    caption: "Risalah Maklumat Pesakit — Mounjaro (tirzepatide)",
  },
  wegovy_info: {
    file: "wegovy-info.jpeg",
    caption: "Risalah Maklumat Pesakit — Wegovy (semaglutide)",
  },
  flexible_payment: {
    file: "flexible-payment.jpeg",
    caption: "Bayaran fleksibel/ansuran — Atome, Shopee PayLater, Maybank Ezy",
  },
  sunat_promo: {
    file: "sunat-promo.png",
    caption: "Jom Sunat — RM250 (clamp/laser), Klinik Hijraa Dungun & Paka",
  },
  health_screening: {
    file: "health-screening.png",
    caption: "Pakej Regular Health Screening — Basic RM100 · Essential RM150 · Premium RM200",
  },
  cancer_screening: {
    file: "cancer-screening.png",
    caption: "Pakej Cancer Screening — Lelaki RM300 · Wanita RM310",
  },
  std_screening: {
    file: "std-screening.png",
    caption: "Pakej STD Screening — RM300",
  },
  allergy_packages: {
    file: "allergy-packages.png",
    caption: "Pakej Allergy Test — RM400 (36) · RM450 (54) · RM500 (107)",
  },
};


/** The clinic a thread's line belongs to, when the line itself says so: the
 *  web chat pages and the Facebook / TikTok lines do; the WhatsApp line serves both. */
const lineBranch = (phoneNumberId: string | null | undefined): string | null =>
  webClinicOf(phoneNumberId)?.branch ?? socialLineOf(phoneNumberId)?.branch ?? null;

export interface BotTrigger {
  conversationId: string;
  waMessageId: string;
}

/**
 * Adaptive wait so patients finish typing multi-bubble messages before Hana
 * analyses everything together and sends one comprehensive reply:
 * - Initial wait: 6s (immediately yields if another message arrives meanwhile)
 * - WhatsApp / Facebook / TikTok: +6s extra = 12s total (+12s = 18s for short
 *   standalone openers like "Assalamualaikum" / "Nak tanya" while they type
 *   their actual question)
 * - Google Web Chat: 6s total (10s for standalone openers)
 * - Google Reviews: 0s extra (a review is already a finished post)
 */
const BATCH_DELAY_MS = 6_000;
const EXTRA_WAIT_SOCIAL_MS = 6_000;
const EXTRA_WAIT_OPENER_SOCIAL_MS = 12_000;
const EXTRA_WAIT_OPENER_WEB_MS = 4_000;
const HISTORY_LIMIT = 30;

/**
 * True when the patient's latest message is just a short opener/greeting with
 * no actual question yet (e.g. "Assalamualaikum", "Hi", "Nak tanya"), meaning
 * they are very likely still typing their real question right behind it.
 */
export function isIncompleteOpener(body: string | null | undefined): boolean {
  const raw = (body ?? "").trim();
  if (!raw || raw.length > 45) return false;
  // Numbers or digits usually signal a concrete query (time, age, price, IC).
  if (/\d/.test(raw)) return false;
  const cleaned = raw
    .toLowerCase()
    .replace(/[.,!?…~'"()\-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return false;
  const words = cleaned.split(" ");
  if (words.length > 5) return false;
  const OPENER_RE =
    /^(?:(?:as+|a)?s+al+am(?:u\s*al+aik+um|ualaikum)?|salam|slm|ws(?:lm|alam)?|hi+|he+y+|hel+o+|hai+|hye+|selamat\s+(?:pagi|tengah\s*hari|petang|malam)|good\s+(?:morning|afternoon|evening)|admin|klinik|clinic|doktor|doctor|dr|sis|kak|cik|encik|puan|tuan|maaf\s*(?:ganggu|tanya)?|excuse\s+me|sorry\s+to\s+bother)(?:\s+(?:admin|klinik|clinic|doktor|doctor|dr|sis|kak|cik|encik|puan|tuan|hijraa|ya|ye|je|saja|nk|nak|tanya|tumpang\s+tanya|boleh\s+tanya|blh\s+tanya|can\s+i\s+ask|i\s+want\s+to\s+ask))*\s*$|^(?:(?:hai|hi|hello|salam|slm|assalamualaikum|maaf|excuse\s+me)\s+)?(?:nk|nak|saya\s+nak|sy\s+nak|tumpang|boleh|blh|bole|can\s+i|i\s+want\s+to|want\s+to)\s+(?:tanya|bertanya|ask)(?:\s+(?:sikit|skit|satu|something|a\s+question|soalan|ya|ye|boleh|blh|admin|sis|kak|doktor|dr|klinik))?\s*$/;
  return OPENER_RE.test(cleaned);
}

/** Extra wait (on top of BATCH_DELAY_MS) based on channel and message completeness. */
export function extraBatchWaitMs(
  phoneNumberId: string | null | undefined,
  latestBody: string | null | undefined,
): number {
  const social = socialLineOf(phoneNumberId);
  if (social?.provider === "greviews") return 0;
  const opener = isIncompleteOpener(latestBody);
  if (webClinicOf(phoneNumberId)) {
    return opener ? EXTRA_WAIT_OPENER_WEB_MS : 0;
  }
  return opener ? EXTRA_WAIT_OPENER_SOCIAL_MS : EXTRA_WAIT_SOCIAL_MS;
}
const MAX_TOOL_ROUNDS = 4;
/** How long a bot-off thread must stay quiet before the bot auto-resumes. */
const REENABLE_AFTER_MS =
  (Number(process.env.BOT_REENABLE_HOURS) || 1) * 3_600_000;

/** Tag names on a conversation from the embedded conversation_tags(tag:tags(name)).
 *  The nested `tag` join can come back as an object or a single-element array. */
function tagNamesOf(conv: {
  conversation_tags?:
    | { tag: { name: string | null } | { name: string | null }[] | null }[]
    | null;
}): string[] {
  const out: string[] = [];
  for (const row of conv.conversation_tags ?? []) {
    const t = row.tag;
    if (!t) continue;
    for (const it of Array.isArray(t) ? t : [t]) {
      if (it?.name) out.push(it.name.toLowerCase());
    }
  }
  return out;
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: "check_doctor_roster",
    description:
      "Read the LIVE CMS doctor schedule (Etc → Schedule), per branch/shift for UP TO TWO WEEKS AHEAD, as far as the clinic has published it — HARI INI, ESOK, LUSA and the following days by weekday with their dates — including who is on duty now. Always call this before answering doctor-duty, jadual doktor, \"Dr X kerja bila?\", lusa / weekday / this-week or female-doctor availability enquiries. Copy doctor names, days and shift times exactly. If the requested date is beyond the days shown or marked \"belum diterbitkan\", a shift has no doctor recorded, or the tool fails, ask staff to confirm; never claim the bot has no CMS access.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "book_appointment",
    description:
      "Record a booking request for the clinic staff to confirm. The clinic is open 24 hours and almost everything is a WALK-IN, so this is only for a HOUSE CALL, where the clinic travels to the patient and staff must arrange a time. Everything else — ordinary care, medical checkup, health screening, ultrasound, vaccination, the weight-loss programme — needs no appointment at all: tell the patient to come in any time instead of taking their details. For a minor surgery or procedure use book_minor_surgery, not this. Call this once you have the patient's name, the branch (Dungun or Paka), and their preferred date/time. Do not call it with missing fields — ask the patient first.",
    input_schema: {
      type: "object",
      properties: {
        patient_name: { type: "string", description: "Patient's name" },
        service: {
          type: "string",
          description:
            "Service requested — in practice a house call, since every other non-procedure service is a walk-in",
        },
        branch: {
          type: "string",
          enum: ["Dungun", "Paka"],
          description: "Which branch the patient wants",
        },
        preferred_time: {
          type: "string",
          description: "Preferred date and time in the patient's own words",
        },
        extra_notes: {
          type: "string",
          description: "Any other details the patient gave (optional)",
        },
      },
      required: ["patient_name", "service", "branch", "preferred_time"],
    },
  },
  {
    name: "book_minor_surgery",
    description:
      "Record a MINOR SURGERY / PROCEDURE appointment in the clinic's TCA minor surgical list (the doctors' scheduling sheet) and flag it for staff. Use this INSTEAD of book_appointment whenever the patient asks for, or agrees to, a procedure a doctor must do on a set date: chalazion/stye removal, wart, skin tag, mole, ganglion/sebaceous cyst, lipoma removal, incision & drainage (bisul/abses), nail avulsion or ingrown toenail, cryotherapy, excision biopsy, circumcision (sunat/khatan — ONLY when send_sunat_form says its form is closed or unavailable), joint and soft-tissue injections (knee, frozen shoulder, trigger finger, plantar fasciitis, PRP), aspiration, and the like. Ask for the patient's full name, which procedure, which branch and the date/time they want before calling it.",
    input_schema: {
      type: "object",
      properties: {
        patient_name: {
          type: "string",
          description: "Patient's full name, as it should appear on the list",
        },
        procedure: {
          type: "string",
          description:
            "The procedure in the surgical list's own wording — English, capitals, e.g. CHALAZION REMOVAL, WART REMOVAL, SKIN TAG REMOVAL, NAIL AVULSION, LIPOMA REMOVAL, I&D BISUL, EXCISION BIOPSY OF MOLE, CIRCUMCISION SURGERY, KNEE INJECTION, TRIGGER FINGER INJECTION",
        },
        branch: {
          type: "string",
          enum: ["Dungun", "Paka"],
          description: "Branch where the procedure will be done",
        },
        preferred_date: {
          type: "string",
          description:
            "Appointment date as dd/mm/yyyy when the patient has given one (use today's date from the context note to resolve 'esok', 'Khamis ni'). If no date is fixed yet, put the patient's own words, e.g. 'pt nak confirm balik nanti'.",
        },
        preferred_time: {
          type: "string",
          description: "Time in the patient's own words, e.g. '10 pagi', 'lepas 5 petang'",
        },
        extra_notes: {
          type: "string",
          description:
            "Anything staff must know, kept short: which side/finger, insurance/panel question, still deciding, etc. (optional)",
        },
      },
      required: ["patient_name", "procedure", "branch", "preferred_date"],
    },
  },
  {
    name: "send_sunat_form",
    description:
      "Get the clinic's SUNAT / KHATAN (circumcision) INTEREST FORM link. Call it whenever someone wants a sunat — to book, register, reserve a slot, join a sunat programme or hear when the next one is — for one child, several, or an adult, INSTEAD of book_minor_surgery and instead of collecting names, ICs or dates in the chat. The form takes each child's name and MyKid/IC (the age is worked out from it), the address and the branch (Dungun/Paka). There is no date and no payment yet: clinic staff get back to the family by WhatsApp with the dates and how to book. Put the link it returns in your reply exactly as given, on its own line. If it says the form is closed or unavailable, do what it says.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "send_leaflet",
    description:
      "Send one of the clinic's poster/leaflet images to the patient on WhatsApp. Use when the topic matches a leaflet (prices/packages/medicine info) — send the image, then give a short text summary. At most 2 leaflets per reply; never resend one already sent in this conversation.",
    input_schema: {
      type: "object",
      properties: {
        leaflet: {
          type: "string",
          enum: Object.keys(LEAFLETS),
          description:
            "Which leaflet to send: mounjaro_packages / wegovy_packages (prices), mounjaro_info / wegovy_info (patient leaflet: how it works, side effects), flexible_payment (installments), sunat_promo (khatan), health_screening / cancer_screening / std_screening / allergy_packages (checkup packages)",
        },
      },
      required: ["leaflet"],
    },
  },
  {
    name: "lookup_medication",
    description:
      "Search the clinic's medication and supplies list (Stock → Pricing in the clinic system) by name — brand or generic, any spelling. Returns up to 8 matching items with name, generic and group. IT RETURNS NO PRICES — never quote a price for a medicine (owner, 7 Sep 2026). Call this BEFORE answering whether the clinic has a medicine/cream/inhaler/injection; if they ask what it costs, say staff will confirm the price. It does not know today's stock level. A test, scan or procedure already in your clinic facts or the live service list needs no lookup to say the clinic does it.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "The medicine name as the patient wrote it, e.g. 'panadol', 'ubat gastrik', 'ventolin inhaler', 'amlodipine'",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "alert_staff",
    description:
      "Hand the conversation to human staff. Call this when the patient asks for a human, has a medical question or complaint you must not answer, mentions emergency symptoms, or asks something outside your clinic facts (prices, unlisted panels, medicine stock). After this call, staff take over and you send one final message.",
    input_schema: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Short summary of why staff are needed",
        },
        urgency: {
          type: "string",
          enum: ["normal", "urgent"],
          description: "urgent = emergency symptoms or very distressed patient",
        },
      },
      required: ["reason", "urgency"],
    },
  },
];

/** What this clinic's bot is told and may do: Klinik Hijraa's own, or the
 *  general one with the clinic's own facts (brand-prompt.ts). */
export const systemPromptFor = () => (BRAND.home ? BOT_SYSTEM_PROMPT : brandPrompt());
export const botTools = () => (BRAND.home ? TOOLS : brandTools(TOOLS));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An inbound sticker, as the webhook stores it — see extractContent in
 *  lib/whatsapp/types.ts, which records a sticker as an image with the body
 *  "Sticker". */
const isSticker = (m: { direction: string; type: string; body: string | null }) =>
  m.direction === "inbound" && m.type === "image" && m.body === "Sticker";
const STICKER_THANKS =
  "Terima kasih atas maklum balas Tuan/Puan. Jika ada pertanyaan lain, boleh hubungi kami di sini bila-bila masa.";
const STICKER_THANKS_GAP_MS = 6 * 3_600_000;

/** Entry point — called from the webhook route via next/server `after()`. */
export async function runBotReply(trigger: BotTrigger): Promise<void> {
  try {
    if (!aiConfigured()) {
      console.log("[bot] no AI key (OPENROUTER_API_KEY / ANTHROPIC_API_KEY) — bot disabled");
      return;
    }

    const problem = brandProblem();
    if (problem) {
      console.error(`[bot] silent — this CRM is not set up yet: ${problem}`);
      return;
    }

    await sleep(BATCH_DELAY_MS);

    const supabase = createAdminClient();

    const { data: conv, error: convErr } = await supabase
      .from("conversations")
      .select(
        `id, bot_enabled,
         contact:contacts(wa_id, phone_number, name, profile_name),
         whatsapp_number:whatsapp_numbers(phone_number_id),
         conversation_tags(tag:tags(name))`,
      )
      .eq("id", trigger.conversationId)
      .maybeSingle();
    if (convErr || !conv) {
      console.error("[bot] load conversation failed:", convErr?.message);
      return;
    }

    // Internal staff chat ("staff" tag = the contact IS a clinic staff member):
    // the bot never replies here, even if the AI toggle is accidentally on.
    const convTags = tagNamesOf(conv);
    if (convTags.includes("staff") || convTags.includes("with staff")) return;

    const { data: history, error: histErr } = await supabase
      .from("messages")
      .select("wa_message_id, direction, type, body, created_at")
      .eq("conversation_id", trigger.conversationId)
      .order("created_at", { ascending: false })
      .limit(HISTORY_LIMIT);
    if (histErr || !history?.length) {
      console.error("[bot] load history failed:", histErr?.message);
      return;
    }

    // Only the run triggered by the newest message replies; older runs yield.
    // Also covers staff/bot having already replied (newest would be outbound).
    if (history[0].wa_message_id !== trigger.waMessageId) return;

    const convNumber = conv.whatsapp_number as unknown as {
      phone_number_id: string;
    };
    const extraWait = extraBatchWaitMs(convNumber.phone_number_id, history[0].body);
    if (extraWait > 0) {
      await sleep(extraWait);
      const { data: latestRow } = await supabase
        .from("messages")
        .select("wa_message_id")
        .eq("conversation_id", trigger.conversationId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      // A newer message arrived while waiting — let that run reply to the full batch.
      if (latestRow && latestRow.wa_message_id !== trigger.waMessageId) return;
    }

    // Bot is off (handed to staff / manual pause / spam). Decide whether to
    // auto-resume: stay off if this is an internal staff chat ("staff" tag —
    // the contact is a clinic staff member, never a bot conversation) or spam;
    // otherwise resume once the thread has been quiet for a while, so a
    // patient messaging again after staff went silent isn't left unanswered.
    if (conv.bot_enabled === false) {
      if (convTags.includes("spam")) return; // staff tags already returned above
      const prev = history[1]; // history[0] is this newest inbound (the trigger)
      const gapMs = prev
        ? Date.parse(history[0].created_at) - Date.parse(prev.created_at)
        : Infinity;
      if (gapMs < REENABLE_AFTER_MS) return; // staff were recently active — stay off
      await supabase
        .from("conversations")
        .update({ bot_enabled: true })
        .eq("id", trigger.conversationId);
      await supabase.from("notes").insert({
        conversation_id: trigger.conversationId,
        author_id: null,
        mentions: [],
        body: "🔄 AI auto-resumed — this chat went quiet and isn't tagged 'staff'. Tag the conversation as Staff (toolbar) if the bot should stay off here.",
      });
      console.log(
        `[bot] auto-resumed ${trigger.conversationId} (quiet ${Math.round(gapMs / 3_600_000)}h)`,
      );
    }

    // Auto-stop on spam: a flood of messages or keyboard-mash gibberish from
    // outside. Flips the bot off for this thread so it stops replying (and
    // burning API calls); staff re-enable from the toolbar if it was a real
    // patient. Runs before the Claude call so junk never triggers a reply.
    const spam = detectSpam(history);
    if (spam) {
      await flagSpam(supabase, trigger.conversationId, spam);
      return;
    }

    // A sticker is not a question. The owner's rule (2026-09-02): never
    // describe or comment on it — one plain thank-you, no emoji, and only
    // one every few hours so a run of stickers is not a run of thank-yous.
    if (isSticker(history[0])) {
      const recentThanks = history.find(
        (m) => m.direction === "outbound" && m.body === STICKER_THANKS &&
          Date.now() - Date.parse(m.created_at) < STICKER_THANKS_GAP_MS,
      );
      if (recentThanks) return;
      const contactS = conv.contact as unknown as { wa_id: string };
      const numberS = conv.whatsapp_number as unknown as { phone_number_id: string };
      const sent = await sendText(numberS.phone_number_id, contactS.wa_id, STICKER_THANKS);
      if (!sent.ok) { console.error("[bot] sticker thanks failed:", sent.error); return; }
      await supabase.from("messages").insert({
        conversation_id: trigger.conversationId, wa_message_id: sent.waMessageId ?? null,
        direction: "outbound", type: "text", body: STICKER_THANKS, status: "sent",
        sent_by: null, sent_by_bot: true, created_at: new Date().toISOString(),
      });
      return;
    }

    const messages = toClaudeMessages(history.slice().reverse());
    if (messages.length === 0) return;
    // The patient's own words, oldest first — read before converse() adds its
    // tool turns to `messages`. The duty guard checks the reply against them.
    const patientTexts = buildConversationContext(messages, Date.now()).activeHistory
      .filter((m) => m.role === "user" && typeof m.content === "string")
      .map((m) => m.content as string);

    const contact = conv.contact as unknown as {
      wa_id: string;
      phone_number: string | null;
      name: string | null;
      profile_name: string | null;
    };
    const number = conv.whatsapp_number as unknown as {
      phone_number_id: string;
    };

    const sendCtx: SendContext = {
      waId: contact.wa_id,
      phoneNumber: contact.phone_number,
      phoneNumberId: number.phone_number_id,
    };
    const runState = { sideEffect: false };
    const modelText = await converse(
      supabase,
      trigger.conversationId,
      sendCtx,
      messages,
      webChatNote(number.phone_number_id) ?? socialChatNote(number.phone_number_id),
      runState,
    );
    if (!modelText) return;

    // If the patient sent another message WHILE Claude was still thinking (and
    // no booking/alert/leaflet side-effect already fired), yield so the newer
    // message's run analyses everything together and sends one unified reply.
    if (!runState.sideEffect && socialLineOf(number.phone_number_id)?.provider !== "greviews") {
      const { data: latestNow } = await supabase
        .from("messages")
        .select("wa_message_id")
        .eq("conversation_id", trigger.conversationId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestNow && latestNow.wa_message_id !== trigger.waMessageId) {
        console.log(`[bot] yielding ${trigger.conversationId} — newer message arrived while drafting`);
        return;
      }
    }
    // A duty answer naming a doctor who is not on the rota for that clinic and
    // day is replaced with the rota itself (roster.ts, THE DUTY GUARD).
    const guarded = await guardDutyReply(patientTexts, modelText);
    // Facebook / TikTok: no "Saya Hana, pembantu AI", and always a WhatsApp link (lib/social/lines.ts)
    const socialLine = socialLineOf(number.phone_number_id);
    // a Google review: no introduction; the WhatsApp link only where the channel note asks for it (1–3★)
    const replyText = socialLine?.provider === "greviews" ? stripIntro(guarded)
      : socialLine ? withWhatsappLink(stripIntro(guarded), socialLine.clinic) : guarded;

    /* A Google review of 1–3 stars is not answered by the bot (owner's plan,
       12 Nov 2026): a reply to a complaint is public and stays there, so Hana
       writes a draft as an internal note and a person checks and posts it. */
    if (socialLine?.provider === "greviews") {
      const { data: last } = await supabase.from("messages").select("body")
        .eq("conversation_id", trigger.conversationId).eq("direction", "inbound")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      const stars = reviewStars((last as { body: string | null } | null)?.body);
      const held = stars === null || stars < REVIEW_AUTO_REPLY_MIN_STARS;
      if (held || !await mayThankByItself(socialLine.externalId, supabase)) {
        await supabase.from("notes").insert({
          conversation_id: trigger.conversationId, author_id: null, mentions: [],
          body: `💡 Suggested reply from ${BRAND.bot || "the bot"} — NOT posted (${held ? `${stars ?? "?"}★ reviews wait for a person` : "automatic thank-yous are off"}). Check it, then send it from the reply box; it goes up publicly under the review:\n\n${replyText}`,
        });
        console.log(`[bot] review draft for ${trigger.conversationId} (${stars ?? "?"}★) left as a note`);
        return;
      }
    }
    console.log(
      `[bot] reply for ${trigger.conversationId}: ${replyText.slice(0, 800)}`,
    );

    // a Facebook or Instagram post comment: privately in DM AND publicly under the comment (lib/social/send.ts)
    const socialProvider = socialLineOf(number.phone_number_id)?.provider;
    const result = socialProvider === "fbcomments" || socialProvider === "igcomments"
      ? await sendSocial(number.phone_number_id, contact.wa_id, { kind: "text", body: replyText, alsoPublic: true })
      : socialProvider === "greviews" ? await sendSocial(number.phone_number_id, contact.wa_id, { kind: "text", body: replyText, auto: true })
      : await sendText(number.phone_number_id, contact.wa_id, replyText);
    if (!result.ok) {
      console.error("[bot] WhatsApp send failed:", result.error);
      return;
    }

    const now = new Date().toISOString();
    await supabase.from("messages").insert({
      conversation_id: trigger.conversationId,
      wa_message_id: result.waMessageId ?? null,
      direction: "outbound",
      type: "text",
      body: replyText,
      status: "sent",
      sent_by: null,
      sent_by_bot: true,
      created_at: now,
    });
    // last_message_at + list preview follow from the insert (trigger
    // messages_touch_conversation) — a second update here would double the
    // realtime events the bot generates.
  } catch (err) {
    console.error("[bot] unexpected error:", err);
  }
}

/** Map stored messages to Claude turns (inbound=user, outbound=assistant). */
function toClaudeMessages(
  rows: { direction: string; type: string; body: string | null; created_at?: string }[],
): DatedMessage[] {
  const turns: DatedMessage[] = [];
  for (const m of rows) {
    const text =
      m.body?.slice(0, 1500) || (m.type !== "text" ? `[${m.type}]` : "");
    if (!text) continue;
    turns.push({
      role: m.direction === "inbound" ? "user" : "assistant",
      content: text,
      sentAt: m.created_at,
    });
  }
  // The API requires the first turn to be from the user.
  while (turns.length && turns[0].role !== "user") turns.shift();
  return turns;
}

/** Malaysian date line handed to Claude on every call (see `system` below). */
function todayNote(): string {
  const { day, month, year } = malaysiaToday();
  const weekday = new Intl.DateTimeFormat("ms-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    weekday: "long",
  }).format(new Date());
  const dd = String(day).padStart(2, "0");
  const mm = String(month).padStart(2, "0");
  return (
    `TODAY (waktu Malaysia): ${weekday}, ${dd}/${mm}/${year}, ${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date())} MYT. ` +
    `Use it to turn "esok", "lusa" or "Khamis ni" into a real dd/mm/yyyy date, ` +
    `and always repeat the exact date back to the patient when you book something.`
  );
}

/** Run the Claude conversation, executing tool calls, until a final text. */
async function converse(
  supabase: Admin,
  conversationId: string,
  sendCtx: SendContext,
  messages: DatedMessage[],
  channelNote: string | null = null,
  runState?: { sideEffect: boolean },
  test?: BotTest,
): Promise<string | null> {
  const context = buildConversationContext(messages, Date.now());
  messages = context.messages as Anthropic.MessageParam[];
  // The clinic's live price list (Stock → Pricing in the CMS), appended to
  // the cached block. It changes at most hourly, so it rides inside the cache
  // rather than invalidating it; empty when CMS_URL is not configured.
  const prices = await pricingSection();
  // the patient's own messages, for the rota tool (only the clinic they named)
  const patientTexts = context.activeHistory
    .filter((m) => m.role === "user" && typeof m.content === "string")
    .map((m) => m.content as string);
  // The owner's live rules from the CRM (bot-rules.ts), LAST so they win.
  const { text: rules, flyers } = test ? { text: test.rules, flyers: test.flyers } : await botRules(supabase, lineBranch(sendCtx.phoneNumberId));
  const tools = flyers.length ? [...botTools(), flyerTool(flyers)] : botTools();
  let flyersSent = 0;
  const systemText = systemPromptFor() + (prices ? `

${prices}` : "") + (rules ? `

${rules}` : "");

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    // OpenRouter (Haiku 5.5) when OPENROUTER_API_KEY is set; the model named
    // here is only the Anthropic fallback (model.ts).
    const response = await createMessage({
      model: "claude-sonnet-5",
      max_tokens: 1536,
      system: [
        {
          type: "text",
          text: systemText,
          cache_control: { type: "ephemeral" },
        },
        // Today's date, so "esok"/"Khamis ni" can become a real date for the
        // surgical list. Kept in its own block AFTER the cached one: the big
        // prompt stays cacheable, only this short line changes daily.
        { type: "text", text: [todayNote(), context.note, channelNote].filter(Boolean).join("\n\n") },
      ],
      tools,
      tool_choice: round === MAX_TOOL_ROUNDS ? { type: "none" } : { type: "auto" },
      messages,
    });

    if (response.stop_reason === "refusal") {
      if (test) { test.did.push("Would pass this chat to your staff (the AI declined to answer)"); return null; }
      console.warn("[bot] Claude refused; handing off to staff");
      await alertStaff(supabase, conversationId, {
        reason: "AI could not answer this conversation (safety refusal)",
        urgency: "normal",
      });
      return null;
    }

    const toolUses = response.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
    );

    if (response.stop_reason !== "tool_use" && toolUses.length === 0) {
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return text || null;
    }

    if (round === MAX_TOOL_ROUNDS || toolUses.length === 0) break;

    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const tool of toolUses) {
      if (["book_appointment", "book_minor_surgery", "send_leaflet", "send_flyer", "alert_staff"].includes(tool.name)) {
        if (runState) runState.sideEffect = true;
      }
      const output = tool.name === "send_flyer" ? (++flyersSent > 2 ? "Flyer limit for this reply reached — answer in text." : await sendFlyer(supabase, conversationId, sendCtx, tool, flyers, test))
        : test ? await pretendTool(tool, test, patientTexts)
        : await executeTool(supabase, conversationId, sendCtx, tool, isPekaB40Enquiry(context.activeHistory as Anthropic.MessageParam[]), patientTexts);
      results.push({
        type: "tool_result",
        tool_use_id: tool.id,
        content: output,
      });
    }
    messages.push({ role: "user", content: results });
  }

  console.warn("[bot] tool-round limit reached without final text");
  return null;
}

/* The sunat INTEREST form (owner, 3 Nov 2026) — the same CMS link the WhatsApp
   fleet sends (CMS Operation → Marketing → Sunathon: the interest list staff
   later send a programme's booking form from). A WhatsApp chat's link carries
   its number so the parent is not asked again; the web chat has no number, so
   the form asks for one. No date and no fee at this stage. While the CMS has
   the form switched off — or cannot be reached — the bot books a sunat as it
   always did. While the Sunathon tab says FULLY BOOKED (owner, 17 Nov 2026:
   "new booking currently closed (fully booked) until further notice") nothing
   is booked; an open interest form becomes the list for the next programme. */
const SUNAT_FULL =
  "SUNAT IS FULLY BOOKED: new sunat/khatan bookings are CLOSED until further notice. Do NOT book it (no book_minor_surgery), do NOT send the sunat poster, do NOT collect names, ICs or dates, and do not promise a date. Tell the patient kindly that the sunat programme is fully booked and new bookings are closed until further notice; the clinic will announce when bookings open again.";

/** Fully booked? Asked only for the sunat poster — no link is made. */
async function sunatFull(): Promise<boolean> {
  const base = (process.env.CMS_URL ?? "").replace(/\/$/, "");
  const token = process.env.CMS_REMINDER_TOKEN ?? "";
  if (!base || !token) return false;
  try {
    const res = await fetch(`${base}/api/bot/sunat-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-reminder-token": token },
      body: JSON.stringify({ peek: true, bot: "crm" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    return ((await res.json()) as { full?: boolean }).full === true;
  } catch {
    return false;
  }
}

async function sunatFormLink(sendCtx: SendContext): Promise<string> {
  const asBefore = (why: string) =>
    `${why} Handle it as before: record a sunat request with book_minor_surgery (CIRCUMCISION SURGERY) once you have the name, branch and preferred date, and tell the patient staff will confirm.`;
  const base = (process.env.CMS_URL ?? "").replace(/\/$/, "");
  const token = process.env.CMS_REMINDER_TOKEN ?? "";
  if (!base || !token) return asBefore("The sunat interest form is not connected here.");
  const web = webClinicOf(sendCtx.phoneNumberId);
  const social = socialLineOf(sendCtx.phoneNumberId);
  try {
    const res = await fetch(`${base}/api/bot/sunat-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-reminder-token": token },
      body: JSON.stringify({
        phone: web ? "" : (sendCtx.phoneNumber ?? ""),
        bot: web ? `webchat-${web.branch}` : social ? `${social.provider}-${social.branch}` : "crm-whatsapp",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = (await res.json()) as { open?: boolean; full?: boolean; url?: string };
    if (r.full && (!r.open || !r.url)) return SUNAT_FULL;
    if (!r.open || !r.url) return asBefore("The sunat interest form is CLOSED right now.");
    if (r.full) {
      return `${SUNAT_FULL}\nINTEREST FORM FOR THE NEXT PROGRAMME: ${r.url}\n`
        + "Give the patient this link EXACTLY as written, on its own line, and say they can fill it in if they are interested in the next programme — clinic staff will contact them by WhatsApp when bookings open again.";
    }
    return `SUNAT INTEREST FORM LINK: ${r.url}\n`
      + "Give the patient this link EXACTLY as written, on its own line, and say: fill in each child's name and MyKid/IC, the address and the branch — one form for several children. There is no date and no payment yet: clinic staff will get back to them by WhatsApp with the dates and how to book. Do not ask for their details in the chat, and do not promise a date or a slot.";
  } catch (err) {
    console.warn("[bot] sunat form link failed:", err);
    return asBefore("The sunat interest form cannot be reached right now.");
  }
}

/** The Bot page's test chat: the rules to try, and what the bot would have done. */
export interface BotTest { rules: string; flyers: Flyer[]; did: string[]; pictures: string[] }

/** The website chat's bot answering an admin on the Bot page. The same
 *  instructions, prices, rota and duty guard as a patient gets, but nothing is
 *  saved, sent or booked and no staff are alerted (pretendTool). */
export async function testBotReply(
  clinic: string,
  turns: { from: "patient" | "bot"; text: string }[],
  rules: string,
  flyers: Flyer[] = [],
): Promise<{ reply: string | null; did: string[]; pictures: string[] }> {
  const test: BotTest = { rules, flyers, did: [], pictures: [] };
  const line = WEB_CLINICS[clinic].phoneNumberId;
  const at = Date.now();
  const messages = toClaudeMessages(turns.map((t, i) => ({
    direction: t.from === "patient" ? "inbound" : "outbound", type: "text", body: t.text,
    created_at: new Date(at - (turns.length - i) * 1000).toISOString(),
  })));
  if (!messages.length) return { reply: null, did: [], pictures: [] };
  const patientTexts = turns.filter((t) => t.from === "patient").map((t) => t.text);
  const text = await converse(createAdminClient(), "test", { waId: "test", phoneNumberId: line }, messages, webChatNote(line), undefined, test);
  return { reply: text ? await guardDutyReply(patientTexts, text) : null, did: test.did, pictures: test.pictures };
}

/** A flyer from the Bot page. One already in this chat is not sent again. */
async function sendFlyer(
  supabase: Admin, conversationId: string, sendCtx: SendContext, tool: Anthropic.ToolUseBlock, flyers: Flyer[], test?: BotTest,
): Promise<string> {
  const flyer = flyers.find((f) => f.id === Number((tool.input as { flyer?: unknown }).flyer));
  if (!flyer) return "There is no such flyer — answer in text.";
  if (test) {
    test.did.push(`Would send the flyer "${flyer.title}"`);
    test.pictures.push(...flyer.urls);
    return "Flyer sent to the patient. Continue with a short text answer.";
  }
  try {
    const { data: had } = await supabase.from("messages").select("id")
      .eq("conversation_id", conversationId).in("media_url", flyer.urls).limit(1);
    if (had?.length) return "That flyer was already sent earlier in this conversation — do not resend it; answer in text.";
    for (const [i, url] of flyer.urls.entries()) {
      const result = await sendImage(sendCtx.phoneNumberId, sendCtx.waId, url, i ? undefined : flyer.title || undefined);
      if (!result.ok) {
        console.error("[bot] flyer send failed:", result.error);
        return i ? "Part of the flyer was sent. Continue with a short text answer." : "Sending the picture failed — continue with a text-only answer.";
      }
      await supabase.from("messages").insert({
        conversation_id: conversationId, wa_message_id: result.waMessageId ?? null, direction: "outbound", type: "image",
        body: `📄 ${flyer.title || "Flyer"}`, media_url: url, status: "sent", sent_by: null, sent_by_bot: true, created_at: new Date().toISOString(),
      });
    }
    return "Flyer sent to the patient. Continue with a short text answer.";
  } catch (err) {
    console.error("[bot] flyer failed:", err);
    return "Sending the picture failed — continue with a text-only answer.";
  }
}

/** A tool call in a test: lookups are real, everything that would reach a
 *  patient, staff or a list only says what it would have done. */
async function pretendTool(tool: Anthropic.ToolUseBlock, test: BotTest, patientTexts: string[]): Promise<string> {
  const input = tool.input as Record<string, string | undefined>;
  if (!botTools().some((t) => t.name === tool.name)) return `Unknown tool: ${tool.name}`;
  if (tool.name === "check_doctor_roster") {
    return (await scopedRosterText(patientTexts)) ?? "The doctor schedule could not be verified right now — ask staff to confirm with alert_staff. Do not guess a doctor.";
  }
  if (tool.name === "lookup_medication") return lookupMedication(input.query ?? "");
  if (tool.name === "alert_staff") {
    if (input.urgency !== "urgent" && houseCallBlocked(test.rules, input.reason)) return HOUSE_CALL_REFUSAL;
    test.did.push(`Would alert your staff${input.urgency === "urgent" ? " as URGENT" : ""}: ${input.reason ?? ""}`);
    return "Staff have been alerted and will take over this conversation. Send the patient one final message now.";
  }
  if (tool.name === "book_appointment" || tool.name === "book_minor_surgery") {
    if (tool.name === "book_appointment" && houseCallBlocked(test.rules, input.service, input.extra_notes)) return HOUSE_CALL_REFUSAL;
    test.did.push(`Would record a booking request: ${[input.patient_name, input.service ?? input.procedure, input.branch, input.preferred_date, input.preferred_time].filter(Boolean).join(", ")}`);
    return "Booking recorded. Staff will confirm the slot with the patient soon.";
  }
  if (tool.name === "send_leaflet") {
    test.did.push(`Would send the poster "${input.leaflet ?? ""}"`);
    return "Leaflet image sent to the patient. Now send a short text follow-up.";
  }
  test.did.push(tool.name === "send_sunat_form" ? "Would give the sunat interest form link" : `Would use ${tool.name}`);
  return "This is a test chat: no real link is made. Write the reply as usual and put [link] where the form's link goes.";
}

async function executeTool(
  supabase: Admin,
  conversationId: string,
  sendCtx: SendContext,
  tool: Anthropic.ToolUseBlock,
  freeScreening = false,
  patientTexts: string[] = [],
): Promise<string> {
  try {
    const input = tool.input as Record<string, string | undefined>;
    console.log(`[bot] tool ${tool.name}:`, JSON.stringify(input));
    // a tool this clinic does not have (posters, the sunat form, the surgery list)
    if (!botTools().some((t) => t.name === tool.name)) return `Unknown tool: ${tool.name}`;
    if (tool.name === "check_doctor_roster") {
      const roster = await scopedRosterText(patientTexts);
      return roster
        ? `DUTY SCHEDULE (live from CMS Etc → Schedule; relay the requested branch and shift exactly):\n${roster}`
        : "The doctor schedule could not be verified right now — ask staff to confirm with alert_staff. Do not guess a doctor or say this bot has no CMS access. This tool normally reads the live CMS schedule.";
    }
    if (tool.name === "lookup_medication") {
      return await lookupMedication(input.query ?? "");
    }
    if (tool.name === "send_sunat_form") {
      return await sunatFormLink(sendCtx);
    }
    if (tool.name === "send_leaflet") {
      if (freeScreening && input.leaflet === "health_screening") {
        return "Do not send the paid RM100–200 checkup poster for PeKa B40. Explain the eligible recipient's FREE screening, eligibility link and five tests; NO FASTING is required.";
      }
      const leaflet = LEAFLETS[input.leaflet ?? ""];
      if (!leaflet) return `Unknown leaflet: ${input.leaflet}`;
      // the sunat promo poster invites a booking — not while sunat is fully booked
      if (input.leaflet === "sunat_promo" && (await sunatFull())) {
        return `The sunat poster was NOT sent. ${SUNAT_FULL} You may still give the price if asked (clamp or laser, same price).`;
      }
      const url = `${publicBase()}/leaflets/${leaflet.file}`;
      const result = await sendImage(
        sendCtx.phoneNumberId,
        sendCtx.waId,
        url,
        leaflet.caption,
      );
      if (!result.ok) {
        console.error("[bot] leaflet send failed:", result.error);
        return "Sending the image failed — continue with a text-only answer.";
      }
      const now = new Date().toISOString();
      await supabase.from("messages").insert({
        conversation_id: conversationId,
        wa_message_id: result.waMessageId ?? null,
        direction: "outbound",
        type: "image",
        body: `📄 ${leaflet.caption}`,
        media_url: url,
        status: "sent",
        sent_by: null,
        sent_by_bot: true,
        created_at: now,
      });
      // conversation row is updated by messages_touch_conversation
      return "Leaflet image sent to the patient. Now send a short text follow-up.";
    }
    if (tool.name === "book_appointment") {
      const rules = await botRulesSection(supabase, lineBranch(sendCtx.phoneNumberId));
      if (houseCallBlocked(rules, input.service, input.extra_notes)) return HOUSE_CALL_REFUSAL;
      const body =
        `📅 Booking request (via AI bot)\n` +
        `Name: ${input.patient_name}\n` +
        `Service: ${input.service}\n` +
        `Branch: ${input.branch ?? "?"}\n` +
        `Preferred time: ${input.preferred_time}` +
        (input.extra_notes ? `\nNotes: ${input.extra_notes}` : "");
      await supabase.from("notes").insert({
        conversation_id: conversationId,
        author_id: null,
        body,
        mentions: [],
      });
      await addTag(supabase, conversationId, "booking", "#0ea5e9");
      await recordBookingStage(supabase, conversationId);
      return "Booking recorded. Staff will confirm the slot with the patient soon.";
    }
    if (tool.name === "book_minor_surgery") {
      const sheet = await addToTcaList({
        patientName: input.patient_name ?? "",
        procedure: input.procedure ?? "",
        branch: input.branch ?? "",
        dateText: input.preferred_date ?? "",
        timeText: input.preferred_time,
        notes: input.extra_notes,
        phone: sendCtx.phoneNumber ?? undefined,
      });
      const sheetLine = sheet.ok
        ? `✅ Added to the TCA minor surgical list → tab "${sheet.tab}"\n${sheet.url}`
        : sheet.disabled
          ? "⚠️ TCA Google Sheet not connected (GOOGLE_SERVICE_ACCOUNT_JSON / TCA_SHEET_ID missing) — add this row by hand."
          : `⚠️ Could not write to the TCA sheet (${sheet.error}) — add this row by hand.`;
      const body =
        `🔪 Minor surgery / procedure request (via AI bot)\n` +
        `Name: ${input.patient_name}\n` +
        `Procedure: ${input.procedure}\n` +
        `Branch: ${input.branch ?? "?"}\n` +
        `Date: ${input.preferred_date}\n` +
        `Time: ${input.preferred_time ?? "-"}` +
        (input.extra_notes ? `\nNotes: ${input.extra_notes}` : "") +
        `\n\n${sheetLine}`;
      await supabase.from("notes").insert({
        conversation_id: conversationId,
        author_id: null,
        body,
        mentions: [],
      });
      const msCat = MINOR_SURGERY_BY_KEY[
        classifyMinorSurgery(`${input.procedure ?? ""} ${input.extra_notes ?? ""}`)
      ];
      await addTag(supabase, conversationId, "minor-surgery", "#0d9488");
      await addTag(supabase, conversationId, msCat.tag, msCat.color);
      await addTag(supabase, conversationId, "booking", "#0ea5e9");
      await recordBookingStage(supabase, conversationId);
      return "Recorded in the minor surgical list. Tell the patient staff will confirm the doctor and the exact slot with them here.";
    }
    if (tool.name === "alert_staff") {
      // emergencies always reach staff, whatever the reason mentions
      if (input.urgency !== "urgent") {
        const rules = await botRulesSection(supabase, lineBranch(sendCtx.phoneNumberId));
        if (houseCallBlocked(rules, input.reason)) return HOUSE_CALL_REFUSAL;
      }
      await alertStaff(supabase, conversationId, {
        reason: input.reason ?? "Patient needs staff",
        urgency: input.urgency === "urgent" ? "urgent" : "normal",
      });
      return "Staff have been alerted and will take over this conversation. Send the patient one final message now.";
    }
    return `Unknown tool: ${tool.name}`;
  } catch (err) {
    console.error("[bot] tool execution failed:", err);
    return `Tool failed — apologise and direct the patient to call ${(BRAND.clinics[0]?.whatsapp ?? "the clinic").replace(/ /g, "")}.`;
  }
}

async function alertStaff(
  supabase: Admin,
  conversationId: string,
  { reason, urgency }: { reason: string; urgency: "normal" | "urgent" },
): Promise<void> {
  await supabase.from("notes").insert({
    conversation_id: conversationId,
    author_id: null,
    body:
      (urgency === "urgent" ? "🚨 URGENT — " : "🤖 ") +
      `AI bot handed off to staff.\nReason: ${reason}`,
    mentions: [],
  });
  await addTag(
    supabase,
    conversationId,
    urgency === "urgent" ? "urgent" : "needs-staff",
    urgency === "urgent" ? "#ef4444" : "#f59e0b",
  );
  // Staff own the thread from here; the toolbar toggle re-enables the bot.
  await supabase
    .from("conversations")
    .update({ bot_enabled: false, status: "open" })
    .eq("id", conversationId);
}

/**
 * One keyboard-mash / gibberish message, e.g. "Cdbsbsj", "Dhdghdgdjdrhdf".
 * Heuristic: a short, punctuation-free, number-free blob of ≤3 words whose
 * letters are almost all consonants. Malay/English is vowel-rich, so real short
 * replies ("Salam", "Ok", "Assalamualaikum", "Baik") stay well clear.
 */
function isJunk(body: string | null): boolean {
  const t = (body ?? "").trim();
  if (t.length < 5) return false; // too short to judge
  if (/\d/.test(t) || /[?!]/.test(t)) return false; // numbers/questions = real intent
  if (t.split(/\s+/).length > 3) return false; // a real phrase/sentence
  const letters = t.replace(/[^a-z]/gi, "");
  if (letters.length < 5) return false;
  const vowels = (letters.match(/[aeiou]/gi) ?? []).length;
  return vowels / letters.length < 0.25; // almost no vowels = mash
}

/**
 * Is this conversation being spammed from outside? Trips on a rapid flood of
 * inbound messages, or several recent gibberish messages. Conservative on
 * purpose (needs a clear pattern) so genuine patients are never auto-silenced.
 */
function detectSpam(
  rows: { direction: string; body: string | null; created_at: string }[],
): "flood" | "gibberish" | null {
  const inbound = rows.filter((r) => r.direction === "inbound");
  const now = Date.now();
  const recent = inbound.filter(
    (r) => now - new Date(r.created_at).getTime() < 5 * 60_000,
  );
  if (recent.length >= 10) return "flood";
  const junk = inbound.slice(0, 6).filter((r) => isJunk(r.body)).length;
  if (junk >= 3) return "gibberish";
  return null;
}

/** Auto-pause the bot on a spammy thread: note + `spam` tag + bot_enabled off. */
async function flagSpam(
  supabase: Admin,
  conversationId: string,
  kind: string,
): Promise<void> {
  await supabase.from("notes").insert({
    conversation_id: conversationId,
    author_id: null,
    mentions: [],
    body: `🚫 AI auto-paused — spam/junk messages detected (${kind}). If this is a real patient, turn the AI back on from the toolbar.`,
  });
  await addTag(supabase, conversationId, "spam", "#64748b");
  await supabase
    .from("conversations")
    .update({ bot_enabled: false })
    .eq("id", conversationId);
  console.log(`[bot] spam auto-pause (${kind}) for ${conversationId}`);
}

async function addTag(
  supabase: Admin,
  conversationId: string,
  name: string,
  color: string,
): Promise<void> {
  const { data: tag } = await supabase
    .from("tags")
    .upsert({ name, color }, { onConflict: "name" })
    .select("id")
    .single();
  if (tag) {
    await supabase
      .from("conversation_tags")
      .upsert({ conversation_id: conversationId, tag_id: tag.id });
  }
}
