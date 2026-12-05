import { createClient } from "@/lib/supabase/server";
import { getCachedTags, getCachedWhatsappNumbers } from "@/lib/data/cache";
import { unansweredFollowUps } from "@/lib/pipeline-follow-up";
import { forFilter, phoneCandidates } from "@/lib/search";
import type {
  Conversation,
  Contact,
  WhatsappNumber,
  Message,
  Tag,
} from "@/lib/types";

export interface ConversationRow extends Conversation {
  // List views only need the display fields; getConversation returns the full
  // contact (typed loosely here so both fit).
  contact: Pick<Contact, "id" | "wa_id" | "phone_number" | "name" | "profile_name"> &
    Partial<Contact>;
  whatsapp_number: Pick<WhatsappNumber, "id" | "display_name" | "phone_display"> &
    Partial<Pick<WhatsappNumber, "phone_number_id">>; // selected by getConversation (bridged-thread detection)
  assignee: { id: string; full_name: string | null } | null;
  last_message: Pick<Message, "body" | "direction" | "created_at"> | null;
  tags: Tag[];
  unread: number;
}

/**
 * What the inbox list and the pipeline board actually render — deliberately
 * narrower than ConversationRow.
 *
 * This shape is fetched 200 rows at a time on every refresh, so a field nobody
 * displays costs real egress: `created_at`, `last_inbound_at` and `contact_id`
 * were ~28 KB per refresh between them, for nothing. Add a field here only if
 * a list view renders it.
 */
export interface ConversationListRow {
  id: string;
  whatsapp_number_id: string;
  assigned_to: string | null;
  status: Conversation["status"];
  stage: Conversation["stage"];
  bot_enabled: boolean;
  last_message_at: string;
  contact: Pick<Contact, "id" | "wa_id" | "phone_number" | "name" | "profile_name">;
  // Attached client-side from the numbers list, not joined per row — see
  // getConversations.
  whatsapp_number: Pick<WhatsappNumber, "id" | "display_name"> | null;
  assignee: { id: string; full_name: string | null } | null;
  last_message: Pick<Message, "body" | "direction" | "created_at"> | null;
  tags: Tag[];
  unread: number;
}

/** Extra fields are fetched only for the Pipeline, not on inbox refreshes. */
export interface PipelineConversationRow extends ConversationListRow {
  stage_entered_at: string;
  patient_last_inbound_at: string | null;
  contact: ConversationListRow["contact"] & {
    pipeline_booking_date: string | null;
    pipeline_follow_up_at: string | null;
  };
}

// Shape Supabase returns for the embedded conversation_tags(tags(...)) join.
type TagJoin = { tag: Tag | null } | { tags: Tag | null };
function flattenTags(rows: TagJoin[] | undefined): Tag[] {
  if (!rows) return [];
  return rows
    .map((r) => ("tag" in r ? r.tag : r.tags))
    .filter((t): t is Tag => !!t);
}

// Columns the list actually renders. Spelled out rather than `*` because this
// query runs on every realtime event for every open staff device — see the
// egress note on getConversations.
const LIST_COLUMNS =
  "id, whatsapp_number_id, assigned_to, status, stage, bot_enabled, " +
  "last_message_at, last_message_body, last_message_direction, unread_count";

/**
 * List conversations for the inbox, newest activity first, each with its
 * latest message preview. Scoped by RLS to authenticated team members.
 *
 * Egress-sensitive. Every realtime change refreshes this route on every open
 * staff device, so this query's size is multiplied by (events x devices) and
 * used to dominate the project's Supabase egress. It used to pull the newest
 * 1,500 `messages` rows to derive each row's preview and unread badge; those
 * now live on the conversation itself, maintained by the
 * `messages_touch_conversation` trigger. Keep this to one small query.
 *
 * REQUIRES migration 2026-07-26_conversation_preview.sql. PostgREST rejects the
 * whole select if a listed column is missing, so run it BEFORE deploying this —
 * an un-migrated database returns an empty inbox, not a degraded one.
 */
export async function getConversations(): Promise<ConversationListRow[]> {
  const supabase = await createClient();

  // The clinic has a handful of WhatsApp lines shared across every thread, so
  // joining the number onto all 200 rows sent the same three records back over
  // and over (~24 KB a refresh). Fetch them once and attach below.
  const [{ data: convos, error }, numbers] = await Promise.all([
    supabase
      .from("conversations")
      .select(
        `${LIST_COLUMNS},
         contact:contacts(id, wa_id, phone_number, name, profile_name),
         assignee:profiles!conversations_assigned_to_fkey(id, full_name),
         conversation_tags(tag:tags(id, name, color))`,
      )
      .order("last_message_at", { ascending: false })
      .limit(200),
    getCachedWhatsappNumbers(),
  ]);

  if (error) {
    console.error("[data] getConversations:", error.message);
    return [];
  }
  if (!convos?.length) return [];

  return toListRows(convos, numbers);
}

