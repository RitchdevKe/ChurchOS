"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan, can } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { nextDocumentNumber } from "@/lib/accounting/numbering";
import { custodianOn } from "@/lib/fleet/ops-queries";
import { todayIn } from "@/lib/fleet/queries";
import {
  COMPLIANCE_KINDS, LICENCE_CLASSES, PAYMENT_METHODS, REQUIRED_COMPLIANCE, SERVICE_KINDS, addMonths, classesFor, dateIn,
  licenceCovers, localToIso,
} from "@/lib/fleet/ops";
import { UNALLOCATED_REASONS } from "@/lib/fleet/catalog";
import type { AppContext } from "@/lib/auth/session";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required.");
const optText = (max: number) => z.string().trim().max(max).default("").transform((s) => s || null);
const optUuid = z.string().uuid().optional().or(z.literal("").transform(() => undefined));
const intStr = (label: string, min = 0, max = 3_000_000) => z.string().trim().transform((s) => Number(s.replace(/[, ]/g, "")))
  .refine((n) => Number.isInteger(n) && n >= min && n <= max, `${label} must be a whole number.`);
const first = (r: { success: boolean; error?: { issues: { message: string }[] } }) => (!r.success ? { error: r.error?.issues[0]?.message ?? "Check the form." } : null);

const LOGISTICS = ["/fleet/logistics", "/fleet"];
const UPKEEP = ["/fleet/upkeep", "/fleet"];

/** Database rules phrased for people. The transaction is rolled back either way. */
function translate(e: unknown): unknown {
  const msg = e instanceof Error ? e.message : String(e);
  if (/^Odometer \d+/.test(msg)) return new UserError(`${msg}. Check the reading, or record the missing one first.`);
  if (/no valid licence/.test(msg)) return new UserError("The driver has no valid licence for the whole trip, or is not active.");
  if (/trips_vehicle_overlap/.test(msg)) return new UserError("The vehicle is already booked for part of that time.");
  if (/trips_driver_overlap/.test(msg)) return new UserError("The driver is already booked for part of that time.");
  if (/leased out then/.test(msg)) return new UserError(`${msg}. Choose other dates or another vehicle.`);
  if (/trips_maker_checker/.test(msg)) return new UserError("You requested this trip, so another person must approve it.");
  return e;
}
function run(permission: string, paths: string[], fn: (ctx: AppContext, tx: Tx) => Promise<string>): Promise<ActionResult> {
  return settingsAction(permission, paths, async (ctx, tx) => {
    try { return await fn(ctx, tx); } catch (e) { throw translate(e); }
  });
}
const money = (label: string, v: string, allowZero = false) => {
  let m: bigint | null;
  try { m = parseMoneyToMinor(v); } catch { throw new UserError(`${label} must be an amount with at most 2 decimals.`); }
  if (m === null || (!allowZero && m === 0n)) throw new UserError(`${label} is required.`);
  return m;
};

type Veh = { id: string; registration_no: string; body_type: string | null; seats: number | null; usage_class: string; status: string;
  tank_litres: string | null; service_interval_km: number | null; service_interval_months: number | null };
async function vehicle(tx: Tx, id: string) {
  const [v] = await tx<Veh[]>`SELECT id, registration_no, body_type, seats, usage_class, status, tank_litres::text, service_interval_km,
    service_interval_months FROM vehicles WHERE id = ${id}`;
  if (!v) throw new UserError("That vehicle does not exist.");
  return v;
}
async function holder(tx: Tx, vehicleId: string, onDate: string) {
  const c = await custodianOn(tx, vehicleId, onDate);
  if (!c) throw new UserError(`Nobody held the vehicle on ${onDate}, so it cannot be used then.`);
  return c;
}
const notFuture = (ctx: AppContext, at: string, label: string) => {
  if (new Date(at).getTime() > Date.now() + 5 * 60_000) throw new UserError(`${label} cannot be in the future.`);
};

// ---------------------------------------------------------------------------
// Trips
// ---------------------------------------------------------------------------
async function tripEvent(tx: Tx, tripId: string, from: string | null, to: string, actor: string, note: string | null = null) {
  await tx`INSERT INTO trip_events (tenant_id, trip_id, from_status, to_status, note, actor_user_id) VALUES (app_tenant_id(), ${tripId}, ${from}, ${to}, ${note}, ${actor})`;
}
type TripCore = { id: string; number: string; status: string; vehicle_id: string; driver_id: string | null; org_unit_id: string;
  depart_at: Date; return_at: Date; requested_by: string; start_odometer: number | null; started_at: Date | null };
