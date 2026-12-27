"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { kes } from "@/lib/fleet/catalog";
import { todayIn } from "@/lib/fleet/queries";
import { nearestHolders, notify, resolveNotices } from "@/lib/notifications";
import { emailNotices } from "@/lib/notification-mail";
import { ALLOWANCE_KINDS, CHOOSABLE, CLERGY, isMonth, monthLabel, monthStart, nextMonth } from "@/lib/clergy/clergy";
import { closeAffairs } from "@/lib/clergy/closure";
import { SERVICE } from "@/lib/requests/service";
import type { AppContext } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import type { ActionResult } from "@/components/ActionForm";

const opt = (max: number) => z.string().trim().max(max).default("").transform((s) => s || null);
const day = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} is required.`);
const paths = (personId: string) => ["/welfare/clergy", `/welfare/clergy/${personId}`, "/approvals", "/home"];

type Person = { id: string; name: string; status: string; unit: string };
/** Lock the priest and check the permission covers their unit; `run` turns database refusals into plain words. */
function run(permission: string, personId: string, fn: (ctx: AppContext, tx: Tx, p: Person) => Promise<string>): Promise<ActionResult> {
  return settingsAction(permission, paths(personId), async (ctx, tx) => {
    if (!/^[0-9a-f-]{36}$/i.test(personId)) throw new UserError("Choose a priest.");
    const [p] = await tx<Person[]>`
      SELECT id, concat_ws(' ', title, full_name) AS name, status, coalesce(home_org_unit_id, tenant_root_unit(tenant_id)) AS unit
        FROM persons WHERE id = ${personId} AND category = 'clergy' FOR UPDATE`;
    if (!p) throw new UserError("That priest is not registered.");
    assertCan(ctx.principal, permission, { orgUnitId: p.unit });
    try { return await fn(ctx, tx, p); } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/clergy_allowances_maker_checker/.test(msg)) throw new UserError("You requested this allowance, so another person must approve it.");
      if (/clergy_allowances_one_per_kind/.test(msg)) throw new UserError("They already have that allowance for some of those months. End it first.");
      if (/clergy_deaths_two_people/.test(msg)) throw new UserError("You reported this, so another person must confirm it.");
      if (/clergy_deaths_one/.test(msg)) throw new UserError("A death has already been reported for this priest.");
      throw e;
    }
  });
}
const alive = (p: Person) => { if (p.status === "deceased") throw new UserError(`${p.name} is recorded as deceased.`); };

export async function changeStatus(personId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    status: z.string().refine((s) => s in CHOOSABLE, "Choose the new status."), from: day("The start date"),
    returnOn: z.string().default(""), place: opt(200), reference: opt(100), note: opt(500),
  }).safeParse(Object.fromEntries(form));
  if (!r.success) return { error: r.error.issues[0]?.message };
  const v = r.data;
  return run(CLERGY.create, personId, async (ctx, tx, p) => {
    alive(p);
    const today = todayIn(ctx.tenant.timezone);
    if (v.from > today) throw new UserError("Record a status on or after the day it starts, not before.");
    const returnOn = /^\d{4}-\d{2}-\d{2}$/.test(v.returnOn) && !["ministry", "retired"].includes(v.status) ? v.returnOn : null;
    if (returnOn && returnOn <= v.from) throw new UserError("The expected return must be after the start.");
    const [cur] = await tx<{ id: string; status: string; valid_from: string }[]>`SELECT id, status, valid_from::text FROM clergy_statuses WHERE person_id = ${personId} AND valid_to IS NULL FOR UPDATE`;
    if (cur && v.from <= cur.valid_from) throw new UserError(`Their current status started on ${cur.valid_from}; the new one must start after that.`);
    if (cur) await tx`UPDATE clergy_statuses SET valid_to = ${v.from}, ended_by = ${ctx.user.id} WHERE id = ${cur.id}`;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO clergy_statuses (tenant_id, person_id, status, valid_from, expected_return_on, place, reference, note, created_by)
      VALUES (app_tenant_id(), ${personId}, ${v.status}, ${v.from}, ${returnOn}, ${v.place}, ${v.reference}, ${v.note}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "welfare.clergy.status", entityType: "clergy_statuses", entityId: row.id, actorUserId: ctx.user.id,
      details: { person_id: personId, from: cur?.status ?? null, to: v.status, valid_from: v.from } });
    return `${p.name}: ${CHOOSABLE[v.status].toLowerCase()} from ${v.from}. Check whether their allowances should change.`;
  });
}

export async function requestAllowance(personId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const kind = String(form.get("kind") ?? ""), from = String(form.get("from") ?? ""), note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  if (!(kind in ALLOWANCE_KINDS)) return { error: "Choose the allowance." };
  if (!isMonth(from)) return { error: "Choose the first month." };
  return run(CLERGY.create, personId, async (ctx, tx, p) => {
    alive(p);
    let amount: bigint | null = null;
    try { amount = parseMoneyToMinor(String(form.get("amount") ?? "")); } catch { /* reported below */ }
    if (!amount) throw new UserError("Enter the monthly amount, with at most 2 decimals.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO clergy_allowances (tenant_id, person_id, kind, monthly_minor, valid_from, note, requested_by)
      VALUES (app_tenant_id(), ${personId}, ${kind}, ${amount.toString()}, ${monthStart(from)}, ${note}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "welfare.allowance.request", entityType: "clergy_allowances", entityId: row.id, actorUserId: ctx.user.id,
      details: { person_id: personId, kind, monthly_minor: amount.toString(), from } });
    const told = await notify(tx, await nearestHolders(tx, CLERGY.approve, p.unit, [ctx.user.id]), { title: "An allowance needs your approval",
      body: `${p.name}: ${ALLOWANCE_KINDS[kind].toLowerCase()}, ${kes(amount.toString())} a month.`, href: `/welfare/clergy/${personId}`,
      entityType: "clergy_allowances", entityId: row.id, needsAction: true });
    emailNotices(ctx.tenant.id, told);
    return told.length ? "Sent for approval." : "Saved, but nobody can approve it yet. Tell your administrator.";
  });
}

async function lockAllowance(tx: Tx, personId: string, id: string) {
  const [a] = /^[0-9a-f-]{36}$/i.test(id) ? await tx<{ id: string; status: string; kind: string; requested_by: string; valid_from: string; valid_to: string | null }[]>`
    SELECT id, status, kind, requested_by, valid_from::text, valid_to::text FROM clergy_allowances WHERE id = ${id} AND person_id = ${personId} FOR UPDATE` : [];
  if (!a) throw new UserError("That allowance does not exist.");
  return a;
}
async function decideAllowance(personId: string, id: string, form: FormData, to: "approved" | "rejected"): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  if (to === "rejected" && !note) return { error: "Give a reason." };
  return run(CLERGY.approve, personId, async (ctx, tx, p) => {
    if (to === "approved") alive(p);
    const a = await lockAllowance(tx, personId, id);
    if (a.status !== "requested") throw new UserError("That allowance has already been decided.");
    if (a.requested_by === ctx.user.id) throw new UserError("You requested this allowance, so another person must decide it.");
    const [own] = await tx`SELECT 1 FROM users WHERE id = ${ctx.user.id} AND person_id = ${personId}`;
    if (own) throw new UserError("You cannot decide your own allowance.");
    await tx`UPDATE clergy_allowances SET status = ${to}, decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${id}`;
    await audit(tx, { action: `welfare.allowance.${to === "approved" ? "approve" : "reject"}`, entityType: "clergy_allowances", entityId: id, actorUserId: ctx.user.id, details: { person_id: personId, note } });
    await resolveNotices(tx, "clergy_allowances", id);
    await notify(tx, [a.requested_by], { title: `The allowance you requested was ${to}`, body: `${p.name}: ${ALLOWANCE_KINDS[a.kind].toLowerCase()}.${note ? ` ${note}` : ""}`,
      href: `/welfare/clergy/${personId}`, entityType: "clergy_allowances", entityId: id });
    return `Allowance ${to}.`;
  });
}
export async function approveAllowance(personId: string, id: string, _: ActionResult, form: FormData): Promise<ActionResult> { return decideAllowance(personId, id, form, "approved"); }
export async function rejectAllowance(personId: string, id: string, _: ActionResult, form: FormData): Promise<ActionResult> { return decideAllowance(personId, id, form, "rejected"); }

export async function endAllowance(personId: string, id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const last = String(form.get("last") ?? ""), reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (!isMonth(last)) return { error: "Choose the last month to pay." };
  if (reason.length < 3) return { error: "Say why it stops." };
  return run(CLERGY.create, personId, async (ctx, tx) => {
    const a = await lockAllowance(tx, personId, id);
    if (a.status !== "approved" || a.valid_to) throw new UserError("Only an allowance still being paid can be stopped.");
    const stop = monthStart(nextMonth(last));
    if (stop <= a.valid_from) throw new UserError(`It starts in ${monthLabel(a.valid_from.slice(0, 7))}; the last month cannot be before that.`);
    await tx`UPDATE clergy_allowances SET valid_to = ${stop}, ended_by = ${ctx.user.id}, end_reason = ${reason} WHERE id = ${id}`;
    await audit(tx, { action: "welfare.allowance.end", entityType: "clergy_allowances", entityId: id, actorUserId: ctx.user.id, details: { person_id: personId, last_month: last, reason } });
    return `Stops after ${monthLabel(last)}.`;
  });
}

export async function reportDeath(personId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ diedOn: day("The date of death"), reference: opt(100), note: opt(500) }).safeParse(Object.fromEntries(form));
  if (!r.success) return { error: r.error.issues[0]?.message };
  const v = r.data;
  return run(CLERGY.create, personId, async (ctx, tx, p) => {
    alive(p);
    if (v.diedOn > todayIn(ctx.tenant.timezone)) throw new UserError("The date of death cannot be in the future.");
    const [row] = await tx<{ id: string }[]>`INSERT INTO clergy_deaths (tenant_id, person_id, died_on, reference, note, reported_by)
      VALUES (app_tenant_id(), ${personId}, ${v.diedOn}, ${v.reference}, ${v.note}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "welfare.clergy.report_death", entityType: "clergy_deaths", entityId: row.id, actorUserId: ctx.user.id, details: { person_id: personId, died_on: v.diedOn } });
    const told = await notify(tx, await nearestHolders(tx, CLERGY.approve, p.unit, [ctx.user.id]), { title: "A clergy record needs your confirmation",
      body: `A death was reported: ${p.name}.`, href: `/welfare/clergy/${personId}`, entityType: "clergy_deaths", entityId: row.id, needsAction: true });
    emailNotices(ctx.tenant.id, told);
    return "Reported. Nothing changes until another authorised person confirms it.";
  });
}

