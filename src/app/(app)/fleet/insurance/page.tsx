import { FeaturePage } from "@/components/FeaturePage";
import { OverviewSection, PoliciesSection, RenewalsSection, ClaimsSection, RatesSection } from "../_sections/Insurance";

export const metadata = { title: "Insurance · Fleet & Logistics" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="fleet" subSlug="insurance" tab={tab} sections={{
      overview: () => <OverviewSection />,
      policies: () => <PoliciesSection />,
      renewals: () => <RenewalsSection />,
      claims: () => <ClaimsSection />,
      rates: () => <RatesSection />,
    }} />
  );
}
