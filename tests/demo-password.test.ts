import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { verifyPassword } from "../src/lib/auth/password";
import { changeDemoPassword, demoPasswordProblems, listDemoLogins, othersOnDefaultPassword } from "../scripts/lib/demo-password";
import { DEFAULT_DEMO_PASSWORD } from "../scripts/lib/seeder";
import { hashPassword } from "../src/lib/auth/password";
import { freshDatabase } from "./fixtures";

const NEW = "training-room-2027";
let sql: postgres.Sql;
let realId: string;
let realHash: string;

beforeAll(async () => {
  await freshDatabase();
  sql = postgres(process.env.TEST_DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
  const [demo] = await sql<{ id: string; tenant_id: string }[]>`SELECT id, tenant_id FROM users WHERE email = 'accountant@mwangaza.demo'`;
  realHash = await hashPassword(DEFAULT_DEMO_PASSWORD);
  const [real] = await sql<{ id: string }[]>`INSERT INTO users (tenant_id, email, display_name, password_hash, status)
    VALUES (${demo.tenant_id}, 'someone@demo.example.org', 'Real Person', ${realHash}, 'active') RETURNING id`;
  realId = real.id;
  for (const [id, token] of [[demo.id, "demo-token"], [realId, "real-token"]])
    await sql`INSERT INTO sessions (tenant_id, user_id, token_hash, expires_at) VALUES (${demo.tenant_id}, ${id}, ${token}, now() + interval '1 hour')`;
});
afterAll(() => sql?.end());

describe("changing the demo password", () => {
  it("refuses the built-in, weak and pasted-command passwords", async () => {
    for (const bad of [DEFAULT_DEMO_PASSWORD, "short1", "onlyletterslong", "npm run demo:password:live 1", " padded-password-1 "]) {
      expect(demoPasswordProblems(bad)).toBeTruthy();
      await expect(changeDemoPassword(sql, bad)).rejects.toThrow();
    }
    expect(demoPasswordProblems(NEW)).toBeNull();
  });

  it("changes every demo login, signs them out, and leaves everyone else alone", async () => {
    const expected = (await listDemoLogins(sql)).reduce((n, d) => n + d.logins, 0);
    const before = await sql`SELECT id, status FROM users ORDER BY id`;
    const r = await changeDemoPassword(sql, NEW);
    expect(r.logins).toBe(expected);
    expect(expected).toBeGreaterThan(10);

    const demo = await sql<{ password_hash: string }[]>`SELECT password_hash FROM users WHERE email LIKE '%.demo'`;
    expect(new Set(demo.map((u) => u.password_hash)).size).toBe(expected);
    for (const u of demo) expect(await verifyPassword(u.password_hash, NEW)).toBe(true);
    expect(await sql`SELECT id, status FROM users ORDER BY id`).toEqual(before);

    const [real] = await sql`SELECT password_hash FROM users WHERE id = ${realId}`;
    expect(real.password_hash).toBe(realHash);
    const open = await sql`SELECT token_hash FROM sessions WHERE revoked_at IS NULL AND token_hash IN ('demo-token', 'real-token')`;
    expect(open.map((s) => s.token_hash)).toEqual(["real-token"]);
  }, 60_000);

  it("reports other logins still on the built-in password", async () => {
    expect(await othersOnDefaultPassword(sql)).toContain("someone@demo.example.org");
  });

  it("is in the audit trail of each diocese, without the password", async () => {
    const rows = await sql`SELECT details::text AS d FROM audit_events WHERE action = 'platform.demo_password.change'`;
    expect(rows.length).toBe((await listDemoLogins(sql)).length);
    for (const row of rows) expect(row.d).not.toContain(NEW);
  });
});
