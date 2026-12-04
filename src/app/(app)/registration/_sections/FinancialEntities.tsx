import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { entityFilter } from "@/lib/rbac/authz";
import { Badge, Card, NoAccess, SectionIntro, Table, Td } from "@/components/ui";


export default async function FinancialEntitiesSection() {
  const ctx = await requireContext();
  const ef = entityFilter(ctx.principal, "registration.financial_entity.view");
  if (!ef.any) return <NoAccess />;
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ name: string; code: string; entity_type: string; owner: string | null; unit: string | null; reporting_currency: string; accounting_basis: string | null; books_for: string | null }[]>`
      SELECT f.name, f.code, f.entity_type, le.name AS owner, u.name AS unit, f.reporting_currency, f.accounting_basis,
             (SELECT string_agg(ou.name, ', ' ORDER BY ou.name) FROM org_unit_financial_entities m JOIN org_units ou ON ou.id = m.org_unit_id
               WHERE m.financial_entity_id = f.id AND m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date)) AS books_for
        FROM financial_entities f
        LEFT JOIN legal_entities le ON le.id = f.legal_entity_id
        LEFT JOIN org_units u ON u.id = f.reporting_org_unit_id
       WHERE (${ef.all} OR f.reporting_org_unit_id = ANY(${ef.units}::uuid[]) OR f.id = ANY(${ef.entities}::uuid[]))
       ORDER BY f.code`);
  return (
    <>
      <SectionIntro text="Whose books, bank accounts and statements are kept. Each entity keeps separate books; outstations record into their parish's books unless configured otherwise." />
      <Card>
        <Table head={["Entity", "Type", "Legal owner", "Keeps books for", "Currency", "Accounting basis"]}>
          {rows.map((r, i) => (
            <tr key={i}>
              <Td className="font-semibold text-ocean">{r.name}<div className="font-mono text-xs font-normal text-ink/60">{r.code}</div></Td>
              <Td>{r.entity_type.replace(/_/g, " ")}</Td><Td>{r.owner ?? <Badge tone="amber">not confirmed</Badge>}</Td>
              <Td className="text-xs">{r.books_for ?? "-"}</Td><Td>{r.reporting_currency}</Td>
              <Td>{r.accounting_basis ?? <Badge tone="amber">to confirm (D-07)</Badge>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
