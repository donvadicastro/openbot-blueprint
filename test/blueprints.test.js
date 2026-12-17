import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checked, validate, scaffold, exportOpenBot, readAsset, root, createOutput } from '../dist/src/blueprints.js';
import { handoffReadinessError } from '../dist/src/readiness.js';
import { setupQuestions, validateSetup } from '../dist/src/setup-form.js';

const { blueprint, path } = await checked('software-development');
const directory = dirname(path);
const copy = () => structuredClone(blueprint);
async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'blueprint-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
test('catalog baseline is valid and keeps optional specialists outside the core workflow', async () => {
  assert.deepEqual(await validate(blueprint, directory), []);
  assert.equal(blueprint.agents.filter(a => a.tier === 'core').length, 8);
  assert.equal(blueprint.agents.filter(a => a.tier === 'optional').length, 4);
});
test('schema rejects malformed nested definitions before semantic traversal', async () => {
  for (const mutate of [b => b.agents = null, b => b.agents[0].tools = 'everything', b => b.executionPolicy.maxConcurrentAgents = 0, b => b.workflow[0].typo = true]) {
    const b = copy(); mutate(b);
    assert.ok((await validate(b, directory)).length);
  }
});
test('unknown references, duplicate IDs, unreachable specialists and missing prompts fail', async () => {
  for (const [mutate, pattern] of [
    [b => b.agents[0].tools.push('unknown'), /unknown tools/],
    [b => b.agents.push({ ...b.agents[0], name: 'Duplicate lead' }), /duplicate id/],
    [b => b.connections = b.connections.filter(c => c.to !== 'qa'), /unreachable/],
    [b => b.agents[0].prompt = 'missing.md', /ENOENT/],
    [b => b.intake.handoffTo = 'architect', /intake.handoffTo must be a connected core agent/],
    [b => b.agents.find(agent => agent.id === 'lead').readiness.push(b.agents.find(agent => agent.id === 'lead').readiness[0]), /duplicate readiness field ID/],
    [b => delete b.agents.find(a => a.tier === 'optional').activateWhen, /activateWhen/],
    [b => b.entrypoint = 'security', /entrypoint must be a core/]
  ]) {
    const b = copy(); mutate(b);
    assert.match((await validate(b, directory)).join('\n'), pattern);
  }
});
test('workflow cycles, optional owners and unaccountable gates fail', async () => {
  for (const [mutate, pattern] of [
    [b => b.workflow[0].dependsOn = ['deliver'], /dependency cycle/],
    [b => b.workflow[0].owner = 'security', /owner must be core/],
    [b => b.qualityGates[0].owner = 'qa', /owner must own/],
    [b => b.workflow[0].gates = [], /requires a quality gate/]
  ]) {
    const b = copy(); mutate(b);
    assert.match((await validate(b, directory)).join('\n'), pattern);
  }
});
test('assets cannot escape through traversal or symlinks', async t => {
  const dir = await temp(t);
  const secret = join(dir, 'secret');
  await writeFile(secret, 'do not copy');
  await symlink(secret, join(directory, 'test-escape-link'));
  t.after(() => rm(join(directory, 'test-escape-link'), { force: true }));
  await assert.rejects(readAsset(directory, 'test-escape-link'), /escapes/);
  await assert.rejects(readAsset(directory, '../../package.json'), /escapes/);
  await assert.rejects(readAsset(directory, secret), /relative/);
});
test('scaffold is portable, validates, and refuses overwrites and invalid IDs', async t => {
  const dir = await temp(t), out = join(dir, 'my-project');
  await scaffold('software-development', out, 'my-project');
  const b = JSON.parse(await readFile(join(out, 'blueprint.json')));
  assert.equal(b.id, 'my-project');
  assert.equal(b.$schema, './blueprint.schema.json');
  assert.ok(JSON.parse(await readFile(join(out, 'blueprint.schema.json'))).$defs.agent);
  assert.deepEqual(await validate(b, out), []);
  await assert.rejects(scaffold('software-development', out, 'my-project'), /EEXIST/);
  await assert.rejects(scaffold('software-development', join(dir, 'invalid'), '../bad'), /kebab-case/);
  await assert.rejects(createOutput(join(directory, 'new-output'), [directory]), /outside/);
});
test('OpenBot export emits required tenant files, embeds prompts and explains runtime gaps', async t => {
  const dir = await temp(t);
  for (const includeOptional of [false, true]) {
    const out = join(dir, String(includeOptional));
    await exportOpenBot('software-development', out, includeOptional);
    for (const name of ['brand', 'agents', 'channels', 'model', 'knowledge']) {
      assert.ok(JSON.parse(await readFile(join(out, name + '.yaml'))));
    }
    const { agents } = JSON.parse(await readFile(join(out, 'agents.yaml')));
    assert.equal(agents.length, includeOptional ? 12 : 10);
    assert.ok(agents.some(agent => agent.id === "operations"));
    assert.ok(agents.every(a => a.type === 'built-in' && a.system_prompt.length > 100));
    const exported = JSON.parse(await readFile(join(out, 'blueprint.json')));
    assert.equal(exported.entrypoint, 'team-lead');
    assert.equal(exported.intake.handoffTo, 'lead');
    assert.equal(exported.intake.form, true);
    assert.ok(agents.some(agent => agent.id === exported.entrypoint && agent.name === 'Team Lead'));
    const lead = agents.find(agent => agent.id === exported.entrypoint);
    assert.match(lead.system_prompt, /Project role contract/);
    assert.match(lead.system_prompt, /project source folder/);
    assert.doesNotMatch(lead.system_prompt, /Delivery Lead|setup form/);
    const { channels } = JSON.parse(await readFile(join(out, 'channels.yaml')));
    assert.deepEqual(channels[0].permitted_agents, agents.map(a => a.id));
    assert.match(await readFile(join(out, 'INTEGRATION.md'), 'utf8'), /Prompts alone do not enforce/);
  }
});
test('handoff readiness requires named values for the recipient', () => {
  const { readiness } = blueprint.agents.find(agent => agent.id === 'implementer');
  const values = Object.fromEntries(readiness.map(({ id }) => [id, 'supplied value']));
  assert.equal(handoffReadinessError(readiness, JSON.stringify(values)), undefined);
  assert.match(handoffReadinessError(readiness, 'a plain text brief'), /JSON object/);
  assert.match(handoffReadinessError(readiness, JSON.stringify({ ...values, 'source-access': 'pending' })), /source-access/);
  delete values.project;
  assert.match(handoffReadinessError(readiness, JSON.stringify(values)), /project/);
  assert.equal(handoffReadinessError(undefined, 'a plain text brief'), undefined);
});
test('setup requires a project folder or a GitHub repository URL before discovery', () => {
  const coreFields = blueprint.agents.filter(agent => agent.tier === 'core').flatMap(agent => agent.readiness ?? []);
  const form = { questions: setupQuestions(coreFields) };
  assert.deepEqual(form.questions.map(question => question.id), ['project']);
  assert.deepEqual(validateSetup(form, { answers: {} }).missing, ['project']);
  assert.deepEqual(validateSetup(form, { answers: { project: 'a project description' } }).missing, ['project']);
  const result = validateSetup(form, { answers: { project: '/workspace/project', 'document-source': 'API v2' } });
  assert.deepEqual(result.value, { answers: { project: '/workspace/project' } });
  const github = { project: 'https://github.com/example/project.git' };
  assert.deepEqual(validateSetup(form, { answers: github }).value, { answers: github });
  for (const project of ['https://github.com/example', 'https://github.com/example/project/issues', 'https://github.com.example.org/example/project']) {
    assert.deepEqual(validateSetup(form, { answers: { project } }).missing, ['project']);
  }
});
test('CLI reports errors with nonzero status and supports custom files', async t => {
  const dir = await temp(t);
  const invalid = join(dir, 'invalid.json');
  await writeFile(invalid, '{');
  for (const args of [['validate', invalid], ['oops'], ['export-openbot', 'software-development', dir, '--unknown']]) {
    const result = spawnSync(process.execPath, [join(root, 'dist/bin/blueprint.js'), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.trim());
  }
  const result = spawnSync(process.execPath, [join(root, 'dist/bin/blueprint.js'), 'validate', path], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Valid/);
});

// Review configuration (feature 004): stages, methods, area tags, limits, and reporting lines.
const review = () => ({
  reviewStages: [
    { id: 'brief', reviewedRecord: 'change-brief', sourcePhase: 'discover', unlocks: ['implement'], minimumRoles: ['pm', 'qa'], nextOwnerRole: 'engineer' },
    { id: 'implementation', reviewedRecord: 'candidate', sourcePhase: 'implement', unlocks: ['verify'], minimumRoles: ['pm', 'qa', 'engineer'] }
  ],
  areaTags: ['functional', 'quality', 'security'],
  messageLimits: { maxRecords: 6, maxPayloadBytes: 49152, leaseMinutes: 40, maxRetries: 3 },
  memoryLimits: { maxChars: 500, maxEntries: 50 },
  reportingLines: [{ role: 'team-lead', directReports: ['pm'] }]
});
const withReview = (extra = {}) => {
  const { tools, ...rest } = extra, b = copy();
  delete b.business.methods;
  Object.assign(b.business, review(), rest);
  if (tools) b.tools = tools;
  return b;
};
test('review configuration is optional and a complete declaration is valid', async () => {
  assert.deepEqual(await validate(copy(), directory), []);
  assert.deepEqual(await validate(withReview(), directory), []);
});
test('review stages reject bad order, unknown roles, unknown records and a phase unlocked before its source', async () => {
  for (const [mutate, pattern] of [
    [b => b.business.reviewStages.reverse(), /stage order/],
    [b => b.business.reviewStages[0].minimumRoles = ['nobody'], /unknown role nobody/],
    [b => b.business.reviewStages[0].reviewedRecord = 'nothing', /unknown artifact type nothing/],
    [b => b.business.reviewStages[0].sourcePhase = 'ghost', /unknown phase ghost/],
    [b => b.business.reviewStages[1].unlocks = ['clarify'], /unlocks clarify before its source phase implement/],
    [b => b.business.reviewStages[0].minimumRoles = [], /minimumRoles/],
    [b => b.business.reviewStages.push({ ...b.business.reviewStages[0] }), /duplicate stage/]
  ]) {
    const b = withReview(); mutate(b);
    assert.match((await validate(b, directory)).join('\n'), pattern);
  }
});
test('method tools run only a fixed command template and methods name declared method tools', async () => {
  const method = () => ({
    tools: [...copy().tools.filter(tool => tool.transport !== 'method'), { id: 'spec-workflow', description: 'Run the specification workflow.', transport: 'method', capabilities: ['specification'], access: 'execute', setup: 'Installed in the workspace.', commandTemplate: { argv: ['spec-tool', 'run', '{topic}'], parameters: [{ id: 'topic', pattern: '^[a-z0-9-]{1,60}$' }] } }],
    methods: [{ role: 'pm', stage: 'brief', steps: [{ id: 'specify', tool: 'spec-workflow', evidence: 'specification', required: true }] }]
  });
  assert.deepEqual(await validate(withReview(method()), directory), []);
  for (const [mutate, pattern] of [
    [b => delete b.tools.at(-1).commandTemplate, /method tool needs commandTemplate/],
    [b => b.tools.at(-1).commandTemplate.argv.push('{missing}'), /undeclared parameter missing/],
    [b => b.tools.at(-1).commandTemplate.parameters[0].pattern = '(', /invalid pattern/],
    [b => b.tools.at(0).commandTemplate = { argv: ['x'], parameters: [] }, /commandTemplate requires method transport/],
    [b => b.business.methods[0].steps[0].tool = 'repository-read', /is not a method tool/],
    [b => b.business.methods[0].steps[0].tool = 'missing-tool', /unknown tool missing-tool/],
    [b => b.business.methods[0].stage = 'release', /stage release is not declared/],
    [b => b.business.methods[0].role = 'nobody', /unknown role nobody/],
    [b => b.business.methods[0].steps.push({ ...b.business.methods[0].steps[0] }), /duplicate step/]
  ]) {
    const b = withReview(method()); mutate(b);
    assert.match((await validate(b, directory)).join('\n'), pattern);
  }
});
test('limits, area tags and reporting lines are bounded and refer to real roles', async () => {
  for (const [mutate, pattern] of [
    [b => b.business.messageLimits.leaseMinutes = 0, /leaseMinutes/],
    [b => b.business.messageLimits.maxRetries = 99, /maxRetries/],
    [b => b.business.messageLimits.maxPayloadBytes = 10, /maxPayloadBytes/],
    [b => b.business.messageLimits.maxPerDelivery = 0, /maxPerDelivery/],
    [b => b.business.memoryLimits.maxChars = 0, /maxChars/],
    [b => b.business.memoryLimits.maxEntries = 1000, /maxEntries/],
    [b => b.business.areaTags = ['functional', 'functional'], /areaTags/],
    [b => b.business.reportingLines[0].directReports = ['nobody'], /unknown role nobody/],
    [b => b.business.reportingLines[0].role = 'nobody', /unknown role nobody/],
    [b => b.business.reportingLines[0].directReports = ['team-lead'], /cannot report to itself/]
  ]) {
    const b = withReview(); mutate(b);
    assert.match((await validate(b, directory)).join('\n'), pattern);
  }
});
test('both software-development variants declare the same review configuration, differing only where release differs', async () => {
  const custom = (await checked('software-development-custom-bot')).blueprint;
  for (const b of [blueprint, custom]) {
    assert.deepEqual(b.business.reviewStages.map(stage => stage.id), ['brief', 'design', 'implementation', 'verification', 'release']);
    assert.deepEqual(b.business.reportingLines, [{ role: 'team-lead', directReports: ['pm'] }]);
    assert.deepEqual(b.business.messageLimits, { maxRecords: 6, maxPayloadBytes: 49152, leaseMinutes: 40, maxRetries: 3, maxPerDelivery: 8, maxBotEntriesPerRound: 40 });
    assert.deepEqual(b.business.memoryLimits, { maxChars: 500, maxEntries: 50 });
    for (const stage of b.business.reviewStages) assert.ok(stage.minimumRoles.includes('pm') && stage.minimumRoles.includes('qa'));
  }
  assert.deepEqual(blueprint.business.areaTags, custom.business.areaTags);
  assert.deepEqual(blueprint.business.reviewStages.filter(s => s.id !== 'verification'), custom.business.reviewStages.filter(s => s.id !== 'verification'));
  assert.ok(blueprint.business.reviewStages.find(s => s.id === 'verification').unlocks.includes('integrate'));
  assert.ok(!custom.business.reviewStages.find(s => s.id === 'verification').unlocks.includes('integrate'));
});
const CONTRACT_TYPES = ['participant-proposal', 'participant-change', 'review-request', 'review-finding', 'finding-answer', 'confidence-assessment', 'stage-result',
  'user-decision', 'stage-acknowledgment', 'stage-rejection', 'risk-note', 'phase-assignment', 'assignment-redirect', 'retry-request', 'awaiting-reply',
  'unavailable-declaration', 'withdrawal', 'brief-structure', 'reuse-decision', 'dependency-approval', 'dependency-upgrade', 'pattern-decision', 'method-declaration',
  'memory-statement', 'memory-removal-request', 'memory-removal-confirmation', 'failure-notice', 'message-rejection',
  'blocking-question', 'input-handoff', 'monitored-change', 'response-confidence'];
test('both variants declare every message type of the thread contract and keep messages.json in step', async () => {
  for (const name of ['software-development', 'software-development-custom-bot']) {
    const { blueprint: b, path: file } = await checked(name);
    assert.deepEqual(b.business.messageTypes.map(type => type.id).sort(), [...CONTRACT_TYPES].sort());
    assert.deepEqual(JSON.parse(await readFile(join(dirname(file), 'messages.json'), 'utf8')), b.business.messageTypes);
    const critical = b.business.messageTypes.filter(type => type.gateCritical).map(type => type.id);
    for (const id of ['confidence-assessment', 'stage-acknowledgment', 'phase-assignment', 'user-decision', 'stage-result']) assert.ok(critical.includes(id), id);
    for (const type of b.business.messageTypes.filter(item => item.gateCritical && item.summaryFields.length)) {
      for (const field of type.summaryFields) assert.ok(type.schema.required.includes(field), `${type.id}.${field}`);
    }
  }
});
test('message type declarations reject unknown principals, summary fields outside the schema and optional summary fields', async () => {
  for (const [mutate, pattern] of [
    [b => b.business.messageTypes[0].producers = ['stranger'], /unknown producer stranger/],
    [b => b.business.messageTypes[0].consumers = ['stranger'], /unknown consumer stranger/],
    [b => b.business.messageTypes[0].summaryFields = ['nothing'], /summary field nothing is not in the schema/],
    [b => b.business.messageTypes.push({ ...structuredClone(b.business.messageTypes[0]), description: 'Same id, different text.' }), /duplicate message type/],
    [b => { const t = b.business.messageTypes.find(x => x.id === 'review-request'); t.summaryFields = ['stage']; }, /only gate-critical types declare summary fields/],
    [b => { const t = b.business.messageTypes.find(x => x.id === 'review-finding'); t.schema.required = t.schema.required.filter(x => x !== 'blocking'); }, /summary field blocking must be required/],
    [b => b.business.messageTypes[0].schema.properties.round = { type: 'integer', exclusiveMinimum: 0 }, /unsupported schema keyword exclusiveMinimum/]
  ]) {
    const b = copy(); mutate(b);
    assert.match((await validate(b, directory)).join('\n'), pattern);
  }
});

test('the Team Lead clarification guidance asks one focused question with the practical difference and the waiting work', async () => {
  for (const key of ['software-development', 'software-development-custom-bot']) {
    const prompt = await readFile(`blueprints/${key}/prompts/team-lead.md`, 'utf8');
    assert.match(prompt, /one focused question/);
    assert.match(prompt, /practical difference between the options/);
    assert.match(prompt, /name the work that waits for the answer/);
    assert.match(prompt, /treat the answer as settled in later rounds/);
  }
});
