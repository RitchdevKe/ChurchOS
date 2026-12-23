import type postgres from "postgres";
import { hashPassword } from "../../src/lib/auth/password";

type Sql = postgres.Sql;

/**
 * Department demo data for the two-level vehicle requests: a head of department and an initiator in
 * the Curia Finance Office, and an insured pool car the office holds. Fictional people and plate.
 */
export async function seedDepartments(t: Sql, s: { T1: string; finance: string; trustees: string; curia: string; fleet: string; password: string }) {
  const { T1 } = s;
  const hash = await hashPassword(s.password);
  const users: Record<string, string> = {};
  for (const [key, email, name, role] of [
    ["hodFinance", "hod.finance@mwangaza.demo", "Catherine Muthoni", "head_of_department"],
    ["staffFinance", "staff.finance@mwangaza.demo", "Brian Karanja", "department_staff"],
  ] as const) {
    const [p] = await t<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, home_org_unit_id) VALUES (${T1}, ${name}, 'lay', ${s.finance}) RETURNING id`;
    const [u] = await t<{ id: string }[]>`INSERT INTO users (tenant_id, email, display_name, person_id, password_hash, status)
      VALUES (${T1}, ${email}, ${name}, ${p.id}, ${hash}, 'active') RETURNING id`;
    await t`INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, scope_org_unit_id, reason)
      SELECT ${T1}, ${u.id}, id, 'org_unit', ${s.finance}, 'Demo seed' FROM roles WHERE tenant_id = ${T1} AND code = ${role}`;
    users[key] = u.id;
  }
  const [v] = await t<{ id: string }[]>`
    INSERT INTO vehicles (tenant_id, registration_no, make, model, body_type, fuel_type, engine_cc, seats, usage_class, year_of_manufacture,
                          purchase_date, purchase_value_minor, supplier, legal_owner_id, financial_entity_id, chassis_no, created_by, updated_by)
    VALUES (${T1}, 'KDJ 640P', 'Toyota', 'Probox', 'station_wagon', 'petrol', 1500, 5, 'private', 2018, '2023-03-01', 135000000, 'Demo Motors (fictional)',
            ${s.trustees}, ${s.curia}, 'DEMOKDJ640PX', ${s.fleet}, ${s.fleet}) RETURNING id`;
  await t`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, valid_from, reason, created_by)
          VALUES (${T1}, ${v.id}, ${s.finance}, '2023-03-01', 'Demo: office pool car', ${s.fleet})`;
  await t`INSERT INTO insurance_policies (tenant_id, vehicle_id, insurer, policy_number, cover_type, usage_class, sum_insured_minor, basic_premium_minor,
                                          extensions_minor, levies_minor, stamp_duty_minor, extensions, start_date, end_date, certificate_number, created_by)
          VALUES (${T1}, ${v.id}, 'Demo General Insurance', 'DEMO/MOT/64000', 'comprehensive', 'private', 95000000, 3800000, 0, 17100, 4000, ${[] as string[]},
                  current_date - 60, current_date + 304, 'DEMO-C64000', ${s.fleet})`;
  return users;
}
