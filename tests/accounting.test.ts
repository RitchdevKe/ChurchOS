/**
 * Accounting core: balanced double entry, maker-checker, period locking,
 * immutable posted journals (reversal only), no deletes, books scope, and
 * the QuickBooks import parser. Runs as the restricted app role, so
 * row-level security and the database triggers apply.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { accountsWithTotals, canOnEntity, entitiesFor, listJournals } from "@/lib/accounting/queries";
import { checkLines, fiscalYearPeriods, reverseLines } from "@/lib/accounting/journal";
import { mapQuickBooksType, parseAmount, parseCsv, readQuickBooks } from "@/lib/accounting/quickbooks";
import { money, normalBalance } from "@/lib/accounting/catalog";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let FE: Record<string, string>;

// The seed uses the financial year that contains last month.
const now = new Date();
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const Y = lastMonth.getUTCFullYear();
const openDate = new Date(Date.UTC(Y, lastMonth.getUTCMonth(), 14)).toISOString().slice(0, 10);
const closedDate = `${Y}-01-15`;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  FE = data.tenants.mwangaza.fes;
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const acct = (tx: Tx, fe: string, code: string) =>
  tx<{ id: string }[]>`SELECT id FROM ledger_accounts WHERE financial_entity_id = ${fe} AND code = ${code}`.then((r) => r[0].id);

/** A draft journal on St. Joseph's books with the given lines [code, debit KES, credit KES]. */
async function draft(tx: Tx, date: string, lines: [string, number, number][], maker = U.accountsSJ, fe = FE.stJoseph) {
  const [j] = await tx<{ id: string }[]>`
    INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, memo, status, created_by)
    VALUES (${T}, ${fe}, ${date}, 'manual', 'Test journal', 'draft', ${maker}) RETURNING id`;
  for (const [i, [code, dr, cr]] of lines.entries()) {
    await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor)
             VALUES (${T}, ${fe}, ${j.id}, ${i + 1}, ${await acct(tx, fe, code)}, ${String(dr * 100)}, ${String(cr * 100)})`;
  }
  return j.id;
}
async function post(tx: Tx, id: string, checker = U.priestSJ, date = openDate, number = `T-${Math.random().toString(36).slice(2, 10)}`) {
  const [p] = await tx<{ id: string }[]>`SELECT id FROM accounting_periods WHERE financial_entity_id = ${FE.stJoseph} AND ${date}::date BETWEEN start_date AND end_date`;
  await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = created_by WHERE id = ${id}`;
  await tx`UPDATE journals SET status = 'posted', posted_at = now(), posted_by = ${checker}, period_id = ${p.id}, number = ${number} WHERE id = ${id}`;
}

// ---------------------------------------------------------------------------
describe("journal rules (pure)", () => {
  const L = (accountId: string, debit: string, credit: string) => ({ accountId, debit, credit });
  it("accepts a balanced journal and ignores blank rows", () => {
    const r = checkLines([L("a", "1,000.50", ""), L("", "", ""), L("b", "", "1000.50")]);
    expect("error" in r).toBe(false);
    if (!("error" in r)) { expect(r.lines).toHaveLength(2); expect(r.debit).toBe(100050n); }
  });
  it("refuses unbalanced, both-sided, empty and malformed lines", () => {
    expect(checkLines([L("a", "100", ""), L("b", "", "90")])).toMatchObject({ error: expect.stringMatching(/does not balance/) });
    expect(checkLines([L("a", "100", "100"), L("b", "", "100")])).toMatchObject({ error: expect.stringMatching(/either a debit or a credit/) });
    expect(checkLines([L("a", "100", "")])).toMatchObject({ error: expect.stringMatching(/at least two lines/) });
    expect(checkLines([L("a", "-5", ""), L("b", "", "5")])).toMatchObject({ error: expect.stringMatching(/positive/) });
    expect("error" in checkLines([L("a", "100", ""), L("b", "", "90")], { requireBalanced: false })).toBe(false);
  });
  it("a reversal swaps every debit and credit", () => {
    expect(reverseLines([{ debit: 5n, credit: 0n }, { debit: 0n, credit: 5n }])).toEqual([{ debit: 0n, credit: 5n }, { debit: 5n, credit: 0n }]);
  });
  it("builds 12 monthly periods for a July-June financial year", () => {
    const p = fiscalYearPeriods(2028, 7);
    expect(p).toHaveLength(12);
    expect(p[0]).toMatchObject({ name: "Jul 2027", start: "2027-07-01", end: "2027-07-31" });
    expect(p[7]).toMatchObject({ start: "2028-02-01", end: "2028-02-29" }); // leap year
    expect(p[11]).toMatchObject({ name: "Jun 2028", end: "2028-06-30" });
  });
  it("formats money with brackets for negatives and normal-side balances", () => {
    expect(money(-123456n)).toBe("(1,234.56)");
    expect(normalBalance("income", 0n, 500n)).toBe(500n);
    expect(normalBalance("asset", 0n, 500n)).toBe(-500n);
  });
});

