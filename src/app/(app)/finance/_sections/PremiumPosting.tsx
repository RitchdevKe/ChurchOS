import { SIDES } from "@/lib/finance/invoices";
import { unpostedPremiums } from "@/lib/finance/premium-posting";
import { PAYMENT_METHODS } from "@/lib/fleet/premiums";
import { kes } from "@/lib/fleet/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Card, NoAccess, SectionIntro, btnMint, fmtDate } from "@/components/ui";
import { BooksPicker, NoBooks, booksCtx } from "@/app/(app)/accounting/_sections/common";
import { postPremium } from "../premium-actions";

export async function PremiumPostingSection({ fe }: { fe?: string }) {
  const { run, entities, entity, may } = await booksCtx(fe, SIDES.payable.view);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const rows = await run((tx) => unpostedPremiums(tx, { entityId: entity.id }));
  const canPost = may("accounting.journal.post");
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={SIDES.payable.base} tab="premiums" />
      <SectionIntro text="Vehicle insurance premiums already paid but not yet in the books. A vehicle with no books of its own appears under the diocesan curia." />
      {!rows.length ? <Card><p className="text-sm text-ink/70">Every premium payment is in the books.</p></Card> : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {rows.map((x) => (
            <li key={x.id} className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm">
              <div className="flex justify-between gap-3"><p className="font-black text-ocean">{x.registration_no}</p><p className="font-black tabular-nums text-ocean">{kes(x.amount_minor)}</p></div>
              <p className="text-sm text-ink/75">{x.insurer}, {x.policy_number}</p>
              <p className="mb-3 text-xs text-ink/65">Paid {fmtDate(x.paid_on)}, {PAYMENT_METHODS[x.method]}, {x.reference}</p>
              {canPost && <ActionForm action={postPremium.bind(null, x.id)} submitLabel="Enter in the books" submitClassName={btnMint} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
