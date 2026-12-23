import { RegistrationForm } from "./RegistrationLayout";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, btnGhost, fmtDate } from "@/components/ui";
import { Select } from "../../fleet/_sections/fields";
import { COUNCIL_KINDS, OFFICES, SINGLE_HOLDER, officeLabel } from "@/lib/registry/governance";
import { dateIn } from "@/lib/fleet/ops";
import { addCouncilMember, appoint, createCouncil, endAppointment, endCouncilMember } from "../governance-actions";

export default async function GovernanceSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "registration.governance.view")) return <NoAccess />;
  const cs = scopeFor(ctx.principal, "registration.governance.create");
  const createIds = cs === "all" ? null : [...cs];
  const mayCreate = cs === "all" || cs.size > 0;
  const manages = (unit: string) => cs === "all" || cs.has(unit);
  const { appts, members, units, people, councils } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    appts: await tx<{ id: string; person: string; title: string | null; office: string; office_title: string | null; unit: string; unit_id: string;
      valid_from: Date; valid_to: Date | null; appointment_ref: string | null; end_reason: string | null }[]>`
      SELECT a.id, pe.full_name AS person, pe.title, a.office, a.office_title, u.name AS unit, u.id AS unit_id, a.valid_from, a.valid_to,
             a.appointment_ref, a.end_reason
        FROM appointments a JOIN persons pe ON pe.id = a.person_id JOIN org_units u ON u.id = a.org_unit_id
       ORDER BY a.valid_to NULLS FIRST, u.name`,
    members: await tx<{ id: string; council: string; unit_id: string; person: string; member_role: string; valid_from: Date; valid_to: Date | null; end_reason: string | null }[]>`
      SELECT m.id, c.name AS council, c.org_unit_id AS unit_id, pe.full_name AS person, m.member_role, m.valid_from, m.valid_to, m.end_reason
        FROM council_members m JOIN councils c ON c.id = m.council_id JOIN persons pe ON pe.id = m.person_id
       ORDER BY c.name, m.valid_to NULLS FIRST, m.member_role`,
    units: !mayCreate ? [] : await tx<{ id: string; name: string }[]>`
      SELECT id, name FROM org_units WHERE status = 'active' AND kind <> 'scc'
         AND (${createIds}::uuid[] IS NULL OR id = ANY(${createIds}::uuid[])) ORDER BY name`,
    people: !mayCreate ? [] : await tx<{ id: string; name: string }[]>`
      SELECT id, concat_ws(' ', title, full_name) AS name FROM persons WHERE status = 'active' ORDER BY full_name`,
    councils: !mayCreate ? [] : await tx<{ id: string; name: string }[]>`
      SELECT c.id, c.name || ' (' || o.name || ')' AS name FROM councils c JOIN org_units o ON o.id = c.org_unit_id
       WHERE (${createIds}::uuid[] IS NULL OR c.org_unit_id = ANY(${createIds}::uuid[])) ORDER BY c.name`,
  }));
  const today = dateIn(new Date(), ctx.tenant.timezone); // the diocese's date, not UTC
  const officeOptions = OFFICES.map((o) => ({ value: o, label: officeLabel(o) + (SINGLE_HOLDER.has(o) ? "" : " (several allowed)") }));

  return (
    <>
      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="grid gap-5">
          <Card title="Appointments">
            <Table head={["Person", "Office", "Unit", "From", "To", "Reference", ""]}>
              {appts.map((a) => (
                <tr key={a.id}>
                  <Td className="font-semibold text-ocean">{[a.title, a.person].filter(Boolean).join(" ")}</Td>
                  <Td>{a.office_title ?? officeLabel(a.office)}</Td><Td>{a.unit}</Td>
                  <Td>{fmtDate(a.valid_from)}</Td>
                  <Td>{a.valid_to ? <>{fmtDate(a.valid_to)}{a.end_reason && <div className="text-[11px] text-ink/60">{a.end_reason}</div>}</> : <Badge tone="mint">current</Badge>}</Td>
                  <Td className="text-xs text-ink/60">{a.appointment_ref ?? "-"}</Td>
                  <Td>{!a.valid_to && manages(a.unit_id) && <EndTerm action={endAppointment.bind(null, a.id)} id={`ea-${a.id}`} today={today} />}</Td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Councils and members">
            <Table head={["Council", "Member", "Role", "From", "To", ""]} empty="No councils recorded yet.">
              {members.map((m) => (
                <tr key={m.id}>
                  <Td className="font-semibold text-ocean">{m.council}</Td><Td>{m.person}</Td><Td>{m.member_role}</Td>
                  <Td>{fmtDate(m.valid_from)}</Td>
                  <Td>{m.valid_to ? <>{fmtDate(m.valid_to)}{m.end_reason && <div className="text-[11px] text-ink/60">{m.end_reason}</div>}</> : <Badge tone="mint">current</Badge>}</Td>
                  <Td>{!m.valid_to && manages(m.unit_id) && <EndTerm action={endCouncilMember.bind(null, m.id)} id={`em-${m.id}`} today={today} />}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        {mayCreate && (
          <div className="space-y-5">
            <RegistrationForm title="Record an appointment">
              <ActionForm action={appoint} submitLabel="Record appointment" className="space-y-3">
                <Select label="Person" name="personId" id="ap-person" required placeholder="Choose..." options={people.map((p) => ({ value: p.id, label: p.name }))}
                  hint="Register the person first under People & users." />
                <Select label="Office" name="office" id="ap-office" required placeholder="Choose..." options={officeOptions} />
                <Field label="Office title (if 'Other' or more specific)" name="officeTitle" id="ap-title" maxLength={80} placeholder="e.g. Youth Chaplain" />
                <Select label="Unit" name="unitId" id="ap-unit" required placeholder="Choose..." options={units.map((u) => ({ value: u.id, label: u.name }))} />
                <div className="grid grid-cols-2 gap-3">
                  <Field label="From" name="validFrom" id="ap-from" type="date" required defaultValue={today} />
                  <Field label="Decree / reference" name="appointmentRef" id="ap-ref" maxLength={80} />
                </div>
                <label className="flex items-center gap-2 text-xs text-ink/70">
                  <input type="checkbox" name="replaceCurrent" /> Replaces the current holder (their term ends that day)
                </label>
              </ActionForm>
            </RegistrationForm>
            <RegistrationForm title="Record a council">
              <ActionForm action={createCouncil} submitLabel="Record council" className="space-y-3">
                <Select label="Unit" name="unitId" id="cc-unit" required placeholder="Choose..." options={units.map((u) => ({ value: u.id, label: u.name }))} />
                <Select label="Kind" name="kind" id="cc-kind" required placeholder="Choose..." options={COUNCIL_KINDS.map((k) => ({ value: k, label: officeLabel(k) }))} />
                <Field label="Name" name="name" id="cc-name" required minLength={3} maxLength={120} placeholder="e.g. St. Joseph Parish Finance Council" />
              </ActionForm>
            </RegistrationForm>
            {councils.length > 0 && (
              <RegistrationForm title="Add a council member">
                <ActionForm action={addCouncilMember} submitLabel="Add member" className="space-y-3">
                  <Select label="Council" name="councilId" id="cm-council" required placeholder="Choose..." options={councils.map((c) => ({ value: c.id, label: c.name }))} />
                  <Select label="Person" name="personId" id="cm-person" required placeholder="Choose..." options={people.map((p) => ({ value: p.id, label: p.name }))} />
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Role" name="memberRole" id="cm-role" defaultValue="member" maxLength={40} placeholder="chair, secretary..." />
                    <Field label="From" name="validFrom" id="cm-from" type="date" required defaultValue={today} />
                  </div>
                </ActionForm>
              </RegistrationForm>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function EndTerm({ action, id, today }: { action: Parameters<typeof ActionForm>[0]["action"]; id: string; today: string }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-bold text-ocean">End</summary>
      <div className="mt-2 w-56">
        <ActionForm action={action} submitLabel="End term" submitClassName={btnGhost} className="space-y-2">
          <Field label="Ends on" name="validTo" id={`${id}-to`} type="date" required defaultValue={today} />
          <Field label="Reason" name="reason" id={`${id}-r`} required minLength={5} maxLength={300} />
        </ActionForm>
      </div>
    </details>
  );
}