describe("QuickBooks import parser", () => {
  it("parses amounts in QuickBooks formats", () => {
    expect(parseAmount("1,234.5")).toBe(123450n);
    expect(parseAmount("(1,000.00)")).toBe(-100000n);
    expect(parseAmount("KES 2,000")).toBe(200000n);
    expect(parseAmount("")).toBeNull();
    expect(() => parseAmount("abc")).toThrow();
  });
  it("reads quoted CSV with a BOM", () => {
    expect(parseCsv('﻿a,"b, c","d ""e"""\r\n1,2,3')).toEqual([["a", "b, c", 'd "e"'], ["1", "2", "3"]]);
  });
  it("maps Online and Desktop account types", () => {
    expect(mapQuickBooksType("Bank", "Cash on hand")).toEqual({ type: "asset", subtype: "cash" });
    expect(mapQuickBooksType("Other Current Liability")).toEqual({ type: "liability", subtype: "other_current_liability" });
    expect(mapQuickBooksType("Equity", "", "Opening Balance Equity")).toEqual({ type: "net_assets", subtype: "opening_balance" });
    expect(mapQuickBooksType("Income", "", "Tithes received")).toEqual({ type: "income", subtype: "tithe" });
    expect(mapQuickBooksType("Expense", "", "KPLC electricity")).toEqual({ type: "expense", subtype: "utilities" });
    expect(mapQuickBooksType("Non-Posting")).toBeNull();
  });
  it("reads an Account List: title rows skipped, hierarchy kept, balances made debit-positive", () => {
    const csv = [
      "St. Joseph Parish (demo)", "Account List", "",
      "Account,Type,Detail type,Description,Total balance",
      "Bank Accounts,Bank,Checking,,",
      "Bank Accounts:Equity Bank,Bank,Checking,Main account,\"1,200.00\"",
      "Accounts Payable,Accounts payable (A/P),,,300.00",
      "Sunday collections,Income,Service/Fee Income,,",
      "Mystery,Non-Posting,,,",
    ].join("\n");
    const r = readQuickBooks(csv);
    expect(r.kind).toBe("account_list");
    expect(r.accounts).toHaveLength(5);
    const eq = r.accounts.find((a) => a.name === "Equity Bank")!;
    expect(eq).toMatchObject({ fullName: "Bank Accounts:Equity Bank", parentFullName: "Bank Accounts", balance: 120000n });
    expect(r.accounts.find((a) => a.name === "Accounts Payable")!.balance).toBe(-30000n); // credit balance
    expect(r.warnings).toHaveLength(1); // Non-Posting is not recognised
  });
  it("reads a Trial Balance with numbered accounts and skips totals", () => {
    const csv = ["Trial Balance", "As of December 31", ",Debit,Credit", "1020 Main bank,\"5,000.00\",", "4010 Offertory,,\"5,000.00\"", "TOTAL,\"5,000.00\",\"5,000.00\""].join("\n");
    const r = readQuickBooks(csv);
    expect(r.kind).toBe("trial_balance");
    expect(r.accounts.map((a) => [a.number, a.name, a.balance])).toEqual([["1020", "Main bank", 500000n], ["4010", "Offertory", -500000n]]);
  });
  it("rejects a file that is not a QuickBooks report", () => {
    expect(() => readQuickBooks("name,email\nA,a@x")).toThrow(/does not look like/);
  });
});

