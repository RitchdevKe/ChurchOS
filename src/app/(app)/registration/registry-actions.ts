"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan } from "@/lib/rbac/authz";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

/** Register now (rather than at commit) so the number can be shown. Two statements: the new row is not visible inside the call's own statement. */
async function registerAndNumber(tx: Tx, kind: string, id: string, by: string, owner: string | null = null) {
  const [r] = await tx<{ id: string }[]>`SELECT register_record(${kind}, app_tenant_id(), ${id}, ${by}, ${owner}) AS id`;
  const [n] = await tx<{ number: string }[]>`SELECT number FROM registrations WHERE id = ${r.id}`;
  return n;
}

const uuid = (msg: string) => z.string().uuid(msg);
const firstError = (r: { success: boolean; error?: { issues: { message: string }[] } }): ActionResult | null =>
  r.success ? null : { error: r.error?.issues[0]?.message ?? "Check the form." };

const ChangeOwner = z.object({
  ownerId: uuid("Choose the owning unit."),
  stewardId: z.string().default("").transform((s) => s || null).pipe(z.string().uuid().nullable()),
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters).").max(500),
});

/** Change who answers for a registered record. The old owner, new owner and reason stay on record. */
export async function changeRegistration(registrationId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = ChangeOwner.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction("registration.registry.approve", ["/registration/registry", `/registration/registry/${registrationId}`], async (ctx, tx) => {
    const [reg] = await tx<{ number: string; owner_org_unit_id: string; steward_user_id: string | null }[]>`
      SELECT number, owner_org_unit_id, steward_user_id FROM registrations WHERE id = ${registrationId}`;
    if (!reg) throw new UserError("That registration does not exist.");
    // Authority over both the unit giving up the record and the unit taking it.
    assertCan(ctx.principal, "registration.registry.approve", { orgUnitId: reg.owner_org_unit_id });
    assertCan(ctx.principal, "registration.registry.approve", { orgUnitId: v.ownerId });
    if (v.ownerId === reg.owner_org_unit_id && v.stewardId === reg.steward_user_id) throw new UserError("Nothing has changed.");
    const [unit] = await tx<{ status: string }[]>`SELECT status FROM org_units WHERE id = ${v.ownerId}`;
    if (!unit) throw new UserError("That unit does not exist.");
    if (unit.status !== "active") throw new UserError("A record can only be given to an active unit.");
    if (v.stewardId) {
      const [u] = await tx<{ status: string }[]>`SELECT status FROM users WHERE id = ${v.stewardId}`;
      if (u?.status !== "active") throw new UserError("The steward must have an active account.");
    }
    await tx`SELECT change_registration(${registrationId}, ${v.ownerId}, ${v.stewardId}, ${v.reason})`;
    await audit(tx, { action: "registration.registry.change_owner", entityType: "registration", entityId: registrationId,
      actorUserId: ctx.user.id, details: { number: reg.number, from_owner: reg.owner_org_unit_id, to_owner: v.ownerId,
        from_steward: reg.steward_user_id, to_steward: v.stewardId, reason: v.reason } });
    return `${reg.number}: owner and steward updated.`;
  });
}

const NewPerson = z.object({
  fullName: z.string().trim().min(3, "Enter the person's full name.").max(120),
  title: z.string().trim().max(40).default("").transform((s) => s || null),
  category: z.enum(["clergy", "religious", "lay", "other"], "Choose a category."),
  homeUnitId: uuid("Choose the unit that registers this person."),
  phone: z.string().trim().default("").refine((s) => !s || /^\+?[0-9 ]{9,16}$/.test(s), "Check the phone number.").transform((s) => s || null),
  email: z.string().trim().toLowerCase().default("").refine((s) => !s || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s), "Check the email address.").transform((s) => s || null),
});

/**
 * Register a person once, so every module (drivers, custodians, appointments, councils, payroll)
 * points at the same record. Only what operations need is collected: no religious or family details.
 */
export async function registerPerson(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = NewPerson.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction("registration.person.create", ["/registration/people", "/registration/registry"], async (ctx, tx) => {
    assertCan(ctx.principal, "registration.person.create", { orgUnitId: v.homeUnitId });
    const [dup] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM persons WHERE lower(full_name) = lower(${v.fullName}) AND home_org_unit_id = ${v.homeUnitId} AND status = 'active'`;
    if (dup.n > 0 && form.get("confirmDuplicate") !== "on") {
      throw new UserError(`${v.fullName} is already registered in this unit. Tick "This is a different person" to register another.`);
    }
    const [p] = await tx<{ id: string }[]>`
      INSERT INTO persons (tenant_id, full_name, title, category, phone, email, home_org_unit_id, created_by)
      VALUES (app_tenant_id(), ${v.fullName}, ${v.title}, ${v.category}, ${v.phone}, ${v.email}, ${v.homeUnitId}, ${ctx.user.id})
      RETURNING id`;
    const reg = await registerAndNumber(tx, "person", p.id, ctx.user.id, v.homeUnitId);
    await audit(tx, { action: "registration.person.create", entityType: "person", entityId: p.id, actorUserId: ctx.user.id,
      details: { number: reg.number, category: v.category, home_unit: v.homeUnitId } });
    return `${v.fullName} registered as ${reg.number}.`;
  });
}

const NewLegalEntity = z.object({
  name: z.string().trim().min(3, "Enter the owner's legal name.").max(160),
  kind: z.enum(["public_juridic_person", "registered_trustees", "company", "religious_institute", "society", "other"], "Choose the kind of owner."),
  registrationRef: z.string().trim().max(80).default("").transform((s) => s || null),
  canonicalRef: z.string().trim().max(120).default("").transform((s) => s || null),
  notes: z.string().trim().max(500).default("").transform((s) => s || null),
});

/** Register a legal or canonical owner of property and funds. */
export async function registerLegalEntity(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = NewLegalEntity.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  if (!v.registrationRef && !v.canonicalRef) return { error: "Give the civil registration or the canonical reference (or both)." };
  return settingsAction("registration.legal_entity.create", ["/registration/financial-structure", "/registration/registry"], async (ctx, tx) => {
    const [dup] = await tx`SELECT 1 FROM legal_entities WHERE lower(name) = lower(${v.name})`;
    if (dup) throw new UserError(`${v.name} is already registered.`);
    const [e] = await tx<{ id: string }[]>`
      INSERT INTO legal_entities (tenant_id, name, kind, registration_ref, canonical_ref, notes, created_by)
      VALUES (app_tenant_id(), ${v.name}, ${v.kind}, ${v.registrationRef}, ${v.canonicalRef}, ${v.notes}, ${ctx.user.id}) RETURNING id`;
    const reg = await registerAndNumber(tx, "legal_entity", e.id, ctx.user.id);
    await audit(tx, { action: "registration.legal_entity.create", entityType: "legal_entity", entityId: e.id, actorUserId: ctx.user.id,
      details: { number: reg.number, ...v } });
    return `${v.name} registered as ${reg.number}.`;
  });
}
