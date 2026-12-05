import { FeaturePage } from "@/components/FeaturePage";
import { AccountsSection, ImportSection } from "../_sections/Accounts";
import { MappingsSection } from "../_sections/Mappings";

export const metadata = { title: "Chart of accounts · Accounting" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; fe?: string }> }) {
  const { tab, fe } = await searchParams;
  return (
    <FeaturePage moduleSlug="accounting" subSlug="chart-of-accounts" tab={tab} keep={{ fe }} sections={{
      accounts: () => <AccountsSection fe={fe} />,
      import: () => <ImportSection fe={fe} />,
      mappings: () => <MappingsSection fe={fe} />,
    }} />
  );
}
