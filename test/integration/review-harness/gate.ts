import { evaluateStage, type StageFacts } from '/app/server/src/product/stage-gate.ts';
import { needsClarification } from '/app/server/src/product/confidence.ts';
import type { GateScenario } from './scenario.ts';

type MeanCase = { scores: number[]; unscored?: number; mean: number | null; passes: boolean };
type EligibilityCase = { case: string; advanced?: boolean; blockers?: string[] };

/**
 * Evaluates each case of a scenario against the stage gate's own rules. A case names its scores and whether anyone is unscored
 * or a blocking finding is open, and the gate must give the mean, the pass result, and the blockers the scenario lists.
 * The cases run on plain facts, so this checks the arithmetic and the blocker rules, not message handling.
 */
export function runGate(scenario: GateScenario) {
  const means = (scenario.expect.means ?? []) as MeanCase[];
  const eligibility = (scenario.expect.eligibility ?? []) as EligibilityCase[];
  const issues: string[] = [];
  const facts = (scores: number[], unscored: number, blockingFinding: boolean): StageFacts => {
    const roles = [...new Set([...scenario.setup.participants, ...(scenario.setup.extraRoles ?? [])])];
    if (scores.length + unscored !== roles.length) throw new Error(`${scenario.id}: ${scores.length + unscored} participants do not match the ${roles.length} in the setup.`);
    return {
      stage: scenario.setup.stage, round: scenario.setup.round, minimumRoles: roles.slice(0, 2),
      participants: roles.map((role, index) => ({ role, slot: index < 2 ? 'minimum' as const : 'added' as const, state: index < scores.length ? 'scored' as const : 'awaiting' as const })),
      assessments: scores.map((score, index) => ({ role: roles[index], score, sequence: index + 1 })),
      findings: blockingFinding ? [{ id: 'finding-1', blocking: true, open: true }] : [],
      reviewsComplete: true, acknowledgment: scenario.setup.acknowledged ? { entryId: 'ack-1', round: scenario.setup.round } : null, withdrawn: false,
    };
  };
  // Each mean case pairs with the eligibility case of the same position. A further case names its blocking finding in its label.
  // A scenario with no eligibility cases checks its mean cases alone
  const named = eligibility.length ? eligibility : means.map((mean, index) => ({ case: `case ${index + 1}`, } as EligibilityCase));
  const cases = named.map((wanted, index) => {
    const blocking = /blocking finding/.test(wanted.case);
    const mean = means[index];
    const scores = mean?.scores ?? means[0]?.scores ?? [];
    return { wanted, mean, evaluation: evaluateStage(facts(scores, mean?.unscored ?? 0, blocking)) };
  });
  for (const { wanted, mean, evaluation } of cases) {
    if (mean) {
      const rounded = evaluation.mean === null ? null : Math.round(evaluation.mean * 100) / 100;
      if (rounded !== mean.mean) issues.push(`${wanted.case}: the mean is ${rounded}, not ${mean.mean}.`);
      if (evaluation.meanPasses !== mean.passes) issues.push(`${wanted.case}: the mean passes is ${evaluation.meanPasses}, not ${mean.passes}.`);
    }
    if (wanted.advanced !== undefined && evaluation.advanced !== wanted.advanced) issues.push(`${wanted.case}: advanced is ${evaluation.advanced}, not ${wanted.advanced}.`);
    for (const blocker of wanted.blockers ?? []) if (!evaluation.blockers.includes(blocker as never)) issues.push(`${wanted.case}: the stage is not blocked by ${blocker}.`);
    if (wanted.advanced && evaluation.blockers.length) issues.push(`${wanted.case}: advanced with blockers ${evaluation.blockers.join(', ')}.`);
  }
  // A clarification opens for a score below the threshold and not at it
  const clarifications = scenario.expect.clarifications as { opened?: { role: string; scoreBelow8?: boolean }[]; notOpenedAtScore?: number } | undefined;
  const given = new Map(scenario.steps.filter(step => step.type === 'confidence-assessment').map(step => [step.actor.replace('bot:', ''), Number(step.payload?.score)]));
  for (const opened of clarifications?.opened ?? []) {
    const score = given.get(opened.role);
    if (score === undefined || !needsClarification(score)) issues.push(`No clarification opens for ${opened.role} at score ${score}.`);
  }
  if (clarifications?.notOpenedAtScore !== undefined && needsClarification(clarifications.notOpenedAtScore)) issues.push(`A clarification opens at score ${clarifications.notOpenedAtScore}.`);
  return { status: issues.length ? 'fail' as const : 'pass' as const, issues, cases: cases.length };
}
