import { FeaturePage } from "@/components/FeaturePage";
import { AgeingSection, InvoicesSection, PaymentsSection } from "../_sections/Invoices";

export const metadata = { title: "Invoices · Finance" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; fe?: string; show?: string }> }) {
  const q = await searchParams;
  return <FeaturePage moduleSlug="finance" subSlug="receivables" tab={q.tab} compact keep={{ fe: q.fe }} sections={{
    list: () => <InvoicesSection side="receivable" fe={q.fe} show={q.show} />,
    ageing: () => <AgeingSection side="receivable" fe={q.fe} />,
    payments: () => <PaymentsSection side="receivable" fe={q.fe} />,
  }} />;
}