// The boards live in lib/pipelines.ts (no server imports, so the client board
// can use them); re-exported here for server callers.
import { PIPELINES, type PipelineKey } from "@/lib/pipelines";
import {
  classifyMinorSurgeryTexts,
  findMinorSurgerySubtag,
  MINOR_SURGERY_BY_KEY,
} from "@/lib/minor-surgery";
export { WEIGHT_LOSS_TAG, MINOR_SURGERY_TAG, PIPELINES, isPipelineKey, type PipelineKey } from "@/lib/pipelines";

/** Weight-loss board — kept for older callers. */
export async function getWeightLossPipeline(): Promise<PipelineConversationRow[]> {
  return getPipeline("weight-loss");
}

/**
 * One board's threads (those carrying its tag). Not taken from
 * getConversations(): that is the newest 200 threads of every kind, so an
 * older lead would silently fall off the board.
 *
 * Same narrow columns as the inbox list — the board refreshes on the same
 * realtime events, so the same egress care applies.
 */
export async function getPipeline(
  key: PipelineKey,
  sweepToday?: string,
): Promise<PipelineConversationRow[]> {
  const supabase = await createClient();

  const [tags, numbers] = await Promise.all([
    getCachedTags(),
    getCachedWhatsappNumbers(),
  ]);
  let tagId = tags.find((t) => t.name === PIPELINES[key].tag)?.id ?? null;
  if (!tagId) {
    // Fallback in case the tag was just created before the 5-minute cache expired.
    const { data: freshTag } = await supabase
      .from("tags")
      .select("id")
      .eq("name", PIPELINES[key].tag)
      .maybeSingle();
    tagId = freshTag?.id ?? null;
  }
  // No tag yet = the migration hasn't been run; nothing is in the pipeline.
  if (!tagId) return [];

  const { data: convos, error } = await supabase
    .from("conversations")
    .select(
      `${LIST_COLUMNS}, stage_entered_at,
       contact:contacts(id, wa_id, phone_number, name, profile_name, pipeline_booking_date, pipeline_follow_up_at),
       assignee:profiles!conversations_assigned_to_fkey(id, full_name),
       conversation_tags(tag:tags(id, name, color)),
       wl:conversation_tags!inner(tag_id)`,
    )
    .eq("wl.tag_id", tagId)
    .order("last_message_at", { ascending: false })
    .limit(300);

  if (error) {
    console.error(`[data] getPipeline(${key}):`, error.message);
    return [];
  }
  if (!convos?.length) return [];

  // `wl` only exists to filter the rows; don't hand it to the board.
  for (const c of convos as Record<string, unknown>[]) delete c.wl;
  const rows = toListRows(convos, numbers) as PipelineConversationRow[];
  // Replies on ANY line count, even if that thread isn't on this board.
  const { data: replies, error: replyError } = await supabase
    .from("conversations")
    .select("contact_id, last_inbound_at")
    .in("contact_id", [...new Set(rows.map((c) => c.contact.id))])
    .not("last_inbound_at", "is", null)
    .order("last_inbound_at", { ascending: false });
  if (replyError) throw new Error("Could not load patient replies for the pipeline.");
  const latestReply = new Map<string, string>();
  for (const reply of replies ?? []) {
    if (!latestReply.has(reply.contact_id)) latestReply.set(reply.contact_id, reply.last_inbound_at);
  }
  const enriched = rows.map((c) => ({
    ...c,
    patient_last_inbound_at: latestReply.get(c.contact.id) ?? null,
  }));

  // For existing minor-surgery cards that do not yet carry a persisted
  // minor-surgery:* subtype tag (e.g. before the SQL backfill migration runs),
  // classify them in one small batch from their inbound messages + notes so
  // every card immediately displays Sunat / Chalazion / Lump and Bumps / Others.
  if (key === "minor-surgery") {
    const missing = enriched.filter((c) => !findMinorSurgerySubtag(c.tags));
    if (missing.length > 0) {
      const missingIds = missing.map((c) => c.id);
      const [{ data: msgs }, { data: notes }] = await Promise.all([
        supabase
          .from("messages")
          .select("conversation_id, body")
          .in("conversation_id", missingIds)
          .eq("direction", "inbound")
          .order("created_at", { ascending: false })
          .limit(Math.min(missingIds.length * 15, 600)),
        supabase
          .from("notes")
          .select("conversation_id, body")
          .in("conversation_id", missingIds)
          .order("created_at", { ascending: false })
          .limit(Math.min(missingIds.length * 5, 200)),
      ]);
      const textsByConv = new Map<string, string[]>();
      for (const n of notes ?? []) {
        const list = textsByConv.get(n.conversation_id) ?? [];
        list.push(n.body);
        textsByConv.set(n.conversation_id, list);
      }
      for (const m of msgs ?? []) {
        const list = textsByConv.get(m.conversation_id) ?? [];
        if (m.body) list.push(m.body);
        textsByConv.set(m.conversation_id, list);
      }
      for (const row of missing) {
        const texts = [...(textsByConv.get(row.id) ?? []), row.last_message?.body];
        const meta = MINOR_SURGERY_BY_KEY[classifyMinorSurgeryTexts(texts)];
        row.tags = [...row.tags, { id: `virtual:${meta.tag}`, name: meta.tag, color: meta.color }];
      }
    }
  }

  // Single-pass Not Respond sweep using the rows already fetched above —
  // avoids 3 redundant Supabase queries on every Pipeline page load & refresh.
  if (sweepToday) {
    const qualified = enriched.filter((c) => c.stage === "qualified");
    if (qualified.length > 0) {
      const overdueIds = unansweredFollowUps(
        qualified.map((c) => ({
          id: c.id,
          contactId: c.contact.id,
          stageEnteredAt: c.stage_entered_at,
          followUpAt: c.contact.pipeline_follow_up_at,
          lastInboundAt: c.patient_last_inbound_at,
        })),
        sweepToday,
      );
      if (overdueIds.length > 0) {
        const { data: moved, error: moveErr } = await supabase
          .from("conversations")
          .update({ stage: "no_response" })
          .in("id", overdueIds)
          .eq("stage", "qualified")
          .select("id");
        if (moveErr) {
          console.error("[pipeline] Not Respond sweep:", moveErr.message);
        } else if (moved?.length) {
          const movedSet = new Set(moved.map((m) => m.id));
          for (const row of enriched) {
            if (movedSet.has(row.id)) row.stage = "no_response";
          }
        }
      }
    }
  }

  return enriched;
}

