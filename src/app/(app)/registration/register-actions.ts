"use server";

import { UserError } from "@/lib/actions-util";
import { assertCan } from "@/lib/rbac/authz";
import { settingsAction } from "@/lib/settings/run";
import { REGISTRATION_ID, type PartnerKind } from "@/lib/registration-registers";

export async function registerBankAccount(_previous: unknown, form: FormData) {
  return settingsAction("registration.bank_account.create", "/registration/financial-structure", async (ctx, tx) => {
    const ledger = String(form.get("ledger") ?? "");
    const label = String(form.get("label") ?? "").trim();
    const bank = String(form.get("bank") ?? "").trim();
    const last4 = String(form.get("last4") ?? "").trim();
    if (!REGISTRATION_ID.test(ledger)) throw new UserError("Select a bank ledger account.");
    if (label.length < 2 || label.length > 120 || bank.length < 2 || bank.length > 120)
      throw new UserError("Enter an account label and bank name between 2 and 120 characters.");
    if (!/^[0-9]{4}$/.test(last4)) throw new UserError("Enter exactly the last four digits of the account number.");
    const [account] = await tx<{ entity: string; unit: string }[]>`
      SELECT e.id AS entity, e.reporting_org_unit_id AS unit
        FROM ledger_accounts a JOIN financial_entities e ON e.id = a.financial_entity_id
       WHERE a.id = ${ledger} AND a.account_type = 'asset' AND a.subtype = 'bank'
         AND a.is_postable AND a.status = 'active' AND e.status = 'active' FOR SHARE OF a, e`;
    if (!account) throw new UserError("Select an active, postable bank ledger account.");
    const target = { financialEntityId: account.entity, orgUnitId: account.unit };
    assertCan(ctx.principal, "registration.bank_account.view", target);
    assertCan(ctx.principal, "registration.bank_account.create", target);
    const [saved] = await tx`
      INSERT INTO registration_bank_accounts (tenant_id, financial_entity_id, ledger_account_id, owner_id, label, bank_name, account_last4)
      VALUES (${ctx.tenant.id}, ${account.entity}, ${ledger}, ${ctx.user.id}, ${label}, ${bank}, ${last4})
      ON CONFLICT (tenant_id, ledger_account_id) DO NOTHING RETURNING id`;
    if (!saved) throw new UserError("This ledger account already has a bank registration.");
    return "Bank account registered.";
  });
}

export async function registerPartner(kind: PartnerKind, _previous: unknown, form: FormData) {
  return settingsAction("registration.partner.create", "/registration/partners", async (ctx, tx) => {
    if (kind !== "supplier" && kind !== "donor") throw new UserError("Choose a supplier or donor register.");
    const registration = String(form.get("subject") ?? "");
    const purpose = String(form.get("purpose") ?? "").trim();
    if (!REGISTRATION_ID.test(registration)) throw new UserError("Select a registered person or legal entity.");
    if (purpose.length < 2 || purpose.length > 200) throw new UserError("Enter a purpose between 2 and 200 characters.");
    const [subject] = await tx<{ kind: "person" | "legal_entity"; record_id: string; owner_org_unit_id: string }[]>`
      SELECT kind, record_id, owner_org_unit_id FROM registrations
       WHERE id = ${registration} AND kind IN ('person', 'legal_entity') AND status = 'active' FOR SHARE`;
    if (!subject) throw new UserError("Select an active registration.");
    const target = { orgUnitId: subject.owner_org_unit_id };
    assertCan(ctx.principal, "registration.partner.create", target);
    assertCan(ctx.principal, "registration.partner.view", target);
    assertCan(ctx.principal, `registration.${subject.kind}.view`, target);
    const [saved] = await tx`
      INSERT INTO registration_partners (tenant_id, kind, person_id, legal_entity_id, owner_id, purpose)
      VALUES (${ctx.tenant.id}, ${kind}, ${subject.kind === "person" ? subject.record_id : null},
              ${subject.kind === "legal_entity" ? subject.record_id : null}, ${ctx.user.id}, ${purpose})
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!saved) throw new UserError(`This record is already registered as a ${kind}.`);
    return kind === "supplier" ? "Supplier registered." : "Donor registered.";
  });
}
