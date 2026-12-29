"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendImage, sendText, sendTemplate } from "@/lib/whatsapp/send";
import { addToTcaList } from "@/lib/sheets/tca";
import { isWindowOpen, type LeadStage } from "@/lib/types";
import { MINOR_SURGERY_TAG, PIPELINES, isPipelineKey, type PipelineKey } from "@/lib/data/conversations";
import {
  classifyMinorSurgery,
  isMinorSurgeryCategory,
  MINOR_SURGERY_BY_KEY,
  MINOR_SURGERY_SUBTAG_NAMES,
  minorSurgeryCategoryFromLabel,
  type MinorSurgeryCategory,
} from "@/lib/minor-surgery";
import { changeNote, noteAndTag } from "@/lib/tag-people";
import { recordBookingStage } from "@/lib/pipeline-booking";
import { isWeb } from "@/lib/webchat";
import { SOCIAL, socialLineOf, socialWindowOpen, windowClosedNote } from "@/lib/social/lines";
import { sendSocial } from "@/lib/social/send";
import {
  BOT_LINES_SEND_FILES,
  forwardContent,
  MAX_FORWARD_CHATS,
  MAX_FORWARD_MESSAGES,
  NO_FILES_YET,
  takesForwards,
  type ForwardContent,
  type ForwardSource,
} from "@/lib/forward";

export type SendState = { ok: boolean; error?: string; conversationId?: string };

