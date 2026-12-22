// Google web chat — the clinic's own chat page, no WhatsApp involved.
//
// The owner's ask (2026-10-27): a patient tapping the clinic's link on Google
// lands in this CRM directly, so new enquiries stop depending on a WhatsApp
// number that Meta can restrict. One page per clinic (/chat/dungun,
// /chat/paka); nothing asked of the patient first — no name, no phone.
//
// It rides on the existing tables, the same way the clinic bot lines do with
// their "unofficial:" prefix:
//   · each clinic's page is a row in whatsapp_numbers, phone_number_id
//     "web:dungun" / "web:paka", created on the first message
//   · each visitor is a contact whose wa_id is "web:<their session id>"
//   · each message's wa_message_id is "web:<id the page gave it>", so a resend
//     after a dropped connection is the same message, not a second one
// "Sending" to a web visitor is just storing the message: the page reads its
// own thread every few seconds (see app/api/webchat).
//
// The session id is a random UUID kept in the visitor's browser. Whoever holds
// it can read that one conversation and nothing else.

import { createAdminClient } from "@/lib/supabase/admin";
import { BRAND } from "@/lib/brand";

type Admin = ReturnType<typeof createAdminClient>;

export const WEB_PREFIX = "web:";

interface WebLine { phoneNumberId: string; displayName: string; clinic: string; branch: string; site: string }
/** One page per clinic of lib/brand.ts.
 *  site: where the chat page's back arrow leads when there is no page to go back to */
export const WEB_CLINICS: Record<string, WebLine> = Object.fromEntries(BRAND.clinics.map((c) => [c.key, {
  phoneNumberId: `${WEB_PREFIX}${c.key}`, displayName: `Google Chat · ${c.branch}`, clinic: c.clinic, branch: c.branch, site: c.site,
}]));
export type WebClinic = string;

export const isWebClinic = (s: string): s is WebClinic => Object.hasOwn(WEB_CLINICS, s);
/** A web-chat line (the clinic's page) or a web visitor (contact wa_id). */
export const isWeb = (id: string | null | undefined) => !!id && id.startsWith(WEB_PREFIX);

