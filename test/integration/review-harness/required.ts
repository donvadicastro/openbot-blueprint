/** FR-009's required scenarios and the harness scenarios that exercise each. One implemented scenario per line is enough. */
export const requiredCoverage: Record<string, string[]> = {
  'a clear request': ['S08'],
  'an ambiguous request': ['S07'],
  'PM–QA rework': ['S09'],
  'conflicting specialist findings': ['S10'],
  'a missing required review': ['S15'],
  'a user correction': ['S18', 'S21'],
  'a stale acknowledgment': ['S15'],
  'resumption after a material revision': ['S18', 'S24', 'S27'],
};

/** The required scenarios that have no implemented scenario, so the run fails instead of passing with a gap. */
export function uncoveredRequirements(implementedIds: string[]) {
  return Object.entries(requiredCoverage).filter(([, ids]) => !ids.some(id => implementedIds.includes(id))).map(([name]) => name);
}
