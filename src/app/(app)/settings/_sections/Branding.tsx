import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Card, NoAccess, ReadOnlyNote, btnDanger, inputCls } from "@/components/ui";
import { Logo } from "@/components/shell/Logo";
import { removeLogo, uploadLogo } from "../actions";
import { loadProfile } from "./Profile";

const PALETTE = [
  { name: "Ice blue", hex: "#E6F0FA", share: "60%", use: "Page background, cards" },
  { name: "Ocean", hex: "#174A7C", share: "30%", use: "Header, sidebar, headings, buttons" },
  { name: "Mint", hex: "#2FD3A0", share: "10%", use: "Borders, highlights, active items" },
];

export default async function BrandingSection() {
  const { ctx, p } = await loadProfile();
  if (!can(ctx.principal, "settings.general.view")) return <NoAccess />;
  const editable = can(ctx.principal, "settings.general.configure");
  const logoSrc = p?.logo_mime ? `/api/branding/logo?v=${p.logo_updated_at ? new Date(p.logo_updated_at).getTime() : 0}` : null;
  const name = p?.display_name ?? ctx.tenant.name;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Diocese logo">
        <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-ocean/25 bg-ice/60 p-6 text-center">
          {logoSrc
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={logoSrc} alt="Current diocese logo" className="h-28 w-28 rounded-2xl bg-white object-contain p-1 ring-2 ring-ocean/20" />
            : <Logo size={104} />}
          <p className="max-w-sm text-xs text-ink/60">
            {logoSrc ? "Your diocese's own mark." : "No custom logo yet: the Church OS mark is shown."} Used in the header and, as modules go live,
            on receipts, statements and reports. PNG, JPEG or WebP, up to 512 KB; a square image of about 500 × 500 px works best.
          </p>
        </div>
        {editable && (
          <div className="mt-4 space-y-3">
            <ActionForm action={uploadLogo} submitLabel="Upload logo" className="flex flex-wrap items-end gap-3">
              <label className="sr-only" htmlFor="diocese-logo">Choose a diocese logo</label>
              <input id="diocese-logo" type="file" name="logo" accept="image/png,image/jpeg,image/webp" required className={`${inputCls} max-w-xs file:mr-3 file:rounded-md file:border-0 file:bg-ocean file:px-3 file:py-1 file:text-xs file:font-bold file:text-white`} />
            </ActionForm>
            {logoSrc && (
              <ActionForm action={removeLogo} submitLabel="Remove custom logo" submitClassName={btnDanger}
                confirm="Remove the custom logo and use the Church OS mark again?" />
            )}
          </div>
        )}
        <ReadOnlyNote show={!editable} />
      </Card>

      <div className="space-y-5">
        <Card title="Document header preview">
          <div className="overflow-hidden rounded-xl border border-ice-200">
            <div className="flex items-center gap-3 bg-ocean-900 px-4 py-3 text-white">
              {logoSrc
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={logoSrc} alt="" className="h-11 w-11 rounded-lg bg-white object-contain p-0.5" />
                : <Logo size={44} />}
              <div className="min-w-0">
                <div className="truncate text-sm font-extrabold uppercase tracking-wider">{name}</div>
                <div className="truncate text-[11px] text-ice/70">{[p?.postal_address, p?.phone, p?.email].filter(Boolean).join(" · ") || "Add contacts under Diocese profile"}</div>
              </div>
              <div className="ml-auto text-right text-[11px] font-bold uppercase tracking-wider text-mint">Official receipt</div>
            </div>
            <div className="space-y-1.5 bg-white px-4 py-3 text-xs text-ink/50">
              <div className="h-2 w-2/3 rounded bg-ice-200" /><div className="h-2 w-1/2 rounded bg-ice-200" /><div className="h-2 w-3/4 rounded bg-ice-200" />
              {p?.kra_pin && <div className="pt-1 font-mono text-[11px] text-ink/60">KRA PIN {p.kra_pin}</div>}
            </div>
          </div>
        </Card>
        <Card title="App palette">
          <ul className="grid gap-3 sm:grid-cols-3">
            {PALETTE.map((c) => (
              <li key={c.hex} className="rounded-xl border border-ice-200 p-3">
                <span className="block h-10 rounded-lg ring-1 ring-ink/10" style={{ background: c.hex }} />
                <div className="mt-2 text-sm font-bold text-ocean">{c.name} <span className="text-xs text-ink/50">{c.share}</span></div>
                <div className="font-mono text-[11px] text-ink/60">{c.hex}</div>
                <div className="mt-1 text-[11px] text-ink/60">{c.use}</div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
