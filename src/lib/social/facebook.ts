// Facebook pages: Messenger send, the connect (Facebook Login) exchange, and
// the webhook subscriptions. Graph API, the same Meta app as the WhatsApp line.
import type { FbComment } from "./events";
import { appKeys, needKeys, whatsappAppId } from "./apps";
import { verifyToken } from "./seal";
import { askService, serviceSignIn } from "./service";

const GRAPH = "https://graph.facebook.com";
const version = () => process.env.WHATSAPP_API_VERSION || "v21.0";

/** The Meta app the pages are connected through (./apps), and its own token. */
const meta = async (fresh = false) => { const k = await needKeys("meta", fresh); return { ...k, token: `${k.id}|${k.secret}` }; };
/** The pages' app and the WhatsApp line's: an echo either of them sent is this CRM's own send. */
export const ownAppIds = async () => [...new Set([(await appKeys("meta"))?.id, whatsappAppId()])].filter((id): id is string => !!id);

/** What the pages are asked for: list them, read and answer their messages,
 *  and switch on the webhook for each (META_PERMISSIONS, ./connect-guide). */
/* The Meta app is a BUSINESS app, whose sign-in (Facebook Login for Business)
   ignores a scope list and asks for a saved configuration instead: "CRM
   Facebook pages inbox" in the app dashboard (Facebook Login for Business ->
   Configurations), a user access token with exactly those permissions. An identifier,
   not a secret (configId in ./apps). Without it Facebook asked only for a name
   and a picture. */
/** Messenger, and "feed" — which carries the comments under the page's posts. */
const PAGE_FIELDS = "messages,messaging_postbacks,message_echoes,feed";
/** Instagram webhooks: comments under posts/reels and Instagram DMs. */
const IG_FIELDS = "comments,messages,messaging_postbacks";

async function graph<T>(path: string, init?: RequestInit & { query?: Record<string, string> }): Promise<T> {
  const url = new URL(`${GRAPH}/${version()}/${path}`);
  for (const [k, v] of Object.entries(init?.query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const e = data?.error;
    throw Object.assign(new Error(e?.message ?? `Facebook API error (HTTP ${res.status})`), { code: e?.code, subcode: e?.error_subcode });
  }
  return data as T;
}

export async function facebookAuthorizeUrl(redirectUri: string, state: string): Promise<string> {
  const app = await meta(true);
  if (app.from === "service") return serviceSignIn("meta", state);
  const u = new URL(`https://www.facebook.com/${version()}/dialog/oauth`);
  u.searchParams.set("client_id", app.id);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("config_id", app.configId);
  u.searchParams.set("override_default_response_type", "true");
  return u.toString();
}

export interface FbPage { id: string; name: string; accessToken: string }

/** The sign-in code → the pages that person manages, each with a page token
 *  that does not expire (it comes off a long-lived user token). The user token
 *  itself is not kept. */
export async function facebookPagesFromCode(code: string, redirectUri: string): Promise<FbPage[]> {
  const app = await meta(true);
  if (app.from === "service") return (await askService<{ pages: FbPage[] }>("/api/exchange", { company: "meta", code })).pages;
  const short = await graph<{ access_token: string }>("oauth/access_token", {
    query: { client_id: app.id, client_secret: app.secret, redirect_uri: redirectUri, code },
  });
  const long = await graph<{ access_token: string }>("oauth/access_token", {
    query: { grant_type: "fb_exchange_token", client_id: app.id, client_secret: app.secret, fb_exchange_token: short.access_token },
  });
  const pages = await graph<{ data?: { id: string; name: string; access_token: string }[] }>("me/accounts", {
    query: { fields: "id,name,access_token", limit: "100", access_token: long.access_token },
  });
  let list = (pages.data ?? []).filter((p) => p.id && p.access_token);
  /* Facebook Login for Business can grant pages that me/accounts does not list
     (seen 12 Nov 2026 on "Hijraa Pages Inbox": both pages ticked, me/accounts
     empty). The token itself names them — debug_token's granular_scopes carry
     the page ids — and each page then gives its own token. */
  if (!list.length) {
    const dbg = await graph<{ data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } }>("debug_token", {
      query: { input_token: long.access_token, access_token: app.token },
    });
    const ids = [...new Set((dbg.data?.granular_scopes ?? []).filter((g) => g.scope.startsWith("pages_")).flatMap((g) => g.target_ids ?? []))];
    console.log(`[facebook] me/accounts empty; the token names ${ids.length} page(s)`);
    const found = await Promise.all(ids.map((id) =>
      graph<{ id: string; name: string; access_token?: string }>(id, { query: { fields: "id,name,access_token", access_token: long.access_token } })
        .catch((e) => { console.error(`[facebook] page ${id}:`, (e as Error).message); return null; })));
    list = found.filter((p): p is { id: string; name: string; access_token: string } => !!p?.id && !!p.access_token);
  }
  return list.map((p) => ({ id: p.id, name: p.name, accessToken: p.access_token }));
}

