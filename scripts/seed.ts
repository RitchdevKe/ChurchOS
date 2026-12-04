import "dotenv/config";
import { seed } from "./lib/seeder";

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

seed(adminUrl, { password: process.env.SEED_DEMO_PASSWORD, log: console.log }).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
