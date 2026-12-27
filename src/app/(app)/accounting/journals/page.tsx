import { FeaturePage } from "@/components/FeaturePage";
import { QuickBooksSection } from "../_sections/QuickBooks";
import { JournalsSection, LedgerSection, TrialBalanceSection } from "../_sections/Journals";

export const metadata = { title: "Journals & ledger · Accounting" };

type Q = { tab?: string; fe?: string; status?: string; account?: string; from?: string; to?: string; asOf?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams;
  return (
    <FeaturePage moduleSlug="accounting" subSlug="journals" tab={q.tab} keep={{ fe: q.fe }} sections={{
      journals: () => <JournalsSection fe={q.fe} status={q.status} />,
      ledger: () => <LedgerSection fe={q.fe} account={q.account} from={q.from} to={q.to} />,
      quickbooks: () => <QuickBooksSection fe={q.fe} from={q.from} to={q.to} />,
      "trial-balance": () => <TrialBalanceSection fe={q.fe} asOf={q.asOf} />,
    }} />
  );
}
