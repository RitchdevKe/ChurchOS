import { RegistrationHeading } from "../_sections/RegistrationLayout";
import { FeaturePage } from "@/components/FeaturePage";
import Users from "../_sections/Users";
import Personnel from "../_sections/Personnel";

export const metadata = { title: "People & users" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const section = (navigation: React.ReactNode, content: React.ReactNode) =>
    <RegistrationHeading title="People & users" navigation={navigation}>{content}</RegistrationHeading>;
  return (
    <FeaturePage moduleSlug="registration" subSlug="people" tab={tab} navigationInSection={["users","personnel"]} sections={{
      users: (navigation) => section(navigation, <Users />),
      personnel: (navigation) => section(navigation, <Personnel />),
    }} />
  );
}
