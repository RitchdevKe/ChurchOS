/**
 * Invoices, bills, payments, yearly budgets, premium posting and the QuickBooks files, driven through
 * the same server actions the screens use, with the ledger checked at each step.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/lib/auth/session";

let ctx: AppContext;
class Redirect extends Error { constructor(public to: string) { super("redirect"); } }
vi.mock("@/lib/auth/session", () => ({ requireContext: async () => ctx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); }, unstable_rethrow: (e: unknown) => { if (e instanceof Redirect) throw e; } }));
vi.mock("@/lib/notification-mail", () => ({ emailNotices: () => {} }));

import { closeSql, withTenant, type Tx } from "@/lib/db";
import { loadPrincipal } from "@/lib/rbac/authz";
import { ageByParty, bucketOf, prorate, spreadYear } from "@/lib/finance/calc";
import { controlCheck, listInvoices, listPayments, parties, partyLedger, type Side } from "@/lib/finance/invoices";
import { annualBudgets } from "@/lib/finance/annual";
import { budgets } from "@/lib/expenditure";
import { myApprovals } from "@/lib/approvals";
import { premiumJournal } from "@/lib/finance/premium-posting";
import { blockers, splitJournals, toDesktopIif, toOnlineCsv, type XJournal } from "@/lib/accounting/quickbooks-export";
import * as inv from "@/app/(app)/finance/invoice-actions";
import * as annual from "@/app/(app)/finance/annual-actions";
import { postPremium } from "@/app/(app)/finance/premium-actions";
import { recordPremiumPayment, voidPremiumPayment } from "@/app/(app)/fleet/insurance-actions";
import { reverseJournal } from "@/app/(app)/accounting/actions";
import { GET as quickbooks } from "@/app/api/accounting/quickbooks/route";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let T: string, U: Record<string, string>, fe: Record<string, string>, units: Record<string, string>;
const gap = {} as Record<Side, bigint>; // opening balances the demo ledger already holds
let acc: Record<string, string>, supplier: string, customer: string;
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const form = (o: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
async function as(who: string) {
  const principal = await inT((tx) => loadPrincipal(tx, T, U[who]));
  ctx = { principal, user: { id: U[who], displayName: who, email: "x" }, tenant: { id: T, name: "x", shortCode: "x", timezone: "Africa/Nairobi", baseCurrency: "KES", labels: {}, logoVersion: null } } as unknown as AppContext;
  return principal;
}
const line = (account: string, amount: string, o = {}) => ({ description: "Item", accountId: acc[account], fundId: "", amount, part: false, periodFrom: "", periodTo: "", from: "", to: "", ...o });
async function create(side: Side, lines: object[], o: Record<string, string> = {}, who = "accountant") {
  await as(who);
  try {
    const r = await inv.createInvoice(side, fe.curia, undefined, form({ party: side === "payable" ? supplier : customer, description: "Test document", date: today, due: today, lines: JSON.stringify(lines), ...(side === "payable" ? { ref: `S-${Math.random()}` } : {}), ...o }));
    throw new Error(r?.error ?? "no redirect");
  } catch (e) { if (e instanceof Redirect) return e.to.split("/").pop()!; throw e; }
}
const get = async (id: string) => { const p = await as("dfa"); return (await inT((tx) => listInvoices(tx, p, { id })))[0]; };
const payments = async (id: string) => { const p = await as("dfa"); return inT((tx) => listPayments(tx, p, { invoiceId: id })); };
const balance = (code: string) => inT(async (tx) => BigInt((await tx<{ n: string }[]>`
  SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::text AS n FROM journal_lines l JOIN journals j ON j.id = l.journal_id AND j.status = 'posted' WHERE l.account_id = ${acc[code]}`)[0].n));
const agrees = async (side: Side) => expect((await inT((tx) => controlCheck(tx, fe.curia, side))).difference).toBe(gap[side]);

beforeAll(async () => {
  const data: SeedResult = await freshDatabase();
  ({ id: T, users: U, fes: fe, units } = data.tenants.mwangaza as unknown as { id: string; users: typeof U; fes: typeof fe; units: typeof units });
  acc = Object.fromEntries((await inT((tx) => tx<{ code: string; id: string }[]>`SELECT code, id FROM ledger_accounts WHERE financial_entity_id = ${fe.curia}`)).map((a) => [a.code, a.id]));
  for (const side of ["receivable", "payable"] as const) gap[side] = (await inT((tx) => controlCheck(tx, fe.curia, side))).difference;
  const p = await as("dfa");
  supplier = (await inT((tx) => parties(tx, p, "payable"))).find((x) => x.name.startsWith("Kirima"))!.id;
  customer = (await inT((tx) => tx<{ id: string }[]>`SELECT id FROM registrations WHERE record_id = ${units.stJoseph}`))[0].id;
});
afterAll(async () => { await closeSql(); });

describe("sums", () => {
  it("charges part of a period by days", () => {
    expect(prorate({ full: 3_100_000n, periodFrom: "2027-01-01", periodTo: "2027-01-31", from: "2027-01-17", to: "2027-01-31" })).toEqual({ amount: 1_500_000n, days: 15, of: 31 });
    expect(prorate({ full: 100n, periodFrom: "2028-02-01", periodTo: "2028-02-29", from: "2028-02-29", to: "2028-02-29" })).toMatchObject({ amount: 3n, of: 29 });
    expect(prorate({ full: 100n, periodFrom: "2027-01-01", periodTo: "2027-01-31", from: "2026-12-31", to: "2027-01-05" })).toHaveProperty("error");
    expect(prorate({ full: 100n, periodFrom: "2027-02-30", periodTo: "2027-03-31", from: "2027-03-01", to: "2027-03-05" })).toHaveProperty("error");
  });
  it("spreads a year without losing a cent", () => {
    expect(spreadYear(1000n, 12, 0, true).amounts.reduce((a, b) => a + b)).toBe(1000n);
    expect(spreadYear(120_000n, 12, 9, true)).toEqual({ total: 30_000n, amounts: [10_000n, 10_000n, 10_000n] });
    expect(spreadYear(100n, 12, 9, false)).toEqual({ total: 100n, amounts: [34n, 33n, 33n] });
  });
  it("ages by days past the due date", () => {
    expect(["2026-12-27", "2026-12-26", "2026-11-27", "2026-11-26", "2026-09-28", "2026-09-27"].map((d) => bucketOf(d, "2026-12-27"))).toEqual(["current", "d30", "d30", "d60", "d90", "over"]);
    expect(ageByParty([{ party_id: "a", party_name: "A", due_date: "2026-12-01", balance: 5n }, { party_id: "a", party_name: "A", due_date: "2027-01-01", balance: 7n }], "2026-12-27")[0]).toMatchObject({ total: 12n, count: 2 });
  });
  it("premium journals: loan or cash, and what is unmapped", () => {
    const x = { method: "cash", amount: 5n, text: "t", orgUnitId: null };
    expect(premiumJournal(x, [])).toEqual({ missing: ["category:premium", "method:cash"] });
    expect(premiumJournal(x, [{ key: "category:premium", accountId: "E", fundId: null }, { key: "method:cash", accountId: "C", fundId: null }])).toMatchObject({ lines: [{ accountId: "E", debit: 5n }, { accountId: "C", credit: 5n }] });
  });
});

describe("invoices to customers", () => {
  it("runs from invoice to payment, part paid then settled, with the ledger agreeing", async () => {
    const before = await balance("1110"), id = await create("receivable", [line("4065", "31,000", { part: true, periodFrom: "2027-01-01", periodTo: "2027-01-31", from: "2027-01-17", to: "2027-01-31" })]);
    expect(await get(id)).toMatchObject({ total: 1_500_000n, balance: 0n, status: "submitted" });
    await as("accountant");
    expect((await inv.approveInvoice(id, undefined, form()))?.error).toMatch(/another person|not authorised/);
    const p = await as("dfa");
    expect((await inT((tx) => myApprovals(tx, p))).some((a) => a.id === id)).toBe(true);
    expect((await inv.approveInvoice(id, undefined, form()))?.ok).toMatch(/JNL/);
    expect((await inv.approveInvoice(id, undefined, form()))?.error).toMatch(/already/);
    expect(await balance("1110") - before).toBe(1_500_000n);

    await as("accountant");
    const pay = (amount: string, reference: string) => inv.createPayment("receivable", fe.curia, customer, undefined, form({ [`amt[${id}]`]: amount, account: acc["1020"], method: "bank_transfer", paidOn: today, reference }));
    expect((await pay("15,000.01", "R1"))?.error).toMatch(/more than/);
    expect((await inv.createPayment("receivable", fe.curia, customer, undefined, form({ [`amt[${id}]`]: "1", account: acc["1010"], method: "bank_transfer", paidOn: today, reference: "R0" })))?.error).toMatch(/does not match/);
    expect((await pay("5,000", "R1"))?.ok).toBeTruthy();
    expect((await pay("5,000", "r1"))?.error).toMatch(/already recorded/);
    expect(await get(id)).toMatchObject({ balance: 1_000_000n });
    await as("dfa");
    expect((await inv.voidInvoice(id, undefined, form({ reason: "wrong", date: today })))?.error).toMatch(/payments first/);
    await as("accountant");
    expect((await pay("10,000", "R2"))?.ok).toBeTruthy();
    expect((await get(id)).balance).toBe(0n);
    expect(await balance("1110")).toBe(before);
    await agrees("receivable");
    const ledger = await inT((tx) => partyLedger(tx, fe.curia, "receivable", customer));
    expect(ledger.at(-1)!.balance).toBe(0n);
  });

  it("voids a receipt, follows up, and writes off with a second person", async () => {
    const id = await create("receivable", [line("4065", "9,000")]);
    await as("dfa"); await inv.approveInvoice(id, undefined, form());
    await as("accountant");
    await inv.createPayment("receivable", fe.curia, customer, undefined, form({ [`amt[${id}]`]: "4000", account: acc["1030"], method: "mpesa", paidOn: today, reference: "MP1" }));
    const [y] = await payments(id);
    await as("accountant"); expect((await inv.voidPayment(y.id, undefined, form({ reason: "bounced", date: today })))?.error).toBeTruthy();
    await as("dfa"); expect((await inv.voidPayment(y.id, undefined, form({ reason: "bounced", date: today })))?.ok).toBeTruthy();
    expect((await get(id)).balance).toBe(900_000n);
    await as("accountant");
    expect((await inv.addFollowUp(id, undefined, form({ on: today, how: "call", note: "Will pay soon", promised: today })))?.ok).toBeTruthy();
    expect((await inv.requestWriteOff(id, undefined, form({ amount: "9000", account: acc["5095"], note: "Left the diocese" })))?.ok).toMatch(/approval/);
    const w = (await payments(id)).find((x) => x.kind === "write_off")!;
    await as("accountant"); expect((await inv.approvePayment(w.id, undefined, form()))?.error).toMatch(/another person|not authorised/);
    await as("dfa"); expect((await inv.approvePayment(w.id, undefined, form()))?.ok).toMatch(/written off/);
    expect(await balance("5095")).toBe(900_000n);
    await agrees("receivable");
  });

  it("refuses other books' accounts, a unit invoicing itself, and people without access", async () => {
    await expect(create("receivable", [line("5110", "10")])).rejects.toThrow(/choose an account/);
    await expect(create("receivable", [line("4065", "0")])).rejects.toThrow(/above zero/);
    await expect(create("receivable", [line("4065", "10")], {}, "auditor")).rejects.toThrow(/not authorised|Not authorised/i);
    await as("finSJ");
    expect((await inv.createInvoice("receivable", fe.curia, undefined, form({ party: customer, description: "Test", date: today, due: today, lines: JSON.stringify([line("4065", "1")]) })))?.error).toMatch(/not authorised/);
  });
});

describe("bills from suppliers", () => {
  it("needs three people to pay, and posts each step", async () => {
    const owed = await balance("2010"), bank = await balance("1020");
    const id = await create("payable", [line("5110", "20,000"), line("5120", "5,000")], { ref: "KOS-77" });
    await expect(create("payable", [line("5110", "1")], { ref: "kos-77" })).rejects.toThrow(/already entered/);
    await as("dfa"); expect((await inv.approveInvoice(id, undefined, form()))?.ok).toBeTruthy();
    expect(owed - await balance("2010")).toBe(2_500_000n);

    await as("accountant");
    expect((await inv.createPayment("payable", fe.curia, supplier, undefined, form({ [`amt[${id}]`]: "25000", account: acc["1020"], method: "cheque" })))?.ok).toMatch(/approval/);
    expect((await inv.createPayment("payable", fe.curia, supplier, undefined, form({ [`amt[${id}]`]: "1", account: acc["1020"], method: "cheque" })))?.error).toMatch(/more than/);
    const [y] = await payments(id);
    expect((await inv.approvePayment(y.id, undefined, form()))?.error).toMatch(/entered or approved the bill/); // dfa
    await as("accountant"); expect((await inv.recordPaid(y.id, undefined, form({ paidOn: today, method: "cheque", reference: "1001" })))?.error).toBeTruthy();
    await as("bishop"); expect((await inv.approvePayment(y.id, undefined, form()))?.ok).toMatch(/Approved/);
    expect(await balance("1020")).toBe(bank);
    await as("accountant"); expect((await inv.recordPaid(y.id, undefined, form({ paidOn: today, method: "cheque", reference: "1001" })))?.ok).toMatch(/JNL/);
    expect(bank - await balance("1020")).toBe(2_500_000n);
    expect(await balance("2010")).toBe(owed);
    await agrees("payable");
  });

  it("cannot be changed behind the screens", async () => {
    const id = await create("payable", [line("5110", "100")]);
    await expect(inT((tx) => tx`UPDATE invoices SET total_minor = 1 WHERE id = ${id}`)).rejects.toThrow();
    await expect(inT((tx) => tx`UPDATE invoice_lines SET amount_minor = 1 WHERE invoice_id = ${id}`)).rejects.toThrow();
    await expect(inT((tx) => tx`DELETE FROM invoices WHERE id = ${id}`)).rejects.toThrow();
    await as("dfa"); await inv.approveInvoice(id, undefined, form());
    const r = await get(id);
    expect((await reverseJournal(r.journal_id!, undefined, form({ reversalDate: today, reason: "by hand" })))?.error).toBeTruthy();
    await as("dfa"); expect((await inv.voidInvoice(id, undefined, form({ reason: "duplicate", date: today })))?.ok).toBeTruthy();
    expect((await get(id)).status).toBe("void");
    await agrees("payable");
  });
});

describe("yearly budgets", () => {
  it("needs a second person, then sets the monthly limits", async () => {
    const [p] = await inT((tx) => tx<{ id: string; fiscal_year: number }[]>`SELECT id, fiscal_year FROM accounting_periods WHERE financial_entity_id = ${fe.curia} ORDER BY start_date DESC LIMIT 1`);
    const [f] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM funds WHERE financial_entity_id = ${fe.curia} AND code = 'GEN'`);
    const months = (await inT((tx) => tx`SELECT 1 FROM accounting_periods WHERE financial_entity_id = ${fe.curia} AND fiscal_year = ${p.fiscal_year}`)).length;
    const maker = (await as("dfa")).grants.some((g) => g.permission === "finance.budget.create") ? "dfa" : "accountant";
    await as(maker);
    const v = form({ accountId: acc["5100"], fundId: f.id, startId: p.id, amount: String(1000 * months), reduce: "on" });
    expect((await annual.createAnnualBudget(fe.curia, p.fiscal_year, undefined, v))?.ok).toMatch(/1 months/);
    expect((await annual.createAnnualBudget(fe.curia, p.fiscal_year, undefined, v))?.error).toMatch(/already/);
    const [b] = await inT((tx) => annualBudgets(tx, fe.curia, p.fiscal_year));
    expect(b.total_minor).toBe("100000");
    expect((await annual.approveAnnualBudget(b.id, undefined, form()))?.error).toBeTruthy();
    const other = await as("bishop");
    const r = await annual.approveAnnualBudget(b.id, undefined, form());
    if (other.grants.some((g) => g.permission === "finance.budget.approve")) {
      expect(r?.ok).toBeTruthy();
      expect((await inT((tx) => budgets(tx))).find((x) => x.account_id === acc["5100"])?.limit_minor).toBe("100000");
    } else expect(r?.error).toMatch(/not authorised/);
  });
});

describe("insurance premiums and QuickBooks", () => {
  it("posts a premium once; voiding waits for the reversal", async () => {
    await as("fleet");
    const [pol] = await inT((tx) => tx<{ id: string }[]>`SELECT p.id FROM insurance_policies p JOIN vehicles v ON v.id = p.vehicle_id WHERE p.status = 'in_force' AND (v.financial_entity_id IS NULL OR v.financial_entity_id = ${fe.curia})
       AND NOT EXISTS (SELECT 1 FROM insurance_payments x WHERE x.policy_id = p.id) AND EXISTS (SELECT 1 FROM vehicle_custodians c WHERE c.vehicle_id = v.id AND c.valid_to IS NULL) LIMIT 1`);
    expect((await recordPremiumPayment(pol.id, undefined, form({ amount: "1000", paidOn: today, method: "bank_transfer", reference: "PRM-1" })))?.ok).toBeTruthy();
    const [x] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM insurance_payments WHERE policy_id = ${pol.id}`);
    const before = await balance("5100");
    await as("accountant");
    expect((await postPremium(x.id, undefined, form()))?.ok).toMatch(/JNL/);
    expect((await postPremium(x.id, undefined, form()))?.error).toMatch(/already/);
    expect(await balance("5100") - before).toBe(100_000n);
    await as("fleet");
    expect((await voidPremiumPayment(x.id, undefined, form({ reason: "wrong policy" })))?.error).toMatch(/reverses that entry first/);
  });

  it("writes balanced files, splits long ones, and flags what QuickBooks would refuse", () => {
    const j = (number: string, party: string | null): XJournal => ({ number, date: "2026-12-05", memo: "M", party, partyKind: null, lines: [
      { account: "Assets:Receivable", subtype: "receivable", debit: 150_050n, credit: 0n, memo: "" }, { account: "Hall\thire", subtype: "income", debit: 0n, credit: 150_050n, memo: 'say "hi"' }] });
    const csv = toOnlineCsv([j("J1", "St. Mary")]);
    expect(csv).toContain('"J1","05/12/2026","Assets:Receivable","1500.50","","M","St. Mary","M"');
    const iif = toDesktopIif([j("J1", "St. Mary")]).split("\r\n");
    expect(iif[3]).toBe("TRNS\tGENERAL JOURNAL\t12/05/2026\tAssets:Receivable\tSt. Mary\t1500.50\tJ1\tM");
    expect(iif[4]).toBe("SPL\tGENERAL JOURNAL\t12/05/2026\tHall hire\t\t-1500.50\tJ1\tsay  hi");
    expect(splitJournals([j("1", "a"), j("2", "a"), j("3", "a")], 4).map((x) => x.length)).toEqual([2, 1]);
    expect(blockers([j("J1", "x"), j("J2", null)])).toEqual(["J2"]);
  });

  it("exports only for people allowed on those books", async () => {
    const url = `http://x/api?fe=${fe.curia}&from=${today.slice(0, 7)}-01&to=${today}&format=`;
    await as("accountant");
    const r = await quickbooks(new Request(url + "online"));
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Kirima Office Supplies");
    await as("finSJ");
    expect((await quickbooks(new Request(url + "desktop"))).status).toBe(403);
  });
});
