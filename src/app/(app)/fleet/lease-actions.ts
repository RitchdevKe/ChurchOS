"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan, can } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { nextDocumentNumber } from "@/lib/accounting/numbering";
import { todayIn } from "@/lib/fleet/queries";
import { dateIn, localToIso } from "@/lib/fleet/ops";
import { kes } from "@/lib/fleet/catalog";
import {
  ASSOCIATION_KINDS, LESSEE_KINDS, RATE_BASES, RECEIPT_KINDS, RECEIPT_METHODS, leaseCharge,
} from "@/lib/fleet/leasing";
import { canOnEntity } from "@/lib/accounting/queries";
import { mappingsFor, postSourceJournal } from "@/lib/accounting/post-source";
import { describeSourceKey, leaseJournal } from "@/lib/accounting/source-posting";
import type { AppContext } from "@/lib/auth/session";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const keys = (r: Record<string, unknown>) => Object.keys(r) as [string, ...string[]];
const optText = (max: number) => z.string().trim().max(max).default("").transform((s) => s || null);
const optUuid = z.string().uuid().optional().or(z.literal("").transform(() => undefined));
const phone = z.string().trim().default("").refine((s) => !s || /^\+?[0-9 ]{9,16}$/.test(s), "Check the phone number.").transform((s) => s || null);
const intStr = (label: string) => z.string().trim().transform((s) => Number(s.replace(/[, ]/g, "")))
  .refine((n) => Number.isInteger(n) && n >= 0 && n <= 3_000_000, `${label} must be a whole number.`);
const first = (r: { success: boolean; error?: { issues: { message: string }[] } }) => (!r.success ? { error: r.error?.issues[0]?.message ?? "Check the form." } : null);

const PATHS = ["/fleet/leasing", "/fleet"];
const leasePaths = (id: string) => [...PATHS, `/fleet/leases/${id}`];

/** Database rules phrased for people. The transaction is rolled back either way. */
function translate(e: unknown): unknown {
  const msg = e instanceof Error ? e.message : String(e);
  if (/^Odometer \d+/.test(msg)) return new UserError(`${msg}. Check the reading, or record the missing one first.`);
  if (/vehicle_leases_overlap/.test(msg)) return new UserError("The vehicle is already leased for part of that time.");
  if (/vehicle_leases_maker_checker/.test(msg)) return new UserError("You requested this lease, so another person must decide it.");
  if (/vehicle_leases_not_self/.test(msg)) return new UserError("An association cannot hire its own vehicle to itself.");
  if (/booked for trip/.test(msg)) return new UserError(`${msg}. Cancel or move the trip first.`);
  if (/associations_tenant_id_code_key|associations_code/.test(msg)) return new UserError("That association code is already used.");
  if (/^(A|An|Only|Nobody|The) /.test(msg) && !/violates/.test(msg)) return new UserError(msg);
  return e;
}
function run(permission: string, paths: string[], fn: (ctx: AppContext, tx: Tx) => Promise<string>): Promise<ActionResult> {
  return settingsAction(permission, paths, async (ctx, tx) => {
    try { return await fn(ctx, tx); } catch (e) { throw translate(e); }
  });
}
const money = (label: string, v: string, allowZero = false) => {
  let m: bigint | null;
  try { m = parseMoneyToMinor(v || (allowZero ? "0" : "")); } catch { throw new UserError(`${label} must be an amount with at most 2 decimals.`); }
  if (m === null || (!allowZero && m === 0n)) throw new UserError(`${label} is required.`);
  return m;
};
const notFuture = (at: string, label: string) => {
  if (new Date(at).getTime() > Date.now() + 5 * 60_000) throw new UserError(`${label} cannot be in the future.`);
};

