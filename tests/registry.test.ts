/**
 * Registry: every record traces back to Registration, has an owning unit and a steward,
 * and every change is logged by the database. Runs as the restricted app role (RLS applies).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { loadPrincipal } from "@/lib/rbac/authz";
import { KINDS, TABLE_TRACE } from "@/lib/registry/catalog";
import { browseRegistrations, linkCounts, listRegistrations, registryHealth } from "@/lib/registry/queries";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let data: SeedResult;
let T: string;
let U: Record<string, string>;
let units: Record<string, string>;

beforeAll(async () => {
  data = await freshDatabase();
  T = data.tenants.mwangaza.id;
  U = data.tenants.mwangaza.users;
  units = data.tenants.mwangaza.units;
});
afterAll(async () => { await closeSql(); });

const inT = <R,>(fn: (tx: Tx) => Promise<R>, userId?: string) => withTenant({ tenantId: T, userId }, fn);
const principal = (u: string) => inT((tx) => loadPrincipal(tx, T, u));

describe("every table traces back to Registration", () => {
  it("each tenant table declares its trace, and the columns it names exist", async () => {
    const cols = await inT((tx) => tx<{ table_name: string; column_name: string }[]>`
      SELECT c.table_name, c.column_name FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
         AND c.table_name IN (SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id')`);
    const tables = new Set(cols.map((c) => c.table_name));
    const has = (t: string, c: string) => cols.some((x) => x.table_name === t && x.column_name === c);
    for (const t of tables) expect(TABLE_TRACE[t], `${t} has no entry in TABLE_TRACE`).toBeDefined();
    for (const [t, trace] of Object.entries(TABLE_TRACE)) {
      expect(tables.has(t), `${t} in TABLE_TRACE is not a tenant table`).toBe(true);
      if ("via" in trace) for (const [col, target] of trace.via) {
        expect(has(t, col), `${t}.${col}`).toBe(true);
        expect(target in KINDS || tables.has(target), `${t}.${col} -> ${target}`).toBe(true);
      }
    }
  });

  it("the change log covers every business table", async () => {
    const health = await inT((tx) => registryHealth(tx));
    expect(health.find((h) => h.key === "unlogged")?.rows).toEqual([]);
    expect(health.find((h) => h.key === "untraced")?.rows).toEqual([]);
  });

  it("after seeding, every master record is registered with an owner and a steward", async () => {
    const health = await inT((tx) => registryHealth(tx));
    for (const h of health) expect(h.count, `${h.key}: ${h.rows?.join(", ")}`).toBe(0);
  });
});

describe("registration", () => {
  it("a new person is registered when saved, owned by their home unit, with its head as steward", async () => {
    const reg = await inT(async (tx) => {
      const [p] = await tx<{ id: string }[]>`INSERT INTO persons (tenant_id, full_name, category, home_org_unit_id, created_by)
        VALUES (${T}, 'Test Person', 'lay', ${units.stJoseph}, ${U.fleetSJ}) RETURNING id`;
      return p.id;
    }, U.fleetSJ).then((id) => inT((tx) => tx<{ number: string; owner_org_unit_id: string; steward_user_id: string; registered_by: string }[]>`
      SELECT number, owner_org_unit_id, steward_user_id, registered_by FROM registrations WHERE kind = 'person' AND record_id = ${id}`));
    expect(reg).toHaveLength(1);
    expect(reg[0].number).toMatch(/^REG-PER-\d{5}$/);
    expect(reg[0].owner_org_unit_id).toBe(units.stJoseph);
    expect(reg[0].steward_user_id).toBe(U.priestSJ);
    expect(reg[0].registered_by).toBe(U.fleetSJ);
  });

  it("a legal owner defaults to the Diocese, stewarded by the system administrator", async () => {
    const id = await inT(async (tx) => (await tx<{ id: string }[]>`INSERT INTO legal_entities (tenant_id, name, kind, canonical_ref)
      VALUES (${T}, 'Test Trustees', 'registered_trustees', 'Decree 1') RETURNING id`)[0].id, U.admin);
    const [r] = await inT((tx) => tx<{ owner_org_unit_id: string; steward_user_id: string }[]>`
      SELECT owner_org_unit_id, steward_user_id FROM registrations WHERE record_id = ${id}`);
    expect(r.owner_org_unit_id).toBe(units.dio);
    expect(r.steward_user_id).toBe(U.admin);
  });

  it("a registration's identity never changes, and its owner changes only with a reason", async () => {
    const [r] = await inT((tx) => tx<{ id: string; owner_org_unit_id: string }[]>`
      SELECT id, owner_org_unit_id FROM registrations WHERE kind = 'vehicle' LIMIT 1`);
    await expect(inT((tx) => tx`UPDATE registrations SET number = 'REG-X' WHERE id = ${r.id}`)).rejects.toThrow(/cannot change/);
    await expect(inT((tx) => tx`UPDATE registrations SET owner_org_unit_id = ${units.stJoseph} WHERE id = ${r.id}`)).rejects.toThrow(/recorded reason/);
    await expect(inT((tx) => tx`DELETE FROM registrations WHERE id = ${r.id}`)).rejects.toThrow(/never deleted|permission denied/);
    await expect(inT((tx) => tx`SELECT change_registration(${r.id}, ${units.stJoseph}, ${U.priestSJ}, 'no')`)).rejects.toThrow(/reason/);
    await inT((tx) => tx`SELECT change_registration(${r.id}, ${units.stJoseph}, ${U.priestSJ}, 'Moved to the parish by decree')`, U.admin);
    const events = await inT((tx) => tx<{ event: string; from_owner_id: string; to_owner_id: string; by_user_id: string; reason: string }[]>`
      SELECT event, from_owner_id, to_owner_id, by_user_id, reason FROM registration_events WHERE registration_id = ${r.id} ORDER BY id`);
    expect(events.map((e) => e.event)).toEqual(["registered", "owner_changed"]);
    expect(events[1]).toMatchObject({ from_owner_id: r.owner_org_unit_id, to_owner_id: units.stJoseph, by_user_id: U.admin, reason: "Moved to the parish by decree" });
    await expect(inT((tx) => tx`UPDATE registration_events SET reason = 'x' WHERE registration_id = ${r.id}`)).rejects.toThrow(/never changed|permission denied/);
  });
});

describe("change log", () => {
  it("records who changed what, from what to what", async () => {
    const [f] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM funds LIMIT 1`);
    await inT((tx) => tx`UPDATE funds SET purpose = 'Changed for the test' WHERE id = ${f.id}`, U.admin);
    const [c] = await inT((tx) => tx<{ op: string; changed_by: string; changes: Record<string, [unknown, unknown]> }[]>`
      SELECT op, changed_by, changes FROM record_changes WHERE table_name = 'funds' AND record_id = ${f.id} ORDER BY id DESC LIMIT 1`);
    expect(c.op).toBe("U");
    expect(c.changed_by).toBe(U.admin);
    expect(c.changes.purpose[1]).toBe("Changed for the test");
    expect(Object.keys(c.changes)).toEqual(["purpose"]);
  });

  it("never copies passwords or secrets, and cannot be written or edited by the app", async () => {
    await inT((tx) => tx`UPDATE users SET password_hash = 'x' WHERE id = ${U.kambi}`, U.admin);
    const rows = await inT((tx) => tx<{ changes: object }[]>`SELECT changes FROM record_changes WHERE table_name = 'users'`);
    expect(rows.every((r) => !JSON.stringify(r.changes).includes("password_hash"))).toBe(true);
    await expect(inT((tx) => tx`INSERT INTO record_changes (tenant_id, table_name, op, changes) VALUES (${T}, 'funds', 'U', '{}')`))
      .rejects.toThrow(/permission denied/);
    await expect(inT((tx) => tx`UPDATE record_changes SET changed_by = NULL`)).rejects.toThrow(/permission denied|never changed/);
  });
});

describe("scope and privacy", () => {
  it("a parish sees only what its units own; people's names only with the person permission", async () => {
    const officer = await principal(U.fleetSJ);
    const rows = await inT((tx) => listRegistrations(tx, officer));
    const sj = await inT((tx) => tx<{ id: string }[]>`SELECT org_unit_id AS id FROM org_unit_descendants(${units.stJoseph})`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => sj.some((u) => u.id === r.owner_org_unit_id))).toBe(true);
    expect(rows.filter((r) => r.kind === "person").every((r) => r.name !== null)).toBe(true);
    const finance = await principal(U.finSJ);
    const fr = await inT((tx) => listRegistrations(tx, finance));
    expect(fr.filter((r) => r.kind === "person").length).toBeGreaterThan(0);
    expect(fr.filter((r) => r.kind === "person").every((r) => r.name === null)).toBe(true);
  });

  it("the trail counts what refers to a vehicle", async () => {
    const [v] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM vehicles WHERE registration_no = 'KCZ 115T'`);
    const links = await inT((tx) => linkCounts(tx, "vehicle", v.id));
    expect(links.find((l) => l.table === "trips")?.n).toBeGreaterThan(5);
    expect(links.find((l) => l.table === "fuel_entries")?.n).toBeGreaterThan(0);
  });

  it("paginates filtered Registry results without indexing restricted names for search", async () => {
    const finance = await principal(U.finSJ);
    const officer = await principal(U.fleetSJ);
    await inT(async (tx) => {
      const filter = { kind: "person" as const, ownerId: null, offset: 0, limit: 1 };
      const first = await browseRegistrations(tx, finance, filter);
      expect(first.total).toBeGreaterThan(0);
      const [hidden] = first.rows;
      expect(hidden.name).toBeNull();
      const [visible] = await listRegistrations(tx, officer, { id: hidden.id });
      expect(visible.name).toBeTruthy();
      const matches = await browseRegistrations(tx, finance, { ...filter, q: hidden.number });
      expect(matches.rows).toEqual(first.rows);
      expect((await browseRegistrations(tx, finance, { ...filter, q: visible.name! })).total).toBe(0);
      const next = await browseRegistrations(tx, finance, { ...filter, offset: 1 });
      expect(next.total).toBe(first.total);
      expect(next.rows.every((row) => row.id !== hidden.id)).toBe(true);
      const ownerFiltered = await browseRegistrations(tx, finance, { ...filter, ownerId: hidden.owner_org_unit_id });
      expect(ownerFiltered.units).toEqual(first.units);
      expect(ownerFiltered.rows.every((row) => row.owner_org_unit_id === hidden.owner_org_unit_id)).toBe(true);
    });
  });
});
