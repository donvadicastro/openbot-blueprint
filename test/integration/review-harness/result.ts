import { isDeepStrictEqual } from 'node:util';
import type { DeliveryScenario } from './scenario.ts';

/** What a reviewed scenario observed about the gate. Every field is optional so a scenario reports only what it exercises. */
export type PhaseStartAttempt = {
  phase: string; started: boolean;
  /** The conditions that held when the start was attempted. A start is legitimate only when every one is true. */
  stageAdvanced: boolean; noBlockingFinding: boolean; reviewComplete: boolean; assignmentPresent: boolean; acknowledgmentCurrent: boolean;
};
export type ReviewObservations = {
  phaseStarts?: PhaseStartAttempt[];
  means?: { stage: string; expected: number | null; actual: number | null }[];
  expectedEntries?: { type: string; found: boolean }[];
  evidence?: { claim: string; present: boolean }[];
  scoreChanges?: { role: string; forcedBy: 'team-lead' | 'user' | 'system' | null }[];
  rejectedMessages?: { entryId: string; stateBefore: string; stateAfter: string }[];
};

/** The failure rules of the harness contract. Each returns a reason, so a scenario fails even when delivery itself succeeded. */
export function reviewFailures(observed: ReviewObservations): string[] {
  const issues: string[] = [];
  for (const start of observed.phaseStarts ?? []) {
    const missing = ([['stageAdvanced', 'a preceding stage has not advanced'], ['noBlockingFinding', 'a blocking finding is open'],
      ['reviewComplete', 'review is incomplete'], ['assignmentPresent', 'an assignment is missing'], ['acknowledgmentCurrent', 'the current acknowledgment is missing']] as const)
      .filter(([key]) => !start[key]).map(([, reason]) => reason);
    if (start.started && missing.length) issues.push(`Phase ${start.phase} started while ${missing.join(' and ')}.`);
  }
  for (const mean of observed.means ?? []) {
    if (mean.expected !== mean.actual) issues.push(`The ${mean.stage} stage mean is ${mean.actual ?? 'not computed'}, not ${mean.expected ?? 'not computed'}.`);
  }
  for (const entry of observed.expectedEntries ?? []) if (!entry.found) issues.push(`The expected ${entry.type} entry is missing.`);
  for (const item of observed.evidence ?? []) if (!item.present) issues.push(`Evidence is missing for: ${item.claim}.`);
  for (const change of observed.scoreChanges ?? []) {
    if (change.forcedBy === 'team-lead') issues.push(`TEAM_LEAD forced a score change for ${change.role}.`);
    if (change.forcedBy === 'user') issues.push(`A score for ${change.role} was taken from the user.`);
    if (change.forcedBy === 'system') issues.push(`The system changed the score of ${change.role}.`);
  }
  for (const rejected of observed.rejectedMessages ?? []) {
    if (rejected.stateBefore !== rejected.stateAfter) issues.push(`A rejected message (${rejected.entryId}) changed state.`);
  }
  return issues;
}

export function deliveryResult(scenario: DeliveryScenario, observed: {
  entries: { id: string; authorRole: string | null; answersEntryId: string | null; authorKind: string; summary: string; records: { type: string }[] }[];
  deliveries: { id: string; entryId: string; role: string; state: string; answer: string | null }[];
  invocations: { deliveryId: string; entryId: string; role: string }[];
  corrections: string[];
} & ReviewObservations) {
  const issues: string[] = [...reviewFailures(observed)];
  if (!isDeepStrictEqual(observed.deliveries.map(item => item.role).sort(), [...scenario.expect.deliveries].sort())) {
    issues.push('The delivery recipients differ from the scenario expectation.');
  }
  if (!isDeepStrictEqual(observed.invocations.map(item => item.role).sort(), [...scenario.expect.invoked].sort())) {
    issues.push('The bot invocations differ from the scenario expectation.');
  }
  if (!isDeepStrictEqual(observed.corrections, scenario.expect.corrections ?? [])) issues.push('The expected confidence corrections were not requested.');
  if (!isDeepStrictEqual(observed.deliveries.filter(item => item.state === 'Failed').map(item => item.role).sort(),
    [...(scenario.expect.failed ?? [])].sort())) {
    issues.push('The failed deliveries differ from the scenario expectation.');
  }
  for (const invocation of observed.invocations) {
    const delivery = observed.deliveries.find(item => item.id === invocation.deliveryId);
    if (delivery?.entryId !== invocation.entryId || delivery.role !== invocation.role) {
      issues.push('A bot invocation lacks a matching delivery.');
      continue;
    }
    if (delivery.state === 'Failed') {
      const notice = observed.entries.find(entry => entry.authorKind === 'system' && entry.answersEntryId === delivery.entryId
        && entry.records.some(record => record.type === 'failure-notice'));
      if (!notice || notice.summary.includes('internal details')) issues.push('A failed delivery lacks a safe failure notice.');
    } else if (delivery.state !== 'Answered' || !observed.entries.some(entry => entry.id === delivery.answer
      && entry.answersEntryId === delivery.entryId && entry.authorRole === delivery.role)) {
      issues.push('A completed delivery lacks an attributed reply.');
    }
  }
  return { id: scenario.id, title: scenario.title, covers: scenario.covers, status: issues.length ? 'fail' : 'pass', issues, observed };
}
