import type postgres from "postgres";

type Sql = postgres.Sql;

/**
 * Associations and leasing demo data (all fictional: names, vehicles, parties, amounts).
 *  - Diocesan CWA (holds a Hiace van), diocesan CMA (holds a minibus), St. Joseph YASA and Catholic Youth, and a dormant PMC.
 *  - A diocesan pool Noah, leased to associations.
 *  - Leases in every state: closed and settled, returned with money owed, with the lessee, approved with a deposit,
 *    awaiting the Financial Administrator's approval, and rejected.
 * ASSUMPTION: rates (per day, per km) are demo values; each Diocese sets its own.
 */
export async function seedAssociations(t: Sql, s: { T1: string; u1: Record<string, string>; users1: Record<string, string> }) {
  const { T1, u1, users1 } = s;
  const fleet = users1.fleet, dfa = users1.dfa;
  const [trustees] = await t<{ id: string }[]>`SELECT id FROM legal_entities WHERE tenant_id = ${T1} AND kind = 'registered_trustees' ORDER BY created_at LIMIT 1`;
  const [dioUnit] = await t<{ code: string }[]>`SELECT code FROM org_units WHERE id = ${u1.dio}`;
  if (!trustees || !dioUnit || !fleet || !dfa) return;
  const now = Date.now();
  const at = (days: number, hour = 8) => {
    const d = new Date(now + days * 86400_000 + 3 * 3600_000);
    return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00+03:00`;
  };
  const day = (n: number) => at(n).slice(0, 10);

  const person = async (name: string, title: string | null, unit: string) => {
    const [p] = await t<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, title, home_org_unit_id)
      VALUES (${T1}, ${name}, 'lay', ${title}, ${unit}) RETURNING id`;
    return p.id;
  };
  const association = async (o: { code: string; name: string; kind: string; level: string; unit: string; chair?: string; treasurer?: string;
    phone?: string; status?: string; note?: string }) => {
    const [a] = await t<{ id: string }[]>`
      INSERT INTO associations (tenant_id, code, name, kind, level, org_unit_id, chair_person_id, treasurer_person_id, phone, status, status_note,
                                created_by, updated_by)
      VALUES (${T1}, ${o.code}, ${o.name}, ${o.kind}, ${o.level}, ${o.unit}, ${o.chair ?? null}, ${o.treasurer ?? null}, ${o.phone ?? null},
              ${o.status ?? "active"}, ${o.note ?? null}, ${fleet}, ${fleet}) RETURNING id`;
    return a.id;
  };

  const cwa = await association({ code: "CWA-DIO", name: "Diocesan CWA", kind: "cwa", level: "diocesan", unit: u1.dio,
    chair: await person("Margaret Njeri", "Mrs.", u1.dio), treasurer: await person("Lucy Wanjiku", "Mrs.", u1.dio), phone: "+254 722 410 001" });
  const cma = await association({ code: "CMA-DIO", name: "Diocesan CMA", kind: "cma", level: "diocesan", unit: u1.dio,
    chair: await person("Joseph Kariuki", "Mr.", u1.dio), treasurer: await person("Peter Ndungu", "Mr.", u1.dio), phone: "+254 733 410 002" });
  const yasa = await association({ code: "YASA-STJ", name: "St. Joseph YASA", kind: "yasa", level: "parish", unit: u1.stJoseph,
    chair: await person("Faith Wairimu", null, u1.stJoseph) });
  const youth = await association({ code: "YOUTH-STJ", name: "St. Joseph Catholic Youth", kind: "youth", level: "parish", unit: u1.stJoseph,
    chair: await person("Dennis Maina", null, u1.stJoseph) });
  await association({ code: "PMC-DIO", name: "Diocesan PMC", kind: "pmc", level: "diocesan", unit: u1.dio, status: "dormant",
    note: "Demo: animators being retrained; no activities this year" });

  const vehicle = async (o: { reg: string; make: string; model: string; body: string; seats: number; usage: string; yom: number; bought: string; kes: number }) => {
    const [v] = await t<{ id: string }[]>`
      INSERT INTO vehicles (tenant_id, registration_no, make, model, body_type, fuel_type, seats, usage_class, year_of_manufacture,
                            purchase_date, purchase_value_minor, supplier, legal_owner_id, chassis_no, created_by, updated_by)
      VALUES (${T1}, ${o.reg}, ${o.make}, ${o.model}, ${o.body}, 'diesel', ${o.seats}, ${o.usage}, ${o.yom}, ${o.bought}, ${String(o.kes * 100)},
              'Demo Motors (fictional)', ${trustees.id}, ${"DEMO" + o.reg.replace(/ /g, "") + "A"}, ${fleet}, ${fleet}) RETURNING id`;
    await t`INSERT INTO vehicle_valuations (tenant_id, vehicle_id, valuation_date, value_minor, method, reference, created_by)
            VALUES (${T1}, ${v.id}, ${o.bought}, ${String(o.kes * 100)}, 'purchase_price', 'Purchase price', ${fleet})`;
    // Insured for a year from two months ago, so leases can be approved.
    await t`INSERT INTO insurance_policies (tenant_id, vehicle_id, insurer, broker, policy_number, cover_type, usage_class, sum_insured_minor,
                                            basic_premium_minor, extensions_minor, levies_minor, stamp_duty_minor, extensions, start_date, end_date,
                                            certificate_number, created_by)
            VALUES (${T1}, ${v.id}, 'Umoja General Insurance (demo)', 'Demo Insurance Brokers', ${"UGI/AS/" + o.reg.replace(/ /g, "")}, 'comprehensive',
                    ${o.usage}, ${String(o.kes * 100)}, ${String(Math.round(o.kes * 0.04) * 100)}, '0', ${String(Math.round(o.kes * 0.04 * 0.0045) * 100)}, '4000',
                    ${["pvt"]}, ${day(-60)}, ${day(304)}, ${"DEMO-C" + o.reg.replace(/ /g, "")}, ${fleet})`;
    return v.id;
  };
  const custody = (vehicleId: string, o: { kind: string; unit: string; association?: string; from: string; note: string }) => t`
    INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, holder_kind, association_id, valid_from, reason, created_by)
    VALUES (${T1}, ${vehicleId}, ${o.unit}, ${o.kind}, ${o.association ?? null}, ${o.from}, ${o.note}, ${fleet})`;

  const hiace = await vehicle({ reg: "KDA 552Q", make: "Toyota", model: "Hiace (14-seater)", body: "van", seats: 14, usage: "commercial", yom: 2021, bought: "2022-05-12", kes: 3_600_000 });
  await custody(hiace, { kind: "association", unit: u1.dio, association: cwa, from: "2022-05-20", note: "Demo: bought with CWA harambee funds; held by the Diocesan CWA" });
  const civilian = await vehicle({ reg: "KCZ 390H", make: "Nissan", model: "Civilian (29-seater)", body: "minibus", seats: 29, usage: "commercial", yom: 2018, bought: "2020-02-03", kes: 4_800_000 });
  await custody(civilian, { kind: "association", unit: u1.dio, association: cma, from: "2020-02-10", note: "Demo: donated to the Diocesan CMA; held by it" });
  const noah = await vehicle({ reg: "KCY 845P", make: "Toyota", model: "Noah", body: "van", seats: 8, usage: "private", yom: 2017, bought: "2021-08-01", kes: 2_100_000 });
  await custody(noah, { kind: "unit", unit: u1.dio, from: "2021-08-05", note: "Demo: diocesan pool vehicle" });

  // Lease numbers follow the live numbering (vehicle_lease, scope = the answering unit's code, yearly).
  const number = async (onDate: string) => {
    const year = Number(onDate.slice(0, 4));
    const [seq] = await t<{ last_value: number }[]>`
      INSERT INTO document_sequences (tenant_id, document, scope_key, year, last_value) VALUES (${T1}, 'vehicle_lease', ${dioUnit.code}, ${year}, 1)
      ON CONFLICT (tenant_id, document, scope_key, year) DO UPDATE SET last_value = document_sequences.last_value + 1 RETURNING last_value`;
    return `LSE-${dioUnit.code.replace(/[^A-Za-z0-9]/g, "").toUpperCase()}-${year}-${String(seq.last_value).padStart(5, "0")}`;
  };
  const event = (lease: string, from: string | null, to: string, actor: string, when: string, note: string | null = null) => t`
    INSERT INTO vehicle_lease_events (tenant_id, lease_id, from_status, to_status, note, actor_user_id, occurred_at)
    VALUES (${T1}, ${lease}, ${from}, ${to}, ${note}, ${actor}, ${when})`;
  const receipt = (lease: string, kind: string, kesAmt: number, on: string, method: string, ref: string, by: string) => t`
    INSERT INTO vehicle_lease_receipts (tenant_id, lease_id, kind, amount_minor, received_on, method, reference, created_by)
    VALUES (${T1}, ${lease}, ${kind}, ${String(kesAmt * 100)}, ${on}, ${method}, ${ref}, ${by})`;

  type Step = { status: string; by: string; when: string; note?: string; odo?: number; charge?: { units: number; kes: number }; extras?: [number, string] };
  const lease = async (o: { vehicle: string; direction: string; lesseeKind: string; lesseeAssoc?: string; lesseeName?: string; lesseePhone?: string;
    purpose: string; start: string; end: string; basis: string; rate: number; deposit?: number; driver?: boolean; fuel?: string; requestedAt: string;
    steps: Step[]; money?: [string, number, string, string, string][] }) => {
    const no = await number(o.start.slice(0, 10));
    const [l] = await t<{ id: string }[]>`
      INSERT INTO vehicle_leases (tenant_id, number, vehicle_id, direction, lessor_kind, lessee_kind, lessee_association_id, lessee_name, lessee_phone,
                                  org_unit_id, purpose, start_at, end_at, rate_basis, rate_minor, deposit_minor, driver_provided, fuel_by,
                                  requested_by, requested_at)
      VALUES (${T1}, ${no}, ${o.vehicle}, ${o.direction}, 'unit', ${o.lesseeKind}, ${o.lesseeAssoc ?? null}, ${o.lesseeName ?? null},
              ${o.lesseePhone ?? null}, ${u1.dio}, ${o.purpose}, ${o.start}, ${o.end}, ${o.basis}, ${String(o.rate * 100)},
              ${String((o.deposit ?? 0) * 100)}, ${o.driver ?? false}, ${o.fuel ?? "lessee"}, ${fleet}, ${o.requestedAt}) RETURNING id`;
    await event(l.id, null, "requested", fleet, o.requestedAt);
    let prev = "requested";
    for (const st of o.steps) {
      // Money comes in before the lease is closed.
      if (st.status === "closed") for (const m of o.money ?? []) await receipt(l.id, m[0], m[1], m[2], m[3], m[4], fleet);
      if (st.status === "approved" || st.status === "rejected") {
        await t`UPDATE vehicle_leases SET status = ${st.status}, decided_by = ${st.by}, decided_at = ${st.when}, decision_note = ${st.note ?? null} WHERE id = ${l.id}`;
      } else if (st.status === "active") {
        await t`UPDATE vehicle_leases SET status = 'active', handed_over_at = ${st.when}, handover_odometer = ${st.odo!}, handover_note = ${st.note ?? null} WHERE id = ${l.id}`;
      } else if (st.status === "returned") {
        await t`UPDATE vehicle_leases SET status = 'returned', returned_at = ${st.when}, return_odometer = ${st.odo!}, return_note = ${st.note ?? null},
                  charge_units = ${st.charge!.units}, charge_minor = ${String(st.charge!.kes * 100)},
                  extra_charges_minor = ${st.extras ? String(st.extras[0] * 100) : null}, extra_charges_note = ${st.extras?.[1] ?? null} WHERE id = ${l.id}`;
      } else if (st.status === "closed") {
        await t`UPDATE vehicle_leases SET status = 'closed', closed_by = ${st.by}, closed_at = ${st.when} WHERE id = ${l.id}`;
      }
      await event(l.id, prev, st.status, st.by, st.when, st.note ?? (st.odo != null ? `Odometer ${st.odo.toLocaleString("en-KE")} km` : null));
      prev = st.status;
    }
    if (!o.steps.some((x) => x.status === "closed")) for (const m of o.money ?? []) await receipt(l.id, m[0], m[1], m[2], m[3], m[4], fleet);
    return l.id;
  };

  // 1. Closed: the CWA hired its Hiace to St. Joseph YASA for a two-day retreat; deposit and balance paid by M-Pesa.
  await lease({ vehicle: hiace, direction: "by_association", lesseeKind: "association", lesseeAssoc: yasa,
    purpose: "YASA weekend retreat at Mwea (demo)", start: at(-32, 7), end: at(-30, 18), basis: "per_day", rate: 6_000, deposit: 5_000,
    requestedAt: at(-40, 10), steps: [
      { status: "approved", by: dfa, when: at(-39, 11), note: "Approved; CWA rate card applies" },
      { status: "active", by: fleet, when: at(-32, 7), odo: 42_100, note: "Full tank; spare tyre and jack" },
      { status: "returned", by: fleet, when: at(-31, 17), odo: 42_480, charge: { units: 2, kes: 12_000 } },
      { status: "closed", by: fleet, when: at(-29, 12) },
    ], money: [["deposit", 5_000, day(-38), "mpesa", "SKD4X1Q9TZ"], ["payment", 7_000, day(-30), "mpesa", "SKF7B2M0PA"]] });

  // 2. Returned, money owed: the CMA hired its minibus (with a driver) to an outside choir, per km, with a cleaning charge.
  const l2 = await lease({ vehicle: civilian, direction: "by_association", lesseeKind: "external", lesseeName: "Kangema Choir Group (demo)",
    lesseePhone: "+254 711 000 222", purpose: "Choir trip to a music festival in Nyeri (demo)", start: at(-11, 6), end: at(-10, 20), basis: "per_km",
    rate: 60, deposit: 5_000, driver: true, fuel: "lessor", requestedAt: at(-18, 9), steps: [
      { status: "approved", by: dfa, when: at(-17, 15) },
      { status: "active", by: fleet, when: at(-11, 6), odo: 88_000 },
      { status: "returned", by: fleet, when: at(-10, 19), odo: 88_180, charge: { units: 180, kes: 10_800 }, extras: [1_500, "Interior cleaning after the trip"] },
    ] });
  await receipt(l2, "deposit", 5_000, day(-15), "bank_transfer", "EQB-TRF-88310", fleet);

  // 3. With the lessee: the diocesan Noah, leased to the CWA for a week of home visits.
  const l3 = await lease({ vehicle: noah, direction: "to_association", lesseeKind: "association", lesseeAssoc: cwa,
    purpose: "CWA home visits to the sick in Kiharu deanery (demo)", start: at(-1, 8), end: at(3, 18), basis: "per_day", rate: 4_500, deposit: 4_500,
    requestedAt: at(-6, 10), steps: [
      { status: "approved", by: dfa, when: at(-5, 9) },
      { status: "active", by: fleet, when: at(-1, 8), odo: 15_300, note: "Half tank" },
    ] });
  await receipt(l3, "deposit", 4_500, day(-2), "mpesa", "SKH2C8D1RE", fleet);

  // 4. Approved, deposit received: the CWA Hiace to St. Joseph Catholic Youth for a pilgrimage.
  const l4 = await lease({ vehicle: hiace, direction: "by_association", lesseeKind: "association", lesseeAssoc: youth,
    purpose: "Youth pilgrimage to Subukia shrine (demo)", start: at(14, 6), end: at(15, 20), basis: "per_day", rate: 6_000, deposit: 3_000,
    requestedAt: at(-3, 14), steps: [{ status: "approved", by: dfa, when: at(-2, 10), note: "Driver must hold a PSV badge" }] });
  await receipt(l4, "deposit", 3_000, day(-1), "mpesa", "SKJ5E3F6YU", fleet);

  // 5. Awaiting the Financial Administrator: the Noah to the CMA for a men's retreat.
  await lease({ vehicle: noah, direction: "to_association", lesseeKind: "association", lesseeAssoc: cma,
    purpose: "CMA diocesan men's retreat (demo)", start: at(7, 7), end: at(9, 17), basis: "per_day", rate: 4_500, requestedAt: at(-1, 15), steps: [] });

  // 6. Rejected: the minibus to an outside tour firm at too low a rate.
  await lease({ vehicle: civilian, direction: "by_association", lesseeKind: "external", lesseeName: "Safari Link Tours (demo)",
    lesseePhone: "+254 700 123 456", purpose: "Tourist transfer to Thika (demo)", start: at(20, 7), end: at(20, 19), basis: "fixed", rate: 4_000,
    requestedAt: at(-4, 11), steps: [{ status: "rejected", by: dfa, when: at(-3, 16), note: "Rate is below the running cost; resubmit at the CMA rate card" }] });
}
