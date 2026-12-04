import { ForbiddenError } from "@/lib/rbac/authz";
import type { ActionResult } from "@/components/ActionForm";

/** An error whose message is safe and useful to show the user. */
export class UserError extends Error {}

/** Turn thrown errors into a friendly form result. DB constraint messages are safe to show. */
export function toResult(e: unknown): ActionResult {
  if (e instanceof UserError) return { error: e.message };
  if (e instanceof ForbiddenError) {
    return { error: e.permission.startsWith("maker-checker") ? "You cannot approve a record you created. Another authorised person must do it."
      : "You are not authorised to do this in that scope." };
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/duplicate key/.test(msg)) return { error: "That code is already in use." };
  if (/conflicting key value violates exclusion/.test(msg)) return { error: "That date overlaps an existing version or relationship." };
  if (msg.startsWith("A ") || msg.startsWith("An ") || msg.includes("immutable") || msg.includes("required")) return { error: msg };
  console.error(e);
  return { error: "Something went wrong. Nothing was saved." };
}
