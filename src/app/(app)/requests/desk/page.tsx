import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { SERVICE, listService, type ServiceRow } from "@/lib/requests/service";
import { ServiceCards } from "@/components/ServiceCards";
import { Card, NoAccess, PageHeader } from "@/components/ui";

export const metadata = { title: "Department desk" };

const VIEWS: { key: string; label: string; test: (r: ServiceRow, me: string) => boolean }[] = [
  { key: "mine", label: "With me", test: (r, me) => r.assigned_to === me && ["pending", "under_review"].includes(r.status) && !r.appraised_by },
  { key: "new", label: "To assign", test: (r) => r.status === "received" },
  { key: "progress", label: "In progress", test: (r) => ["pending", "under_review"].includes(r.status) && !r.appraised_by },
  { key: "decide", label: "To decide", test: (r) => r.status === "under_review" && !!r.appraised_by },
  { key: "closed", label: "Closed", test: (r) => ["approved", "rejected", "withdrawn"].includes(r.status) },
];

/** What a department has been asked for, and where each request stands. */
export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const ctx = await requireContext();
  const p = ctx.principal;
  const whole = can(p, SERVICE.view) || can(p, SERVICE.decide);
  if (!whole && !can(p, SERVICE.work)) return <NoAccess />;
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) =>
    [...await listService(tx, p, { desk: true, open: true, limit: 500 }), ...await listService(tx, p, { desk: true, open: false, limit: 100 })]);
  const views = (whole ? VIEWS : VIEWS.filter((v) => ["mine", "closed"].includes(v.key))).map((v) => ({ ...v, rows: rows.filter((r) => v.test(r, p.userId)) }));
  const asked = (await searchParams).view;
  const active = views.find((v) => v.key === asked) ?? views.find((v) => v.key !== "closed" && v.rows.length) ?? views[0];
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Department desk" />
      <nav aria-label="Requests by stage" className="mb-4 flex gap-1 overflow-x-auto rounded-2xl border-2 border-ocean/20 bg-white p-1.5">
        {views.map((v) => (
          <Link key={v.key} href={`/requests/desk?view=${v.key}`} aria-current={v === active ? "page" : undefined}
            className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3.5 text-sm font-bold ${v === active ? "bg-ocean text-white" : "text-ocean hover:bg-ice"}`}>
            {v.label}{v.key !== "closed" && <span className={`rounded-full px-2 text-xs ${v === active ? "bg-mint text-ocean-950" : "bg-ice"}`}>{v.rows.length}</span>}
          </Link>
        ))}
      </nav>
      {active.rows.length ? <ServiceCards rows={active.rows} tz={ctx.tenant.timezone} desk /> : <Card><p className="text-sm text-ink/70">Nothing here.</p></Card>}
    </div>
  );
}
