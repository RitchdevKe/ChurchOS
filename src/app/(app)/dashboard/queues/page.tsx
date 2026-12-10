import Link from "next/link";
import { FeaturePage } from "@/components/FeaturePage";
import { Badge, Card, NoAccess, Table, Td, btnMint, fmtDateTime } from "@/components/ui";
import { money } from "@/lib/accounting/catalog";
import { requireContext, type AppContext } from "@/lib/auth/session";
import { collectionView, dashboardView } from "@/lib/dashboard-overview";
import { approvalKinds, mayViewWelfareQueue, queuePageSize, readQueue, verificationStages } from "@/lib/dashboard-queues";
import { withTenant } from "@/lib/db";
import { todayIn } from "@/lib/fleet/queries";
import { can } from "@/lib/rbac/authz";

export const metadata = { title: "Workflow queues · Dashboard" };

type Query = { tab?: string; filter?: string; page?: string };
type Queue = "verification" | "approvals";
const base = "/dashboard/queues";

export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const [ctx, query] = await Promise.all([requireContext(), searchParams]);
  if (!can(ctx.principal, dashboardView)) return <NoAccess />;
  return <FeaturePage moduleSlug="dashboard" subSlug="queues" tab={query.tab} sections={{
    verification: () => <QueueSection type="verification" ctx={ctx} query={query} />,
    approvals: () => <QueueSection type="approvals" ctx={ctx} query={query} />,
  }} />;
}

async function QueueSection({ type, ctx, query }: { type: Queue; ctx: AppContext; query: Query }) {
  const p = ctx.principal;
  const verification = type === "verification";
  const stages: Record<string, string> = verification
    ? can(p, collectionView) ? verificationStages : {}
    : Object.fromEntries(Object.entries(approvalKinds)
      .filter(([, item]) => "permission" in item ? can(p, item.permission) : mayViewWelfareQueue(p))
      .map(([key, item]) => [key, item.label]));
  if (Object.keys(stages).length === 0) return <NoAccess />;

  const filter = typeof query.filter === "string" && Object.hasOwn(stages, query.filter) ? query.filter : null;
  const page = typeof query.page === "string" && /^[1-9]\d{0,5}$/.test(query.page) ? Number(query.page) : 1;
  const today = todayIn(ctx.tenant.timezone);
  const { rows, counts } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    readQueue(tx, p, type, today, filter, page));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const matching = filter ? counts[filter] ?? 0 : total;
  const url = (selected: string | null, n = 1) =>
    `${base}?tab=${type}${selected ? `&filter=${selected}` : ""}${n > 1 ? `&page=${n}` : ""}`;

  return (
    <Card title={verification ? "Collection verification" : "Approvals"}>
      <nav aria-label={verification ? "Filter collection stages" : "Filter approval types"} className="mb-4 flex flex-wrap gap-2">
        {Object.entries({ all: "All", ...stages }).map(([key, label]) => {
          const selected = key === "all" ? null : key;
          const active = selected === filter;
          return (
            <Link key={key} href={url(selected)} aria-current={active ? "page" : undefined}
              className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${active ? "border-ocean bg-ocean text-white" : "border-ocean/20 text-ocean hover:bg-ice"}`}>
              {label} · {selected ? counts[selected] ?? 0 : total}
            </Link>
          );
        })}
      </nav>
      <Table head={["Source record", "Unit or books", verification ? "Captured by" : "Prepared by", verification ? "Stage" : "Type", "Waiting since", "Amount (KES)"]}
        empty={page > 1 ? "There are no more items in this queue." : verification
          ? "No collection batches in this queue and scope." : "No records awaiting approval in this queue and scope."}>
        {rows.map((row) => (
          <tr key={`${row.stage}-${row.id}`}>
            <Td>
              <Link href={row.href} className="font-bold text-ocean underline underline-offset-2">{row.label}</Link>
              {row.detail !== row.label && <div className="mt-0.5 text-xs text-ink/70">{row.detail}</div>}
            </Td>
            <Td>{row.unit}</Td>
            <Td>{row.owner ?? "—"}</Td>
            <Td><Badge tone={row.stage === "returned" ? "amber" : row.stage === "verified" ? "mint" : "ocean"}>
              {stages[row.stage]}
            </Badge></Td>
            <Td className="whitespace-nowrap">{fmtDateTime(row.since, ctx.tenant.timezone)}</Td>
            <Td className="whitespace-nowrap tabular-nums">{row.amount === null ? "—" : money(row.amount)}</Td>
          </tr>
        ))}
      </Table>
      {(page > 1 || matching > page * queuePageSize) && (
        <nav aria-label="Queue pages" className="mt-4 flex gap-2">
          {page > 1 && <Link className={btnMint} href={url(filter, page - 1)}>Previous</Link>}
          {matching > page * queuePageSize && <Link className={btnMint} href={url(filter, page + 1)}>Next</Link>}
        </nav>
      )}
    </Card>
  );
}
