import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { myApprovals } from "@/lib/approvals";
import { ApprovalList } from "@/components/ApprovalList";
import { Card, PageHeader } from "@/components/ui";

export const metadata = { title: "Approvals" };

export default async function Page() {
  const ctx = await requireContext();
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => myApprovals(tx, ctx.principal));
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Approvals" subtitle={rows.length ? `${rows.length} waiting for your decision, oldest first.` : undefined} />
      {rows.length ? <ApprovalList rows={rows} tz={ctx.tenant.timezone} />
        : <Card><p className="text-sm text-ink/70">Nothing is waiting for you. You cannot approve your own requests, so those go to someone else.</p></Card>}
    </div>
  );
}
