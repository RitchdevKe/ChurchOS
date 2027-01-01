import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { findSub, moduleBySlug } from "@/lib/modules";
import { canAccessModule } from "@/lib/rbac/authz";
import { FeaturePage } from "@/components/FeaturePage";
import { NoAccess } from "@/components/ui";

/** Submodules not built yet: shows their features as tabs with the planned phase. */
export default async function PlannedPage({
  params, searchParams,
}: { params: Promise<{ module: string; sub?: string[] }>; searchParams: Promise<{ tab?: string }> }) {
  const { module, sub } = await params;
  const { tab } = await searchParams;
  const m = moduleBySlug(module);
  if (!m || m.retired) notFound();
  const subSlug = sub?.[0] ?? m.subs[0].slug;
  const found = findSub(module, subSlug);
  if (!found || (sub && sub.length > 1)) notFound();
  if (found.s.href) redirect(found.s.href);
  const ctx = await requireContext();
  if (!canAccessModule(ctx.principal, m.permPrefix)) return <NoAccess />;
  return <FeaturePage moduleSlug={module} subSlug={subSlug} tab={tab} />;
}
