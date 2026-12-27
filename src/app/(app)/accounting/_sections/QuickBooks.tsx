import { isDate } from "@/lib/finance/calc";
import { journalsForExport } from "@/lib/accounting/export-query";
import { blockers, splitJournals } from "@/lib/accounting/quickbooks-export";
import { Card, Field, NoAccess, SectionIntro, btnGhost, btnPrimary } from "@/components/ui";
import { BooksPicker, NoBooks, booksCtx } from "./common";

export async function QuickBooksSection({ fe, from, to }: { fe?: string; from?: string; to?: string }) {
  const { run, entities, entity, today } = await booksCtx(fe, "accounting.journal.export");
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const end = to && isDate(to) ? to : today, start = from && isDate(from) && from <= end ? from : `${end.slice(0, 7)}-01`;
  const js = await run((tx) => journalsForExport(tx, entity.id, start, end));
  const parts = splitJournals(js).length, bad = blockers(js);
  const href = (format: string, part = 1) => `/api/accounting/quickbooks?fe=${entity.id}&from=${start}&to=${end}&format=${format}&part=${part}`;
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base="/accounting/journals" tab="quickbooks" />
      <SectionIntro text="Take posted entries to QuickBooks. Invoices, bills and payments are included as their journal entries, so do not enter them there again. To bring a chart of accounts from QuickBooks, use Chart of accounts." />
      <Card title="Choose the dates">
        <form className="grid gap-3 sm:grid-cols-3 sm:items-end">
          <input type="hidden" name="tab" value="quickbooks" /><input type="hidden" name="fe" value={entity.id} />
          <Field label="From" name="from" type="date" required defaultValue={start} /><Field label="To" name="to" type="date" required defaultValue={end} />
          <button className={btnGhost}>Show</button>
        </form>
        <p className="mt-4 text-lg font-black text-ocean">{js.length} posted {js.length === 1 ? "entry" : "entries"}</p>
      </Card>
      {bad.length > 0 && <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">QuickBooks may refuse {bad.slice(0, 8).join(", ")}{bad.length > 8 ? ` and ${bad.length - 8} more` : ""}: they use a customer or supplier account without a single name. Enter those by hand.</p>}
      {js.length > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="QuickBooks Online">
            <p className="mb-3 text-sm text-ink/80">Create the same accounts, customers and suppliers in QuickBooks first. Then use Settings &gt; Import data &gt; Journal entries, with dates as day/month/year.</p>
            <div className="flex flex-wrap gap-2">{Array.from({ length: parts }, (_, i) => <a key={i} href={href("online", i + 1)} className={btnPrimary}>Download CSV{parts > 1 ? `, part ${i + 1} of ${parts}` : ""}</a>)}</div>
          </Card>
          <Card title="QuickBooks Desktop">
            <p className="mb-3 text-sm text-ink/80">Back up the company file first. Then use File &gt; Utilities &gt; Import &gt; IIF files.</p>
            <a href={href("desktop")} className={btnPrimary}>Download IIF</a>
          </Card>
        </div>
      )}
      <p className="text-sm text-ink/70">Import each period once only: QuickBooks does not notice a second copy. Try one day first and check it before sending a whole month.</p>
    </div>
  );
}
