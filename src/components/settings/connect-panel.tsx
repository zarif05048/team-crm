"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, ChevronDown, Copy, ExternalLink, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askConnectHelper, removeAppKeys, saveAppKeys } from "@/app/(app)/settings/connect-actions";
import type { AppStatus } from "@/lib/social/apps";
import type { HelperTurn } from "@/lib/social/connect-helper";
import { guideFor, opening, wasCancelled, type ConnectKey, type ConnectState, type Guide } from "@/lib/social/connect-guide";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/* One window per platform (owner, 22 Dec 2026: "make bots assist them when they
   click connect"): the helper to ask, the steps, the boxes for the clinic's own
   app, and the way to the company's own sign-in. */

const EXPLAIN = "Why did it not connect, and what do I do now?";

export function ConnectPanel({ platform, base, app, state, onClose }: {
  platform: ConnectKey; base: string; app: AppStatus; state: ConnectState; onClose: () => void;
}) {
  const g = guideFor(platform, base, state.shared);
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = box.current; if (d && !d.open) d.showModal(); }, []);

  return (
    <dialog ref={box} onClose={onClose} onClick={(e) => { if (e.target === box.current) box.current?.close(); }} aria-label={`Connect ${g.label}`}
      className="m-auto h-dvh max-h-dvh w-full max-w-5xl bg-surface p-0 text-slate-900 backdrop:bg-black/50 sm:h-[min(46rem,calc(100dvh-3rem))] sm:rounded-2xl">
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-2 border-b border-slate-200 px-4 py-2">
          <h2 className="flex-1 text-base font-semibold">Connect {g.label}</h2>
          <button type="button" onClick={() => box.current?.close()} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[1fr_1.1fr] lg:overflow-hidden">
          <Helper platform={platform} g={g} state={state} />
          <Steps platform={platform} g={g} app={app} state={state} />
        </div>
      </div>
    </dialog>
  );
}

