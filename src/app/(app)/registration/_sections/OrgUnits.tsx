import { RegistrationForm } from "./RegistrationLayout";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, Table, Td, fmtDate, inputCls, labelCls } from "@/components/ui";
import { createOrgUnit, transferOrgUnit } from "../actions";


type Unit = { id: string; kind: string; name: string; code: string; status: string; parent_id: string | null };

const KIND_LABEL: Record<string, string> = {
  diocese: "Diocese", deanery: "Deanery", parish: "Parish", outstation: "Outstation", scc: "SCC",
  department: "Department", project: "Project", cost_centre: "Cost centre",
};

export default async function OrganisationSection() {
  const ctx = await requireContext();
  const p = ctx.principal;
  const scope = scopeFor(p, "registration.org_unit.view");
  if (scope !== "all" && scope.size === 0) return <NoAccess />;
  const ids = scope === "all" ? null : [...scope];

  const { units, history } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const units = await tx<Unit[]>`
      SELECT u.id, u.kind, u.name, u.code, u.status, r.parent_id
        FROM org_units u
        LEFT JOIN org_unit_relationships r ON r.child_id = u.id AND r.valid_from <= current_date
             AND (r.valid_to IS NULL OR r.valid_to > current_date)
       WHERE (${ids}::uuid[] IS NULL OR u.id = ANY(${ids}::uuid[]))
       ORDER BY u.name`;
    const history = await tx<{ child: string; parent: string; valid_from: Date; valid_to: Date | null; reason: string }[]>`
      SELECT c.name AS child, pa.name AS parent, r.valid_from, r.valid_to, r.reason
        FROM org_unit_relationships r JOIN org_units c ON c.id = r.child_id JOIN org_units pa ON pa.id = r.parent_id
       WHERE (${ids}::uuid[] IS NULL OR r.child_id = ANY(${ids}::uuid[]))
         AND (r.valid_to IS NOT NULL OR r.reason <> 'Initial registration')
       ORDER BY r.created_at DESC LIMIT 25`;
    return { units, history };
  });

  // Build a tree from today's relationships; units whose parent is outside scope become roots.
  const byParent = new Map<string | null, Unit[]>();
  const visible = new Set(units.map((u) => u.id));
  for (const u of units) {
    const key = u.parent_id && visible.has(u.parent_id) ? u.parent_id : null;
    byParent.set(key, [...(byParent.get(key) ?? []), u]);
  }
  const rows: { u: Unit; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const u of byParent.get(parent) ?? []) { rows.push({ u, depth }); walk(u.id, depth + 1); }
  };
  walk(null, 0);

  const createTargets = units.filter((u) => u.kind !== "scc" && can(p, "registration.org_unit.create", { orgUnitId: u.id }));
  const transferable = units.filter((u) => u.kind !== "diocese" && can(p, "registration.org_transfer.approve", { orgUnitId: u.id }));
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>

      <div className={`grid items-start gap-5 ${createTargets.length || transferable.length ? "xl:grid-cols-[minmax(0,1fr)_22rem]" : ""}`}>
        <Card title="Structure today" className="order-2 min-w-0 xl:order-1">
          <Table head={["Unit", "Type", "Code", "Status"]}>
            {rows.map(({ u, depth }) => (
              <tr key={u.id}>
                <Td><span style={{ paddingLeft: depth * 20 }} className="inline-flex items-center gap-2 font-semibold text-ocean">
                  {depth > 0 && <span className="text-ocean/30">└</span>}{u.name}</span></Td>
                <Td><Badge tone={u.kind === "parish" ? "mint" : "ocean"}>{KIND_LABEL[u.kind]}</Badge></Td>
                <Td className="font-mono text-xs">{u.code}</Td>
                <Td><Badge tone={u.status === "active" ? "mint" : "grey"}>{u.status}</Badge></Td>
              </tr>
            ))}
          </Table>
        </Card>

        {(createTargets.length > 0 || transferable.length > 0) && <div className="order-1 space-y-3 xl:order-2">
          {createTargets.length > 0 && (
            <RegistrationForm title="Register a unit">
              <ActionForm action={createOrgUnit} submitLabel="Register">
                <div><label className={labelCls} htmlFor="kind">Type</label>
                  <select id="kind" name="kind" className={inputCls} defaultValue="outstation">
                    {["deanery", "parish", "outstation", "scc", "department", "project", "cost_centre"].map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select></div>
                <div><label className={labelCls} htmlFor="name">Name</label><input id="name" name="name" required className={inputCls} /></div>
                <div><label className={labelCls} htmlFor="code">Code</label><input id="code" name="code" required className={inputCls} placeholder="e.g. OST-012" /></div>
                <div><label className={labelCls} htmlFor="parentId">Parent</label>
                  <select id="parentId" name="parentId" className={inputCls}>
                    {createTargets.map((u) => <option key={u.id} value={u.id}>{u.name} ({KIND_LABEL[u.kind]})</option>)}
                  </select></div>
                <div><label className={labelCls} htmlFor="validFrom">Effective from</label><input id="validFrom" name="validFrom" type="date" defaultValue={today} required className={inputCls} /></div>
              </ActionForm>
            </RegistrationForm>
          )}

          {transferable.length > 0 && (
            <RegistrationForm title="Transfer a unit">
              <ActionForm action={transferOrgUnit} submitLabel="Record transfer">
                <div><label className={labelCls} htmlFor="childId">Unit</label>
                  <select id="childId" name="childId" className={inputCls}>
                    {transferable.map((u) => <option key={u.id} value={u.id}>{u.name} ({KIND_LABEL[u.kind]})</option>)}
                  </select></div>
                <div><label className={labelCls} htmlFor="newParentId">New parent</label>
                  <select id="newParentId" name="newParentId" className={inputCls}>
                    {units.filter((u) => ["diocese", "deanery", "parish"].includes(u.kind)).map((u) => <option key={u.id} value={u.id}>{u.name} ({KIND_LABEL[u.kind]})</option>)}
                  </select></div>
                <div><label className={labelCls} htmlFor="effective">Effective date</label><input id="effective" name="effective" type="date" defaultValue={today} required className={inputCls} /></div>
                <div><label className={labelCls} htmlFor="reason">Reason / decree reference</label><textarea id="reason" name="reason" required rows={2} className={inputCls} /></div>
              </ActionForm>
            </RegistrationForm>
          )}
        </div>}

        <Card title="Transfer history" className="order-3 min-w-0 xl:col-span-full">
          <Table head={["Unit", "Parent", "From", "To", "Reason"]} empty="No transfers recorded yet.">
            {history.map((h, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{h.child}</Td><Td>{h.parent}</Td>
                <Td>{fmtDate(h.valid_from)}</Td><Td>{h.valid_to ? fmtDate(h.valid_to) : <Badge tone="mint">current</Badge>}</Td>
                <Td className="text-ink/70">{h.reason}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
