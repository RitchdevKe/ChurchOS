import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { todayIn } from "@/lib/fleet/queries";
import { entitiesFor, canOnEntity, type Entity } from "@/lib/accounting/queries";
import { money } from "@/lib/accounting/catalog";

/**
 * Signed-in context plus the books (financial entities) this person may see
 * for `permission`, and the selected one (?fe=, else the first). Every
 * accounting page works on one set of books at a time.
 */
export async function booksCtx(fe: string | undefined, permission = "accounting.journal.view") {
  const ctx = await requireContext();
  const run = <T,>(fn: (tx: Tx) => Promise<T>) => withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, fn);
  const entities = await run((tx) => entitiesFor(tx, ctx.principal, permission));
  const entity = entities.find((e) => e.id === fe) ?? entities[0] ?? null;
  const may = (perm: string) => !!entity && canOnEntity(ctx.principal, perm, entity);
  return { ctx, run, entities, entity, may, today: todayIn(ctx.tenant.timezone) };
}

/** Chips to switch books, keeping the current page and tab. */
export function BooksPicker({ entities, current, base, tab, extra = "" }: {
  entities: Entity[]; current: Entity; base: string; tab?: string; extra?: string;
}) {
  if (entities.length < 2) {
    return <p className="mb-4 text-sm text-ink/70">Books: <strong className="text-ocean">{current.name}</strong></p>;
  }
  return (
    <nav aria-label="Books" className="mb-4 flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-bold uppercase tracking-wider text-ocean/70">Books</span>
      {entities.map((e) => {
        const on = e.id === current.id;
        return (
          <Link key={e.id} href={`${base}?${tab ? `tab=${tab}&` : ""}fe=${e.id}${extra}`} aria-current={on ? "true" : undefined}
            className={`rounded-full border-2 px-3 py-1 text-xs font-bold transition ${on ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean hover:border-ocean/40"}`}>
            {e.name}
          </Link>
        );
      })}
    </nav>
  );
}

export function NoBooks() {
  return (
    <div className="rounded-2xl border border-ice-200 bg-white p-5 text-sm text-ink/70">
      No books (financial entities) are in your scope for this. A Diocesan administrator registers financial entities under
      Registration &gt; Financial structure and assigns accounting roles.
    </div>
  );
}

/** Right-aligned amount cell content; negatives in brackets. */
export const Amt = ({ v, blankZero = false }: { v: string | bigint | null | undefined; blankZero?: boolean }) =>
  <span className="tabular-nums">{money(v, { blankZero })}</span>;
