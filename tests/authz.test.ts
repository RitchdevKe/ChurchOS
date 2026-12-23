/** Scope, separation of duties and delegation (blueprint §6, §14). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { assertNotMaker, can, loadPrincipal, scopeFor, type Principal } from "@/lib/rbac/authz";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
const P: Record<string, Principal> = {};

beforeAll(async () => {
  data = await freshDatabase();
  const T = data.tenants.mwangaza;
  for (const key of ["kambi", "finSJ", "finHF", "dfa", "priestSJ", "asstSJ", "auditor", "admin", "accountant"]) {
    P[key] = await withTenant({ tenantId: T.id }, (tx) => loadPrincipal(tx, T.id, T.users[key]));
  }
});

afterAll(async () => {
  await closeSql();
});

const u = () => data.tenants.mwangaza.units;

describe("outstation collection officer", () => {
  it("can create collections only for the assigned outstation", () => {
    expect(can(P.kambi, "finance.collection.create", { orgUnitId: u().kambi })).toBe(true);
    expect(can(P.kambi, "finance.collection.create", { orgUnitId: u().mlimani })).toBe(false);
    expect(can(P.kambi, "finance.collection.create", { orgUnitId: u().stJoseph })).toBe(false);
  });
  it("has no expenditure or verification capability", () => {
    expect(P.kambi.grants.some((g) => g.permission.startsWith("expenditure."))).toBe(false);
    expect(can(P.kambi, "finance.collection.verify")).toBe(false);
  });
  it("does not require MFA (non-privileged role)", () => {
    expect(P.kambi.requiresMfa).toBe(false);
  });
});

describe("parish scope", () => {
  it("parish finance can verify in its parish and outstations only", () => {
    expect(can(P.finSJ, "finance.collection.verify", { orgUnitId: u().kambi })).toBe(true);
    expect(can(P.finSJ, "finance.collection.verify", { orgUnitId: u().stJoseph })).toBe(true);
    expect(can(P.finSJ, "finance.collection.verify", { orgUnitId: u().holyFamily })).toBe(false);
    expect(can(P.finSJ, "finance.collection.verify", { orgUnitId: u().mto })).toBe(false);
  });
  it("after a transfer, the new parish covers the outstation", () => {
    expect(can(P.finHF, "finance.collection.verify", { orgUnitId: u().mto })).toBe(true);
  });
  it("two-step verification is off by default, and switching it on covers the privileged roles only", async () => {
    expect(P.finSJ.requiresMfa).toBe(false);
    const T = data.tenants.mwangaza.id;
    const [fin, kambi] = await withTenant({ tenantId: T }, async (tx) => {
      await tx`UPDATE tenant_settings SET mfa_required_for_privileged = true`;
      const both = [await loadPrincipal(tx, T, P.finSJ.userId), await loadPrincipal(tx, T, P.kambi.userId)];
      await tx`UPDATE tenant_settings SET mfa_required_for_privileged = false`;
      return both;
    });
    expect(fin.requiresMfa).toBe(true);
    expect(kambi.requiresMfa).toBe(false);
  });
});

describe("diocesan visibility without edit rights", () => {
  it("DFA sees parish collections but cannot verify or post them", () => {
    expect(can(P.dfa, "finance.collection.view", { orgUnitId: u().kambi })).toBe(true);
    expect(can(P.dfa, "finance.collection.verify", { orgUnitId: u().kambi })).toBe(false);
    expect(can(P.dfa, "finance.collection.post", { orgUnitId: u().stJoseph })).toBe(false);
    expect(scopeFor(P.dfa, "finance.collection.view")).toBe("all");
  });
  it("auditor is read-only", () => {
    const writes = P.auditor.grants.filter((g) => !/\.(view|export)$/.test(g.permission));
    expect(writes).toEqual([]);
  });
  it("system admin has no financial approval powers", () => {
    expect(P.admin.grants.some((g) => /^(finance|accounting|expenditure)\./.test(g.permission))).toBe(false);
  });
  it("financial-entity scope does not spill to other entities", () => {
    const { curia, stJoseph } = data.tenants.mwangaza.fes;
    expect(can(P.accountant, "accounting.journal.post", { financialEntityId: curia })).toBe(true);
    expect(can(P.accountant, "accounting.journal.post", { financialEntityId: stJoseph })).toBe(false);
  });
});

describe("delegation and maker-checker", () => {
  it("delegate receives the delegator's authority within its scope", () => {
    expect(can(P.asstSJ, "finance.remittance.approve", { orgUnitId: u().stJoseph })).toBe(true);
    expect(can(P.asstSJ, "finance.remittance.approve", { orgUnitId: u().holyFamily })).toBe(false);
    expect(P.asstSJ.grants.every((g) => g.viaDelegationId)).toBe(true);
  });
  it("the creator of a record cannot approve it", () => {
    expect(() => assertNotMaker(P.priestSJ, P.priestSJ.userId)).toThrow(/maker-checker/);
    expect(() => assertNotMaker(P.priestSJ, P.finSJ.userId)).not.toThrow();
  });
});
