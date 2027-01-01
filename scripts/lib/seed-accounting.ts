import type postgres from "postgres";
import { CHURCH_CHART } from "../../src/lib/accounting/catalog";
import { fiscalYearPeriods } from "../../src/lib/accounting/journal";

type Sql = postgres.Sql;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Accounting demo data: the church chart template on the Curia's and
 * St. Joseph's books, a financial year of monthly periods (older months
 * closed), opening balances, a month of posted journals, and journals
 * waiting for approval and in draft. Holy Family's books are left empty so
 * the template and the QuickBooks import can be tried there.
 * All figures are FICTIONAL. ASSUMPTION D-07: chart and basis to confirm.
 */
export async function seedAccounting(t: Sql, s: {
  T1: string; u1: Record<string, string>; fes: Record<string, string>; r1: Record<string, string>; users1: Record<string, string>;
  user: (tenantId: string, email: string, name: string, personId?: string | null) => Promise<string>;
  person: (tenantId: string, name: string, category: string, title?: string | null) => Promise<string>;
  assign: (tenantId: string, userId: string, roleId: string, scope: { tenant: true } | { unit: string; descendants?: boolean }) => Promise<string>;
  beforeClosingCuria?: () => Promise<void>;
}) {
  const { T1, u1, fes, users1 } = s;

  // Parish accountant for St. Joseph (prepares; the parish priest approves).
  const pAcc = await s.person(T1, "Peter Kamau", "lay");
  users1.accountsSJ = await s.user(T1, "accounts.stjoseph@mwangaza.demo", "Peter Kamau", pAcc);
  await s.assign(T1, users1.accountsSJ, s.r1.parish_accountant, { unit: u1.stJoseph });

  // Dates relative to today: the financial year that contains last month.
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const Y = lastMonth.getUTCFullYear();
  const lm = (day: number) => iso(new Date(Date.UTC(Y, lastMonth.getUTCMonth(), day)));
  const lastOfLm = iso(new Date(Date.UTC(Y, lastMonth.getUTCMonth() + 1, 0)));
  const recent = iso(now).startsWith(String(Y)) ? iso(now) : lastOfLm;

  async function books(fe: string, maker: string) {
    const ids = new Map<string, string>();
    for (const a of CHURCH_CHART) {
      const [row] = await t<{ id: string }[]>`
        INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, parent_id, is_postable, external_source, created_by, updated_by)
        VALUES (${T1}, ${fe}, ${a.code}, ${a.name}, ${a.type}, ${a.subtype}, ${a.parent ? ids.get(a.parent)! : null}, ${!a.header}, 'template', ${maker}, ${maker})
        RETURNING id`;
      ids.set(a.code, row.id);
    }
    const periods = new Map<string, string>();
    // In January, last month's year and the new one: today's work needs an open period too.
    const thisYear = Number(new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 4));
    for (const fy of thisYear > Y ? [Y, thisYear] : [Y]) for (const p of fiscalYearPeriods(fy, 1)) {
      const [row] = await t<{ id: string }[]>`
        INSERT INTO accounting_periods (tenant_id, financial_entity_id, name, fiscal_year, start_date, end_date, created_by)
        VALUES (${T1}, ${fe}, ${p.name}, ${fy}, ${p.start}, ${p.end}, ${maker}) RETURNING id`;
      periods.set(p.start.slice(0, 7), row.id);
    }
    let seq = 0;
    /** Lines: [account code, debit KES, credit KES, note?]. */
    const journal = async (j: { date: string; memo: string; source?: string; evidence?: string; lines: [string, number, number, string?][];
      maker: string; checker?: string; status: "posted" | "submitted" | "draft"; fundId?: string }) => {
      const [row] = await t<{ id: string }[]>`
        INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, memo, evidence_ref, status, created_by)
        VALUES (${T1}, ${fe}, ${j.date}, ${j.source ?? "manual"}, ${j.memo}, ${j.evidence ?? null}, 'draft', ${j.maker}) RETURNING id`;
      for (const [i, [code, dr, cr, note]] of j.lines.entries()) {
        await t`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor, description, fund_id)
                VALUES (${T1}, ${fe}, ${row.id}, ${i + 1}, ${ids.get(code)!}, ${String(dr * 100)}, ${String(cr * 100)}, ${note ?? null}, ${j.fundId ?? null})`;
      }
      if (j.status === "draft") return row.id;
      await t`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${j.maker} WHERE id = ${row.id}`;
      if (j.status === "posted") {
        seq++;
        await t`UPDATE journals SET status = 'posted', posted_at = now(), posted_by = ${j.checker!}, period_id = ${periods.get(j.date.slice(0, 7))!},
                  number = ${`JNL-${Y}-${String(seq).padStart(5, "0")}`} WHERE id = ${row.id}`;
      }
      return row.id;
    };
    const finish = async (closer: string, beforeClose?: () => Promise<void>) => {
      await t`INSERT INTO journal_sequences (tenant_id, financial_entity_id, year, last_value) VALUES (${T1}, ${fe}, ${Y}, ${seq})`;
      await beforeClose?.();
      // Months before last month are closed (in order), with their close events.
      const toClose = await t<{ id: string }[]>`SELECT id FROM accounting_periods WHERE financial_entity_id = ${fe} AND end_date < ${iso(lastMonth)}::date ORDER BY start_date`;
      for (const p of toClose) {
        await t`UPDATE accounting_periods SET status = 'closed', closed_at = now(), closed_by = ${closer} WHERE id = ${p.id}`;
        await t`INSERT INTO period_events (tenant_id, period_id, action, actor_id) VALUES (${T1}, ${p.id}, 'closed', ${closer})`;
      }
    };
    return { journal, finish };
  }

  // ------------------------------------------------------------ St. Joseph
  const sj = await books(fes.stJoseph, users1.accountsSJ);
  const maker = users1.accountsSJ, priest = users1.priestSJ;
  await sj.journal({ date: `${Y}-01-01`, source: "opening_balance", memo: "Opening balances brought forward from QuickBooks (demo)", evidence: "QB trial balance 31 Dec",
    maker, checker: priest, status: "posted", lines: [
      ["1010", 48_500, 0], ["1020", 1_264_300, 0], ["1030", 86_200, 0], ["1210", 18_000_000, 0], ["1220", 24_500_000, 0], ["1240", 1_150_000, 0],
      ["2010", 0, 74_000], ["2020", 0, 118_000], ["3010", 0, 44_857_000]] });
  await sj.journal({ date: lm(3), memo: "Sunday offertory and tithe banked (two Sundays)", evidence: "Deposit slips 0412, 0419", maker, checker: priest, status: "posted",
    lines: [["1020", 286_400, 0], ["4010", 0, 198_400], ["4020", 0, 88_000]] });
  await sj.journal({ date: lm(8), memo: "M-Pesa paybill collections for the month to date", evidence: "Paybill statement", maker, checker: priest, status: "posted",
    lines: [["1030", 64_750, 0], ["4010", 0, 31_250], ["4030", 0, 18_500], ["4050", 0, 15_000]] });
  const [general] = await t<{ id: string }[]>`
    UPDATE funds SET valid_from = LEAST(valid_from, ${lm(1)}::date)
     WHERE financial_entity_id = ${fes.stJoseph} AND code = 'GEN' RETURNING id`;
  const utilities = await sj.journal({ date: lm(12), memo: "KPLC and water bills paid", evidence: "PV 2311", maker, checker: priest,
    status: "posted", fundId: general.id,
    lines: [["5050", 18_640, 0, "KPLC"], ["5050", 4_200, 0, "Murang'a water"], ["1020", 0, 22_840]] });
  const [budget] = await t<{ id: string }[]>`
    INSERT INTO expense_budgets (tenant_id, financial_entity_id, period_id, fund_id, account_id, limit_minor, owner_id, approved_by, approved_at)
    SELECT ${T1}, j.financial_entity_id, j.period_id, ${general.id}, a.id, 6000000, ${users1.finSJ}, ${users1.dfa}, now()
      FROM journals j JOIN ledger_accounts a ON a.financial_entity_id = j.financial_entity_id AND a.code = '5050'
     WHERE j.id = ${utilities} RETURNING id`;
  await t`INSERT INTO expense_requests (tenant_id, budget_id, owner_id, amount_minor, purpose)
           VALUES (${T1}, ${budget.id}, ${users1.finSJ}, 1200000, 'Water pump electricity top-up')`;
  await sj.journal({ date: lm(18), memo: "Diocesan assessment for the quarter recognised", evidence: "Curia circular FIN/7", maker, checker: priest, status: "posted",
    lines: [["5080", 96_000, 0], ["2020", 0, 96_000]] });
  await sj.journal({ date: lm(25), memo: "Staff salaries and clergy support paid", evidence: "Payroll sheet", maker, checker: priest, status: "posted",
    lines: [["5020", 84_000, 0], ["5010", 60_000, 0], ["1020", 0, 144_000]] });
  await sj.journal({ date: recent, memo: "Reclassify fuel wrongly charged to repairs", evidence: "Memo ACC/12", maker, status: "submitted",
    lines: [["5070", 12_500, 0], ["5060", 0, 12_500]] });
  await sj.journal({ date: recent, memo: "Bank charges for the month (draft, awaiting statement)", maker, status: "draft",
    lines: [["5090", 1_850, 0], ["1020", 0, 1_850]] });
  await sj.finish(maker);

  // ------------------------------------------------------------ Curia
  const cu = await books(fes.curia, users1.accountant);
  const acc = users1.accountant, dfa = users1.dfa;
  await cu.journal({ date: `${Y}-01-01`, source: "opening_balance", memo: "Opening balances brought forward (demo)", evidence: "Audited accounts", maker: acc, checker: dfa,
    status: "posted", lines: [["1010", 120_000, 0], ["1020", 18_450_000, 0], ["1100", 2_310_000, 0], ["1210", 120_000_000, 0], ["1220", 66_000_000, 0],
      ["1230", 14_800_000, 0], ["2010", 0, 1_280_000], ["2030", 0, 640_000], ["3020", 0, 5_400_000], ["3010", 0, 214_360_000]] });
  await cu.journal({ date: lm(15), memo: "Mwangaza Plaza rent received", evidence: "Rent schedule", maker: acc, checker: dfa, status: "posted",
    lines: [["1020", 420_000, 0], ["4060", 0, 420_000]] });
  await cu.journal({ date: lm(20), memo: "Curia staff salaries", evidence: "Payroll sheet", maker: acc, checker: dfa, status: "posted",
    lines: [["5020", 1_150_000, 0], ["1020", 0, 1_150_000]] });
  await cu.journal({ date: recent, memo: "Accrue audit fee for the year", evidence: "Engagement letter", maker: acc, status: "submitted",
    lines: [["5040", 350_000, 0], ["2010", 0, 350_000]] });
  await cu.finish(acc, s.beforeClosingCuria);
}
