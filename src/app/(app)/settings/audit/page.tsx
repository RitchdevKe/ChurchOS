import { FeaturePage } from "@/components/FeaturePage";
import AuditTrail from "../_sections/AuditTrail";

export const metadata = { title: "Audit" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="settings" subSlug="audit" tab={tab} sections={{
      trail: () => <AuditTrail />,
    }} />
  );
}
