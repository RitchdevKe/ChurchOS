/** Which entry in the books is a bank line? Pure, so it can be tested. A person always confirms. */
export type MatchLine = { id: string; date: string; description: string; reference: string | null; amount: bigint };
/** `forLine`: the statement line this entry was written from. */
export type MatchEntry = { id: string; date: string; text: string; amount: bigint; forLine?: string | null };

const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400_000);

/** References worth comparing: five or more characters with at least two digits, so not plain words or years. */
export function tokens(s: string): Set<string> {
  return new Set((s.toUpperCase().match(/[A-Z0-9][A-Z0-9/-]*[A-Z0-9]/g) ?? []).map((t) => t.replace(/[/-]/g, ""))
    .filter((t) => t.length >= 5 && (t.match(/\d/g)?.length ?? 0) >= 2));
}

/** A cheque can wait up to six months; an entry can also be made a little after the bank date. */
const possible = (l: MatchLine, e: MatchEntry) => e.amount === l.amount && days(l.date, e.date) <= 190 && days(e.date, l.date) <= 31;

/** Entries for the same amount, best first: written from this line, then the same reference, then the nearest date. */
export function candidates(l: MatchLine, entries: MatchEntry[]): MatchEntry[] {
  const ref = tokens(`${l.reference ?? ""} ${l.description}`);
  const rank = (e: MatchEntry) => (e.forLine === l.id ? 0 : [...tokens(e.text)].some((t) => ref.has(t)) ? 1 : 2);
  return entries.filter((e) => possible(l, e) && (!e.forLine || e.forLine === l.id))
    .sort((a, b) => rank(a) - rank(b) || Math.abs(days(a.date, l.date)) - Math.abs(days(b.date, l.date)));
}

/**
 * Pairs safe to offer in one tap. Either the entry was written from the line, or they share a reference and
 * nothing else does, or each is the only one for that amount and they are within a week.
 */
export function clearMatches(lines: MatchLine[], entries: MatchEntry[]): { line: string; entry: string }[] {
  const out: { line: string; entry: string }[] = [], usedL = new Set<string>(), usedE = new Set<string>();
  const byAmount = new Map<bigint, { l: MatchLine[]; e: MatchEntry[] }>();
  const slot = (a: bigint) => byAmount.get(a) ?? byAmount.set(a, { l: [], e: [] }).get(a)!;
  for (const l of lines) slot(l.amount).l.push(l);
  for (const e of entries) if (byAmount.has(e.amount)) slot(e.amount).e.push(e);
  const take = (test: (l: MatchLine, e: MatchEntry) => boolean) => {
    for (const { l: ls, e: es } of byAmount.values()) {
      const pairs = ls.flatMap((l) => es.filter((e) => !usedL.has(l.id) && !usedE.has(e.id) && possible(l, e) && test(l, e)).map((e) => ({ l, e })));
      for (const { l, e } of pairs) {
        if (pairs.filter((p) => p.l === l).length !== 1 || pairs.filter((p) => p.e === e).length !== 1) continue;
        out.push({ line: l.id, entry: e.id }); usedL.add(l.id); usedE.add(e.id);
      }
    }
  };
  const lineTokens = new Map(lines.map((l) => [l.id, tokens(`${l.reference ?? ""} ${l.description}`)]));
  const entryTokens = new Map(entries.map((e) => [e.id, tokens(e.text)]));
  take((l, e) => e.forLine === l.id);
  take((l, e) => !e.forLine && [...entryTokens.get(e.id)!].some((t) => lineTokens.get(l.id)!.has(t)));
  // Only when the amount is unique on both sides from the start, so a leftover is never guessed.
  take((l, e) => !e.forLine && slot(l.amount).l.length === 1 && slot(l.amount).e.length === 1 && Math.abs(days(l.date, e.date)) <= 7);
  return out;
}
