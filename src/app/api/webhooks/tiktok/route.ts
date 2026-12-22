import { NextResponse } from "next/server";
import { verifyTikTokSignature, type TtWebhookBody } from "@/lib/social/events";
import { appKeys } from "@/lib/social/apps";
import { takeTikTokMessages } from "@/lib/social/tiktok-inbox";

// Direct messages for the connected TikTok accounts (lib/social).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  return new NextResponse("OK", { status: 200 });
}

export async function POST(request: Request) {
  const raw = await request.text();
  let body: TtWebhookBody;
  try { body = JSON.parse(raw); } catch { return new NextResponse("Bad request", { status: 400 }); }
  // not a message event (a check of the address): acknowledged, nothing read
  if (!body?.event) return new NextResponse("OK", { status: 200 });
  if (!verifyTikTokSignature(raw, request.headers.get("tiktok-signature"), (await appKeys("tiktok").catch(() => null))?.secret)) {
    console.warn("[tiktok] invalid webhook signature");
    return new NextResponse("Invalid signature", { status: 401 });
  }

  try {
    await takeTikTokMessages(body);
  } catch (err) {
    console.error("[tiktok] ingest error:", err);
  }
  return new NextResponse("OK", { status: 200 });
}
