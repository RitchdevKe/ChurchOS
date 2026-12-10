import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { minorToMoney } from "@/lib/settings/guards";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, btnDanger, fmtDate, inputCls, labelCls } from "@/components/ui";
import { createAssignment, endAssignment } from "../access-actions";

type Row = {
  id: string; user_id: string; user_name: string; role: string; scope_type: string; unit: string | null; fe: string | null;
  include_descendants: boolean; approval_limit_minor: string | null; valid_from: Date; valid_to: Date | null; reason: string; active: boolean; scheduled: boolean; cancelled: boolean;
};

export default async function AssignmentsSection({ show }: { show?: string }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.access.view")) return <NoAccess />;
  const admin = can(ctx.principal, "settings.access.administer");
  const all = show === "all";
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    rows: await tx<Row[]>`
      SELECT ra.id, ra.user_id, u.display_name AS user_name, r.name AS role, ra.scope_type, ou.name AS unit, f.name AS fe,
             ra.include_descendants, ra.approval_limit_minor::text AS approval_limit_minor, ra.valid_from, ra.valid_to, ra.reason,
             (ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS active,
             (ra.valid_from > now() AND ra.valid_to IS DISTINCT FROM ra.valid_from) AS scheduled,
             (ra.valid_to = ra.valid_from) IS TRUE AS cancelled
        FROM role_assignments ra JOIN users u ON u.id = ra.user_id JOIN roles r ON r.id = ra.role_id
        LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
       WHERE ${all} OR (ra.valid_to IS DISTINCT FROM ra.valid_from AND (ra.valid_to IS NULL OR ra.valid_to > now()))
       ORDER BY u.display_name, r.name`,
    users: await tx<{ id: string; display_name: string; email: string }[]>`
      SELECT id, display_name, email FROM users WHERE status IN ('active','invited') ORDER BY display_name`,
    roles: await tx<{ id: string; name: string }[]>`SELECT id, name FROM roles ORDER BY name`,
    units: await tx<{ id: string; name: string; kind: string }[]>`SELECT id, name, kind FROM org_units WHERE status = 'active' ORDER BY kind, name`,
    fes: await tx<{ id: string; name: string }[]>`SELECT id, name FROM financial_entities WHERE status = 'active' ORDER BY name`,
  }));

  return (
    <div className="space-y-5">
      <Card title={all ? "All assignments (including ended)" : "Current and future assignments"}
        actions={<a href={`/settings/roles?tab=assignments${all ? "" : "&show=all"}`} className="text-xs font-bold text-ocean underline-offset-2 hover:underline">
          {all ? "Hide ended" : "Show ended"}</a>}>
        <Table head={["User", "Role", "Scope", "Approval limit", "From", "To", "Reason", ""]}>
          {data.rows.map((a) => (
            <tr key={a.id} className={a.active ? "" : "opacity-60"}>
              <Td className="font-semibold text-ocean">{a.user_name}</Td>
              <Td>{a.role}</Td>
              <Td>{a.scope_type === "tenant" ? <Badge tone="mint">Whole diocese</Badge>
                : <Badge>{a.unit ?? a.fe}{a.scope_type === "org_unit" && a.include_descendants ? " + below" : ""}</Badge>}</Td>
              <Td className="whitespace-nowrap tabular-nums">{minorToMoney(a.approval_limit_minor, ctx.tenant.baseCurrency)}</Td>
              <Td className="whitespace-nowrap">{fmtDate(a.valid_from, ctx.tenant.timezone)}</Td>
              <Td className="whitespace-nowrap">{a.cancelled ? <Badge tone="grey">Cancelled</Badge> : a.valid_to ? fmtDate(a.valid_to, ctx.tenant.timezone) : <Badge tone="mint">open</Badge>}</Td>
              <Td className="max-w-[220px] text-xs text-ink/70">{a.reason}</Td>
              <Td className="text-right">
                {admin && a.user_id !== ctx.user.id && (a.active || a.scheduled) && (
                  <ActionForm action={endAssignment.bind(null, a.id)} submitLabel={a.scheduled ? "Cancel scheduled" : "End"} submitClassName={btnDanger}
                    confirm={a.scheduled ? `Cancel the scheduled ${a.role} assignment for ${a.user_name}?` : `End the ${a.role} assignment for ${a.user_name} now? Its delegations will end too.`} />
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>

      {admin && (
        <Card title="Assign a role">
          <ActionForm action={createAssignment} submitLabel="Assign role" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="User" name="userId" options={data.users.filter((u) => u.id !== ctx.user.id).map((u) => ({ v: u.id, l: `${u.display_name} (${u.email})` }))} />
            <Select label="Role" name="roleId" options={data.roles.map((r) => ({ v: r.id, l: r.name }))} />
            <Select label="Scope" name="scopeType" options={[{ v: "tenant", l: "Whole diocese" }, { v: "org_unit", l: "A unit (deanery, parish, outstation...)" }, { v: "financial_entity", l: "One set of books (financial entity)" }]} />
            <Select label="Unit (for unit scope)" name="orgUnitId" optional options={data.units.map((u) => ({ v: u.id, l: `${u.name} · ${u.kind}` }))} />
            <Select label="Financial entity (for that scope)" name="financialEntityId" optional options={data.fes.map((f) => ({ v: f.id, l: f.name }))} />
            <Field label={`Approval limit (${ctx.tenant.baseCurrency})`} name="limit" inputMode="decimal" placeholder="Blank = no amount limit" />
            <Field label="Starts" name="validFrom" type="date" hint="Blank = now" />
            <Field label="Ends" name="validTo" type="date" hint="Blank = open-ended" />
            <label className="flex items-center gap-2 text-sm font-semibold text-ocean md:col-span-2 xl:col-span-1">
              <input type="checkbox" name="includeDescendants" defaultChecked className="h-4 w-4 accent-ocean" /> Include units below
            </label>
            <Field label="Reason / authority" name="reason" required placeholder="e.g. Decree FA/2026/03" className="md:col-span-2 xl:col-span-3" />
          </ActionForm>
          <p className="mt-3 text-xs text-ink/60">You cannot assign roles to yourself. Ending an assignment keeps its history.</p>
        </Card>
      )}
    </div>
  );
}

function Select({ label, name, options, optional }: { label: string; name: string; options: { v: string; l: string }[]; optional?: boolean }) {
  return (
    <div>
      <label className={labelCls} htmlFor={name}>{label}</label>
      <select id={name} name={name} className={inputCls} required={!optional} defaultValue="">
        <option value="" disabled={!optional}>{optional ? "Not applicable" : "Choose..."}</option>
        {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </div>
  );
}
