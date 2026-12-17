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

/** A reply the user may send while a stage waits. Silence and the replies below never count as an acknowledgment. */
export interface UserReply { kind: "silence" | "text" | "acknowledgment"; text?: string; threadId: string; stage: string; round: number; revision?: string }
export interface AwaitingStage { threadId: string; stage: string; round: number; revision?: string }
export type WaitReason = "silence" | "ambiguous-assent" | "partial-answer" | "superseded" | "foreign-thread";

const ASSENT = /^(approved?|yes|ok(ay)?|lgtm|looks good|go ahead|proceed)[.!\s]*$/i;
const HEDGE = /\b(but|however|except|unless|only if|although|though)\b|…|\.\.\.|\?/i;

/**
 * Decides whether a reply settles the stage that waits. Silence, hedged or partial text, a reply to a superseded round or
 * revision, and a reply in another thread all leave the stage waiting. Plain assent text is ambiguous here: only the
 * acknowledgment control, or the bare-approval allowlist for exactly one waiting stage, records an acknowledgment.
 */
export function replyOutcome(reply: UserReply, waiting: AwaitingStage): { settled: true } | { settled: false; reason: WaitReason } {
  if (reply.threadId !== waiting.threadId) return { settled: false, reason: "foreign-thread" };
  if (reply.kind === "silence") return { settled: false, reason: "silence" };
  if (reply.round !== waiting.round || (waiting.revision !== undefined && reply.revision !== waiting.revision)) return { settled: false, reason: "superseded" };
  if (reply.kind === "acknowledgment") return { settled: true };
  const text = (reply.text ?? "").trim();
  if (!text) return { settled: false, reason: "silence" };
  if (HEDGE.test(text)) return { settled: false, reason: "partial-answer" };
  return ASSENT.test(text) ? { settled: false, reason: "ambiguous-assent" } : { settled: false, reason: "partial-answer" };
}

/** An informational question opens no request. A question that blocks named work opens one. */
export function questionOpensRequest(question: { blocksWork: boolean; dependentWork?: string }): boolean {
  return question.blocksWork && Boolean(question.dependentWork?.trim());
}

/** A withdrawal is recorded once and ends eligibility for every later stage of the request. */
export function withdrawalEffect(state: { withdrawn: boolean }): { withdrawn: true; eligible: false; record: boolean } {
  return { withdrawn: true, eligible: false, record: !state.withdrawn };
}
