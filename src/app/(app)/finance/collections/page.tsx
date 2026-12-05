import { FeaturePage } from "@/components/FeaturePage";
import { CaptureSection, CategoriesSection, ConsolidationSection, VerificationSection } from "../_sections/Collections";

export const metadata = { title: "Collections · Finance" };

type Q = { tab?: string; status?: string; from?: string; to?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams;
  return (
    <FeaturePage moduleSlug="finance" subSlug="collections" tab={q.tab} sections={{
      capture: () => <CaptureSection />,
      verification: () => <VerificationSection status={q.status} />,
      consolidation: () => <ConsolidationSection from={q.from} to={q.to} />,
      categories: () => <CategoriesSection />,
    }} />
  );
}
