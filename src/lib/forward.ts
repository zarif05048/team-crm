// Forwarding a message to other chats (owner, 29 Dec 2026: "forward message to
// other contacts in the crm just like in whatsapp"). What of a message can be
// forwarded, and as what. Pure — the chat screen, the server action and the
// tests all read it.

/** WhatsApp's own limit: five chats at a time. It also keeps the clinic's bot
 *  lines from sending in bulk, which is what gets a number banned. */
export const MAX_FORWARD_CHATS = 5;
export const MAX_FORWARD_MESSAGES = 10;

/** The WhatsApp bot lines can send a picture or file from the reply queue only
 *  from bot version 165 on (29 Dec 2026); an older one would send its words
 *  alone. Turn this off if the lines are ever put back to one before that.
 *  Nothing is copied into Supabase: a picture goes by the address it already
 *  has, a patient's own file straight from WhatsApp, as sharp as it came. */
export const BOT_LINES_SEND_FILES: boolean = true;
export const NO_FILES_YET = "Photos and files can't go out on the clinic's WhatsApp lines from here yet.";

export type ForwardContent =
  | { kind: "text"; body: string }
  | { kind: "image"; url: string; caption: string }
  /** A photo, voice note, video or document sent on WhatsApp: the CRM never
   *  stores those, only the bot line that received it can send it again. */
  | { kind: "original"; type: string; waId: string; caption: string };

export interface ForwardSource {
  type: string;
  body: string | null;
  media_url: string | null;
  /** left out by the chat screen, which does not load it */
  wa_message_id?: string | null;
}

/** The words the bot lines store for a file sent without any (bots index.js). */
const WA_FILE_NOTES = ["📷 [Imej/media]", "📱 [Media dihantar dari telefon]"];
const WA_FILE_TYPES = ["image", "video", "audio", "document"];
/** What stands in for something Messenger or Instagram did not hand over (social/events.ts). */
const NOT_HANDED_OVER = /^(🎥 Video|🎙️ Voice message|📄 Document|📍 Location|📸 Mentioned in a story|💬 Comment — open Facebook to read it|\[Unsupported message.*\])$/;

export const isFileNote = (body: string | null | undefined) => WA_FILE_NOTES.includes((body ?? "").trim());

/** A file the CRM only knows of: on a bot line, with no picture stored here. */
export const isWhatsappFile = (m: ForwardSource, botLine: boolean) =>
  botLine && !m.media_url && (WA_FILE_TYPES.includes(m.type) || isFileNote(m.body));

/** What a message is forwarded as, or — a string — why it cannot be. */
export function forwardContent(m: ForwardSource, botLine: boolean): ForwardContent | string {
  const body = (m.body ?? "").trim();
  if (body === "🚫 Comment deleted" || body === "🚫 Message unsent") return "Its writer took this message back.";
  if (body === "Sticker" || body === "[Sticker]") return "Stickers can't be forwarded.";
  if (m.type === "template") return "Templates can't be forwarded.";
  // one patient's result must never reach another by a slip of the finger
  if (body.startsWith("📄 Keputusan makmal")) return "Lab reports are locked to their own patient and can't be forwarded.";
  if (isWhatsappFile(m, botLine)) {
    if (!BOT_LINES_SEND_FILES) return NO_FILES_YET;
    if (m.wa_message_id === null) return "This file has not reached WhatsApp, so it can't be forwarded.";
    return { kind: "original", type: WA_FILE_TYPES.includes(m.type) ? m.type : "image", waId: m.wa_message_id ?? "", caption: isFileNote(body) ? "" : body };
  }
  if (m.media_url) return { kind: "image", url: m.media_url, caption: body === "📷 Photo" ? "" : body.replace(/^📄\s*/, "") };
  if (NOT_HANDED_OVER.test(body)) return "This file is only in the app it was sent on.";
  const text = body.replace(/^💬 Public reply:\s*/, "");
  return text ? { kind: "text", body: text } : "There is nothing in this message to forward.";
}

/** One line saying what goes, for the preview. */
export function forwardPreview(c: ForwardContent): string {
  if (c.kind === "text") return c.body;
  const what = c.kind === "image" ? "📷 Picture" : ({ image: "📷 Photo", video: "🎥 Video", audio: "🎙️ Voice note", document: "📄 Document" } as Record<string, string>)[c.type] ?? "📎 File";
  return c.caption ? `${what} · ${c.caption}` : what;
}

/** Threads a private message cannot be forwarded into: a Google review has one
 *  public reply, a post comment one private message. Takes the line's
 *  phone_number_id or the contact's wa_id — both carry the channel. */
export const takesForwards = (id: string) => !/^(gr|fbc|igc):/.test(id);
