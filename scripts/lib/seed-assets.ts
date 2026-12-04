import type postgres from "postgres";

type Sql = postgres.Sql;
const day = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
const kes = (n: number) => String(n * 100);
const year = new Date().getFullYear();

/**
 * Assets demo data: properties, schools, health facilities and other
 * institutions. Everything is FICTIONAL (names, title numbers, licence
 * numbers, figures). Title numbers use a "DEMO" prefix so they can never be
 * mistaken for a real register entry. Expiry dates are relative to today so
 * the demo always shows something expired and something due soon.
 */
export async function seedAssets(t: Sql, s: {
  T1: string; u1: Record<string, string>; fes: Record<string, string>; trustees: string; smJuridic: string;
  r1: Record<string, string>; users1: Record<string, string>;
  user: (tenantId: string, email: string, name: string, personId?: string | null) => Promise<string>;
  person: (tenantId: string, name: string, category: string, title?: string | null) => Promise<string>;
  assign: (tenantId: string, userId: string, roleId: string, scope: { tenant: true } | { unit: string; descendants?: boolean }) => Promise<string>;
}) {
  const { T1, u1, fes, users1 } = s;
  const by = users1.fleet ?? null;

  // Institution administrator for St. Joseph's works (aggregate data and compliance only).
  const pInst = await s.person(T1, "Ann Mumbi", "lay");
  users1.institutionsSJ = await s.user(T1, "institutions.stjoseph@mwangaza.demo", "Ann Mumbi", pInst);
  await s.assign(T1, users1.institutionsSJ, s.r1.institution_administrator, { unit: u1.stJoseph });

  // ---------------------------------------------------------------- properties
  type P = {
    key: string; code: string; name: string; use: string; title: string; titleNo: string | null; leaseExpiry?: string; sub: string; loc: string;
    lat: number; lng: number; area: number; unit: string; owner: string | null; fe: string; custodian: string; acq: string; acquired: string; cost: number | null;
    enc?: string; status?: string; valuation?: { on: string; kes: number; land: number; method: string; valuer: string | null };
  };
  const props: P[] = [
    { key: "curia", code: "PRP-001", name: "Cathedral & Curia compound", use: "mixed", title: "freehold_title", titleNo: "LOC.DEMO/MRG/1001", sub: "Murang'a South",
      loc: "Cathedral road, Murang'a town", lat: -0.7205, lng: 37.1520, area: 6.5, unit: "acres", owner: s.trustees, fe: fes.curia, custodian: u1.dio,
      acq: "government_allotment", acquired: "1956-03-01", cost: null,
      valuation: { on: day(-410), kes: 186_000_000, land: 120_000_000, method: "registered_valuer", valuer: "Demo Valuers Ltd (fictional)" } },
    { key: "sjChurch", code: "PRP-002", name: "St. Joseph Parish church & rectory", use: "church", title: "freehold_title", titleNo: "LOC.DEMO/KGM/2044",
      sub: "Kangema", loc: "Next to Kangema market", lat: -0.6862, lng: 36.9671, area: 3.2, unit: "acres", owner: s.trustees, fe: fes.stJoseph,
      custodian: u1.stJoseph, acq: "donation", acquired: "1968-08-15", cost: null,
      valuation: { on: day(-700), kes: 42_500_000, land: 18_000_000, method: "registered_valuer", valuer: "Demo Valuers Ltd (fictional)" } },
    { key: "sjSchool", code: "PRP-003", name: "St. Joseph school land", use: "school", title: "freehold_title", titleNo: "LOC.DEMO/KGM/2045", sub: "Kangema",
      loc: "Behind St. Joseph church", lat: -0.6881, lng: 36.9702, area: 8, unit: "acres", owner: s.trustees, fe: fes.stJoseph, custodian: u1.stJoseph,
      acq: "donation", acquired: "1971-01-20", cost: null, enc: "Easement for county water pipeline along the eastern boundary" },
    { key: "hfHospital", code: "PRP-004", name: "Holy Family Mission Hospital land", use: "health", title: "leasehold_title", titleNo: "LR DEMO 209/7781",
      leaseExpiry: "2044-06-30", sub: "Kiharu", loc: "Hospital road, Kiharu", lat: -0.7488, lng: 37.1189, area: 12, unit: "acres", owner: s.trustees,
      fe: fes.holyFamily, custodian: u1.holyFamily, acq: "government_allotment", acquired: "1975-07-01", cost: null,
      valuation: { on: day(-200), kes: 310_000_000, land: 96_000_000, method: "registered_valuer", valuer: "Demo Valuers Ltd (fictional)" } },
    { key: "kambi", code: "PRP-005", name: "Kambi outstation plot", use: "church", title: "allotment_letter", titleNo: null, sub: "Kangema", loc: "Kambi shopping centre",
      lat: -0.6549, lng: 36.9442, area: 0.5, unit: "acres", owner: null, fe: fes.stJoseph, custodian: u1.kambi, acq: "community_grant", acquired: "2009-05-10", cost: null,
      valuation: { on: day(-900), kes: 1_800_000, land: 1_200_000, method: "estimate", valuer: null } },
    { key: "plaza", code: "PRP-006", name: "Mwangaza Plaza (commercial)", use: "commercial", title: "freehold_title", titleNo: "LOC.DEMO/MRG/1188", sub: "Murang'a South",
      loc: "Kenyatta highway, Murang'a town", lat: -0.7189, lng: 37.1561, area: 0.25, unit: "acres", owner: s.trustees, fe: fes.curia, custodian: u1.curiaFin,
      acq: "purchase", acquired: "2014-10-01", cost: 38_000_000,
      valuation: { on: day(-150), kes: 64_000_000, land: 22_000_000, method: "registered_valuer", valuer: "Demo Valuers Ltd (fictional)" } },
    { key: "smFarm", code: "PRP-007", name: "St. Monica parish farm", use: "agricultural", title: "sale_agreement", titleNo: null, sub: "Maragua", loc: "Off the Maragua road",
      lat: -0.7961, lng: 37.1322, area: 15, unit: "acres", owner: null, fe: fes.stMonica, custodian: u1.stMonica, acq: "purchase", acquired: "2018-02-14", cost: 9_000_000,
      enc: "Neighbour has fenced about 1 acre; boundary dispute before the Land Registrar", status: "encroached" },
    { key: "mlimani", code: "PRP-008", name: "Mlimani plot (future church)", use: "vacant", title: "no_documents", titleNo: null, sub: "Kangema",
      loc: "Mlimani hill", lat: -0.6712, lng: 36.9905, area: 1, unit: "acres", owner: null, fe: fes.stJoseph, custodian: u1.stJoseph,
      acq: "donation", acquired: "2023-09-01", cost: null },
  ];
  const P: Record<string, string> = {};
  for (const p of props) {
    const [row] = await t<{ id: string }[]>`
      INSERT INTO properties (tenant_id, code, name, use_type, title_status, title_number, lease_expiry, county, sub_county, location, lat, lng, area, area_unit,
                              legal_owner_id, financial_entity_id, custodian_org_unit_id, acquisition, acquired_on, acquisition_cost_minor, encumbrances,
                              status, created_by, updated_by)
      VALUES (${T1}, ${p.code}, ${p.name}, ${p.use}, ${p.title}, ${p.titleNo}, ${p.leaseExpiry ?? null}, 'Murang''a', ${p.sub}, ${p.loc}, ${p.lat}, ${p.lng},
              ${p.area}, ${p.unit}, ${p.owner}, ${p.fe}, ${p.custodian}, ${p.acq}, ${p.acquired}, ${p.cost != null ? kes(p.cost) : null}, ${p.enc ?? null},
              ${p.status ?? "active"}, ${by}, ${by})
      RETURNING id`;
    P[p.key] = row.id;
    if (p.cost) {
      await t`INSERT INTO property_valuations (tenant_id, property_id, valuation_date, value_minor, method, reference, created_by)
              VALUES (${T1}, ${row.id}, ${p.acquired}, ${kes(p.cost)}, 'acquisition_cost', 'Purchase price', ${by})`;
    }
    if (p.valuation) {
      await t`INSERT INTO property_valuations (tenant_id, property_id, valuation_date, value_minor, land_value_minor, method, valuer, reference, created_by)
              VALUES (${T1}, ${row.id}, ${p.valuation.on}, ${kes(p.valuation.kes)}, ${kes(p.valuation.land)}, ${p.valuation.method}, ${p.valuation.valuer},
                      ${`DEMO-VAL-${p.code}`}, ${by})`;
    }
  }

  // ---------------------------------------------------------------- leases
  const lease = (pk: string, dir: string, who: string, premises: string, purpose: string, start: string, end: string | null, rent: number, freq: string,
    deposit: number | null, escBp: number | null, ref: string) =>
    t`INSERT INTO property_leases (tenant_id, property_id, direction, counterparty, premises, purpose, start_date, end_date, rent_minor, rent_frequency,
                                   deposit_minor, escalation_bp, agreement_ref, created_by)
      VALUES (${T1}, ${P[pk]}, ${dir}, ${who}, ${premises}, ${purpose}, ${start}, ${end}, ${kes(rent)}, ${freq}, ${deposit != null ? kes(deposit) : null},
              ${escBp}, ${ref}, ${by})`;
  await lease("plaza", "let_out", "Demo Pharmacy Ltd", "Shop 1, ground floor", "Retail pharmacy", day(-600), day(495), 85_000, "monthly", 170_000, 500, "DEMO-LSE-001");
  await lease("plaza", "let_out", "Demo Stationers", "Shop 2, ground floor", "Bookshop and stationery", day(-1000), day(40), 60_000, "monthly", 120_000, 500, "DEMO-LSE-002");
  await lease("plaza", "let_out", "Demo Sacco Society", "First floor offices", "Offices", day(-300), day(1525), 210_000, "monthly", 420_000, 700, "DEMO-LSE-003");
  await lease("sjChurch", "let_out", "Demo Towers Kenya Ltd", "Mast site, 10 m x 10 m", "Telecom mast", day(-1500), day(2150), 360_000, "annual", null, 300, "DEMO-LSE-004");
  await lease("smFarm", "let_out", "Demo Growers Group", "8 acres, lower field", "Seasonal farming", day(-400), null, 120_000, "quarterly", null, null, "DEMO-LSE-005");
  await t`INSERT INTO property_leases (tenant_id, property_id, direction, counterparty, premises, purpose, start_date, end_date, rent_minor, rent_frequency,
                                       agreement_ref, status, terminated_on, termination_reason, created_by)
          VALUES (${T1}, ${P.plaza}, 'let_out', 'Demo Cafe', 'Shop 3, ground floor', 'Cafe', ${day(-900)}, ${day(200)}, ${kes(55_000)}, 'monthly', 'DEMO-LSE-000',
                  'terminated', ${day(-120)}, 'Tenant left after rent arrears; deposit applied', ${by})`;

  // ---------------------------------------------------------------- institutions
  type I = {
    key: string; kind: "school" | "health" | "other"; category: string; code: string; name: string; ownership: string;
    owner?: string; ownerName?: string; sponsor?: string; sponsorName?: string; operator: string; unit: string; prop?: string; reg: string; regulator: string;
    lat: number; lng: number; loc: string; headTitle: string; head: string; est: number;
    gender?: string; boarding?: string; curriculum?: string; keph?: number; beds?: number; sha?: string;
  };
  const insts: I[] = [
    { key: "sjSchool", kind: "school", category: "comprehensive", code: "SCH-001", name: "St. Joseph Comprehensive School", ownership: "public_sponsored",
      ownerName: "Government of Kenya", sponsor: s.trustees, operator: "Board of Management", unit: u1.stJoseph, prop: P.sjSchool, reg: "DEMO-MOE-44120",
      regulator: "Ministry of Education", lat: -0.6886, lng: 36.9709, loc: "Behind St. Joseph church", headTitle: "Head teacher", head: "Mrs. Jane Wambui", est: 1972,
      gender: "mixed", boarding: "day", curriculum: "cbc" },
    { key: "hfGirls", kind: "school", category: "senior", code: "SCH-002", name: "Holy Family Girls Senior School", ownership: "public_sponsored",
      ownerName: "Government of Kenya", sponsor: s.trustees, operator: "Board of Management", unit: u1.holyFamily, reg: "DEMO-MOE-51877",
      regulator: "Ministry of Education", lat: -0.7552, lng: 37.1101, loc: "Kiharu", headTitle: "Principal", head: "Sr. Mary Wanjiku", est: 1984,
      gender: "girls", boarding: "boarding", curriculum: "cbc" },
    { key: "academy", kind: "school", category: "primary", code: "SCH-003", name: "Mwangaza Catholic Academy", ownership: "church_owned",
      owner: s.trustees, operator: "Diocesan Education Office", unit: u1.dio, prop: P.curia, reg: "DEMO-MOE-P-0931", regulator: "Ministry of Education",
      lat: -0.7214, lng: 37.1531, loc: "Curia compound", headTitle: "Head teacher", head: "Mr. Paul Kariuki", est: 2008,
      gender: "mixed", boarding: "day_boarding", curriculum: "cbc" },
    { key: "hfHospital", kind: "health", category: "mission_hospital", code: "HF-001", name: "Holy Family Mission Hospital", ownership: "church_owned",
      owner: s.trustees, operator: "Demo Sisters of Charity (fictional)", unit: u1.holyFamily, prop: P.hfHospital, reg: "DEMO-KMHFR-10443",
      regulator: "KMPDC", lat: -0.7491, lng: 37.1195, loc: "Hospital road, Kiharu", headTitle: "Medical Superintendent", head: "Dr. Esther Nyambura", est: 1976,
      keph: 4, beds: 120, sha: "contracted" },
    { key: "kambiDisp", kind: "health", category: "dispensary", code: "HF-002", name: "Kambi Catholic Dispensary", ownership: "church_owned",
      owner: s.trustees, operator: "St. Joseph Parish", unit: u1.kambi, prop: P.kambi, reg: "DEMO-KMHFR-22901", regulator: "KMPDC",
      lat: -0.6553, lng: 36.9447, loc: "Kambi shopping centre", headTitle: "Nurse in charge", head: "Mr. Daniel Mwangi", est: 2011,
      keph: 2, beds: 0, sha: "accredited" },
    { key: "smHc", kind: "health", category: "health_centre", code: "HF-003", name: "St. Monica Health Centre", ownership: "church_owned",
      owner: s.smJuridic, operator: "St. Monica Parish", unit: u1.stMonica, reg: "DEMO-KMHFR-30017", regulator: "KMPDC",
      lat: -0.7934, lng: 37.1354, loc: "Maragua", headTitle: "Clinical officer in charge", head: "Ms. Ruth Atieno", est: 1999,
      keph: 3, beds: 24, sha: "pending" },
    { key: "home", kind: "other", category: "childrens_home", code: "INS-001", name: "Tumaini Children's Home", ownership: "congregation_owned",
      ownerName: "Demo Congregation of Sisters (fictional)", sponsor: s.trustees, operator: "Demo Congregation of Sisters (fictional)", unit: u1.dio,
      reg: "DEMO-CCI-0457", regulator: "National Council for Children's Services", lat: -0.7302, lng: 37.1408, loc: "Mukuyu", headTitle: "Director",
      head: "Sr. Agnes Muthoni", est: 1995 },
    { key: "retreat", kind: "other", category: "retreat_centre", code: "INS-002", name: "Diocesan Pastoral & Retreat Centre", ownership: "church_owned",
      owner: s.trustees, operator: "Diocesan Pastoral Office", unit: u1.dio, prop: P.curia, reg: "DEMO-REG-0011", regulator: "County public health",
      lat: -0.7199, lng: 37.1512, loc: "Curia compound", headTitle: "Director", head: "Fr. Thomas Kimani", est: 1990 },
  ];
  const I: Record<string, string> = {};
  for (const i of insts) {
    const [row] = await t<{ id: string }[]>`
      INSERT INTO institutions (tenant_id, kind, category, code, name, ownership, owner_legal_entity_id, owner_name, sponsor_legal_entity_id, sponsor_name,
                                operator_name, reporting_org_unit_id, property_id, registration_number, regulator, county, location, lat, lng, head_title,
                                head_name, established_year, gender, boarding, curriculum, keph_level, beds, sha_status, created_by, updated_by)
      VALUES (${T1}, ${i.kind}, ${i.category}, ${i.code}, ${i.name}, ${i.ownership}, ${i.owner ?? null}, ${i.ownerName ?? null}, ${i.sponsor ?? null},
              ${i.sponsorName ?? null}, ${i.operator}, ${i.unit}, ${i.prop ?? null}, ${i.reg}, ${i.regulator}, 'Murang''a', ${i.loc}, ${i.lat}, ${i.lng},
              ${i.headTitle}, ${i.head}, ${i.est}, ${i.gender ?? null}, ${i.boarding ?? null}, ${i.curriculum ?? null}, ${i.keph ?? null}, ${i.beds ?? null},
              ${i.sha ?? null}, ${by}, ${by})
      RETURNING id`;
    I[i.key] = row.id;
  }

  // ---------------------------------------------------------------- indicators (aggregate counts only)
  const ind = async (ik: string, period: string, values: Record<string, number>, source: string) => {
    for (const [metric, value] of Object.entries(values)) {
      await t`INSERT INTO institution_indicators (tenant_id, institution_id, period, metric, value, source, created_by)
              VALUES (${T1}, ${I[ik]}, ${period}, ${metric}, ${value}, ${source}, ${by})`;
    }
  };
  for (const [term, bump] of [["T1", 0], ["T2", 6], ["T3", 4]] as const) {
    await ind("sjSchool", `${year}-${term}`, { enrolment_total: 842 + bump, enrolment_girls: 431 + bump, enrolment_boys: 411, teachers_tsc: 22, teachers_bom: 6, support_staff: 9, classrooms: 24 }, "NEMIS return (demo)");
    await ind("hfGirls", `${year}-${term}`, { enrolment_total: 1104 - bump, enrolment_girls: 1104 - bump, enrolment_boys: 0, teachers_tsc: 41, teachers_bom: 8, support_staff: 31, classrooms: 30 }, "NEMIS return (demo)");
    await ind("academy", `${year}-${term}`, { enrolment_total: 396 + bump * 2, enrolment_girls: 205 + bump, enrolment_boys: 191 + bump, teachers_tsc: 0, teachers_bom: 18, support_staff: 12, classrooms: 14 }, "School records (demo)");
  }
  for (const [q, f] of [["Q2", 1], ["Q3", 1.06]] as const) {
    await ind("hfHospital", `${year}-${q}`, { beds: 120, outpatient_visits: Math.round(14_200 * f), admissions: Math.round(1_480 * f), deliveries: Math.round(312 * f), clinical_staff: 64, other_staff: 58 }, "KHIS report (demo)");
    await ind("kambiDisp", `${year}-${q}`, { beds: 0, outpatient_visits: Math.round(2_150 * f), admissions: 0, deliveries: 0, clinical_staff: 3, other_staff: 2 }, "KHIS report (demo)");
    await ind("smHc", `${year}-${q}`, { beds: 24, outpatient_visits: Math.round(4_870 * f), admissions: Math.round(210 * f), deliveries: Math.round(64 * f), clinical_staff: 11, other_staff: 7 }, "KHIS report (demo)");
  }
  await ind("home", String(year), { residents: 46, staff: 14, capacity: 60 }, "Annual return (demo)");
  await ind("retreat", String(year), { residents: 0, staff: 9, capacity: 80 }, "Centre records (demo)");

  // ---------------------------------------------------------------- documents
  const doc = async (subject: { p?: string; i?: string }, type: string, ref: string, issuer: string, issued: string | null, expires: string | null,
    custody: string | null, amount?: number) => {
    const [row] = await t<{ id: string }[]>`
      INSERT INTO asset_documents (tenant_id, property_id, institution_id, doc_type, reference_no, issuer, issued_on, expires_on, amount_minor, custody, created_by)
      VALUES (${T1}, ${subject.p ?? null}, ${subject.i ?? null}, ${type}, ${ref}, ${issuer}, ${issued}, ${expires}, ${amount != null ? kes(amount) : null},
              ${custody}, ${by}) RETURNING id`;
    return row.id;
  };
  const vault = "Curia strongroom, deed box 1";
  await doc({ p: P.curia }, "title_deed", "LOC.DEMO/MRG/1001", "Land Registrar, Murang'a (demo)", "1961-05-12", null, vault);
  await doc({ p: P.curia }, "rates_clearance", "DEMO-RC-2026-114", "County Government of Murang'a (demo)", day(-330), day(35), vault, 48_000);
  await doc({ p: P.curia }, "insurance_policy", "DEMO-FIRE-77812", "Demo Insurance Co. (fictional)", day(-200), day(165), "Curia Finance Office", 150_000_000);
  await doc({ p: P.sjChurch }, "title_deed", "LOC.DEMO/KGM/2044", "Land Registrar, Murang'a (demo)", "1970-02-03", null, vault);
  const oldSearch = await doc({ p: P.sjChurch }, "official_search", "DEMO-SRCH-2023-08", "Land Registrar, Murang'a (demo)", "2023-08-01", null, vault);
  const newSearch = await doc({ p: P.sjChurch }, "official_search", "DEMO-SRCH-2026-02", "Land Registrar, Murang'a (demo)", day(-280), null, vault);
  await t`UPDATE asset_documents SET superseded_by = ${newSearch} WHERE id = ${oldSearch}`;
  await doc({ p: P.sjSchool }, "title_deed", "LOC.DEMO/KGM/2045", "Land Registrar, Murang'a (demo)", "1973-09-18", null, vault);
  await doc({ p: P.hfHospital }, "certificate_of_lease", "LR DEMO 209/7781", "Ministry of Lands (demo)", "1975-07-01", "2044-06-30", "Bank safe custody (demo)");
  await doc({ p: P.hfHospital }, "land_rent", "DEMO-LRENT-2026", "Ministry of Lands (demo)", day(-340), day(-10), "Holy Family Mission Hospital", 36_000);
  await doc({ p: P.kambi }, "allotment_letter", "DEMO-ALLOT-0098", "County Government of Murang'a (demo)", "2009-05-10", null, "St. Joseph Parish office");
  await doc({ p: P.plaza }, "title_deed", "LOC.DEMO/MRG/1188", "Land Registrar, Murang'a (demo)", "2014-11-20", null, vault);
  await doc({ p: P.plaza }, "occupation_certificate", "DEMO-OC-5521", "County Government of Murang'a (demo)", "2016-03-01", null, vault);
  await doc({ p: P.smFarm }, "sale_agreement", "DEMO-SA-2018-02", "Demo Advocates (fictional)", "2018-02-14", null, "St. Monica Parish office", 9_000_000);

  await doc({ i: I.sjSchool }, "moe_registration", "DEMO-MOE-44120", "Ministry of Education (demo)", "1972-01-10", null, "School office");
  await doc({ i: I.sjSchool }, "sponsorship_instrument", "DEMO-SPN-0012", "Diocesan Education Office (demo)", "2015-01-05", null, vault);
  await doc({ i: I.sjSchool }, "public_health", "DEMO-PH-3321", "County public health (demo)", day(-380), day(-15), "School office");
  await doc({ i: I.hfGirls }, "moe_registration", "DEMO-MOE-51877", "Ministry of Education (demo)", "1984-01-09", null, "School office");
  await doc({ i: I.hfGirls }, "public_health", "DEMO-PH-4410", "County public health (demo)", day(-120), day(245), "School office");
  await doc({ i: I.hfGirls }, "fire_safety", "DEMO-FS-1180", "County fire department (demo)", day(-330), day(30), "School office");
  await doc({ i: I.hfGirls }, "transport_inspection", "DEMO-NTSA-7701", "NTSA (demo)", day(-150), day(30 + 185), "School office");
  await doc({ i: I.academy }, "moe_registration", "DEMO-MOE-P-0931", "Ministry of Education (demo)", "2008-01-07", null, vault);
  await doc({ i: I.hfHospital }, "kmpdc_licence", "DEMO-KMPDC-H-10443", "KMPDC (demo)", day(-320), day(45), "Hospital administration");
  await doc({ i: I.hfHospital }, "ppb_licence", "DEMO-PPB-8812", "Pharmacy and Poisons Board (demo)", day(-60), day(305), "Hospital pharmacy");
  await doc({ i: I.hfHospital }, "sha_contract", "DEMO-SHA-HF-10443", "Social Health Authority (demo)", day(-200), day(165), "Hospital administration");
  await doc({ i: I.hfHospital }, "nema_waste", "DEMO-NEMA-W-331", "NEMA (demo)", day(-400), day(-35), "Hospital administration");
  await doc({ i: I.hfHospital }, "knra_licence", "DEMO-KNRA-X-120", "KNRA (demo)", day(-90), day(275), "Radiology department");
  await doc({ i: I.kambiDisp }, "kmpdc_licence", "DEMO-KMPDC-D-22901", "KMPDC (demo)", day(-100), day(265), "Dispensary office");
  await doc({ i: I.smHc }, "kmpdc_licence", "DEMO-KMPDC-C-30017", "KMPDC (demo)", day(-30), day(335), "Health centre office");
  await doc({ i: I.home }, "cci_registration", "DEMO-CCI-0457", "National Council for Children's Services (demo)", day(-500), day(230), "Home office");
  await doc({ i: I.retreat }, "public_health", "DEMO-PH-0902", "County public health (demo)", day(-200), day(165), "Centre office");

  return { properties: P, institutions: I };
}
