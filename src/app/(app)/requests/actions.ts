"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError, toResult } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError, assertCan } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { nextDocumentNumber } from "@/lib/accounting/numbering";
import { todayIn } from "@/lib/fleet/queries";
import { holders, nearestHolders, notify, resolveNotices, type Notice } from "@/lib/notifications";
import { emailNotices } from "@/lib/notification-mail";
import { OPEN, RECOMMENDATIONS, SERVICE, addServiceEvent, departments, listService, serviceActions, type ServiceRow } from "@/lib/requests/service";
import { requireContext, type AppContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import type { ActionResult } from "@/components/ActionForm";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const paths = (id: string) => ["/home", "/requests", "/requests/desk", "/approvals", `/requests/service/${id}`];
const about = (r: { id: string }): Pick<Notice, "href" | "entityType" | "entityId"> => ({ href: `/requests/service/${r.id}`, entityType: "service_requests", entityId: r.id });

/** Titles are used as email subjects, so they carry the number and never the subject of the request. */
async function tellDesk(ctx: AppContext, tx: Tx, r: { id: string; number: string; department_id: string }, title: string, exclude: string[]) {
  const told = await notify(tx, await nearestHolders(tx, SERVICE.decide, r.department_id, exclude), { ...about(r), title, needsAction: true });
  emailNotices(ctx.tenant.id, told);
  return told.length;
}

export async function askDepartment(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    departmentId: z.string().uuid("Choose the department."),
    subject: z.string().trim().min(3, "Say briefly what you need.").max(120),
    details: z.string().trim().min(5, "Describe what you need.").max(3000),
    neededBy: z.string().trim().default("").refine((s) => s === "" || /^\d{4}-\d{2}-\d{2}$/.test(s), "Check the date."),
  }).safeParse(Object.fromEntries(form));
  if (!r.success) return { error: r.error.issues[0]?.message };
  const v = r.data;
  let id: string;
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, SERVICE.create);
    id = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const today = todayIn(ctx.tenant.timezone);
      if (v.neededBy && v.neededBy < today) throw new UserError("The date you need it by has passed.");
      const dept = (await departments(tx)).find((d) => d.id === v.departmentId);
      if (!dept) throw new UserError("Choose a department from the list.");
      const number = await nextDocumentNumber(tx, "service_request", "SRQ", today, dept.code);
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO service_requests (tenant_id, number, subject, details, urgent, needed_by, requested_by, department_id)
        VALUES (app_tenant_id(), ${number}, ${v.subject}, ${v.details}, ${form.get("urgent") === "on"}, ${v.neededBy || null}, ${ctx.user.id}, ${dept.id}) RETURNING id`;
      await addServiceEvent(tx, row.id, ctx.user.id, "created", { toUnit: dept.id });
      await audit(tx, { action: "requests.service.create", entityType: "service_requests", entityId: row.id, actorUserId: ctx.user.id, details: { number, department: dept.code } });
      await tellDesk(ctx, tx, { id: row.id, number, department_id: dept.id }, `New service request ${number}`, [ctx.user.id]);
      return row.id;
    });
  } catch (e) {
    unstable_rethrow(e);
    return toResult(e);
  }
  redirect(`/requests/service/${id}`);
}

/** Lock the request, reload it as this person sees it, and check the step is open to them. */
async function step(permission: string, id: string, action: keyof ReturnType<typeof serviceActions>, fn: (ctx: AppContext, tx: Tx, r: ServiceRow) => Promise<string>) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "That request does not exist." };
  return settingsAction(permission, paths(id), async (ctx, tx) => {
    await tx`SELECT 1 FROM service_requests WHERE id = ${id} FOR UPDATE`;
    const [r] = await listService(tx, ctx.principal, { id });
    if (!r) throw new UserError("That request does not exist.");
    if (!serviceActions(ctx.principal, r)[action]) {
      if (action === "decide" && r.appraised_by === ctx.user.id) throw new UserError("You appraised this request, so another person must decide it.");
      if (["approved", "rejected", "withdrawn"].includes(r.status)) throw new UserError("This request is already closed.");
      throw new ForbiddenError(permission);
    }
    return fn(ctx, tx, r);
  });
}
const log = (tx: Tx, ctx: AppContext, r: ServiceRow, action: string, details: Record<string, unknown> = {}) =>
  audit(tx, { action: `requests.service.${action}`, entityType: "service_requests", entityId: r.id, actorUserId: ctx.user.id, details: { number: r.number, ...details } });

export async function assignRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return step(SERVICE.decide, id, "assign", async (ctx, tx, r) => {
    const person = (await holders(tx, SERVICE.work, r.department_id, [r.requested_by])).find((h) => h.user_id === text(form, "userId"));
    if (!person) throw new UserError("Choose someone who works on this department's requests.");
    if (person.user_id === r.assigned_to) throw new UserError(`${person.name} already has this request.`);
    await tx`UPDATE service_requests SET status = 'pending', assigned_to = ${person.user_id}, assigned_at = now(), recommendation = NULL, findings = NULL,
               estimated_cost_minor = NULL, appraised_by = NULL, appraised_at = NULL WHERE id = ${id}`;
    const note = text(form, "note").slice(0, 1000) || null;
    await addServiceEvent(tx, id, ctx.user.id, "assigned", { toUser: person.user_id });
    if (note) await addServiceEvent(tx, id, ctx.user.id, "note", { note, internal: true });
    await log(tx, ctx, r, "assign", { assigned_to: person.user_id, from: r.assigned_to });
    await resolveNotices(tx, "service_requests", id);
    if (person.user_id !== ctx.user.id) emailNotices(ctx.tenant.id, await notify(tx, [person.user_id], { ...about(r), title: `Service request ${r.number} assigned to you`, needsAction: true }));
    await notify(tx, [r.requested_by], { ...about(r), title: `Your request ${r.number} was assigned`, body: `${r.department} is handling it.` });
    return `Assigned to ${person.name}.`;
  });
}

export async function referRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return step(SERVICE.decide, id, "refer", async (ctx, tx, r) => {
    const dept = (await departments(tx)).find((d) => d.id === text(form, "departmentId"));
    const note = text(form, "note").slice(0, 1000);
    if (!dept || dept.id === r.department_id) throw new UserError("Choose another department.");
    if (note.length < 3) throw new UserError("Say why you are sending it to them.");
    await tx`UPDATE service_requests SET status = 'received', department_id = ${dept.id}, assigned_to = NULL, assigned_at = NULL, recommendation = NULL, findings = NULL,
               estimated_cost_minor = NULL, appraised_by = NULL, appraised_at = NULL WHERE id = ${id}`;
    await addServiceEvent(tx, id, ctx.user.id, "referred", { note, toUnit: dept.id });
    await log(tx, ctx, r, "refer", { from: r.department, to: dept.name });
    await resolveNotices(tx, "service_requests", id);
    const told = await tellDesk(ctx, tx, { id, number: r.number, department_id: dept.id }, `Service request ${r.number} referred to you`, [r.requested_by]);
    emailNotices(ctx.tenant.id, await notify(tx, [r.requested_by], { ...about(r), title: `Your request ${r.number} went to another department`, body: `It is now with ${dept.name}.` }));
    return `Sent to ${dept.name}.${told ? "" : " Nobody there can assign it yet; tell your administrator."}`;
  });
}

export async function startReview(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(SERVICE.work, id, "start", async (ctx, tx, r) => {
    await tx`UPDATE service_requests SET status = 'under_review' WHERE id = ${id}`;
    await addServiceEvent(tx, id, ctx.user.id, "review_started");
    await log(tx, ctx, r, "start_review");
    await notify(tx, [r.requested_by], { ...about(r), title: `Your request ${r.number} is under review` });
    return "Review started. Record your appraisal when you are ready.";
  });
}

export async function appraiseRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const findings = text(form, "findings"), recommendation = text(form, "recommendation");
  if (!(recommendation in RECOMMENDATIONS)) return { error: "Choose what you recommend." };
  if (findings.length < 5 || findings.length > 3000) return { error: "Write what you found (5 to 3,000 characters)." };
  return step(SERVICE.work, id, "appraise", async (ctx, tx, r) => {
    let cost: bigint | null;
    try { cost = parseMoneyToMinor(text(form, "cost")); } catch { throw new UserError("The estimated cost must be an amount with at most 2 decimals."); }
    await tx`UPDATE service_requests SET recommendation = ${recommendation}, findings = ${findings}, estimated_cost_minor = ${cost?.toString() ?? null},
               appraised_by = ${ctx.user.id}, appraised_at = now() WHERE id = ${id}`;
    await addServiceEvent(tx, id, ctx.user.id, "appraised", { internal: true, note: `${RECOMMENDATIONS[recommendation]}. ${findings}`.slice(0, 3000) });
    await log(tx, ctx, r, "appraise", { recommendation, estimated_cost_minor: cost?.toString() ?? null });
    await resolveNotices(tx, "service_requests", id);
    const told = await tellDesk(ctx, tx, r, `Service request ${r.number} is ready to decide`, [r.requested_by, ctx.user.id]);
    return told ? "Appraisal saved and sent for a decision." : "Appraisal saved, but nobody else can decide this request yet. Tell your administrator.";
  });
}

async function decide(id: string, form: FormData, to: "approved" | "rejected") {
  const note = text(form, "note").slice(0, 1000);
  if (to === "rejected" && note.length < 3) return { error: "Give the requester a reason." };
  return step(SERVICE.decide, id, to === "approved" ? "decide" : "note", async (ctx, tx, r) => {
    const a = serviceActions(ctx.principal, r);
    if (!OPEN.includes(r.status)) throw new UserError("This request is already closed.");
    if (to === "rejected" && !a.decide && !a.rejectEarly) throw new UserError(r.appraised_by === ctx.user.id ? "You appraised this request, so another person must decide it." : "You cannot reject this request.");
    await tx`UPDATE service_requests SET status = ${to}, decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note || null} WHERE id = ${id}`;
    await addServiceEvent(tx, id, ctx.user.id, to, { note: note || null });
    await log(tx, ctx, r, to === "approved" ? "approve" : "reject", { note });
    await resolveNotices(tx, "service_requests", id);
    emailNotices(ctx.tenant.id, await notify(tx, [r.requested_by], { ...about(r), title: `Your request ${r.number} was ${to}`, body: note.slice(0, 300) }));
    return `Request ${r.number} ${to}. The requester has been told.`;
  });
}
export async function approveRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> { return decide(id, form, "approved"); }
export async function rejectRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> { return decide(id, form, "rejected"); }

/** The person deciding wants more work done: back to the same person, whose earlier appraisal stays in the history. */
export async function returnRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = text(form, "note").slice(0, 1000);
  if (note.length < 3) return { error: "Say what is missing." };
  return step(SERVICE.decide, id, "decide", async (ctx, tx, r) => {
    await tx`UPDATE service_requests SET status = 'pending', recommendation = NULL, findings = NULL, estimated_cost_minor = NULL, appraised_by = NULL, appraised_at = NULL WHERE id = ${id}`;
    await addServiceEvent(tx, id, ctx.user.id, "returned", { note, internal: true, toUser: r.assigned_to });
    await log(tx, ctx, r, "return", { note });
    await resolveNotices(tx, "service_requests", id);
    emailNotices(ctx.tenant.id, await notify(tx, [r.assigned_to!], { ...about(r), title: `Service request ${r.number} came back to you`, body: note.slice(0, 300), needsAction: true }));
    return `Sent back to ${r.assignee}.`;
  });
}

export async function addNote(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = text(form, "note");
  if (note.length < 2 || note.length > 3000) return { error: "Write a note (up to 3,000 characters)." };
  // Each kind of participant holds a different permission; listService and serviceActions decide.
  const ctx = await requireContext();
  const permission = [SERVICE.create, SERVICE.work, SERVICE.decide].find((p) => ctx.principal.grants.some((g) => g.permission === p)) ?? SERVICE.create;
  return step(permission, id, "note", async (ctx, tx, r) => {
    const internal = serviceActions(ctx.principal, r).internal && form.get("visible") !== "on";
    await addServiceEvent(tx, id, ctx.user.id, "note", { note, internal });
    await log(tx, ctx, r, "note", { internal });
    const tell = r.requested_by === ctx.user.id ? (r.assigned_to ? [r.assigned_to] : []) : internal ? [] : [r.requested_by];
    await notify(tx, tell, { ...about(r), title: `New note on request ${r.number}` });
    return internal ? "Note saved for the department only." : "Note saved.";
  });
}

export async function withdrawRequest(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return step(SERVICE.create, id, "withdraw", async (ctx, tx, r) => {
    const note = text(form, "note").slice(0, 1000) || null;
    await tx`UPDATE service_requests SET status = 'withdrawn' WHERE id = ${id}`;
    await addServiceEvent(tx, id, ctx.user.id, "withdrawn", { note });
    await log(tx, ctx, r, "withdraw", { note });
    await resolveNotices(tx, "service_requests", id);
    if (r.assigned_to) await notify(tx, [r.assigned_to], { ...about(r), title: `Request ${r.number} was withdrawn` });
    return "Request withdrawn.";
  });
}
