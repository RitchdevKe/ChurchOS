import { listPeriods } from "@/lib/accounting/queries";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, SectionIntro, Stat, Table, Td, btnDanger, btnMint, fmtDate, fmtDateTime, inputCls } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { closePeriod, openFiscalYear, reopenPeriod } from "../actions";
import { BooksPicker, NoBooks, booksCtx } from "./common";

const BASE = "/accounting/close";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export async function PeriodsSection({ fe }: { fe?: string }) {
  const { run, entities, entity, may, today } = await booksCtx(fe, "accounting.period.view");
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const { periods, events } = await run(async (tx) => ({
    periods: await listPeriods(tx, entity.id),
    events: await tx<{ name: string; action: string; reason: string | null; at: Date; by: string | null }[]>`
      SELECT p.name, e.action, e.reason, e.created_at AS at, u.display_name AS by
        FROM period_events e JOIN accounting_periods p ON p.id = e.period_id LEFT JOIN users u ON u.id = e.actor_id
       WHERE p.financial_entity_id = ${entity.id} ORDER BY e.created_at DESC LIMIT 12`,
  }));
  const canClose = may("accounting.period.configure");
  const canReopen = may("accounting.period.administer");
  const current = periods.find((p) => p.start_date <= today && today <= p.end_date);
  const oldestOpen = [...periods].reverse().find((p) => p.status === "open");
  const latestClosed = periods.find((p) => p.status === "closed");
  const years = [...new Set(periods.map((p) => p.fiscal_year))];
  const nextYear = years.length ? Math.max(...years) + 1 : Number(today.slice(0, 4));
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="periods" />
      <SectionIntro text="Journals post only into an open period that contains their date. Close each month once it is reconciled and every journal in it is approved; periods close in order. Reopening a closed month needs the Diocesan Finance Administrator and a reason, which stays on record." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Current period" value={current?.name ?? "None"} hint={current ? (current.status === "open" ? "Open" : "Closed") : "Open a financial year below"} />
        <Stat label="Next to close" value={oldestOpen?.name ?? "-"} hint={oldestOpen ? `${oldestOpen.pending} journal(s) not yet posted` : undefined} />
        <Stat label="Closed" value={periods.filter((p) => p.status === "closed").length} hint={`of ${periods.length} periods`} />
      </div>
      <Card title={`Periods · ${entity.name}`}>
        <Table head={["Period", "Dates", "Year", "Posted", "Not yet posted", "Status", ""]} empty="No periods yet. Open a financial year below.">
          {periods.map((p) => (
            <tr key={p.id} className={p.id === current?.id ? "bg-mint/10" : undefined}>
              <Td className="font-bold text-ocean">{p.name}{p.id === current?.id && <span className="ml-2 text-xs font-semibold text-ink/50">current</span>}</Td>
              <Td className="whitespace-nowrap text-xs">{fmtDate(p.start_date)} - {fmtDate(p.end_date)}</Td>
              <Td className="tabular-nums">FY{p.fiscal_year}</Td>
              <Td className="tabular-nums">{p.posted}</Td>
              <Td className="tabular-nums">{p.pending > 0 ? <span className="font-bold text-amber-800">{p.pending}</span> : 0}</Td>
              <Td>
                <Badge tone={p.status === "open" ? "mint" : "grey"}>{p.status === "open" ? "Open" : "Closed"}</Badge>
                {p.closed_at && <div className="text-xs text-ink/50">{fmtDateTime(p.closed_at)}{p.closed_by_name ? ` · ${p.closed_by_name}` : ""}</div>}
              </Td>
              <Td className="min-w-56">
                {canClose && p.id === oldestOpen?.id && p.end_date < today && (
                  <ActionForm action={closePeriod.bind(null, p.id)} submitLabel={`Close ${p.name}`} submitClassName={btnMint} className=""
                    confirm={`Close ${p.name}? Nothing more can post into it unless it is reopened.`} />
                )}
                {canReopen && p.id === latestClosed?.id && (
                  <details>
                    <summary className="cursor-pointer text-xs font-bold text-ocean">Reopen...</summary>
                    <ActionForm action={reopenPeriod.bind(null, p.id)} submitLabel="Reopen period" submitClassName={btnDanger} className="mt-2 space-y-2">
                      <input name="reason" required minLength={5} maxLength={300} placeholder="Reason (recorded)" aria-label={`Reason to reopen ${p.name}`} className={inputCls} />
                    </ActionForm>
                  </details>
                )}
              </Td>
            </tr>
          ))}
        </Table>
        {canClose && oldestOpen && oldestOpen.end_date >= today && (
          <p className="mt-2 text-xs text-ink/60">{oldestOpen.name} can be closed after it ends.</p>
        )}
      </Card>
      {canClose && (
        <Card title="Open a financial year">
          <ActionForm action={openFiscalYear.bind(null, entity.id)} submitLabel="Open 12 monthly periods" className="grid items-end gap-4 md:grid-cols-3">
            <Select label="Financial year (the year it ends)" name="fiscalYear" id="fy-year" defaultValue={String(nextYear)}
              options={[nextYear - 1, nextYear, nextYear + 1].map((y) => ({ value: String(y), label: `FY${y}` }))} />
            <Select label="Starts in" name="startMonth" id="fy-start" defaultValue={String(entity.fy_start_month ?? 1)}
              options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))}
              hint="Kept on the books' settings. A July start gives FY2027 = Jul 2026 to Jun 2027." />
          </ActionForm>
        </Card>
      )}
      {events.length > 0 && (
        <Card title="Close and reopen history">
          <Table head={["When", "Period", "Action", "By", "Reason"]}>
            {events.map((e, i) => (
              <tr key={i}>
                <Td className="whitespace-nowrap text-xs">{fmtDateTime(e.at)}</Td><Td>{e.name}</Td>
                <Td><Badge tone={e.action === "closed" ? "grey" : "amber"}>{e.action === "closed" ? "Closed" : "Reopened"}</Badge></Td>
                <Td className="text-xs">{e.by}</Td><Td className="text-xs">{e.reason ?? ""}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}
