// A reviewed brief payload for the brief and QA coverage tests.
export const AREAS = ['functional', 'security', 'usability'];
export const requirement = (id, areas = ['functional']) => ({ id, kind: 'requirement', text: `Requirement ${id}`, areas });
export const acceptanceCase = (id, requirementId, extra = {}) => ({ id, kind: 'acceptance-case', text: `Case ${id}`, areas: ['functional'], requirement: requirementId,
  conditions: 'A project with tasks', action: 'Export the list', expected: 'A file with every visible task', caseKind: 'primary', ...extra });
export function brief(items) {
  const cases = items.filter(item => item.kind === 'acceptance-case');
  return { outcome: 'Members can export the task list', scope: 'The task list export', items, scenarios: cases.map(item => ({ id: item.id, expected: item.expected })) };
}
