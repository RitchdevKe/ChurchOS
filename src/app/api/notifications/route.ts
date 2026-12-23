import { readSession, requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { myNotices, noticeCounts } from "@/lib/notifications";

export const dynamic = "force-dynamic";

/** Badge counts and the decisions waiting for the signed-in person (polled by the shell). */
export async function GET() {
  if (!(await readSession())) return Response.json({ error: "Signed out" }, { status: 401 });
  const ctx = await requireContext();
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    counts: await noticeCounts(tx, ctx.user.id), rows: await myNotices(tx, ctx.user.id),
  }));
  return Response.json({
    ...data.counts,
    ask: data.rows.filter((n) => n.open && !n.read).map(({ id, title, body, href }) => ({ id, title, body, href })),
  }, { headers: { "Cache-Control": "no-store" } });
}
