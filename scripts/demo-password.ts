import "dotenv/config";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import postgres from "postgres";
import { changeDemoPassword, demoPasswordProblems, listDemoLogins, othersOnDefaultPassword } from "./lib/demo-password";

/**
 * Change the password shared by the demo logins (emails ending in .demo). Other logins are never changed.
 *
 *   npm run demo:password         this computer's database
 *   npm run demo:password:live    the hosted database (.env.supabase.local)
 *
 * The password is only ever typed at the prompt: it is not shown, saved or accepted as an argument.
 */
let hidden = false;
const out = new Writable({ write(chunk, _enc, done) { if (!hidden) process.stdout.write(chunk); done(); } });

function ask(rl: ReturnType<typeof createInterface>, question: string, secret = false): Promise<string> {
  return new Promise((resolve) => {
    if (secret) process.stdout.write(question);
    hidden = secret;
    rl.question(secret ? "" : question, (answer) => {
      hidden = false;
      if (secret) process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function main() {
  if (process.argv.length > 2) throw new Error("This command takes no arguments. Type the password when it asks.");
  if (!process.stdin.isTTY) throw new Error("Run this in a terminal window, so you can type the password.");
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is not set");
  const live = !["localhost", "127.0.0.1", "[::1]"].includes(new URL(adminUrl).hostname);

  const sql = postgres(adminUrl, { max: 1, prepare: false, onnotice: () => {} });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true, historySize: 0 });
  rl.on("SIGINT", () => { process.stdout.write("\nStopped.\n"); process.exit(1); });
  try {
    const dioceses = await listDemoLogins(sql);
    if (!dioceses.length) { console.log("There are no demo logins here."); return; }
    console.log(`\nDemo logins ${live ? "on the LIVE site" : "on this computer"}:`);
    for (const d of dioceses) console.log(`  ${d.diocese}: ${d.logins}`);
    console.log("\nChoose a new password: 12 or more characters, with letters and numbers. It won't show as you type.\n");

    let password = "";
    for (;;) {
      password = await ask(rl, "New demo password: ", true);
      const problem = demoPasswordProblems(password);
      if (problem) { console.log(`${problem}\n`); continue; }
      if (password === (await ask(rl, "Type it again: ", true))) break;
      console.log("Those two didn't match. Try again.\n");
    }
    const sure = await ask(rl, "Change it for all of these logins and sign them out? Type yes: ");
    if (sure.trim().toLowerCase() !== "yes") { console.log("Nothing was changed."); return; }

    const r = await changeDemoPassword(sql, password);
    console.log(`\nDone. ${r.logins} demo logins have the new password, and ${r.signedOut} open sessions were signed out.`);
    const others = await othersOnDefaultPassword(sql);
    if (others.length) console.log(`\nWarning: these other logins still use the old demo password and were not changed:\n  ${others.join("\n  ")}`);
  } finally {
    rl.close();
    await sql.end();
  }
}

main().catch((e) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(msg.replace(/postgres(ql)?:\/\/\S+/g, "<database address>"));
  process.exitCode = 1;
});