/** Shape rows from a LIST_COLUMNS select into what the inbox renders. */
type RawListRow = Omit<
  ConversationListRow,
  "whatsapp_number" | "last_message" | "tags" | "unread"
> & {
  conversation_tags?: TagJoin[];
  last_message_body?: string | null;
  last_message_direction?: string | null;
  unread_count?: number | null;
};

function toListRows(
  convos: unknown[],
  numbers: { id: string; display_name: string }[] | null,
): ConversationListRow[] {
  const numberById = new Map(
    (numbers ?? []).map((n) => [n.id, n as Pick<WhatsappNumber, "id" | "display_name">]),
  );
  return (convos as RawListRow[]).map((c) => ({
    ...c,
    whatsapp_number: numberById.get(c.whatsapp_number_id) ?? null,
    // A thread with no messages yet has no preview.
    last_message:
      c.last_message_direction == null
        ? null
        : {
            body: c.last_message_body ?? "",
            direction: c.last_message_direction as Message["direction"],
            created_at: c.last_message_at,
          },
    tags: flattenTags(c.conversation_tags),
    unread: c.unread_count ?? 0,
  }));
}

/**
 * Find conversations by the person: name, WhatsApp profile name, or phone
 * number. Backs the inbox search box for chats OUTSIDE the newest 200 the list
 * already holds — the box filters those instantly on the client, and only falls
 * back to this query for anything older.
 *
 * Kept deliberately small (25 rows, same narrow columns): it runs per typed
 * query, not per realtime event, but it is still the same egress-sensitive
 * shape as the inbox list.
 */
export async function searchConversations(
  query: string,
  limit = 25,
): Promise<ConversationListRow[]> {
  const q = forFilter(query);
  if (q.length < 2) return [];

  const clauses = [`name.ilike.*${q}*`, `profile_name.ilike.*${q}*`];
  for (const candidate of phoneCandidates(q)) {
    clauses.push(`phone_number.ilike.*${candidate}*`);
  }

  const supabase = await createClient();
  const [{ data: convos, error }, numbers] = await Promise.all([
    supabase
      .from("conversations")
      .select(
        `${LIST_COLUMNS},
         contact:contacts!inner(id, wa_id, phone_number, name, profile_name),
         assignee:profiles!conversations_assigned_to_fkey(id, full_name),
         conversation_tags(tag:tags(id, name, color))`,
      )
      .or(clauses.join(","), { referencedTable: "contact" })
      .order("last_message_at", { ascending: false })
      .limit(limit),
    getCachedWhatsappNumbers(),
  ]);

  if (error) {
    console.error("[data] searchConversations:", error.message);
    return [];
  }
  if (!convos?.length) return [];
  return toListRows(convos, numbers);
}

