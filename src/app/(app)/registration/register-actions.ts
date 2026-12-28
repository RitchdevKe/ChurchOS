"use server";

import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan, scopeFor } from "@/lib/rbac/authz";
import { settingsAction } from "@/lib/settings/run";
import { PARTNER_KINDS, PARTY_USES, REGISTRATION_ID, chosenParty, isPartnerKind, type PartyUse } from "@/lib/registration-registers";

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

export async function registerPartner(_previous: unknown, form: FormData) {
  return settingsAction("registration.partner.create", "/registration/partners", async (ctx, tx) => {
    const kind = String(form.get("kind") ?? "");
    if (!isPartnerKind(kind)) throw new UserError("Choose what they are.");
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
    if (!saved) throw new UserError(`Already registered as: ${PARTNER_KINDS[kind]}.`);
    return `Registered as: ${PARTNER_KINDS[kind]}.`;
  });
}

/** One form: registers the organisation and what it does. The database gives it a registration number, an owning unit and a steward. */
export async function registerOrganisation(_previous: unknown, form: FormData) {
  return settingsAction("registration.partner.create", ["/registration/partners", "/registration/registry"], async (ctx, tx) => {
    const name = String(form.get("name") ?? "").trim().replace(/\s+/g, " ");
    const kind = String(form.get("kind") ?? ""), purpose = String(form.get("purpose") ?? "").trim(), ref = String(form.get("ref") ?? "").trim();
    if (name.length < 2 || name.length > 160) throw new UserError("Enter a name between 2 and 160 characters.");
    if (!isPartnerKind(kind)) throw new UserError("Choose what they are.");
    if (purpose.length < 2 || purpose.length > 200) throw new UserError("Say what they provide, between 2 and 200 characters.");
    if (ref.length > 60) throw new UserError("The registration number is too long.");
    // Two people registering the same name at once would otherwise both pass the check below.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.tenant.id + ":organisation"}, 0))`;
    const [same] = await tx<{ id: string; name: string }[]>`
      SELECT id, name FROM legal_entities
       WHERE lower(name) = lower(${name}) OR (${ref} <> '' AND lower(registration_ref) = lower(${ref})) LIMIT 1`;
    let id = same?.id;
    if (same && same.name.toLowerCase() !== name.toLowerCase()) throw new UserError(`That registration number belongs to ${same.name}.`);
    if (!id) {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO legal_entities (tenant_id, name, kind, registration_ref, created_by)
        VALUES (${ctx.tenant.id}, ${name}, 'other', ${ref || null}, ${ctx.user.id}) RETURNING id`;
      id = row.id;
    }
    const [saved] = await tx`
      INSERT INTO registration_partners (tenant_id, kind, legal_entity_id, owner_id, purpose)
      VALUES (${ctx.tenant.id}, ${kind}, ${id}, ${ctx.user.id}, ${purpose}) ON CONFLICT DO NOTHING RETURNING id`;
    if (!saved) throw new UserError(`${name} is already registered as: ${PARTNER_KINDS[kind]}.`);
    await audit(tx, { action: "registration.partner.create", entityType: "legal_entity", entityId: id, actorUserId: ctx.user.id, details: { name, kind } });
    return same ? `${same.name} was already registered; now also listed as: ${PARTNER_KINDS[kind]}.` : `${name} registered.`;
  });
}

/** Link every older record that has this typed name to one registered organisation. The typed name stays as history. */
export async function linkTypedName(use: PartyUse, name: string, _previous: unknown, form: FormData) {
  return settingsAction("registration.partner.create", "/registration/registry", async (ctx, tx) => {
    if (!Object.hasOwn(PARTY_USES, use)) throw new UserError("Choose a record type.");
    const def = PARTY_USES[use];
    // This touches records across the diocese, so a parish role is not enough.
    if (scopeFor(ctx.principal, "registration.registry.view") !== "all") throw new UserError("Only a diocesan role can link older records.");
    assertCan(ctx.principal, def.view);
    const value = String(form.get("party") ?? ""), column = tx(def.column);
    let n: number, to: string;
    if (value === "self" && use === "welfare_expenses") {
      n = (await tx`UPDATE welfare_expenses e SET party_id = r.id FROM registrations r
                      WHERE r.kind = 'person' AND r.record_id = e.person_id AND e.party_id IS NULL AND e.payee = ${name}`).count;
      to = "the person each bill is for";
    } else {
      const party = await chosenParty(tx, use, value);
      n = (await tx`UPDATE ${tx(use)} SET party_id = ${party.id} WHERE party_id IS NULL AND ${column} = ${name}`).count;
      to = party.name;
    }
    if (!n) throw new UserError("Those records are already linked.");
    await audit(tx, { action: "registration.partner.link", entityType: use, entityId: null, actorUserId: ctx.user.id, details: { name, to, records: n } });
    return `${n} ${n === 1 ? "record" : "records"} linked to ${to}.`;
  });
}