async function lockTrip(tx: Tx, id: string) {
  const [t] = await tx<TripCore[]>`SELECT id, number, status, vehicle_id, driver_id, org_unit_id, depart_at, return_at, requested_by,
    start_odometer, started_at FROM trips WHERE id = ${id} FOR UPDATE`;
  if (!t) throw new UserError("That trip does not exist.");
  return t;
}

/** The driver may drive this vehicle: active, in your view, and licensed for its class. */
async function checkDriver(tx: Tx, ctx: AppContext, driverId: string, v: Veh) {
  const [d] = await tx<{ id: string; org_unit_id: string; status: string; name: string; classes: string[] | null }[]>`
    SELECT d.id, d.org_unit_id, d.status, p.full_name AS name,
           (SELECT l.classes FROM driver_licences l WHERE l.driver_id = d.id AND l.voided_at IS NULL ORDER BY l.expires_on DESC LIMIT 1) AS classes
      FROM drivers d JOIN persons p ON p.id = d.person_id WHERE d.id = ${driverId}`;
  if (!d) throw new UserError("That driver does not exist.");
  if (!can(ctx.principal, "fleet.driver.view", { orgUnitId: d.org_unit_id }) && !can(ctx.principal, "fleet.trip.approve", { orgUnitId: d.org_unit_id }))
    throw new UserError("That driver is managed by another unit.");
  if (d.status !== "active") throw new UserError(`${d.name} is not an active driver.`);
  if (!d.classes || !licenceCovers(d.classes, v.body_type, v.seats))
    throw new UserError(`${d.name}'s licence does not cover ${v.registration_no} (needs class ${classesFor(v.body_type, v.seats).join(" or ")}).`);
}

