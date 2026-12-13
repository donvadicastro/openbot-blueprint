import { createServer } from 'node:http';
import { access, appendFile, readFile } from 'node:fs/promises';

const exists = path => access(path).then(() => true, () => false);

const token = process.env.WORKFLOW_ACTIVITY_TOKEN;
createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${token}` || request.method !== 'POST') { response.writeHead(401).end(); return; }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    let outcome;
    if (input.runId === 'wait-run') {
      outcome = input.decision ? { kind: 'complete', result: 'answered' } : { kind: 'wait', decisionId: 'decision-1', question: 'Continue?' };
    } else if (input.runId === 'effect-run' && request.url.endsWith('/execute')) {
      await appendFile('/data/effects', 'effect\n');
      request.socket.destroy();
      return;
    } else if (input.runId === 'effect-run' && request.url.endsWith('/reconcile')) {
      const effects = await readFile('/data/effects', 'utf8').catch(() => '');
      outcome = effects ? { kind: 'complete', result: 'reconciled' } : { kind: 'not-started' };
    } else if (input.runId === 'strategy-held-run') {
      // The product refuses a held action before any effect starts, so a held action never appends one.
      // Once the Lead's revision makes the action eligible the same run executes it exactly once.
      const held = await exists('/data/strategy-held'), effects = await readFile('/data/strategy-held-effects', 'utf8').catch(() => '');
      if (request.url.endsWith('/execute')) {
        if (held) outcome = { kind: 'uncertain', reason: 'The current strategy does not make this action eligible.' };
        else if (effects) outcome = { kind: 'complete', result: 'already-executed' };
        else { await appendFile('/data/strategy-held-effects', 'effect\n'); outcome = { kind: 'complete', result: 'released' }; }
      } else outcome = effects ? { kind: 'complete', result: 'reconciled' } : { kind: 'not-started' };
    } else if (input.runId === 'strategy-effect-run' && request.url.endsWith('/execute')) {
      // An effect that began and lost its reply. A strategy revision cannot make a successor repeat it.
      await appendFile('/data/strategy-effects', 'effect\n');
      request.socket.destroy();
      return;
    } else if (input.runId === 'strategy-effect-run' && request.url.endsWith('/reconcile')) {
      const effects = (await readFile('/data/strategy-effects', 'utf8').catch(() => '')).split('\n').filter(Boolean);
      outcome = effects.length === 1 ? { kind: 'complete', result: 'reconciled-once' } : { kind: 'not-started' };
    } else { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(outcome));
  } catch { response.writeHead(500).end(); }
}).listen(4320, '0.0.0.0');
