import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { availableMinor, budgets, submitExpenseRequest, withdrawExpenseRequest } from "@/lib/expenditure";
import { loadPrincipal } from "@/lib/rbac/authz";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let diocese: SeedResult["tenants"][string];
let otherDiocese: SeedResult["tenants"][string];
let budgetId: string;

beforeAll(async () => {
  const seed = await freshDatabase();
  diocese = seed.tenants.mwangaza;
  otherDiocese = seed.tenants.tumaini;
  await withTenant({ tenantId: diocese.id }, async (tx) => {
    budgetId = (await budgets(tx))[0].id;
  });
});
afterAll(async () => { await closeSql(); });

const specimen = (amount: bigint, budget = budgetId) => ({
  id: randomUUID(), budgetId: budget, purpose: "Test utility request", amount,
});

async function submit(input: ReturnType<typeof specimen>, user = diocese.users.finSJ, tenant = diocese.id) {
  return withTenant({ tenantId: tenant, userId: user }, async (tx) =>
    submitExpenseRequest(tx, await loadPrincipal(tx, tenant, user), input));
}

async function withdraw(id: string, user = diocese.users.finSJ) {
  return withTenant({ tenantId: diocese.id, userId: user }, async (tx) =>
    withdrawExpenseRequest(tx, await loadPrincipal(tx, diocese.id, user), id));
}

async function snapshot() {
  return withTenant({ tenantId: diocese.id }, async (tx) => (await budgets(tx, budgetId))[0]);
}

describe("Expense requests and budget checks", () => {
  it("traces the seeded request and posted utilities to the same named budget", async () => {
    const b = await snapshot();
    expect(b).toMatchObject({ owner: "Grace Achieng", approver: "Agnes Wanjiru", fund: "General Fund",
      limit_minor: "6000000", actual_minor: "2284000", reserved_minor: "1200000", period_status: "open" });
    expect(availableMinor(b)).toBe(2516000n);
    const [row] = await withTenant({ tenantId: diocese.id }, (tx) => tx`
      SELECT u.display_name, r.purpose FROM expense_requests r JOIN users u ON u.id = r.owner_id WHERE r.budget_id = ${budgetId}`);
    expect(row).toMatchObject({ display_name: "Grace Achieng", purpose: "Water pump electricity top-up" });
  });

  it("blocks over-budget submissions, different parishes and other dioceses", async () => {
    await expect(submit(specimen(2516001n))).rejects.toThrow("exceeds the available budget");
    await expect(submit(specimen(100n), diocese.users.finHF)).rejects.toThrow("Not authorised");
    await expect(submit(specimen(100n), otherDiocese.users.finSP, otherDiocese.id)).rejects.toThrow("existing expense budget");
  });

  it("counts legacy postings without a fund against the unrestricted General Fund only", async () => {
    const rows = await withTenant({ tenantId: diocese.id }, async (tx) => {
      await tx`INSERT INTO expense_budgets (tenant_id, financial_entity_id, period_id, fund_id, account_id, limit_minor, owner_id)
        SELECT b.tenant_id, b.financial_entity_id, b.period_id, f.id, a.id, 9000000, b.owner_id
          FROM expense_budgets b
          JOIN funds f ON f.financial_entity_id = b.financial_entity_id AND f.code IN ('GEN', 'BLD')
          JOIN ledger_accounts a ON a.financial_entity_id = b.financial_entity_id AND a.code = '5010'
         WHERE b.id = ${budgetId}`;
      return (await budgets(tx)).filter((b) => b.account.startsWith("5010 "));
    });
    expect(rows.find((b) => b.fund === "General Fund")).toMatchObject({
      actual_minor: "6000000", unallocated_minor: "6000000",
    });
    expect(rows.find((b) => b.fund === "Church Building Fund")).toMatchObject({
      actual_minor: "0", unallocated_minor: "0",
    });
  });

  it("reserves reliably under concurrent submissions, handles retry, and releases on withdrawal", async () => {
    const left = specimen(1500000n);
    const right = specimen(1500000n);
    const outcomes = await Promise.allSettled([submit(left), submit(right)]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((result) => result.status === "rejected")).toMatchObject({
      reason: expect.objectContaining({ message: expect.stringContaining("exceeds the available budget") }),
    });
    const saved = outcomes[0].status === "fulfilled" ? left : right;
    await submit(saved);
    expect(availableMinor(await snapshot())).toBe(1016000n);
    const journals = await withTenant({ tenantId: diocese.id }, (tx) => tx`
      SELECT id FROM journals WHERE source_module = 'expenditure' AND source_record_id = ${saved.id}`);
    expect(journals).toHaveLength(0);
    await expect(withdraw(saved.id, diocese.users.finHF)).rejects.toThrow("your own expense requests");
    await withdraw(saved.id);
    await withdraw(saved.id);
    expect(availableMinor(await snapshot())).toBe(2516000n);
  });
});
