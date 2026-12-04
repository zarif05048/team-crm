import { createAdminClient } from "@/lib/supabase/admin";
import { extractContent, type WaWebhookBody, type WaValue } from "./types";
import type { BotTrigger } from "@/lib/ai/bot";

type Admin = ReturnType<typeof createAdminClient>;

// Warm-instance cache: phone_number_id -> whatsapp_numbers.id (lines never change id).
const numberIdCache = new Map<string, string>();

/**
 * Process a full WhatsApp webhook body: store inbound messages and apply
 * delivery-status updates. Uses the service-role client (bypasses RLS).
 * Returns one trigger per newly stored inbound message so the webhook route
 * can schedule AI bot replies (duplicates from Meta retries are excluded).
 */
export async function ingestWebhook(body: WaWebhookBody): Promise<BotTrigger[]> {
  const triggers: BotTrigger[] = [];
  if (body.object !== "whatsapp_business_account") return triggers;
  const supabase = createAdminClient();

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      await ingestValue(supabase, change.value, entry.id, triggers);
    }
  }
  return triggers;
}

async function ingestValue(
  supabase: Admin,
  value: WaValue,
  wabaId: string,
  triggers: BotTrigger[],
) {
  const phoneNumberId = value.metadata?.phone_number_id;
  if (!phoneNumberId) return;

  // 1) Ensure the WhatsApp number this came in on exists (auto-connect).
  const numberId = await ensureNumber(
    supabase,
    phoneNumberId,
    value.metadata.display_phone_number,
    wabaId,
  );

  // 2) Inbound messages
  for (const msg of value.messages ?? []) {
    const profileName = value.contacts?.find((c) => c.wa_id === msg.from)
      ?.profile?.name;
    const contactId = await ensureContact(supabase, msg.from, profileName);
    const conversationId = await ensureConversation(
      supabase,
      contactId,
      numberId,
    );

    const { type, body } = extractContent(msg);
    const createdAt = new Date(Number(msg.timestamp) * 1000).toISOString();

    // Insert message; ignore duplicates (Meta may retry webhooks).
    const { error: insErr } = await supabase.from("messages").insert({
      conversation_id: conversationId,
      wa_message_id: msg.id,
      direction: "inbound",
      type,
      body,
      status: "received",
      created_at: createdAt,
    });
    if (insErr && insErr.code !== "23505") {
      console.error("[whatsapp] insert message failed:", insErr.message);
    }
    // Newly stored (not a Meta retry) → candidate for an AI bot reply.
    if (!insErr) {
      triggers.push({ conversationId, waMessageId: msg.id });
    }

    // last_message_at / last_inbound_at (the 24h window) and the list preview
    // are set by the messages_touch_conversation trigger on the insert above.
    // Don't update the conversation here — it only fires a second realtime
    // event, and every event refreshes every open staff device.
  }

  // 3) Delivery-status updates for our outbound messages
  for (const status of value.statuses ?? []) {
    await supabase
      .from("messages")
      .update({ status: status.status })
      .eq("wa_message_id", status.id);
  }
}

async function ensureNumber(
  supabase: Admin,
  phoneNumberId: string,
  displayPhone: string | undefined,
  wabaId: string,
): Promise<string> {
  const cached = numberIdCache.get(phoneNumberId);
  if (cached) return cached;

  const { data: existing } = await supabase
    .from("whatsapp_numbers")
    .select("id")
    .eq("phone_number_id", phoneNumberId)
    .maybeSingle();
  if (existing) {
    numberIdCache.set(phoneNumberId, existing.id);
    return existing.id;
  }

  const { data, error } = await supabase
    .from("whatsapp_numbers")
    .insert({
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      display_name: displayPhone ? `WhatsApp ${displayPhone}` : "WhatsApp",
      phone_display: displayPhone ?? null,
    })
    .select("id")
    .single();
  if (error) throw new Error(`ensureNumber: ${error.message}`);
  numberIdCache.set(phoneNumberId, data.id);
  return data.id;
}

async function ensureContact(
  supabase: Admin,
  waId: string,
  profileName: string | undefined,
): Promise<string> {
  const { data: existing } = await supabase
    .from("contacts")
    .select("id, name, phone_number, profile_name")
    .eq("wa_id", waId)
    .maybeSingle();

  if (existing) {
    // Only write when something actually changed — contacts is in supabase_realtime,
    // so an unconditional update on every inbound message wastes writes and triggers
    // unnecessary Pipeline board refreshes.
    const needsPhone = existing.phone_number !== waId;
    const needsProfile =
      Boolean(profileName) && !existing.name && existing.profile_name !== profileName;
    if (needsPhone || needsProfile) {
      const { error } = await supabase
        .from("contacts")
        .update({
          ...(needsPhone ? { phone_number: waId } : {}),
          ...(needsProfile ? { profile_name: profileName } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", existing.id);
      if (error) throw new Error(`ensureContact: ${error.message}`);
    }
    return existing.id;
  }

  const { data, error } = await supabase
    .from("contacts")
    .insert({ wa_id: waId, phone_number: waId, name: profileName ?? null, profile_name: profileName ?? null })
    .select("id")
    .single();
  if (error) throw new Error(`ensureContact: ${error.message}`);
  return data.id;
}

async function ensureConversation(
  supabase: Admin,
  contactId: string,
  numberId: string,
): Promise<string> {
  const { data: existing } = await supabase
    .from("conversations")
    .select("id")
    .eq("contact_id", contactId)
    .eq("whatsapp_number_id", numberId)
    .maybeSingle();
  if (existing) return existing.id;

  const { data, error } = await supabase
    .from("conversations")
    .insert({ contact_id: contactId, whatsapp_number_id: numberId })
    .select("id")
    .single();
  if (error) throw new Error(`ensureConversation: ${error.message}`);
  return data.id;
}