async function openReport(tx: Tx, personId: string) {
  const [d] = await tx<{ id: string; died_on: string; reported_by: string; status: string }[]>`
    SELECT id, died_on::text, reported_by, status FROM clergy_deaths WHERE person_id = ${personId} AND status <> 'cancelled' FOR UPDATE`;
  if (!d || d.status !== "reported") throw new UserError(d ? "This has already been confirmed." : "There is no report to act on.");
  return d;
}

export async function confirmDeath(personId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return run(CLERGY.approve, personId, async (ctx, tx, p) => {
    const d = await openReport(tx, personId);
    if (d.reported_by === ctx.user.id) throw new UserError("You reported this, so another person must confirm it.");
    const { closure, released } = await closeAffairs(tx, { personId, diedOn: d.died_on, by: ctx.user.id, today: todayIn(ctx.tenant.timezone) });
    await tx`UPDATE clergy_deaths SET status = 'confirmed', decided_by = ${ctx.user.id}, decided_at = now(), closure = ${tx.json(closure)} WHERE id = ${d.id}`;
    await audit(tx, { action: "welfare.clergy.confirm_death", entityType: "clergy_deaths", entityId: d.id, actorUserId: ctx.user.id, details: { person_id: personId, died_on: d.died_on, done: closure.done } });
    await resolveNotices(tx, "clergy_deaths", d.id);
    // HR and welfare stop payments and see what is left to do.
    const hr = await nearestHolders(tx, CLERGY.export, p.unit, [ctx.user.id]);
    const ids = await notify(tx, hr, { title: "A clergy record changed: action needed", body: `${p.name} died on ${d.died_on}. Stop payments and see what is left to do.`,
      href: `/welfare/clergy/${personId}`, entityType: "clergy_deaths", entityId: d.id });
    for (const r of released) {
      await resolveNotices(tx, "service_requests", r.id);
      ids.push(...await notify(tx, await nearestHolders(tx, SERVICE.decide, r.department_id), { title: `Service request ${r.number} needs someone new`, href: `/requests/service/${r.id}`,
        entityType: "service_requests", entityId: r.id, needsAction: true }));
    }
    emailNotices(ctx.tenant.id, ids);
    return `Confirmed. ${closure.todo.length ? "See what is left to do below." : "Nothing else is left to do."}`;
  });
}

export async function cancelDeathReport(personId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (reason.length < 3) return { error: "Say why the report is wrong." };
  return run(CLERGY.view, personId, async (ctx, tx, p) => {
    const d = await openReport(tx, personId);
    if (d.reported_by !== ctx.user.id) assertCan(ctx.principal, CLERGY.approve, { orgUnitId: p.unit });
    await tx`UPDATE clergy_deaths SET status = 'cancelled', decided_by = ${ctx.user.id}, decided_at = now(), cancel_reason = ${reason} WHERE id = ${d.id}`;
    await audit(tx, { action: "welfare.clergy.cancel_death_report", entityType: "clergy_deaths", entityId: d.id, actorUserId: ctx.user.id, details: { person_id: personId, reason } });
    await resolveNotices(tx, "clergy_deaths", d.id);
    return "Report cancelled. Nothing was changed.";
  });
}
