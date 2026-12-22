"use client";

import { BRAND, clinicOf } from "@/lib/brand";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, MessagesSquare, Unplug } from "lucide-react";
import { disconnectChannel } from "@/app/(app)/settings/actions";
import { ConnectPanel } from "@/components/settings/connect-panel";
import { Button } from "@/components/ui/button";
import type { AppKind, AppStatus } from "@/lib/social/apps";
import { CONNECT_KEYS, type ConnectKey } from "@/lib/social/connect-guide";

/* Settings → Channels (owner, 12 Nov 2026): the Facebook pages, Instagram and
   TikTok accounts and Google reviews that come into the inbox. Each clinic
   business connects its own, through its own app; Connect opens the setup
   helper (connect-panel.tsx), and the sign-in is always the company's own. */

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
const APP: Record<ConnectKey, AppKind> = { facebook: "meta", instagram: "meta", google: "google", tiktok: "tiktok" };
const BRINGS: Record<ConnectKey, string> = {
  facebook: "Messenger messages and comments on the page's posts",
  instagram: "Direct messages and comments on posts and reels",
  google: "Google reviews, and your replies to them",
  tiktok: "Direct messages",
};

export function ChannelsManager({ channels, apps, base, notice }: {
  channels: ChannelRow[];
  /** whose app keys are ready, and where they are kept */
  apps: Record<AppKind, AppStatus>;
  /** this CRM's own address, for the steps */
  base: string;
  notice?: { kind: "ok" | "error"; text: string; from: ConnectKey | null } | null;
}) {
  // a sign-in that failed comes back to its own helper
  const [open, setOpen] = useState<ConnectKey | null>(notice?.kind === "error" ? notice.from : null);
  const [error, setError] = useState(notice?.kind === "error" ? notice.text : "");
  // said once: not again after a reload
  useEffect(() => { if (notice) window.history.replaceState(null, "", "/settings#channels"); }, [notice]);
  const router = useRouter();
  const [pending, start] = useTransition();
  const branchOf = (c: ChannelRow) => clinicOf(c.clinic)?.branch ?? c.clinic;
  const disconnect = (c: ChannelRow) => {
    if (!window.confirm(`Disconnect ${LABEL[c.provider]} ${c.name ?? ""} (${branchOf(c)})? Its new messages will stop coming into the inbox. The chats already here stay.`)) return;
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
        {CONNECT_KEYS.map((key) => {
          const mine = channels.filter((c) => c.provider === key);
          return (
            <li key={key} className="px-4 py-3">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-800">{LABEL[key]}</p>
                  <p className="text-xs text-slate-500">{BRINGS[key]}</p>
                </div>
                <Button type="button" variant="secondary" aria-label={`Connect ${LABEL[key]}`} onClick={() => setOpen(key)}>
                  {mine.some((c) => c.status !== "active") ? "Connect again" : mine.length ? "Add or fix" : "Connect"}
                </Button>
              </div>
              {mine.map((c) => (
                <div key={c.id} className="mt-2 flex items-center gap-3 rounded-lg bg-slate-50 py-1 pl-3 pr-1">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-slate-800">{c.name ?? LABEL[key]} · {branchOf(c)}</p>
                    {c.last_error && <p className="text-xs text-amber-700">{c.last_error}</p>}
                  </div>
                  <span className={c.status === "active"
                    ? "shrink-0 rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-primary"
                    : "shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"}>
                    {c.status === "active" ? "Connected" : "Stopped"}
                  </span>
                  <button type="button" onClick={() => disconnect(c)} disabled={pending} title="Disconnect"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600" aria-label={`Disconnect ${LABEL[key]} ${c.name ?? ""}`}>
                    <Unplug className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      <p className="border-t border-slate-100 px-4 py-3 text-xs leading-relaxed text-slate-500">
        You can answer for 24 hours after a person&apos;s last message on Facebook and Instagram, and 48 hours on TikTok. A comment gets one private
        message within 7 days, or a public reply any time. New Google reviews arrive within about 30 minutes, and a reply is public.{" "}
        {BRAND.bot || "The bot"} thanks 4 and 5 star reviews{apps.google.from === "service" ? " if you allowed it when connecting" : ""}, and only drafts a reply for lower ones, as a note for staff to check.
      </p>
      {open && (
        <ConnectPanel key={open} platform={open} base={base} app={apps[APP[open]]} onClose={() => { setOpen(null); setError(""); }}
          state={{
            ready: apps[APP[open]].ready, shared: apps[APP[open]].from === "service", error,
            connected: channels.filter((c) => c.provider === open && c.status === "active").map((c) => `${c.name ?? LABEL[open]} (${branchOf(c)})`),
            broken: channels.filter((c) => c.provider === open && c.status !== "active").map((c) => `${c.name ?? LABEL[open]} (${branchOf(c)})${c.last_error ? `, ${c.last_error}` : ""}`),
          }} />
      )}
    </section>
  );
}
