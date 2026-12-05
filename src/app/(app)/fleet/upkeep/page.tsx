import { FeaturePage } from "@/components/FeaturePage";
import { FuelSection, InspectionSection, ServicingSection } from "../_sections/Upkeep";

export const metadata = { title: "Fuel & servicing · Fleet" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="fleet" subSlug="upkeep" tab={tab} sections={{
      fuel: () => <FuelSection />,
      servicing: () => <ServicingSection />,
      inspection: () => <InspectionSection />,
    }} />
  );
}
