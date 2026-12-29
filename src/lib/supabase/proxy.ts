import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { chatPath, DAY_COOKIE, dayPassOk, NEXT_COOKIE } from "@/lib/cms-pass";

/** Public routes that do NOT require a logged-in user. */
const PUBLIC_PATHS = ["/login", "/auth"];

/**
 * Refreshes the Supabase auth session on every request and redirects
 * unauthenticated users to /login (except for public + API/webhook routes).
 * Used by the Next.js proxy (formerly "middleware").
 */
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // IMPORTANT: do not run code between createServerClient and getClaims().
  //
  // getClaims, not getUser (9 Nov 2026): this runs on EVERY request, and
  // getUser asked Supabase Auth over the network each time — ~6,000 calls a
  // day, each logged twice (gateway + auth), on a free plan over its log
  // quota. The project signs with an asymmetric key (ES256, JWKS published),
  // so getClaims verifies the JWT here and still refreshes an expiring
  // session into the cookies. Pages and actions keep their own getUser.
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims ?? null;

  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path.startsWith(p));

  // sent to sign in from a chat (a tapped pop-up): /auth/cms goes back to it
  const comeBack = (res: NextResponse) => {
    const next = chatPath(path);
    if (next) res.cookies.set(NEXT_COOKIE, next, { httpOnly: true, sameSite: "lax", secure: request.nextUrl.protocol === "https:", path: "/", maxAge: 900 });
    return res;
  };

  // Signed in from the clinic CMS: good for one day (lib/cms-pass.ts), then the
  // session is dropped here and they come back through the CMS.
  const dayOver =
    !!claims?.app_metadata?.cms_sid &&
    !dayPassOk(request.cookies.get(DAY_COOKIE)?.value, String(claims.sub));
  if (dayOver && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "?cms=again";
    const res = NextResponse.redirect(url);
    for (const { name } of request.cookies.getAll()) {
      if (name.startsWith("sb-") || name === DAY_COOKIE) res.cookies.delete(name);
    }
    return comeBack(res);
  }
  const user = dayOver ? null : claims;

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return comeBack(NextResponse.redirect(url));
  }

  // Logged-in users hitting /login go to the inbox.
  // (?cms=… is a message for an account the CRM turned away: show it.)
  if (user && path === "/login" && !request.nextUrl.searchParams.has("cms")) {
    const url = request.nextUrl.clone();
    url.pathname = "/inbox";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
