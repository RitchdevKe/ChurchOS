import { FeaturePage } from "@/components/FeaturePage";
import { BankStatementsSection } from "../_sections/BankStatements";

export const metadata = { title: "Bank statements · Accounting" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; fe?: string }> }) {
  const { tab, fe } = await searchParams;
  return <FeaturePage moduleSlug="accounting" subSlug="cash-bank" tab={tab} keep={{ fe }} sections={{ statements: () => <BankStatementsSection fe={fe} /> }} />;
}
