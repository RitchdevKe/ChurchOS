import { can } from "@/lib/rbac/authz";
import { coverRegister, listSchemes } from "@/lib/welfare/queries";
import { CURRENCIES, SCHEME_KINDS, money } from "@/lib/welfare/catalog";
import { PartySelect } from "@/components/PartySelect";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, btnGhost, fmtDate, inputCls } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { addCover, addScheme, endCover } from "../actions";
import { ctxTx } from "./Expenses";

export async function CoverSection() {
  const { ctx, run, today, year } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "welfare.health.view")) return <NoAccess />;
  const canCreate = can(p, "welfare.health.create");
  const { people, schemes } = await run(async (tx) => ({ people: await coverRegister(tx, today), schemes: await listSchemes(tx, { today, year }) }));
  const gaps = people.filter((x) => x.covers.length === 0);
  const abroadNoOverseas = people.filter((x) => x.abroad && !x.covers.some((c) => c.scheme_kind === "overseas_cover"));
  const live = schemes.filter((s) => !s.valid_to || s.valid_to > today);

  return (
    <div className="space-y-5">
      <SectionIntro text="Every active priest of the Diocese and every seminarian in formation, with the schemes that cover them today. Anyone without cover is listed first. Students abroad need cover that works where they are." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="People to cover" value={people.length} />
        <Stat label="Covered" value={people.length - gaps.length} />
        <Stat label="Without cover" value={gaps.length} />
        <Stat label="Abroad without overseas cover" value={abroadNoOverseas.length} />
      </div>
      <Card title="Cover register">
        <Table head={["Person", "Group", "Covered by", "Member no.", "Since", ""]} empty="No priests or seminarians are registered.">
          {[...gaps, ...people.filter((x) => x.covers.length > 0)].map((x) => (
            <tr key={x.person_id}>
              <Td className="font-semibold">{x.title ? `${x.title} ` : ""}{x.name}{x.abroad && <div className="text-xs font-normal text-ink/60">Studying abroad</div>}</Td>
              <Td>{x.group === "priest" ? "Priest" : "Seminarian"}</Td>
              <Td>{x.covers.length === 0 ? <Badge tone="amber">No cover</Badge> : x.covers.map((c) => <div key={c.id}>{c.scheme}</div>)}</Td>
              <Td className="text-xs">{x.covers.map((c) => <div key={c.id}>{c.member_no ?? "-"}</div>)}</Td>
              <Td className="text-xs">{x.covers.map((c) => <div key={c.id}>{fmtDate(c.valid_from)}</div>)}</Td>
              <Td>
                {canCreate && x.covers.map((c) => (
                  <details key={c.id} className="text-xs">
                    <summary className="cursor-pointer font-bold text-ink/60 hover:text-ocean">End {c.scheme}</summary>
                    <ActionForm action={endCover.bind(null, c.id)} submitLabel="End cover" className="mt-2 flex min-w-56 flex-col gap-2" submitClassName={btnGhost}
                      confirm="End this cover? The history is kept.">
                      <input type="date" name="validTo" required defaultValue={today} aria-label="Cover ends on" className={inputCls} />
                      <input name="reason" required minLength={3} maxLength={200} placeholder="e.g. Moved to the overseas scheme" aria-label="Reason" className={inputCls} />
                    </ActionForm>
                  </details>
                ))}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canCreate && (
        <Card title="Add cover">
          {live.length === 0 ? <p className="text-sm text-ink/70">Add a scheme first.</p> : (
            <ActionForm action={addCover} submitLabel="Add cover" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Select label="Person" name="personId" id="cv-person" required placeholder="Choose..."
                options={people.map((x) => ({ value: x.person_id, label: `${x.title ? x.title + " " : ""}${x.name}${x.covers.length ? "" : " (no cover)"}` }))} />
              <Select label="Scheme" name="schemeId" id="cv-scheme" required placeholder="Choose..." options={live.map((s) => ({ value: s.id, label: s.name }))} />
              <Field label="Member number" name="memberNo" id="cv-member" />
              <Field label="Cover starts" name="validFrom" id="cv-from" type="date" required defaultValue={today} />
            </ActionForm>
          )}
        </Card>
      )}
    </div>
  );
}

export async function SchemesSection() {
  const { ctx, run, today, year } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "welfare.health.view")) return <NoAccess />;
  const schemes = await run((tx) => listSchemes(tx, { today, year }));
  const premiums = schemes.filter((s) => (!s.valid_to || s.valid_to > today) && s.annual_premium_minor && s.currency === "KES")
    .reduce((a, s) => a + BigInt(s.annual_premium_minor!) * BigInt(s.members), 0n);

  return (
    <div className="space-y-5">
      <SectionIntro text="The schemes the Diocese uses: the public scheme, private insurers, a diocesan medical fund and overseas cover for students abroad. Limits and premiums are what the Diocese's contract says; statutory contribution rates are not assumed here." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Schemes in force" value={schemes.filter((s) => !s.valid_to || s.valid_to > today).length} />
        <Stat label="Members covered" value={schemes.reduce((a, s) => a + s.members, 0)} />
        <Stat label="Annual premiums (KES schemes)" value={money(premiums)} hint="Premium per member x members today" />
      </div>
      <Card title="Schemes">
        <Table head={["Scheme", "Kind", "Provider / policy", "Inpatient limit", "Outpatient limit", "Premium per member", "Members", `Bills ${year}`, "In force"]} empty="No schemes yet.">
          {schemes.map((s) => (
            <tr key={s.id}>
              <Td className="font-semibold">{s.name}{s.notes && <div className="text-xs font-normal text-ink/60">{s.notes}</div>}</Td>
              <Td>{SCHEME_KINDS[s.kind]}</Td>
              <Td>{s.provider}<div className="text-xs text-ink/60">{s.policy_no ?? ""}</div></Td>
              <Td className="tabular-nums">{s.inpatient_limit_minor ? money(s.inpatient_limit_minor, s.currency) : "-"}</Td>
              <Td className="tabular-nums">{s.outpatient_limit_minor ? money(s.outpatient_limit_minor, s.currency) : "-"}</Td>
              <Td className="tabular-nums">{s.annual_premium_minor ? money(s.annual_premium_minor, s.currency) : "-"}</Td>
              <Td className="tabular-nums">{s.members}</Td>
              <Td className="tabular-nums">{money(s.claimed_year_kes_minor)}</Td>
              <Td className="text-xs">{fmtDate(s.valid_from)} to {s.valid_to ? fmtDate(s.valid_to) : "open"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {can(p, "welfare.health.create") && (
        <Card title="Add a scheme">
          <ActionForm action={addScheme} submitLabel="Add scheme" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Name" name="name" id="sc-name" required placeholder="e.g. Clergy inpatient cover 2027" />
            <Select label="Kind" name="kind" id="sc-kind" required placeholder="Choose..." options={opts(SCHEME_KINDS)} />
            <PartySelect use="medical_schemes" label="Provider / insurer" name="provider" id="sc-provider" required />
            <Field label="Policy number" name="policyNo" id="sc-policy" />
            <Select label="Currency" name="currency" id="sc-cur" options={CURRENCIES.map((c) => ({ value: c, label: c }))} defaultValue="KES" />
            <Field label="Inpatient limit per member" name="inpatient" id="sc-in" inputMode="decimal" />
            <Field label="Outpatient limit per member" name="outpatient" id="sc-out" inputMode="decimal" />
            <Field label="Annual premium per member" name="premium" id="sc-prem" inputMode="decimal" hint="From the contract or quotation." />
            <Field label="In force from" name="validFrom" id="sc-from" type="date" required defaultValue={today} />
            <Field label="Until (optional)" name="validTo" id="sc-to" type="date" />
            <Field label="Notes" name="notes" id="sc-notes" className="md:col-span-2" />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
