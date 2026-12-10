"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { assertCan, assertNotMaker } from "@/lib/rbac/authz";
import { parseMoneyToMinor, parsePercentToBp } from "@/lib/settings/guards";
import {
  NUMBERED_DOCUMENTS, STATUTORY_CODES, THRESHOLD_DOCUMENTS, codeLabel,
  type NumberingParams, type PolicyKind, type StatutoryParams, type ThresholdParams,
} from "@/lib/policy";
import type { ActionResult } from "@/components/ActionForm";

const PATH = "/settings/rules";
const KINDS = ["approval_threshold", "statutory_rate", "numbering"] as const;

const Common = z.object({
  kind: z.enum(KINDS),
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,40}$/, "A code uses lower-case letters, digits and _ only."),
  name: z.string().trim().max(120).default(""),
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "An effective date is required."),
  sourceReference: z.string().trim().max(300).default(""),
  notes: z.string().trim().max(500).default(""),
});

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** Build and validate the kind-specific parameters from the form. Throws a user-facing Error. */
function paramsFrom(kind: PolicyKind, f: FormData, roleCodes: Set<string>): ThresholdParams | StatutoryParams | NumberingParams {
  if (kind === "approval_threshold") {
    const bands: ThresholdParams["bands"] = [];
    for (let i = 0; i < 5; i++) {
      const role = str(f, `band${i}_role`);
      if (!role) continue;
      if (!roleCodes.has(role)) throw new Error("An approver role must be one of the diocese's roles.");
      const upTo = parseMoneyToMinor(str(f, `band${i}_upto`));
      const approvals = str(f, `band${i}_approvals`) === "2" ? 2 : 1;
      bands.push({ up_to_minor: upTo === null ? null : upTo.toString(), approver_role: role, approvals });
    }
    if (bands.length === 0) throw new Error("A threshold needs at least one band.");
    const open = bands.filter((b) => b.up_to_minor === null);
    if (open.length !== 1 || bands[bands.length - 1].up_to_minor !== null) {
      throw new Error("A threshold's last band must have no upper limit, and only the last band.");
    }
    for (let i = 1; i < bands.length - 1; i++) {
      if (BigInt(bands[i].up_to_minor!) <= BigInt(bands[i - 1].up_to_minor!)) throw new Error("A band's upper limit must be higher than the band before it.");
    }
    return { bands };
  }
  if (kind === "statutory_rate") {
    const method = str(f, "rateMethod");
    if (method === "percent") {
      const floor = parseMoneyToMinor(str(f, "floor"));
      const cap = parseMoneyToMinor(str(f, "cap"));
      if (floor !== null && cap !== null && cap < floor) throw new Error("A cap must be at least the minimum amount.");
      return {
        method: "percent", employee_bp: parsePercentToBp(str(f, "employee") || "0"), employer_bp: parsePercentToBp(str(f, "employer") || "0"),
        floor_minor: floor?.toString() ?? null, cap_minor: cap?.toString() ?? null,
      };
    }
    if (method === "banded") {
      const bands: { from_minor: string; to_minor: string | null; rate_bp: number }[] = [];
      for (let i = 0; i < 8; i++) {
        const rate = str(f, `sband${i}_rate`);
        if (!rate) continue;
        const from = parseMoneyToMinor(str(f, `sband${i}_from`) || "0") ?? 0n;
        const to = parseMoneyToMinor(str(f, `sband${i}_to`));
        if (to !== null && to <= from) throw new Error("A band's upper bound must be above its lower bound.");
        bands.push({ from_minor: from.toString(), to_minor: to?.toString() ?? null, rate_bp: parsePercentToBp(rate) });
      }
      if (bands.length === 0) throw new Error("A banded rate needs at least one band.");
      if (bands.at(-1)?.to_minor !== null) throw new Error("Leave the upper bound of the last band blank.");
      for (let i = 1; i < bands.length; i++) {
        if (bands[i - 1].to_minor === null || BigInt(bands[i].from_minor) !== BigInt(bands[i - 1].to_minor!)) {
          throw new Error("A band must start where the previous band ends (no gaps or overlaps).");
        }
      }
      return { method: "banded", bands };
    }
    throw new Error("A statutory rate needs a method: percentage or bands.");
  }
  const prefix = str(f, "prefix").toUpperCase();
  if (!/^[A-Z0-9]{1,8}$/.test(prefix)) throw new Error("A prefix is 1 to 8 letters or digits.");
  const padding = Number(str(f, "padding"));
  if (!Number.isInteger(padding) || padding < 3 || padding > 8) throw new Error("A sequence length must be between 3 and 8 digits.");
  return { prefix, padding, reset: str(f, "restart") === "never" ? "never" : "yearly", include_unit_code: f.get("includeUnit") === "on" };
}

