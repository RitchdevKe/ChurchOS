import Link from "next/link";
import { accountsWithTotals, type AccountRow } from "@/lib/accounting/queries";
import { ACCOUNT_TYPES, SUBTYPES, TYPE_ORDER, normalBalance, subtypeLabel, type AccountType } from "@/lib/accounting/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, inputCls, labelCls } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { applyChartTemplate, createAccount, importQuickBooks } from "../actions";
import { Amt, BooksPicker, NoBooks, booksCtx } from "./common";

const BASE = "/accounting/chart-of-accounts";
const SOURCE: Record<string, string> = {
  quickbooks_online: "QuickBooks Online", quickbooks_desktop: "QuickBooks Desktop", template: "Template", manual: "Added here",
};

/** "Type · detail type" options; value "type:subtype". */
export const KIND_OPTIONS = TYPE_ORDER.flatMap((t) =>
  Object.entries(SUBTYPES[t]).map(([s, label]) => ({ value: `${t}:${s}`, label: `${ACCOUNT_TYPES[t].label} · ${label}` })));

/** Each account's balance including its sub-accounts, on its normal side. */
export function rollUp(rows: AccountRow[]) {
  const own = new Map(rows.map((r) => [r.id, BigInt(r.debit_minor) - BigInt(r.credit_minor)]));
  const kids = new Map<string, AccountRow[]>();
  for (const r of rows) if (r.parent_id) kids.set(r.parent_id, [...(kids.get(r.parent_id) ?? []), r]);
  const total = new Map<string, bigint>();
  const sum = (r: AccountRow): bigint => {
    if (total.has(r.id)) return total.get(r.id)!;
    const v = (kids.get(r.id) ?? []).reduce((a, k) => a + sum(k), own.get(r.id)!);
    total.set(r.id, v);
    return v;
  };
  rows.forEach(sum);
  // Depth-first order under each type, so sub-accounts sit beneath their parent.
  const ordered: { row: AccountRow; depth: number; balance: bigint }[] = [];
  const walk = (r: AccountRow, depth: number) => {
    const net = total.get(r.id)!;
    ordered.push({ row: r, depth, balance: ACCOUNT_TYPES[r.account_type].normal === "debit" ? net : -net });
    (kids.get(r.id) ?? []).sort((a, b) => a.code.localeCompare(b.code)).forEach((k) => walk(k, depth + 1));
  };
  const ids = new Set(rows.map((r) => r.id));
  rows.filter((r) => !r.parent_id || !ids.has(r.parent_id)).forEach((r) => walk(r, 0));
  return ordered;
}