/** Which clinic a web line belongs to, from its phone_number_id. */
export function webClinicOf(phoneNumberId: string | null | undefined): WebLine | null {
  const key = (phoneNumberId ?? "").slice(WEB_PREFIX.length);
  return isWeb(phoneNumberId) && isWebClinic(key) ? WEB_CLINICS[key] : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isSessionId = (s: unknown): s is string => typeof s === "string" && UUID_RE.test(s);

/** Longest message a visitor may send, and how many in a short burst. */
export const MAX_BODY = 1000;
export const BURST_LIMIT = 8;
export const BURST_WINDOW_MS = 60_000;

/** The conversation for this visitor on this clinic's page, if it exists yet. */
export async function findWebConversation(admin: Admin, clinic: WebClinic, session: string) {
  const { data } = await admin
    .from("conversations")
    .select("id, contact:contacts!inner(wa_id), whatsapp_number:whatsapp_numbers!inner(phone_number_id)")
    .eq("contact.wa_id", WEB_PREFIX + session)
    .eq("whatsapp_number.phone_number_id", WEB_CLINICS[clinic].phoneNumberId)
    .maybeSingle();
  return data ? (data.id as string) : null;
}

/* Where the visitor found the chat link (owner, 9 Nov 2026: "which channel
   brings patients"). Each place the link is posted carries ?src=… — the Google
   profile, the websites' buttons, the Facebook/Instagram/TikTok bios — and the
   thread is tagged with it, so the inbox shows the source on every chat. The
   page remembers the FIRST source it was opened from (web-chat.tsx), so a
   patient who comes back through a plain link keeps the original credit.
   No ?src (or an unknown one) = the Google profile, as before this existed. */
export const WEB_SOURCES = {
  google: { tag: "google", color: "#f59e0b", label: "Google" },
  website: { tag: "website", color: "#0d9488", label: "Website" },
  facebook: { tag: "facebook", color: "#1877f2", label: "Facebook" },
  instagram: { tag: "instagram", color: "#e1306c", label: "Instagram" },
  tiktok: { tag: "tiktok", color: "#111827", label: "TikTok" },
} as const;
export type WebSource = keyof typeof WEB_SOURCES;
const SOURCE_ALIASES: Record<string, WebSource> = {
  google: "google", maps: "google", gbp: "google",
  website: "website", web: "website", site: "website",
  facebook: "facebook", fb: "facebook",
  instagram: "instagram", ig: "instagram",
  tiktok: "tiktok", tt: "tiktok",
};
/** A known source from a ?src= value, or null. */
export function webSource(v: unknown): WebSource | null {
  if (typeof v !== "string") return null;
  return SOURCE_ALIASES[v.trim().toLowerCase()] ?? null;
}

/** Find or create line → contact → conversation for a visitor's first message. */
export async function ensureWebConversation(
  admin: Admin, clinic: WebClinic, session: string, source: WebSource | null = null,
): Promise<string> {
  const src = WEB_SOURCES[source ?? "google"];
  const c = WEB_CLINICS[clinic];

  let { data: line } = await admin
    .from("whatsapp_numbers")
    .select("id")
    .eq("phone_number_id", c.phoneNumberId)
    .maybeSingle();
  if (!line) {
    const { data: createdLine, error: lineErr } = await admin
      .from("whatsapp_numbers")
      .upsert(
        { phone_number_id: c.phoneNumberId, display_name: c.displayName, phone_display: "Web chat (Google)" },
        { onConflict: "phone_number_id", ignoreDuplicates: false },
      )
      .select("id")
      .single();
    if (lineErr || !createdLine) throw new Error(`web line: ${lineErr?.message}`);
    line = createdLine;
  }

  const waId = WEB_PREFIX + session;
  let { data: contact } = await admin.from("contacts").select("id").eq("wa_id", waId).maybeSingle();
  if (!contact) {
    // Staff need something to call the thread; they can rename it once the
    // patient gives a name.
    const { data: created, error } = await admin
      .from("contacts")
      .insert({ wa_id: waId, name: `Pelawat ${src.label} ${session.slice(0, 4).toUpperCase()}` })
      .select("id")
      .single();
    if (error || !created) throw new Error(`web contact: ${error?.message}`);
    contact = created;
  }

  const { data: conv } = await admin
    .from("conversations")
    .select("id")
    .eq("contact_id", contact.id)
    .eq("whatsapp_number_id", line.id)
    .maybeSingle();
  if (conv) return conv.id as string;
  const { data: newConv, error: convErr } = await admin
    .from("conversations")
    .insert({ contact_id: contact.id, whatsapp_number_id: line.id })
    .select("id")
    .single();
  if (convErr || !newConv) throw new Error(`web conversation: ${convErr?.message}`);
  await tagConversation(admin, newConv.id as string, src.tag, src.color);
  return newConv.id as string;
}

async function tagConversation(admin: Admin, conversationId: string, name: string, color: string) {
  const { data: tag } = await admin.from("tags").upsert({ name, color }, { onConflict: "name" }).select("id").single();
  if (tag) await admin.from("conversation_tags").upsert({ conversation_id: conversationId, tag_id: tag.id });
}

/** A line for the bot's system prompt when the thread is a web chat. */
export function webChatNote(phoneNumberId: string | null | undefined): string | null {
  const c = webClinicOf(phoneNumberId);
  if (!c) return null;
  return (
    `CHANNEL: this is the clinic's own WEB CHAT page for ${c.clinic}, reached from the clinic website, Google Search/Maps or a booking link — NOT WhatsApp. ` +
    `A browser visit does not supply a phone number or prove who the visitor is. Do not infer one from a session ID, Google referral, name or existing clinic records. Assume they are asking about the ${c.branch} branch unless they say otherwise. ` +
    `The enquiry and messages are already saved in the CRM, and staff can reply on this same page. Do NOT ask for a phone number or make one a condition of a booking request or staff handoff. Collect only the booking details required by the relevant tool, reusing anything already given in the conversation. ` +
    `Never claim a phone number was automatically obtained or that staff will call or WhatsApp unless the visitor has provided a suitable contact number and requested that follow-up. Do not tell them to "reply on WhatsApp"; they can keep chatting right here. Staff replies are available when they keep this page open or return in the same browser; do not promise contact after they leave.`
  );
}
