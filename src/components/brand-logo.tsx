import { BRAND } from "@/lib/brand";

/** The clinic's logo; one that has given none shows its name (short: its first letter). */
export function BrandLogo({ className, short = false, chip = short }: { className?: string; short?: boolean; /** on a chip that stays white in dark mode */ chip?: boolean }) {
  if (!BRAND.logo) {
    return <span className={`px-1 text-center text-sm font-bold leading-tight ${chip ? "text-[#1e293b]" : "text-slate-800"}`}>{short ? BRAND.name.replace(/^klinik\s+/i, "").charAt(0) : BRAND.name}</span>;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={BRAND.logo} alt={short ? "" : BRAND.home ? "Hijraa Clinic" : BRAND.name} className={className} />;
}