export async function requestTrip(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."), driverId: optUuid,
    departAt: z.string().min(1, "A departure time is required."), returnAt: z.string().min(1, "A return time is required."),
    purpose: z.string().trim().min(3, "Say what the trip is for.").max(300), destination: z.string().trim().min(2, "A destination is required.").max(200),
    passengers: intStr("Passengers", 0, 90),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.trip.create", LOGISTICS, async (ctx, tx) => {
    const tz = ctx.tenant.timezone;
    const depart = localToIso(v.departAt, tz), ret = localToIso(v.returnAt, tz);
    if (!depart || !ret) throw new UserError("Check the departure and return times.");
    if (ret <= depart) throw new UserError("The return must be after the departure.");
    if (new Date(depart).getTime() < Date.now() - 3600_000) throw new UserError("A trip request must be for a future departure.");
    const veh = await vehicle(tx, v.vehicleId);
    if (veh.status !== "active") throw new UserError(`${veh.registration_no} is not in use (${veh.status.replace("_", " ")}).`);
    if (veh.seats && v.passengers > veh.seats - 1) throw new UserError(`${veh.registration_no} seats ${veh.seats - 1} passengers besides the driver.`);
    const unit = await holder(tx, v.vehicleId, dateIn(depart, tz));
    if (unit.holder_kind === "unallocated") {
      throw new UserError(`${veh.registration_no} is unallocated then (${UNALLOCATED_REASONS[unit.unallocated_reason ?? "other"].toLowerCase()}). The Diocese must allocate it before trips can be booked.`);
    }
    assertCan(ctx.principal, "fleet.trip.create", { orgUnitId: unit.org_unit_id });
    if (v.driverId) await checkDriver(tx, ctx, v.driverId, veh);
    const [clash] = await tx<{ number: string }[]>`SELECT number FROM trips WHERE vehicle_id = ${v.vehicleId} AND status IN ('approved','in_progress')
      AND tstzrange(depart_at, return_at) && tstzrange(${depart}::timestamptz, ${ret}::timestamptz)`;
    if (clash) throw new UserError(`${veh.registration_no} is already booked then (trip ${clash.number}).`);
    const number = await nextDocumentNumber(tx, "trip", "TRP", dateIn(depart, tz), unit.code);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO trips (tenant_id, number, vehicle_id, driver_id, org_unit_id, purpose, destination, passengers, depart_at, return_at, requested_by)
      VALUES (app_tenant_id(), ${number}, ${v.vehicleId}, ${v.driverId ?? null}, ${unit.org_unit_id}, ${v.purpose}, ${v.destination}, ${v.passengers},
              ${depart}, ${ret}, ${ctx.user.id}) RETURNING id`;
    await tripEvent(tx, row.id, null, "requested", ctx.user.id);
    await audit(tx, { action: "fleet.trip.request", entityType: "trips", entityId: row.id, actorUserId: ctx.user.id,
      details: { number, vehicle_id: v.vehicleId, depart_at: depart, return_at: ret } });
    return `Trip ${number} requested. Another authorised person approves it.`;
  });
}

export async function approveTrip(tripId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const driverId = String(form.get("driverId") ?? "") || null;
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  return run("fleet.trip.approve", [...LOGISTICS, `/fleet/trips/${tripId}`], async (ctx, tx) => {
    const t = await lockTrip(tx, tripId);
    if (t.status !== "requested") throw new UserError("Only a trip awaiting approval can be approved.");
    assertCan(ctx.principal, "fleet.trip.approve", { orgUnitId: t.org_unit_id });
    if (t.requested_by === ctx.user.id) throw new UserError("You requested this trip, so another person must approve it.");
    const veh = await vehicle(tx, t.vehicle_id);
    if (veh.status !== "active") throw new UserError(`${veh.registration_no} is not in use (${veh.status.replace("_", " ")}).`);
    const driver = driverId ?? t.driver_id;
    if (!driver) throw new UserError("Assign a driver before approving.");
    await checkDriver(tx, ctx, driver, veh);
    const tz = ctx.tenant.timezone;
    const from = dateIn(t.depart_at, tz), to = dateIn(t.return_at, tz);
    const [cover] = await tx`SELECT 1 FROM insurance_policies WHERE vehicle_id = ${t.vehicle_id} AND status = 'in_force'
      AND start_date <= ${from}::date AND end_date >= ${to}::date`;
    if (!cover) throw new UserError(`${veh.registration_no} has no insurance in force for the whole trip. Renew the cover first.`);
    for (const kind of REQUIRED_COMPLIANCE[veh.usage_class] ?? []) {
      const [ok] = await tx`SELECT 1 FROM vehicle_compliance WHERE vehicle_id = ${t.vehicle_id} AND kind = ${kind} AND voided_at IS NULL
        AND issued_on <= ${from}::date AND expires_on >= ${to}::date`;
      if (!ok) throw new UserError(`${veh.registration_no} needs a valid ${COMPLIANCE_KINDS[kind]} for the whole trip.`);
    }
    await tx`UPDATE trips SET status = 'approved', driver_id = ${driver}, decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note}
              WHERE id = ${tripId}`;
    await tripEvent(tx, tripId, "requested", "approved", ctx.user.id, note);
    await audit(tx, { action: "fleet.trip.approve", entityType: "trips", entityId: tripId, actorUserId: ctx.user.id, details: { number: t.number, driver_id: driver } });
    return `Trip ${t.number} approved.`;
  });
}

export async function rejectTrip(tripId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 3) return { error: "Say why the trip is rejected." };
  return run("fleet.trip.approve", [...LOGISTICS, `/fleet/trips/${tripId}`], async (ctx, tx) => {
    const t = await lockTrip(tx, tripId);
    if (t.status !== "requested") throw new UserError("Only a trip awaiting approval can be rejected.");
    assertCan(ctx.principal, "fleet.trip.approve", { orgUnitId: t.org_unit_id });
    if (t.requested_by === ctx.user.id) throw new UserError("You requested this trip; cancel it instead.");
    await tx`UPDATE trips SET status = 'rejected', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note.slice(0, 300)} WHERE id = ${tripId}`;
    await tripEvent(tx, tripId, "requested", "rejected", ctx.user.id, note.slice(0, 300));
    await audit(tx, { action: "fleet.trip.reject", entityType: "trips", entityId: tripId, actorUserId: ctx.user.id, details: { number: t.number, note } });
    return `Trip ${t.number} rejected.`;
  });
}

export async function cancelTrip(tripId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 3) return { error: "Say why the trip is cancelled." };
  return run("fleet.trip.create", [...LOGISTICS, `/fleet/trips/${tripId}`], async (ctx, tx) => {
    const t = await lockTrip(tx, tripId);
    if (!["requested", "approved"].includes(t.status)) throw new UserError("Only a trip that has not started can be cancelled.");
    if (t.requested_by !== ctx.user.id && !can(ctx.principal, "fleet.trip.approve", { orgUnitId: t.org_unit_id }))
      throw new UserError("Only the requester or an approver can cancel this trip.");
    await tx`UPDATE trips SET status = 'cancelled', cancelled_by = ${ctx.user.id}, cancelled_at = now() WHERE id = ${tripId}`;
    await tripEvent(tx, tripId, t.status, "cancelled", ctx.user.id, note.slice(0, 300));
    await audit(tx, { action: "fleet.trip.cancel", entityType: "trips", entityId: tripId, actorUserId: ctx.user.id, details: { number: t.number, note } });
    return `Trip ${t.number} cancelled.`;
  });
}

export async function startTrip(tripId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ startedAt: z.string().min(1, "A start time is required."), startOdometer: intStr("The odometer reading") })
    .safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.trip.post", [...LOGISTICS, `/fleet/trips/${tripId}`], async (ctx, tx) => {
    const t = await lockTrip(tx, tripId);
    if (t.status !== "approved") throw new UserError("Only an approved trip can start.");
    assertCan(ctx.principal, "fleet.trip.post", { orgUnitId: t.org_unit_id });
    const at = localToIso(v.startedAt, ctx.tenant.timezone);
    if (!at) throw new UserError("Check the start time.");
    notFuture(ctx, at, "The start time");
    if (new Date(at).getTime() < new Date(t.depart_at).getTime() - 24 * 3600_000) throw new UserError("The trip cannot start a day or more before its booked departure.");
    await tx`UPDATE trips SET status = 'in_progress', started_at = ${at}, start_odometer = ${v.startOdometer} WHERE id = ${tripId}`;
    await tripEvent(tx, tripId, "approved", "in_progress", ctx.user.id, `Odometer ${v.startOdometer.toLocaleString("en-KE")} km`);
    await audit(tx, { action: "fleet.trip.start", entityType: "trips", entityId: tripId, actorUserId: ctx.user.id,
      details: { number: t.number, start_odometer: v.startOdometer, started_at: at } });
    return `Trip ${t.number} started.`;
  });
}

export async function completeTrip(tripId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ endedAt: z.string().min(1, "An arrival time is required."), endOdometer: intStr("The odometer reading"), note: optText(500) })
    .safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.trip.post", [...LOGISTICS, `/fleet/trips/${tripId}`], async (ctx, tx) => {
    const t = await lockTrip(tx, tripId);
    if (t.status !== "in_progress") throw new UserError("Only a trip on the road can be completed.");
    assertCan(ctx.principal, "fleet.trip.post", { orgUnitId: t.org_unit_id });
    const at = localToIso(v.endedAt, ctx.tenant.timezone);
    if (!at) throw new UserError("Check the arrival time.");
    notFuture(ctx, at, "The arrival time");
    if (t.started_at && at < new Date(t.started_at).toISOString()) throw new UserError("The trip cannot end before it started.");
    if (t.start_odometer != null && v.endOdometer < t.start_odometer)
      throw new UserError(`The closing reading cannot be below the opening ${t.start_odometer.toLocaleString("en-KE")} km.`);
    await tx`UPDATE trips SET status = 'completed', ended_at = ${at}, end_odometer = ${v.endOdometer}, completion_note = ${v.note} WHERE id = ${tripId}`;
    const km = v.endOdometer - (t.start_odometer ?? v.endOdometer);
    await tripEvent(tx, tripId, "in_progress", "completed", ctx.user.id, `Odometer ${v.endOdometer.toLocaleString("en-KE")} km (${km.toLocaleString("en-KE")} km)${v.note ? `: ${v.note}` : ""}`);
    await audit(tx, { action: "fleet.trip.complete", entityType: "trips", entityId: tripId, actorUserId: ctx.user.id,
      details: { number: t.number, end_odometer: v.endOdometer, distance_km: km } });
    return `Trip ${t.number} completed: ${km.toLocaleString("en-KE")} km.`;
  });
}

// ---------------------------------------------------------------------------
// Drivers and licences
// ---------------------------------------------------------------------------
const Licence = z.object({
  licenceNo: z.string().trim().toUpperCase().regex(/^[A-Z0-9/ -]{4,20}$/, "A licence number is 4 to 20 letters or digits."),
  issuedOn: date, expiresOn: date, verifiedRef: optText(80),
});
const classesOf = (form: FormData) => form.getAll("classes").map(String).filter((c) => c in LICENCE_CLASSES);

export async function registerDriver(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Licence.extend({
    personId: z.string().uuid("Choose the person (they must be registered first)."), orgUnitId: z.string().uuid("Choose the driver's unit."),
    phone: z.string().trim().default("").refine((s) => !s || /^\+?[0-9 ]{9,16}$/.test(s), "Check the phone number.").transform((s) => s || null),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  const classes = classesOf(form);
  if (!classes.length) return { error: "Tick at least one licence class." };
  if (v.expiresOn <= v.issuedOn) return { error: "The licence must expire after it was issued." };
  return run("fleet.driver.create", LOGISTICS, async (ctx, tx) => {
    assertCan(ctx.principal, "fleet.driver.create", { orgUnitId: v.orgUnitId });
    const [person] = await tx<{ name: string }[]>`SELECT full_name AS name FROM persons WHERE id = ${v.personId} AND status = 'active'`;
    if (!person) throw new UserError("That person is not registered or not active.");
    const [dup] = await tx`SELECT 1 FROM drivers WHERE person_id = ${v.personId}`;
    if (dup) throw new UserError(`${person.name} is already registered as a driver.`);
    const [d] = await tx<{ id: string }[]>`INSERT INTO drivers (tenant_id, person_id, org_unit_id, phone, created_by, updated_by)
      VALUES (app_tenant_id(), ${v.personId}, ${v.orgUnitId}, ${v.phone}, ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
    await tx`INSERT INTO driver_licences (tenant_id, driver_id, licence_no, classes, issued_on, expires_on, verified_ref, created_by)
             VALUES (app_tenant_id(), ${d.id}, ${v.licenceNo}, ${classes}, ${v.issuedOn}, ${v.expiresOn}, ${v.verifiedRef}, ${ctx.user.id})`;
    await audit(tx, { action: "fleet.driver.register", entityType: "drivers", entityId: d.id, actorUserId: ctx.user.id,
      details: { person_id: v.personId, unit: v.orgUnitId, classes, expires_on: v.expiresOn } });
    return `${person.name} registered as a driver.`;
  });
}

