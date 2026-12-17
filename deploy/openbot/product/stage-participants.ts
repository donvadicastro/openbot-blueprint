/** Stage participants: the proposal merged with the fixed minimum, user changes, and substitution of an unavailable minimum participant. */

export type ParticipantState = "awaiting" | "scored" | "unavailable" | "removed" | "substituted";
export type Actor = { kind: "user" | "bot" | "system"; ref: string };
export interface Participant {
  role: string;
  slot: "minimum" | "added";
  reason: string;
  state: ParticipantState;
  substitutes?: string;
  changedBy?: Actor;
  changeReason?: string;
}
export type Failure = { error: "unknown-role" | "reason-required" | "minimum-participant" | "not-qualified" | "not-unavailable" };

export function proposeParticipants(input: { minimumRoles: string[]; proposal: { role: string; reason: string }[]; roster: string[] }): { participants: Participant[] } & Partial<Failure> {
  const participants: Participant[] = input.minimumRoles.map(role => ({ role, slot: "minimum", reason: "Required for every review of this stage.", state: "awaiting" }));
  for (const item of input.proposal) {
    if (!input.roster.includes(item.role)) return { participants: [], error: "unknown-role" };
    if (participants.some(p => p.role === item.role)) continue;
    if (!item.reason.trim()) return { participants: [], error: "reason-required" };
    participants.push({ role: item.role, slot: "added", reason: item.reason.trim(), state: "awaiting" });
  }
  return { participants };
}

/** The user adds participants or removes non-minimum ones. A minimum participant is substituted, never removed. */
export function changeParticipants(current: Participant[], input: { add: string[]; remove: string[]; actor: Actor; reason: string; roster: string[]; minimumRoles: string[] }): { participants: Participant[] } & Partial<Failure> {
  if (!input.reason.trim()) return { participants: current, error: "reason-required" };
  if ([...input.add, ...input.remove].some(role => !input.roster.includes(role))) return { participants: current, error: "unknown-role" };
  if (input.remove.some(role => input.minimumRoles.includes(role) || current.find(p => p.role === role)?.slot === "minimum")) return { participants: current, error: "minimum-participant" };
  const next = current.map(p => input.remove.includes(p.role) ? { ...p, state: "removed" as const, changedBy: input.actor, changeReason: input.reason.trim() } : p);
  for (const role of input.add) if (!next.some(p => p.role === role && p.state !== "removed")) next.push({ role, slot: "added", reason: input.reason.trim(), state: "awaiting", changedBy: input.actor });
  return { participants: next };
}

export function markUnavailable(current: Participant[], role: string, reason: string, actor: Actor): Participant[] {
  return current.map(p => p.role === role ? { ...p, state: "unavailable", changedBy: actor, changeReason: reason } : p);
}

/** A qualified role takes the slot of an unavailable minimum participant, with a recorded reason. */
export function substituteUnavailable(current: Participant[], input: { role: string; substitute: string; qualified: string[]; reason: string; actor: Actor }): { participants: Participant[] } & Partial<Failure> {
  const target = current.find(p => p.role === input.role);
  if (!target || target.state !== "unavailable") return { participants: current, error: "not-unavailable" };
  if (!input.reason.trim()) return { participants: current, error: "reason-required" };
  if (!input.qualified.includes(input.substitute)) return { participants: current, error: "not-qualified" };
  const next = current.map(p => p === target ? { ...p, state: "substituted" as const, changedBy: input.actor, changeReason: input.reason.trim() } : p);
  next.push({ role: input.substitute, slot: target.slot, reason: input.reason.trim(), state: "awaiting", substitutes: input.role, changedBy: input.actor });
  return { participants: next };
}