export async function AccountsSection({ fe }: { fe?: string }) {
  const { run, entities, entity, may, today } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const rows = await run((tx) => accountsWithTotals(tx, entity.id, today));
  const canConfigure = may("accounting.account.configure");
  const tree = rollUp(rows.filter((r) => r.status === "active"));
  const archived = rows.filter((r) => r.status === "archived");
  const headers = rows.filter((r) => !r.is_postable && r.status === "active");
  const fromQb = rows.filter((r) => r.external_source?.startsWith("quickbooks")).length;
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="accounts" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Accounts" value={rows.filter((r) => r.status === "active").length} hint={`${headers.length} header(s) that group others`} />
        <Stat label="With entries" value={rows.filter((r) => r.entries > 0).length} hint="Posted entries to date" />
        <Stat label="From QuickBooks" value={fromQb} hint="Linked by their QuickBooks name" />
      </div>
      {rows.length === 0 ? (
        <Card title="Set up the chart of accounts">
          <p className="text-sm text-ink/70">These books have no accounts yet. Start from the standard church chart (about 35 accounts, which you can rename and extend),
            or bring the chart across from QuickBooks with its opening balances.</p>
          {canConfigure ? (
            <div className="mt-4 flex flex-wrap items-start gap-3">
              <ActionForm action={applyChartTemplate.bind(null, entity.id)} submitLabel="Use the church chart template" resetOnSuccess={false} className="" />
              <Link href={`${BASE}?tab=import&fe=${entity.id}`} className="inline-flex items-center rounded-lg border-2 border-ocean/20 bg-white px-4 py-2 text-sm font-bold text-ocean hover:bg-ice">
                Import from QuickBooks
              </Link>
            </div>
          ) : <p className="mt-3 text-sm text-ink/60">An accountant for these books sets up the chart.</p>}
          <p className="mt-3 text-xs text-ink/60">The template is demo configuration (decision D-07): each Diocese confirms its own chart and accounting basis.</p>
        </Card>
      ) : (
        <Card title={`Chart of accounts · ${entity.name}`}>
          <Table head={["Code", "Account", "Detail type", "Source", "Balance (KES)"]}>
            {TYPE_ORDER.flatMap((t) => {
              const items = tree.filter((x) => x.row.account_type === t);
              if (!items.length) return [];
              const typeTotal = items.filter((x) => x.depth === 0).reduce((a, x) => a + x.balance, 0n);
              return [
                <tr key={`h-${t}`} className="bg-ice/60">
                  <Td className="font-black text-ocean" />
                  <Td className="font-black uppercase tracking-wider text-ocean">{ACCOUNT_TYPES[t].label}</Td>
                  <Td /><Td />
                  <Td className="text-right font-black text-ocean"><Amt v={typeTotal} /></Td>
                </tr>,
                ...items.map(({ row: a, depth, balance }) => (
                  <tr key={a.id}>
                    <Td className="font-mono text-xs">{a.code}</Td>
                    <Td>
                      <span style={{ paddingLeft: `${depth * 1.25}rem` }} className="inline-block">
                        <Link href={`${BASE}/${a.id}?fe=${entity.id}`} className={`${a.is_postable ? "font-semibold" : "font-black"} text-ocean underline-offset-2 hover:underline`}>{a.name}</Link>
                        {!a.is_postable && <span className="ml-2 text-xs text-ink/50">header</span>}
                      </span>
                    </Td>
                    <Td className="text-ink/70">{subtypeLabel(a.account_type, a.subtype)}</Td>
                    <Td className="text-xs text-ink/60">{SOURCE[a.external_source ?? "manual"]}</Td>
                    <Td className={`text-right ${a.is_postable ? "" : "font-bold"}`}><Amt v={balance} blankZero={a.entries === 0 && a.is_postable} /></Td>
                  </tr>
                )),
              ];
            })}
          </Table>
          <p className="mt-2 text-xs text-ink/60">Balances are posted entries up to today, shown on each account&apos;s normal side; brackets mean the opposite side.
            Headers include their sub-accounts.</p>
          {archived.length > 0 && <p className="mt-1 text-xs text-ink/60">Archived: {archived.map((a) => `${a.code} ${a.name}`).join(", ")}.</p>}
        </Card>
      )}
      {canConfigure && rows.length > 0 && (
        <Card title="Add an account">
          <ActionForm action={createAccount.bind(null, entity.id)} submitLabel="Add account" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Code" name="code" id="acc-code" required placeholder="e.g. 4070" hint="Assets 1xxx, liabilities 2xxx, funds 3xxx, income 4xxx, expenses 5xxx." />
            <Field label="Name" name="name" id="acc-name" required placeholder="e.g. Harambee contributions" className="md:col-span-2" />
            <Select label="Type and detail type" name="kind" id="acc-kind" required options={KIND_OPTIONS} placeholder="Choose..." />
            <Select label="Sits under (header)" name="parentId" id="acc-parent" placeholder="Top level"
              options={headers.map((h) => ({ value: h.id, label: `${h.code} ${h.name}` }))} hint="Must be the same type." />
            <Field label="Description" name="description" id="acc-desc" className="md:col-span-2" />
            <label className="flex items-center gap-2 self-end pb-2 text-sm font-semibold text-ocean">
              <input type="checkbox" name="isHeader" value="1" className="h-4 w-4 accent-ocean" /> Header account (groups others, takes no entries)
            </label>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

export async function ImportSection({ fe }: { fe?: string }) {
  const { run, entities, entity, may, today } = await booksCtx(fe, "accounting.account.configure");
  if (!entity) return <NoAccess />;
  const recent = await run((tx) => tx<{ created_at: Date; details: { file?: string; kind?: string; created?: number; matched?: number } }[]>`
    SELECT occurred_at AS created_at, details FROM audit_events WHERE action = 'accounting.import.quickbooks' AND entity_id = ${entity.id}
     ORDER BY occurred_at DESC LIMIT 5`);
  const canImport = may("accounting.account.configure");
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="import" />
      <SectionIntro text="Move a parish's books from QuickBooks in two steps, without retyping. Accounts keep their QuickBooks names and numbers and are linked back, so a second import updates nothing twice. Opening balances arrive as a draft journal that a second person checks and posts." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="1. Export from QuickBooks">
          <ol className="list-decimal space-y-2 pl-5 text-sm text-ink/80">
            <li><strong>Account List</strong>. QuickBooks Online: Reports &gt; Account List &gt; Export &gt; Export to Excel, then save as CSV.
              QuickBooks Desktop: Lists &gt; Chart of Accounts &gt; Reports &gt; Account Listing &gt; Excel &gt; CSV.</li>
            <li><strong>Trial Balance</strong> as at the day before you start in Church OS (Reports &gt; Trial Balance), saved as CSV.
              Import it after the Account List to bring every balance, including income and expenses so far this year.</li>
            <li>An Account List with a <em>Balance</em> column is enough for balance-sheet openings on its own.</li>
          </ol>
          <p className="mt-3 text-xs text-ink/60">Sub-accounts written as &quot;Parent:Child&quot; keep their place. A QuickBooks parent that has sub-accounts becomes a header,
            and any balance on the parent itself goes to a &quot;(general)&quot; sub-account so nothing is lost.</p>
        </Card>
        <Card title="2. Import">
          {canImport ? (
            <ActionForm action={importQuickBooks.bind(null, entity.id)} submitLabel="Import" className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="qb-file">CSV file</label>
                <input id="qb-file" name="file" type="file" accept=".csv,text/csv" required className={inputCls} />
              </div>
              <Select label="Exported from" name="source" id="qb-source" options={[
                { value: "quickbooks_online", label: "QuickBooks Online" }, { value: "quickbooks_desktop", label: "QuickBooks Desktop" }]} />
              <Field label="Opening balance date" name="openingDate" id="qb-date" type="date" defaultValue=""
                hint="Leave blank to import accounts only. With a date, balances become a draft journal on that date (it must fall in an open period)." max={today} />
            </ActionForm>
          ) : <p className="text-sm text-ink/60">Only an accountant for {entity.name} can import.</p>}
        </Card>
      </div>
      <Card title="What happens to the numbers">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink/80">
          <li>QuickBooks types map to Church OS types: Bank, receivables and fixed assets to Assets; payables, credit cards and loans to Liabilities;
            Equity to Funds &amp; net assets; Income and Other income to Income; Expense, Other expense and Cost of goods sold to Expenses.</li>
          <li>Accounts already in these books (same QuickBooks name, or same name) are matched, not duplicated.</li>
          <li>If the balances do not net to zero, the difference goes to <em>Opening balance equity</em>, as QuickBooks does, and is shown on the journal for review.</li>
          <li>Nothing posts until a second authorised person approves the opening journal under Journals &amp; ledger.</li>
        </ul>
      </Card>
      {recent.length > 0 && (
        <Card title="Recent imports">
          <Table head={["When", "File", "Report", "Created", "Matched"]}>
            {recent.map((r, i) => (
              <tr key={i}>
                <Td>{r.created_at.toISOString().slice(0, 16).replace("T", " ")}</Td><Td>{r.details.file}</Td>
                <Td>{r.details.kind === "trial_balance" ? "Trial Balance" : "Account List"}</Td>
                <Td className="tabular-nums">{r.details.created}</Td><Td className="tabular-nums">{r.details.matched}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}

export const typeOf = (kind: string) => kind.split(":")[0] as AccountType;
export { normalBalance };
