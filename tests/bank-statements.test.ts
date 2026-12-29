/** Bank statements: reading the file, matching to the books, and the two-person sign-off, through the screens' own actions. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/lib/auth/session";

let ctx: AppContext;
class Redirect extends Error { constructor(public to: string) { super("redirect"); } }
vi.mock("@/lib/auth/session", () => ({ requireContext: async () => ctx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); }, unstable_rethrow: (e: unknown) => { if (e instanceof Redirect) throw e; } }));
vi.mock("@/lib/notification-mail", () => ({ emailNotices: () => {} }));

import { closeSql, withTenant, type Tx } from "@/lib/db";
import { loadPrincipal } from "@/lib/rbac/authz";
import { myApprovals } from "@/lib/approvals";
import { maskPhones, readBankFile, readDate } from "@/lib/accounting/bank-file";
import { candidates, clearMatches, type MatchEntry, type MatchLine } from "@/lib/accounting/bank-match";
import { proof, statementLines, statements, unmatchedEntries } from "@/lib/accounting/bank";
import * as bank from "@/app/(app)/accounting/bank-actions";
import { approveJournal } from "@/app/(app)/accounting/actions";
import type { SeedResult } from "../scripts/lib/seeder";
import { freshDatabase } from "./fixtures";

describe("reading the file", () => {
  it("reads dates day first and refuses impossible ones", () => {
    expect(["31/12/2026", "31-Dec-26", "31 December 2026", "2026-12-31 10:15", "31.12.2026"].map(readDate)).toEqual(Array(5).fill("2026-12-31"));
    expect(["31/02/2026", "12/31/2026", "soon"].map(readDate)).toEqual([null, null, null]);
  });
  it("reads debit and credit columns below a title block, newest first, with wrapped text and totals", () => {
    const f = readBankFile(`Account Statement\nAccount Number: 0123456783026,,,\nTransaction Date,Value Date,Narrative,Debit,Credit,Running Balance\n31/12/2026,31/12/2026,"CHARGES, DEC",50.00,,"1,150.00"\n,,second line,,,\n30/12/2026,30/12/2026,MPESA 0712345678 JANE,,200.00,"1,200.00"\n,,Total,50.00,200.00,\n`);
    expect(f).toMatchObject({ opening: 100_000n, closing: 115_000n, last4: "3026", balanceNote: null });
    expect(f.lines).toEqual([
      { date: "2026-12-30", description: "MPESA 071****678 JANE", reference: null, amount: 20_000n },
      { date: "2026-12-31", description: "CHARGES, DEC second line", reference: null, amount: -5_000n }]);
  });
  it("reads a signed amount, a DR/CR column and semicolons", () => {
    expect(readBankFile("Date,Details,Amount\n01/12/2026,A,-5\n02/12/2026,B,7").lines.map((l) => l.amount)).toEqual([-500n, 700n]);
    expect(readBankFile("Date;Details;Amount;DR/CR\n01/12/2026;A;5;DR\n02/12/2026;B;7;CR").lines.map((l) => l.amount)).toEqual([-500n, 700n]);
  });
  it("says what is wrong", () => {
    expect(() => readBankFile("PK\u0003\u0004")).toThrow(/Save As/);
    expect(() => readBankFile("a,b\n1,2")).toThrow(/headings/);
    expect(() => readBankFile("Date,Details,Amount\n01/12/2026,A,5")).toThrow(/money in/);
    expect(() => readBankFile("Date,Details,Debit,Credit\n12/31/2026,A,5,")).toThrow(/Row 2/);
    expect(readBankFile("Date,Details,Debit,Credit,Balance\n01/12/2026,A,5,,95\n02/12/2026,B,5,,80").balanceNote).toMatch(/row 3/);
  });
  it("hides most of a phone number", () => expect(maskPhones("254712345678 AND 0110123456 REF 9907123456789")).toBe("25471****678 AND 011****456 REF 9907123456789"));
});

describe("matching rules", () => {
  const l = (id: string, date: string, amount: bigint, description = ""): MatchLine => ({ id, date, amount, description, reference: null });
  const e = (id: string, date: string, amount: bigint, text = "", forLine?: string): MatchEntry => ({ id, date, amount, text, forLine });
  it("pairs a shared reference, or the only one of that amount close by", () => {
    expect(clearMatches([l("a", "2026-12-10", 100n, "CHQ 004512"), l("b", "2026-12-10", 100n), l("c", "2026-12-10", 7n)],
      [e("1", "2026-11-02", 100n, "Cheque 004512"), e("2", "2026-12-09", 7n)])).toEqual([{ line: "a", entry: "1" }, { line: "c", entry: "2" }]);
  });
  it("never guesses between two, across signs, or far apart", () => {
    expect(clearMatches([l("a", "2026-12-10", 100n)], [e("1", "2026-12-09", 100n), e("2", "2026-12-10", 100n)])).toEqual([]);
    expect(clearMatches([l("a", "2026-12-10", 100n)], [e("1", "2026-12-10", -100n)])).toEqual([]);
    expect(clearMatches([l("a", "2026-12-10", 100n)], [e("1", "2026-11-20", 100n)])).toEqual([]);
  });
  it("offers the entry written from the line first, and to no other line", () => {
    const entries = [e("1", "2026-12-10", 5n), e("2", "2026-12-20", 5n, "", "a")];
    expect(candidates(l("a", "2026-12-10", 5n), entries).map((x) => x.id)).toEqual(["2", "1"]);
    expect(candidates(l("b", "2026-12-10", 5n), entries).map((x) => x.id)).toEqual(["1"]);
  });
});

describe("from file to sign-off", () => {
  let T: string, U: Record<string, string>, account: string, id: string;
  const inT = <R,>(fn: (tx: Tx) => Promise<R>) => withTenant({ tenantId: T }, fn);
  const form = (o: Record<string, string | string[] | File> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x); return f; };
  async function as(who: string) {
    const principal = await inT((tx) => loadPrincipal(tx, T, U[who]));
    ctx = { principal, user: { id: U[who], displayName: who, email: "x" }, tenant: { id: T, name: "x", shortCode: "x", timezone: "Africa/Nairobi", baseCurrency: "KES", labels: {}, logoVersion: null } } as unknown as AppContext;
    return principal;
  }
  const get = async (x = id) => { const p = await as("accountsSJ"); return inT(async (tx) => { const [s] = await statements(tx, p, { id: x }); return { s, lines: await statementLines(tx, x), entries: await unmatchedEntries(tx, s), sums: await proof(tx, s) }; }); };
  const load = async (csv: string, o: Record<string, string>) => {
    try { return await bank.loadStatement(account, undefined, form({ file: new File([csv], "s.csv"), ...o })); }
    catch (e) { if (e instanceof Redirect) return { id: e.to.split("/").pop()! }; throw e; }
  };

  beforeAll(async () => {
    const data: SeedResult = await freshDatabase();
    ({ id: T, users: U } = data.tenants.mwangaza as unknown as { id: string; users: typeof U });
    const [s] = await inT((tx) => tx<{ id: string; bank_account_id: string }[]>`SELECT id, bank_account_id FROM bank_statements`);
    id = s.id; account = s.bank_account_id;
  });
  afterAll(async () => { await closeSql(); });

  it("starts with the demo statement: the difference is what is still to match", async () => {
    const { s, sums } = await get();
    expect(s).toMatchObject({ status: "open", matched: 0 });
    expect(sums.gap).toBe(0n);
    expect(sums.difference).toBe(sums.unmatched);
  });

  it("matches the clear lines together and refuses sign-off while a line is left", async () => {
    await as("accountsSJ");
    expect((await bank.matchClear(id, undefined, form()))?.ok).toMatch(/matched/);
    const { lines } = await get();
    const todo = lines.filter((l) => !l.matches.length);
    expect(todo.some((l) => l.description === "MONTHLY ACCOUNT CHARGES")).toBe(true);
    expect((await bank.submitStatement(id, undefined, form()))?.error).toMatch(/still to be matched/);
  });

  it("refuses entries that do not add up, and people without the role", async () => {
    const { lines, entries } = await get(), l = lines.find((x) => x.description === "MONTHLY ACCOUNT CHARGES")!;
    const other = entries.find((e) => e.amount_minor !== l.amount_minor);
    if (other) expect((await bank.matchLine(id, l.id, undefined, form({ entry: other.id })))?.error).toMatch(/but the bank shows/);
    await as("finSJ");
    expect((await bank.matchClear(id, undefined, form()))?.error).toBeTruthy();
    await as("welfare");
    expect((await bank.matchClear(id, undefined, form()))?.error).toBeTruthy();
  });

  it("prepares a missing entry for a second person, then matches it", async () => {
    for (const l of (await get()).lines.filter((x) => !x.matches.length && x.description !== "MONTHLY ACCOUNT CHARGES")) {
      const { entries } = await get(), e = entries.find((x) => x.amount_minor === l.amount_minor)!;
      expect((await bank.matchLine(id, l.id, undefined, form({ entry: e.id })))?.ok).toBe("Matched.");
    }
    const l = (await get()).lines.find((x) => !x.matches.length)!;
    const [acc] = await inT((tx) => tx<{ id: string }[]>`SELECT a.id FROM ledger_accounts a JOIN registration_bank_accounts b ON b.financial_entity_id = a.financial_entity_id WHERE b.id = ${account} AND a.code = '5090'`);
    const o = { account: acc.id, memo: "Bank charges", date: l.line_date };
    expect((await bank.addToBooks(id, l.id, undefined, form(o)))?.ok).toMatch(/approval/);
    expect((await bank.addToBooks(id, l.id, undefined, form(o)))?.error).toMatch(/already been prepared/);
    const journal = (await get()).lines.find((x) => x.id === l.id)!.waiting_journal!;
    expect((await approveJournal(journal, undefined, form()))?.error).toBeTruthy();
    await as("priestSJ");
    expect((await approveJournal(journal, undefined, form()))?.ok).toMatch(/posted/);
    await as("accountsSJ");
    expect((await bank.matchClear(id, undefined, form()))?.ok).toBe("1 line matched.");
    expect((await get()).sums.difference).toBe(0n);
  });

  it("is signed off by a second person and then locked", async () => {
    await as("accountsSJ");
    expect((await bank.submitStatement(id, undefined, form()))?.ok).toMatch(/Sent/);
    expect((await bank.signOffStatement(id, undefined, form()))?.error).toBeTruthy();
    expect((await bank.unmatchLine(id, (await get()).lines[0].id, undefined, form()))?.error).toMatch(/no longer open/);
    let p = await as("priestSJ");
    expect((await inT((tx) => myApprovals(tx, p))).some((a) => a.id === id)).toBe(true);
    expect((await bank.returnStatement(id, undefined, form({ note: "Check the charges" })))?.ok).toBeTruthy();
    expect((await get()).s).toMatchObject({ status: "open", returned_note: "Check the charges" });
    await bank.submitStatement(id, undefined, form());
    p = await as("priestSJ");
    expect((await bank.signOffStatement(id, undefined, form()))?.ok).toMatch(/Signed off/);
    expect((await inT((tx) => myApprovals(tx, p))).some((a) => a.id === id)).toBe(false);
    const { s, lines } = await get();
    expect(s.status).toBe("reconciled");
    await expect(inT((tx) => tx`UPDATE bank_statements SET status = 'open' WHERE id = ${id}`)).rejects.toThrow(/cannot change/);
    await expect(inT((tx) => tx`UPDATE bank_matches SET removed_at = now(), removed_by = ${U.accountsSJ} WHERE statement_line_id = ${lines[0].id}`)).rejects.toThrow(/must be open/);
    await expect(inT((tx) => tx`UPDATE bank_statement_lines SET amount_minor = 1 WHERE id = ${lines[0].id}`)).rejects.toThrow(/as the bank gave them/);
  });

  it("loads the next statement only if it follows on, adds up and is for this account", async () => {
    const { s } = await get(), next = new Date(Date.parse(s.to_date) + 86400_000).toISOString().slice(0, 10), d = next.split("-").reverse().join("/");
    const open = Number(s.closing_minor) / 100, csv = (o = open, head = "") => `${head}Date,Details,Debit,Credit,Balance\n${d},CASH DEPOSIT,,10,${o + 10}\n`;
    const dates = { from: next, to: next };
    expect(await load(csv(open + 1), dates)).toMatchObject({ error: expect.stringMatching(/closed at/) });
    expect(await load(csv(), { from: s.to_date, to: next })).toMatchObject({ error: expect.stringMatching(/already loaded up to/) });
    expect(await load(csv(open, "Account No: 0123456789\n"), dates)).toMatchObject({ error: expect.stringMatching(/ending 6789/) });
    expect(await load(`Date,Details,Debit,Credit\n${d},X,,10`, dates)).toMatchObject({ error: expect.stringMatching(/Type the opening/) });
    expect(await load(`Date,Details,Debit,Credit\n${d},X,,10`, { ...dates, opening: String(open), closing: String(open) })).toMatchObject({ error: expect.stringMatching(/do not add up/) });
    const ok = await load(csv(), dates) as { id: string };
    expect(ok.id).toBeTruthy();
    expect((await get(ok.id)).sums).toMatchObject({ gap: 0n, earlier: 0n, difference: 1000n });
    // A line left on this one shows on the next as belonging to an earlier statement.
    const after = new Date(Date.parse(next) + 86400_000).toISOString().slice(0, 10), today0 = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    if (after <= today0) {
      const third = await load(`Date,Details,Debit,Credit,Balance\n${after.split("-").reverse().join("/")},FEE,4,,${open + 6}\n`, { from: after, to: after }) as { id: string };
      expect((await get(third.id)).sums).toMatchObject({ gap: 0n, earlier: 1000n, unmatched: -400n, difference: 600n });
      expect((await bank.withdrawStatement(ok.id, undefined, form({ reason: "Wrong file" })))?.error).toMatch(/later statement/);
      expect((await bank.withdrawStatement(third.id, undefined, form({ reason: "Wrong file" })))?.ok).toMatch(/Withdrawn/);
    }
    // Entered in the books on a later day than the bank's: it still agrees, and shows on its own row.
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10), [l] = (await get(ok.id)).lines;
    const [acc] = await inT((tx) => tx<{ id: string }[]>`SELECT a.id FROM ledger_accounts a JOIN registration_bank_accounts b ON b.financial_entity_id = a.financial_entity_id WHERE b.id = ${account} AND a.code = '4010'`);
    expect((await bank.addToBooks(ok.id, l.id, undefined, form({ account: acc.id, memo: "Deposit not recorded", date: today })))?.ok).toMatch(/approval/);
    const journal = (await get(ok.id)).lines[0].waiting_journal!;
    await as("priestSJ");
    expect((await approveJournal(journal, undefined, form()))?.ok).toMatch(/posted/);
    await as("accountsSJ");
    expect((await bank.matchLine(ok.id, l.id, undefined, form({ entry: (await get(ok.id)).entries.find((e) => e.for_line === l.id)!.id })))?.ok).toBe("Matched.");
    const sums = (await get(ok.id)).sums;
    expect(sums).toMatchObject({ difference: 0n, gap: 0n, later: today > next ? 1000n : 0n });
    expect(sums.waiting).toBe(sums.book + sums.later - sums.cleared);
    expect((await bank.withdrawStatement(ok.id, undefined, form({ reason: "Wrong file" })))?.ok).toMatch(/Withdrawn/);
    await as("priestSJ");
    expect(await load(csv(), dates)).toMatchObject({ error: expect.any(String) });
  });
});
