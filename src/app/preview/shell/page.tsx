import { notFound } from "next/navigation";
import { MODULES, subHref, subPhase, subReady } from "@/lib/modules";
import { AppShell } from "@/components/shell/AppShell";
import { Card, PageHeader, Stat, Table, Td, Badge } from "@/components/ui";

/** Development-only visual preview of the shell with sample data (no database). */
export default function ShellPreview() {
  if (process.env.NODE_ENV === "production") notFound();
  const nav = MODULES.map((m) => ({
    id: m.id, label: m.label, icon: m.icon, href: `/${m.slug}`, locked: false,
    subs: m.subs.map((s) => ({ label: s.label, href: subHref(m, s), ready: subReady(s), phase: subPhase(s), locked: false })),
  }));
  async function noop() { "use server"; }
  return (
    <AppShell nav={nav} user={{ displayName: "Agnes Wanjiru", email: "dfa@mwangaza.demo", initials: "AW" }}
      tenant={{ name: "Diocese of Mwangaza (Demo)", scopeLabel: "Whole diocese", dateLabel: "04/12/26" }} signOut={noop}>
      <PageHeader title="Welcome, Agnes" subtitle="Preview of the Church OS shell with sample data." crumbs={[{ label: "Dashboard" }, { label: "Overview" }]} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Deaneries" value={2} /><Stat label="Parishes" value={3} /><Stat label="Outstations" value={4} />
        <Stat label="Financial entities" value={4} hint="12 funds, 8 restricted/designated" />
      </div>
      <Card title="Your roles and scope" className="mt-5">
        <Table head={["Role", "Scope"]}>
          <tr><Td className="font-semibold text-ocean">Diocesan Financial Administrator</Td><Td><Badge tone="mint">Whole diocese</Badge></Td></tr>
        </Table>
      </Card>
    </AppShell>
  );
}
