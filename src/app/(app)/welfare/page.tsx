import { FeaturePage } from "@/components/FeaturePage";
import { ScholarshipsSection, StudentsSection } from "./_sections/Education";
import { ExpensesSection } from "./_sections/Expenses";

export const metadata = { title: "Education · Welfare" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="welfare" subSlug="" tab={tab} sections={{
      students: () => <StudentsSection />,
      expenses: () => <ExpensesSection domain="education" />,
      scholarships: () => <ScholarshipsSection />,
    }} />
  );
}
