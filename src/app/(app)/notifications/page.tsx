import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { myNotices } from "@/lib/notifications";
import { Badge, Card, PageHeader, btnGhost, fmtDateTime } from "@/components/ui";
import { markAllRead, openNotice } from "./actions";

export const metadata = { title: "Notifications" };

export default async function Page() {
  const ctx = await requireContext();
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => myNotices(tx, ctx.user.id, 60));
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Notifications" actions={rows.some((r) => !r.read)
        ? <form action={markAllRead}><button className={btnGhost}>Mark all as read</button></form> : undefined} />
      {rows.length === 0 ? <Card><p className="text-sm text-ink/70">Nothing yet. Approvals and decisions on your requests appear here.</p></Card> : (
        <ul className="space-y-2">
          {rows.map((n) => (
            <li key={n.id}>
              <form action={openNotice.bind(null, n.id)}>
                <button className={`w-full rounded-2xl border bg-white p-4 text-left shadow-sm hover:border-ocean/40 ${n.read ? "border-ice-200" : "border-ocean/40"}`}>
                  <span className="flex items-start justify-between gap-3">
                    <span className={`text-sm text-ocean ${n.read ? "font-semibold" : "font-extrabold"}`}>{n.title}</span>
                    {n.open ? <Badge tone="amber">Waiting for you</Badge> : !n.read && <Badge tone="mint">New</Badge>}
                  </span>
                  {n.body && <span className="mt-1 block text-sm text-ink/75">{n.body}</span>}
                  <span className="mt-1 block text-xs text-ink/60">{fmtDateTime(n.created_at, ctx.tenant.timezone)}</span>
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
