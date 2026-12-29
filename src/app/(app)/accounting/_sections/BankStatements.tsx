import Link from "next/link";
import { Badge, Card, btnPrimary, fmtDate } from "@/components/ui";
import { BANK_CREATE, BANK_PATH, BANK_VIEW, STATEMENT_STATUS, bankAccounts, statements } from "@/lib/accounting/bank";
import { Amt, BooksPicker, NoBooks, booksCtx } from "./common";

/** Money in or out as the bank shows it: a sign and a word, never colour alone. */
export function Flow({ v }: { v: string | bigint }) {
  const n = BigInt(v), out = n < 0n;
  return (
    <span className="shrink-0 text-right">
      <span className="block font-extrabold tabular-nums text-ocean"><Amt v={out ? -n : n} /></span>
      <span className="block text-xs text-ink/65">{out ? "Money out" : "Money in"}</span>
    </span>
  );
}

export async function BankStatementsSection({ fe }: { fe?: string }) {
  const { ctx, run, entities, entity, may, today } = await booksCtx(fe, BANK_VIEW);
  if (!entity) return <NoBooks />;
  const d = await run(async (tx) => ({ accounts: await bankAccounts(tx, entity.id, today), list: await statements(tx, ctx.principal, { entityId: entity.id }) }));
  return (
    <>
      <BooksPicker entities={entities} current={entity} base={BANK_PATH} />
      <div className="space-y-5">
        {!d.accounts.length && (
          <Card><p className="text-sm text-ink/80">{entity.name} has no bank account registered yet. Add it under <Link href="/registration/financial-structure" className="font-bold text-ocean underline">Financial structure</Link>, Bank accounts.</p></Card>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {d.accounts.map((a) => (
            <Card key={a.id}>
              <h2 className="text-lg font-black text-ocean">{a.label}</h2>
              <p className="text-sm text-ink/70">{a.bank_name}, ending {a.account_last4}</p>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs text-ink/65">In the books today</dt><dd className="font-bold tabular-nums"><Amt v={a.book_minor} /></dd></div>
                <div><dt className="text-xs text-ink/65">{a.last_to ? `At the bank, ${fmtDate(a.last_to)}` : "At the bank"}</dt><dd className="font-bold tabular-nums">{a.last_to ? <Amt v={a.last_closing} /> : "No statement yet"}</dd></div>
              </dl>
              {may(BANK_CREATE) && <Link href={`${BANK_PATH}/load?account=${a.id}&fe=${entity.id}`} className={`${btnPrimary} mt-4 w-full sm:w-auto`}>Load a statement</Link>}
            </Card>
          ))}
        </div>
        {d.accounts.length > 0 && (
          <Card title="Statements">
            {!d.list.length ? <p className="text-sm text-ink/70">No statements loaded yet.</p> : (
              <ul className="divide-y divide-ice-200">
                {d.list.map((s) => (
                  <li key={s.id}>
                    <Link href={`${BANK_PATH}/${s.id}`} className="flex flex-wrap items-center justify-between gap-2 py-3 hover:bg-ice-50">
                      <span className="min-w-0">
                        <span className="block font-bold text-ocean">{fmtDate(s.from_date)} to {fmtDate(s.to_date)}</span>
                        <span className="block text-xs text-ink/70">{s.account}{s.status === "open" ? `, ${s.matched} of ${s.lines} matched` : ""}</span>
                      </span>
                      <Badge tone={STATEMENT_STATUS[s.status].tone}>{STATEMENT_STATUS[s.status].label}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
