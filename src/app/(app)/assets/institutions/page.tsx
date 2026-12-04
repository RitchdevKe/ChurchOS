import { FeaturePage } from "@/components/FeaturePage";
import { InstitutionCompliance, InstitutionIndicators, InstitutionRegister } from "../_sections/Institutions";

export const metadata = { title: "Other institutions · Assets" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="assets" subSlug="institutions" tab={tab} sections={{
      register: () => <InstitutionRegister kind="other" />,
      compliance: () => <InstitutionCompliance kind="other" />,
      indicators: () => <InstitutionIndicators kind="other" />,
    }} />
  );
}
