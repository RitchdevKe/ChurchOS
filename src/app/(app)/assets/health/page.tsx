import { FeaturePage } from "@/components/FeaturePage";
import { InstitutionCompliance, InstitutionIndicators, InstitutionRegister } from "../_sections/Institutions";

export const metadata = { title: "Health facilities · Assets" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="assets" subSlug="health" tab={tab} sections={{
      register: () => <InstitutionRegister kind="health" />,
      compliance: () => <InstitutionCompliance kind="health" />,
      indicators: () => <InstitutionIndicators kind="health" />,
    }} />
  );
}
