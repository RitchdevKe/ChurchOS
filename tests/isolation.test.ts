/**
 * Blueprint §14: "Tenant A users cannot access Tenant B records through UI,
 * API, exports, search, background jobs or direct object references."
 * These tests run as the restricted app role, the same role the app uses,
 * so they exercise the real row-level security policies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, getSql, withTenant } from "@/lib/db";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

const TENANT_TABLES = [
  "tenant_settings", "org_units", "org_unit_status_history", "org_unit_relationships", "legal_entities",
  "financial_entities", "org_unit_financial_entities", "funds", "persons", "users", "roles", "role_permissions",
  "role_assignments", "delegations", "appointments", "councils", "council_members", "sessions", "audit_events",
  "tenant_profiles", "user_permission_denials", "role_widgets", "policy_rules", "integrations",
  "vehicles", "vehicle_custodians", "vehicle_valuations", "vehicle_positions", "insurance_policies", "insurance_claims", "claim_events",
  "properties", "property_valuations", "property_leases", "institutions", "institution_indicators", "asset_documents",
  "ledger_accounts", "accounting_periods", "period_events", "journal_sequences", "journals", "journal_lines",
  "collection_categories", "posting_mappings", "document_sequences", "collection_batches", "collection_lines", "collection_batch_events",
  "drivers", "driver_licences", "trips", "trip_events", "fuel_entries", "service_records", "vehicle_compliance",
  "registrations", "registration_events", "registration_sequences", "record_changes",
  "study_programmes", "study_reports", "medical_schemes", "medical_cover", "welfare_expenses", "welfare_expense_events",
  "associations", "vehicle_leases", "vehicle_lease_events", "vehicle_lease_receipts",
  "service_requests", "service_request_events", "clergy_statuses", "clergy_allowances", "clergy_deaths",
  "invoices", "invoice_lines", "invoice_payments", "invoice_payment_lines", "invoice_followups", "annual_budgets", "annual_budget_months",
  "bank_statements", "bank_statement_lines", "bank_matches", "bank_opening_items",
];

let data: SeedResult;
let A: string, B: string;

beforeAll(async () => {
  data = await freshDatabase();
  A = data.tenants.mwangaza.id;
  B = data.tenants.tumaini.id;
});

afterAll(async () => {
  await closeSql();
});

describe("database role", () => {
  it("app role is not superuser and cannot bypass RLS", async () => {
    const [r] = await getSql()`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(r.rolsuper).toBe(false);
    expect(r.rolbypassrls).toBe(false);
  });

  it("every tenant table has RLS enabled and forced", async () => {
    const rows = await getSql()<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname = ANY(${TENANT_TABLES}) AND relkind = 'r'`;
    expect(rows).toHaveLength(TENANT_TABLES.length);
    for (const r of rows) {
      expect(r.relrowsecurity, r.relname).toBe(true);
      expect(r.relforcerowsecurity, r.relname).toBe(true);
    }
  });
});

describe("tenant isolation", () => {
  it.each(TENANT_TABLES)("%s: tenant A sees only its own rows", async (table) => {
    const rows = await withTenant({ tenantId: A }, (tx) =>
      tx.unsafe(`SELECT DISTINCT tenant_id::text AS t FROM ${table}`));
    for (const r of rows) expect(r.t).toBe(A);
  });

  it("fails closed with no tenant context", async () => {
    const rows = await getSql()`SELECT count(*)::int AS n FROM org_units`;
    expect(rows[0].n).toBe(0);
    const users = await getSql()`SELECT count(*)::int AS n FROM users`;
    expect(users[0].n).toBe(0);
  });

  it("direct object reference to another tenant's record returns nothing", async () => {
    const otherUnit = data.tenants.tumaini.units.stPaul;
    const rows = await withTenant({ tenantId: A }, (tx) => tx`SELECT * FROM org_units WHERE id = ${otherUnit}`);
    expect(rows).toHaveLength(0);
    const fe = await withTenant({ tenantId: A }, (tx) =>
      tx`SELECT * FROM financial_entities WHERE id = ${data.tenants.tumaini.fes.stPaul}`);
    expect(fe).toHaveLength(0);
  });

  it("search across names does not leak other tenants", async () => {
    const rows = await withTenant({ tenantId: A }, (tx) => tx`SELECT name FROM org_units WHERE name ILIKE '%Paul%'`);
    expect(rows).toHaveLength(0);
  });

  it("cannot insert a row for another tenant", async () => {
    await expect(withTenant({ tenantId: A }, (tx) =>
      tx`INSERT INTO org_units (tenant_id, kind, name, code) VALUES (${B}, 'parish', 'Intruder', 'X-1')`,
    )).rejects.toThrow(/row-level security/);
  });

  it("cannot update or re-home another tenant's rows", async () => {
    const res = await withTenant({ tenantId: A }, (tx) =>
      tx`UPDATE org_units SET name = 'Hacked' WHERE tenant_id = ${B}`);
    expect(res.count).toBe(0);
    await expect(withTenant({ tenantId: A }, (tx) =>
      tx`UPDATE org_units SET tenant_id = ${B} WHERE id = ${data.tenants.mwangaza.units.kambi}`,
    )).rejects.toThrow(/row-level security/);
  });

  it("tenant context does not leak between pooled transactions", async () => {
    await withTenant({ tenantId: A }, (tx) => tx`SELECT 1`);
    const [r] = await getSql()`SELECT app_tenant_id() AS t`;
    expect(r.t).toBeNull();
  });

  it("the tenants table only shows the current tenant", async () => {
    const rows = await withTenant({ tenantId: A }, (tx) => tx`SELECT id FROM tenants`);
    expect(rows.map((r) => r.id)).toEqual([A]);
  });

  it("pre-auth lookups expose only minimal fields", async () => {
    const rows = await getSql()`SELECT * FROM auth_find_user_by_email('kambi@mwangaza.demo')`;
    expect(Object.keys(rows[0]).sort()).toEqual(["password_hash", "status", "tenant_id", "tenant_status", "user_id"]);
    expect(rows[0].tenant_id).toBe(A);
  });
});

describe("history and immutability", () => {
  it("org relationships cannot be deleted or rewritten", async () => {
    const mto = data.tenants.mwangaza.units.mto;
    await expect(withTenant({ tenantId: A }, (tx) => tx`DELETE FROM org_unit_relationships WHERE child_id = ${mto}`))
      .rejects.toThrow();
    await expect(withTenant({ tenantId: A }, (tx) =>
      tx`UPDATE org_unit_relationships SET parent_id = ${data.tenants.mwangaza.units.stJoseph}
          WHERE child_id = ${mto} AND valid_to IS NOT NULL`)).rejects.toThrow(/immutable/);
  });

  it("a transfer keeps historical responsibility", async () => {
    const { mto, stMonica, holyFamily } = data.tenants.mwangaza.units;
    const parentAt = async (d: string) => {
      const [r] = await withTenant({ tenantId: A }, (tx) =>
        tx`SELECT org_unit_id FROM org_unit_ancestors(${mto}, ${d}::date) WHERE depth = 1`);
      return r.org_unit_id;
    };
    expect(await parentAt("2026-01-15")).toBe(stMonica);
    expect(await parentAt("2026-07-01")).toBe(holyFamily);
  });

  it("outstations can only sit under parishes", async () => {
    const { kambi, central } = data.tenants.mwangaza.units;
    await expect(withTenant({ tenantId: A }, (tx) =>
      tx`SELECT transfer_org_unit(${kambi}, ${central}, current_date, 'test')`)).rejects.toThrow(/outstation must sit under a parish/);
  });

  it("audit log is append-only and its hash chain verifies", async () => {
    await withTenant({ tenantId: A }, (tx) =>
      tx`INSERT INTO audit_events (tenant_id, action, entity_type) VALUES (${A}, 'test.event', 'test')`);
    await expect(withTenant({ tenantId: A }, (tx) => tx`UPDATE audit_events SET action = 'x'`)).rejects.toThrow();
    await expect(withTenant({ tenantId: A }, (tx) => tx`DELETE FROM audit_events`)).rejects.toThrow();
    const [chain] = await withTenant({ tenantId: A }, (tx) => tx`SELECT * FROM verify_audit_chain()`);
    expect(Number(chain.checked)).toBeGreaterThan(0);
    expect(chain.broken_id).toBeNull();
  });

  it("restricted funds must state permitted uses before allowing general allocation", async () => {
    await expect(withTenant({ tenantId: A }, (tx) =>
      tx`INSERT INTO funds (tenant_id, financial_entity_id, name, code, restriction, purpose, allows_general_allocation)
         VALUES (${A}, ${data.tenants.mwangaza.fes.stJoseph}, 'Bad', 'BAD', 'restricted', 'x', true)`)).rejects.toThrow(/check constraint/);
  });
});
