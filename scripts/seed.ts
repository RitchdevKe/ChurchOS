import "dotenv/config";
import { seed } from "./lib/seeder";

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

const admin = process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD
  ? { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, displayName: process.env.ADMIN_NAME }
  : undefined;

seed(adminUrl, { password: process.env.SEED_DEMO_PASSWORD, admin, log: console.log }).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
