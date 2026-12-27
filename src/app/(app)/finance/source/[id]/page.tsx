import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";

/** From a journal to the invoice, bill or payment it came from. The target page checks access. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const [ctx, { id }] = await Promise.all([requireContext(), params]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [r] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => tx<{ href: string }[]>`
    SELECT '/finance/' || side || 's/' || id AS href FROM invoices WHERE id = ${id} UNION ALL SELECT '/finance/payments/' || id FROM invoice_payments WHERE id = ${id}`);
  if (!r) notFound();
  redirect(r.href);
}
