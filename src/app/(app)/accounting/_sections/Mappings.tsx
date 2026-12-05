import { postableAccounts, fundsAndUnits } from "@/lib/accounting/queries";
import { collectionMappings, listCategories } from "@/lib/collections/queries";
import { METHODS } from "@/lib/collections/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Card, NoAccess, SectionIntro, inputCls } from "@/components/ui";
import { saveCollectionMappings } from "@/app/(app)/finance/actions";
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
  }));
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
    </div>
  );
}
