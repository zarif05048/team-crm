import crypto from "node:crypto";

/**
 * Verify the X-Hub-Signature-256 header Meta sends with each webhook POST.
 * Proves the request genuinely came from Meta (signed with your app secret).
 * Without an app secret nothing can be proved: accepted on a developer's PC,
 * refused on a live site (a clinic with no WhatsApp Cloud line has none).
 */
export function verifySignature(
  rawBody: string,
  signatureHeader: string | null,
  /** another Meta app's secret — the Facebook pages' own app (lib/social/facebook.ts) */
  secret?: string,
): boolean {
  const appSecret = secret ?? process.env.META_APP_SECRET;
  if (!appSecret) {
    console.warn("[whatsapp] META_APP_SECRET not set — signature not checked.");
    return process.env.NODE_ENV !== "production";
  }
  if (!signatureHeader?.startsWith("sha256=")) return false;

  const expected = crypto
    .createHmac("sha256", appSecret)
    .update(rawBody, "utf8")
    .digest("hex");
  const received = signatureHeader.slice("sha256=".length);

  // Constant-time compare to avoid timing attacks.
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(received, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
