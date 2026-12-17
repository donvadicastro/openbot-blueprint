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

/** The confidence and escalation checks of T072, each tied to the scenarios that exercise it. */
export const escalationCoverage: Record<string, string[]> = {
  'a score of 7 holds the stage and a score of 8 passes': ['S13', 'S14'],
  'a challenge on unchanged input is refused': ['S10', 'S27'],
  'a follow-up with new input is accepted': ['S10', 'S27'],
  'an answer from authorized evidence': ['S46'],
  'an answer that needs the user': ['S10', 'S46'],
  'an unsupported answer': ['S46'],
};

/** The required scenarios that have no implemented scenario, so the run fails instead of passing with a gap. */
export function uncoveredRequirements(implementedIds: string[]) {
  return Object.entries({ ...requiredCoverage, ...escalationCoverage }).filter(([, ids]) => !ids.some(id => implementedIds.includes(id))).map(([name]) => name);
}
