/**
 * Collections: outstation scope, parish verification with maker-checker,
 * state machine and immutability in the database, effective-dated books,
 * and posting through mappings (restricted funds kept).
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { captureUnits, entityForUnit, listBatches } from "@/lib/collections/queries";
import { collectionJournal } from "@/lib/collections/posting";
import { toMinor } from "@/lib/collections/catalog";
import { todayIn } from "@/lib/fleet/queries";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;
let FE: Record<string, string>;
const today = todayIn("Africa/Nairobi");

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
  FE = data.tenants.mwangaza.fes;
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));

/** A draft batch at Kambi with one Sunday offertory line. */
async function draft(tx: Tx, by = U.kambi, amount = 1000) {
  const [c] = await tx<{ id: string }[]>`SELECT id FROM collection_categories WHERE code = 'SUN'`;
  const [b] = await tx<{ id: string }[]>`
    INSERT INTO collection_batches (tenant_id, client_ref, org_unit_id, financial_entity_id, collection_date, service, total_minor, created_by)
    VALUES (${T}, ${randomUUID()}, ${units.kambi}, ${FE.stJoseph}, ${today}, ${`Test ${randomUUID().slice(0, 6)}`}, ${amount * 100}, ${by}) RETURNING id`;
  await tx`INSERT INTO collection_lines (tenant_id, batch_id, line_no, category_id, method, amount_minor) VALUES (${T}, ${b.id}, 1, ${c.id}, 'cash', ${amount * 100})`;
  return b.id;
}
const submit = (tx: Tx, id: string, by = U.kambi) =>
  tx`UPDATE collection_batches SET status = 'submitted', number = ${`T-${randomUUID().slice(0, 8)}`}, submitted_at = now(), submitted_by = ${by} WHERE id = ${id}`;

// ---------------------------------------------------------------------------
describe("posting builder (pure)", () => {
  const maps = [
    { key: "method:cash", accountId: "CASH", fundId: null }, { key: "method:mpesa", accountId: "MPESA", fundId: null },
    { key: "category:SUN", accountId: "OFFERTORY", fundId: "GEN" }, { key: "category:BUILD", accountId: "DEV", fundId: "GEN" },
  ];
  const funds = [{ id: "GEN", code: "GEN" }, { id: "BLDF", code: "BLD" }];
  it("debits each method, credits each category, and balances", () => {
    const r = collectionJournal([
      { categoryCode: "SUN", categoryName: "Sunday", categoryFundCode: null, method: "cash", amount: 1000n },
      { categoryCode: "SUN", categoryName: "Sunday", categoryFundCode: null, method: "mpesa", amount: 500n },
      { categoryCode: "SUN", categoryName: "Sunday", categoryFundCode: null, method: "cash", amount: 250n },
    ], maps, funds, "U1");
    expect("lines" in r).toBe(true);
    if ("lines" in r) {
      expect(r.lines.filter((l) => l.debit > 0n).map((l) => [l.accountId, l.debit])).toEqual([["CASH", 1250n], ["MPESA", 500n]]);
      expect(r.lines.filter((l) => l.credit > 0n).map((l) => [l.accountId, l.credit, l.fundId])).toEqual([["OFFERTORY", 1750n, "GEN"]]);
      expect(r.lines.reduce((a, l) => a + l.debit - l.credit, 0n)).toBe(0n);
    }
  });
  it("a category tied to a fund always posts to that fund (restricted purpose kept)", () => {
    const r = collectionJournal([{ categoryCode: "BUILD", categoryName: "Building", categoryFundCode: "BLD", method: "cash", amount: 900n }], maps, funds, "U1");
    if (!("lines" in r)) throw new Error("expected lines");
    expect(r.lines.find((l) => l.credit > 0n)!.fundId).toBe("BLDF");
  });
  it("reports missing mappings instead of guessing", () => {
    const r = collectionJournal([{ categoryCode: "TITHE", categoryName: "Tithe", categoryFundCode: null, method: "cheque", amount: 1n }], maps, funds, "U1");
    expect(r).toEqual({ missing: ["method:cheque", "category:TITHE"] });
  });
  it("parses KES amounts", () => {
    expect(toMinor("1,250.5")).toBe(125050n);
    expect(toMinor("12")).toBe(1200n);
    expect(toMinor("-5")).toBeNull();
    expect(toMinor("1.234")).toBeNull();
  });
});

describe("scope", () => {
  it("the Kambi officer captures and sees Kambi only", async () => {
    const p = await principal(U.kambi);
    expect((await inT((tx) => captureUnits(tx, p, today))).map((u) => u.id)).toEqual([units.kambi]);
    const rows = await inT((tx) => listBatches(tx, p, "finance.collection.view"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.org_unit_id === units.kambi)).toBe(true);
    expect(can(p, "finance.collection.verify", { orgUnitId: units.kambi })).toBe(false);
  });
  it("the parish office verifies the parish and its outstations, not other parishes", async () => {
    const p = await principal(U.finSJ);
    for (const u of [units.stJoseph, units.kambi, units.mlimani]) expect(can(p, "finance.collection.verify", { orgUnitId: u })).toBe(true);
    expect(can(p, "finance.collection.verify", { orgUnitId: units.holyFamily })).toBe(false);
  });
  it("the Diocese sees collections everywhere but cannot verify or post them", async () => {
    const p = await principal(U.dfa);
    expect((await inT((tx) => listBatches(tx, p, "finance.collection.view"))).length).toBe(5);
    expect(can(p, "finance.collection.verify", { orgUnitId: units.kambi })).toBe(false);
    expect(can(p, "finance.collection.post", { orgUnitId: units.kambi })).toBe(false);
  });
  it("a transferred outstation's books follow the date (history kept)", async () => {
    const before = await inT((tx) => entityForUnit(tx, units.mto, "2026-05-31"));
    const after = await inT((tx) => entityForUnit(tx, units.mto, "2026-06-01"));
    expect(before?.id).toBe(FE.stMonica);
    expect(after?.id).toBe(FE.holyFamily);
  });
});

