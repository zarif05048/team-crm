import { after, NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CACHE_TAGS, invalidateLookupCache } from "@/lib/data/cache";
import { teamsOfCmsRole } from "@/lib/team";
import { syncCmsStaff } from "@/lib/cms-staff";
import { cmsEmail, guestEmail, portalEmail } from "@/lib/cms-account";
import { chatPath, DAY_COOKIE, DAY_SECONDS, dayPass, NEXT_COOKIE, readCmsPass } from "@/lib/cms-pass";

/**
 * GET /auth/cms?pass=… — "Open CRM" in the clinic CMS (lib/cms-pass.ts).
 * Finds or makes the staff member's account, signs this browser in to it and
 * goes to the inbox. No e-mail is sent and no password exists. One login for
 * both (owner, 29 Dec 2026): a browser signed in here some other way becomes
 * the person who is signed in to the CMS.
 */
export async function GET(request: NextRequest) {
  const go = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  };
  const pass = readCmsPass(request.nextUrl.searchParams.get("pass"));
  if (!pass) return go("/login?cms=expired");

  const supabase = await createClient();
  const admin = createAdminClient();
  const email = (pass.guest ? guestEmail : pass.portal ? portalEmail : cmsEmail)(pass.sid);
  const { error: makeError } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: pass.name },
    app_metadata: { cms_sid: pass.sid },
  });
  if (makeError && makeError.code !== "email_exists") {
    console.error("[cms sign-in] account:", makeError.message);
    return go("/login?cms=failed");
  }
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  // app_metadata is writable only with the service key: an account that merely
  // has this address, made any other way, is never handed a clinic sign-in.
  if (linkError || !link.user || link.user.app_metadata?.cms_sid !== pass.sid) {
    console.error("[cms sign-in] link:", linkError?.message ?? "account not made by the CMS");
    return go("/login?cms=failed");
  }
  // the CMS decides who is an admin, each time they come
  const { error: profileError } = await admin
    .from("profiles")
    .update({ full_name: pass.name, role: pass.role })
    .eq("id", link.user.id);
  if (profileError) {
    console.error("[cms sign-in] profile:", profileError.message);
    return go("/login?cms=failed");
  }
  // a column newer databases have; ignored where it is missing
  await admin.from("profiles").update({ approved: true }).eq("id", link.user.id);
  // their department (same: the column may be missing)
  const teams = teamsOfCmsRole(pass.dept, pass.branch);
  if (teams.length) await admin.from("profiles").update({ teams }).eq("id", link.user.id);
  invalidateLookupCache(CACHE_TAGS.team);

  const { error: signInError } = await supabase.auth.verifyOtp({
    type: "magiclink",
    token_hash: link.properties.hashed_token,
  });
  if (signInError) {
    console.error("[cms sign-in] session:", signInError.message);
    return go("/login?cms=failed");
  }
  (await cookies()).set(DAY_COOKIE, dayPass(link.user.id, pass.until), {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: DAY_SECONDS,
  });
  // the rest of the team, as the CMS has it today — once a sign-in, so no schedule is needed
  after(async () => { const r = await syncCmsStaff(); if (!r.ok) console.error("[cms staff]", r.error); });
  const next = request.nextUrl.searchParams.get("next") ?? undefined;
  const res = go(chatPath(next) ?? chatPath(request.cookies.get(NEXT_COOKIE)?.value) ?? "/inbox");
  res.cookies.delete(NEXT_COOKIE);
  return res;
}
