"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan } from "@/lib/rbac/authz";
import type { ActionResult } from "@/components/ActionForm";
import { COUNCIL_KINDS, OFFICES, SINGLE_HOLDER } from "@/lib/registry/governance";

const PATHS = ["/registration/organisation", "/registration/people"];
const PERM = "registration.governance.create";
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const optional = z.string().trim().default("").transform((s) => s || null);
const firstError = (r: { success: boolean; error?: { issues: { message: string }[] } }): ActionResult | null =>
  r.success ? null : { error: r.error?.issues[0]?.message ?? "Check the form." };

const SINGLE = SINGLE_HOLDER;
const label = (o: string) => o.replace(/_/g, " ");

const Appoint = z.object({
  personId: z.string().uuid("Choose the person."),
  office: z.enum(OFFICES, "Choose the office."),
  officeTitle: optional,
  unitId: z.string().uuid("Choose the unit."),
  validFrom: isoDate,
  appointmentRef: optional,
});

/**
 * Record an appointment (decree, letter of appointment). For an office with one holder, the current holder's
 * term can be ended on the same day ("replaces"); otherwise an overlap is refused. Holding an office grants
 * no system permissions: roles are given in Settings.
 */
export async function appoint(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Appoint.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  if (v.office === "other" && !v.officeTitle) return { error: "Name the office (for example Youth Chaplain)." };
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    assertCan(ctx.principal, PERM, { orgUnitId: v.unitId });
    const [pe] = await tx<{ name: string; status: string }[]>`SELECT concat_ws(' ', title, full_name) AS name, status FROM persons WHERE id = ${v.personId}`;
    if (!pe) throw new UserError("That person is not registered.");
    if (pe.status !== "active") throw new UserError(`${pe.name} is not active.`);
    const [unit] = await tx<{ name: string; status: string }[]>`SELECT name, status FROM org_units WHERE id = ${v.unitId}`;
    if (!unit || unit.status !== "active") throw new UserError("Appointments are to active units.");
    let replaced: string | null = null;
    if (SINGLE.has(v.office)) {
      const [cur] = await tx<{ id: string; name: string; valid_from: string; person_id: string }[]>`
        SELECT a.id, concat_ws(' ', p.title, p.full_name) AS name, a.valid_from::text, a.person_id FROM appointments a JOIN persons p ON p.id = a.person_id
         WHERE a.org_unit_id = ${v.unitId} AND a.office = ${v.office} AND (a.valid_to IS NULL OR a.valid_to > ${v.validFrom}::date)`;
      if (cur) {
        if (cur.person_id === v.personId) throw new UserError(`${pe.name} already holds this office.`);
        if (form.get("replaceCurrent") !== "on") {
          throw new UserError(`${cur.name} is ${label(v.office)} of ${unit.name}. Tick "Replaces the current holder" to end their term on ${v.validFrom}.`);
        }
        if (v.validFrom <= cur.valid_from) throw new UserError(`Choose a date after ${cur.valid_from}, when ${cur.name}'s term began.`);
        await tx`UPDATE appointments SET valid_to = ${v.validFrom}, ended_by = ${ctx.user.id},
                   end_reason = ${`Succeeded by ${pe.name}${v.appointmentRef ? ` (${v.appointmentRef})` : ""}`} WHERE id = ${cur.id}`;
        replaced = cur.name;
      }
    }
    const [a] = await tx<{ id: string }[]>`
      INSERT INTO appointments (tenant_id, person_id, office, office_title, org_unit_id, valid_from, appointment_ref, created_by)
      VALUES (app_tenant_id(), ${v.personId}, ${v.office}, ${v.officeTitle}, ${v.unitId}, ${v.validFrom}, ${v.appointmentRef}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "registration.appointment.create", entityType: "appointment", entityId: a.id, actorUserId: ctx.user.id,
      details: { ...v, replaced } });
    return `${pe.name} appointed ${v.officeTitle ?? label(v.office)} of ${unit.name} from ${v.validFrom}.${replaced ? ` ${replaced}'s term ends that day.` : ""}`;
  });
}

const End = z.object({
  validTo: isoDate,
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters).").max(300),
});

export async function endAppointment(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = End.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    const [a] = await tx<{ org_unit_id: string; valid_from: string; valid_to: string | null; name: string; office: string }[]>`
      SELECT a.org_unit_id, a.valid_from::text, a.valid_to::text, p.full_name AS name, coalesce(a.office_title, a.office) AS office
        FROM appointments a JOIN persons p ON p.id = a.person_id WHERE a.id = ${id}`;
    if (!a) throw new UserError("That appointment does not exist.");
    assertCan(ctx.principal, PERM, { orgUnitId: a.org_unit_id });
    if (a.valid_to) throw new UserError("This appointment has already ended.");
    if (v.validTo <= a.valid_from) throw new UserError(`The end date must be after ${a.valid_from}.`);
    await tx`UPDATE appointments SET valid_to = ${v.validTo}, end_reason = ${v.reason}, ended_by = ${ctx.user.id} WHERE id = ${id}`;
    await audit(tx, { action: "registration.appointment.end", entityType: "appointment", entityId: id, actorUserId: ctx.user.id, details: v });
    return `${a.name}'s appointment as ${label(a.office)} ends on ${v.validTo}.`;
  });
}

