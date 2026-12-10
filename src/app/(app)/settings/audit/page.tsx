import { FeaturePage } from "@/components/FeaturePage";
import AuditTrail from "../_sections/AuditTrail";
import { auditFilters, auditSnapshot } from "@/lib/settings/audit-query";

export const metadata = { title: "Audit trail · Settings" };

type SP = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const { tab, page, through, ...filters } = await searchParams;
  const p = typeof page === "string" && /^\d+$/.test(page) ? Math.max(1, Math.min(10_000, Number(page))) : 1;
  return (
    <FeaturePage compact moduleSlug="settings" subSlug="audit" tab={typeof tab === "string" ? tab : undefined} sections={{
      trail: () => <AuditTrail filters={auditFilters(filters)} page={p} through={auditSnapshot(through)} />,
    }} />
  );
}
