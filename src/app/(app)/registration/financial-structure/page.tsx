import { FeaturePage } from "@/components/FeaturePage";
import FinancialEntities from "../_sections/FinancialEntities";
import LegalOwners from "../_sections/LegalOwners";
import Funds from "../_sections/Funds";

export const metadata = { title: "Financial structure" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="financial-structure" tab={tab} sections={{
      entities: () => <FinancialEntities />,
      "legal-owners": () => <LegalOwners />,
      funds: () => <Funds />,
    }} />
  );
}
