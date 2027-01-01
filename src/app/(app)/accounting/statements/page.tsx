import { FeaturePage } from "@/components/FeaturePage";
import type { StatementQuery } from "@/lib/accounting/statements";
import { BalanceSheetSection, IncomeStatementSection } from "../_sections/Statements";

export const metadata = { title: "Financial statements · Accounting" };

export default async function Page({ searchParams }: { searchParams: Promise<StatementQuery & { tab?: string; fe?: string }> }) {
  const { tab, fe, ...q } = await searchParams;
  return (
    <FeaturePage moduleSlug="accounting" subSlug="statements" tab={tab} keep={{ fe }} printable sections={{
      income: () => <IncomeStatementSection fe={fe} q={q} />,
      balance: () => <BalanceSheetSection fe={fe} q={q} />,
    }} />
  );
}