// ---------------------------------------------------------------------------
describe("seeded books", () => {
  it("every set of books balances (trial balance)", async () => {
    for (const fe of [FE.stJoseph, FE.curia]) {
      const rows = await inT((tx) => accountsWithTotals(tx, fe, `${Y}-12-31`));
      const dr = rows.reduce((a, r) => a + BigInt(r.debit_minor), 0n), cr = rows.reduce((a, r) => a + BigInt(r.credit_minor), 0n);
      expect(dr).toBe(cr);
      expect(dr > 0n).toBe(true);
    }
  });
  it("St. Joseph has a journal awaiting approval and a draft, prepared by the parish accountant", async () => {
    const pending = await inT((tx) => listJournals(tx, FE.stJoseph, { status: "submitted" }));
    expect(pending).toHaveLength(1);
    expect(pending[0].created_by).toBe(U.accountsSJ);
    expect(await inT((tx) => listJournals(tx, FE.stJoseph, { status: "draft" }))).toHaveLength(1);
  });
});

describe("posting rules in the database", () => {
  it("posts a balanced journal approved by a second person", async () => {
    await inT(async (tx) => {
      const id = await draft(tx, openDate, [["5040", 1000, 0], ["1010", 0, 1000]]);
      await post(tx, id);
      const [j] = await tx`SELECT status FROM journals WHERE id = ${id}`;
      expect(j.status).toBe("posted");
    });
  });
  it("refuses to post an unbalanced journal", async () => {
    await expect(inT(async (tx) => post(tx, await draft(tx, openDate, [["5040", 1000, 0], ["1010", 0, 900]]))))
      .rejects.toThrow(/does not balance/);
  });
  it("refuses a journal approved by the person who prepared it (maker-checker)", async () => {
    await expect(inT(async (tx) => post(tx, await draft(tx, openDate, [["5040", 10, 0], ["1010", 0, 10]]), U.accountsSJ)))
      .rejects.toThrow(/maker_checker/);
  });
  it("refuses to post into a closed period", async () => {
    await expect(inT(async (tx) => post(tx, await draft(tx, closedDate, [["5040", 10, 0], ["1010", 0, 10]]), U.priestSJ, closedDate)))
      .rejects.toThrow(/is closed/);
  });
  it("refuses to post to a header account", async () => {
    await expect(inT(async (tx) => post(tx, await draft(tx, openDate, [["5000", 10, 0], ["1010", 0, 10]]))))
      .rejects.toThrow(/active detail accounts/);
  });
  it("a posted journal and its lines cannot change, and journals are never deleted", async () => {
    const id = await inT(async (tx) => { const id = await draft(tx, openDate, [["5040", 20, 0], ["1010", 0, 20]]); await post(tx, id); return id; });
    await expect(inT((tx) => tx`UPDATE journals SET memo = 'changed' WHERE id = ${id}`)).rejects.toThrow(/immutable/);
    await expect(inT((tx) => tx`UPDATE journal_lines SET debit_minor = 1 WHERE journal_id = ${id} AND line_no = 1`)).rejects.toThrow(/only while the journal is a draft/);
    await expect(inT((tx) => tx`DELETE FROM journals WHERE id = ${id}`)).rejects.toThrow(/never deleted|permission denied/);
  });
  it("a reversal marks the original, and a journal is reversed only once", async () => {
    const id = await inT(async (tx) => { const id = await draft(tx, openDate, [["5040", 30, 0], ["1010", 0, 30]]); await post(tx, id); return id; });
    const reverse = (tx: Tx) => tx<{ id: string }[]>`
      INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, memo, status, reversal_of, created_by)
      VALUES (${T}, ${FE.stJoseph}, ${openDate}, 'reversal', 'Reversal', 'draft', ${id}, ${U.accountsSJ}) RETURNING id`;
    await inT(async (tx) => {
      const [r] = await reverse(tx);
      const lines = await tx<{ account_id: string; debit_minor: string; credit_minor: string }[]>`SELECT account_id, debit_minor::text, credit_minor::text FROM journal_lines WHERE journal_id = ${id}`;
      for (const [i, l] of lines.entries()) {
        await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor)
                 VALUES (${T}, ${FE.stJoseph}, ${r.id}, ${i + 1}, ${l.account_id}, ${l.credit_minor}, ${l.debit_minor})`;
      }
      await post(tx, r.id);
      const [o] = await tx`SELECT reversed_by FROM journals WHERE id = ${id}`;
      expect(o.reversed_by).toBe(r.id);
    });
    await expect(inT(reverse)).rejects.toThrow(/journals_one_reversal|duplicate key/);
  });
  it("a journal cannot be created already posted", async () => {
    await expect(inT((tx) => tx`INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, memo, status, created_by)
      VALUES (${T}, ${FE.stJoseph}, ${openDate}, 'manual', 'Sneaky', 'posted', ${U.accountsSJ})`)).rejects.toThrow();
  });
  it("accounts are never deleted, and an account with entries cannot change type", async () => {
    await expect(inT(async (tx) => tx`DELETE FROM ledger_accounts WHERE id = ${await acct(tx, FE.stJoseph, "1020")}`)).rejects.toThrow(/never deleted|permission denied/);
    await expect(inT(async (tx) => tx`UPDATE ledger_accounts SET account_type = 'expense' WHERE id = ${await acct(tx, FE.stJoseph, "1020")}`))
      .rejects.toThrow(/cannot change type/);
  });
  it("reopening a period requires a reason, and period history cannot be rewritten", async () => {
    const pid = await inT(async (tx) => (await tx<{ id: string }[]>`SELECT id FROM accounting_periods WHERE financial_entity_id = ${FE.stJoseph} AND status = 'closed' LIMIT 1`)[0].id);
    await expect(inT((tx) => tx`INSERT INTO period_events (tenant_id, period_id, action, reason, actor_id) VALUES (${T}, ${pid}, 'reopened', 'no', ${U.dfa})`)).rejects.toThrow();
    await expect(inT((tx) => tx`UPDATE period_events SET reason = 'edited' WHERE period_id = ${pid}`)).rejects.toThrow();
  });
});

describe("books scope", () => {
  const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));
  const entity = (id: string) => inT(async (tx) => (await tx<{ id: string; reporting_org_unit_id: string | null }[]>`
    SELECT id, reporting_org_unit_id FROM financial_entities WHERE id = ${id}`)[0]);

  it("the parish accountant prepares on St. Joseph's books only, and cannot approve", async () => {
    const p = await principal(U.accountsSJ);
    const [sj, cu] = [await entity(FE.stJoseph), await entity(FE.curia)];
    expect(canOnEntity(p, "accounting.journal.create", sj)).toBe(true);
    expect(canOnEntity(p, "accounting.journal.create", cu)).toBe(false);
    expect(canOnEntity(p, "accounting.journal.approve", sj)).toBe(false);
    expect((await inT((tx) => entitiesFor(tx, p))).map((e) => e.id)).toEqual([FE.stJoseph]);
  });
  it("the parish priest approves on the parish books but not the Curia's", async () => {
    const p = await principal(U.priestSJ);
    expect(canOnEntity(p, "accounting.journal.approve", await entity(FE.stJoseph))).toBe(true);
    expect(canOnEntity(p, "accounting.journal.approve", await entity(FE.curia))).toBe(false);
  });
  it("the diocesan accountant works on the Curia's books; only the DFA reopens periods", async () => {
    const acc = await principal(U.accountant), dfa = await principal(U.dfa);
    expect(canOnEntity(acc, "accounting.journal.create", await entity(FE.curia))).toBe(true);
    expect(canOnEntity(acc, "accounting.journal.create", await entity(FE.stJoseph))).toBe(false);
    expect(can(acc, "accounting.period.administer")).toBe(false);
    expect(canOnEntity(dfa, "accounting.period.administer", await entity(FE.stJoseph))).toBe(true);
  });
  it("a parish financial administrator can read its parish books but not prepare, approve or configure them", async () => {
    const p = await principal(U.finSJ);
    expect(canOnEntity(p, "accounting.journal.view", await entity(FE.stJoseph))).toBe(true);
    expect(canOnEntity(p, "accounting.journal.view", await entity(FE.holyFamily))).toBe(false);
    for (const perm of ["accounting.journal.create", "accounting.journal.approve", "accounting.account.configure", "accounting.period.configure"])
      expect(canOnEntity(p, perm, await entity(FE.stJoseph))).toBe(false);
  });
});