function Helper({ platform, g, state }: { platform: ConnectKey; g: Guide; state: ConnectState }) {
  const [turns, setTurns] = useState<HelperTurn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hid, setHid] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  useEffect(() => { if (turns.length > 1 || busy) end.current?.scrollIntoView({ block: "nearest" }); }, [turns, busy]);

  const ask = async (said: string) => {
    if (!said || busy) return;
    const next: HelperTurn[] = [...turns, { from: "admin", text: said }];
    setTurns(next); setText(""); setError(""); setBusy(true);
    const r = await askConnectHelper(platform, next, state.error).catch(() => ({ ok: false as const, error: "No connection. Please try again." }));
    setBusy(false);
    if (r.ok) { setTurns([...next, { from: "helper", text: r.text }]); setHid(r.hidden); }
    else { setError(r.error); setTurns(turns); setText(said); }
  };
  // came back from a sign-in that failed: the helper explains it without being asked
  useEffect(() => {
    if (!state.error || wasCancelled(state.error) || asked.current) return;
    asked.current = true;
    const t = setTimeout(() => void ask(EXPLAIN), 0);
    return () => { clearTimeout(t); asked.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bubble = "whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm";
  return (
    <section aria-label="Setup helper" className="flex flex-col border-b border-slate-200 lg:min-h-0 lg:border-b-0 lg:border-r">
      <div className="flex min-h-40 flex-1 flex-col gap-2 overflow-y-auto p-4 max-lg:max-h-[45dvh]" aria-live="polite">
        <p className={cn(bubble, "max-w-[92%] self-start bg-slate-100 text-slate-900")}>
          {wasCancelled(state.error) ? state.error : state.error ? `It did not connect: ${state.error}` : opening(g, state)}
        </p>
        {turns.map((t, i) => (
          <p key={i} className={cn(bubble, "max-w-[92%]", t.from === "admin" ? "self-end bg-brand-600 text-white" : "self-start bg-slate-100 text-slate-900")}>{t.text}</p>
        ))}
        {busy && <p className="self-start text-sm text-slate-500">Writing a reply…</p>}
        {hid && <p className="text-xs text-amber-700">Something that looked like a key was hidden and not sent to the helper.</p>}
        {!turns.length && !busy && (
          <div className="flex flex-wrap gap-2">
            {["What do I need first?", state.ready ? "What happens when I press Continue?" : "Guide me one step at a time", "Terangkan dalam Bahasa Melayu"].map((q) => (
              <button key={q} type="button" onClick={() => void ask(q)} className="min-h-10 rounded-full border border-slate-300 px-3 text-left text-sm text-slate-700 hover:bg-slate-50">{q}</button>
            ))}
          </div>
        )}
        <div ref={end} />
      </div>
      {error && <p role="alert" className="px-4 pb-2 text-sm text-red-600">{error}</p>}
      <form className="flex gap-2 border-t border-slate-100 p-3" onSubmit={(e) => { e.preventDefault(); void ask(text.trim()); }}>
        <Input aria-label="Ask the setup helper" placeholder="Ask the setup helper…" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" aria-label="Send" disabled={busy || !text.trim()} className="w-11 shrink-0 px-0"><Send className="h-4 w-4" /></Button>
      </form>
      <p className="px-4 pb-3 text-xs text-slate-500">Do not type keys, passwords or codes here.{state.shared ? "" : " Keys go in the boxes."}</p>
    </section>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-1">
      <p className="min-w-0 flex-1 break-words text-xs text-slate-700"><span className="text-slate-500">{label}: </span>{value}</p>
      <button type="button" aria-label={`Copy ${label}`} onClick={() => void navigator.clipboard.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {})}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100">
        {done ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

const select = "h-10 w-full rounded-lg border border-slate-300 bg-surface px-2 text-sm text-slate-900";

function Steps({ platform, g, app, state }: { platform: ConnectKey; g: Guide; app: AppStatus; state: ConnectState }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [keys, setKeys] = useState({ id: "", secret: "", configId: "" });
  const [error, setError] = useState("");
  const [change, setChange] = useState(false);
  const [clinic, setClinic] = useState("");
  const [thanks, setThanks] = useState(false);
  const many = BRAND.clinics.length > 1;

  const save = () => start(async () => {
    setError("");
    const r = await saveAppKeys(g.app, keys).catch(() => ({ ok: false as const, error: "No connection. The keys were not saved." }));
    if (!r.ok) return setError(r.error);
    setKeys({ id: "", secret: "", configId: "" }); setChange(false); router.refresh();
  });
  const remove = () => {
    if (!window.confirm(`Remove the saved ${g.company} keys? New messages will stop coming in until keys are saved again.`)) return;
    start(async () => { const r = await removeAppKeys(g.app).catch(() => ({ ok: false as const, error: "No connection." })); if (r.ok) router.refresh(); else setError(r.error); });
  };
  const q = new URLSearchParams({ ...(clinic ? { clinic } : {}), ...(platform === "instagram" ? { via: "instagram" } : {}), ...(thanks ? { thanks: "1" } : {}) }).toString();
  const go = `/api/connect/${platform === "instagram" ? "facebook" : platform}/start${q ? `?${q}` : ""}`;
  const mustChoose = platform === "tiktok" && many && !clinic;

  const list = (
    <ol className="flex flex-col gap-4">
      {g.setup.map((s, i) => (
        <li key={s.title} className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">{i + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{s.title}</p>
            <p className="mt-0.5 text-sm text-slate-600">{s.text}</p>
            {s.copy?.map((c) => <CopyLine key={c.label} {...c} />)}
            {s.link && <a href={s.link.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-10 items-center gap-1 text-sm font-medium text-brand-600 hover:underline">{s.link.label} <ExternalLink className="h-3.5 w-3.5" /></a>}
          </div>
        </li>
      ))}
    </ol>
  );
  const form = (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {([["id", g.fields.id], ["secret", g.fields.secret], ...(g.fields.config ? [["configId", g.fields.config]] : [])] as [keyof typeof keys, string][]).map(([k, label]) => (
        <label key={k} className="flex flex-col gap-1 text-sm text-slate-600">{label}
          <Input type={k === "secret" ? "password" : "text"} autoComplete="off" spellCheck={false} maxLength={300} value={keys[k]} onChange={(e) => setKeys((v) => ({ ...v, [k]: e.target.value }))} />
        </label>
      ))}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || !keys.id.trim() || !keys.secret.trim() || (!!g.fields.config && !keys.configId.trim())}>{pending ? "Checking…" : "Save keys"}</Button>
        {change && <Button type="button" variant="secondary" onClick={() => { setChange(false); setError(""); }}>Cancel</Button>}
      </div>
      <p className="text-xs text-slate-500">Stored locked on the server. Nobody can read the secret again here, including admins.</p>
    </form>
  );
  const heading = "text-sm font-semibold";

  return (
    <section aria-label="Steps" className="flex flex-col gap-6 p-4 lg:min-h-0 lg:overflow-y-auto lg:p-6">
      {app.ready ? (
        <>
          <div className="flex flex-col gap-3">
            <h3 className={heading}>Sign in at {g.company}</h3>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-slate-600">{g.signIn.map((s) => <li key={s}>{s}</li>)}</ul>
            {many && (
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                {platform === "tiktok" ? "Branch this account belongs to" : "Branch, if the page's name does not say it"}
                <select className={select} value={clinic} onChange={(e) => setClinic(e.target.value)}>
                  <option value="">{platform === "tiktok" ? "Choose a branch" : "Go by the name"}</option>
                  {BRAND.clinics.map((c) => <option key={c.key} value={c.key}>{c.branch}</option>)}
                </select>
              </label>
            )}
            {state.shared && platform === "google" && (
              <label className="flex items-start gap-3 text-sm text-slate-700">
                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={thanks} onChange={(e) => setThanks(e.target.checked)} />
                <span>Let {BRAND.bot || "the bot"} thank 4 and 5 star reviews by itself. The thank-you is public on Google. Without this, it only writes a draft for staff.</span>
              </label>
            )}
            {mustChoose ? <Button disabled className="self-start">Continue to {g.company}</Button> : (
              // a plain link: it leaves for the company's own sign-in page
              <a href={go} className="inline-flex h-10 items-center gap-2 self-start rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">Continue to {g.company} <ArrowRight className="h-4 w-4" /></a>
            )}
          </div>
          {!state.shared && <details className="group rounded-xl border border-slate-200">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium"><Check className="h-4 w-4 text-emerald-600" /><span className="flex-1">The clinic&apos;s {g.company} app is set up</span><ChevronDown className="h-4 w-4 text-slate-500 group-open:rotate-180" /></summary>
            <div className="flex flex-col gap-5 border-t border-slate-100 p-4">
              <p className="break-all text-sm text-slate-600">{g.fields.id}: {app.id}</p>
              {app.from === "server" ? <p className="text-sm text-slate-600">These keys are set on the server, so they are not changed here.</p>
                : change ? form : (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="secondary" onClick={() => setChange(true)}>Change keys</Button>
                    <Button type="button" variant="ghost" disabled={pending} onClick={remove}>Remove keys</Button>
                    {error && <p role="alert" className="w-full text-sm text-red-600">{error}</p>}
                  </div>
                )}
              {list}
            </div>
          </details>}
        </>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <h3 className={heading}>Before you start</h3>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-slate-600">{g.before.map((s) => <li key={s}>{s}</li>)}</ul>
          </div>
          <div className="flex flex-col gap-3"><h3 className={heading}>Make the clinic&apos;s own app, once</h3>{list}</div>
          <div className="flex flex-col gap-3">
            <h3 className={heading}>Put its keys here</h3>
            {(platform === "facebook" || platform === "instagram") && <p className="text-sm text-slate-600">Facebook and Instagram share the same app and keys.</p>}
            {form}
          </div>
        </>
      )}
      {!!state.connected.length && <p className="text-xs text-slate-500">Connected now: {state.connected.join(", ")}</p>}
    </section>
  );
}
