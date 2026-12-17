import type { DeliveryScenario } from './scenario.ts';

export function scriptedBots(scenario: DeliveryScenario) {
  const invocations: { deliveryId: string; entryId: string; role: string }[] = [];
  return {
    invocations,
    run(input: { deliveryId: string; entryId: string; role: string }) {
      invocations.push(input);
      const script = scenario.scripts[input.role];
      if (!script) throw new Error(`Unexpected bot invocation: ${input.role}`);
      if (script.fail) throw new Error('Fixture exception containing internal details.');
      if (!script.reply) throw new Error(`Missing scripted reply: ${input.role}`);
      const confidence = { score: 8 };
      if (!script.method) return { text: script.reply, confidence };
      const methodResult = scenario.methods?.[script.method];
      if (methodResult === undefined) throw new Error(`Unexpected method call: ${script.method}`);
      return { text: `${script.reply}\n${methodResult}`, confidence };
    },
  };
}