async function driverUnit(tx: Tx, driverId: string) {
  const [d] = await tx<{ org_unit_id: string; name: string }[]>`
    SELECT d.org_unit_id, p.full_name AS name FROM drivers d JOIN persons p ON p.id = d.person_id WHERE d.id = ${driverId} FOR UPDATE OF d`;
  if (!d) throw new UserError("That driver does not exist.");
  return d;
}

export async function addLicence(driverId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Licence.safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  const classes = classesOf(form);
  if (!classes.length) return { error: "Tick at least one licence class." };
  if (v.expiresOn <= v.issuedOn) return { error: "The licence must expire after it was issued." };
  return run("fleet.driver.create", LOGISTICS, async (ctx, tx) => {
    const d = await driverUnit(tx, driverId);
    assertCan(ctx.principal, "fleet.driver.create", { orgUnitId: d.org_unit_id });
    await tx`INSERT INTO driver_licences (tenant_id, driver_id, licence_no, classes, issued_on, expires_on, verified_ref, created_by)
             VALUES (app_tenant_id(), ${driverId}, ${v.licenceNo}, ${classes}, ${v.issuedOn}, ${v.expiresOn}, ${v.verifiedRef}, ${ctx.user.id})`;
    await audit(tx, { action: "fleet.driver.licence", entityType: "drivers", entityId: driverId, actorUserId: ctx.user.id,
      details: { licence_no: v.licenceNo, classes, expires_on: v.expiresOn } });
    return `Licence recorded for ${d.name}.`;
  });
}

