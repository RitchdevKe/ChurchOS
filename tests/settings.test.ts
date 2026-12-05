/**
 * Settings module: per-user denials, policy maker-checker and immutability,
 * the no-secrets rule for integrations, and access-administration guards.
 * Runs as the restricted app role, so row-level security applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant } from "@/lib/db";
import { can, loadPrincipal } from "@/lib/rbac/authz";
import { ROLES } from "@/lib/rbac/catalogue";
import { needsMfa, parseMoneyToMinor, parsePercentToBp, sodProblem, bpToPercent } from "@/lib/settings/guards";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string, B: string;
let U: Record<string, string>;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  B = data.tenants.tumaini.id;
  U = data.tenants.mwangaza.users;
});

afterAll(async () => {
  await closeSql();
});

describe("per-user permission denials", () => {
  it("a denial removes the permission whatever role grants it, and lifting it restores it", async () => {
    const before = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.finSJ));
    expect(can(before, "finance.collection.verify")).toBe(true);

    await withTenant({ tenantId: T, userId: U.admin }, (tx) => tx`
      INSERT INTO user_permission_denials (tenant_id, user_id, permission_code, reason, created_by)
      VALUES (${T}, ${U.finSJ}, 'finance.collection.verify', 'test', ${U.admin})`);
    const denied = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.finSJ));
    expect(can(denied, "finance.collection.verify")).toBe(false);
    expect(can(denied, "finance.collection.view")).toBe(true);

    await withTenant({ tenantId: T }, (tx) => tx`
      UPDATE user_permission_denials SET valid_to = now() WHERE user_id = ${U.finSJ} AND valid_to IS NULL`);
    const restored = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.finSJ));
    expect(can(restored, "finance.collection.verify")).toBe(true);
  });

  it("nobody can record a denial against themselves", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO user_permission_denials (tenant_id, user_id, permission_code, reason, created_by)
      VALUES (${T}, ${U.admin}, 'settings.general.view', 'self', ${U.admin})`)).rejects.toThrow();
  });
});

describe("policy rules", () => {
  async function draft(code: string, from: string, by = U.admin) {
    const [r] = await withTenant({ tenantId: T }, (tx) => tx<{ id: string }[]>`
      INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, created_by)
      VALUES (${T}, 'numbering', ${code}, 'Test', 1, ${tx.json({ prefix: "T", padding: 4, reset: "yearly", include_unit_code: false })}, ${from}, ${by})
      RETURNING id`);
    return r.id;
  }

  it("the drafter cannot approve their own version (database-enforced)", async () => {
    const id = await draft("test_doc_a", "2030-01-01");
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE policy_rules SET status = 'approved', decided_by = ${U.admin}, decided_at = now() WHERE id = ${id}`)).rejects.toThrow();
    await withTenant({ tenantId: T }, (tx) => tx`
      UPDATE policy_rules SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`);
  });

  it("an approved version is immutable except for closing its end date once", async () => {
    const id = await draft("test_doc_b", "2030-01-01");
    await withTenant({ tenantId: T }, (tx) => tx`UPDATE policy_rules SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${id}`);
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE policy_rules SET params = ${tx.json({ prefix: "X" })} WHERE id = ${id}`)).rejects.toThrow(/immutable/);
    await withTenant({ tenantId: T }, (tx) => tx`UPDATE policy_rules SET valid_to = '2031-01-01' WHERE id = ${id}`);
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE policy_rules SET valid_to = '2032-01-01' WHERE id = ${id}`)).rejects.toThrow(/immutable/);
  });

  it("approved versions of the same item cannot overlap in time", async () => {
    const a = await draft("test_doc_c", "2030-01-01");
    await withTenant({ tenantId: T }, (tx) => tx`UPDATE policy_rules SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${a}`);
    const [b] = await withTenant({ tenantId: T }, (tx) => tx<{ id: string }[]>`
      INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, created_by)
      VALUES (${T}, 'numbering', 'test_doc_c', 'Test', 2, '{}', '2030-06-01', ${U.admin}) RETURNING id`);
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      UPDATE policy_rules SET status = 'approved', decided_by = ${U.dfa}, decided_at = now() WHERE id = ${b.id}`)).rejects.toThrow();
  });

  it("an approved statutory rate must cite its legal source", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, status, created_by, decided_by, decided_at)
      VALUES (${T}, 'statutory_rate', 'shif', 'SHIF', 1, '{}', '2030-01-01', 'approved', ${U.admin}, ${U.dfa}, now())`)).rejects.toThrow();
  });

  it("the system administrator can draft but not approve policy", async () => {
    const admin = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.admin));
    const dfa = await withTenant({ tenantId: T }, (tx) => loadPrincipal(tx, T, U.dfa));
    expect(can(admin, "settings.policy.configure")).toBe(true);
    expect(can(admin, "settings.policy.approve")).toBe(false);
    expect(can(dfa, "settings.policy.approve")).toBe(true);
  });
});

describe("integrations never hold secrets", () => {
  it("refuses settings keys that look like secrets", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO integrations (tenant_id, kind, settings) VALUES (${T}, 'sms', ${tx.json({ api_key: "abc" })})`)).rejects.toThrow();
  });

  it("refuses to go active without a credential reference and an owner", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO integrations (tenant_id, kind, status) VALUES (${T}, 'email', 'active')`)).rejects.toThrow();
    await withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO integrations (tenant_id, kind, status, credential_ref, owner_user_id)
      VALUES (${T}, 'email', 'configured', 'vault://churchos/test/email', ${U.admin})`);
  });

  it("refuses a credential reference that is not a secrets-manager path", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO integrations (tenant_id, kind, credential_ref) VALUES (${T}, 'whatsapp', 'EAAG-real-token-here')`)).rejects.toThrow();
  });

  it("one tenant cannot write settings rows for another", async () => {
    await expect(withTenant({ tenantId: T }, (tx) => tx`
      INSERT INTO integrations (tenant_id, kind) VALUES (${B}, 'mpesa')`)).rejects.toThrow();
  });
});

describe("access administration guards", () => {
  it("access administrators cannot also hold financial approval rights", () => {
    expect(sodProblem(["settings.access.administer", "finance.remittance.approve"])).toMatch(/segregation/);
    expect(sodProblem(["settings.access.administer", "settings.general.configure"])).toBeNull();
    expect(sodProblem(["finance.remittance.approve", "finance.remittance.pay"])).toBeNull();
  });

  it("seeded roles respect segregation of duties, and every privileged role requires MFA", () => {
    for (const r of ROLES) {
      // The super administrator holds every permission at the owner's request. Record-level
      // maker-checker (enforced by the database) still stops anyone approving their own records.
      if (r.code !== "super_administrator") expect(sodProblem(r.permissions), r.code).toBeNull();
      if (needsMfa(r.permissions)) expect(r.requiresMfa, r.code).toBe(true);
    }
  });

  it("money and rates are parsed exactly, never as floats", () => {
    expect(parseMoneyToMinor("1,250.5")).toBe(125050n);
    expect(parseMoneyToMinor("0.1")).toBe(10n);
    expect(parseMoneyToMinor("")).toBeNull();
    expect(() => parseMoneyToMinor("1.234")).toThrow();
    expect(() => parseMoneyToMinor("-5")).toThrow();
    expect(parsePercentToBp("2.75")).toBe(275);
    expect(parsePercentToBp("1.5%")).toBe(150);
    expect(() => parsePercentToBp("101")).toThrow();
    expect(bpToPercent(275)).toBe("2.75%");
    expect(bpToPercent(150)).toBe("1.5%");
  });
});
