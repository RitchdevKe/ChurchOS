import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, entityFilter } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, SectionIntro, Table, Td, inputCls, labelCls } from "@/components/ui";
import { createFund } from "../actions";


export default async function FundsSection() {
  const ctx = await requireContext();
  const ef = entityFilter(ctx.principal, "registration.fund.view");
  if (!ef.any) return <NoAccess />;
  const { funds, entities } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    funds: await tx<{ name: string; code: string; restriction: string; purpose: string; permitted_uses: string | null; entity: string; allows_general_allocation: boolean }[]>`
      SELECT fu.name, fu.code, fu.restriction, fu.purpose, fu.permitted_uses, fe.name AS entity, fu.allows_general_allocation
        FROM funds fu JOIN financial_entities fe ON fe.id = fu.financial_entity_id
       WHERE ${ef.all} OR fe.reporting_org_unit_id = ANY(${ef.units}::uuid[]) OR fe.id = ANY(${ef.entities}::uuid[])
       ORDER BY fe.name, fu.code`,
    entities: await tx<{ id: string; name: string }[]>`SELECT id, name FROM financial_entities WHERE status = 'active' ORDER BY name`,
  }));
  const creatable = entities.filter((e) => can(ctx.principal, "registration.fund.create", { financialEntityId: e.id }));
  const TONE = { unrestricted: "grey", restricted: "amber", designated: "ocean" } as const;
  return (
    <>
      <SectionIntro text="Restricted and designated funds keep their purpose (Canon 1267 §3): no general deduction or spending against their purpose. Balances come from Accounting in Phase 2." />
      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <Table head={["Fund", "Entity", "Restriction", "Purpose / permitted uses", "General allocation"]}>
            {funds.map((f, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{f.name}<div className="font-mono text-xs font-normal text-ink/60">{f.code}</div></Td>
                <Td>{f.entity}</Td>
                <Td><Badge tone={TONE[f.restriction as keyof typeof TONE]}>{f.restriction}</Badge></Td>
                <Td className="text-xs">{f.purpose}{f.permitted_uses && <div className="text-ink/60">Uses: {f.permitted_uses}</div>}</Td>
                <Td>{f.allows_general_allocation ? <Badge tone="mint">allowed</Badge> : <Badge tone="amber">blocked</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        {creatable.length > 0 && (
          <Card title="Register a fund">
            <ActionForm action={createFund} submitLabel="Register fund">
              <div><label className={labelCls} htmlFor="financialEntityId">Financial entity</label>
                <select id="financialEntityId" name="financialEntityId" className={inputCls}>
                  {creatable.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select></div>
              <div><label className={labelCls} htmlFor="name">Name</label><input id="name" name="name" required className={inputCls} /></div>
              <div><label className={labelCls} htmlFor="code">Code</label><input id="code" name="code" required className={inputCls} /></div>
              <div><label className={labelCls} htmlFor="restriction">Restriction</label>
                <select id="restriction" name="restriction" className={inputCls}>
                  <option value="unrestricted">Unrestricted</option><option value="restricted">Restricted (donor / canonical)</option><option value="designated">Designated (by authority)</option>
                </select></div>
              <div><label className={labelCls} htmlFor="purpose">Purpose</label><textarea id="purpose" name="purpose" rows={2} required className={inputCls} /></div>
              <div><label className={labelCls} htmlFor="permittedUses">Permitted uses</label><textarea id="permittedUses" name="permittedUses" rows={2} className={inputCls} placeholder="Required for restricted/designated funds" /></div>
              <div><label className={labelCls} htmlFor="donorRestriction">Donor restriction</label><input id="donorRestriction" name="donorRestriction" className={inputCls} /></div>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
