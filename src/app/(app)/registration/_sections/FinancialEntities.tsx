import { RegistrationForm } from "./RegistrationLayout";
import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { entityFilter, scopeFor } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td } from "@/components/ui";
import { Select } from "../../fleet/_sections/fields";
import { moveUnitBooks, registerFinancialEntity } from "../structure-actions";

const TYPES = [["parish", "Parish"], ["diocesan_curia", "Diocesan Curia"], ["institution", "Institution"], ["project", "Project"], ["other", "Other"]];
const BASIS = [["cash", "Cash"], ["accrual", "Accrual"], ["modified_cash", "Modified cash"]];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default async function FinancialEntitiesSection() {
  const ctx = await requireContext();
  const ef = entityFilter(ctx.principal, "registration.financial_entity.view");
  if (!ef.any) return <NoAccess />;
  const cs = scopeFor(ctx.principal, "registration.financial_entity.create");
  const createIds = cs === "all" ? null : [...cs];
  const mayCreate = cs === "all" || cs.size > 0;
  const { rows, units, owners, allEntities } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    rows: await tx<{ id: string; name: string; code: string; entity_type: string; owner: string | null; unit: string | null; reporting_currency: string;
      accounting_basis: string | null; books_for: string | null; accounts: number; open_periods: number; number: string | null; reg_id: string | null }[]>`
      SELECT f.id, f.name, f.code, f.entity_type, le.name AS owner, u.name AS unit, f.reporting_currency, f.accounting_basis, r.number, r.id AS reg_id,
             (SELECT string_agg(ou.name, ', ' ORDER BY ou.name) FROM org_unit_financial_entities m JOIN org_units ou ON ou.id = m.org_unit_id
               WHERE m.financial_entity_id = f.id AND m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date)) AS books_for,
             (SELECT count(*)::int FROM ledger_accounts a WHERE a.financial_entity_id = f.id) AS accounts,
             (SELECT count(*)::int FROM accounting_periods p WHERE p.financial_entity_id = f.id AND p.status = 'open') AS open_periods
        FROM financial_entities f
        LEFT JOIN legal_entities le ON le.id = f.legal_entity_id
        LEFT JOIN org_units u ON u.id = f.reporting_org_unit_id
        LEFT JOIN registrations r ON r.kind = 'financial_entity' AND r.record_id = f.id
       WHERE (${ef.all} OR f.reporting_org_unit_id = ANY(${ef.units}::uuid[]) OR f.id = ANY(${ef.entities}::uuid[]))
       ORDER BY f.code`,
    units: !mayCreate ? [] : await tx<{ id: string; name: string; books: string | null }[]>`
      SELECT o.id, o.name, (SELECT f.name FROM org_unit_financial_entities m JOIN financial_entities f ON f.id = m.financial_entity_id
                             WHERE m.org_unit_id = o.id AND m.valid_to IS NULL) AS books
        FROM org_units o WHERE o.status = 'active' AND o.kind <> 'scc'
         AND (${createIds}::uuid[] IS NULL OR o.id = ANY(${createIds}::uuid[])) ORDER BY o.name`,
    owners: !mayCreate ? [] : await tx<{ id: string; name: string }[]>`SELECT id, name FROM legal_entities WHERE status = 'active' ORDER BY name`,
    allEntities: !mayCreate ? [] : await tx<{ id: string; name: string }[]>`SELECT id, name FROM financial_entities WHERE status = 'active' ORDER BY name`,
  }));

  return (
    <>
      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <Card title={`Books (${rows.length})`}>
          <Table head={["Entity", "Type", "Legal owner", "Keeps books for", "Accounting set-up", "Basis"]}>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-semibold text-ocean">{r.name}<div className="font-mono text-xs font-normal text-ink/60">{r.code} · {r.reporting_currency}</div>
                  {r.reg_id && <Link href={`/registration/registry/${r.reg_id}`} className="font-mono text-[11px] text-ocean underline">{r.number}</Link>}</Td>
                <Td>{r.entity_type.replace(/_/g, " ")}</Td><Td>{r.owner ?? <Badge tone="amber">not confirmed</Badge>}</Td>
                <Td className="text-xs">{r.books_for ?? <Badge tone="amber">no unit yet</Badge>}</Td>
                <Td className="text-xs">
                  {r.accounts > 0 ? `${r.accounts} accounts` : <Link className="font-bold text-ocean underline" href={`/accounting/chart-of-accounts?fe=${r.id}`}>Set up accounts</Link>}
                  <div>{r.open_periods > 0 ? `${r.open_periods} open periods` : <Link className="font-bold text-ocean underline" href={`/accounting/close?tab=periods&fe=${r.id}`}>Open its year</Link>}</div>
                </Td>
                <Td>{r.accounting_basis ?? <Badge tone="amber">to confirm (D-07)</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        {mayCreate && (
          <div className="space-y-5">
            <RegistrationForm title="Register books">
              <ActionForm action={registerFinancialEntity} submitLabel="Register" className="space-y-3">
                <Field label="Name" name="name" id="fe-name" required minLength={3} maxLength={120} placeholder="e.g. St. Joseph Parish" />
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Code" name="code" id="fe-code" required placeholder="FE-SJ" maxLength={20} />
                  <Select label="Kind" name="entityType" id="fe-type" defaultValue="parish" options={TYPES.map(([value, label]) => ({ value, label }))} />
                </div>
                <Select label="Reports to (unit)" name="reportingUnitId" id="fe-unit" required placeholder="Choose..."
                  options={units.map((u) => ({ value: u.id, label: u.name }))} />
                <Select label="Legal owner (optional)" name="legalEntityId" id="fe-owner" placeholder="Not confirmed yet"
                  options={owners.map((o) => ({ value: o.id, label: o.name }))} hint="Not inferred from the org chart: register the owner under Legal owners." />
                <div className="grid grid-cols-2 gap-3">
                  <Select label="Basis (optional)" name="accountingBasis" id="fe-basis" placeholder="To confirm" options={BASIS.map(([value, label]) => ({ value, label }))} />
                  <Select label="Year starts" name="fyStartMonth" id="fe-fy" defaultValue="1" options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
                </div>
                <Field label="Unit records into these books from (optional)" name="booksFrom" id="fe-from" type="date"
                  hint="Moves the reporting unit's books here from that date; earlier records stay where they are." />
              </ActionForm>
            </RegistrationForm>
            <RegistrationForm title="Move a unit's books">
              <ActionForm action={moveUnitBooks} submitLabel="Move books" className="space-y-3" confirm="Move this unit's books from that date? Earlier records stay in the old books.">
                <Select label="Unit" name="unitId" id="mv-unit" required placeholder="Choose..."
                  options={units.map((u) => ({ value: u.id, label: `${u.name}${u.books ? ` (now: ${u.books})` : " (no books yet)"}` }))} />
                <Select label="Records into" name="entityId" id="mv-fe" required placeholder="Choose..." options={allEntities.map((e) => ({ value: e.id, label: e.name }))} />
                <Field label="From" name="effective" id="mv-from" type="date" required />
                <Field label="Reason" name="reason" id="mv-reason" required minLength={5} maxLength={300} placeholder="e.g. Decree raising Kambi to a parish" />
              </ActionForm>
            </RegistrationForm>
          </div>
        )}
      </div>
    </>
  );
}
