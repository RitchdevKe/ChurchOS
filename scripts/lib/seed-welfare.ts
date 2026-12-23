import type postgres from "postgres";
import { fiscalYearPeriods } from "../../src/lib/accounting/journal";
import { mappingsFor, postSourceJournal } from "../../src/lib/accounting/post-source";
import { periodFor } from "../../src/lib/accounting/queries";
import { welfareJournal } from "../../src/lib/accounting/source-posting";
import { CATEGORY_LABEL } from "../../src/lib/welfare/catalog";

type Sql = postgres.Sql;

/**
 * Welfare demo data (all fictional: people, institutions, sponsors, insurers, amounts).
 *  - Priests in studies: Rome (licentiate, EUR, Diocese-funded), Nairobi (master's, one fee above the
 *    Financial Administrator's limit), Germany (doctorate on a scholarship shared with the Diocese, with an
 *    overdue report to the sponsor and no medical cover), and one completed diploma.
 *  - Two seminarians in formation, Diocese-funded.
 *  - Four medical schemes, cover for most clergy, a deceased priest's cover ended, medical bills.
 * ASSUMPTION: exchange rates, premiums and limits are demo values; no statutory SHA rates are stored.
 */
export async function seedWelfare(t: Sql, s: {
  T1: string; dio: string; users1: Record<string, string>; welfareRoleId: string;
  user: (tenantId: string, email: string, name: string, personId?: string | null) => Promise<string>;
  allowNewPeriods?: boolean;
}) {
  const { T1, dio, users1 } = s;
  const day = (n: number) => new Date(Date.now() + n * 86400_000 + 3 * 3600_000).toISOString().slice(0, 10);
  const year = day(0).slice(0, 4);
  const [{ code: dioCode }] = await t<{ code: string }[]>`SELECT code FROM org_units WHERE id = ${dio}`;
  const [curia] = await t<{ id: string; name: string }[]>`
    SELECT f.id, f.name FROM org_unit_financial_entities m
    JOIN financial_entities f ON f.tenant_id = m.tenant_id AND f.id = m.financial_entity_id
    WHERE m.tenant_id = ${T1} AND m.org_unit_id = ${dio} AND m.valid_to IS NULL LIMIT 1`;
  if (!curia) return;

  const person = async (name: string, category: string, title: string | null) => {
    const [p] = await t<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, title, home_org_unit_id)
      VALUES (${T1}, ${name}, ${category}, ${title}, ${dio}) RETURNING id`;
    return p.id;
  };
  const existing = async (name: string) => (await t<{ id: string }[]>`SELECT id FROM persons WHERE tenant_id = ${T1} AND full_name = ${name} ORDER BY created_at LIMIT 1`)[0]?.id;

  // The Clergy Welfare Officer keeps the records and raises expenses.
  const pWelfare = await person("Rose Wambui", "lay", null);
  users1.welfare = await s.user(T1, "welfare@mwangaza.demo", "Rose Wambui", pWelfare);
  await t`INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, reason)
          VALUES (${T1}, ${users1.welfare}, ${s.welfareRoleId}, 'tenant', 'Demo: Clergy Welfare Officer')`;
  const w = users1.welfare, dfa = users1.dfa, acc = users1.accountant, bishop = users1.bishop;
  const tx = t as unknown as postgres.TransactionSql;
  const welfareMappings = await mappingsFor(tx, curia.id, "welfare");

  const pFrancis = await person("Francis Kamau", "clergy", "Fr.");
  const pStephen = await person("Stephen Muriuki", "clergy", "Fr.");
  const pAnthony = await person("Anthony Waweru", "clergy", "Fr.");
  const pBrian = await person("Brian Mwangi", "lay", null);
  const pKevin = await person("Kevin Otieno", "lay", null);
  const pSamuel = await existing("Samuel Kiprono");

  const study = async (o: { person: string; type: string; inst: string; country: string; city: string; level: string; field: string;
    start: string; end: string; status?: string; ended?: string; funding: string; sponsor?: string; sref?: string; covers?: string;
    currency: string; budget?: number }) => {
    const [r] = await t<{ id: string }[]>`
      INSERT INTO study_programmes (tenant_id, person_id, student_type, org_unit_id, institution_name, country, city, level, field, start_on,
                                    expected_end_on, ended_on, status, funding, sponsor_name, sponsor_reference, sponsor_covers, currency,
                                    annual_budget_minor, created_by, updated_by)
      VALUES (${T1}, ${o.person}, ${o.type}, ${dio}, ${o.inst}, ${o.country}, ${o.city}, ${o.level}, ${o.field}, ${o.start}, ${o.end},
              ${o.ended ?? null}, ${o.status ?? "active"}, ${o.funding}, ${o.sponsor ?? null}, ${o.sref ?? null}, ${o.covers ?? null},
              ${o.currency}, ${o.budget == null ? null : String(o.budget * 100)}, ${w}, ${w}) RETURNING id`;
    return r.id;
  };
  const sFrancis = await study({ person: pFrancis, type: "priest", inst: "Collegio San Pietro (demo)", country: "IT", city: "Rome", level: "licentiate",
    field: "Canon Law", start: `${Number(year) - 1}-10-01`, end: `${Number(year) + 1}-06-30`, funding: "diocese", currency: "EUR", budget: 14_000 });
  const sStephen = await study({ person: pStephen, type: "priest", inst: "Catholic University of Eastern Africa (demo campus)", country: "KE", city: "Nairobi",
    level: "masters", field: "Development Studies", start: `${year}-01-08`, end: `${Number(year) + 1}-12-15`, funding: "diocese", currency: "KES", budget: 900_000 });
  const sAnthony = await study({ person: pAnthony, type: "priest", inst: "Theologische Fakultät St. Martin (demo)", country: "DE", city: "Freiburg",
    level: "doctorate", field: "Moral Theology", start: `${Number(year) - 2}-10-01`, end: `${Number(year) + 1}-09-30`, funding: "mixed",
    sponsor: "St. Boniface Scholarship Fund (demo)", sref: "SBSF-2024-117", covers: "Tuition, accommodation and a monthly stipend; the Diocese pays flights", currency: "EUR" });
  const sBrian = await study({ person: pBrian, type: "seminarian", inst: "St. Thomas Aquinas Major Seminary (demo)", country: "KE", city: "Nairobi",
    level: "theology", field: "Theology, year 2", start: `${Number(year) - 1}-08-20`, end: `${Number(year) + 2}-06-30`, funding: "diocese", currency: "KES", budget: 160_000 });
  const sKevin = await study({ person: pKevin, type: "seminarian", inst: "St. Augustine Philosophicum (demo)", country: "KE", city: "Nyeri",
    level: "philosophy", field: "Philosophy, year 1", start: `${year}-01-12`, end: `${Number(year) + 3}-06-30`, funding: "diocese", currency: "KES", budget: 140_000 });
  if (pSamuel) {
    await study({ person: pSamuel, type: "priest", inst: "Tangaza College (demo)", country: "KE", city: "Nairobi", level: "diploma",
      field: "Pastoral Counselling", start: "2022-09-01", end: "2024-06-30", status: "completed", ended: "2024-06-28", funding: "diocese", currency: "KES" });
  }

  const report = (programme: string, kind: string, label: string, due: string, submitted?: string) => t`
    INSERT INTO study_reports (tenant_id, programme_id, kind, period_label, due_on, submitted_on, created_by, submitted_by)
    VALUES (${T1}, ${programme}, ${kind}, ${label}, ${due}, ${submitted ?? null}, ${w}, ${submitted ? w : null})`;
  await report(sAnthony, "sponsor_report", "Annual progress report", day(-20));
  await report(sAnthony, "report_to_bishop", "Thesis progress", day(40));
  await report(sAnthony, "academic_results", "Winter semester", day(-120), day(-110));
  await report(sFrancis, "academic_results", "First year results", day(-60), day(-58));
  await report(sFrancis, "report_to_bishop", "Annual report", day(25));
  await report(sStephen, "fee_statement", "Semester 1 fee statement", day(10));
  await report(sBrian, "academic_results", "Second term results", day(-5));

  // Medical schemes.
  const scheme = async (o: { name: string; kind: string; provider: string; policy?: string; inp?: number; outp?: number; prem?: number; cur?: string; from: string; notes?: string }) => {
    const [r] = await t<{ id: string }[]>`
      INSERT INTO medical_schemes (tenant_id, name, kind, provider, policy_no, inpatient_limit_minor, outpatient_limit_minor, annual_premium_minor,
                                   currency, valid_from, notes, created_by, updated_by)
      VALUES (${T1}, ${o.name}, ${o.kind}, ${o.provider}, ${o.policy ?? null}, ${o.inp == null ? null : String(o.inp * 100)},
              ${o.outp == null ? null : String(o.outp * 100)}, ${o.prem == null ? null : String(o.prem * 100)}, ${o.cur ?? "KES"}, ${o.from},
              ${o.notes ?? null}, ${w}, ${w}) RETURNING id`;
    return r.id;
  };
  const mSha = await scheme({ name: "Public scheme (SHA)", kind: "public_scheme", provider: "Social Health Authority", from: "2024-10-01",
    notes: "Contributions follow the current law; not stored here" });
  const mPrivate = await scheme({ name: "Clergy inpatient & outpatient cover", kind: "private_insurer", provider: "Demo Assurance Ltd (fictional)",
    policy: "DAL/MED/0457", inp: 1_500_000, outp: 150_000, prem: 68_000, from: `${year}-01-01`, notes: "Demo values - replace with the insurer's quotation" });
  const mFund = await scheme({ name: "Diocesan Clergy Medical Fund", kind: "diocesan_fund", provider: "Diocese (self-insured)", outp: 50_000, from: "2020-01-01",
    notes: "Outpatient for seminarians and top-up for priests" });
  const mOverseas = await scheme({ name: "Overseas student cover", kind: "overseas_cover", provider: "Demo International Health (fictional)",
    policy: "DIH-STU-22", inp: 100_000, outp: 5_000, prem: 420, cur: "EUR", from: `${Number(year) - 1}-09-01` });

  const cover = (scheme: string, person: string | undefined, member: string | null, from: string, to?: string, reason?: string) => person ? t`
    INSERT INTO medical_cover (tenant_id, scheme_id, person_id, member_no, valid_from, valid_to, end_reason, created_by)
    VALUES (${T1}, ${scheme}, ${person}, ${member}, ${from}, ${to ?? null}, ${reason ?? null}, ${w})` : Promise.resolve();
  const clergy = ["Joseph Mwangi", "Peter Otieno", "John Mutua", "Samuel Kiprono", "Michael Njoroge"];
  let n = 100;
  for (const name of clergy) {
    const id = await existing(name);
    await cover(mSha, id, `SHA-${++n}0042`, "2024-10-01");
    await cover(mPrivate, id, `DAL-${n}`, `${year}-01-01`);
  }
  await cover(mSha, pStephen, "SHA-2210931", "2024-10-01");
  await cover(mPrivate, pStephen, "DAL-118", `${year}-01-01`);
  await cover(mSha, pFrancis, "SHA-2210875", "2024-10-01");
  await cover(mOverseas, pFrancis, "DIH-5531", `${Number(year) - 1}-09-15`);
  await cover(mFund, pBrian, "DCMF-031", `${Number(year) - 1}-08-20`);
  await cover(mFund, pKevin, "DCMF-044", `${year}-01-12`);
  // Fr. Anthony Waweru (abroad) has no cover: the register shows the gap.
  const thomas = await existing("Thomas Gikonyo");
  await cover(mPrivate, thomas, "DAL-099", `${year}-01-01`, day(-45), "Died");

  // Expenses: inserted as requested (or recorded), then moved through the workflow by different people.
  let seq = 0;
  const expense = async (o: { domain: string; cat: string; person: string; programme?: string; scheme?: string; desc: string; payee: string;
    inv?: string; on: string; cur?: string; amt: number; fx?: string; paidBy?: string; to?: "approved" | "paid" | "rejected"; note?: string; ref?: string;
    method?: string; approver?: string }) => {
    const number = `WEL-${dioCode}-${year}-${String(++seq).padStart(5, "0")}`;
    const status = (o.paidBy ?? "diocese") === "diocese" ? "requested" : "recorded";
    const [e] = await t<{ id: string }[]>`
      INSERT INTO welfare_expenses (tenant_id, number, domain, category, person_id, programme_id, scheme_id, org_unit_id, financial_entity_id,
                                    description, payee, invoice_ref, incurred_on, currency, amount_minor, fx_rate, paid_by, status, requested_by, requested_at)
      VALUES (${T1}, ${number}, ${o.domain}, ${o.cat}, ${o.person}, ${o.programme ?? null}, ${o.scheme ?? null}, ${dio}, ${curia.id}, ${o.desc}, ${o.payee},
              ${o.inv ?? null}, ${o.on}, ${o.cur ?? "KES"}, ${String(Math.round(o.amt * 100))}, ${o.fx ?? "1"}, ${o.paidBy ?? "diocese"}, ${status}, ${w},
              ${o.on}::date + time '09:00') RETURNING id`;
    const ev = (from: string | null, to: string, actor: string, note: string | null = null) =>
      t`INSERT INTO welfare_expense_events (tenant_id, expense_id, from_status, to_status, note, actor_user_id) VALUES (${T1}, ${e.id}, ${from}, ${to}, ${note}, ${actor})`;
    await ev(null, status, w);
    const approver = o.approver ?? dfa;
    if (o.to === "approved" || o.to === "paid") {
      await t`UPDATE welfare_expenses SET status = 'approved', decided_by = ${approver}, decided_at = ${o.on}::date + time '15:00', decision_note = ${o.note ?? null} WHERE id = ${e.id}`;
      await ev("requested", "approved", approver, o.note ?? null);
    }
    if (o.to === "paid") {
      const method = o.method ?? "bank_transfer";
      const paymentRef = o.ref ?? `FT${String(seq).padStart(6, "0")}`;
      const [payment] = await t<{ date: string; amount: string }[]>`
        UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${acc},
          paid_at = (${o.on}::date + interval '2 days') AT TIME ZONE 'Africa/Nairobi',
          payment_method = ${method}, payment_ref = ${paymentRef} WHERE id = ${e.id}
        RETURNING (paid_at AT TIME ZONE 'Africa/Nairobi')::date::text AS date, amount_kes_minor::text AS amount`;
      await ev("approved", "paid", acc, o.ref ?? null);
      // Relative fixture dates can fall outside the year of the opening balances.
      if (s.allowNewPeriods && !(await periodFor(tx, curia.id, payment.date))) {
        const fiscalYear = Number(payment.date.slice(0, 4));
        for (const period of fiscalYearPeriods(fiscalYear, 1)) {
          await t`INSERT INTO accounting_periods (tenant_id, financial_entity_id, name, fiscal_year, start_date, end_date, created_by)
                  VALUES (${T1}, ${curia.id}, ${period.name}, ${fiscalYear}, ${period.start}, ${period.end}, ${acc})`;
        }
      }
      const [{ full_name: personName }] = await t<{ full_name: string }[]>`SELECT full_name FROM persons WHERE id = ${o.person}`;
      const categoryLabel = CATEGORY_LABEL[o.cat] ?? o.cat;
      const built = welfareJournal({ category: o.cat, categoryLabel, method, amountKes: BigInt(payment.amount), person: personName,
        orgUnitId: dio }, welfareMappings);
      if ("missing" in built) throw new Error(`Cannot seed journal for ${number}: missing ${built.missing.join(", ")}`);
      const journal = await postSourceJournal(tx, { entityId: curia.id, entityName: curia.name, date: payment.date, module: "welfare",
        recordId: e.id, memo: `Welfare ${number}: ${categoryLabel}, ${personName}`, evidence: paymentRef, lines: built.lines, userId: acc });
      await t`UPDATE welfare_expenses SET journal_id = ${journal.id}, posted_at = now(), posted_by = ${acc} WHERE id = ${e.id}`;
      await ev("paid", "paid", acc, `Posted to the books as journal ${journal.number}`);
    }
    if (o.to === "rejected") {
      await t`UPDATE welfare_expenses SET status = 'rejected', decided_by = ${approver}, decided_at = now(), decision_note = ${o.note!} WHERE id = ${e.id}`;
      await ev("requested", "rejected", approver, o.note!);
    }
    await t`INSERT INTO document_sequences (tenant_id, document, scope_key, year, last_value) VALUES (${T1}, 'welfare_expense', ${dioCode}, ${Number(year)}, ${seq})
            ON CONFLICT (tenant_id, document, scope_key, year) DO UPDATE SET last_value = ${seq}`;
  };
  // Fr. Francis, Rome (EUR, Diocese-funded).
  await expense({ domain: "education", cat: "tuition", person: pFrancis, programme: sFrancis, desc: "Tuition, academic year", payee: "Collegio San Pietro (demo)",
    inv: "CSP-2291", on: day(-70), cur: "EUR", amt: 3_200, fx: "151.40", to: "paid", method: "international_wire", ref: "SWIFT-DEMO-88123" });
  await expense({ domain: "education", cat: "accommodation", person: pFrancis, programme: sFrancis, desc: "Board and lodging, semester 1", payee: "Collegio San Pietro (demo)",
    on: day(-68), cur: "EUR", amt: 4_800, fx: "151.40", to: "paid", method: "international_wire", ref: "SWIFT-DEMO-88124" });
  await expense({ domain: "education", cat: "upkeep", person: pFrancis, programme: sFrancis, desc: "Monthly upkeep allowance", payee: "Fr. Francis Kamau (personal account)",
    on: day(-3), cur: "EUR", amt: 650, fx: "149.85" });
  await expense({ domain: "education", cat: "visa_permits", person: pFrancis, programme: sFrancis, desc: "Residence permit renewal", payee: "Questura di Roma",
    on: day(-12), cur: "EUR", amt: 120, fx: "150.10", to: "approved", note: "Needed before 30 days" });
  // Fr. Stephen, Nairobi: the full-year fee is above the Financial Administrator's limit (the Bishop decides).
  await expense({ domain: "education", cat: "tuition", person: pStephen, programme: sStephen, desc: "Tuition, semester 1", payee: "Catholic University of Eastern Africa (demo campus)",
    inv: "INV-77120", on: day(-90), amt: 185_000, to: "paid", ref: "FT26DEMO0451" });
  await expense({ domain: "education", cat: "tuition", person: pStephen, programme: sStephen, desc: "Tuition and research fees, full year 2", payee: "Catholic University of Eastern Africa (demo campus)",
    inv: "INV-80455", on: day(-2), amt: 640_000 });
  await expense({ domain: "education", cat: "books_research", person: pStephen, programme: sStephen, desc: "Field research travel, Kiambu and Murang'a", payee: "Fr. Stephen Muriuki",
    on: day(-20), amt: 38_500, to: "rejected", note: "Attach receipts and resubmit" });
  // Fr. Anthony, Germany: the sponsor pays tuition and upkeep directly; the Diocese pays flights.
  await expense({ domain: "education", cat: "tuition", person: pAnthony, programme: sAnthony, desc: "Tuition and stipend, winter semester (paid by sponsor)", payee: "Theologische Fakultät St. Martin (demo)",
    on: day(-100), cur: "EUR", amt: 9_600, fx: "152.20", paidBy: "sponsor" });
  await expense({ domain: "education", cat: "travel", person: pAnthony, programme: sAnthony, desc: "Return flight Nairobi-Frankfurt for summer ministry", payee: "Demo Travel Agency Ltd",
    inv: "TKT-55102", on: day(-35), amt: 168_000, to: "paid", ref: "FT26DEMO0517" });
  // Seminarians.
  await expense({ domain: "education", cat: "tuition", person: pBrian, programme: sBrian, desc: "Seminary fees, term 2", payee: "St. Thomas Aquinas Major Seminary (demo)",
    on: day(-50), amt: 48_000, to: "paid", ref: "FT26DEMO0488" });
  await expense({ domain: "education", cat: "tuition", person: pBrian, programme: sBrian, desc: "Seminary fees, term 3", payee: "St. Thomas Aquinas Major Seminary (demo)",
    on: day(-1), amt: 52_000 });
  await expense({ domain: "education", cat: "tuition", person: pKevin, programme: sKevin, desc: "Seminary fees, term 1", payee: "St. Augustine Philosophicum (demo)",
    on: day(-40), amt: 45_000, to: "paid", method: "mpesa", ref: "SGK7DEMO1X" });
  // Medical bills (no diagnoses recorded).
  const pJohn = await existing("John Mutua"), pVG = await existing("Peter Otieno");
  if (pJohn) await expense({ domain: "health", cat: "hospital", person: pJohn, scheme: mPrivate, desc: "Inpatient bill, 3 nights", payee: "Demo Mission Hospital",
    inv: "DMH-44120", on: day(-25), amt: 86_400, paidBy: "scheme" });
  if (pSamuel) await expense({ domain: "health", cat: "outpatient", person: pSamuel, scheme: mFund, desc: "Outpatient consultation and tests", payee: "Demo Medical Centre",
    on: day(-4), amt: 12_500 });
  if (pVG) await expense({ domain: "health", cat: "medication", person: pVG, desc: "Prescription refill, 3 months", payee: "Demo Pharmacy",
    on: day(-9), amt: 7_800, to: "approved" });
  await expense({ domain: "health", cat: "dental_optical", person: pBrian, scheme: mFund, desc: "Dental treatment", payee: "Demo Dental Clinic",
    on: day(-30), amt: 9_200, to: "paid", approver: bishop, ref: "FT26DEMO0502" });
}
