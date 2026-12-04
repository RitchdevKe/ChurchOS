import { FeaturePage } from "@/components/FeaturePage";
import { InstitutionCompliance, InstitutionIndicators, InstitutionRegister } from "../_sections/Institutions";

export const metadata = { title: "Schools · Assets" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="assets" subSlug="schools" tab={tab} sections={{
      register: () => <InstitutionRegister kind="school" />,
      compliance: () => <InstitutionCompliance kind="school" />,
      indicators: () => <InstitutionIndicators kind="school" />,
    }} />
  );
}