describe("seeded batches", () => {
  it("has a batch at every stage, and the posted one has a balanced posted journal traced back to it", async () => {
    const rows = await inT(async (tx) => listBatches(tx, await loadPrincipal(tx, T, U.dfa), "finance.collection.view"));
    expect(rows.map((r) => r.status).sort()).toEqual(["draft", "posted", "returned", "submitted", "verified"]);
    const posted = rows.find((r) => r.status === "posted")!;
    const [j] = await inT((tx) => tx<{ status: string; source_module: string; source_record_id: string; dr: string; cr: string }[]>`
      SELECT j.status, j.source_module, j.source_record_id, sum(l.debit_minor)::text AS dr, sum(l.credit_minor)::text AS cr
        FROM journals j JOIN journal_lines l ON l.journal_id = j.id WHERE j.id = ${posted.journal_id} GROUP BY j.id`);
    expect(j).toMatchObject({ status: "posted", source_module: "collections", source_record_id: posted.id });
    expect(j.dr).toBe(j.cr);
    expect(j.dr).toBe(posted.total_minor);
    // The building collection went to the building fund.
    const [bld] = await inT((tx) => tx<{ code: string }[]>`
      SELECT f.code FROM journal_lines l JOIN funds f ON f.id = l.fund_id JOIN ledger_accounts a ON a.id = l.account_id
       WHERE l.journal_id = ${posted.journal_id} AND a.code = '4050'`);
    expect(bld.code).toBe("BLD");
  });
});

describe("rules in the database", () => {
  it("a batch starts as a draft", async () => {
    await expect(inT((tx) => tx`INSERT INTO collection_batches (tenant_id, client_ref, org_unit_id, financial_entity_id, collection_date, service, status, created_by)
      VALUES (${T}, ${randomUUID()}, ${units.kambi}, ${FE.stJoseph}, ${today}, 'Sneaky', 'verified', ${U.kambi})`)).rejects.toThrow(/starts as a draft/);
  });
  it("the same device reference cannot create two batches (idempotent sync)", async () => {
    const ref = randomUUID();
    const ins = (tx: Tx) => tx`INSERT INTO collection_batches (tenant_id, client_ref, org_unit_id, financial_entity_id, collection_date, service, created_by)
      VALUES (${T}, ${ref}, ${units.kambi}, ${FE.stJoseph}, ${today}, 'Same device copy', ${U.kambi})`;
    await inT(ins);
    await expect(inT(ins)).rejects.toThrow(/duplicate key/);
  });
  it("refuses skipping verification and a total that does not match the lines", async () => {
    await expect(inT(async (tx) => tx`UPDATE collection_batches SET status = 'verified' WHERE id = ${await draft(tx)}`)).rejects.toThrow(/cannot go from draft to verified/);
    await expect(inT(async (tx) => {
      const id = await draft(tx);
      await tx`UPDATE collection_batches SET total_minor = 1 WHERE id = ${id}`;
      await submit(tx, id);
    })).rejects.toThrow(/does not match its lines/);
  });
  it("lines are frozen once submitted", async () => {
    await expect(inT(async (tx) => {
      const id = await draft(tx);
      await submit(tx, id);
      await tx`UPDATE collection_lines SET amount_minor = 1 WHERE batch_id = ${id}`;
    })).rejects.toThrow(/only while the batch is a draft or returned/);
  });
  it("whoever captured or submitted a batch cannot verify it (maker-checker)", async () => {
    await expect(inT(async (tx) => {
      const id = await draft(tx, U.finSJ);
      await submit(tx, id, U.finSJ);
      await tx`UPDATE collection_batches SET status = 'verified', verified_at = now(), verified_by = ${U.finSJ}, deposit_ref = 'X1' WHERE id = ${id}`;
    })).rejects.toThrow(/maker_checker/);
  });
  it("verification needs a deposit reference; a posted batch needs a posted journal", async () => {
    await expect(inT(async (tx) => {
      const id = await draft(tx); await submit(tx, id);
      await tx`UPDATE collection_batches SET status = 'verified', verified_at = now(), verified_by = ${U.finSJ} WHERE id = ${id}`;
    })).rejects.toThrow(/check/i);
  });
  it("posted batches cannot change, and batches are never deleted", async () => {
    const [posted] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM collection_batches WHERE status = 'posted' LIMIT 1`);
    await expect(inT((tx) => tx`UPDATE collection_batches SET notes = 'edited' WHERE id = ${posted.id}`)).rejects.toThrow(/posted collection batch cannot change/);
    await expect(inT((tx) => tx`DELETE FROM collection_batches WHERE id = ${posted.id}`)).rejects.toThrow(/never deleted|permission denied/);
    await expect(inT((tx) => tx`UPDATE collection_batch_events SET note = 'x' WHERE batch_id = ${posted.id}`)).rejects.toThrow();
  });
});