/** Connected through the service: have it hand this page's (or its Instagram's)
 *  messages to this CRM. The page's own token proves it is this clinic's. */
export async function claimPage(provider: "facebook" | "instagram", id: string, name: string, pageToken: string): Promise<void> {
  if ((await meta()).from === "service") await askService("/api/link", { provider, id, name, token: pageToken });
}

/** Have Meta send this page's messages to the app (the page's own switch). */
export async function subscribePage(pageId: string, pageToken: string): Promise<void> {
  await graph(`${pageId}/subscribed_apps`, { method: "POST", query: { subscribed_fields: PAGE_FIELDS, access_token: pageToken } });
}
export async function unsubscribePage(pageId: string, pageToken: string): Promise<void> {
  await graph(`${pageId}/subscribed_apps`, { method: "DELETE", query: { access_token: pageToken } });
}

/** Point the app's Page webhook at this CRM (the app's switch; once is enough,
 *  repeating it is harmless). Meta calls the URL back with the verify token. */
export async function ensurePageWebhook(callbackUrl: string): Promise<void> {
  const app = await meta(), verify = verifyToken();
  if (app.from === "service") return;   // the service has its own
  await graph(`${app.id}/subscriptions`, {
    method: "POST",
    query: {
      object: "page", callback_url: callbackUrl, fields: PAGE_FIELDS, verify_token: verify,
      access_token: app.token,
    },
  });
}

/** Point the app's Instagram webhook at this CRM (comments + DMs). */
export async function ensureInstagramWebhook(callbackUrl: string): Promise<void> {
  const app = await meta(), verify = verifyToken();
  if (app.from === "service") return;   // the service has its own
  await graph(`${app.id}/subscriptions`, {
    method: "POST",
    query: {
      object: "instagram", callback_url: callbackUrl, fields: IG_FIELDS, verify_token: verify,
      access_token: app.token,
    },
  });
}

export interface IgAccount { id: string; username?: string; name?: string }

/** The Instagram Professional account linked to a Facebook page, if any
 *  (soft-fails to null when no IG account is linked or IG scopes are not granted yet). */
export async function fetchLinkedInstagram(pageId: string, pageToken: string): Promise<IgAccount | null> {
  try {
    const r = await graph<{ instagram_business_account?: { id?: string; username?: string; name?: string } }>(pageId, {
      query: { fields: "instagram_business_account{id,username,name}", access_token: pageToken },
    });
    const ig = r.instagram_business_account;
    return ig?.id ? { id: ig.id, username: ig.username, name: ig.name } : null;
  } catch (e) {
    console.warn(`[instagram] linked account lookup for page ${pageId}:`, (e as Error).message);
    return null;
  }
}

/** An Instagram user's name or @username (for DMs where the webhook only gives IGSID). */
export async function instagramUserName(igsid: string, pageToken: string): Promise<string | null> {
  try {
    const p = await graph<{ name?: string; username?: string }>(igsid, {
      query: { fields: "name,username", access_token: pageToken },
    });
    return (p.name || (p.username ? `@${p.username}` : "")).trim() || null;
  } catch { return null; }
}

/** Clickable permalink of an Instagram post or reel (e.g. https://www.instagram.com/p/...). */
export async function instagramMediaPermalink(mediaId: string, pageToken: string): Promise<string | null> {
  try {
    const m = await graph<{ permalink?: string }>(mediaId, {
      query: { fields: "permalink", access_token: pageToken },
    });
    return m.permalink?.trim() || null;
  } catch { return null; }
}

