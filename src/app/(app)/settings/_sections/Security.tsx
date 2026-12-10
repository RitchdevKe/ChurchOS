import { ShieldAlert, ShieldCheck } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, ReadOnlyNote, Table, Td, fmtDateTime } from "@/components/ui";
import { updateSecurity } from "../actions";

export default async function SecuritySection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const admin = can(ctx.principal, "settings.access.administer");
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    s: (await tx<{ mfa_required_for_privileged: boolean; session_hours: number }[]>`SELECT mfa_required_for_privileged, session_hours FROM tenant_settings`)[0],
    pending: await tx<{ display_name: string; email: string; roles: string; last_sign_in_at: Date | null }[]>`
      SELECT u.display_name, u.email, string_agg(DISTINCT r.name, ', ') AS roles, u.last_sign_in_at
        FROM users u JOIN role_assignments ra ON ra.user_id = u.id JOIN roles r ON r.id = ra.role_id
       WHERE r.requires_mfa AND u.mfa_enrolled_at IS NULL AND u.status IN ('active','invited')
         AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
       GROUP BY u.id ORDER BY u.display_name`,
    privileged: (await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM roles WHERE requires_mfa`)[0].n,
  }));

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_1fr]">
      <Card title="Sign-in security">
        <div className={`mb-4 flex items-start gap-3 rounded-xl p-3 text-sm ${data.s.mfa_required_for_privileged ? "bg-mint/15 text-ocean-900" : "bg-red-50 text-red-900"}`}>
          {data.s.mfa_required_for_privileged ? <ShieldCheck className="h-5 w-5 shrink-0" /> : <ShieldAlert className="h-5 w-5 shrink-0" />}
          <span>{data.s.mfa_required_for_privileged
            ? `Two-step verification is required for the ${data.privileged} privileged roles (finance, HR, payroll and administration).`
            : "Two-step verification is OFF for privileged roles. The blueprint requires it for finance, HR, payroll and admin roles."}</span>
        </div>
        <ActionForm action={updateSecurity} submitLabel="Save security settings" resetOnSuccess={false} className="space-y-4" readOnly={!admin}>
          <fieldset disabled={!admin} className="space-y-4">
            <label className="flex items-start gap-2 text-sm font-semibold text-ocean">
              <input type="checkbox" name="mfaRequired" value="on" defaultChecked={data.s.mfa_required_for_privileged} className="mt-0.5 h-4 w-4 accent-ocean" />
              <span>Require two-step verification for privileged roles<span className="block text-xs font-normal text-ink/60">Recommended. Turning this off is recorded in the audit trail.</span></span>
            </label>
            <Field label="Session length (hours)" name="sessionHours" type="number" min={1} max={24} defaultValue={data.s.session_hours}
              hint="Users are signed out after this long and must sign in again." />
          </fieldset>
        </ActionForm>
        <ReadOnlyNote show={!admin} />
      </Card>

      <Card title="Privileged users without two-step verification" actions={<Badge tone={data.pending.length ? "amber" : "mint"}>{data.pending.length}</Badge>}>
        <Table head={["User", "Email", "Privileged roles", "Last sign-in"]} empty="Everyone in a privileged role has set up two-step verification.">
          {data.pending.map((u) => (
            <tr key={u.email}>
              <Td className="font-semibold text-ocean">{u.display_name}</Td><Td className="text-xs">{u.email}</Td>
              <Td className="text-xs">{u.roles}</Td><Td className="whitespace-nowrap text-xs">{u.last_sign_in_at ? fmtDateTime(u.last_sign_in_at, ctx.tenant.timezone) : "Never"}</Td>
            </tr>
          ))}
        </Table>
        {data.pending.length > 0 && <p className="mt-3 text-xs text-ink/60">{data.s.mfa_required_for_privileged
          ? "These users will be asked to set up an authenticator app the next time they sign in."
          : "These users will be prompted to enrol once two-step verification is required again."}</p>}
      </Card>
    </div>
  );
}
