import { FeaturePage } from "@/components/FeaturePage";
import Permissions from "../_sections/Permissions";

export const metadata = { title: "Permissions · Settings" };

type SP = Record<string, string | string[] | undefined>;
const first = (value: SP[string]) => Array.isArray(value) ? value[0] : value;

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  return (
    <FeaturePage compact moduleSlug="settings" subSlug="permissions" tab={first(sp.tab)} sections={{
      permissions: () => <Permissions role={first(sp.role)} user={first(sp.user)} module={first(sp.module)} action={first(sp.action)} q={first(sp.q)} />,
    }} />
  );
}
