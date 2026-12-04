import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { Badge, Card, NoAccess, SectionIntro, Table, Td, fmtDate } from "@/components/ui";


export default async function GovernanceSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.governance.view")) return <NoAccess />;
  const { appts, members } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    appts: await tx<{ person: string; title: string | null; office: string; office_title: string | null; unit: string; valid_from: Date; valid_to: Date | null; appointment_ref: string | null }[]>`
      SELECT pe.full_name AS person, pe.title, a.office, a.office_title, u.name AS unit, a.valid_from, a.valid_to, a.appointment_ref
        FROM appointments a JOIN persons pe ON pe.id = a.person_id JOIN org_units u ON u.id = a.org_unit_id
       ORDER BY a.valid_to NULLS FIRST, u.name`,
    members: await tx<{ council: string; kind: string; person: string; member_role: string; valid_from: Date; valid_to: Date | null }[]>`
      SELECT c.name AS council, c.kind, pe.full_name AS person, m.member_role, m.valid_from, m.valid_to
        FROM council_members m JOIN councils c ON c.id = m.council_id JOIN persons pe ON pe.id = m.person_id
       ORDER BY c.name, m.member_role`,
  }));
  return (
    <>
      <SectionIntro text="Office holders and councils. Appointments change who holds authority without changing the parish or its books. Holding an office does not grant system permissions on its own: roles are assigned in Settings." />
      <div className="grid gap-5">
        <Card title="Appointments">
          <Table head={["Person", "Office", "Unit", "From", "To", "Reference"]}>
            {appts.map((a, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{[a.title, a.person].filter(Boolean).join(" ")}</Td>
                <Td>{a.office_title ?? a.office.replace(/_/g, " ")}</Td><Td>{a.unit}</Td>
                <Td>{fmtDate(a.valid_from)}</Td><Td>{a.valid_to ? fmtDate(a.valid_to) : <Badge tone="mint">current</Badge>}</Td>
                <Td className="text-xs text-ink/60">{a.appointment_ref ?? "-"}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Councils and members">
          <Table head={["Council", "Member", "Role", "From", "To"]}>
            {members.map((m, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{m.council}</Td><Td>{m.person}</Td><Td>{m.member_role}</Td>
                <Td>{fmtDate(m.valid_from)}</Td><Td>{m.valid_to ? fmtDate(m.valid_to) : <Badge tone="mint">current</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
