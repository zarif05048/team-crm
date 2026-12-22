"use client";

import { useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadFlyer } from "@/app/(app)/bot/actions";
import { MAX_FLYERS } from "@/lib/bot-page";

const SIDE = 1600, BYTES = 600_000;   // sharp on a phone, light on the free plan

/** A picture as a JPEG small enough to send: WhatsApp, Facebook, Instagram
 *  and TikTok all take one, and none of them needs more than this. */
async function small(pic: ImageBitmap | HTMLCanvasElement): Promise<Blob> {
  let side = Math.min(1, SIDE / Math.max(pic.width, pic.height)), out: Blob | null = null;
  for (const quality of [0.86, 0.76, 0.66, 0.6]) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(pic.width * side)); c.height = Math.max(1, Math.round(pic.height * side));
    const g = c.getContext("2d")!;
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, c.width, c.height);   // a see-through PNG would turn black
    g.drawImage(pic, 0, 0, c.width, c.height);
    out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", quality));
    if (out && out.size <= BYTES) break;
    side *= 0.85;
  }
  if (!out) throw new Error("no picture");
  return out;
}

/** The first pages of a PDF, each as a picture: Facebook, Instagram, TikTok and
 *  the website chat cannot show a PDF, and on WhatsApp a picture is seen at
 *  once. The reader is fetched only when somebody picks a PDF; public/pdfjs
 *  holds its decoders for print files (CMYK, JPEG 2000). */
async function pdfPages(file: File, most: number): Promise<{ pages: Blob[]; total: number }> {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdf.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
  const loading = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()), wasmUrl: "/pdfjs/", iccUrl: "/pdfjs/" });
  try {
    const doc = await loading.promise, pages: Blob[] = [];
    for (let n = 1; n <= Math.min(most, doc.numPages); n++) {
      const page = await doc.getPage(n), one = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: SIDE / Math.max(one.width, one.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      pages.push(await small(canvas));
    }
    return { pages, total: doc.numPages };
  } finally { void loading.destroy(); }
}

const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
async function picture(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  try { return await small(bmp); } finally { bmp.close(); }
}

export function FlyerPicker({ urls, onChange, busy, setBusy }: {
  urls: string[]; onChange: (next: (urls: string[]) => string[]) => void; busy: boolean; setBusy: (b: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");

  const add = async (files: File[]) => {
    setError("");
    let room = MAX_FLYERS - urls.length;
    setBusy(true);
    try {
      for (const file of files) {
        if (room < 1) { setError(`Up to ${MAX_FLYERS} pictures. "${file.name}" was not added.`); break; }
        let jpegs: Blob[];
        try {
          if (isPdf(file)) {
            const { pages, total } = await pdfPages(file, room);
            jpegs = pages;
            if (total > pages.length) setError(`"${file.name}" has ${total} pages. Only the first ${pages.length === 1 ? "page was" : `${pages.length} were`} added.`);
          } else jpegs = [await picture(file)];
        } catch (e) {
          setError((e as Error)?.name === "PasswordException" ? `"${file.name}" is locked with a password. Upload one without a password.`
            : `"${file.name}" could not be opened. Use a JPG, PNG or PDF.`);
          continue;
        }
        for (const jpeg of jpegs) {
          const form = new FormData(); form.set("file", jpeg, "flyer.jpg");
          const r = await uploadFlyer(form).catch(() => ({ ok: false as const, error: "No connection. The picture was not uploaded." }));
          if (r.ok) { room--; onChange((had) => [...had, r.url]); } else setError(r.error);
        }
      }
    } finally { setBusy(false); if (input.current) input.current.value = ""; }
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-slate-500">
        Flyer or infographic (optional). The bot sends it when a patient asks about this. It cannot read the flyer, so write the details above too. Each PDF page becomes a picture, up to 3 in all.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {urls.map((u, i) => (
          <div key={u} className="relative">
            <a href={u} target="_blank" rel="noopener noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={u} alt={`Flyer ${i + 1}`} className="h-24 w-24 rounded-lg border border-slate-200 object-cover" />
            </a>
            <button type="button" disabled={busy} onClick={() => onChange((had) => had.filter((x) => x !== u))} aria-label={`Remove flyer ${i + 1}`}
              className="absolute -right-2 -top-2 flex h-8 w-8 items-center justify-center rounded-full border border-slate-300 bg-surface text-slate-600 hover:text-red-600">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        {urls.length < MAX_FLYERS && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
            <ImagePlus className="h-4 w-4" /> {busy ? "Uploading…" : urls.length ? "Add another" : "Upload picture or PDF"}
          </Button>
        )}
        <input ref={input} type="file" accept="image/*,application/pdf,.pdf" multiple className="hidden" aria-label="Flyer picture" onChange={(e) => void add([...(e.target.files ?? [])])} />
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
