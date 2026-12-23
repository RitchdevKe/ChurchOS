import "dotenv/config";
import { createDiocese } from "./lib/create-diocese";

/**
 * Set up a new diocese and invite its first administrator (run once per diocese).
 *
 *   npm run diocese:create -- --name="Diocese of Murang'a" --code=muranga --admin-name="Jane Doe" --admin-email=jane@example.org
 *
 * Optional: --admin-title="Fr." --admin-category=clergy|religious|lay|other --jurisdiction=diocese|archdiocese
 *           --url=https://church-os.myshule.ke (else APP_URL, else http://localhost:3000)
 * Prints a one-time link (valid 7 days) for the administrator to set their password. Send it to them privately.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([a-z-]+)=(.*)$/s);
  if (!m) throw new Error(`Unrecognised argument: ${a}`);
  return [m[1], m[2]];
}));

const need = (k: string) => {
  if (!args[k]) { console.error(`Missing --${k}. See the comment at the top of scripts/create-diocese.ts.`); process.exit(1); }
  return args[k];
};

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) { console.error("DATABASE_ADMIN_URL is not set"); process.exit(1); }

createDiocese(adminUrl, {
  name: need("name"),
  shortCode: need("code"),
  jurisdiction: args.jurisdiction as never,
  admin: { fullName: need("admin-name"), email: need("admin-email"), title: args["admin-title"] ?? null, category: args["admin-category"] as never },
  appUrl: args.url ?? process.env.APP_URL ?? "http://localhost:3000",
}).then((r) => {
  console.log(`Diocese created (tenant ${r.tenantId}).`);
  console.log(`Send this one-time link privately to the first administrator (valid until ${r.expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC):`);
  console.log(r.inviteUrl);
}).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
