import type { Sql } from "postgres";
import { PARTY_USES, type PartnerKind, type PartyUse } from "../../src/lib/registration-registers";

/**
 * Demo data only: registers every fictional insurer, garage, station, school, tenant, dealer and payee that the
 * demo records name, and links those records. Real dioceses do this by hand under All records > Traceability checks.
 */
export async function seedParties(tx: Sql, tenantId: string) {
  const [owner] = await tx<{ id: string }[]>`SELECT id FROM users WHERE tenant_id = ${tenantId} AND email = 'dfa@mwangaza.demo'`;
  if (!owner) throw new Error("The demo Financial Administrator is required.");
  const [trustees] = await tx<{ id: string }[]>`
    SELECT id FROM legal_entities WHERE tenant_id = ${tenantId} AND kind = 'registered_trustees' ORDER BY created_at LIMIT 1`;
  let linked = 0;

  // Money paid back to the priest or student the bill was for.
  linked += (await tx`
    UPDATE welfare_expenses e SET party_id = r.id
      FROM registrations r JOIN persons p ON p.id = r.record_id
     WHERE e.tenant_id = ${tenantId} AND r.tenant_id = ${tenantId} AND r.kind = 'person' AND r.record_id = e.person_id
       AND e.party_id IS NULL AND e.payee LIKE '%' || p.full_name || '%'`).count;

  for (const use of Object.keys(PARTY_USES) as PartyUse[]) {
    const { column, kinds } = PARTY_USES[use], col = tx(column), table = tx(use);
    for (const { name } of await tx<{ name: string }[]>`
      SELECT DISTINCT ${col} AS name FROM ${table} WHERE tenant_id = ${tenantId} AND party_id IS NULL AND ${col} IS NOT NULL ORDER BY 1`) {
      const kind: PartnerKind = kinds?.[0] ?? (/hospital|clinic|medical|pharmacy/i.test(name) ? "health_provider" : "supplier");
      const id = /self-insured/i.test(name) && trustees ? trustees.id
        : (await tx<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${tenantId} AND lower(name) = lower(${name})`)[0]?.id
        ?? (await tx<{ id: string }[]>`INSERT INTO legal_entities (tenant_id, name, kind, created_by) VALUES (${tenantId}, ${name}, 'other', ${owner.id}) RETURNING id`)[0].id;
      const [reg] = await tx<{ id: string }[]>`SELECT register_record('legal_entity', ${tenantId}, ${id}, ${owner.id}, NULL) AS id`;
      const has = await tx`SELECT 1 FROM registration_partners WHERE tenant_id = ${tenantId} AND legal_entity_id = ${id} AND kind <> 'donor'`;
      if (kinds || !has.length) await tx`
        INSERT INTO registration_partners (tenant_id, kind, legal_entity_id, owner_id, purpose)
        VALUES (${tenantId}, ${kind}, ${id}, ${owner.id}, ${PARTY_USES[use].label + " (demo)"}) ON CONFLICT DO NOTHING`;
      linked += (await tx`UPDATE ${table} SET party_id = ${reg.id} WHERE tenant_id = ${tenantId} AND party_id IS NULL AND ${col} = ${name}`).count;
    }
  }
  return linked;
}
