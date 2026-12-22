"use client";

import { BRAND, branchesText, clinicOf } from "@/lib/brand";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, MessagesSquare, Unplug } from "lucide-react";
import { disconnectChannel } from "@/app/(app)/settings/actions";

/* Settings → Channels (owner, 12 Nov 2026): the Facebook pages and TikTok
   accounts whose messages come into the inbox. Connecting is the provider's
   own sign-in — nobody types or copies a token; the server keeps it sealed. */

export interface ChannelRow {
  id: string;
  provider: "facebook" | "instagram" | "tiktok" | "google";
  /** the clinic's key in lib/brand.ts */
  clinic: string;
  name: string | null;
  status: "active" | "reauth";
  last_error: string | null;
  connected_at: string;
}

const LABEL = { facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok", google: "Google reviews" } as const;
const linkBtn =
  "inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-surface px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50";

export function ChannelsManager({ channels, tiktokReady, googleReady, notice }: {
  channels: ChannelRow[];
  /** the TikTok app's key and secret are on the server */
  tiktokReady: boolean;
  /** the Google sign-in client's id and secret are on the server */
  googleReady: boolean;
  notice?: { kind: "ok" | "error"; text: string } | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const disconnect = (c: ChannelRow) => {
    if (!window.confirm(`Disconnect ${LABEL[c.provider]} ${c.name ?? ""} (${(clinicOf(c.clinic)?.branch ?? c.clinic)})? Its new messages will stop coming into the inbox. The chats already here stay.`)) return;
    start(async () => {
      const r = await disconnectChannel(c.id);
      if (!r.ok) window.alert(r.error);
      router.refresh();
    });
  };

  return (
    <section id="channels" className="rounded-xl border border-slate-200 bg-surface">
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
        <MessagesSquare className="h-4 w-4 text-slate-500" />
        <h2 className="text-sm font-semibold text-slate-800">Channels — Facebook, Instagram, TikTok &amp; Google reviews</h2>
        <span className="rounded-full bg-slate-100 px-2 text-xs text-slate-500">{channels.length}</span>
      </header>

      {notice && (
        <p className={`mx-4 mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs font-medium ${notice.kind === "ok"
          ? "bg-brand-50 text-primary" : "bg-amber-50 text-amber-800"}`}>
          {notice.kind === "ok" ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <span>{notice.text}</span>
        </p>
      )}

      <ul className="divide-y divide-slate-100">
        {channels.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-slate-400">
            Nothing connected yet. Messages to a connected page or account arrive in the inbox like a WhatsApp chat.
          </li>
        )}
        {channels.map((c) => (
          <li key={c.id} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{LABEL[c.provider]} · {(clinicOf(c.clinic)?.branch ?? c.clinic)}</p>
              <p className="truncate text-xs text-slate-400">{c.name ?? "—"}</p>
              {c.last_error && <p className="mt-0.5 text-xs text-amber-700">{c.last_error}</p>}
            </div>
            <span className={c.status === "active"
              ? "rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-primary"
              : "rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"}>
              {c.status === "active" ? "Connected" : "Connect again"}
            </span>
            <button onClick={() => disconnect(c)} disabled={pending} title="Disconnect"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Disconnect">
              <Unplug className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3">
        {/* plain links: each goes off to the provider's own sign-in page */}
        <a href="/api/connect/facebook/start" className={linkBtn}>Connect Facebook &amp; Instagram</a>
        {googleReady
          ? <a href="/api/connect/google/start" className={linkBtn}>Connect Google reviews</a>
          : <span className="text-xs text-slate-400">Google reviews: waiting for the sign-in key (GOOGLE_BP_CLIENT_ID / GOOGLE_BP_CLIENT_SECRET on the server).</span>}
        {tiktokReady ? (
          <>
            {BRAND.clinics.map((c) => (
              <a key={c.key} href={`/api/connect/tiktok/start?clinic=${c.key}`} className={linkBtn}>Connect TikTok · {c.branch}</a>
            ))}
          </>
        ) : (
          <span className="text-xs text-slate-400">TikTok: waiting for the TikTok app&apos;s key (TIKTOK_APP_ID / TIKTOK_APP_SECRET on the server).</span>
        )}
      </div>
      <p className="px-4 pb-3 text-[11px] leading-relaxed text-slate-400">
        Facebook pages are matched to a clinic by their name ({branchesText("/")}); each brings its Messenger messages, its post comments (&quot;FB
        Comments&quot;), and any linked Instagram Professional account&apos;s DMs and post/reel comments (&quot;IG Comments&quot;). Replies are possible
        for 24 hours after a person&apos;s last message on Facebook/Instagram and 48 hours on TikTok; a comment gets one private message within
        7 days, or a public reply any time. Connect again after the CRM adds a feature, so the page grants it. Google reviews: sign in with the
        Google account that manages the clinic&apos;s Business Profile; new reviews arrive within about 10 minutes, and a reply is posted publicly
        under the review (sending again replaces it). {BRAND.bot || "The bot"} thanks 4–5★ reviews and only drafts a reply for 1–3★ ones, as an internal
        note for staff to check.
      </p>
    </section>
  );
}