// ---------------------------------------------------------------------------
// Associations
// ---------------------------------------------------------------------------
export async function registerAssociation(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, "A code is 2 to 20 capital letters, digits or dashes."),
    name: z.string().trim().min(2, "The name is required.").max(160),
    kind: z.enum(keys(ASSOCIATION_KINDS), "Choose the kind of association."),
    orgUnitId: z.string().uuid("Choose the Diocese or the parish it belongs to."),
    chairPersonId: optUuid, treasurerPersonId: optUuid, phone,
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("registration.association.create", PATHS, async (ctx, tx) => {
    assertCan(ctx.principal, "registration.association.create", { orgUnitId: v.orgUnitId });
    const [u] = await tx<{ kind: string; name: string }[]>`SELECT kind, name FROM org_units WHERE id = ${v.orgUnitId} AND status = 'active'`;
    if (!u || !["diocese", "parish"].includes(u.kind)) throw new UserError("An association belongs to the Diocese or to a parish.");
    const level = u.kind === "diocese" ? "diocesan" : "parish";
    const [dup] = await tx`SELECT 1 FROM associations WHERE code = ${v.code}`;
    if (dup) throw new UserError(`The code ${v.code} is already used.`);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO associations (tenant_id, code, name, kind, level, org_unit_id, chair_person_id, treasurer_person_id, phone, created_by, updated_by)
      VALUES (app_tenant_id(), ${v.code}, ${v.name}, ${v.kind}, ${level}, ${v.orgUnitId}, ${v.chairPersonId ?? null}, ${v.treasurerPersonId ?? null},
              ${v.phone}, ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "registration.association.create", entityType: "associations", entityId: row.id, actorUserId: ctx.user.id,
      details: { code: v.code, name: v.name, kind: v.kind, level, org_unit_id: v.orgUnitId } });
    return `${v.name} registered (${level === "diocesan" ? "diocesan" : u.name}).`;
  });
}

export async function updateAssociation(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    name: z.string().trim().min(2, "The name is required.").max(160), chairPersonId: optUuid, treasurerPersonId: optUuid, phone,
    status: z.enum(["active", "dormant", "dissolved"]), statusNote: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  if (v.status !== "active" && !v.statusNote) return { error: "Say why the association is dormant or dissolved." };
  return run("registration.association.create", PATHS, async (ctx, tx) => {
    const [a] = await tx<{ org_unit_id: string; name: string; status: string; chair_person_id: string | null; treasurer_person_id: string | null;
      phone: string | null }[]>`SELECT org_unit_id, name, status, chair_person_id, treasurer_person_id, phone FROM associations WHERE id = ${id} FOR UPDATE`;
    if (!a) throw new UserError("That association does not exist.");
    assertCan(ctx.principal, "registration.association.create", { orgUnitId: a.org_unit_id });
    if (a.status === "dissolved" && v.status !== "dissolved") throw new UserError("A dissolved association is not revived; register a new one.");
    if (v.status === "dissolved") {
      const today = todayIn(ctx.tenant.timezone);
      const [held] = await tx<{ registration_no: string }[]>`SELECT v.registration_no FROM vehicle_custodians c JOIN vehicles v ON v.id = c.vehicle_id
        WHERE c.association_id = ${id} AND (c.valid_to IS NULL OR c.valid_to > ${today}::date) LIMIT 1`;
      if (held) throw new UserError(`${a.name} still holds ${held.registration_no}. Hand the vehicle back first.`);
      const [open] = await tx<{ number: string }[]>`SELECT number FROM vehicle_leases WHERE (lessor_association_id = ${id} OR lessee_association_id = ${id})
        AND status IN ('requested','approved','active','returned') LIMIT 1`;
      if (open) throw new UserError(`Lease ${open.number} is still open. Close or cancel it first.`);
    }
    await tx`UPDATE associations SET name = ${v.name}, chair_person_id = ${v.chairPersonId ?? null}, treasurer_person_id = ${v.treasurerPersonId ?? null},
              phone = ${v.phone}, status = ${v.status}, status_note = ${v.status === "active" ? null : v.statusNote}, updated_at = now(), updated_by = ${ctx.user.id}
              WHERE id = ${id}`;
    await audit(tx, { action: "registration.association.update", entityType: "associations", entityId: id, actorUserId: ctx.user.id,
      details: { from: { name: a.name, status: a.status, chair: a.chair_person_id, treasurer: a.treasurer_person_id, phone: a.phone },
        to: { name: v.name, status: v.status, chair: v.chairPersonId ?? null, treasurer: v.treasurerPersonId ?? null, phone: v.phone }, note: v.statusNote } });
    return `${v.name} saved.`;
  });
}