const NewCouncil = z.object({
  unitId: z.string().uuid("Choose the unit."),
  kind: z.enum(COUNCIL_KINDS, "Choose the kind of council."),
  name: z.string().trim().min(3, "Enter the council's name.").max(120),
});

export async function createCouncil(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = NewCouncil.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    assertCan(ctx.principal, PERM, { orgUnitId: v.unitId });
    const [dup] = await tx`SELECT 1 FROM councils WHERE org_unit_id = ${v.unitId} AND lower(name) = lower(${v.name})`;
    if (dup) throw new UserError(`${v.name} is already recorded for that unit.`);
    const [c] = await tx<{ id: string }[]>`
      INSERT INTO councils (tenant_id, org_unit_id, kind, name, created_by) VALUES (app_tenant_id(), ${v.unitId}, ${v.kind}, ${v.name}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "registration.council.create", entityType: "council", entityId: c.id, actorUserId: ctx.user.id, details: v });
    return `${v.name} recorded. Add its members next.`;
  });
}

const NewMember = z.object({
  councilId: z.string().uuid("Choose the council."),
  personId: z.string().uuid("Choose the person."),
  memberRole: z.string().trim().min(2).max(40).default("member"),
  validFrom: isoDate,
});

export async function addCouncilMember(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = NewMember.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    const [c] = await tx<{ org_unit_id: string; name: string }[]>`SELECT org_unit_id, name FROM councils WHERE id = ${v.councilId}`;
    if (!c) throw new UserError("That council does not exist.");
    assertCan(ctx.principal, PERM, { orgUnitId: c.org_unit_id });
    const [pe] = await tx<{ name: string; status: string }[]>`SELECT concat_ws(' ', title, full_name) AS name, status FROM persons WHERE id = ${v.personId}`;
    if (!pe || pe.status !== "active") throw new UserError("Choose an active registered person.");
    const [m] = await tx<{ id: string }[]>`
      INSERT INTO council_members (tenant_id, council_id, person_id, member_role, valid_from, created_by)
      VALUES (app_tenant_id(), ${v.councilId}, ${v.personId}, ${v.memberRole}, ${v.validFrom}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "registration.council.add_member", entityType: "council_member", entityId: m.id, actorUserId: ctx.user.id, details: v });
    return `${pe.name} added to ${c.name} as ${v.memberRole} from ${v.validFrom}.`;
  });
}

export async function endCouncilMember(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = End.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    const [m] = await tx<{ org_unit_id: string; valid_from: string; valid_to: string | null; name: string; council: string }[]>`
      SELECT c.org_unit_id, m.valid_from::text, m.valid_to::text, p.full_name AS name, c.name AS council
        FROM council_members m JOIN councils c ON c.id = m.council_id JOIN persons p ON p.id = m.person_id WHERE m.id = ${id}`;
    if (!m) throw new UserError("That membership does not exist.");
    assertCan(ctx.principal, PERM, { orgUnitId: m.org_unit_id });
    if (m.valid_to) throw new UserError("This membership has already ended.");
    if (v.validTo <= m.valid_from) throw new UserError(`The end date must be after ${m.valid_from}.`);
    await tx`UPDATE council_members SET valid_to = ${v.validTo}, end_reason = ${v.reason}, ended_by = ${ctx.user.id} WHERE id = ${id}`;
    await audit(tx, { action: "registration.council.end_member", entityType: "council_member", entityId: id, actorUserId: ctx.user.id, details: v });
    return `${m.name} leaves ${m.council} on ${v.validTo}.`;
  });
}
