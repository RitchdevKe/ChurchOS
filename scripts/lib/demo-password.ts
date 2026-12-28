import postgres from "postgres";
import { hashPassword, passwordProblems, verifyPassword } from "../../src/lib/auth/password";
import { DEFAULT_DEMO_PASSWORD } from "./seeder";

type Sql = postgres.Sql;

/** Demo logins end in .demo, which is not a real internet domain, so no real person's email can match. */
const DEMO_EMAIL = "%.demo";

/** Why a new demo password is refused, or null when it is fine. */
export function demoPasswordProblems(pw: string): string | null {
  if (pw === DEFAULT_DEMO_PASSWORD) return "That is the password written in the project code. Choose a different one.";
  if (/[\r\n]/.test(pw) || /demo:password|npm(\.cmd)? /.test(pw)) return "That looks like a pasted command. Type only the new password.";
  if (pw !== pw.trim()) return "Leave out spaces at the start and end.";
  return passwordProblems(pw);
}

export async function listDemoLogins(sql: Sql): Promise<{ diocese: string; logins: number }[]> {
  return sql<{ diocese: string; logins: number }[]>`
    SELECT t.name AS diocese, count(*)::int AS logins FROM users u JOIN tenants t ON t.id = u.tenant_id
    WHERE u.email LIKE ${DEMO_EMAIL} GROUP BY t.name ORDER BY t.name`;
}

/** Other logins that still open with the password in the project code. They are reported, never changed. */
export async function othersOnDefaultPassword(sql: Sql): Promise<string[]> {
  const users = await sql<{ email: string; password_hash: string }[]>`
    SELECT email, password_hash FROM users WHERE email NOT LIKE ${DEMO_EMAIL} AND status <> 'disabled' ORDER BY email`;
  const found: string[] = [];
  for (const u of users) if (await verifyPassword(u.password_hash, DEFAULT_DEMO_PASSWORD)) found.push(u.email);
  return found;
}

/**
 * Give every demo login the same new password and sign them all out. All or nothing.
 * Roles, status and every other login are left alone. Each diocese's audit trail records it, without the password.
 */
export async function changeDemoPassword(sql: Sql, password: string): Promise<{ logins: number; signedOut: number }> {
  const problem = demoPasswordProblems(password);
  if (problem) throw new Error(problem);
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const users = await t<{ id: string; tenant_id: string }[]>`
      SELECT id, tenant_id FROM users WHERE email LIKE ${DEMO_EMAIL} ORDER BY tenant_id, email`;
    let signedOut = 0;
    for (const T of new Set(users.map((u) => u.tenant_id))) {
      const ids = users.filter((u) => u.tenant_id === T).map((u) => u.id);
      await t`SELECT set_config('app.tenant_id', ${T}, true)`;
      // A separate salt each, so the stored values don't show that the password is shared.
      for (const id of ids) await t`UPDATE users SET password_hash = ${await hashPassword(password)} WHERE tenant_id = ${T} AND id = ${id}`;
      const closed = await t`UPDATE sessions SET revoked_at = now() WHERE tenant_id = ${T} AND user_id = ANY(${ids}::uuid[]) AND revoked_at IS NULL`;
      signedOut += closed.count;
      await t`INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, details)
              VALUES (${T}, 'platform.demo_password.change', 'tenant', ${T}, ${t.json({ logins: ids.length, sessions_closed: closed.count })})`;
    }
    return { logins: users.length, signedOut };
  });
}