// ---------------------------------------------------------------------------
// Leases
// ---------------------------------------------------------------------------
async function leaseEvent(tx: Tx, leaseId: string, from: string | null, to: string, actor: string, note: string | null = null) {
  await tx`INSERT INTO vehicle_lease_events (tenant_id, lease_id, from_status, to_status, note, actor_user_id)
           VALUES (app_tenant_id(), ${leaseId}, ${from}, ${to}, ${note}, ${actor})`;
}
type LeaseCore = { id: string; number: string; status: string; vehicle_id: string; org_unit_id: string; requested_by: string; start_at: Date;
  end_at: Date; rate_basis: string; rate_minor: string; handed_over_at: Date | null; handover_odometer: number | null; amount_due_minor: string;
  registration_no: string };
async function lockLease(tx: Tx, id: string) {
  const [l] = await tx<LeaseCore[]>`SELECT l.id, l.number, l.status, l.vehicle_id, l.org_unit_id, l.requested_by, l.start_at, l.end_at, l.rate_basis,
    l.rate_minor::text, l.handed_over_at, l.handover_odometer, l.amount_due_minor::text, v.registration_no
    FROM vehicle_leases l JOIN vehicles v ON v.id = l.vehicle_id WHERE l.id = ${id} FOR UPDATE OF l`;
  if (!l) throw new UserError("That lease does not exist.");
  return l;
}

