export interface ReadinessField {
  id: string;
  stage: 'intake' | 'assignment';
  instruction: string;
  question?: string;
  format?: 'folder' | 'project-source';
}

export function isReadinessAnswer(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && !/^(unknown|pending|unverified|none|n\/a|tbd|todo)$/i.test(value.trim());
}

/** A handoff carries named facts. The receiving bot still has to verify any claimed access. */
export function handoffReadinessError(fields: ReadinessField[] | undefined, constraints?: string): string | undefined {
  if (!fields?.length) return;
  let values: unknown;
  try { values = JSON.parse(constraints ?? ''); }
  catch { return 'Provide the readiness values as a JSON object in constraints.'; }
  if (values === null || typeof values !== 'object' || Array.isArray(values)) {
    return 'Provide the readiness values as a JSON object in constraints.';
  }
  const missing = fields.filter(({ id }) => {
    const value = Object.hasOwn(values, id) ? (values as Record<string, unknown>)[id] : undefined;
    return !isReadinessAnswer(value);
  });
  if (missing.length) return `Resolve these readiness fields before handing off: ${missing.map(({ id }) => id).join(', ')}.`;
}

/** Display states for a worker's initialization indicator. Only Ready or Blocked reports are authoritative. */
export type WorkerReadinessState = 'pending' | 'green' | 'yellow' | 'red';

export interface ReadinessIssue { severity: 'warning'; message: string }
export interface WorkerCapability { provider: string; actions: string[]; checkId: string }

/** Labels and non-color cues shared by the server projection and the worker list. */
export const WORKER_STATE_PRESENTATION: Record<WorkerReadinessState, { label: string; cue: string }> = {
  pending: { label: 'Checking', cue: '…' },
  green: { label: 'Ready', cue: '✓' },
  yellow: { label: 'Ready with a warning', cue: '!' },
  red: { label: 'Blocked', cue: '✕' },
};

/** Keep only non-blocking warnings. Anything else is dropped so a report can never be silently downgraded or upgraded by extras. */
export function normalizeReadinessIssues(value: unknown): ReadinessIssue[] {
  if (!Array.isArray(value)) return [];
  const issues: ReadinessIssue[] = [];
  for (const item of value) {
    if (issues.length >= 10) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { severity, message } = item as Record<string, unknown>;
    if (severity === 'warning' && typeof message === 'string' && message.trim() && message.length <= 500) {
      issues.push({ severity, message: message.trim() });
    }
  }
  return issues;
}

/** A capability counts only when it cites a requested check that passed in the same report. */
export function normalizeWorkerCapabilities(value: unknown, passedCheckIds: ReadonlySet<string>): WorkerCapability[] {
  if (!Array.isArray(value)) return [];
  const capabilities: WorkerCapability[] = [];
  for (const item of value) {
    if (capabilities.length >= 20) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { provider, actions, checkId } = item as Record<string, unknown>;
    if (typeof provider !== 'string' || !provider.trim() || provider.length > 100) continue;
    if (typeof checkId !== 'string' || !passedCheckIds.has(checkId)) continue;
    if (!Array.isArray(actions) || actions.length > 20 || !actions.every(action => typeof action === 'string' && action.trim() && action.length <= 100)) continue;
    capabilities.push({ provider: provider.trim(), actions: (actions as string[]).map(action => action.trim()), checkId });
  }
  return capabilities;
}

/**
 * Blocked and pending always win. A warning only colors a Ready report whose
 * mandatory checks all passed, so old reports without issues stay green.
 */
export function workerReadinessState(input: {
  status: 'Ready' | 'Blocked' | 'Pending';
  requiredCheckIds: readonly string[];
  checks: readonly { id: string; passed: boolean }[];
  issues: readonly ReadinessIssue[];
}): WorkerReadinessState {
  if (input.status === 'Pending') return 'pending';
  if (input.status === 'Blocked') return 'red';
  const mandatoryPassed = input.requiredCheckIds.every(id => input.checks.some(check => check.id === id && check.passed));
  if (!mandatoryPassed) return 'red';
  return input.issues.length ? 'yellow' : 'green';
}
