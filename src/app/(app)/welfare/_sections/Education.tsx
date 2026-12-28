import { can } from "@/lib/rbac/authz";
import { listReports, listStudies, welfarePeople, type StudyRow } from "@/lib/welfare/queries";
import {
  COUNTRIES, CURRENCIES, FUNDING, LEVELS, REPORT_KINDS, STUDENT_TYPES, STUDY_STATUS, abroad, countryName, money, reportState,
} from "@/lib/welfare/catalog";
import { PartySelect } from "@/components/PartySelect";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { addStudy } from "../actions";
import { StudyLink, ctxTx } from "./Expenses";

const place = (s: { institution_name: string; city: string | null; country: string }) =>
  `${s.institution_name}${s.city ? ", " + s.city : ""}${abroad(s.country) ? " · " + countryName(s.country) : ""}`;

export async function StudentsSection() {
  const { ctx, run, today, year } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "welfare.study.view")) return <NoAccess />;
  const canCreate = can(p, "welfare.study.create");
  const { studies, people } = await run(async (tx) => ({
    studies: await listStudies(tx, p, { year, today }),
    people: canCreate ? await welfarePeople(tx) : [],
  }));
  const open = studies.filter((s) => ["planned", "active", "suspended"].includes(s.status));
  const closed = studies.filter((s) => !["planned", "active", "suspended"].includes(s.status));
  const priests = open.filter((s) => s.student_type === "priest");
  const seminarians = open.filter((s) => s.student_type === "seminarian");
  const away = open.filter((s) => abroad(s.country));
  const spent = open.reduce((a, s) => a + BigInt(s.spent_year_kes_minor), 0n);

  const table = (rows: StudyRow[], empty: string) => (
    <Table head={["Student", "Where", "Studying", "Until", "Funding", `Diocese paid ${year}`, "Attention", "Status"]} empty={empty}>
      {rows.map((s) => (
        <tr key={s.id}>
          <Td><StudyLink id={s.id}>{s.title ? `${s.title} ` : ""}{s.student}</StudyLink><div className="text-xs text-ink/60">{STUDENT_TYPES[s.student_type]}</div></Td>
          <Td className="max-w-xs">{place(s)}</Td>
          <Td>{LEVELS[s.level]}<div className="text-xs text-ink/60">{s.field}</div></Td>
          <Td>{fmtDate(s.ended_on ?? s.expected_end_on)}</Td>
          <Td>{FUNDING[s.funding]}{s.sponsor_name && <div className="text-xs text-ink/60">{s.sponsor_name}</div>}</Td>
          <Td className="tabular-nums">{money(s.spent_year_kes_minor)}</Td>
          <Td className="text-xs">
            {s.reports_overdue > 0 && <div className="font-bold text-amber-800">{s.reports_overdue} report{s.reports_overdue > 1 ? "s" : ""} overdue</div>}
            {s.awaiting > 0 && <div>{s.awaiting} expense{s.awaiting > 1 ? "s" : ""} open</div>}
            {!s.covered && ["planned", "active", "suspended"].includes(s.status) && <div className="font-bold text-amber-800">No medical cover</div>}
          </Td>
          <Td><Badge tone={STUDY_STATUS[s.status].tone}>{STUDY_STATUS[s.status].label}</Badge></Td>
        </tr>
      ))}
    </Table>
  );

  return (
    <div className="space-y-5">
      <SectionIntro text="Priests furthering their studies and seminarians in formation, where they study, who funds them and what the Diocese has paid this year. Open a student for their reports, expenses and history." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Priests in studies" value={priests.length} />
        <Stat label="Seminarians" value={seminarians.length} />
        <Stat label="Studying abroad" value={away.length} hint={away.length ? [...new Set(away.map((s) => countryName(s.country)))].join(", ") : undefined} />
        <Stat label={`Paid by the Diocese, ${year}`} value={money(spent)} />
      </div>
      <Card title="In studies now">{table(open, "Nobody is recorded as studying.")}</Card>
      {canCreate && (
        <Card title="Add a student">
          <ActionForm action={addStudy} submitLabel="Add student" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Person" name="personId" id="st-person" required placeholder="Choose..." className="md:col-span-2"
              hint="Register the person in Registration first if they are not listed."
              options={people.map((x) => ({ value: x.id, label: `${x.name} (${x.category})` }))} />
            <Select label="Priest or seminarian" name="studentType" id="st-type" options={opts(STUDENT_TYPES)} defaultValue="priest" />
            <Select label="Level" name="level" id="st-level" required placeholder="Choose..." options={opts(LEVELS)} />
            <PartySelect use="study_programmes" label="University, college or seminary" name="institution" id="st-inst" required className="md:col-span-2" />
            <Select label="Country" name="country" id="st-country" defaultValue="KE"
              options={COUNTRIES.map((c) => ({ value: c, label: countryName(c) }))} />
            <Field label="City" name="city" id="st-city" />
            <Field label="Field of study" name="field" id="st-field" required className="md:col-span-2" placeholder="e.g. Canon Law" />
            <Field label="Start" name="startOn" id="st-start" type="date" required />
            <Field label="Expected end" name="expectedEndOn" id="st-end" type="date" required />
            <Select label="Funding" name="funding" id="st-funding" options={opts(FUNDING)} defaultValue="diocese" />
            <Field label="Sponsor (scholarship)" name="sponsorName" id="st-sponsor" placeholder="e.g. a foundation or a diocese abroad" />
            <Field label="Sponsor reference" name="sponsorReference" id="st-sref" />
            <Field label="What the sponsor covers" name="sponsorCovers" id="st-scovers" placeholder="e.g. Tuition and accommodation" />
            <Select label="Currency of the studies" name="currency" id="st-cur" options={CURRENCIES.map((c) => ({ value: c, label: c }))} defaultValue="KES" />
            <Field label="Diocese's annual budget" name="annualBudget" id="st-budget" inputMode="decimal" hint="Optional, in that currency." />
          </ActionForm>
        </Card>
      )}
      <Card title="Completed or withdrawn">{table(closed, "None yet.")}</Card>
    </div>
  );
}

