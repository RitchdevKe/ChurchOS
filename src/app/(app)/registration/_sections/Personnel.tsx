import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { scopeFor } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Table, Td } from "@/components/ui";
import { Select } from "../../fleet/_sections/fields";
import { registerPerson } from "../registry-actions";

const CATEGORY: Record<string, string> = { clergy: "Clergy", religious: "Religious", lay: "Lay", other: "Other" };

export default async function PersonnelSection() {
  const ctx = await requireContext();
  const p = ctx.principal;
  const scope = scopeFor(p, "registration.person.view");
  if (scope !== "all" && scope.size === 0) return <NoAccess />;
  const ids = scope === "all" ? null : [...scope];
  const createScope = scopeFor(p, "registration.person.create");
  const createIds = createScope === "all" ? null : [...createScope];

  const { people, units } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const people = await tx<{ id: string; name: string; category: string; status: string; unit: string; number: string; reg_id: string;
      steward: string | null; uses: string | null }[]>`
      SELECT pe.id, concat_ws(' ', pe.title, pe.full_name) AS name, pe.category, pe.status, o.name AS unit, r.number, r.id AS reg_id,
             su.display_name AS steward,
             concat_ws(', ',
               CASE WHEN EXISTS (SELECT 1 FROM users u WHERE u.person_id = pe.id) THEN 'login' END,
               CASE WHEN EXISTS (SELECT 1 FROM drivers d WHERE d.person_id = pe.id) THEN 'driver' END,
               CASE WHEN EXISTS (SELECT 1 FROM appointments a WHERE a.person_id = pe.id AND (a.valid_to IS NULL OR a.valid_to > current_date)) THEN 'appointment' END,
               CASE WHEN EXISTS (SELECT 1 FROM council_members c WHERE c.person_id = pe.id) THEN 'council' END,
               CASE WHEN EXISTS (SELECT 1 FROM vehicle_custodians v WHERE v.person_id = pe.id) THEN 'vehicle custodian' END) AS uses
        FROM persons pe
        JOIN registrations r ON r.kind = 'person' AND r.record_id = pe.id
        JOIN org_units o ON o.id = r.owner_org_unit_id
        LEFT JOIN users su ON su.id = r.steward_user_id
       WHERE (${ids}::uuid[] IS NULL OR r.owner_org_unit_id = ANY(${ids}::uuid[]))
       ORDER BY pe.full_name`;
    const units = createScope !== "all" && createScope.size === 0 ? [] : await tx<{ id: string; name: string }[]>`
      SELECT id, name FROM org_units WHERE status = 'active' AND kind <> 'scc'
         AND (${createIds}::uuid[] IS NULL OR id = ANY(${createIds}::uuid[])) ORDER BY name`;
    return { people, units };
  });

  return (
    <>
      <SectionIntro text="People registered once and used everywhere: logins, drivers, vehicle custodians, appointments and councils all point at the same record. Only what operations need is kept; religious and family details are not collected." />
      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <Card title={`People (${people.length})`}>
          <Table head={["Number", "Person", "Registered by", "Used as", "Status"]} empty="No people registered in your units.">
            {people.map((x) => (
              <tr key={x.id}>
                <Td><Link href={`/registration/registry/${x.reg_id}`} className="font-mono text-xs font-bold text-ocean underline">{x.number}</Link></Td>
                <Td className="font-semibold">{x.name}<div className="text-xs font-normal text-ink/60">{CATEGORY[x.category]}</div></Td>
                <Td className="text-xs">{x.unit}<div className="text-ink/60">Steward: {x.steward ?? "none"}</div></Td>
                <Td className="text-xs">{x.uses || <span className="text-ink/40">not used yet</span>}</Td>
                <Td><Badge tone={x.status === "active" ? "mint" : "grey"}>{x.status}</Badge></Td>
              </tr>
            ))}
          </Table>
        </Card>
        {units.length > 0 && (
          <Card title="Register a person">
            <ActionForm action={registerPerson} submitLabel="Register" className="space-y-3">
              <Field label="Full name" name="fullName" id="pp-name" required minLength={3} maxLength={120} />
              <div className="grid grid-cols-2 gap-3">
                <Field label="Title (optional)" name="title" id="pp-title" maxLength={40} placeholder="e.g. Fr., Sr." />
                <Select label="Category" name="category" id="pp-cat" defaultValue="lay" options={Object.entries(CATEGORY).map(([value, label]) => ({ value, label }))} />
              </div>
              <Select label="Registered by (owning unit)" name="homeUnitId" id="pp-unit" required placeholder="Choose..."
                options={units.map((u) => ({ value: u.id, label: u.name }))} hint="This unit answers for keeping the record right." />
              <Field label="Phone (optional)" name="phone" id="pp-phone" inputMode="tel" placeholder="+254 7..." />
              <Field label="Email (optional)" name="email" id="pp-email" type="email" />
              <label className="flex items-center gap-2 text-xs text-ink/70">
                <input type="checkbox" name="confirmDuplicate" /> This is a different person with the same name
              </label>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
