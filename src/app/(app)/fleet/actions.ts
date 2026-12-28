"use server";

import { z } from "zod";
import { settingsAction as fleetAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { chosenParty } from "@/lib/registration-registers";
import { audit } from "@/lib/audit/log";
import { assertCan } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { normalisePlate } from "@/lib/fleet/catalog";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required.");
const optText = (max: number) => z.string().trim().max(max).transform((s) => s || null);
const money = (label: string) => (v: string) => {
  try { return parseMoneyToMinor(v); } catch { throw new UserError(`${label}: an amount must be a positive number with at most 2 decimals.`); }
};

const Details = z.object({
  make: z.string().trim().min(1, "A make is required.").max(60),
  model: z.string().trim().min(1, "A model is required.").max(60),
  bodyType: z.enum(["saloon","station_wagon","suv","double_cab","single_cab","van","minibus","bus","lorry","motorcycle","other"]).optional().or(z.literal("").transform(() => undefined)),
  colour: optText(30),
  chassisNo: z.string().trim().toUpperCase().max(30).transform((s) => s || null),
  engineNo: z.string().trim().toUpperCase().max(30).transform((s) => s || null),
  engineCc: z.string().trim().transform((s) => (s ? Number(s) : null)).refine((n) => n === null || (Number.isInteger(n) && n >= 49 && n <= 20000), "Engine capacity must be a whole number of cc."),
  fuelType: z.enum(["petrol","diesel","hybrid","electric","other"]).optional().or(z.literal("").transform(() => undefined)),
  seats: z.string().trim().transform((s) => (s ? Number(s) : null)).refine((n) => n === null || (Number.isInteger(n) && n >= 1 && n <= 90), "Seats must be between 1 and 90."),
  usageClass: z.enum(["private","commercial","psv"]),
  year: z.string().trim().transform(Number).refine((n) => Number.isInteger(n) && n >= 1950 && n <= new Date().getFullYear() + 1, "A year of manufacture is required."),
  purchaseDate: z.string().trim().transform((s) => s || null).refine((s) => s === null || /^\d{4}-\d{2}-\d{2}$/.test(s), "Check the purchase date."),
  purchaseValue: z.string().default(""),
  supplier: optText(120),
  legalOwnerId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
  financialEntityId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
  notes: optText(500),
});

const PATHS = ["/fleet", "/fleet/insurance"];

/** Who will hold the vehicle: a unit (and optionally a person), an institution, or nobody (unallocated, with a reason). */
const Holder = z.object({
  holderKind: z.enum(["unit", "institution", "association", "unallocated"]).default("unit"),
  orgUnitId: z.string().default(""),
  institutionId: z.string().default(""),
  associationId: z.string().default(""),
  personId: z.string().default(""),
  unallocatedReason: z.string().default(""),
});
type HolderInput = z.infer<typeof Holder>;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const REASONS = ["new_awaiting_allocation", "custodian_deceased", "custodian_transferred", "custodian_abroad", "returned_to_diocese", "other"];

/** Resolve the holder to the unit that answers for the vehicle (an institution's reporting unit; the Diocese if unallocated). */
async function resolveHolder(tx: Tx, h: HolderInput) {
  const personId = UUID_RE.test(h.personId) ? h.personId : null;
  if (h.holderKind === "unallocated") {
    if (!REASONS.includes(h.unallocatedReason)) throw new UserError("Say why the vehicle is unallocated.");
    if (personId) throw new UserError("An unallocated vehicle has no custodian person.");
    const [root] = await tx<{ id: string }[]>`SELECT tenant_root_unit(app_tenant_id()) AS id`;
    return { kind: "unallocated" as const, unitId: root.id, institutionId: null, associationId: null, personId: null, reason: h.unallocatedReason, label: "the diocesan pool (unallocated)" };
  }
  if (h.holderKind === "institution") {
    if (!UUID_RE.test(h.institutionId)) throw new UserError("Choose the institution.");
    const [i] = await tx<{ unit: string; name: string; status: string }[]>`SELECT reporting_org_unit_id AS unit, name, status FROM institutions WHERE id = ${h.institutionId}`;
    if (!i) throw new UserError("That institution is not registered.");
    if (i.status === "closed") throw new UserError(`${i.name} is closed.`);
    return { kind: "institution" as const, unitId: i.unit, institutionId: h.institutionId, associationId: null, personId, reason: null, label: i.name };
  }
  if (h.holderKind === "association") {
    if (!UUID_RE.test(h.associationId)) throw new UserError("Choose the association.");
    const [a] = await tx<{ unit: string; name: string; status: string }[]>`SELECT org_unit_id AS unit, name, status FROM associations WHERE id = ${h.associationId}`;
    if (!a) throw new UserError("That association is not registered.");
    if (a.status === "dissolved") throw new UserError(`${a.name} is dissolved.`);
    return { kind: "association" as const, unitId: a.unit, institutionId: null, associationId: h.associationId, personId, reason: null, label: a.name };
  }
  if (!UUID_RE.test(h.orgUnitId)) throw new UserError("Choose the unit that will hold the vehicle.");
  const [u] = await tx<{ name: string }[]>`SELECT name FROM org_units WHERE id = ${h.orgUnitId} AND status = 'active'`;
  if (!u) throw new UserError("Choose an active unit.");
  return { kind: "unit" as const, unitId: h.orgUnitId, institutionId: null, associationId: null, personId, reason: null, label: u.name };
}

async function openCustody(tx: Tx, vehicleId: string, h: Awaited<ReturnType<typeof resolveHolder>>, from: string, reason: string, by: string) {
  await tx`INSERT INTO vehicle_custodians (tenant_id, vehicle_id, org_unit_id, person_id, holder_kind, institution_id, association_id, unallocated_reason, valid_from, reason, created_by)
           VALUES (app_tenant_id(), ${vehicleId}, ${h.unitId}, ${h.personId}, ${h.kind}, ${h.institutionId}, ${h.associationId}, ${h.reason}, ${from}, ${reason}, ${by})`;
}

export async function registerVehicle(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Details.merge(Holder).extend({
    registrationNo: z.string().transform(normalisePlate).refine((s) => /^[A-Z0-9][A-Z0-9 ]{1,11}[A-Z0-9]$/.test(s), "A registration number such as KDA 123A is required."),
    custodySince: date,
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return fleetAction("fleet.vehicle.create", PATHS, async (ctx, tx) => {
    const h = await resolveHolder(tx, v);
    assertCan(ctx.principal, "fleet.vehicle.create", { orgUnitId: h.unitId });
    const value = money("Purchase value")(v.purchaseValue);
    if (v.purchaseDate && v.custodySince < v.purchaseDate) throw new UserError("Custody cannot start before the purchase date.");
    const [dup] = await tx`SELECT 1 FROM vehicles WHERE registration_no = ${v.registrationNo} OR (${v.chassisNo}::text IS NOT NULL AND chassis_no = ${v.chassisNo})`;
    if (dup) throw new UserError("A vehicle with that registration or chassis number is already registered.");
    const dealer = v.supplier ? await chosenParty(tx, "vehicles", v.supplier) : null;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO vehicles (tenant_id, party_id, registration_no, make, model, body_type, colour, chassis_no, engine_no, engine_cc, fuel_type,
                            seats, usage_class, year_of_manufacture, purchase_date, purchase_value_minor, supplier,
                            legal_owner_id, financial_entity_id, notes, created_by, updated_by)
      VALUES (app_tenant_id(), ${dealer?.id ?? null}, ${v.registrationNo}, ${v.make}, ${v.model}, ${v.bodyType ?? null}, ${v.colour}, ${v.chassisNo}, ${v.engineNo},
              ${v.engineCc}, ${v.fuelType ?? null}, ${v.seats}, ${v.usageClass}, ${v.year}, ${v.purchaseDate}, ${value?.toString() ?? null},
              ${dealer?.name ?? null}, ${v.legalOwnerId ?? null}, ${v.financialEntityId ?? null}, ${v.notes}, ${ctx.user.id}, ${ctx.user.id})
      RETURNING id`;
    await openCustody(tx, row.id, h, v.custodySince, h.kind === "unallocated" ? "Registered unallocated" : "Initial registration", ctx.user.id);
    if (value !== null && v.purchaseDate) {
      await tx`INSERT INTO vehicle_valuations (tenant_id, vehicle_id, valuation_date, value_minor, method, reference, created_by)
               VALUES (app_tenant_id(), ${row.id}, ${v.purchaseDate}, ${value.toString()}, 'purchase_price', 'Purchase price at registration', ${ctx.user.id})`;
    }
    await audit(tx, { action: "fleet.vehicle.register", entityType: "vehicles", entityId: row.id, actorUserId: ctx.user.id,
      details: { registration_no: v.registrationNo, holder: h.kind, custodian_unit: h.unitId, institution: h.institutionId, unallocated_reason: h.reason } });
    return `${v.registrationNo} registered.`;
  });
}

export async function updateVehicle(vehicleId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Details.extend({
    status: z.enum(["active","in_repair","grounded","stolen","written_off","disposed"]),
    disposedOn: z.string().trim().transform((s) => s || null),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  if ((v.status === "disposed") !== !!v.disposedOn) return { error: "A disposed vehicle needs a disposal date, and only a disposed one." };
  return fleetAction("fleet.vehicle.create", [...PATHS, `/fleet/vehicles/${vehicleId}`], async (ctx, tx) => {
    const value = money("Purchase value")(v.purchaseValue);
    const [before] = await tx<{ registration_no: string; status: string; typed_dealer: string | null }[]>`
      SELECT registration_no, status, CASE WHEN party_id IS NULL THEN supplier END AS typed_dealer FROM vehicles WHERE id = ${vehicleId} FOR UPDATE`;
    if (!before) throw new UserError("A vehicle with that id does not exist.");
    // A dealer typed before linking existed stays until a registered one is chosen.
    const dealer = v.supplier ? await chosenParty(tx, "vehicles", v.supplier) : null;
    await tx`UPDATE vehicles SET make = ${v.make}, model = ${v.model}, body_type = ${v.bodyType ?? null}, colour = ${v.colour},
               chassis_no = ${v.chassisNo}, engine_no = ${v.engineNo}, engine_cc = ${v.engineCc}, fuel_type = ${v.fuelType ?? null},
               seats = ${v.seats}, usage_class = ${v.usageClass}, year_of_manufacture = ${v.year}, purchase_date = ${v.purchaseDate},
               purchase_value_minor = ${value?.toString() ?? null}, supplier = ${dealer?.name ?? before.typed_dealer}, party_id = ${dealer?.id ?? null}, legal_owner_id = ${v.legalOwnerId ?? null},
               financial_entity_id = ${v.financialEntityId ?? null}, notes = ${v.notes}, status = ${v.status}, disposed_on = ${v.disposedOn},
               updated_at = now(), updated_by = ${ctx.user.id}
             WHERE id = ${vehicleId}`;
    await audit(tx, { action: "fleet.vehicle.update", entityType: "vehicles", entityId: vehicleId, actorUserId: ctx.user.id,
      details: { status_from: before.status, status_to: v.status } });
    return `${before.registration_no} updated.`;
  });
}

/**
 * Close the open custody row and open a new one: to a unit, an institution, or unallocated
 * (back to the diocesan pool, with the reason). History is never rewritten.
 */
export async function transferCustody(vehicleId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Holder.extend({
    validFrom: date,
    reason: z.string().trim().min(3, "A reason is required.").max(300),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return fleetAction("fleet.custody.create", [...PATHS, `/fleet/vehicles/${vehicleId}`], async (ctx, tx) => {
    const h = await resolveHolder(tx, v);
    assertCan(ctx.principal, "fleet.custody.create", { orgUnitId: h.unitId });
    const [open] = await tx<{ id: string; valid_from: string; org_unit_id: string; person_id: string | null; holder_kind: string;
      institution_id: string | null; unallocated_reason: string | null }[]>`
      SELECT id, valid_from::text, org_unit_id, person_id, holder_kind, institution_id, unallocated_reason
        FROM vehicle_custodians WHERE vehicle_id = ${vehicleId} AND valid_to IS NULL FOR UPDATE`;
    if (open) {
      if (v.validFrom <= open.valid_from) throw new UserError(`A transfer must take effect after ${open.valid_from}, when the current custody started.`);
      if (open.holder_kind === h.kind && open.org_unit_id === h.unitId && open.person_id === h.personId
          && open.institution_id === h.institutionId && open.unallocated_reason === h.reason) {
        throw new UserError("The vehicle is already held that way.");
      }
      await tx`UPDATE vehicle_custodians SET valid_to = ${v.validFrom} WHERE id = ${open.id}`;
    }
    if (h.kind === "unallocated") {
      // Trips already booked after the vehicle leaves its holder cannot go ahead.
      const [booked] = await tx<{ number: string }[]>`SELECT number FROM trips WHERE vehicle_id = ${vehicleId}
        AND status IN ('requested','approved','in_progress') AND depart_at >= ${v.validFrom}::date ORDER BY depart_at LIMIT 1`;
      if (booked) throw new UserError(`Trip ${booked.number} is still booked after that date. Cancel or complete it first.`);
    }
    await openCustody(tx, vehicleId, h, v.validFrom, v.reason, ctx.user.id);
    await audit(tx, { action: h.kind === "unallocated" ? "fleet.custody.unallocate" : "fleet.custody.transfer", entityType: "vehicles",
      entityId: vehicleId, actorUserId: ctx.user.id,
      details: { from_holder: open?.holder_kind ?? null, from_unit: open?.org_unit_id ?? null, from_institution: open?.institution_id ?? null,
        to_holder: h.kind, to_unit: h.unitId, to_institution: h.institutionId, to_person: h.personId, unallocated_reason: h.reason,
        valid_from: v.validFrom, reason: v.reason } });
    return h.kind === "unallocated" ? `Vehicle returned to the diocesan pool from ${v.validFrom}.` : `Custody moved to ${h.label} from ${v.validFrom}.`;
  });
}

export async function recordValuation(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."),
    valuationDate: date,
    value: z.string().min(1, "A value is required."),
    method: z.enum(["valuer_report","insurer_assessment","purchase_price","market_estimate"]),
    valuer: optText(120), reference: optText(120), notes: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  if (["valuer_report", "insurer_assessment"].includes(v.method) && !v.valuer) return { error: "A valuer's report or insurer's assessment must name the valuer." };
  return fleetAction("fleet.valuation.create", [...PATHS, `/fleet/vehicles/${v.vehicleId}`], async (ctx, tx) => {
    const value = money("Value")(v.value);
    if (value === null || value === 0n) throw new UserError("A valuation must be more than zero.");
    const [veh] = await tx<{ registration_no: string }[]>`SELECT registration_no FROM vehicles WHERE id = ${v.vehicleId}`;
    if (!veh) throw new UserError("A vehicle with that id does not exist.");
    if (v.valuationDate > new Date().toISOString().slice(0, 10)) throw new UserError("A valuation date cannot be in the future.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO vehicle_valuations (tenant_id, vehicle_id, valuation_date, value_minor, method, valuer, reference, notes, created_by)
      VALUES (app_tenant_id(), ${v.vehicleId}, ${v.valuationDate}, ${value.toString()}, ${v.method}, ${v.valuer}, ${v.reference}, ${v.notes}, ${ctx.user.id})
      RETURNING id`;
    await audit(tx, { action: "fleet.valuation.record", entityType: "vehicle_valuations", entityId: row.id, actorUserId: ctx.user.id,
      details: { vehicle_id: v.vehicleId, value_minor: value.toString(), valuation_date: v.valuationDate, method: v.method } });
    return `Valuation recorded for ${veh.registration_no}. Renewal premiums now use it.`;
  });
}

export async function linkTracker(vehicleId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const device = String(form.get("deviceId") ?? "").trim();
  if (device && !/^[A-Za-z0-9_.:\-]{3,64}$/.test(device)) return { error: "A device ID is 3 to 64 letters, digits or . _ : -" };
  return fleetAction("fleet.tracking.configure", [...PATHS, `/fleet/vehicles/${vehicleId}`], async (ctx, tx) => {
    const [veh] = await tx<{ registration_no: string; tracker_device_id: string | null }[]>`
      SELECT registration_no, tracker_device_id FROM vehicles WHERE id = ${vehicleId} FOR UPDATE`;
    if (!veh) throw new UserError("A vehicle with that id does not exist.");
    await linkDevice(tx, vehicleId, device || null);
    await audit(tx, { action: device ? "fleet.tracking.link" : "fleet.tracking.unlink", entityType: "vehicles", entityId: vehicleId,
      actorUserId: ctx.user.id, details: { from: veh.tracker_device_id, to: device || null } });
    return device ? `Tracker ${device} linked to ${veh.registration_no}.` : `Tracker unlinked from ${veh.registration_no}.`;
  });
}

async function linkDevice(tx: Tx, vehicleId: string, device: string | null) {
  try {
    await tx`UPDATE vehicles SET tracker_device_id = ${device}, updated_at = now() WHERE id = ${vehicleId}`;
  } catch (e) {
    if (/duplicate key/.test(String(e))) throw new UserError("That device is already linked to another vehicle.");
    throw e;
  }
}
