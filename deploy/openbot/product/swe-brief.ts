import { ProductError } from './access.js';
import type { JsonValue } from './store.js';

/** Reject ambiguous acceptance scenarios before handing the brief to engineering. */
export function requireChangeBrief(payload: Record<string, JsonValue>) {
  const invalid = () => new ProductError(422, 'invalid_change_brief', 'The change brief needs a clear scope and distinct acceptance scenarios with expected outcomes.');
  if (typeof payload.scope !== 'string' || !payload.scope.trim() || !Array.isArray(payload.scenarios) ||
      !payload.scenarios.length || payload.scenarios.length > 200) throw invalid();
  const ids = new Set<string>();
  for (const item of payload.scenarios) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' ||
        !item.id.trim() || item.id !== item.id.trim() || item.id.length > 200 || ids.has(item.id) ||
        typeof item.expected !== 'string' || !item.expected.trim() || item.expected.length > 4000) throw invalid();
    ids.add(item.id);
  }
}

type BriefItem = {
  id: string; kind: 'requirement' | 'decision' | 'constraint' | 'assumption' | 'open-question' | 'acceptance-case';
  text: string; areas: string[]; requirement?: string; conditions?: string; action?: string; expected?: string;
  caseKind?: 'primary' | 'exception' | 'boundary';
};

function isBriefItem(value: unknown): value is BriefItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<BriefItem>;
  return typeof item.id === 'string' && !!item.id.trim() && item.id.length <= 200 &&
    typeof item.text === 'string' && !!item.text.trim() && item.text.length <= 4000 &&
    Array.isArray(item.areas) && item.areas.every(area => typeof area === 'string' && !!area.trim()) &&
    ['requirement', 'decision', 'constraint', 'assumption', 'open-question', 'acceptance-case'].includes(item.kind ?? '');
}

export function readReviewedBrief(payload: Record<string, JsonValue>, areas: string[]) {
  requireChangeBrief(payload);
  if (typeof payload.outcome !== 'string' || !payload.outcome.trim() || payload.outcome.length > 2000 ||
      typeof payload.scope !== 'string' || payload.scope.length > 4000 || !Array.isArray(payload.items) ||
      !payload.items.length || payload.items.length > 400 || !payload.items.every(isBriefItem) ||
      payload.items.some(item => item.areas.some(area => !areas.includes(area))) ||
      new Set(payload.items.map(item => item.id)).size !== payload.items.length) {
    throw new ProductError(422, 'invalid_reviewed_brief', 'Provide the intended outcome, scope, and distinct brief items with recognized areas.');
  }
  const requirements = new Set(payload.items.filter(item => item.kind === 'requirement').map(item => item.id));
  const cases = payload.items.filter(item => item.kind === 'acceptance-case');
  if (!requirements.size || cases.some(item => !item.requirement || !requirements.has(item.requirement) ||
      typeof item.expected !== 'string' || !item.expected.trim() || item.expected.length > 2000 ||
      typeof item.action !== 'string' || !item.action.trim() || item.action.length > 2000 ||
      typeof item.conditions !== 'string' || !item.conditions.trim() || item.conditions.length > 2000 ||
      !['primary', 'exception', 'boundary'].includes(item.caseKind ?? '')) ||
      (payload.scenarios as JsonValue[]).some(item => !item || typeof item !== 'object' || Array.isArray(item) ||
        !cases.some(candidate => candidate.id === item.id && candidate.expected === item.expected)) ||
      cases.length !== (payload.scenarios as JsonValue[]).length) {
    throw new ProductError(422, 'invalid_reviewed_cases', 'Each scenario must match a named acceptance case with conditions, action, requirement, kind, and observable result.');
  }
  return { outcome: payload.outcome.trim(), scope: payload.scope.trim(), items: payload.items as BriefItem[] };
}

export function briefCoverage(brief: ReturnType<typeof readReviewedBrief>) {
  const covered = new Set(brief.items.filter(item => item.kind === 'acceptance-case').map(item => item.requirement));
  return {
    uncovered: brief.items.filter(item => item.kind === 'requirement' && !covered.has(item.id)).map(item => item.id),
    untagged: brief.items.filter(item => !item.areas.length).map(item => item.id),
    open: brief.items.filter(item => item.kind === 'open-question').map(item => item.id),
  };
}
