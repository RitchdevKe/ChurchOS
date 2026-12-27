import type postgres from "postgres";

type Sql = postgres.Sql;

/**
 * Demo data for the priests' portal and clergy records: the assistant priest gets the Priest role, each demo
 * priest gets a status, and three allowances are approved by the Bishop. Fictional people and amounts.
 */
export async function seedClergy(t: Sql, s: { T1: string }) {
  const { T1 } = s;
  const id = async (email: string) => (await t<{ id: string; person_id: string }[]>`SELECT id, person_id FROM users WHERE tenant_id = ${T1} AND email = ${email}`)[0];
  const [officer, bishop, asst, pp] = [await id("welfare@mwangaza.demo"), await id("bishop@mwangaza.demo"), await id("asst.stjoseph@mwangaza.demo"), await id("priest.stjoseph@mwangaza.demo")];
  await t`UPDATE persons SET home_org_unit_id = (SELECT id FROM org_units WHERE tenant_id = ${T1} AND code = 'PAR-SJ')
           WHERE id = ANY(${[asst.person_id, pp.person_id]}::uuid[]) AND home_org_unit_id IS NULL`;
  await t`INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, scope_org_unit_id, reason)
          SELECT ${T1}, ${asst.id}, r.id, 'org_unit', o.id, 'Demo seed' FROM roles r JOIN org_units o ON o.tenant_id = r.tenant_id AND o.code = 'PAR-SJ'
           WHERE r.tenant_id = ${T1} AND r.code = 'priest'
             AND NOT EXISTS (SELECT 1 FROM role_assignments x WHERE x.user_id = ${asst.id} AND x.role_id = r.id)`;
  await t`INSERT INTO clergy_statuses (tenant_id, person_id, status, valid_from, place, created_by)
          SELECT ${T1}, p.id, CASE WHEN p.status = 'deceased' THEN 'deceased' WHEN s.id IS NOT NULL THEN 'studies' ELSE 'ministry' END,
                 coalesce(s.start_on, date '2026-01-01'), s.institution_name, ${officer.id}
            FROM persons p LEFT JOIN study_programmes s ON s.person_id = p.id AND s.status = 'active' AND s.start_on <= current_date
           WHERE p.tenant_id = ${T1} AND p.category = 'clergy' AND NOT EXISTS (SELECT 1 FROM clergy_statuses c WHERE c.person_id = p.id)`;
  for (const [person, kind, amount] of [[asst.person_id, "upkeep", 2500000], [asst.person_id, "transport", 800000], [pp.person_id, "upkeep", 3000000]] as const) {
    const [a] = await t<{ id: string }[]>`INSERT INTO clergy_allowances (tenant_id, person_id, kind, monthly_minor, valid_from, requested_by)
      VALUES (${T1}, ${person}, ${kind}, ${amount}, '2026-01-01', ${officer.id}) RETURNING id`;
    await t`UPDATE clergy_allowances SET status = 'approved', decided_by = ${bishop.id}, decided_at = now() WHERE id = ${a.id}`;
  }
  return { officer: officer.id, bishop: bishop.id, asst: asst.id, asstPerson: asst.person_id, pp: pp.id, ppPerson: pp.person_id };
}