export async function draftPolicy(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Common.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  const allowed = v.kind === "approval_threshold" ? THRESHOLD_DOCUMENTS : v.kind === "numbering" ? NUMBERED_DOCUMENTS : STATUTORY_CODES;
  if (allowed && !allowed.some((x) => x.code === v.code)) return { error: "A document type from the list is required." };
  if (v.kind === "statutory_rate" && !v.sourceReference) {
    return { error: "A statutory rate must cite its source, e.g. the Finance Act section or gazette notice." };
  }
  return settingsAction("settings.policy.configure", PATH, async (ctx, tx) => {
    const roleCodes = new Set((await tx<{ code: string }[]>`SELECT code FROM roles`).map((r) => r.code));
    let params;
    try { params = paramsFrom(v.kind, form, roleCodes); } catch (e) { throw new UserError((e as Error).message); }
    const [open] = await tx`SELECT 1 FROM policy_rules WHERE kind = ${v.kind} AND code = ${v.code} AND status = 'draft'`;
    if (open) throw new UserError("A draft for this item is already waiting for approval. Approve, reject or withdraw it first.");
    const [latest] = await tx<{ valid_from: string }[]>`
      SELECT valid_from::text FROM policy_rules WHERE kind = ${v.kind} AND code = ${v.code} AND status = 'approved'
       ORDER BY valid_from DESC LIMIT 1`;
    if (latest && v.validFrom <= latest.valid_from) {
      throw new UserError(`A new version must take effect after ${latest.valid_from}, when the current version started. History is never rewritten.`);
    }
    const [{ next }] = await tx<{ next: number }[]>`
      SELECT coalesce(max(version), 0) + 1 AS next FROM policy_rules WHERE kind = ${v.kind} AND code = ${v.code}`;
    const name = v.name || (STATUTORY_CODES.find((s) => s.code === v.code)?.label ?? codeLabel(v.kind, v.code));
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, source_reference, notes, created_by)
      VALUES (app_tenant_id(), ${v.kind}, ${v.code}, ${name}, ${next}, ${tx.json(params as never)}, ${v.validFrom},
              ${v.sourceReference || null}, ${v.notes || null}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "settings.policy.draft", entityType: "policy_rules", entityId: row.id, actorUserId: ctx.user.id,
      details: { kind: v.kind, code: v.code, version: next, valid_from: v.validFrom, params } });
    return `Version ${next} of ${name} drafted. Another authorised person must approve it before it takes effect.`;
  });
}

export async function decidePolicy(ruleId: string, decision: "approve" | "reject", _prev?: ActionResult, form?: FormData): Promise<ActionResult> {
  const note = String(form?.get("note") ?? "").trim().slice(0, 300) || null;
  return settingsAction("settings.policy.view", PATH, async (ctx, tx) => {
    assertCan(ctx.principal, "settings.policy.approve");
    const [r] = await tx<{ id: string; kind: string; code: string; name: string; version: number; valid_from: string; status: string; created_by: string }[]>`
      SELECT id, kind, code, name, version, valid_from::text, status, created_by FROM policy_rules WHERE id = ${ruleId} FOR UPDATE`;
    if (!r) throw new UserError("A policy version with that id does not exist.");
    if (r.status !== "draft") throw new UserError("A version that has already been decided cannot be decided again.");
    assertNotMaker(ctx.principal, r.created_by, decision);
    if (decision === "approve") {
      const [latest] = await tx<{ id: string; valid_from: string }[]>`
        SELECT id, valid_from::text FROM policy_rules
         WHERE kind = ${r.kind} AND code = ${r.code} AND status = 'approved' AND valid_to IS NULL FOR UPDATE`;
      if (latest && r.valid_from <= latest.valid_from) {
        throw new UserError(`A version must take effect after ${latest.valid_from}. Reject this draft and draft a later one.`);
      }
      if (latest) await tx`UPDATE policy_rules SET valid_to = ${r.valid_from} WHERE id = ${latest.id}`;
    }
    await tx`UPDATE policy_rules SET status = ${decision === "approve" ? "approved" : "rejected"}, decided_by = ${ctx.user.id},
               decided_at = now(), decision_note = ${note} WHERE id = ${ruleId}`;
    await audit(tx, { action: `settings.policy.${decision}`, entityType: "policy_rules", entityId: ruleId, actorUserId: ctx.user.id,
      details: { kind: r.kind, code: r.code, version: r.version, valid_from: r.valid_from, note } });
    return decision === "approve" ? `${r.name} v${r.version} approved. It takes effect on ${r.valid_from}.` : `${r.name} v${r.version} rejected.`;
  });
}

export async function withdrawPolicy(ruleId: string): Promise<ActionResult> {
  return settingsAction("settings.policy.configure", PATH, async (ctx, tx) => {
    const r = await tx`UPDATE policy_rules SET status = 'withdrawn' WHERE id = ${ruleId} AND status = 'draft' AND created_by = ${ctx.user.id} RETURNING name, version`;
    if (r.length === 0) throw new UserError("Only the person who drafted a version can withdraw it, and only while it is a draft.");
    await audit(tx, { action: "settings.policy.withdraw", entityType: "policy_rules", entityId: ruleId, actorUserId: ctx.user.id });
    return `${r[0].name} v${r[0].version} withdrawn.`;
  });
}