export async function setDriverStatus(driverId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ status: z.enum(["active", "suspended", "left"]), note: optText(300) }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  if (v.status !== "active" && !v.note) return { error: "Give a reason for suspending a driver or marking them as left." };
  return run("fleet.driver.create", LOGISTICS, async (ctx, tx) => {
    const d = await driverUnit(tx, driverId);
    assertCan(ctx.principal, "fleet.driver.create", { orgUnitId: d.org_unit_id });
    if (v.status !== "active") {
      const [booked] = await tx<{ number: string }[]>`SELECT number FROM trips WHERE driver_id = ${driverId} AND status IN ('approved','in_progress') LIMIT 1`;
      if (booked) throw new UserError(`${d.name} is booked on trip ${booked.number}. Reassign or cancel it first.`);
    }
    await tx`UPDATE drivers SET status = ${v.status}, status_note = ${v.status === "active" ? null : v.note}, updated_at = now(), updated_by = ${ctx.user.id}
              WHERE id = ${driverId}`;
    await audit(tx, { action: "fleet.driver.status", entityType: "drivers", entityId: driverId, actorUserId: ctx.user.id, details: { status: v.status, note: v.note } });
    return `${d.name}: ${v.status === "active" ? "active" : v.status}.`;
  });
}

// ---------------------------------------------------------------------------
// Fuel, servicing, inspection
// ---------------------------------------------------------------------------
export async function recordFuel(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."), filledAt: z.string().min(1, "When was it filled?"),
    litres: z.string().trim().transform(Number).refine((n) => n > 0 && n <= 1000 && Math.round(n * 100) === n * 100, "Litres must be a number with at most 2 decimals."),
    amount: z.string().min(1, "The amount paid is required."), odometer: intStr("The odometer reading"),
    fullTank: z.string().optional(), station: z.string().trim().min(2, "The station is required.").max(120), receiptRef: optText(60),
    paymentMethod: z.enum(Object.keys(PAYMENT_METHODS) as [string, ...string[]]), tripId: optUuid, driverId: optUuid, notes: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.fuel.create", UPKEEP, async (ctx, tx) => {
    const tz = ctx.tenant.timezone;
    const at = localToIso(v.filledAt, tz);
    if (!at) throw new UserError("Check when it was filled.");
    notFuture(ctx, at, "The fill time");
    const veh = await vehicle(tx, v.vehicleId);
    const unit = await holder(tx, v.vehicleId, dateIn(at, tz));
    assertCan(ctx.principal, "fleet.fuel.create", { orgUnitId: unit.org_unit_id });
    const amount = money("The amount paid", v.amount);
    const perLitre = Number(amount) / 100 / v.litres;
    if (perLitre < 50 || perLitre > 500) throw new UserError(`That is KES ${perLitre.toFixed(2)} a litre. Check the litres and the amount.`);
    if (veh.tank_litres && v.litres > Number(veh.tank_litres) * 1.05)
      throw new UserError(`${veh.registration_no}'s tank holds ${veh.tank_litres} litres; ${v.litres} litres cannot fit.`);
    if (v.tripId) {
      const [t] = await tx`SELECT 1 FROM trips WHERE id = ${v.tripId} AND vehicle_id = ${v.vehicleId}`;
      if (!t) throw new UserError("That trip is not for this vehicle.");
    }
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO fuel_entries (tenant_id, vehicle_id, org_unit_id, filled_at, litres, amount_minor, odometer, full_tank, station, receipt_ref,
                                payment_method, trip_id, driver_id, notes, created_by)
      VALUES (app_tenant_id(), ${v.vehicleId}, ${unit.org_unit_id}, ${at}, ${v.litres}, ${amount.toString()}, ${v.odometer}, ${v.fullTank === "on"},
              ${v.station}, ${v.receiptRef}, ${v.paymentMethod}, ${v.tripId ?? null}, ${v.driverId ?? null}, ${v.notes}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "fleet.fuel.record", entityType: "fuel_entries", entityId: row.id, actorUserId: ctx.user.id,
      details: { vehicle_id: v.vehicleId, litres: v.litres, amount_minor: amount.toString(), odometer: v.odometer } });
    return `Fuel recorded for ${veh.registration_no}: ${v.litres} L at KES ${perLitre.toFixed(2)} a litre.`;
  });
}

