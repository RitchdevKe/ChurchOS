import { config } from "dotenv";
config();

// Tests always run against the separate test database, as the restricted app role.
if (!process.env.TEST_DATABASE_URL || !process.env.TEST_DATABASE_ADMIN_URL) {
  throw new Error("Set TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL in .env (see .env.example)");
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MFA_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
