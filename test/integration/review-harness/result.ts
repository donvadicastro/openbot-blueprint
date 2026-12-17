import { isDeepStrictEqual } from 'node:util';
import type { DeliveryScenario } from './scenario.ts';

export function deliveryResult(scenario: DeliveryScenario, observed: {
  entries: { id: string; authorRole: string | null; answersEntryId: string | null; authorKind: string; summary: string; records: { type: string }[] }[];
  deliveries: { id: string; entryId: string; role: string; state: string; answer: string | null }[];
  invocations: { deliveryId: string; entryId: string; role: string }[];
  corrections: string[];
}) {
  const issues: string[] = [];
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