const VOIDABLE = {
  fuel: { table: "fuel_entries", permission: "fleet.fuel.create", label: "Fuel entry" },
  service: { table: "service_records", permission: "fleet.service.create", label: "Service record" },
  compliance: { table: "vehicle_compliance", permission: "fleet.compliance.create", label: "Document" },
  licence: { table: "driver_licences", permission: "fleet.driver.create", label: "Licence" },
} as const;

/** Void a wrong record: it stays visible, struck through, with the reason. Never deleted. */
export async function voidRecord(kind: keyof typeof VOIDABLE, id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 3) return { error: "Give a reason for voiding it." };
  const k = VOIDABLE[kind];
  if (!k) return { error: "Unknown record." };
  return run(k.permission, [...UPKEEP, ...LOGISTICS], async (ctx, tx) => {
    // Scope: the unit the record belongs to (fuel, service), the vehicle's current custodian (documents), or the driver's unit (licences).
    const [row] = kind === "fuel" || kind === "service"
      ? await tx<{ unit: string | null; voided: boolean }[]>`SELECT org_unit_id AS unit, voided_at IS NOT NULL AS voided FROM ${tx(k.table)} WHERE id = ${id} FOR UPDATE`
      : kind === "compliance"
        ? await tx<{ unit: string | null; voided: boolean }[]>`SELECT (SELECT org_unit_id FROM vehicle_custodians vc WHERE vc.vehicle_id = c.vehicle_id AND vc.valid_to IS NULL) AS unit,
            c.voided_at IS NOT NULL AS voided FROM vehicle_compliance c WHERE c.id = ${id} FOR UPDATE OF c`
        : await tx<{ unit: string | null; voided: boolean }[]>`SELECT d.org_unit_id AS unit, l.voided_at IS NOT NULL AS voided
            FROM driver_licences l JOIN drivers d ON d.id = l.driver_id WHERE l.id = ${id} FOR UPDATE OF l`;
    if (!row) throw new UserError(`That ${k.label.toLowerCase()} does not exist.`);
    if (row.voided) throw new UserError(`That ${k.label.toLowerCase()} is already void.`);
    if (!row.unit) throw new UserError("The vehicle has no current custodian.");
    assertCan(ctx.principal, k.permission, { orgUnitId: row.unit });
    await tx`UPDATE ${tx(k.table)} SET voided_at = now(), voided_by = ${ctx.user.id}, void_reason = ${reason.slice(0, 300)} WHERE id = ${id}`;
    await audit(tx, { action: `fleet.${kind}.void`, entityType: k.table, entityId: id, actorUserId: ctx.user.id, details: { reason } });
    return `${k.label} voided. It stays on record with your reason.`;
  });
}