export async function requestLease(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."),
    lesseeKind: z.enum(keys(LESSEE_KINDS), "Choose who takes the vehicle."),
    lesseeAssociationId: optUuid, lesseeOrgUnitId: optUuid, lesseeName: optText(160), lesseePhone: phone,
    purpose: z.string().trim().min(3, "Say what the vehicle is for.").max(300),
    startAt: z.string().min(1, "A start time is required."), endAt: z.string().min(1, "An end time is required."),
    rateBasis: z.enum(keys(RATE_BASES), "Choose how it is charged."), rate: z.string().default(""), deposit: z.string().default(""),
    driverProvided: z.string().optional(), fuelBy: z.enum(["lessor", "lessee"]),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.lease.create", PATHS, async (ctx, tx) => {
    const tz = ctx.tenant.timezone;
    const start = localToIso(v.startAt, tz), end = localToIso(v.endAt, tz);
    if (!start || !end) throw new UserError("Check the start and end times.");
    if (end <= start) throw new UserError("The lease must end after it starts.");
    if (new Date(end).getTime() - new Date(start).getTime() > 366 * 86400_000) throw new UserError("A lease runs a year at most; renew it after that.");
    if (new Date(start).getTime() < Date.now() - 86400_000) throw new UserError("A lease request must start from today onwards.");
    const day = dateIn(start, tz);
    const [veh] = await tx<{ registration_no: string; status: string }[]>`SELECT registration_no, status FROM vehicles WHERE id = ${v.vehicleId}`;
    if (!veh) throw new UserError("That vehicle does not exist.");
    if (veh.status !== "active") throw new UserError(`${veh.registration_no} is not in use (${veh.status.replace("_", " ")}).`);
    const [c] = await tx<{ holder_kind: string; org_unit_id: string; code: string; association_id: string | null; association: string | null }[]>`
      SELECT c.holder_kind, c.org_unit_id, o.code, c.association_id, a.name AS association
        FROM vehicle_custodians c JOIN org_units o ON o.id = c.org_unit_id LEFT JOIN associations a ON a.id = c.association_id
       WHERE c.vehicle_id = ${v.vehicleId} AND c.valid_from <= ${day}::date AND (c.valid_to IS NULL OR c.valid_to > ${day}::date)`;
    if (!c) throw new UserError(`Nobody holds ${veh.registration_no} on ${day}.`);
    if (c.holder_kind === "unallocated") throw new UserError(`${veh.registration_no} is unallocated; the Diocese must allocate it before it can be leased.`);
    if (c.holder_kind === "institution") throw new UserError(`${veh.registration_no} is held by an institution, which is not leased through associations.`);
    assertCan(ctx.principal, "fleet.lease.create", { orgUnitId: c.org_unit_id });
    const direction = c.holder_kind === "association" ? "by_association" : "to_association";
    if (direction === "to_association" && v.lesseeKind !== "association")
      throw new UserError(`${veh.registration_no} is held by the Diocese or a parish, so it is leased to an association. To lend it to another unit, transfer custody instead.`);

    let lesseeLabel = "";
    if (v.lesseeKind === "association") {
      if (!v.lesseeAssociationId) throw new UserError("Choose the association taking the vehicle.");
      if (v.lesseeAssociationId === c.association_id) throw new UserError(`${c.association} already holds ${veh.registration_no}.`);
      const [a] = await tx<{ name: string; status: string }[]>`SELECT name, status FROM associations WHERE id = ${v.lesseeAssociationId}`;
      if (!a) throw new UserError("That association does not exist.");
      if (a.status !== "active") throw new UserError(`${a.name} is ${a.status}, so it cannot take a lease.`);
      lesseeLabel = a.name;
    } else if (v.lesseeKind === "unit") {
      if (!v.lesseeOrgUnitId) throw new UserError("Choose the parish or office taking the vehicle.");
      const [u] = await tx<{ name: string }[]>`SELECT name FROM org_units WHERE id = ${v.lesseeOrgUnitId} AND status = 'active'`;
      if (!u) throw new UserError("That unit does not exist.");
      lesseeLabel = u.name;
    } else {
      if (!v.lesseeName || v.lesseeName.length < 2) throw new UserError("Give the outside party's name.");
      if (!v.lesseePhone) throw new UserError("Give the outside party's phone number.");
      lesseeLabel = v.lesseeName;
    }
    const rate = v.rateBasis === "free" ? 0n : money("The rate", v.rate);
    const deposit = money("The deposit", v.deposit, true);
    const [clash] = await tx<{ number: string }[]>`SELECT number FROM vehicle_leases WHERE vehicle_id = ${v.vehicleId} AND status IN ('approved','active')
      AND tstzrange(start_at, end_at) && tstzrange(${start}::timestamptz, ${end}::timestamptz) LIMIT 1`;
    if (clash) throw new UserError(`${veh.registration_no} is already leased then (lease ${clash.number}).`);
    const [trip] = await tx<{ number: string }[]>`SELECT number FROM trips WHERE vehicle_id = ${v.vehicleId} AND status IN ('approved','in_progress')
      AND tstzrange(depart_at, return_at) && tstzrange(${start}::timestamptz, ${end}::timestamptz) LIMIT 1`;
    if (trip) throw new UserError(`${veh.registration_no} is booked for trip ${trip.number} then.`);

    const number = await nextDocumentNumber(tx, "vehicle_lease", "LSE", day, c.code);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO vehicle_leases (tenant_id, number, vehicle_id, direction, lessor_kind, lessee_kind, lessee_association_id, lessee_org_unit_id,
                                  lessee_name, lessee_phone, org_unit_id, purpose, start_at, end_at, rate_basis, rate_minor, deposit_minor,
                                  driver_provided, fuel_by, requested_by)
      VALUES (app_tenant_id(), ${number}, ${v.vehicleId}, ${direction}, ${c.holder_kind === "association" ? "association" : "unit"}, ${v.lesseeKind},
              ${v.lesseeKind === "association" ? v.lesseeAssociationId! : null}, ${v.lesseeKind === "unit" ? v.lesseeOrgUnitId! : null},
              ${v.lesseeKind === "external" ? v.lesseeName : null}, ${v.lesseeKind === "external" ? v.lesseePhone : null}, ${c.org_unit_id},
              ${v.purpose}, ${start}, ${end}, ${v.rateBasis}, ${rate.toString()}, ${deposit.toString()}, ${v.driverProvided === "on"}, ${v.fuelBy},
              ${ctx.user.id}) RETURNING id`;
    await leaseEvent(tx, row.id, null, "requested", ctx.user.id);
    await audit(tx, { action: "fleet.lease.request", entityType: "vehicle_leases", entityId: row.id, actorUserId: ctx.user.id,
      details: { number, vehicle_id: v.vehicleId, direction, lessee_kind: v.lesseeKind, start_at: start, end_at: end, rate_basis: v.rateBasis,
        rate_minor: rate.toString(), deposit_minor: deposit.toString() } });
    return `Lease ${number} requested: ${veh.registration_no} to ${lesseeLabel}. Another authorised person approves it.`;
  });
}

export async function approveLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  return run("fleet.lease.approve", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (l.status !== "requested") throw new UserError("Only a lease awaiting approval can be approved.");
    assertCan(ctx.principal, "fleet.lease.approve", { orgUnitId: l.org_unit_id });
    if (l.requested_by === ctx.user.id) throw new UserError("You requested this lease, so another person must decide it.");
    const tz = ctx.tenant.timezone;
    const from = dateIn(l.start_at, tz), to = dateIn(l.end_at, tz);
    const [cover] = await tx`SELECT 1 FROM insurance_policies WHERE vehicle_id = ${l.vehicle_id} AND status = 'in_force'
      AND start_date <= ${from}::date AND end_date >= ${to}::date`;
    if (!cover) throw new UserError(`${l.registration_no} has no insurance in force for the whole lease. Renew the cover first.`);
    await tx`UPDATE vehicle_leases SET status = 'approved', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${leaseId}`;
    await leaseEvent(tx, leaseId, "requested", "approved", ctx.user.id, note);
    await audit(tx, { action: "fleet.lease.approve", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id, details: { number: l.number, note } });
    return `Lease ${l.number} approved.`;
  });
}

export async function rejectLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 3) return { error: "Say why the lease is rejected." };
  return run("fleet.lease.approve", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (l.status !== "requested") throw new UserError("Only a lease awaiting approval can be rejected.");
    assertCan(ctx.principal, "fleet.lease.approve", { orgUnitId: l.org_unit_id });
    if (l.requested_by === ctx.user.id) throw new UserError("You requested this lease; cancel it instead.");
    await tx`UPDATE vehicle_leases SET status = 'rejected', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note.slice(0, 300)} WHERE id = ${leaseId}`;
    await leaseEvent(tx, leaseId, "requested", "rejected", ctx.user.id, note.slice(0, 300));
    await audit(tx, { action: "fleet.lease.reject", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id, details: { number: l.number, note } });
    return `Lease ${l.number} rejected.`;
  });
}

export async function cancelLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 3) return { error: "Say why the lease is cancelled." };
  return run("fleet.lease.create", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (!["requested", "approved"].includes(l.status)) throw new UserError("Only a lease not yet handed over can be cancelled.");
    if (l.requested_by !== ctx.user.id && !can(ctx.principal, "fleet.lease.approve", { orgUnitId: l.org_unit_id }))
      throw new UserError("Only the requester or an approver can cancel this lease.");
    const [got] = await tx<{ n: string }[]>`SELECT lease_received(${leaseId})::text AS n`;
    if (BigInt(got.n) !== 0n) throw new UserError(`${kes(got.n)} has been received on this lease. Refund it before cancelling.`);
    await tx`UPDATE vehicle_leases SET status = 'cancelled', cancelled_by = ${ctx.user.id}, cancelled_at = now() WHERE id = ${leaseId}`;
    await leaseEvent(tx, leaseId, l.status, "cancelled", ctx.user.id, note.slice(0, 300));
    await audit(tx, { action: "fleet.lease.cancel", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id, details: { number: l.number, note } });
    return `Lease ${l.number} cancelled.`;
  });
}

export async function handOverLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ handedOverAt: z.string().min(1, "When was it handed over?"), odometer: intStr("The odometer reading"), note: optText(300) })
    .safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.lease.post", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (l.status !== "approved") throw new UserError("Only an approved lease can be handed over.");
    assertCan(ctx.principal, "fleet.lease.post", { orgUnitId: l.org_unit_id });
    const at = localToIso(v.handedOverAt, ctx.tenant.timezone);
    if (!at) throw new UserError("Check the handover time.");
    notFuture(at, "The handover time");
    if (new Date(at).getTime() < new Date(l.start_at).getTime() - 86400_000) throw new UserError("The vehicle cannot be handed over a day or more before the lease starts.");
    if (new Date(at).getTime() > new Date(l.end_at).getTime()) throw new UserError("The lease period has already ended; cancel it and request a new one.");
    await tx`UPDATE vehicle_leases SET status = 'active', handed_over_at = ${at}, handover_odometer = ${v.odometer}, handover_note = ${v.note} WHERE id = ${leaseId}`;
    await leaseEvent(tx, leaseId, "approved", "active", ctx.user.id, `Odometer ${v.odometer.toLocaleString("en-KE")} km${v.note ? `: ${v.note}` : ""}`);
    await audit(tx, { action: "fleet.lease.hand_over", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id,
      details: { number: l.number, handed_over_at: at, odometer: v.odometer } });
    return `${l.registration_no} handed over on lease ${l.number}.`;
  });
}

export async function takeBackLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    returnedAt: z.string().min(1, "When did it come back?"), odometer: intStr("The odometer reading"), note: optText(500),
    extras: z.string().default(""), extrasNote: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.lease.post", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (l.status !== "active") throw new UserError("Only a vehicle out on lease can be taken back.");
    assertCan(ctx.principal, "fleet.lease.post", { orgUnitId: l.org_unit_id });
    const at = localToIso(v.returnedAt, ctx.tenant.timezone);
    if (!at) throw new UserError("Check the return time.");
    notFuture(at, "The return time");
    if (l.handed_over_at && new Date(at) < new Date(l.handed_over_at)) throw new UserError("The vehicle cannot come back before it was handed over.");
    if (l.handover_odometer != null && v.odometer < l.handover_odometer)
      throw new UserError(`The return reading cannot be below the handover ${l.handover_odometer.toLocaleString("en-KE")} km.`);
    const extras = money("Extra charges", v.extras, true);
    if (extras > 0n && !v.extrasNote) throw new UserError("Say what the extra charges are for (damage, fuel, late return).");
    const distance = v.odometer - (l.handover_odometer ?? v.odometer);
    const c = leaseCharge(l.rate_basis, BigInt(l.rate_minor), new Date(l.handed_over_at!), new Date(at), distance);
    await tx`UPDATE vehicle_leases SET status = 'returned', returned_at = ${at}, return_odometer = ${v.odometer}, return_note = ${v.note},
              charge_units = ${c.units}, charge_minor = ${c.chargeMinor.toString()}, extra_charges_minor = ${extras > 0n ? extras.toString() : null},
              extra_charges_note = ${extras > 0n ? v.extrasNote : null} WHERE id = ${leaseId}`;
    const due = c.chargeMinor + extras;
    await leaseEvent(tx, leaseId, "active", "returned", ctx.user.id,
      `Odometer ${v.odometer.toLocaleString("en-KE")} km (${distance.toLocaleString("en-KE")} km). ${c.text}: ${kes(c.chargeMinor)}${extras > 0n ? ` + extras ${kes(extras)}` : ""}`);
    await audit(tx, { action: "fleet.lease.take_back", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id,
      details: { number: l.number, returned_at: at, odometer: v.odometer, distance_km: distance, units: c.units, charge_minor: c.chargeMinor.toString(),
        extra_charges_minor: extras.toString() } });
    return `${l.registration_no} is back. Amount due on ${l.number}: ${kes(due)}.`;
  });
}

export async function recordLeaseReceipt(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    kind: z.enum(keys(RECEIPT_KINDS)), amount: z.string().min(1, "The amount is required."),
    receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required."), method: z.enum(keys(RECEIPT_METHODS)),
    reference: z.string().trim().min(3, "Give the M-Pesa code, slip or cheque number.").max(60),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("fleet.lease_receipt.create", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (!["approved", "active", "returned"].includes(l.status)) throw new UserError("Money is recorded on an approved, active or returned lease.");
    assertCan(ctx.principal, "fleet.lease_receipt.create", { orgUnitId: l.org_unit_id });
    if (v.receivedOn > todayIn(ctx.tenant.timezone)) throw new UserError("The date received cannot be in the future.");
    const amount = money("The amount", v.amount);
    const [got] = await tx<{ n: string }[]>`SELECT lease_received(${leaseId})::text AS n`;
    const received = BigInt(got.n);
    if (v.kind === "refund" && amount > received) throw new UserError(`Only ${kes(received)} has been received, so no more than that can be refunded.`);
    const [dup] = await tx`SELECT 1 FROM vehicle_lease_receipts WHERE lease_id = ${leaseId} AND reference = ${v.reference} AND voided_at IS NULL`;
    if (dup) throw new UserError(`Reference ${v.reference} is already recorded on this lease.`);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO vehicle_lease_receipts (tenant_id, lease_id, kind, amount_minor, received_on, method, reference, created_by)
      VALUES (app_tenant_id(), ${leaseId}, ${v.kind}, ${amount.toString()}, ${v.receivedOn}, ${v.method}, ${v.reference}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "fleet.lease.receipt", entityType: "vehicle_lease_receipts", entityId: row.id, actorUserId: ctx.user.id,
      details: { lease: l.number, kind: v.kind, amount_minor: amount.toString(), method: v.method, reference: v.reference } });
    return `${RECEIPT_KINDS[v.kind]} of ${kes(amount)} recorded on ${l.number}.`;
  });
}

export async function voidLeaseReceipt(receiptId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 3) return { error: "Give a reason for voiding it." };
  return run("fleet.lease_receipt.create", PATHS, async (ctx, tx) => {
    const [rc] = await tx<{ lease_id: string; voided: boolean }[]>`SELECT lease_id, voided_at IS NOT NULL AS voided FROM vehicle_lease_receipts
      WHERE id = ${receiptId} FOR UPDATE`;
    if (!rc) throw new UserError("That receipt does not exist.");
    if (rc.voided) throw new UserError("That receipt is already void.");
    const l = await lockLease(tx, rc.lease_id);
    if (l.status === "closed") throw new UserError("The lease is closed; its money can no longer change.");
    assertCan(ctx.principal, "fleet.lease_receipt.create", { orgUnitId: l.org_unit_id });
    await tx`UPDATE vehicle_lease_receipts SET voided_at = now(), voided_by = ${ctx.user.id}, void_reason = ${reason.slice(0, 300)} WHERE id = ${receiptId}`;
    const [got] = await tx<{ n: string }[]>`SELECT lease_received(${rc.lease_id})::text AS n`;
    if (BigInt(got.n) < 0n) throw new UserError("Voiding this would leave more refunded than received. Void the refund first.");
    await audit(tx, { action: "fleet.lease.receipt_void", entityType: "vehicle_lease_receipts", entityId: receiptId, actorUserId: ctx.user.id,
      details: { lease: l.number, reason } });
    return "Receipt voided. It stays on record with your reason.";
  });
}

export async function closeLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  return run("fleet.lease.post", leasePaths(leaseId), async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    if (l.status !== "returned") throw new UserError("Only a returned lease can be closed.");
    assertCan(ctx.principal, "fleet.lease.post", { orgUnitId: l.org_unit_id });
    const [got] = await tx<{ n: string }[]>`SELECT lease_received(${leaseId})::text AS n`;
    const received = BigInt(got.n), due = BigInt(l.amount_due_minor);
    if (received < due) throw new UserError(`${kes(due - received)} is still owed on ${l.number}. Record the payment first.`);
    if (received > due) throw new UserError(`${kes(received - due)} more than the amount due was received. Record a refund first.`);
    await tx`UPDATE vehicle_leases SET status = 'closed', closed_by = ${ctx.user.id}, closed_at = now() WHERE id = ${leaseId}`;
    await leaseEvent(tx, leaseId, "returned", "closed", ctx.user.id, note);
    await audit(tx, { action: "fleet.lease.close", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id,
      details: { number: l.number, amount_due_minor: l.amount_due_minor } });
    return `Lease ${l.number} closed: ${kes(due)} settled.`;
  });
}

// ---------------------------------------------------------------------------
// Posting a closed lease to the books
// ---------------------------------------------------------------------------
/**
 * Post a closed lease to the books of the unit it answers to: debit how the money came in (net of
 * refunds), credit lease income (the association's account and fund when an association holds the
 * vehicle). Once only.
 */
export async function postLease(leaseId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return run("accounting.journal.post", [...leasePaths(leaseId), "/accounting/journals"], async (ctx, tx) => {
    const l = await lockLease(tx, leaseId);
    const [x] = await tx<{ lessor_kind: string; lessor: string; closed_at: Date | null; journal_id: string | null; unit: string }[]>`
      SELECT l.lessor_kind, coalesce(a.name, o.name) AS lessor, l.closed_at, l.journal_id, u.name AS unit
        FROM vehicle_leases l LEFT JOIN associations a ON a.id = l.lessor_association_id LEFT JOIN org_units o ON o.id = l.lessor_org_unit_id
        JOIN org_units u ON u.id = l.org_unit_id WHERE l.id = ${leaseId}`;
    if (l.status !== "closed") throw new UserError("Only a closed lease is posted: its money received must first equal the amount due.");
    if (x.journal_id) throw new UserError(`Lease ${l.number} is already posted.`);
    const [fe] = await tx<{ id: string; name: string; reporting_org_unit_id: string | null }[]>`
      SELECT fe.id, fe.name, fe.reporting_org_unit_id FROM org_unit_financial_entities m JOIN financial_entities fe ON fe.id = m.financial_entity_id
       WHERE m.org_unit_id = ${l.org_unit_id} AND (m.valid_to IS NULL OR m.valid_to > current_date) ORDER BY m.valid_from DESC LIMIT 1`;
    if (!fe) throw new UserError(`${x.unit} has no books to post to.`);
    if (!canOnEntity(ctx.principal, "accounting.journal.post", fe)) throw new UserError(`You cannot post journals in ${fe.name}.`);
    const receipts = await tx<{ kind: string; method: string; amount_minor: string; reference: string }[]>`
      SELECT kind, method, amount_minor::text, reference FROM vehicle_lease_receipts WHERE lease_id = ${leaseId} AND voided_at IS NULL ORDER BY received_on`;
    const built = leaseJournal({ lessorKind: x.lessor_kind, lessor: x.lessor, amountDue: BigInt(l.amount_due_minor), orgUnitId: l.org_unit_id,
      receipts: receipts.map((r) => ({ kind: r.kind, method: r.method, amount: BigInt(r.amount_minor) })) }, await mappingsFor(tx, fe.id, "fleet_leasing"));
    if ("missing" in built) {
      if (built.missing.includes("balance")) throw new UserError("The money received no longer equals the amount due.");
      throw new UserError(`${fe.name} does not say where to post ${built.missing.map((k) => describeSourceKey(k, RECEIPT_METHODS)).join(" and ")}. Set it under Accounting > Chart of accounts > Posting mappings.`);
    }
    if (built.total === 0n) throw new UserError("Nothing to post: the lease was free of charge.");
    const j = await postSourceJournal(tx, { entityId: fe.id, entityName: fe.name, date: dateIn(x.closed_at!, ctx.tenant.timezone), module: "fleet_leasing",
      recordId: leaseId, memo: `Lease ${l.number}: ${l.registration_no} hired from ${x.lessor}`, evidence: receipts.map((r) => r.reference).join(", ").slice(0, 120) || null,
      lines: built.lines, userId: ctx.user.id });
    await tx`UPDATE vehicle_leases SET financial_entity_id = ${fe.id}, journal_id = ${j.id}, posted_at = now(), posted_by = ${ctx.user.id} WHERE id = ${leaseId}`;
    await leaseEvent(tx, leaseId, "closed", "closed", ctx.user.id, `Posted to ${fe.name} as journal ${j.number}`);
    await audit(tx, { action: "fleet.lease.post_books", entityType: "vehicle_leases", entityId: leaseId, actorUserId: ctx.user.id,
      details: { number: l.number, journal: j.number, financial_entity_id: fe.id, amount_minor: l.amount_due_minor } });
    return `Lease ${l.number} posted to ${fe.name} as journal ${j.number}.`;
  });
}
