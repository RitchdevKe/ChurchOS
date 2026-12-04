import postgres from "postgres";

/**
 * Database access. The application connects as `churchos_app`, which is
 * subject to row-level security. Every tenant query MUST go through
 * withTenant(), which sets app.tenant_id / app.user_id for the transaction
 * only (set_config(..., true)), so a pooled connection never leaks context.
 */

type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

const globalForDb = globalThis as unknown as { __churchosSql?: Sql };

export function getSql(): Sql {
  if (!globalForDb.__churchosSql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set (see .env.example)");
    globalForDb.__churchosSql = postgres(url, {
      max: 10,
      onnotice: () => {},
      // bigint (money in minor units) is returned as a string: never a float.
    });
  }
  return globalForDb.__churchosSql;
}

export type TenantContext = { tenantId: string; userId?: string | null };

export async function withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!ctx.tenantId) throw new Error("withTenant called without a tenant");
  const result = await getSql().begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true),
                    set_config('app.user_id', ${ctx.userId ?? ""}, true)`;
    return fn(tx);
  });
  return result as T;
}

/** Close the pool (tests, scripts). A later getSql() opens a new one. */
export async function closeSql() {
  const s = globalForDb.__churchosSql;
  globalForDb.__churchosSql = undefined;
  if (s) await s.end();
}
