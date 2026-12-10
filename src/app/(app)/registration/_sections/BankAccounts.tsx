import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { Card, NoAccess, Table, Td, inputCls, labelCls } from "@/components/ui";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, entityFilter } from "@/lib/rbac/authz";
import { registerBankAccount } from "../register-actions";
import { RegistrationForm } from "./RegistrationLayout";

export default async function BankAccounts() {
  const ctx = await requireContext();
  const view = entityFilter(ctx.principal, "registration.bank_account.view");
  if (!view.any) return <NoAccess />;
  const { accounts, ledger } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    accounts: await tx<{ id: string; label: string; bank_name: string; account_last4: string; owner: string;
      entity: string; entity_id: string; unit_id: string; ledger_id: string; code: string; ledger_name: string }[]>`
      SELECT b.id, b.label, b.bank_name, b.account_last4, u.display_name AS owner,
             e.name AS entity, e.id AS entity_id, e.reporting_org_unit_id AS unit_id,
             a.id AS ledger_id, a.code, a.name AS ledger_name
        FROM registration_bank_accounts b
        JOIN users u ON u.id = b.owner_id
        JOIN financial_entities e ON e.id = b.financial_entity_id
        JOIN ledger_accounts a ON a.id = b.ledger_account_id
       WHERE ${view.all} OR e.reporting_org_unit_id = ANY(${view.units}::uuid[]) OR e.id = ANY(${view.entities}::uuid[])
       ORDER BY e.name, b.label`,
    ledger: await tx<{ id: string; code: string; name: string; entity: string; entity_id: string; unit_id: string }[]>`
      SELECT a.id, a.code, a.name, e.name AS entity, e.id AS entity_id, e.reporting_org_unit_id AS unit_id
        FROM ledger_accounts a JOIN financial_entities e ON e.id = a.financial_entity_id
       WHERE a.account_type = 'asset' AND a.subtype = 'bank' AND a.is_postable
         AND a.status = 'active' AND e.status = 'active'
         AND (${view.all} OR e.reporting_org_unit_id = ANY(${view.units}::uuid[]) OR e.id = ANY(${view.entities}::uuid[]))
         AND NOT EXISTS (SELECT 1 FROM registration_bank_accounts b WHERE b.ledger_account_id = a.id)
       ORDER BY e.name, a.code`,
  }));
  const creatable = ledger.filter((a) => can(ctx.principal, "registration.bank_account.create", {
    financialEntityId: a.entity_id, orgUnitId: a.unit_id,
  }));
  return (
    <div className={`grid items-start gap-5 ${creatable.length ? "xl:grid-cols-[minmax(0,1fr)_22rem]" : ""}`}>
      <Card title="Bank account register" className="order-last min-w-0 xl:order-first">
        <Table head={["Account", "Bank", "Books", "Ledger account", "Owner"]} empty="No bank accounts in your scope.">
          {accounts.map((b) => (
            <tr key={b.id}>
              <Td className="font-semibold text-ocean">{b.label}<div className="font-mono text-xs text-ink/65">Ending {b.account_last4}</div></Td>
              <Td>{b.bank_name}</Td><Td>{b.entity}</Td>
              <Td>{can(ctx.principal, "accounting.journal.view", { financialEntityId: b.entity_id, orgUnitId: b.unit_id })
                ? <Link className="font-semibold text-ocean underline" href={`/accounting/chart-of-accounts/${b.ledger_id}`}>{b.code} · {b.ledger_name}</Link>
                : `${b.code} · ${b.ledger_name}`}</Td>
              <Td>{b.owner}</Td>
            </tr>
          ))}
        </Table>
        {can(ctx.principal, "registration.bank_account.create") && !creatable.length &&
          <p className="mt-3 text-sm text-ink/70">A new registration needs an unused, active bank ledger account in Accounting.</p>}
      </Card>
      {creatable.length > 0 && (
        <RegistrationForm title="Register a bank account">
          <ActionForm action={registerBankAccount} submitLabel="Register bank account">
            <div><label className={labelCls} htmlFor="ledger">Bank ledger account</label>
              <select id="ledger" name="ledger" className={inputCls} required defaultValue="">
                <option value="" disabled>Select an account</option>
                {creatable.map((a) => <option key={a.id} value={a.id}>{a.entity} · {a.code} {a.name}</option>)}
              </select></div>
            <div><label className={labelCls} htmlFor="label">Account label</label><input id="label" name="label" className={inputCls} required minLength={2} maxLength={120} /></div>
            <div><label className={labelCls} htmlFor="bank">Bank name</label><input id="bank" name="bank" className={inputCls} required minLength={2} maxLength={120} /></div>
            <div><label className={labelCls} htmlFor="last4">Last four digits</label><input id="last4" name="last4" className={inputCls} required pattern="[0-9]{4}" maxLength={4} inputMode="numeric" /></div>
            <p className="text-sm text-ink/70">Owner <strong>{ctx.user.displayName}</strong></p>
          </ActionForm>
        </RegistrationForm>
      )}
    </div>
  );
}
