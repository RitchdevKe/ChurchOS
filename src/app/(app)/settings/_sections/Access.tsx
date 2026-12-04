import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { Badge, Card, NoAccess, SectionIntro, Table, Td, fmtDate } from "@/components/ui";


export default async function AccessSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const { roles, assignments, delegations } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    roles: await tx<{ name: string; description: string; requires_mfa: boolean; perms: number; holders: number }[]>`
      SELECT r.name, r.description, r.requires_mfa,
             (SELECT count(*)::int FROM role_permissions rp WHERE rp.role_id = r.id) AS perms,
             (SELECT count(*)::int FROM role_assignments ra WHERE ra.role_id = r.id AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS holders
        FROM roles r ORDER BY r.name`,
    assignments: await tx<{ user_name: string; role: string; scope_type: string; unit: string | null; fe: string | null; include_descendants: boolean; approval_limit_minor: string | null; valid_from: Date; valid_to: Date | null }[]>`
      SELECT u.display_name AS user_name, r.name AS role, ra.scope_type, ou.name AS unit, f.name AS fe, ra.include_descendants,
             ra.approval_limit_minor::text AS approval_limit_minor, ra.valid_from, ra.valid_to
        FROM role_assignments ra JOIN users u ON u.id = ra.user_id JOIN roles r ON r.id = ra.role_id
        LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
       ORDER BY u.display_name, r.name`,
    delegations: await tx<{ delegator: string; delegate: string; role: string; valid_from: Date; valid_to: Date; reason: string; revoked_at: Date | null }[]>`
      SELECT a.display_name AS delegator, b.display_name AS delegate, r.name AS role, d.valid_from, d.valid_to, d.reason, d.revoked_at
        FROM delegations d JOIN users a ON a.id = d.delegator_user_id JOIN users b ON b.id = d.delegate_user_id
        JOIN role_assignments ra ON ra.id = d.role_assignment_id JOIN roles r ON r.id = ra.role_id
       ORDER BY d.valid_from DESC`,
  }));
  const money = (minor: string | null) => minor == null ? "-" :
    `${ctx.tenant.baseCurrency} ${(BigInt(minor) / BigInt(100)).toLocaleString("en-KE")}`;
  return (
    <>
      <SectionIntro text="Access = role + scope + approval limit + delegation. A role alone grants nothing until it is assigned for a scope." />
      <div className="grid gap-5">
        <Card title="Assignments">
          <Table head={["User", "Role", "Scope", "Approval limit", "From", "To"]}>
            {assignments.map((a, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{a.user_name}</Td><Td>{a.role}</Td>
                <Td>{a.scope_type === "tenant" ? <Badge tone="mint">Whole diocese</Badge> :
                  <Badge>{a.unit ?? a.fe}{a.scope_type === "org_unit" && a.include_descendants ? " + below" : ""}</Badge>}</Td>
                <Td className="tabular-nums">{money(a.approval_limit_minor)}</Td>
                <Td>{fmtDate(a.valid_from)}</Td><Td>{a.valid_to ? fmtDate(a.valid_to) : <Badge tone="mint">open</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Delegations">
          <Table head={["Delegator", "Delegate", "Authority", "From", "To", "Reason"]} empty="No delegations.">
            {delegations.map((d, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{d.delegator}</Td><Td>{d.delegate}</Td><Td>{d.role}</Td>
                <Td>{fmtDate(d.valid_from)}</Td><Td>{fmtDate(d.valid_to)}{d.revoked_at && <Badge tone="grey">revoked</Badge>}</Td>
                <Td className="text-xs">{d.reason}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Role catalogue">
          <Table head={["Role", "Description", "Permissions", "Holders", "MFA"]}>
            {roles.map((r, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{r.name}</Td><Td className="text-xs text-ink/70">{r.description}</Td>
                <Td className="tabular-nums">{r.perms}</Td><Td className="tabular-nums">{r.holders}</Td>
                <Td>{r.requires_mfa ? <Badge tone="mint">required</Badge> : <Badge tone="grey">optional</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