export async function ScholarshipsSection() {
  const { ctx, run, today, year } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "welfare.study.view")) return <NoAccess />;
  const { studies, reports } = await run(async (tx) => ({
    studies: (await listStudies(tx, p, { year, today, open: true })),
    reports: await listReports(tx, p, { pendingOnly: false }),
  }));
  const sponsored = studies.filter((s) => s.funding !== "diocese");
  const pending = reports.filter((r) => !r.submitted_on);
  const overdue = pending.filter((r) => r.due_on < today);
  const sponsorPaid = sponsored.reduce((a, s) => a + BigInt(s.sponsor_year_kes_minor), 0n);

  return (
    <div className="space-y-5">
      <SectionIntro text="Students on external scholarships and the reports that keep them in good standing: results, reports to sponsors and to the Bishop, fee statements. The Financial Administrator sees what each sponsor covers and what the Diocese still pays." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="On scholarship" value={sponsored.length} hint={sponsored.filter((s) => s.funding === "mixed").length ? `${sponsored.filter((s) => s.funding === "mixed").length} shared with the Diocese` : undefined} />
        <Stat label={`Recorded as paid by sponsors, ${year}`} value={money(sponsorPaid)} />
        <Stat label="Reports outstanding" value={pending.length} />
        <Stat label="Reports overdue" value={overdue.length} />
      </div>
      <Card title="Scholarships">
        <Table head={["Student", "Sponsor", "Covers", "Reference", "Where", "Diocese pays too", "Next report"]} empty="No student is on an external scholarship.">
          {sponsored.map((s) => (
            <tr key={s.id}>
              <Td><StudyLink id={s.id}>{s.title ? `${s.title} ` : ""}{s.student}</StudyLink></Td>
              <Td className="font-semibold">{s.sponsor_name}</Td>
              <Td className="max-w-xs text-sm">{s.sponsor_covers ?? "-"}</Td>
              <Td className="text-xs">{s.sponsor_reference ?? "-"}</Td>
              <Td>{place(s)}</Td>
              <Td>{s.funding === "mixed" ? `Yes · ${money(s.spent_year_kes_minor)} in ${year}` : "No"}</Td>
              <Td>{s.next_report_due ? fmtDate(s.next_report_due) : "-"}
                {s.reports_overdue > 0 && <div className="text-xs font-bold text-amber-800">{s.reports_overdue} overdue</div>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Reports">
        <Table head={["Student", "Report", "Covers", "Due", "Received", "State"]} empty="No reports expected yet. Add them on a student's page.">
          {reports.map((r) => {
            const st = reportState(today, r.due_on, r.submitted_on);
            return (
              <tr key={r.id}>
                <Td><StudyLink id={r.programme_id}>{r.student}</StudyLink></Td>
                <Td>{REPORT_KINDS[r.kind]}{r.kind === "sponsor_report" && r.sponsor_name && <div className="text-xs text-ink/60">{r.sponsor_name}</div>}</Td>
                <Td>{r.period_label}</Td>
                <Td>{fmtDate(r.due_on)}</Td>
                <Td>{r.submitted_on ? fmtDate(r.submitted_on) : "-"}</Td>
                <Td><Badge tone={st.tone}>{st.label}</Badge></Td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}
