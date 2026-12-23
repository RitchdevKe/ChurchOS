"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { assertCan } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { toResult } from "@/lib/actions-util";
import type { ActionResult } from "@/components/ActionForm";

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const NewUnit = z.object({
  kind: z.enum(["deanery", "parish", "outstation", "scc", "department", "project", "cost_centre", "secretariat", "presbytery"]),
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Code: 2-20 letters, digits or dashes"),
  parentId: uuid,
  validFrom: isoDate,
});

export async function createOrgUnit(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = NewUnit.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, "registration.org_unit.create", { orgUnitId: v.parentId });
    let books: string | null = null;
    await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const [u] = await tx<{ id: string }[]>`
        INSERT INTO org_units (tenant_id, kind, name, code, created_by)
        VALUES (${ctx.tenant.id}, ${v.kind}, ${v.name}, ${v.code}, ${ctx.user.id}) RETURNING id`;
      await tx`INSERT INTO org_unit_relationships (tenant_id, child_id, parent_id, valid_from, reason, created_by)
               VALUES (${ctx.tenant.id}, ${u.id}, ${v.parentId}, ${v.validFrom}, 'Initial registration', ${ctx.user.id})`;
      // A new unit records into its parent's books (an outstation into its parish's), so it never has nowhere to post.
      // It can be moved to its own books later (Financial structure > Move a unit's books).
      const [pb] = await tx<{ financial_entity_id: string; name: string }[]>`
        SELECT m.financial_entity_id, f.name FROM org_unit_financial_entities m JOIN financial_entities f ON f.id = m.financial_entity_id
         WHERE m.org_unit_id = ${v.parentId} AND m.valid_from <= ${v.validFrom}::date AND (m.valid_to IS NULL OR m.valid_to > ${v.validFrom}::date)`;
      if (pb) {
        await tx`INSERT INTO org_unit_financial_entities (tenant_id, org_unit_id, financial_entity_id, valid_from, reason, created_by)
                 VALUES (${ctx.tenant.id}, ${u.id}, ${pb.financial_entity_id}, ${v.validFrom}, 'Records into its parent unit''s books', ${ctx.user.id})`;
      }
      books = pb?.name ?? null;
      await audit(tx, { action: "registration.org_unit.create", entityType: "org_unit", entityId: u.id,
        actorUserId: ctx.user.id, details: { ...v, books } });
    });
    revalidatePath("/registration/organisation");
    return { ok: `${v.name} registered.${books ? ` It records into ${books}'s books.` : " Its parent has no books yet: give it books under Financial structure."}` };
  } catch (e) {
    return toResult(e);
  }
}

const Transfer = z.object({
  childId: uuid, newParentId: uuid, effective: isoDate,
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(500),
});

/** Effective-dated transfer: closes the old parent link, opens a new one. History is kept. */
export async function transferOrgUnit(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Transfer.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  try {
    const ctx = await requireContext();
    // Must hold transfer authority over both the unit and its destination.
    assertCan(ctx.principal, "registration.org_transfer.approve", { orgUnitId: v.childId });
    assertCan(ctx.principal, "registration.org_transfer.approve", { orgUnitId: v.newParentId });
    await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const [old] = await tx<{ parent_id: string }[]>`
        SELECT parent_id FROM org_unit_relationships WHERE child_id = ${v.childId} AND valid_to IS NULL`;
      if (old?.parent_id === v.newParentId) throw new Error("A transfer must move the unit to a different parent");
      await tx`SELECT transfer_org_unit(${v.childId}, ${v.newParentId}, ${v.effective}, ${v.reason})`;
      await audit(tx, { action: "registration.org_unit.transfer", entityType: "org_unit", entityId: v.childId,
        actorUserId: ctx.user.id, details: { from: old?.parent_id ?? null, to: v.newParentId, effective: v.effective, reason: v.reason } });
    });
    revalidatePath("/registration/organisation");
    return { ok: "Transfer recorded. Earlier history stays with the previous parent." };
  } catch (e) {
    return toResult(e);
  }
}

const NewFund = z.object({
  financialEntityId: uuid,
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Code: 2-20 letters, digits or dashes"),
  restriction: z.enum(["unrestricted", "restricted", "designated"]),
  purpose: z.string().trim().min(3).max(500),
  permittedUses: z.string().trim().max(500).optional(),
  donorRestriction: z.string().trim().max(500).optional(),
});

export async function createFund(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = NewFund.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  if (v.restriction !== "unrestricted" && !v.permittedUses) {
    return { error: "Restricted and designated funds must state their permitted uses." };
  }
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, "registration.fund.create", { financialEntityId: v.financialEntityId });
    await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const [f] = await tx<{ id: string }[]>`
        INSERT INTO funds (tenant_id, financial_entity_id, name, code, restriction, purpose, permitted_uses,
                           donor_restriction, allows_general_allocation, created_by)
        VALUES (${ctx.tenant.id}, ${v.financialEntityId}, ${v.name}, ${v.code}, ${v.restriction}, ${v.purpose},
                ${v.permittedUses || null}, ${v.donorRestriction || null}, ${v.restriction === "unrestricted"}, ${ctx.user.id})
        RETURNING id`;
      await audit(tx, { action: "registration.fund.create", entityType: "fund", entityId: f.id, actorUserId: ctx.user.id, details: { ...v } });
    });
    revalidatePath("/registration/financial-structure");
    return { ok: `${v.name} registered.` };
  } catch (e) {
    return toResult(e);
  }
}
