import { FeaturePage } from "@/components/FeaturePage";
import Users from "../_sections/Users";
import Personnel from "../_sections/Personnel";

export const metadata = { title: "People & users" };

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return (
    <FeaturePage moduleSlug="registration" subSlug="people" tab={tab} sections={{
      users: () => <Users />,
      personnel: () => <Personnel />,
    }} />
  );
}
