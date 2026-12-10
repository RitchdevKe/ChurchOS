import { Building2, Globe, Mail, MapPin, Phone } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Card, Field, NoAccess, ReadOnlyNote, fmtDateTime } from "@/components/ui";
import { Logo } from "@/components/shell/Logo";
import { updateProfile } from "../actions";

export type ProfileRow = {
  display_name: string; legal_name: string | null; motto: string | null; physical_address: string | null;
  postal_address: string | null; phone: string | null; email: string | null; website: string | null;
  kra_pin: string | null; registration_number: string | null; logo_mime: string | null;
  logo_updated_at: Date | null; updated_at: Date; updated_by_name: string | null;
};

export async function loadProfile() {
  const ctx = await requireContext();
  const [p] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => tx<ProfileRow[]>`
    SELECT p.display_name, p.legal_name, p.motto, p.physical_address, p.postal_address, p.phone, p.email, p.website,
           p.kra_pin, p.registration_number, p.logo_mime, p.logo_updated_at, p.updated_at, u.display_name AS updated_by_name
      FROM tenant_profiles p LEFT JOIN users u ON u.id = p.updated_by`);
  return { ctx, p };
}

export default async function ProfileSection() {
  const { ctx, p } = await loadProfile();
  if (!can(ctx.principal, "settings.general.view")) return <NoAccess />;
  const editable = can(ctx.principal, "settings.general.configure");
  const v = (x: string | null | undefined) => x ?? "";

  return (
    <div className="grid gap-5 xl:grid-cols-[340px_1fr]">
      <Card title="Diocese at a glance" className="order-last xl:order-first">
        <div className="flex flex-col items-center rounded-2xl border-2 border-dashed border-ocean/20 bg-ice/60 p-5 text-center">
          {p?.logo_mime
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={`/api/branding/logo?v=${p.logo_updated_at ? new Date(p.logo_updated_at).getTime() : 0}`} alt="Diocese logo" className="h-24 w-24 rounded-2xl bg-white object-contain p-1 ring-2 ring-ocean/20" />
            : <Logo size={88} />}
          <div className="mt-3 text-lg font-black text-ocean">{p?.display_name ?? ctx.tenant.name}</div>
          {p?.motto && <div className="text-sm italic text-ink/60">&ldquo;{p.motto}&rdquo;</div>}
        </div>
        <ul className="mt-4 space-y-2.5 text-sm">
          <Info icon={<Building2 className="h-4 w-4" />} label="Legal owner" value={p?.legal_name} />
          <Info icon={<MapPin className="h-4 w-4" />} label="Address" value={p?.physical_address} />
          <Info icon={<Phone className="h-4 w-4" />} label="Phone" value={p?.phone} />
          <Info icon={<Mail className="h-4 w-4" />} label="Email" value={p?.email} />
          <Info icon={<Globe className="h-4 w-4" />} label="Website" value={p?.website} />
        </ul>
        <p className="mt-4 border-t border-ice-200 pt-3 text-xs text-ink/50">
          Last updated {fmtDateTime(p?.updated_at, ctx.tenant.timezone)}{p?.updated_by_name ? ` by ${p.updated_by_name}` : ""}
        </p>
      </Card>

      <Card title="Official & regulatory details">
        <ActionForm action={updateProfile} submitLabel="Save changes" resetOnSuccess={false} readOnly={!editable} className="grid gap-4 sm:grid-cols-2">
          <fieldset disabled={!editable} className="contents">
            <Field label="Display name" name="displayName" defaultValue={v(p?.display_name ?? ctx.tenant.name)} required className="sm:col-span-2"
              hint="Shown in the header, on statements and receipts." />
            <Field label="Legal / canonical owner" name="legalName" defaultValue={v(p?.legal_name)} className="sm:col-span-2"
              placeholder="e.g. Registered Trustees of the Catholic Diocese of ..." hint="The registered body that owns property and funds. Separate from the org structure." />
            <Field label="Motto" name="motto" defaultValue={v(p?.motto)} className="sm:col-span-2" />
            <Field label="Physical address" name="physicalAddress" defaultValue={v(p?.physical_address)} />
            <Field label="Postal address" name="postalAddress" defaultValue={v(p?.postal_address)} placeholder="P.O. Box ..." />
            <Field label="Official phone" name="phone" defaultValue={v(p?.phone)} placeholder="+254 ..." />
            <Field label="Official email" name="email" type="email" defaultValue={v(p?.email)} />
            <Field label="Website" name="website" defaultValue={v(p?.website)} placeholder="https://" />
            <Field label="KRA PIN" name="kraPin" defaultValue={v(p?.kra_pin)} placeholder="P051234567X" className="font-mono" />
            <Field label="Registration number" name="registrationNumber" defaultValue={v(p?.registration_number)} className="sm:col-span-2"
              hint="Certificate of registration of the trustees, or other legal reference." />
          </fieldset>
        </ActionForm>
        <ReadOnlyNote show={!editable} />
      </Card>
    </div>
  );
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string | null | undefined }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="mt-0.5 text-ocean/70">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-ocean/60">{label}</span>
        <span className={value ? "break-words text-ink" : "text-ink/40"}>{value ?? "Not set"}</span>
      </span>
    </li>
  );
}
