import { FeaturePage } from "@/components/FeaturePage";
import Permissions from "../_sections/Permissions";

export const metadata = { title: "Permissions · Settings" };

type SP = { tab?: string; role?: string; user?: string; module?: string; action?: string; q?: string };

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  return (
    <FeaturePage moduleSlug="settings" subSlug="permissions" tab={sp.tab} sections={{
      permissions: () => <Permissions role={sp.role} user={sp.user} module={sp.module} action={sp.action} q={sp.q} />,
    }} />
  );
}
