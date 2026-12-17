import { condition, defineQuery, defineSignal, proxyActivities, setHandler, sleep } from '@temporalio/workflow';
import type { PhaseOutcome, PhaseRequest, RunInput, WorkflowActivities, WorkflowSnapshot } from './contracts.js';

const activities = proxyActivities<WorkflowActivities>({
  // Backstop above the longest configurable specialist turn (30 minutes); workflow code cannot read the environment
  startToCloseTimeout: '35 minutes',
  // A restarted or lost worker stops heartbeating; surface that within minutes instead of the full backstop
  heartbeatTimeout: '2 minutes',
  // Unknown effects are reconciled explicitly; Temporal must not repeat them.
  retry: { maximumAttempts: 1 },
});

export const answerDecision = defineSignal<[string, unknown]>('answerDecision');
export const reconcileUncertain = defineSignal('reconcileUncertain');
export const resumeCoordination = defineSignal<[string]>('resumeCoordination');
export const assignPhase = defineSignal<[string, number, string]>('assignPhase');
export const snapshotQuery = defineQuery<WorkflowSnapshot>('snapshot');
export const bindingQuery = defineQuery<RunInput>('binding');
export const decisionQuery = defineQuery<{ found: boolean; value?: unknown }, [string]>('decision');
export const coordinationQuery = defineQuery<boolean, [string]>('coordinationResumed');
export const assignmentQuery = defineQuery<string | undefined, [number]>('assignmentFor');

/** The activity boundary must enforce OpenBot project policy and validate all outcomes. */
export async function businessWorkflow(input: RunInput): Promise<WorkflowSnapshot> {
  if (!input.phaseIds.includes(input.initialPhase) || new Set(input.phaseIds).size !== input.phaseIds.length) throw new Error('Invalid pinned plan phases.');
  let state: WorkflowSnapshot = { phase: input.initialPhase, occurrence: 1, state: 'running' };
  let answer: { id: string; value: unknown } | undefined;
  const answered = new Set<string>();
  const answerValues = new Map<string, unknown>();
  const resumed = new Set<string>();
  const assignments = new Map<number, string>();
  let reconcileRequested = false;
  setHandler(snapshotQuery, () => ({ ...state }));
  setHandler(bindingQuery, () => input);
  setHandler(decisionQuery, id => answerValues.has(id) ? { found: true, value: answerValues.get(id) } : { found: false });
  setHandler(coordinationQuery, id => resumed.has(id));
  setHandler(assignmentQuery, occurrence => assignments.get(occurrence));
  setHandler(assignPhase, (phase, occurrence, key) => {
    if (state.awaitingAssignment && phase === state.phase && occurrence === state.occurrence && !assignments.has(occurrence)) {
      assignments.set(occurrence, key);
    }
  });
  setHandler(answerDecision, (id, value) => {
    if (state.state === 'waiting' && state.decisionId === id && !answer && !answered.has(id)) {
      answer = { id, value };
      answered.add(id);
      answerValues.set(id, value);
    }
  });
  setHandler(reconcileUncertain, () => { if (state.state === 'uncertain') reconcileRequested = true; });
  setHandler(resumeCoordination, id => {
    if (state.state === 'waiting' && state.holdId === id) resumed.add(id);
  });

  const execute = async (request: PhaseRequest): Promise<PhaseOutcome> => {
    try { return await activities.executePhase(request); }
    catch { return { kind: 'uncertain', reason: 'The phase result was not confirmed.' }; }
  };

  while (state.occurrence <= 10000) {
    if (input.reviewed && !assignments.has(state.occurrence)) {
      state = { phase: state.phase, occurrence: state.occurrence, state: 'waiting', awaitingAssignment: true,
        reason: 'Waiting for a thread assignment.' };
      await condition(() => assignments.has(state.occurrence));
    }
    const assignmentKey = assignments.get(state.occurrence);
    const request: PhaseRequest = { installationId: input.installationId, projectId: input.projectId,
      runId: input.runId, planDigest: input.planDigest, phase: state.phase, occurrence: state.occurrence,
      ...(assignmentKey ? { assignmentKey } : {}),
      operationKey: `${input.runId}:${state.occurrence}`, ...(answer ? { decision: answer } : {}) };
    answer = undefined;
    state = { phase: state.phase, occurrence: state.occurrence, state: 'running' };
    let outcome = await execute(request);
    while (outcome.kind === 'uncertain' || outcome.kind === 'coordination-wait') {
      if (outcome.kind === 'coordination-wait') {
        const holdId = outcome.holdId;
        if (resumed.has(holdId)) {
          return state = { phase: request.phase, occurrence: request.occurrence, state: 'blocked',
            reason: 'The phase returned an already resolved coordination hold.' };
        }
        state = { phase: request.phase, occurrence: request.occurrence, state: 'waiting', holdId, reason: outcome.reason };
        await condition(() => resumed.has(holdId));
        state = { phase: request.phase, occurrence: request.occurrence, state: 'running' };
        outcome = await execute(request);
        continue;
      }
      state = { phase: request.phase, occurrence: request.occurrence, state: 'uncertain', reason: outcome.reason };
      await condition(() => reconcileRequested);
      reconcileRequested = false;
      try {
        const reconciled = await activities.reconcilePhase(request);
        outcome = reconciled.kind === 'not-started' ? await execute(request) : reconciled;
      } catch { outcome = { kind: 'uncertain', reason: 'The phase could not be reconciled.' }; }
    }
    if (outcome.kind === 'wait') {
      state = { phase: request.phase, occurrence: request.occurrence, state: 'waiting', decisionId: outcome.decisionId, reason: outcome.question };
      await condition(() => answer !== undefined);
      continue;
    }
    if (outcome.kind === 'blocked') return state = { phase: request.phase, occurrence: request.occurrence, state: 'blocked', reason: outcome.reason };
    if (outcome.kind === 'complete') return state = { phase: request.phase, occurrence: request.occurrence, state: 'complete', result: outcome.result };
    if (!input.phaseIds.includes(outcome.nextPhase)) return state = { phase: request.phase, occurrence: request.occurrence, state: 'blocked', reason: 'The outcome referenced a phase outside the pinned plan.' };
    state = { phase: outcome.nextPhase, occurrence: request.occurrence + 1, state: 'running' };
    if (!input.reviewed && outcome.delaySeconds) await sleep(outcome.delaySeconds * 1000);
  }
  return state = { ...state, state: 'blocked', reason: 'The workflow exceeded its phase limit.' };
}
