"use client";

import { BrandLogo } from "@/components/brand-logo";
import { useActionState } from "react";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { signIn, type AuthState } from "./actions";

/** Sign in only: accounts are made by an admin (Settings → Team) or by the
 *  clinic CMS (app/auth/cms). */
export function LoginForm({ notice, cmsUrl }: { notice: string | null; cmsUrl: string }) {
  const [state, formAction, pending] = useActionState<AuthState, FormData>(
    signIn,
    null,
  );

  return (
    <div className="crm-login relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-brand-950 via-brand-900 to-brand-700 p-4">
      {/* soft heartbeat-cyan glow, echoing the clinic's logo */}
      <div className="pointer-events-none absolute -top-32 right-[-10%] h-96 w-96 rounded-full bg-accent-500/20 blur-3xl" />
      <div className="pointer-events-none absolute bottom-[-20%] left-[-10%] h-96 w-96 rounded-full bg-brand-500/30 blur-3xl" />

      <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-surface p-8 shadow-2xl shadow-brand-950/50">
        <div className="mb-6 flex flex-col items-center text-center">
          <BrandLogo className="mb-3 h-20 w-auto rounded-xl bg-white p-2 object-contain" />
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-primary">
            Marketing CRM
          </p>
          <p className="mt-1 text-sm text-slate-500">
            Sign in to your shared inbox
          </p>
        </div>

        {notice && (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {notice}
          </p>
        )}
        {cmsUrl && (
          <a href={cmsUrl} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white hover:bg-brand-700">
            <LogIn className="h-4 w-4" /> Sign in with your clinic CMS login
          </a>
        )}

        <details open={!cmsUrl || !!state?.error} className="group mt-4">
        <summary className={cmsUrl ? "cursor-pointer list-none text-center text-xs text-slate-500 underline group-open:mb-3" : "hidden"}>
          Use a CRM email and password instead
        </summary>
        <form action={formAction} className="space-y-3">
          <Input
            name="email"
            type="email"
            placeholder="you@company.com"
            autoComplete="email"
            required
          />
          <Input
            name="password"
            type="password"
            placeholder="Password"
            autoComplete="current-password"
            required
          />

          {state?.error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
              {state.error}
            </p>
          )}

          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Please wait…" : "Sign in"}
          </Button>
        </form>
        </details>

        <p className="mt-4 text-center text-xs text-slate-500">
          {cmsUrl ? "The same name and password as the clinic CMS." : "New here? Ask an admin to add you."}
        </p>
      </div>
    </div>
  );
}
