import { FeaturePage } from "@/components/FeaturePage";
import { PremiumPostingSection } from "../_sections/PremiumPosting";
import { AgeingSection, InvoicesSection, PaymentsSection } from "../_sections/Invoices";

export const metadata = { title: "Bills · Finance" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; fe?: string; show?: string }> }) {
  const q = await searchParams;
  return <FeaturePage moduleSlug="finance" subSlug="payables" tab={q.tab} compact keep={{ fe: q.fe }} sections={{
    list: () => <InvoicesSection side="payable" fe={q.fe} show={q.show} />,
    ageing: () => <AgeingSection side="payable" fe={q.fe} />,
    premiums: () => <PremiumPostingSection fe={q.fe} />,
    payments: () => <PaymentsSection side="payable" fe={q.fe} />,
  }} />;
}
