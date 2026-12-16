/** Settled user decisions, risk notes, rejections, and the rule that the user never scores. */

export interface Decision { id: string; scope: string; decision: string; affectedRoles: string[] }

export function settleDecision(input: Decision & { author: { kind: string; ref?: string }; authorized?: boolean }): { ok: true; decision: Decision } | { ok: false; error: "user-only" | "text-required" } {
  if (input.author.kind !== "user" || !input.authorized) return { ok: false, error: "user-only" };
  if (!input.decision.trim() || !input.scope.trim()) return { ok: false, error: "text-required" };
  return { ok: true, decision: { id: input.id, scope: input.scope.trim(), decision: input.decision.trim(), affectedRoles: [...new Set(input.affectedRoles)] } };
}

/** A settled decision goes to every affected role and to TEAM_LEAD. */
export const deliveryRoles = (decision: Decision, leadRole: string) => [...new Set([...decision.affectedRoles, leadRole])];

/** One risk note per role and decision, from an affected role. It never reopens the decision. */
export function canNoteRisk(existing: { decisionId: string; role: string }[], note: { decisionId: string; role: string }, decision: Decision): { ok: true } | { ok: false; error: "already-noted" | "not-affected" } {
  if (!decision.affectedRoles.includes(note.role)) return { ok: false, error: "not-affected" };
  if (existing.some(item => item.decisionId === note.decisionId && item.role === note.role)) return { ok: false, error: "already-noted" };
  return { ok: true };
}

/** A finding aimed at a settled decision is refused. The role incorporates the decision or posts one risk note. */
export function disputesDecision(finding: { item: string; itemKind: string }, decisions: Decision[]): { disputes: boolean; instruction?: string } {
  const hit = finding.itemKind === "decision" && decisions.some(decision => decision.id === finding.item);
  return hit ? { disputes: true, instruction: "This is a settled user decision. Incorporate it or post a single risk note." } : { disputes: false };
}

/** A rejection closes the round and opens the next. Earlier scores stop counting. */
export function openNextRound(current: { stage: string; round: number }, direction: string): { stage: string; round: number; direction: string; carriesScores: false; error?: undefined } | { error: "direction-required" } {
  if (!direction.trim()) return { error: "direction-required" };
  return { stage: current.stage, round: current.round + 1, direction: direction.trim(), carriesScores: false };
}

/** Only a bot reports a score. The user acknowledges, rejects, decides, or steers, and the system never scores. */
export const acceptScoreFrom = (author: { kind: string }) => ({ ok: author.kind === "bot" });
