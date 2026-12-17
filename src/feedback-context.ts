/**
 * One line per active memory entry, led by the entry ID a bot cites when the entry shaped its output.
 * Every entry is kept and none is shortened: a bot's whole memory reaches each of its turns.
 */
export function memoryLines<T extends { id: string; guidance: string; applicability?: string | null }>(entries: T[]) {
  return entries.map(entry => `${entry.id}: ${entry.guidance}${entry.applicability ? ` · ${entry.applicability}` : ""}`);
}
