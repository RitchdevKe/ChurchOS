import { revalidatePath } from "next/cache";
import { requireContext, type AppContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { assertCan } from "@/lib/rbac/authz";
import { toResult } from "@/lib/actions-util";
import type { ActionResult } from "@/components/ActionForm";

/**
 * Run a settings change: signed-in context, permission check, one tenant
 * transaction (RLS), friendly errors, and a page refresh. `fn` returns the
 * success message. Audit logging is done inside `fn` so it commits with the change.
 */
export async function settingsAction(
  permission: string,
  paths: string | string[],
  fn: (ctx: AppContext, tx: Tx) => Promise<string>,
): Promise<ActionResult> {
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, permission);
    const ok = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => fn(ctx, tx));
    for (const p of Array.isArray(paths) ? paths : [paths]) revalidatePath(p);
    return { ok };
  } catch (e) {
    return toResult(e);
  }
}
