import { createActorAgentResolver } from '/app/server/src/agents/agent-resolver.ts';
import { createTurnRunner } from '/app/toolkit/src/run-turn.ts';
import { Observable } from '/app/server/node_modules/rxjs/dist/cjs/index.js';

export function liveBots() {
  const model = process.env.LIVE_MODEL;
  if (!model || !process.env.OPENAI_BASE_URL) throw new Error('Set LIVE_MODEL and OPENAI_BASE_URL for the live review harness.');
  const resolver = createActorAgentResolver({
    loadAgents: async () => [{ id: 'reviewer', name: 'Review fixture specialist', type: 'built_in',
      systemPrompt: 'Respond using one JSON object with text and confidence. The confidence object contains your integer score from 0 to 10 and an explanation of what would improve your response when below 8. Identify missing requirements without inventing them.' }],
    model: { provider: 'openai', defaultModel: model }, resolveModelApiKey: async () => 'local-test',
    loadToolsForActor: () => async () => [], handoffForActor: () => async () => [],
  });
  const intelligence = {
    async getOrCreateThread() {}, async getThreadMessages() { return { messages: [] }; },
    async ɵacquireThreadLock() {}, async ɵrenewThreadLock() {}, async ɵcleanupThreadLock() {},
  };
  const turn = createTurnRunner({
    intelligence,
    runner: { run({ agent, input }) { return new Observable(subscriber => {
      agent.runAgent(input).then(() => subscriber.complete(), error => subscriber.error(error));
    }); }, async stop() { return true; } },
    turnTimeoutMs: 120000, abortGraceMs: 1000, admission: async ({ signal }) => signal,
    buildAgentFor: async () => resolver.resolveAgentForActor({ id: 'owner', role: 'admin' }, 'reviewer'),
    toolsForTurn: async () => [],
  });
  const invocations: { deliveryId: string; entryId: string; role: string }[] = [];
  return { invocations, async run(input: { deliveryId: string; entryId: string; role: string; summary: string }) {
    invocations.push({ deliveryId: input.deliveryId, entryId: input.entryId, role: input.role });
    const result = await turn({ ownerUserId: 'owner', agentId: 'reviewer', routineId: 'review-fixture',
      threadId: crypto.randomUUID(), instruction: JSON.stringify({ role: input.role, message: input.summary }) });
    const reply = JSON.parse(result.replyText);
    if (typeof reply?.text !== 'string' || typeof reply?.confidence?.score !== 'number') throw new Error('The fixture model did not submit a scored reply.');
    return { text: reply.text, confidence: { score: reply.confidence.score, explanation: reply.confidence.explanation } };
  } };
}