export async function recordService(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."), serviceDate: date, odometer: intStr("The odometer reading"),
    kind: z.enum(Object.keys(SERVICE_KINDS) as [string, ...string[]]), garage: z.string().trim().min(2, "The garage is required.").max(120),
    description: z.string().trim().min(3, "Describe the work done.").max(1000), cost: z.string().default(""), invoiceRef: optText(60),
    nextDueDate: z.string().trim().default("").transform((s) => s || null), nextDueKm: z.string().trim().default("").transform((s) => (s ? Number(s.replace(/[, ]/g, "")) : null)),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.service.create", UPKEEP, async (ctx, tx) => {
    if (v.serviceDate > todayIn(ctx.tenant.timezone)) throw new UserError("A service date cannot be in the future.");
    const veh = await vehicle(tx, v.vehicleId);
    const unit = await holder(tx, v.vehicleId, v.serviceDate);
    assertCan(ctx.principal, "fleet.service.create", { orgUnitId: unit.org_unit_id });
    const cost = money("The cost", v.cost || "0", true);
    if (v.nextDueKm != null && (!Number.isInteger(v.nextDueKm) || v.nextDueKm <= v.odometer)) throw new UserError("The next service reading must be above today's.");
    if (v.nextDueDate && v.nextDueDate <= v.serviceDate) throw new UserError("The next service date must be after this one.");
    // A routine service without a written next-due falls back to the vehicle's schedule, so the target is kept with the record.
    const routine = v.kind === "routine_service";
    const dueKm = v.nextDueKm ?? (routine && veh.service_interval_km ? v.odometer + veh.service_interval_km : null);
    const dueDate = v.nextDueDate ?? (routine && veh.service_interval_months ? addMonths(v.serviceDate, veh.service_interval_months) : null);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO service_records (tenant_id, vehicle_id, org_unit_id, service_date, odometer, kind, garage, description, cost_minor, invoice_ref,
                                   next_due_date, next_due_km, created_by)
      VALUES (app_tenant_id(), ${v.vehicleId}, ${unit.org_unit_id}, ${v.serviceDate}, ${v.odometer}, ${v.kind}, ${v.garage}, ${v.description},
              ${cost.toString()}, ${v.invoiceRef}, ${dueDate}, ${dueKm}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "fleet.service.record", entityType: "service_records", entityId: row.id, actorUserId: ctx.user.id,
      details: { vehicle_id: v.vehicleId, kind: v.kind, odometer: v.odometer, cost_minor: cost.toString() } });
    return `${SERVICE_KINDS[v.kind]} recorded for ${veh.registration_no}.`;
  });
}

