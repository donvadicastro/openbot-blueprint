/** Keep recent role guidance useful without letting project memory consume an unbounded turn. */
export function boundGuidance<T extends { guidance: string }>(entries: T[], maxChars = 8000, maxEntries = 20) {
  const selected: T[] = [];
  let chars = 0;
  for (const entry of [...entries].reverse()) {
    const cost = entry.guidance.length;
    if (selected.length >= maxEntries || chars + cost > maxChars) break;
    selected.push(entry);
    chars += cost;
  }
  selected.reverse();
  return { entries: selected, omitted: entries.length - selected.length };
}

const stopWords = new Set(["the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "will", "shall", "have", "has", "not", "you", "your",
  "our", "can", "should", "when", "then", "than", "into", "about", "please", "just", "any", "all", "use", "using", "make", "need", "want"]);

/** Lowercase word stems of three or more characters, without common stop words. */
export function intentTokens(text: string) {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    const stem = word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word;
    if (!stopWords.has(stem) && !stopWords.has(word)) tokens.add(stem);
  }
  return tokens;
}

/**
 * Choose the guidance that should shape one response. Entries are current revisions in
 * chronological order that the caller has already filtered for authorization and scope, so a
 * corrected or restricted entry never reaches this function. With an intent, an entry applies only if
 * it shares a meaningful word with that intent or declares the condition "always"; without one
 * (an explicit full read) every entry is eligible. The most relevant, then newest, entries that fit
 * the budget are returned in their original order.
 */
export function selectGuidance<T extends { guidance: string; applicability?: string | null }>(entries: T[],
  options: { intent?: string; maxChars?: number; maxEntries?: number } = {}) {
  const intent = options.intent?.trim() ? intentTokens(options.intent) : undefined;
  const ranked = entries.map((entry, index) => {
    const condition = entry.applicability ?? "";
    let score = 1;
    if (intent) {
      const always = condition.trim().toLowerCase() === "always";
      const shared = [...intentTokens(`${entry.guidance} ${condition}`)].filter(token => intent.has(token)).length;
      score = always ? 1 : shared;
    }
    return { entry, index, score, guidance: entry.guidance };
  });
  const relevant = ranked.filter(item => item.score > 0).sort((a, b) => a.score - b.score || a.index - b.index);
  const bounded = boundGuidance(relevant, options.maxChars, options.maxEntries);
  return {
    entries: bounded.entries.sort((a, b) => a.index - b.index).map(item => item.entry),
    omitted: bounded.omitted,
    irrelevant: ranked.length - relevant.length,
  };
}
