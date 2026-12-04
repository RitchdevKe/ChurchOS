import { FeaturePage } from "@/components/FeaturePage";
import AuditTrail from "../_sections/AuditTrail";

export const metadata = { title: "Audit trail · Settings" };

type SP = { tab?: string; action?: string; actor?: string; outcome?: string; from?: string; to?: string; page?: string };

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const { tab, page, ...filters } = await searchParams;
  const p = Math.max(1, Math.min(10_000, Number(page) || 1));
  return (
    <FeaturePage moduleSlug="settings" subSlug="audit" tab={tab} sections={{
      trail: () => <AuditTrail filters={filters} page={p} />,
    }} />
  );
}
