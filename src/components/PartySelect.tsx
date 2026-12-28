import Link from "next/link";
import { inputCls, labelCls } from "@/components/ui";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { partyOptions, type PartyUse } from "@/lib/registration-registers";

/** Choose a registered outside organisation. Loads its own list, so any server-rendered form can use it. */
export async function PartySelect({ use, label, name, id, required, defaultValue, className, self }: {
  use: PartyUse; label: string; name: string; id: string; required?: boolean; defaultValue?: string | null; className?: string;
  /** Adds a choice to pay back the person the bill is for. */
  self?: string;
}) {
  const ctx = await requireContext();
  const options = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => partyOptions(tx, use));
  return (
    <div className={className}>
      <label className={labelCls} htmlFor={id}>{label}</label>
      <select id={id} name={name} required={required} defaultValue={defaultValue ?? ""} className={inputCls}>
        <option value="">{required ? "Choose..." : "Not recorded"}</option>
        {self && <option value="self">{self}</option>}
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <p className="mt-1 text-xs text-ink/70">
        {can(ctx.principal, "registration.partner.create")
          ? <>Not listed? <Link href="/registration/partners" className="font-bold text-ocean underline">Register it</Link></>
          : "Not listed? Ask your administrator to register it."}
      </p>
    </div>
  );
}
