import { postableAccounts, fundsAndUnits } from "@/lib/accounting/queries";
import { collectionMappings, listCategories } from "@/lib/collections/queries";
import { METHODS } from "@/lib/collections/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Card, NoAccess, SectionIntro, inputCls } from "@/components/ui";
import { saveCollectionMappings } from "@/app/(app)/finance/actions";
import { saveSourceMappings } from "@/app/(app)/accounting/mapping-actions";
import { LEASE_INCOME_KEYS, LEASE_METHOD_KEYS, WELFARE_METHOD_KEYS } from "@/lib/accounting/source-posting";
import { EDUCATION_CATEGORIES, HEALTH_CATEGORIES, PAYMENT_METHODS as WELFARE_METHODS } from "@/lib/welfare/catalog";
import { PAYMENT_METHODS as PREMIUM_METHODS } from "@/lib/fleet/premiums";
import { RECEIPT_METHODS } from "@/lib/fleet/leasing";
import { BooksPicker, NoBooks, booksCtx } from "./common";

const BASE = "/accounting/chart-of-accounts";

/** Where each module's records post in these books. Collections first; expenditure and payroll follow. */
export async function MappingsSection({ fe }: { fe?: string }) {
  const { run, entities, entity, may } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const data = await run(async (tx) => ({
    accounts: await postableAccounts(tx, entity.id),
    funds: (await fundsAndUnits(tx, entity.id)).funds,
    categories: await listCategories(tx),
    mappings: await collectionMappings(tx, entity.id),
    others: await tx<{ source_module: string; mapping_key: string; account_id: string; fund_id: string | null }[]>`
      SELECT source_module, mapping_key, account_id, fund_id FROM posting_mappings
       WHERE financial_entity_id = ${entity.id} AND source_module IN ('welfare', 'fleet_leasing', 'receivables', 'payables', 'fleet_insurance')`,
  }));
  const other = (module: string) => new Map(data.others.filter((m) => m.source_module === module).map((m) => [m.mapping_key, m]));
  const wmap = other("welfare"), lmap = other("fleet_leasing"), imap = other("fleet_insurance");
  const liabilities = data.accounts.filter((a) => a.account_type === "liability");
  const expenseAccts = data.accounts.filter((a) => ["expense", "asset"].includes(a.account_type));
  const canEdit = may("accounting.account.configure");
  const map = new Map(data.mappings.map((m) => [m.mapping_key, m]));
  const assets = data.accounts.filter((a) => a.account_type === "asset");
  const credits = data.accounts.filter((a) => ["income", "liability", "net_assets"].includes(a.account_type));
  const unmapped = [...Object.keys(METHODS).map((m) => `method:${m}`), ...data.categories.map((c) => `category:${c.code}`)].filter((k) => !map.has(k)).length;
  type Acc = { id: string; code: string; name: string };
  const sel = (name: string, options: Acc[], value?: string) => (
    <select name={name} defaultValue={value ?? ""} disabled={!canEdit} aria-label={name} className={inputCls}>
      <option value="">Not mapped</option>
      {options.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
    </select>
  );
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="mappings" />
      <SectionIntro text="Posting mappings tell Church OS which accounts to use when other modules post to these books, so nobody types journal lines for routine work. A verified collection debits the account for how the money was received and credits the account for each category. Changes apply to future postings only." />
      {data.accounts.length === 0 ? <Card><p className="text-sm text-ink/70">Set up the chart of accounts first.</p></Card> : (
        <ActionForm action={saveCollectionMappings.bind(null, entity.id)} submitLabel="Save mappings" resetOnSuccess={false} readOnly={!canEdit} className="space-y-5">
          {unmapped > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">{unmapped} item(s) not mapped: collections using them cannot post yet.</p>}
          <Card title="Collections: money received (debit)">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              {Object.entries(METHODS).map(([m, label]) => (
                <div key={m}>
                  <p className="mb-1 text-xs font-bold uppercase tracking-wider text-ocean/80">{label}</p>
                  {sel(`map[method:${m}]`, assets, map.get(`method:${m}`)?.account_id)}
                </div>
              ))}
            </div>
          </Card>
          <Card title="Collections: categories (credit)">
            <div className="overflow-x-auto rounded-xl border border-ice-200">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-ocean text-xs uppercase tracking-wider text-white">
                  <tr><th className="px-3 py-2">Category</th><th className="px-3 py-2">Account</th><th className="px-3 py-2">Fund</th></tr>
                </thead>
                <tbody className="divide-y divide-ice-200 bg-white">
                  {data.categories.map((c) => {
                    const k = `category:${c.code}`;
                    return (
                      <tr key={c.id}>
                        <td className="px-3 py-2 font-semibold">{c.name}<div className="font-mono text-xs font-normal text-ink/50">{c.code}</div></td>
                        <td className="px-3 py-2">{sel(`map[${k}]`, credits, map.get(k)?.account_id)}</td>
                        <td className="px-3 py-2">
                          {c.fund_code ? <span className="text-xs text-ink/70">Always the {c.fund_code} fund (set by the Diocese)</span> : (
                            <select name={`fund[${k}]`} defaultValue={map.get(k)?.fund_id ?? ""} disabled={!canEdit} aria-label={`${c.name} fund`} className={inputCls}>
                              <option value="">No fund</option>
                              {data.funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                            </select>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-ink/60">Use a liability account for money held for someone else, such as Peter&apos;s Pence held for remittance to the Diocese.</p>
          </Card>
        </ActionForm>
      )}
      {data.accounts.length > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Invoices: what customers owe">
            <p className="mb-3 text-sm text-ink/70">Approved invoices are added to this account and money received is taken off it.</p>
            <ActionForm action={saveSourceMappings.bind(null, "receivables", entity.id)} submitLabel="Save" resetOnSuccess={false} readOnly={!canEdit}>{sel("map[control:account]", assets, other("receivables").get("control:account")?.account_id)}</ActionForm>
          </Card>
          <Card title="Bills: what we owe suppliers">
            <p className="mb-3 text-sm text-ink/70">Approved bills are added to this account and payments are taken off it.</p>
            <ActionForm action={saveSourceMappings.bind(null, "payables", entity.id)} submitLabel="Save" resetOnSuccess={false} readOnly={!canEdit}>{sel("map[control:account]", liabilities, other("payables").get("control:account")?.account_id)}</ActionForm>
          </Card>
        </div>
      )}
      {data.accounts.length > 0 && (
        <ActionForm action={saveSourceMappings.bind(null, "fleet_insurance", entity.id)} submitLabel="Save insurance mappings" resetOnSuccess={false} readOnly={!canEdit}>
          <Card title="Vehicle insurance: premiums paid">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <div><p className="mb-1 text-xs font-bold uppercase tracking-wider text-ocean/80">Premium cost</p>{sel("map[category:premium]", expenseAccts, imap.get("category:premium")?.account_id)}</div>
              {Object.entries(PREMIUM_METHODS).map(([m, label]) => (
                <div key={m}><p className="mb-1 text-xs font-bold uppercase tracking-wider text-ocean/80">Paid by {label}</p>{sel(`map[method:${m}]`, m === "premium_finance" ? liabilities : assets, imap.get(`method:${m}`)?.account_id)}</div>
              ))}
            </div>
          </Card>
        </ActionForm>
      )}
      {data.accounts.length > 0 && (
        <ActionForm action={saveSourceMappings.bind(null, "welfare", entity.id)} submitLabel="Save welfare mappings" resetOnSuccess={false} readOnly={!canEdit} className="space-y-5">
          <Card title="Welfare: paid expenses">
            <p className="mb-3 text-sm text-ink/70">A paid welfare expense debits the account for its category (in KES, at the bill&apos;s rate) and credits the account it was paid from. What a sponsor or scheme pays directly is not posted.</p>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              {WELFARE_METHOD_KEYS.map((m) => (
                <div key={m}><p className="mb-1 text-xs font-bold uppercase tracking-wider text-ocean/80">Paid by {WELFARE_METHODS[m]}</p>{sel(`map[method:${m}]`, assets, wmap.get(`method:${m}`)?.account_id)}</div>
              ))}
            </div>
            <div className="mt-4 overflow-x-auto rounded-xl border border-ice-200">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-ocean text-xs uppercase tracking-wider text-white"><tr><th className="px-3 py-2">Category</th><th className="px-3 py-2">Account</th><th className="px-3 py-2">Fund</th></tr></thead>
                <tbody className="divide-y divide-ice-200 bg-white">
                  {Object.entries({ ...EDUCATION_CATEGORIES, ...HEALTH_CATEGORIES }).map(([c, label]) => {
                    const k = `category:${c}`;
                    return (
                      <tr key={c}>
                        <td className="px-3 py-2 font-semibold">{label}<div className="text-xs font-normal text-ink/50">{c in EDUCATION_CATEGORIES ? "Education" : "Health"}</div></td>
                        <td className="px-3 py-2">{sel(`map[${k}]`, expenseAccts, wmap.get(k)?.account_id)}</td>
                        <td className="px-3 py-2">
                          <select name={`fund[${k}]`} defaultValue={wmap.get(k)?.fund_id ?? ""} disabled={!canEdit} aria-label={`${label} fund`} className={inputCls}>
                            <option value="">No fund</option>
                            {data.funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </ActionForm>
      )}
      {data.accounts.length > 0 && (
        <ActionForm action={saveSourceMappings.bind(null, "fleet_leasing", entity.id)} submitLabel="Save leasing mappings" resetOnSuccess={false} readOnly={!canEdit} className="space-y-5">
          <Card title="Fleet leasing: closed leases">
            <p className="mb-3 text-sm text-ink/70">A closed lease debits the accounts its money came into (net of refunds) and credits lease income. Use a separate account, or a fund, for vehicles an association holds, so the association&apos;s money stays apart from the Diocese&apos;s.</p>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              {LEASE_METHOD_KEYS.map((m) => (
                <div key={m}><p className="mb-1 text-xs font-bold uppercase tracking-wider text-ocean/80">Received by {RECEIPT_METHODS[m]}</p>{sel(`map[method:${m}]`, assets, lmap.get(`method:${m}`)?.account_id)}</div>
              ))}
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {Object.entries(LEASE_INCOME_KEYS).map(([k, label]) => (
                <div key={k} className="rounded-xl border border-ice-200 bg-white p-3">
                  <p className="mb-2 text-sm font-bold">Income: {label.toLowerCase()}</p>
                  {sel(`map[income:${k}]`, credits, lmap.get(`income:${k}`)?.account_id)}
                  <select name={`fund[income:${k}]`} defaultValue={lmap.get(`income:${k}`)?.fund_id ?? ""} disabled={!canEdit} aria-label={`Fund for ${label}`} className={`${inputCls} mt-2`}>
                    <option value="">No fund</option>
                    {data.funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </Card>
        </ActionForm>
      )}
    </div>
  );
}
