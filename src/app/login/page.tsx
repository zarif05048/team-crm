import { LoginForm } from "./login-form";

const FROM_CMS: Record<string, string> = {
  expired: "That link from the clinic CMS has run out. Press Open CRM there again.",
  again: "Your day here is over. Press Open CRM in the clinic CMS to come back.",
  none: "This account has not been added to the CRM. Ask an admin to add you.",
  failed: "The CMS could not sign you in. Try again in a minute.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ cms?: string }>;
}) {
  const { cms } = await searchParams;
  return <LoginForm notice={FROM_CMS[cms ?? ""] ?? null} />;
}
