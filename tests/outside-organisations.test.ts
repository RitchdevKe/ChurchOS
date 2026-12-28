/** Outside organisations are registered once and linked: no new record can name one as loose text. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/lib/auth/session";

let ctx: AppContext;
vi.mock("@/lib/auth/session", () => ({ requireContext: async () => ctx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/notification-mail", () => ({ emailNotices: () => {} }));

import postgres from "postgres";
import { closeSql, withTenant, type Tx } from "@/lib/db";
import { loadPrincipal } from "@/lib/rbac/authz";
import { partyOptions, typedNames, type PartyUse } from "@/lib/registration-registers";
import { linkCounts, registryHealth } from "@/lib/registry/queries";
import { linkTypedName, registerOrganisation } from "@/app/(app)/registration/register-actions";
import { updateVehicle } from "@/app/(app)/fleet/actions";
import { recordService } from "@/app/(app)/fleet/ops-actions";
import { requestExpense } from "@/app/(app)/welfare/actions";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

let T: string, T2: string, U: Record<string, string>;
let admin: postgres.Sql;
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const inT = <R,>(fn: (tx: Tx) => Promise<R>, t = T) => withTenant({ tenantId: t }, fn);
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
async function as(who: string) {
  const principal = await inT((tx) => loadPrincipal(tx, T, U[who]));
  ctx = { principal, user: { id: U[who], displayName: who, email: "x" }, tenant: { id: T, name: "x", shortCode: "x", timezone: "Africa/Nairobi", baseCurrency: "KES", labels: {}, logoVersion: null } } as unknown as AppContext;
}
const register = (o: Record<string, string>) => registerOrganisation(undefined, form({ kind: "garage", purpose: "Repairs", ...o }));
const option = async (use: PartyUse, name: string) => (await inT((tx) => partyOptions(tx, use))).find((x) => x.name === name)?.id;
// Not KCZ 115T: the demo has it out on a trip that began two hours ago, so a service today can clash with that reading.
const vehicle = async () => (await inT((tx) => tx<{ id: string }[]>`SELECT id FROM vehicles WHERE registration_no = 'KCX 207L'`))[0].id;
const service = async (garage: string) => recordService(undefined, form({ vehicleId: await vehicle(), serviceDate: today, odometer: "900000", kind: "repair", garage, cost: "1000", description: "Test repair" }));

beforeAll(async () => {
  const data: SeedResult = await freshDatabase();
  ({ id: T, users: U } = data.tenants.mwangaza as unknown as { id: string; users: typeof U });
  T2 = Object.values(data.tenants).map((t) => t.id).find((id) => id !== T)!;
  admin = postgres(process.env.TEST_DATABASE_ADMIN_URL!, { max: 1 });
});
afterAll(async () => { await admin.end(); await closeSql(); });

describe("registering", () => {
  it("one form registers the organisation, with a number and an owner, and it appears only where it fits", async () => {
    await as("fleet");
    expect(await register({ name: "  Test   Garage " })).toEqual({ ok: "Test Garage registered." });
    const id = await option("service_records", "Test Garage");
    expect(id).toBeTruthy();
    expect(await option("fuel_entries", "Test Garage")).toBeUndefined();
    const [r] = await inT((tx) => tx`SELECT number, registered_by, owner_org_unit_id FROM registrations WHERE id = ${id!}`);
    expect(r).toMatchObject({ registered_by: U.fleet });
    expect(r.number && r.owner_org_unit_id).toBeTruthy();
  });
  it("does not register the same organisation twice, but one can have two roles", async () => {
    expect((await register({ name: "TEST GARAGE" }))?.error).toMatch(/already registered/);
    expect((await register({ name: "test garage", kind: "fuel_station" }))?.ok).toMatch(/also listed/);
    const [n] = await inT((tx) => tx`SELECT count(*)::int AS n FROM legal_entities WHERE lower(name) = 'test garage'`);
    expect(n.n).toBe(1);
  });
  it("refuses people without the permission", async () => {
    await as("priestSJ");
    expect((await register({ name: "Sneaky Garage" }))?.error).toBeTruthy();
    expect(await option("service_records", "Sneaky Garage")).toBeUndefined();
  });
});

describe("using", () => {
  it("a repair needs a registered garage; typed text and the wrong kind are refused", async () => {
    await as("fleet");
    expect((await service("Some Garage"))?.error).toMatch(/registered organisation/);
    expect((await service((await option("insurance_policies", (await inT((tx) => partyOptions(tx, "insurance_policies")))[0].name))!))?.error).toMatch(/registered organisation/);
    const id = (await option("service_records", "Test Garage"))!;
    expect((await service(id))?.ok).toBeTruthy();
    const [s] = await inT((tx) => tx`SELECT garage, party_id FROM service_records WHERE odometer = 900000`);
    expect(s).toEqual({ garage: "Test Garage", party_id: id });
    const [{ record_id }] = await inT((tx) => tx<{ record_id: string }[]>`SELECT record_id FROM registrations WHERE id = ${id}`);
    expect(await inT((tx) => linkCounts(tx, "legal_entity", record_id))).toContainEqual(expect.objectContaining({ table: "service_records", n: 1 }));
  });
  it("a welfare bill can pay back the person it is for, and nobody else", async () => {
    await as("welfare");
    const [p] = await inT((tx) => tx<{ id: string }[]>`SELECT person_id AS id FROM medical_cover LIMIT 1`);
    const bill = (payee: string) => requestExpense(undefined, form({ domain: "health", personId: p.id, category: "outpatient", paidBy: "diocese", description: "Payback test", payee, incurredOn: today, currency: "KES", amount: "500" }));
    const [other] = await inT((tx) => tx<{ id: string }[]>`SELECT id FROM registrations WHERE kind = 'person' AND record_id <> ${p.id} LIMIT 1`);
    expect((await bill(other.id))?.error).toMatch(/registered organisation/);
    expect((await bill("self"))?.error).toBeUndefined();
    const [e] = await inT((tx) => tx`SELECT r.record_id FROM welfare_expenses e JOIN registrations r ON r.id = e.party_id WHERE e.description = 'Payback test'`);
    expect(e.record_id).toBe(p.id);
  });
  it("the database itself refuses loose names, wrong kinds, other dioceses and changed links", async () => {
    const id = await vehicle();
    const add = (party: string | null) => inT((tx) => tx`
      INSERT INTO service_records (tenant_id, party_id, vehicle_id, org_unit_id, service_date, odometer, kind, garage, description, cost_minor, created_by)
      SELECT ${T}, ${party}, ${id}, org_unit_id, ${today}, 900001, 'repair', 'Loose name', 'Test work', 0, ${U.fleet} FROM service_records LIMIT 1`);
    await expect(add(null)).rejects.toThrow(/Choose a registered organisation/);
    await expect(add((await inT((tx) => partyOptions(tx, "insurance_policies")))[0].id)).rejects.toThrow(/not registered for this use/);
    const [foreign] = await admin`SELECT id FROM registrations WHERE tenant_id = ${T2} LIMIT 1`;
    await expect(add(foreign.id)).rejects.toThrow(/not registered for this use/);
    const others = await inT((tx) => partyOptions(tx, "service_records"));
    await expect(inT((tx) => tx`UPDATE service_records SET party_id = ${others.find((o) => o.name !== "Test Garage")!.id} WHERE odometer = 900000`)).rejects.toThrow(/already linked/);
    await expect(inT((tx) => tx`UPDATE service_records SET party_id = NULL WHERE odometer = 900000`)).rejects.toThrow(/already linked/);
  });
});

describe("vehicle dealer", () => {
  it("keeps an old typed dealer until one is chosen; a chosen dealer can be changed or cleared", async () => {
    await as("fleet");
    const id = await vehicle();
    await admin`ALTER TABLE vehicles DISABLE TRIGGER USER`;
    await admin`UPDATE vehicles SET supplier = 'Old Dealer', party_id = NULL WHERE id = ${id}`;
    await admin`ALTER TABLE vehicles ENABLE TRIGGER USER`;
    const now = async () => (await inT((tx) => tx`SELECT supplier, party_id FROM vehicles WHERE id = ${id}`))[0];
    const [v] = await inT((tx) => tx`SELECT make, model, usage_class, year_of_manufacture FROM vehicles WHERE id = ${id}`);
    const save = (supplier: string) => updateVehicle(id, undefined, form({ make: v.make, model: v.model, bodyType: "", colour: "", chassisNo: "", engineNo: "", engineCc: "", fuelType: "",
      seats: "", usageClass: v.usage_class, year: String(v.year_of_manufacture), purchaseDate: "", purchaseValue: "", supplier, legalOwnerId: "", financialEntityId: "", notes: "", status: "active", disposedOn: "" }));
    expect((await save(""))?.ok).toBeTruthy();
    expect(await now()).toEqual({ supplier: "Old Dealer", party_id: null });
    expect((await save("Typed Dealer"))?.error).toMatch(/registered organisation/);
    const [a, b] = await inT((tx) => partyOptions(tx, "vehicles"));
    for (const d of [a, b]) {
      expect((await save(d.id))?.ok).toBeTruthy();
      expect(await now()).toEqual({ supplier: d.name, party_id: d.id });
    }
    expect((await save(""))?.ok).toBeTruthy();
    expect(await now()).toEqual({ supplier: null, party_id: null });
  });
});

describe("older typed names", () => {
  it("the demo has none, a loose one is counted, and linking keeps the name that was typed", async () => {
    expect(await inT((tx) => typedNames(tx))).toEqual([]);
    await admin`INSERT INTO service_records (tenant_id, vehicle_id, org_unit_id, service_date, odometer, kind, garage, description, cost_minor, created_by)
      SELECT tenant_id, vehicle_id, org_unit_id, ${today}, 900002, 'repair', 'Old Typed Garage', 'Test work', 0, created_by FROM service_records WHERE odometer = 900000`;
    const count = async () => (await inT((tx) => registryHealth(tx))).find((h) => h.key === "typed_names")!.count;
    expect(await count()).toBe(1);
    const party = (await option("service_records", "Test Garage"))!;
    await as("fleetSJ");
    expect((await linkTypedName("service_records", "Old Typed Garage", undefined, form({ party })))?.error).toMatch(/diocesan role/);
    await as("dfa");
    expect((await linkTypedName("service_records", "Old Typed Garage", undefined, form({ party })))?.ok).toMatch(/1 record linked to Test Garage/);
    const [s] = await inT((tx) => tx`SELECT garage, party_id FROM service_records WHERE odometer = 900002`);
    expect(s).toEqual({ garage: "Old Typed Garage", party_id: party });
    expect(await count()).toBe(0);
  });
  it("only the link can be added to a finished record", async () => {
    await expect(inT((tx) => tx`UPDATE welfare_expenses SET payee = 'Changed' WHERE status = 'paid'`)).rejects.toThrow();
    await expect(inT((tx) => tx`UPDATE service_records SET cost_minor = 1 WHERE odometer = 900000`)).rejects.toThrow(/cannot be edited/);
  });
});
