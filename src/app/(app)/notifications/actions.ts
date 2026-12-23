"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";

/** Mark one of your own notifications read and open what it is about. */
export async function openNotice(id: string) {
  const ctx = await requireContext();
  if (!/^[0-9a-f-]{36}$/i.test(id)) redirect("/notifications");
  const [n] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => tx<{ href: string }[]>`
    UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = ${id} AND user_id = ${ctx.user.id} RETURNING href`);
  revalidatePath("/", "layout");
  redirect(n?.href ?? "/notifications");
}

export async function markAllRead() {
  const ctx = await requireContext();
  await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx`UPDATE notifications SET read_at = now() WHERE user_id = ${ctx.user.id} AND read_at IS NULL`);
  revalidatePath("/", "layout");
}