export async function setSchedule(vehicleId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const num = (k: string) => { const s = String(form.get(k) ?? "").trim().replace(/[, ]/g, ""); return s ? Number(s) : null; };
  const km = num("intervalKm"), months = num("intervalMonths"), tank = num("tankLitres");
  if (km != null && (!Number.isInteger(km) || km < 500 || km > 100000)) return { error: "The service interval must be 500 to 100,000 km." };
  if (months != null && (!Number.isInteger(months) || months < 1 || months > 36)) return { error: "The service interval must be 1 to 36 months." };
  if (tank != null && (!(tank >= 1) || tank > 2000)) return { error: "Check the tank size." };
  return run("fleet.service.create", [...UPKEEP, `/fleet/vehicles/${vehicleId}`], async (ctx, tx) => {
    const veh = await vehicle(tx, vehicleId);
    const unit = await holder(tx, vehicleId, todayIn(ctx.tenant.timezone));
    assertCan(ctx.principal, "fleet.service.create", { orgUnitId: unit.org_unit_id });
    await tx`UPDATE vehicles SET service_interval_km = ${km}, service_interval_months = ${months}, tank_litres = ${tank}, updated_at = now(), updated_by = ${ctx.user.id}
              WHERE id = ${vehicleId}`;
    await audit(tx, { action: "fleet.service.schedule", entityType: "vehicles", entityId: vehicleId, actorUserId: ctx.user.id,
      details: { from: { km: veh.service_interval_km, months: veh.service_interval_months, tank: veh.tank_litres }, to: { km, months, tank } } });
    return `Schedule saved for ${veh.registration_no}.`;
  });
}

export async function recordCompliance(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."), kind: z.enum(Object.keys(COMPLIANCE_KINDS) as [string, ...string[]]),
    reference: z.string().trim().min(2, "The certificate or permit number is required.").max(80), issuer: optText(120),
    issuedOn: date, expiresOn: date, notes: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  if (v.expiresOn <= v.issuedOn) return { error: "It must expire after it was issued." };
  return run("fleet.compliance.create", UPKEEP, async (ctx, tx) => {
    if (v.issuedOn > todayIn(ctx.tenant.timezone)) throw new UserError("The issue date cannot be in the future.");
    const veh = await vehicle(tx, v.vehicleId);
    const unit = await holder(tx, v.vehicleId, todayIn(ctx.tenant.timezone));
    assertCan(ctx.principal, "fleet.compliance.create", { orgUnitId: unit.org_unit_id });
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO vehicle_compliance (tenant_id, vehicle_id, kind, reference, issuer, issued_on, expires_on, notes, created_by)
      VALUES (app_tenant_id(), ${v.vehicleId}, ${v.kind}, ${v.reference}, ${v.issuer}, ${v.issuedOn}, ${v.expiresOn}, ${v.notes}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "fleet.compliance.record", entityType: "vehicle_compliance", entityId: row.id, actorUserId: ctx.user.id,
      details: { vehicle_id: v.vehicleId, kind: v.kind, reference: v.reference, expires_on: v.expiresOn } });
    return `${COMPLIANCE_KINDS[v.kind]} recorded for ${veh.registration_no}, valid to ${v.expiresOn}.`;
  });
}
