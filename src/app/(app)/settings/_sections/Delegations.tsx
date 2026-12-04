import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, btnDanger, fmtDate, inputCls, labelCls } from "@/components/ui";
import { createDelegation, revokeDelegation } from "../access-actions";

export default async function DelegationsSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const admin = can(ctx.principal, "settings.access.administer");
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    rows: await tx<{ id: string; delegator: string; delegate: string; role: string; scope: string | null; valid_from: Date; valid_to: Date; reason: string; revoked_at: Date | null }[]>`
      SELECT d.id, a.display_name AS delegator, b.display_name AS delegate, r.name AS role,
             coalesce(ou.name, f.name) AS scope, d.valid_from, d.valid_to, d.reason, d.revoked_at
        FROM delegations d JOIN users a ON a.id = d.delegator_user_id JOIN users b ON b.id = d.delegate_user_id
        JOIN role_assignments ra ON ra.id = d.role_assignment_id JOIN roles r ON r.id = ra.role_id
        LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
       ORDER BY d.valid_from DESC`,
    assignments: await tx<{ id: string; label: string }[]>`
      SELECT ra.id, u.display_name || ' · ' || r.name || ' · ' || coalesce(ou.name, f.name, 'Whole diocese') AS label
        FROM role_assignments ra JOIN users u ON u.id = ra.user_id JOIN roles r ON r.id = ra.role_id
        LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
       WHERE ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
       ORDER BY u.display_name`,
    users: await tx<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE status IN ('active','invited') ORDER BY display_name`,
  }));
  const now = new Date();

  return (
    <div className="space-y-5">
      <Card title="Delegations">
        <Table head={["Delegator", "Delegate", "Authority", "Scope", "From", "To", "Status", "Reason", ""]} empty="No delegations.">
          {data.rows.map((d) => {
            const live = !d.revoked_at && d.valid_to > now;
            const status = d.revoked_at ? <Badge tone="grey">revoked</Badge> : d.valid_to <= now ? <Badge tone="grey">expired</Badge>
              : d.valid_from > now ? <Badge tone="amber">scheduled</Badge> : <Badge tone="mint">active</Badge>;
            return (
              <tr key={d.id}>
                <Td className="font-semibold text-ocean">{d.delegator}</Td><Td>{d.delegate}</Td><Td>{d.role}</Td>
                <Td>{d.scope ?? "Whole diocese"}</Td>
                <Td className="whitespace-nowrap">{fmtDate(d.valid_from, ctx.tenant.timezone)}</Td>
                <Td className="whitespace-nowrap">{fmtDate(d.valid_to, ctx.tenant.timezone)}</Td>
                <Td>{status}</Td>
                <Td className="max-w-[220px] text-xs text-ink/70">{d.reason}</Td>
                <Td className="text-right">
                  {admin && live && <ActionForm action={revokeDelegation.bind(null, d.id)} submitLabel="Revoke" submitClassName={btnDanger}
                    confirm={`Revoke the delegation from ${d.delegator} to ${d.delegate}?`} />}
                </Td>
              </tr>
            );
          })}
        </Table>
      </Card>

      {admin && (
        <Card title="Delegate authority">
          <ActionForm action={createDelegation} submitLabel="Record delegation" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <div className="md:col-span-2">
              <label className={labelCls} htmlFor="assignmentId">Authority being delegated</label>
              <select id="assignmentId" name="assignmentId" required defaultValue="" className={inputCls}>
                <option value="" disabled>Choose an active assignment...</option>
                {data.assignments.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className={labelCls} htmlFor="delegateUserId">Delegate</label>
              <select id="delegateUserId" name="delegateUserId" required defaultValue="" className={inputCls}>
                <option value="" disabled>Choose a person...</option>
                {data.users.filter((u) => u.id !== ctx.user.id).map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}
              </select>
            </div>
            <Field label="From" name="validFrom" type="date" required />
            <Field label="To" name="validTo" type="date" required hint="At most 180 days." />
            <Field label="Reason" name="reason" required placeholder="e.g. Parish priest on retreat" className="md:col-span-2" />
          </ActionForm>
          <p className="mt-3 text-xs text-ink/60">The delegate gets exactly that assignment&apos;s permissions, scope and approval limit for the dates given. Every use is audited.</p>
        </Card>
      )}
    </div>
  );
}
