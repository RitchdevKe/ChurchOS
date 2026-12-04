import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";

export const dynamic = "force-dynamic";

/** The signed-in diocese's own logo (raster only; type was checked from the bytes on upload). */
export async function GET() {
  const ctx = await requireContext({ allowPendingMfa: true });
  const [row] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ logo_mime: string | null; logo_data: Buffer | null }[]>`SELECT logo_mime, logo_data FROM tenant_profiles`);
  if (!row?.logo_data || !row.logo_mime) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(row.logo_data), {
    headers: {
      "Content-Type": row.logo_mime,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
