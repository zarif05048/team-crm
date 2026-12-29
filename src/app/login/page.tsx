import { BRAND } from "@/lib/brand";
import { LoginForm } from "./login-form";

const FROM_CMS: Record<string, string> = {
  expired: "That link from the clinic CMS has run out. Sign in again.",
  again: "A new day: sign in with the clinic CMS to come back.",
  none: "This account has not been added to the CRM. Ask an admin to add you.",
  failed: "The CMS could not sign you in. Try again in a minute.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ cms?: string }>;
}) {
  const { cms } = await searchParams;
  // the clinic CMS signs them in and sends them straight back (its App.tsx, ?crm=1)
  const base = (process.env.CMS_URL ?? "").replace(/\/$/, "");
  const cmsUrl = base && `${base}/cms?crm=1${BRAND.home ? "" : `&org=${encodeURIComponent(BRAND.code)}`}`;
  return <LoginForm notice={FROM_CMS[cms ?? ""] ?? null} cmsUrl={cmsUrl} />;
}
