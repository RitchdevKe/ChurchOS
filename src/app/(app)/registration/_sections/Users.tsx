import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { Badge, Card, NoAccess, SectionIntro, Table, Td, fmtDateTime } from "@/components/ui";


export default async function UsersSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.user.view")) return <NoAccess />;
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ display_name: string; email: string; status: string; mfa: boolean; last_sign_in_at: Date | null; person: string | null; roles: string | null }[]>`
      SELECT u.display_name, u.email, u.status, u.mfa_enrolled_at IS NOT NULL AS mfa, u.last_sign_in_at, pe.full_name AS person,
             (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
               WHERE ra.user_id = u.id AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS roles
        FROM users u LEFT JOIN persons pe ON pe.id = u.person_id ORDER BY u.display_name`);
  return (
    <>
      <SectionIntro text="Login accounts. A user may be linked to a person record, but people do not need a login. Roles and scopes are managed in Settings > Roles & access." />
      <Card>
        <Table head={["User", "Linked person", "Roles", "MFA", "Status", "Last sign-in"]}>
          {rows.map((r, i) => (
            <tr key={i}>
              <Td className="font-semibold text-ocean">{r.display_name}<div className="text-xs font-normal text-ink/60">{r.email}</div></Td>
              <Td>{r.person ?? "-"}</Td><Td className="text-xs">{r.roles ?? "-"}</Td>
              <Td>{r.mfa ? <Badge tone="mint">enrolled</Badge> : <Badge tone="grey">not enrolled</Badge>}</Td>
              <Td><Badge tone={r.status === "active" ? "mint" : "grey"}>{r.status}</Badge></Td>
              <Td className="text-xs">{fmtDateTime(r.last_sign_in_at, ctx.tenant.timezone)}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