/** The person's name, when Meta will give it (it needs a permission the app
 *  may not have yet — then the inbox names them "Facebook XXXX"). */
export async function facebookUserName(psid: string, pageToken: string): Promise<string | null> {
  try {
    const p = await graph<{ first_name?: string; last_name?: string; name?: string }>(psid, {
      query: { fields: "first_name,last_name,name", access_token: pageToken },
    });
    const name = (p.name || [p.first_name, p.last_name].filter(Boolean).join(" ")).trim();
    if (name) return name;
  } catch { /* Meta keeps the profile behind a permission of its own */ }
  // the page's own chat with this person names them all the same (seen 22 Dec 2026)
  try {
    const c = await graph<{ data?: { participants?: { data?: { id?: string; name?: string }[] } }[] }>("me/conversations", {
      query: { platform: "messenger", user_id: psid, fields: "participants", access_token: pageToken },
    });
    return c.data?.flatMap((x) => x.participants?.data ?? []).find((x) => x.id === psid)?.name?.trim() || null;
  } catch { return null; }
}

/** A comment by its id: its words, its picture and, when Facebook says, who wrote it. */
export async function facebookComment(commentId: string, pageToken: string): Promise<FbComment | null> {
  try {
    return await graph<FbComment>(commentId, { query: { fields: "message,from,attachment", access_token: pageToken } });
  } catch (e) {
    console.error("[facebook] comment not readable:", (e as Error).message);
    return null;
  }
}

export interface FbSendResult { ok: boolean; messageId?: string; error?: string; reconnect?: boolean }

/** One Messenger message to a person (inside the 24-hour window). */
export async function sendFacebookMessage(
  pageId: string, pageToken: string, psid: string | null, message: Record<string, unknown>,
  /** a PRIVATE REPLY: the message goes to whoever wrote this comment (once per comment) */
  to?: { commentId: string },
): Promise<FbSendResult> {
  try {
    const recipient = to ? { comment_id: to.commentId } : { id: psid };
    const r = await graph<{ message_id?: string }>(`${pageId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      query: { access_token: pageToken },
      body: JSON.stringify({ recipient, ...(to ? {} : { messaging_type: "RESPONSE" }), message }),
    });
    return { ok: true, messageId: r.message_id };
  } catch (e) {
    const err = e as Error & { code?: number };
    // 190: the page token no longer works (password change, access removed)
    return { ok: false, error: err.message, reconnect: err.code === 190 };
  }
}

/** A public reply under a comment, as the page. */
export async function replyToCommentPublicly(
  commentId: string, pageToken: string, text: string,
): Promise<{ ok: boolean; commentId?: string; error?: string }> {
  if (!text.trim()) return { ok: false, error: "Message is empty." };
  try {
    const r = await graph<{ id?: string }>(`${commentId}/comments`, {
      method: "POST", query: { access_token: pageToken, message: text.trim() },
    });
    return { ok: true, commentId: r.id };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** One Instagram DM (inside the 24h window) or private reply to an IG comment (within 7 days).
 *  Uses the linked Facebook Page access token against POST /me/messages. */
export async function sendInstagramMessage(
  pageToken: string, igsid: string | null, message: Record<string, unknown>,
  /** a PRIVATE REPLY: one Instagram DM to whoever wrote this IG comment */
  to?: { commentId: string },
): Promise<FbSendResult> {
  try {
    const recipient = to ? { comment_id: to.commentId } : { id: igsid };
    const r = await graph<{ message_id?: string }>("me/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      query: { access_token: pageToken },
      body: JSON.stringify({ recipient, message }),
    });
    return { ok: true, messageId: r.message_id };
  } catch (e) {
    const err = e as Error & { code?: number };
    return { ok: false, error: err.message, reconnect: err.code === 190 };
  }
}

/** A public reply under an Instagram comment, as the Instagram account. */
export async function replyToInstagramCommentPublicly(
  commentId: string, pageToken: string, text: string,
): Promise<{ ok: boolean; commentId?: string; error?: string }> {
  if (!text.trim()) return { ok: false, error: "Message is empty." };
  try {
    const r = await graph<{ id?: string }>(`${commentId}/replies`, {
      method: "POST", query: { access_token: pageToken, message: text.trim() },
    });
    return { ok: true, commentId: r.id };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
