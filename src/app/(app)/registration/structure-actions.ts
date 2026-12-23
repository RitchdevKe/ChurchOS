"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan } from "@/lib/rbac/authz";
import type { Tx } from "@/lib/db";
import type { ActionResult } from "@/components/ActionForm";

const PATHS = ["/registration/financial-structure", "/registration/registry"];
const PERM = "registration.financial_entity.create";
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const optional = z.string().trim().default("").transform((s) => s || null);
const firstError = (r: { success: boolean; error?: { issues: { message: string }[] } }): ActionResult | null =>
  r.success ? null : { error: r.error?.issues[0]?.message ?? "Check the form." };

/**
 * Point a unit's books at a financial entity from a date. The unit's current link is closed on that date
 * (earlier records keep the books they were kept in); history is never rewritten.
 */
async function linkBooks(tx: Tx, unitId: string, entityId: string, from: string, reason: string, by: string) {
  const [cur] = await tx<{ id: string; financial_entity_id: string; valid_from: string; entity: string }[]>`
    SELECT m.id, m.financial_entity_id, m.valid_from::text, f.name AS entity
      FROM org_unit_financial_entities m JOIN financial_entities f ON f.id = m.financial_entity_id
     WHERE m.org_unit_id = ${unitId} AND m.valid_to IS NULL`;
  const [later] = await tx`SELECT 1 FROM org_unit_financial_entities WHERE org_unit_id = ${unitId} AND valid_from > ${from}::date`;
  if (later) throw new UserError("A later change of books is already recorded for this unit.");
  if (cur) {
    if (cur.financial_entity_id === entityId) throw new UserError(`Its books are already kept by ${cur.entity}.`);
    if (from <= cur.valid_from) throw new UserError(`Choose a date after ${cur.valid_from}, when its books moved to ${cur.entity}.`);
    await tx`UPDATE org_unit_financial_entities SET valid_to = ${from} WHERE id = ${cur.id}`;
  }
  await tx`INSERT INTO org_unit_financial_entities (tenant_id, org_unit_id, financial_entity_id, valid_from, reason, created_by)
           VALUES (app_tenant_id(), ${unitId}, ${entityId}, ${from}, ${reason}, ${by})`;
  return cur?.entity ?? null;
}

const NewEntity = z.object({
  name: z.string().trim().min(3, "Enter the name of the books, e.g. St. Joseph Parish.").max(120),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Code: 2-20 letters, digits or dashes, e.g. FE-SJ."),
  entityType: z.enum(["diocesan_curia", "parish", "institution", "project", "other"], "Choose the kind of books."),
  reportingUnitId: z.string().uuid("Choose the unit the books report to."),
  legalEntityId: optional.pipe(z.string().uuid().nullable()),
  accountingBasis: optional.pipe(z.enum(["cash", "accrual", "modified_cash"]).nullable()),
  fyStartMonth: z.coerce.number().int().min(1).max(12),
  booksFrom: optional.pipe(isoDate.nullable()),
});

/** Register a set of books (a financial entity). Its chart of accounts and periods are set up in Accounting. */
export async function registerFinancialEntity(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = NewEntity.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    assertCan(ctx.principal, PERM, { orgUnitId: v.reportingUnitId });
    const [unit] = await tx<{ name: string; status: string }[]>`SELECT name, status FROM org_units WHERE id = ${v.reportingUnitId}`;
    if (!unit || unit.status !== "active") throw new UserError("The books must report to an active unit.");
    const [f] = await tx<{ id: string }[]>`
      INSERT INTO financial_entities (tenant_id, name, code, entity_type, legal_entity_id, reporting_org_unit_id,
                                      reporting_currency, accounting_basis, fy_start_month, created_by)
      VALUES (app_tenant_id(), ${v.name}, ${v.code}, ${v.entityType}, ${v.legalEntityId}, ${v.reportingUnitId},
              ${ctx.tenant.baseCurrency}, ${v.accountingBasis}, ${v.fyStartMonth}, ${ctx.user.id}) RETURNING id`;
    const [reg] = await tx<{ id: string }[]>`SELECT register_record('financial_entity', app_tenant_id(), ${f.id}, ${ctx.user.id}, ${v.reportingUnitId}) AS id`;
    const [n] = await tx<{ number: string }[]>`SELECT number FROM registrations WHERE id = ${reg.id}`;
    let moved: string | null = null;
    if (v.booksFrom) moved = await linkBooks(tx, v.reportingUnitId, f.id, v.booksFrom, `Keeps its own books (${v.name}) from ${v.booksFrom}`, ctx.user.id);
    await audit(tx, { action: "registration.financial_entity.create", entityType: "financial_entity", entityId: f.id, actorUserId: ctx.user.id,
      details: { number: n.number, ...v, moved_from: moved } });
    return `${v.name} registered as ${n.number}.` +
      (v.booksFrom ? ` ${unit.name} records into it from ${v.booksFrom}${moved ? ` (until then, ${moved})` : ""}.` : "") +
      " Next: set up its chart of accounts and open its year in Accounting.";
  });
}

const Move = z.object({
  unitId: z.string().uuid("Choose the unit."),
  entityId: z.string().uuid("Choose the books."),
  effective: isoDate,
  reason: z.string().trim().min(5, "Give a reason (at least 5 characters).").max(300),
});

/** Move a unit's books (for example an outstation that becomes a parish with its own books). */
export async function moveUnitBooks(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Move.safeParse(Object.fromEntries(form));
  const bad = firstError(r);
  if (bad) return bad;
  const v = r.data!;
  return settingsAction(PERM, PATHS, async (ctx, tx) => {
    assertCan(ctx.principal, PERM, { orgUnitId: v.unitId });
    const [x] = await tx<{ unit: string; entity: string; status: string }[]>`
      SELECT (SELECT name FROM org_units WHERE id = ${v.unitId}) AS unit, f.name AS entity, f.status FROM financial_entities f WHERE f.id = ${v.entityId}`;
    if (!x?.unit) throw new UserError("That unit does not exist.");
    if (x.status !== "active") throw new UserError(`${x.entity} is not active.`);
    const from = await linkBooks(tx, v.unitId, v.entityId, v.effective, v.reason, ctx.user.id);
    await audit(tx, { action: "registration.financial_entity.move_books", entityType: "org_unit", entityId: v.unitId, actorUserId: ctx.user.id,
      details: { ...v, from } });
    return `${x.unit} records into ${x.entity} from ${v.effective}.${from ? ` Earlier records stay in ${from}.` : ""}`;
  });
}
