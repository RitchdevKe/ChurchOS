import { RegistrationHeading } from "../_sections/RegistrationLayout";
import { FeaturePage } from "@/components/FeaturePage";
import FinancialEntities from "../_sections/FinancialEntities";
import LegalOwners from "../_sections/LegalOwners";
import Funds from "../_sections/Funds";
import BankAccounts from "../_sections/BankAccounts";

export const metadata = { title: "Financial structure" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const section = (navigation: React.ReactNode, content: React.ReactNode) =>
    <RegistrationHeading title="Financial structure" navigation={navigation}>{content}</RegistrationHeading>;
  return (
    <FeaturePage moduleSlug="registration" subSlug="financial-structure" tab={tab} navigationInSection={["entities","legal-owners","funds","banks"]} sections={{
      entities: (navigation) => section(navigation, <FinancialEntities />),
      "legal-owners": (navigation) => section(navigation, <LegalOwners />),
      funds: (navigation) => section(navigation, <Funds />),
      banks: (navigation) => section(navigation, <BankAccounts />),
    }} />
  );
}
