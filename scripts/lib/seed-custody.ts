import type postgres from "postgres";

type Sql = postgres.Sql;

/**
 * Custody demo data (fictional): a school bus held by St. Joseph Comprehensive School, a new car
 * awaiting allocation, and a car that became unallocated when its custodian priest died.
 */
export async function seedCustodyHolders(t: Sql, s: { T1: string; u1: Record<string, string>; users1: Record<string, string> }) {
  const { T1, u1, users1 } = s;
  const [school] = await t<{ id: string }[]>`SELECT id FROM institutions WHERE tenant_id = ${T1} AND code = 'SCH-001'`;
  const [trustees] = await t<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'registered_trustees' ORDER BY created_at LIMIT 1`;
  const [feSJ] = await t<{ id: string }[]>`SELECT financial_entity_id AS id FROM org_unit_financial_entities WHERE tenant_id = ${T1} AND org_unit_id = ${u1.stJoseph} LIMIT 1`;
  if (!school || !trustees) return;
  const fleet = users1.fleet;
  const day = (n: number) => new Date(Date.now() + n * 86400_000 + 3 * 3600_000).toISOString().slice(0, 10);

  const vehicle = async (o: { reg: string; make: string; model: string; body: string; seats: number; usage: string; yom: number; bought: string;
    kes: number; fe: string | null; device: string | null }) => {
    const [v] = await t<{ id: string }[]>`
      INSERT INTO vehicles (tenant_id, registration_no, make, model, body_type, fuel_type, seats, usage_class, year_of_manufacture,
                            purchase_date, purchase_value_minor, supplier, legal_owner_id, financial_entity_id, tracker_device_id, chassis_no,
                            created_by, updated_by)
      VALUES (${T1}, ${o.reg}, ${o.make}, ${o.model}, ${o.body}, 'diesel', ${o.seats}, ${o.usage}, ${o.yom}, ${o.bought}, ${String(o.kes * 100)},
              'Demo Motors (fictional)', ${trustees.id}, ${o.fe}, ${o.device}, ${"DEMO" + o.reg.replace(/ /g, "") + "X"}, ${fleet}, ${fleet})
      RETURNING id`;
    await t`INSERT INTO vehicle_valuations (tenant_id, vehicle_id, valuation_date, value_minor, method, reference, created_by)
            VALUES (${T1}, ${v.id}, ${o.bought}, ${String(o.kes * 100)}, 'purchase_price', 'Purchase price', ${fleet})`;
    return v.id;
  };
  const custody = (vehicleId: string, o: { kind: string; unit?: string; institution?: string; person?: string | null; reason?: string; from: string; to?: string; note: string }) => t`
    INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, person_id, holder_kind, institution_id, unallocated_reason, valid_from, valid_to, reason, created_by)
    VALUES (${T1}, ${vehicleId}, ${o.unit ?? u1.dio}, ${o.person ?? null}, ${o.kind}, ${o.institution ?? null}, ${o.reason ?? null}, ${o.from}, ${o.to ?? null}, ${o.note}, ${fleet})`;

  // A school bus: owned by the Registered Trustees, held and run by the school (oversight: St. Joseph Parish and the DFA).
  const bus = await vehicle({ reg: "KDC 410M", make: "Isuzu", model: "NQR School Bus", body: "bus", seats: 33, usage: "commercial", yom: 2022,
    bought: "2023-01-10", kes: 6_900_000, fe: null, device: "TRK-1005" });
  await custody(bus, { kind: "institution", institution: school.id, from: "2023-01-15", note: "Demo: allocated to the school for pupil transport" });

  // A new car, bought for the Diocese and not yet allocated.
  const corolla = await vehicle({ reg: "KDK 118A", make: "Toyota", model: "Corolla Cross", body: "suv", seats: 5, usage: "private", yom: 2026,
    bought: day(-20), kes: 4_150_000, fe: null, device: null });
  await custody(corolla, { kind: "unallocated", reason: "new_awaiting_allocation", from: day(-20), note: "Demo: new vehicle awaiting the Bishop's allocation" });

  // A parish car whose custodian priest died: back to the diocesan pool.
  const [frThomas] = await t<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, title, status, home_org_unit_id)
    VALUES (${T1}, 'Thomas Gikonyo', 'clergy', 'Fr.', 'deceased', ${u1.stJoseph}) RETURNING id`;
  const fielder = await vehicle({ reg: "KCX 207L", make: "Toyota", model: "Fielder", body: "station_wagon", seats: 5, usage: "private", yom: 2015,
    bought: "2018-03-01", kes: 1_450_000, fe: feSJ?.id ?? null, device: null });
  await custody(fielder, { kind: "unit", unit: u1.stJoseph, person: frThomas.id, from: "2018-03-01", to: day(-45), note: "Initial registration" });
  await custody(fielder, { kind: "unallocated", reason: "custodian_deceased", from: day(-45), note: "Demo: Fr. Thomas Gikonyo died; vehicle returned to the Diocese" });
}
