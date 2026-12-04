import { FeaturePage } from "@/components/FeaturePage";
import { DocumentsSection, LeasesSection, RegisterSection, ValuationsSection } from "../_sections/Properties";

export const metadata = { title: "Properties · Assets" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="assets" subSlug="properties" tab={tab} sections={{
      register: () => <RegisterSection />,
      valuations: () => <ValuationsSection />,
      leases: () => <LeasesSection />,
      documents: () => <DocumentsSection />,
    }} />
  );
}