/** One message that matched an inbox search, with enough to render a hit row. */
export interface MessageHit {
  id: string;
  conversation_id: string;
  body: string;
  direction: Message["direction"];
  created_at: string;
  contact: Pick<Contact, "wa_id" | "phone_number" | "name" | "profile_name">;
  whatsapp_number_id: string;
}

/**
 * Search the TEXT of every message in every conversation — the "just like
 * WhatsApp" half of inbox search, for words spoken in a chat rather than the
 * person's name.
 *
 * REQUIRES migration 2026-08-11_message_search.sql: without the pg_trgm index
 * this is a sequential scan of the whole messages table. The 3-character
 * minimum is not cosmetic either — a trigram index cannot serve a shorter
 * pattern, so a 2-letter query would scan.
 *
 * Only the newest `limit` matches come back, so a chat that says "vaksin" fifty
 * times cannot push every other chat out of the results.
 */
export async function searchMessages(
  query: string,
  limit = 25,
): Promise<MessageHit[]> {
  const q = query.trim();
  if (q.length < 3) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("messages")
    .select(
      `id, conversation_id, body, direction, created_at,
       conversation:conversations!inner(
         whatsapp_number_id,
         contact:contacts(wa_id, phone_number, name, profile_name))`,
    )
    // ilike escapes nothing, so % and _ from the user would act as wildcards.
    .ilike("body", `%${q.replace(/[%_]/g, "")}%`)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    console.error("[data] searchMessages:", error.message);
    return [];
  }

  type Row = {
    id: string;
    conversation_id: string;
    body: string | null;
    direction: Message["direction"];
    created_at: string;
    conversation: {
      whatsapp_number_id: string;
      contact: Pick<Contact, "wa_id" | "phone_number" | "name" | "profile_name"> | null;
    } | null;
  };

  return (data as unknown as Row[])
    .filter((m) => m.body && m.conversation?.contact)
    .map((m) => ({
      id: m.id,
      conversation_id: m.conversation_id,
      body: m.body as string,
      direction: m.direction,
      created_at: m.created_at,
      contact: m.conversation!.contact!,
      whatsapp_number_id: m.conversation!.whatsapp_number_id,
    }));
}

/**
 * Message history for one conversation, oldest first. Capped to the most
 * recent 300 — long-running bot threads accumulate thousands of messages, and
 * fetching + rendering all of them made opening a thread slow (especially on
 * phones). 300 covers weeks of a busy chat; older history stays in the DB.
 *
 * Opening a thread from a search hit passes a bigger `limit`: the match can be
 * far older than the last 300, and arriving at a thread that doesn't contain
 * the word you searched for would be worse than the extra rows.
 */
const THREAD_MESSAGE_LIMIT = 300;
/** Deeper window used when the thread is opened from a message search hit. */
export const THREAD_SEARCH_MESSAGE_LIMIT = 1_000;

// Everything the timeline renders. `wa_message_id` and `sent_by` are omitted —
// nothing displays them, and 300 Meta message ids is pure wire weight on a
// query that re-runs on every refresh.
const THREAD_COLUMNS =
  "id, conversation_id, direction, type, body, media_url, status, sent_by_bot, created_at";

export async function getMessages(
  conversationId: string,
  limit: number = THREAD_MESSAGE_LIMIT,
): Promise<Message[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("messages")
    .select(THREAD_COLUMNS)
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[data] getMessages:", error.message);
    return [];
  }
  return (data as Message[]).reverse();
}

/** One conversation with contact + number, for the thread header. */
export async function getConversation(
  conversationId: string,
): Promise<ConversationRow | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("conversations")
    .select(
      `id, contact_id, whatsapp_number_id, assigned_to, status, stage, bot_enabled,
       last_message_at, last_inbound_at, unread_count, created_at,
       contact:contacts(id, wa_id, phone_number, name, profile_name),
       whatsapp_number:whatsapp_numbers(id, display_name, phone_display, phone_number_id),
       assignee:profiles!conversations_assigned_to_fkey(id, full_name),
       conversation_tags(tag:tags(id, name, color))`,
    )
    .eq("id", conversationId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as unknown as ConversationRow & {
    conversation_tags?: TagJoin[];
  };
  return {
    ...row,
    last_message: null,
    tags: flattenTags(row.conversation_tags),
    unread: 0,
  };
}
