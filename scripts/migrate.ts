import "dotenv/config";
import { migrate } from "./lib/migrator";

const reset = process.argv.includes("--reset");
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set (see .env.example)");

migrate({ adminUrl, appPassword: process.env.APP_DB_PASSWORD ?? "", reset, log: console.log })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
