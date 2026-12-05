import { FeaturePage } from "@/components/FeaturePage";
import { CoverSection, SchemesSection } from "../_sections/Health";
import { ExpensesSection } from "../_sections/Expenses";

export const metadata = { title: "Health insurance · Welfare" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="welfare" subSlug="health-insurance" tab={tab} sections={{
      cover: () => <CoverSection />,
      schemes: () => <SchemesSection />,
      bills: () => <ExpensesSection domain="health" />,
    }} />
  );
}
