import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Table, Td, inputCls, labelCls } from "@/components/ui";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { PARTNER_KINDS, partnerSubjects, type PartnerKind } from "@/lib/registration-registers";
import { registerOrganisation, registerPartner } from "../register-actions";
import { RegistrationForm } from "./RegistrationLayout";

const SERVICE_KINDS = (Object.keys(PARTNER_KINDS) as PartnerKind[]).filter((k) => k !== "donor");

/** Organisations and people the diocese deals with, registered once and chosen everywhere else. */
export default async function Partners({ donors = false }: { donors?: boolean }) {
  const ctx = await requireContext();
  const p = ctx.principal;
  if (!can(p, "registration.partner.view")) return <NoAccess />;
  const { subjects, partners } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    subjects: await partnerSubjects(tx),
    partners: await tx<{ kind: PartnerKind; source_id: string; owner: string; purpose: string }[]>`
      SELECT p.kind, coalesce(p.person_id, p.legal_entity_id) AS source_id, u.display_name AS owner, p.purpose
        FROM registration_partners p JOIN users u ON u.id = p.owner_id WHERE (p.kind = 'donor') = ${donors} ORDER BY p.created_at`,
  }));
  const bySource = new Map<string, typeof partners[number][]>();
  for (const x of partners) bySource.set(x.source_id, [...(bySource.get(x.source_id) ?? []), x]);
  // Service organisations are shared by the whole diocese; donors and private people show only within the viewer's scope.
  const visible = subjects.filter((r) => {
    const target = { orgUnitId: r.owner_org_unit_id };
    if (r.kind === "legal_entity" && !donors) return true;
    return can(p, "registration.partner.view", target) && can(p, `registration.${r.kind}.view`, target);
  });
  const registered = visible.filter((r) => bySource.has(r.record_id));
  const mayCreate = can(p, "registration.partner.create");
  const reusable = visible.filter((r) => r.status === "active" && can(p, "registration.partner.create", { orgUnitId: r.owner_org_unit_id })
    && can(p, `registration.${r.kind}.view`, { orgUnitId: r.owner_org_unit_id }));
  const kindChoice = (id: string) => donors ? <input type="hidden" name="kind" value="donor" /> : (
    <div><label className={labelCls} htmlFor={id}>What they are</label>
      <select id={id} name="kind" className={inputCls} required defaultValue="">
        <option value="" disabled>Choose...</option>
        {SERVICE_KINDS.map((k) => <option key={k} value={k}>{PARTNER_KINDS[k]}</option>)}
      </select></div>);
  const purpose = donors ? "What they give for" : "Goods or services";
  return (
    <>
      <SectionIntro text={donors ? "People and organisations that give. Register each one once."
        : "Insurers, garages, fuel stations, schools, hospitals, tenants and suppliers. Register each one once, then choose it from the list on every record."} />
      <div className={`grid items-start gap-5 ${mayCreate ? "xl:grid-cols-[minmax(0,1fr)_22rem]" : ""}`}>
        <Card title={donors ? "Donors" : "Outside organisations"} className="order-last min-w-0 xl:order-first">
          <Table head={["Name", ...(donors ? [] : ["What they are"]), purpose, "Registered by"]} empty="None registered yet.">
            {registered.map((r) => {
              const rows = bySource.get(r.record_id)!;
              return <tr key={r.id}>
                <Td>{can(p, "registration.registry.view", { orgUnitId: r.owner_org_unit_id })
                  ? <a className="font-semibold text-ocean underline" href={`/registration/registry/${r.id}`}>{r.name}</a> : <span className="font-semibold">{r.name}</span>}
                  {r.kind === "person" && <div className="mt-1"><Badge tone="grey">Person</Badge></div>}</Td>
                {!donors && <Td>{rows.map((x) => PARTNER_KINDS[x.kind]).join(", ")}</Td>}
                <Td>{[...new Set(rows.map((x) => x.purpose))].join("; ")}</Td><Td>{[...new Set(rows.map((x) => x.owner))].join(", ")}</Td>
              </tr>;
            })}
          </Table>
        </Card>
        {mayCreate && <div className="space-y-4">
          <RegistrationForm title={donors ? "Register a new donor organisation" : "Register a new organisation"}>
            <ActionForm action={registerOrganisation} submitLabel="Register">
              <Field label="Name" name="name" id="org-name" required minLength={2} maxLength={160} hint="As written on its receipts or invoices." />
              {kindChoice("org-kind")}
              <Field label={purpose} name="purpose" id="org-purpose" required minLength={2} maxLength={200} />
              <Field label="Registration or KRA PIN (optional)" name="ref" id="org-ref" maxLength={60} />
            </ActionForm>
          </RegistrationForm>
          {reusable.length > 0 && <RegistrationForm title="Use someone already registered">
            <ActionForm action={registerPartner} submitLabel="Add">
              <div><label className={labelCls} htmlFor="subject">Registered person or organisation</label>
                <select id="subject" name="subject" className={inputCls} required defaultValue="">
                  <option value="" disabled>Choose...</option>
                  {reusable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select></div>
              {kindChoice("sub-kind")}
              <Field label={purpose} name="purpose" id="sub-purpose" required minLength={2} maxLength={200} />
            </ActionForm>
          </RegistrationForm>}
        </div>}
      </div>
    </>
  );
}
