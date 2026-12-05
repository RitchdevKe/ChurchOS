import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { todayIn } from "@/lib/fleet/queries";
import { coverHistory, listExpenses, listReports, listStudies } from "@/lib/welfare/queries";
import {
  FUNDING, LEVELS, REPORT_KINDS, STUDENT_TYPES, STUDY_STATUS, abroad, countryName, money, reportState,
} from "@/lib/welfare/catalog";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, Table, Td, btnGhost, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { addReport, receiveReport, setStudyStatus } from "../../actions";
import { ExpenseTable } from "../../_sections/Expenses";

export const metadata = { title: "Student · Welfare" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal;
  const today = todayIn(ctx.tenant.timezone);
  const year = today.slice(0, 4);
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [exists] = await tx`SELECT 1 FROM study_programmes WHERE id = ${id}`;
    if (!exists) return null;
    const [s] = await listStudies(tx, p, { id, year, today });
    if (!s) return { s: null } as const;
    const [reports, expenses, earlier, cover] = await Promise.all([
      listReports(tx, p, { programmeId: id }),
      listExpenses(tx, p, { programmeId: id, limit: 500 }),
      listStudies(tx, p, { personId: s.person_id, year, today }),
      can(p, "welfare.health.view") ? coverHistory(tx, s.person_id) : Promise.resolve([]),
    ]);
    // A student's welfare file is sensitive personal data: record who opened it.
    await audit(tx, { action: "welfare.study.view_record", entityType: "study_programmes", entityId: id, actorUserId: ctx.user.id,
      details: { person_id: s.person_id } });
    return { s, reports, expenses, earlier: earlier.filter((x) => x.id !== id), cover } as const;
  });
  if (!data) notFound();
  if (!data.s) return <NoAccess />;
  const { s, reports, expenses, earlier, cover } = data;
  const canEdit = can(p, "welfare.study.create", { orgUnitId: s.org_unit_id }) && !["completed", "withdrawn"].includes(s.status);
  const st = STUDY_STATUS[s.status];
  const total = (f: (e: (typeof expenses)[number]) => boolean) => expenses.filter(f).reduce((a, e) => a + BigInt(e.amount_kes_minor), 0n);
  const dioceseAll = total((e) => e.paid_by === "diocese" && e.status === "paid");
  const sponsorAll = total((e) => e.paid_by === "sponsor");
  const committed = total((e) => e.status === "approved");
  const currentCover = cover.filter((c) => c.valid_from <= today && (!c.valid_to || c.valid_to > today));

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Welfare <span className="mx-1 text-ice/50">›</span> <Link href="/welfare" className="hover:underline">Education</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{s.title ? `${s.title} ` : ""}{s.student}</h1>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <p className="mt-1 text-sm text-ice/85">
          {STUDENT_TYPES[s.student_type]} · {LEVELS[s.level]}, {s.field} · {s.institution_name}{s.city ? `, ${s.city}` : ""} · {countryName(s.country)}
        </p>
      </header>
      <RegistrationTag className="-mt-2 mb-5" refs={[{ kind: "person", id: s.person_id }, { kind: "org_unit", id: s.org_unit_id }]} />

      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <Card title="Studies">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <dt className="text-ink/60">Where</dt><dd className="font-semibold">{s.institution_name}{s.city ? `, ${s.city}` : ""} ({countryName(s.country)}{abroad(s.country) ? ", abroad" : ""})</dd>
              <dt className="text-ink/60">Programme</dt><dd>{LEVELS[s.level]} · {s.field}</dd>
              <dt className="text-ink/60">From</dt><dd>{fmtDate(s.start_on)}</dd>
              <dt className="text-ink/60">{s.ended_on ? "Ended" : "Expected to end"}</dt><dd>{fmtDate(s.ended_on ?? s.expected_end_on)}</dd>
              <dt className="text-ink/60">Funding</dt><dd>{FUNDING[s.funding]}</dd>
              {s.sponsor_name && <><dt className="text-ink/60">Sponsor</dt><dd className="font-semibold">{s.sponsor_name}{s.sponsor_reference ? ` · ${s.sponsor_reference}` : ""}</dd></>}
              {s.sponsor_covers && <><dt className="text-ink/60">Sponsor covers</dt><dd>{s.sponsor_covers}</dd></>}
              <dt className="text-ink/60">Diocese&apos;s annual budget</dt><dd>{s.annual_budget_minor ? money(s.annual_budget_minor, s.currency) : "Not set"}</dd>
              {s.status_note && <><dt className="text-ink/60">Status note</dt><dd>{s.status_note}</dd></>}
            </dl>
          </Card>
          <Card title="Cost">
            <div className="grid gap-4 text-sm sm:grid-cols-4">
              <div><div className="text-xs font-bold uppercase text-ocean/70">Diocese paid, {year}</div><div className="text-lg font-black tabular-nums">{money(s.spent_year_kes_minor)}</div></div>
              <div><div className="text-xs font-bold uppercase text-ocean/70">Diocese paid, all years</div><div className="text-lg font-black tabular-nums">{money(dioceseAll)}</div></div>
              <div><div className="text-xs font-bold uppercase text-ocean/70">Approved, not yet paid</div><div className="text-lg font-black tabular-nums">{money(committed)}</div></div>
              <div><div className="text-xs font-bold uppercase text-ocean/70">Paid by the sponsor</div><div className="text-lg font-black tabular-nums">{money(sponsorAll)}</div></div>
            </div>
          </Card>
          <Card title="Expenses" actions={<Link href="/welfare?tab=expenses" className="text-xs font-bold text-ocean underline">Request an expense</Link>}>
            <ExpenseTable rows={expenses} showPerson={false} empty="No expenses recorded for these studies." />
          </Card>
          <Card title="Reports">
            <Table head={["Report", "Covers", "Due", "Received", "State", ""]} empty="No reports expected yet.">
              {reports.map((r) => {
                const rs = reportState(today, r.due_on, r.submitted_on);
                return (
                  <tr key={r.id}>
                    <Td>{REPORT_KINDS[r.kind]}{r.note && <div className="text-xs text-ink/60">{r.note}</div>}</Td>
                    <Td>{r.period_label}</Td><Td>{fmtDate(r.due_on)}</Td><Td>{r.submitted_on ? fmtDate(r.submitted_on) : "-"}</Td>
                    <Td><Badge tone={rs.tone}>{rs.label}</Badge></Td>
                    <Td>{!r.submitted_on && can(p, "welfare.study.create", { orgUnitId: s.org_unit_id }) && (
                      <details className="text-xs">
                        <summary className="cursor-pointer font-bold text-ink/60 hover:text-ocean">Mark received</summary>
                        <ActionForm action={receiveReport.bind(null, r.id)} submitLabel="Received" className="mt-2 flex min-w-48 flex-col gap-2" submitClassName={btnGhost}>
                          <input type="date" name="submittedOn" required defaultValue={today} max={today} aria-label="Date received" className={inputCls} />
                          <input name="note" maxLength={300} placeholder="Note (optional)" aria-label="Note" className={inputCls} />
                        </ActionForm>
                      </details>
                    )}</Td>
                  </tr>
                );
              })}
            </Table>
          </Card>
          {earlier.length > 0 && (
            <Card title="Other studies of this person">
              <ul className="space-y-1 text-sm">
                {earlier.map((x) => (
                  <li key={x.id}><Link href={`/welfare/studies/${x.id}`} className="font-bold text-ocean underline">{LEVELS[x.level]}, {x.field}</Link> · {x.institution_name} · {fmtDate(x.start_on)} to {fmtDate(x.ended_on ?? x.expected_end_on)} · {STUDY_STATUS[x.status].label}</li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        <aside className="space-y-5">
          {can(p, "welfare.health.view") && (
            <Card title="Medical cover">
              {currentCover.length === 0 ? <p className="text-sm font-bold text-amber-800">No medical cover today.</p> : (
                <ul className="space-y-1 text-sm">{currentCover.map((c) => <li key={c.id}>{c.scheme}{c.member_no ? ` · ${c.member_no}` : ""}</li>)}</ul>
              )}
              {abroad(s.country) && <p className="mt-2 text-xs text-ink/60">Studying abroad: check the cover works in {countryName(s.country)}.</p>}
              <Link href="/welfare/health-insurance" className="mt-2 inline-block text-xs font-bold text-ocean underline">Health insurance</Link>
            </Card>
          )}
          {canEdit && (
            <Card title="Expect a report">
              <ActionForm action={addReport.bind(null, id)} submitLabel="Add" className="space-y-3">
                <Select label="Report" name="kind" id="rp-kind" required placeholder="Choose..." options={opts(REPORT_KINDS)} />
                <Field label="Covers" name="periodLabel" id="rp-period" required placeholder="e.g. Semester 1, 2026/27" />
                <Field label="Due" name="dueOn" id="rp-due" type="date" required />
              </ActionForm>
            </Card>
          )}
          {canEdit && (
            <Card title="Change status">
              <ActionForm action={setStudyStatus.bind(null, id)} submitLabel="Update status" className="space-y-3" confirm="Change the status of these studies?">
                <Select label="New status" name="status" id="ss-status" required placeholder="Choose..."
                  options={opts({ active: "Studying", suspended: "Suspended", completed: "Completed", withdrawn: "Withdrawn" })} />
                <Field label="Ended on (completed or withdrawn)" name="endedOn" id="ss-ended" type="date" max={today} />
                <div>
                  <label className={labelCls} htmlFor="ss-note">Note (needed to suspend or withdraw)</label>
                  <textarea id="ss-note" name="note" maxLength={300} rows={2} className={inputCls} />
                </div>
              </ActionForm>
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
