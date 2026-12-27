"use server";

import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError } from "@/lib/rbac/authz";
import { canOnEntity } from "@/lib/accounting/queries";
import { mappingsFor, postSourceJournal } from "@/lib/accounting/post-source";
import { booksOf } from "@/lib/finance/invoices";
import { premiumJournal, premiumKeyLabel, unpostedPremiums } from "@/lib/finance/premium-posting";
import type { ActionResult } from "@/components/ActionForm";

const POST = "accounting.journal.post";

export async function postPremium(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return settingsAction(POST, ["/finance/payables", "/fleet/insurance", "/accounting/journals"], async (ctx, tx) => {
    const [lock] = /^[0-9a-f-]{36}$/i.test(id) ? await tx`SELECT 1 FROM insurance_payments WHERE id = ${id} FOR UPDATE` : [];
    const [x] = lock ? await unpostedPremiums(tx, { id }) : [];
    if (!x) throw new UserError("That payment is void or already in the books.");
    const e = x.entity_id ? await booksOf(tx, x.entity_id) : null;
    if (!e) throw new UserError("That vehicle has no books. Set them on the vehicle's page.");
    if (!canOnEntity(ctx.principal, POST, e)) throw new ForbiddenError(POST);
    const text = `Insurance ${x.registration_no}: ${x.insurer}, policy ${x.policy_number}`;
    const built = premiumJournal({ method: x.method, amount: BigInt(x.amount_minor), text, orgUnitId: e.reporting_org_unit_id }, await mappingsFor(tx, e.id, "fleet_insurance"));
    if ("missing" in built) throw new UserError(`${e.name} does not say which account to use for ${built.missing.map(premiumKeyLabel).join(" and ")}. Set it under Accounts > Chart of accounts > Posting mappings.`);
    const j = await postSourceJournal(tx, { entityId: e.id, entityName: e.name, date: x.paid_on, module: "fleet_insurance", recordId: id, memo: text, evidence: x.reference, lines: built.lines, userId: ctx.user.id });
    await tx`UPDATE insurance_payments SET financial_entity_id = ${e.id}, journal_id = ${j.id}, posted_at = now(), posted_by = ${ctx.user.id} WHERE id = ${id}`;
    await audit(tx, { action: "fleet.insurance.payment_post", entityType: "insurance_payments", entityId: id, actorUserId: ctx.user.id, details: { journal: j.number, amount_minor: x.amount_minor } });
    return `Entered in the books as ${j.number}.`;
  });
}