/** Local JWT check via getClaims() — avoids a Supabase Auth network hit on every action. */
async function getSignedInUserId(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<string | null> {
  if (typeof supabase.auth.getClaims === "function") {
    const { data, error } = await supabase.auth.getClaims();
    if (error || !data?.claims?.sub) return null;
    return String(data.claims.sub);
  }
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

interface ConvForSend {
  id: string;
  last_inbound_at: string | null;
  contact: { id: string; wa_id: string; phone_number: string | null; name: string | null; profile_name: string | null };
  whatsapp_number: { id: string; phone_number_id: string; waba_id: string | null };
}

async function loadConversation(conversationId: string) {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { error: "Not signed in." as const };
  const user = { id: userId };

  const { data, error } = await supabase
    .from("conversations")
    .select(
      `id, last_inbound_at,
       contact:contacts(id, wa_id, phone_number, name, profile_name),
       whatsapp_number:whatsapp_numbers(id, phone_number_id, waba_id)`,
    )
    .eq("id", conversationId)
    .maybeSingle();

  if (error || !data) return { error: "Conversation not found." as const };
  return { supabase, user, conv: data as unknown as ConvForSend };
}

/**
 * Find (or create) this contact's conversation on a DIFFERENT WhatsApp line, so
 * staff can reply to a patient from any of the clinic's numbers. Each number is
 * a separate WhatsApp chat, so the reply lives in that line's own thread.
 */
async function findOrCreateConversationOnLine(
  contactId: string,
  numberId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("conversations")
    .select("id")
    .eq("contact_id", contactId)
    .eq("whatsapp_number_id", numberId)
    .maybeSingle();
  if (existing) return existing.id;
  const { data: created, error } = await admin
    .from("conversations")
    .insert({ contact_id: contactId, whatsapp_number_id: numberId })
    .select("id")
    .single();
  if (error) return null;
  return created.id;
}

async function recordOutbound(
  conversationId: string,
  userId: string,
  type: string,
  body: string,
  waMessageId: string | undefined,
  mediaUrl?: string,
) {
  const supabase = await createClient();
  const now = new Date().toISOString();
  await supabase.from("messages").insert({
    conversation_id: conversationId,
    wa_message_id: waMessageId ?? null,
    direction: "outbound",
    type,
    body,
    ...(mediaUrl ? { media_url: mediaUrl } : {}),
    status: "sent",
    sent_by: userId,
    created_at: now,
  });
  // last_message_at + the list preview follow from the insert (trigger
  // messages_touch_conversation) — updating them here would only fire a second
  // realtime event, and every event refreshes every open staff device.

  // A manual staff reply means staff own this thread — pause the AI bot so it
  // doesn't talk over them. Re-enable any time from the thread toolbar.
  const { error: botErr } = await supabase
    .from("conversations")
    .update({ bot_enabled: false })
    .eq("id", conversationId)
    .eq("bot_enabled", true);
  if (botErr) console.warn("[actions] pause bot failed:", botErr.message);
}

/** Send a free-text reply — only allowed inside the 24h window. */
export async function sendReply(
  conversationId: string,
  body: string,
  viaNumberId?: string,
  /** a Facebook post-comment thread: answer under the comment instead of privately */
  publicReply?: boolean,
): Promise<SendState> {
  const text = body.trim();
  if (!text) return { ok: false, error: "Message is empty." };

  const loaded = await loadConversation(conversationId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { user, conv } = loaded;

  if (isWebThread(conv) && viaNumberId && viaNumberId !== conv.whatsapp_number.id) {
    return { ok: false, error: "This patient is on the Google web chat — reply in this thread." };
  }

  // Facebook Messenger / TikTok (lib/social): the person is only reachable on
  // the page or account they wrote to.
  const social = socialLineOf(conv.whatsapp_number.phone_number_id);
  if (social) {
    if (viaNumberId && viaNumberId !== conv.whatsapp_number.id) {
      return { ok: false, error: `This person is on ${SOCIAL[social.provider].label} — reply in this thread.` };
    }
    // a public reply under a comment has no time limit; a private message does
    if ((social.provider === "fbcomments" || social.provider === "igcomments") && publicReply) {
      const sent = await sendSocial(conv.whatsapp_number.phone_number_id, conv.contact.wa_id, { kind: "text", body: text, publicReply: true });
      if (!sent.ok) return { ok: false, error: sent.error };
      await recordOutbound(conversationId, user.id, "text", `💬 Public reply: ${text}`, sent.waMessageId);
      return { ok: true };
    }
  }

  // "Send from" a different clinic line: reply to this same patient from another
  // of our WhatsApp numbers. That number is a separate WhatsApp chat, so the
  // reply is recorded and delivered on THAT line's own thread, and we hand the
  // caller that conversation id to navigate to.
  if (!isWebThread(conv) && !social && viaNumberId && viaNumberId !== conv.whatsapp_number.id) {
    const admin = createAdminClient();
    const { data: target } = await admin
      .from("whatsapp_numbers")
      .select("id, phone_number_id, display_name")
      .eq("id", viaNumberId)
      .maybeSingle();
    if (!target) return { ok: false, error: "That line no longer exists." };
    if (!target.phone_number_id.startsWith("unofficial:")) {
      return { ok: false, error: "Replies can only be sent from the clinic bot lines." };
    }
    const targetConvId = await findOrCreateConversationOnLine(conv.contact.id, viaNumberId);
    if (!targetConvId) return { ok: false, error: "Could not open a chat on that line." };
    const res = await sendViaBridge(targetConvId, user.id, conv.contact.wa_id, { kind: "text", body: text });
    return { ...res, conversationId: res.ok ? targetConvId : undefined };
  }

  return deliver(conv, user.id, { kind: "text", body: text });
}

const isWebThread = (conv: ConvForSend) => isWeb(conv.contact.wa_id) || isWeb(conv.whatsapp_number.phone_number_id);

/** Send one thing on a thread's own line, whichever channel that is, and record it. */
async function deliver(conv: ConvForSend, userId: string, content: ForwardContent): Promise<SendState> {
  const line = conv.whatsapp_number.phone_number_id;

  // Bridged (unofficial marketing number) thread: no Meta API and no 24h-window
  // rule — queue the reply for the marketing-sender program to deliver.
  if (line.startsWith("unofficial:") && !isWebThread(conv)) {
    if (content.kind !== "text" && !BOT_LINES_SEND_FILES) return { ok: false, error: NO_FILES_YET };
    return sendViaBridge(conv.id, userId, conv.contact.wa_id, content);
  }
  if (content.kind === "original") {
    return { ok: false, error: "This file is only on the WhatsApp line it was sent to — forward it to a chat on that line." };
  }
  const type = content.kind === "image" ? "image" : "text";
  const body = content.kind === "image" ? content.caption : content.body;
  const picture = content.kind === "image" ? content.url : undefined;

  // Google web chat: the visitor has no WhatsApp, so the reply can only go on
  // the page they are chatting on — stored here, read by their page. No 24h rule.
  if (isWebThread(conv)) {
    await recordOutbound(conv.id, userId, type, body, undefined, picture);
    return { ok: true };
  }

  const social = socialLineOf(line);
  if (social) {
    if (!socialWindowOpen(social.provider, conv.last_inbound_at)) {
      return { ok: false, error: windowClosedNote(social.provider) };
    }
  } else if (!isWindowOpen(conv.last_inbound_at)) {
    return {
      ok: false,
      error:
        "The 24-hour reply window is closed. Use an approved template to re-open the chat.",
    };
  }

  const result = picture
    ? await sendImage(line, conv.contact.wa_id, picture, body || undefined)
    : await sendText(line, conv.contact.wa_id, body);
  if (!result.ok) return { ok: false, error: result.error };
  await recordOutbound(conv.id, userId, type, body, result.waMessageId, picture);
  return { ok: true };
}

export type ForwardState = {
  ok: boolean;
  error?: string;
  /** one per chat, in the order asked for; `sent` = how many of the messages went */
  chats?: { id: string; sent: number; error?: string }[];
};

/**
 * Forward messages of one chat to others, like WhatsApp: the words and pictures
 * go as the clinic's own message, never who wrote them. Each chat is sent on
 * its own line, and one that cannot take it does not stop the rest.
 */
export async function forwardMessages(
  fromConversationId: string,
  messageIds: string[],
  toConversationIds: string[],
): Promise<ForwardState> {
  const ids = [...new Set(messageIds)], targets = [...new Set(toConversationIds)];
  if (!ids.length || !targets.length) return { ok: false, error: "Choose a message and a chat." };
  if (ids.length > MAX_FORWARD_MESSAGES) return { ok: false, error: `Forward up to ${MAX_FORWARD_MESSAGES} messages at a time.` };
  if (targets.length > MAX_FORWARD_CHATS) return { ok: false, error: `Forward to up to ${MAX_FORWARD_CHATS} chats at a time.` };

  const from = await loadConversation(fromConversationId);
  if ("error" in from) return { ok: false, error: from.error };
  const { data, error } = await from.supabase
    .from("messages")
    .select("id, type, body, media_url, wa_message_id")
    .eq("conversation_id", fromConversationId)
    .in("id", ids)
    .order("created_at", { ascending: true });
  if (error || data?.length !== ids.length) return { ok: false, error: "Could not read the messages to forward." };

  const botLine = from.conv.whatsapp_number.phone_number_id.startsWith("unofficial:");
  const contents: ForwardContent[] = [];
  for (const m of data as ForwardSource[]) {
    const c = forwardContent(m, botLine);
    if (typeof c === "string") return { ok: false, error: c };
    contents.push(c);
  }
  const lineBound = contents.some((c) => c.kind === "original");

  const chats = await Promise.all(targets.map(async (id) => {
    let sent = 0;
    try {
      const to = await loadConversation(id);
      if ("error" in to) return { id, sent, error: to.error };
      if (!takesForwards(to.conv.whatsapp_number.phone_number_id)) {
        return { id, sent, error: "Reviews and post comments can't receive forwarded messages." };
      }
      if (lineBound && to.conv.whatsapp_number.id !== from.conv.whatsapp_number.id) {
        return { id, sent, error: "This file is only on the WhatsApp line it was sent to — choose a chat on that line." };
      }
      for (const c of contents) { // in order: each waits for the one before
        const r = await deliver(to.conv, to.user.id, c);
        if (!r.ok) return { id, sent, error: r.error ?? "Not sent." };
        sent++;
      }
      return { id, sent };
    } catch (e) {
      console.error("[actions] forward failed:", (e as Error).message);
      return { id, sent, error: "Something went wrong — open the chat to check." };
    }
  }));
  return { ok: chats.every((c) => !c.error), chats };
}

/**
 * Queue a reply for the unofficial marketing number: record the message in the
 * thread immediately, and let the sender program (which holds the WhatsApp
 * session) deliver it within a few seconds via bridge_outbox.
 *
 * A forwarded picture is sent from its message's media_url. A file only
 * WhatsApp holds is named in the row's empty `error` as "forward:<message id>"
 * and the line sends it again (bots bridge.js outboxExtra, from v165).
 */
async function sendViaBridge(
  conversationId: string,
  userId: string,
  waId: string,
  content: ForwardContent,
): Promise<SendState> {
  const admin = createAdminClient();
  const text = content.kind === "text" ? content.body : content.caption;
  const now = new Date().toISOString();

  const { data: msg, error: msgErr } = await admin
    .from("messages")
    .insert({
      conversation_id: conversationId,
      direction: "outbound",
      type: content.kind === "original" ? content.type : content.kind,
      body: text,
      ...(content.kind === "image" ? { media_url: content.url } : {}),
      status: "sent",
      sent_by: userId,
      created_at: now,
    })
    .select("id")
    .single();
  if (msgErr) return { ok: false, error: msgErr.message };

  const { error: obErr } = await admin.from("bridge_outbox").insert({
    message_id: msg.id,
    conversation_id: conversationId,
    wa_id: waId,
    body: text,
    ...(content.kind === "original" ? { error: `forward:${content.waId}` } : {}),
  });
  if (obErr) {
    return {
      ok: false,
      error:
        "Bridge queue missing — run the 2026-07-06_bridge_outbox.sql migration in Supabase.",
    };
  }

  // last_message_at comes from the message insert (trigger); this update is
  // only here to hand the thread to staff.
  await admin
    .from("conversations")
    .update({ bot_enabled: false })
    .eq("id", conversationId)
    .eq("bot_enabled", true);

  return { ok: true };
}

/** Send an approved template — allowed even when the 24h window is closed. */
export async function sendTemplateReply(
  conversationId: string,
  templateName: string,
  languageCode = "en_US",
): Promise<SendState> {
  const loaded = await loadConversation(conversationId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { user, conv } = loaded;
  if (isWeb(conv.whatsapp_number.phone_number_id)) {
    return { ok: false, error: "Templates are for WhatsApp — on the Google web chat just type a reply." };
  }
  if (socialLineOf(conv.whatsapp_number.phone_number_id)) {
    return { ok: false, error: "Templates are for WhatsApp — they cannot reopen a Facebook, Instagram or TikTok chat." };
  }

  const result = await sendTemplate(
    conv.whatsapp_number.phone_number_id,
    conv.contact.wa_id,
    templateName,
    languageCode,
  );
  if (!result.ok) return { ok: false, error: result.error };

  await recordOutbound(
    conversationId,
    user.id,
    "template",
    `[Template: ${templateName}]`,
    result.waMessageId,
  );
  return { ok: true };
}

// ---------------------------------------------------------------------------
//  Collaboration: assignment, status, internal notes
// ---------------------------------------------------------------------------

export type ActionState = { ok: boolean; error?: string; told?: string };

/** Assign (or unassign with null) a conversation to a team member. */
export async function assignConversation(
  conversationId: string,
  assigneeId: string | null,
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const { error } = await supabase
    .from("conversations")
    .update({ assigned_to: assigneeId })
    .eq("id", conversationId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * Mark a conversation as read: staff opened the thread. Unread badges in the
 * inbox clear only through this. Fail-soft while the last_read_at column
 * migration hasn't been run yet.
 */
export async function markConversationRead(
  conversationId: string,
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  // Only write when unread_count > 0 so already-read threads emit zero
  // conversations UPDATE events and zero Realtime refreshes across devices.
  const { error } = await supabase
    .from("conversations")
    .update({ last_read_at: new Date().toISOString() })
    .eq("id", conversationId)
    .gt("unread_count", 0);
  if (error) return { ok: false, error: error.message }; // pre-migration: column missing
  return { ok: true };
}

/** Open or close a conversation. */
export async function setConversationStatus(
  conversationId: string,
  status: "open" | "closed",
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const { error } = await supabase
    .from("conversations")
    .update({ status })
    .eq("id", conversationId)
    .neq("status", status);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Add an internal note (never sent to the customer). Who it tags is read from
 *  its words (lib/team.ts); `mentions` = ids picked from the "@" list. */
export async function addNote(
  conversationId: string,
  body: string,
  mentions: string[] = [],
): Promise<ActionState> {
  const text = body.trim();
  if (!text) return { ok: false, error: "Note is empty." };

  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const { error, told } = await noteAndTag(supabase, userId, conversationId, text, mentions);
  return error ? { ok: false, error } : { ok: true, told };
}

/** Change the words of one's own note (2026-12-29_team_notes.sql). */
export async function editNote(noteId: string, body: string): Promise<ActionState> {
  const text = body.trim();
  if (!text) return { ok: false, error: "Note is empty." };
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };
  const { error, told } = await changeNote(supabase, userId, noteId, text);
  return error ? { ok: false, error } : { ok: true, told };
}

/** Move a conversation to a lead-pipeline stage. */
/**
 * Pipeline board: one card is one patient, who may have a thread on several
 * lines. Move all of them together so the patient can't sit in two columns.
 */
export async function setPatientStage(
  conversationIds: string[],
  stage: LeadStage,
): Promise<ActionState> {
  if (!conversationIds.length) return { ok: true };
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  // Record today's date only for patients actually entering Follow Up, so a
  // same-column drop preserves a date staff already edited.
  const { data: moved, error } = await supabase
    .from("conversations")
    .update({ stage })
    .in("id", conversationIds)
    .neq("stage", stage)
    .select("contact_id");
  if (error) return { ok: false, error: error.message };
  if (stage === "qualified" && moved?.length) {
    const { error: dateError } = await supabase.from("contacts")
      .update({ pipeline_follow_up_at: new Date().toISOString() })
      .in("id", [...new Set(moved.map((row) => row.contact_id))]);
    if (dateError) {
      return { ok: false, error: "Card moved to Follow Up, but its date could not be saved. Please set the follow-up date on the card." };
    }
  }
  return { ok: true };
}

/**
 * Pipeline board delete: take a patient off ONE board without touching their
 * chats. Removes that board's tag from all their threads and marks the contact
 * in that board's own column, so older/replayed messages cannot restore them.
 * A fresh enquiry after removal starts a New prospect
 * (2026-10-05_weight_loss_reenquiry.sql, 2026-11-09_minor_surgery_pipeline.sql).
 */
export async function removeFromPipeline(
  contactId: string,
  conversationIds: string[],
  pipeline: PipelineKey = "weight-loss",
): Promise<ActionState> {
  if (!isPipelineKey(pipeline)) return { ok: false, error: "Unknown pipeline." };
  const board = PIPELINES[pipeline];
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const admin = createAdminClient();
  // Mark first: if the tag went and this failed, the next message would
  // silently re-add an older message.
  const { error: markErr } = await admin
    .from("contacts")
    .update({ [board.removedColumn]: new Date().toISOString() })
    .eq("id", contactId);
  if (markErr) return { ok: false, error: markErr.message };

  const tagNames = pipeline === "minor-surgery"
    ? [board.tag, ...MINOR_SURGERY_SUBTAG_NAMES]
    : [board.tag];
  const { data: tags } = await admin
    .from("tags")
    .select("id")
    .in("name", tagNames);
  const tagIds = (tags ?? []).map((t) => t.id);
  if (!tagIds.length || !conversationIds.length) return { ok: true };

  const { error } = await admin
    .from("conversation_tags")
    .delete()
    .in("tag_id", tagIds)
    .in("conversation_id", conversationIds);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function setStage(
  conversationId: string,
  stage: LeadStage,
): Promise<ActionState> {
  return setPatientStage([conversationId], stage);
}

/** Turn the AI auto-reply bot on/off for a conversation. */
export async function setBotEnabled(
  conversationId: string,
  enabled: boolean,
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const { error } = await supabase
    .from("conversations")
    .update({ bot_enabled: enabled })
    .eq("id", conversationId)
    .neq("bot_enabled", enabled);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * "Staff": this contact IS a clinic staff member — the chat is internal (staff
 * messaging the clinic line), not a patient conversation. Tags it "staff" and
 * turns the AI bot off PERMANENTLY: while the tag is set the bot never replies
 * and never auto-resumes (see the auto-resume logic in bot.ts / the sender
 * bots). Untagging hands the chat back to the bot.
 */
export async function setStaffChat(
  conversationId: string,
  on: boolean,
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const admin = createAdminClient();
  const { data: tag } = await admin
    .from("tags")
    .upsert({ name: "staff", color: "#6366f1" }, { onConflict: "name" })
    .select("id")
    .single();

  if (on) {
    if (tag)
      await admin
        .from("conversation_tags")
        .upsert({ conversation_id: conversationId, tag_id: tag.id });
    await admin
      .from("conversations")
      .update({ bot_enabled: false })
      .eq("id", conversationId)
      .eq("bot_enabled", true);
  } else {
    if (tag)
      await admin
        .from("conversation_tags")
        .delete()
        .eq("conversation_id", conversationId)
        .eq("tag_id", tag.id);
    await admin
      .from("conversations")
      .update({ bot_enabled: true })
      .eq("id", conversationId)
      .eq("bot_enabled", false);
  }
  return { ok: true };
}

async function applyMinorSurgeryCategory(
  admin: ReturnType<typeof createAdminClient>,
  conversationId: string,
  category: MinorSurgeryCategory,
): Promise<ActionState> {
  const meta = MINOR_SURGERY_BY_KEY[category];
  // Clear any older minor-surgery:* subtype so each thread carries one specific category.
  const otherNames = MINOR_SURGERY_SUBTAG_NAMES.filter((n) => n !== meta.tag);
  if (otherNames.length) {
    const { data: oldTags } = await admin.from("tags").select("id").in("name", otherNames);
    const oldIds = (oldTags ?? []).map((t) => t.id);
    if (oldIds.length) {
      await admin
        .from("conversation_tags")
        .delete()
        .eq("conversation_id", conversationId)
        .in("tag_id", oldIds);
    }
  }
  for (const [name, color] of [
    [MINOR_SURGERY_TAG, "#0d9488"],
    [meta.tag, meta.color],
  ] as const) {
    const { data: tag, error: tagErr } = await admin
      .from("tags")
      .upsert({ name, color }, { onConflict: "name" })
      .select("id")
      .single();
    if (tagErr || !tag) return { ok: false, error: tagErr?.message ?? "Tag failed." };
    const { error: linkErr } = await admin
      .from("conversation_tags")
      .upsert({ conversation_id: conversationId, tag_id: tag.id });
    if (linkErr) return { ok: false, error: linkErr.message };
  }
  return { ok: true };
}

/** Switch (or add) the specific minor-surgery category on a conversation. */
export async function setMinorSurgeryCategory(
  conversationId: string,
  category: MinorSurgeryCategory,
): Promise<ActionState> {
  if (!isMinorSurgeryCategory(category)) return { ok: false, error: "Unknown minor surgery category." };
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };
  return applyMinorSurgeryCategory(createAdminClient(), conversationId, category);
}

/** Remove the minor-surgery board tag and all minor-surgery:* subtype tags from a conversation. */
export async function removeMinorSurgeryTags(
  conversationId: string,
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const admin = createAdminClient();
  const { data: tags } = await admin
    .from("tags")
    .select("id")
    .in("name", [MINOR_SURGERY_TAG, ...MINOR_SURGERY_SUBTAG_NAMES]);
  const tagIds = (tags ?? []).map((t) => t.id);
  if (!tagIds.length) return { ok: true };

  const { error } = await admin
    .from("conversation_tags")
    .delete()
    .eq("conversation_id", conversationId)
    .in("tag_id", tagIds);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * Add a tag (by name) to a conversation, creating the tag if needed.
 * Tag creation is admin-only under RLS, so we use the service-role client here
 * after confirming the caller is signed in.
 */
export async function addTag(
  conversationId: string,
  tagName: string,
): Promise<ActionState> {
  const name = tagName.trim();
  if (!name) return { ok: false, error: "Tag is empty." };

  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const admin = createAdminClient();
  const msCategory = minorSurgeryCategoryFromLabel(name);
  if (msCategory) {
    return applyMinorSurgeryCategory(admin, conversationId, msCategory);
  }
  const palette = ["#0ea5e9", "#8b5cf6", "#f59e0b", "#10b981", "#ef4444", "#ec4899"];
  const color = palette[Math.floor(Math.random() * palette.length)];

  const { data: tag, error: tagErr } = await admin
    .from("tags")
    .upsert({ name, color }, { onConflict: "name" })
    .select("id")
    .single();
  if (tagErr || !tag) return { ok: false, error: tagErr?.message ?? "Tag failed." };

  const { error: linkErr } = await admin
    .from("conversation_tags")
    .upsert({ conversation_id: conversationId, tag_id: tag.id });
  if (linkErr) return { ok: false, error: linkErr.message };
  return { ok: true };
}

/**
 * Add this patient to the clinic's "TCA MINOR SURGICAL" Google Sheet — the
 * staff-driven twin of the bot's book_minor_surgery tool, for procedures
 * arranged by a human (phone call, walk-in, or after the bot handed over).
 *
 * The row lands in the tab for the month of the appointment date; a note goes
 * on the thread either way, so the booking is visible in the CRM even when the
 * sheet is not connected.
 */
export async function addTcaEntry(
  conversationId: string,
  entry: {
    patientName: string;
    procedure: string;
    branch: string;
    date: string;
    time?: string;
    doctor?: string;
    notes?: string;
  },
): Promise<ActionState> {
  if (!entry.patientName.trim()) return { ok: false, error: "Patient name is required." };
  if (!entry.procedure.trim()) return { ok: false, error: "Procedure is required." };
  if (!entry.date.trim()) return { ok: false, error: "Date is required (or write what the patient said)." };

  const loaded = await loadConversation(conversationId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { user, conv } = loaded;

  const sheet = await addToTcaList({
    patientName: entry.patientName,
    procedure: entry.procedure,
    branch: entry.branch,
    dateText: entry.date,
    timeText: entry.time,
    doctor: entry.doctor,
    notes: entry.notes,
    phone: conv.contact.phone_number ?? undefined,
  });

  const supabase = await createClient();
  await supabase.from("notes").insert({
    conversation_id: conversationId,
    author_id: user.id,
    mentions: [],
    body:
      `🔪 Minor surgery / procedure booked\n` +
      `Name: ${entry.patientName}\n` +
      `Procedure: ${entry.procedure}\n` +
      `Branch: ${entry.branch}\n` +
      `Date: ${entry.date}\n` +
      `Time: ${entry.time || "-"}\n` +
      `Doctor: ${entry.doctor || "-"}` +
      (entry.notes ? `\nNotes: ${entry.notes}` : "") +
      "\n\n" +
      (sheet.ok
        ? `✅ Added to the TCA minor surgical list → tab "${sheet.tab}"\n${sheet.url}`
        : sheet.disabled
          ? "⚠️ TCA Google Sheet not connected — add this row to the sheet by hand."
          : `⚠️ Could not write to the TCA sheet (${sheet.error}) — add this row by hand.`),
  });

  const admin = createAdminClient();
  const msCategory = classifyMinorSurgery(`${entry.procedure} ${entry.notes ?? ""}`);
  await applyMinorSurgeryCategory(admin, conversationId, msCategory);
  for (const [name, color] of [
    ["booking", "#0ea5e9"],
  ] as const) {
    const { data: tag } = await admin
      .from("tags")
      .upsert({ name, color }, { onConflict: "name" })
      .select("id")
      .single();
    if (tag)
      await admin
        .from("conversation_tags")
        .upsert({ conversation_id: conversationId, tag_id: tag.id });
  }
  try {
    await recordBookingStage(supabase, conversationId);
  } catch {
    return { ok: false, error: "Booking saved, but its pipeline update needs checking. Please move the card to Booking." };
  }

  if (!sheet.ok) {
    return {
      ok: false,
      error: sheet.disabled
        ? "Saved as a note, but the Google Sheet is not connected yet — add the row by hand."
        : `Saved as a note, but writing to the sheet failed: ${sheet.error}`,
    };
  }
  return { ok: true };
}

/** Remove a tag from a conversation. */
export async function removeTag(
  conversationId: string,
  tagId: string,
): Promise<ActionState> {
  const supabase = await createClient();
  const userId = await getSignedInUserId(supabase);
  if (!userId) return { ok: false, error: "Not signed in." };

  const admin = createAdminClient();
  const { error } = await admin
    .from("conversation_tags")
    .delete()
    .eq("conversation_id", conversationId)
    .eq("tag_id", tagId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
