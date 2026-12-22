import { NextResponse } from "next/server";
import { verifySignature } from "@/lib/whatsapp/verify";
import { appKeys } from "@/lib/social/apps";
import { verifyToken } from "@/lib/social/seal";
import { takeMetaMessages, type MetaBody } from "@/lib/social/meta-inbox";
import { ownAppIds } from "@/lib/social/facebook";

// Messenger messages for the connected Facebook pages (lib/social). Node
// runtime (node:crypto), never cached; the bot reply runs after the 200.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Meta's verification handshake — the same verify token as the WhatsApp webhook. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === verifyToken()) {
    return new NextResponse(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(request: Request) {
  const raw = await request.text();
  // signed by the pages' own app, or — until the pages are moved — the WhatsApp app
  const sig = request.headers.get("x-hub-signature-256");
  const secrets = [process.env.META_APP_SECRET, (await appKeys("meta").catch(() => null))?.secret].filter((s): s is string => !!s);
  if (!secrets.some((s) => verifySignature(raw, sig, s))) {
    console.warn("[facebook] invalid webhook signature");
    return new NextResponse("Invalid signature", { status: 401 });
  }
  let body: MetaBody;
  try { body = JSON.parse(raw); } catch { return new NextResponse("Bad request", { status: 400 }); }

  try {
    await takeMetaMessages(body, await ownAppIds());
  } catch (err) {
    // still 200: Meta retries a failed webhook for hours, and a retry of a
    // message already stored is refused by its id anyway
    console.error("[meta] ingest error:", err);
  }
  return new NextResponse("OK", { status: 200 });
}
