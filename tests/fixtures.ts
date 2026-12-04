import { migrate } from "../scripts/lib/migrator";
import { seed, type SeedResult } from "../scripts/lib/seeder";

let cached: Promise<SeedResult> | null = null;

/** Fresh schema + demo data in the TEST database (once per test run file). */
export function freshDatabase(): Promise<SeedResult> {
  cached ??= (async () => {
    await migrate({ adminUrl: process.env.TEST_DATABASE_ADMIN_URL!, appPassword: process.env.APP_DB_PASSWORD ?? "", reset: true });
    return seed(process.env.TEST_DATABASE_ADMIN_URL!, { password: "test-password-123" });
  })();
  return cached;
}
