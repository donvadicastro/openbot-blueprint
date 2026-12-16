import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-readiness-test-'));
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', resolve('deploy/openbot/product'),
  '--outDir', directory, resolve('deploy/openbot/product/readiness.ts'), resolve('deploy/openbot/product/native-readiness.ts'),
], { stdio: 'pipe' });
// The server image installs the shared readiness contract under product/contract.
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', resolve('src'),
  '--outDir', join(directory, 'contract'), resolve('src/readiness.ts'), resolve('src/business.ts'), resolve('src/schema.ts'), resolve('src/types.ts'),
], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { readinessOperations } = await import(pathToFileURL(join(directory, 'readiness.js')).href);
const { createNativeReadinessProbe } = await import(pathToFileURL(join(directory, 'native-readiness.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

function fixture() {
  const project = {
    id: 'project-a', installationId: 'installation-a', blueprintKey: 'swe', blueprintVersion: '1',
    state: 'Initializing', revision: 1, permissions: ['read', 'manage'],
  };
  const assignment = { id: 'assignment-a', roleKey: 'qa', nativeBotId: 'qa-bot', revision: 1 };
  const business = {
    roles: [{ id: 'qa', startupChecks: [{ id: 'role-ready', kind: 'role-ready' }] }],
    initialization: { workspace: { kind: 'none' }, requiredArtifacts: [] },
  };
  const saved = [];
  const database = {
    async unsafe(sql, args = []) {
      if (sql.includes('join bp_memberships')) return [{ ...project }];
      if (sql.includes('from bp_assignments where')) return [assignment];
      if (sql.includes('from bp_artifacts')) return [];
      if (sql.includes('from bp_project_vms')) return [];
      if (sql.includes("status='Ready' and issues='[]'::jsonb")) return saved.at(-1)?.status === 'Ready' && !saved.at(-1).issues.length ? [saved.at(-1)] : [];
      if (sql.includes('left join bp_readiness r')) return saved.length ? [saved.at(-1)] : [{ assignmentId: assignment.id, roleKey: assignment.roleKey, status: 'Pending', evidence: { reason: 'Waiting for the assigned bot to report readiness.', checks: [] } }];
      if (sql.includes('insert into bp_readiness')) {
        saved.push({ assignmentId: args[1], inputDigest: args[3], status: args[4], evidence: JSON.parse(args[5]),
          capabilities: JSON.parse(args[6]), issues: JSON.parse(args[7]) });
      }
      if (sql.includes('update bp_projects set state=')) {
        project.state = args[1];
        project.revision++;
      }
      return [];
    },
    async begin(callback) { return callback(this); },
  };
  return { project, assignment, saved, module: { database, async definitionFor() { return { business }; } } };
}

test('a missing bot response keeps the project blocked', async () => {
  const f = fixture();
  const result = await readinessOperations(f.module).refresh({ id: 'owner', role: 'user' }, 'project-a');
  assert.equal(f.project.state, 'Initializing');
  assert.equal(result.reports[0].status, 'Blocked');
  assert.match(result.reports[0].evidence.reason, /Waiting for the assigned bot/);
});

test('a reachable VM without verified network isolation keeps the project blocked', async () => {
  const f = fixture();
  const original = f.module.database.unsafe;
  f.module.database.unsafe = async function (sql, args = []) {
    if (sql.includes('from bp_project_vms')) return [{ providerId: 'vm', sourceRevision: 'revision', state: 'Ready' }];
    return original.call(this, sql, args);
  };
  f.module.definitionFor = async () => ({ business: { roles: [{ id: 'qa', startupChecks: [{ id: 'role-ready', kind: 'role-ready' }] }], initialization: { workspace: { kind: 'vm' }, requiredArtifacts: [] } } });
  const oldFetch = globalThis.fetch, oldUrl = process.env.WORKSPACE_PROVIDER_URL, oldToken = process.env.WORKSPACE_PROVIDER_TOKEN;
  process.env.WORKSPACE_PROVIDER_URL = 'http://provider.invalid';
  process.env.WORKSPACE_PROVIDER_TOKEN = 'test-token';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ id: 'vm', ready: true }) });
  try {
    const result = await readinessOperations(f.module, async () => { throw Error('probe should not run'); }).refresh({ id: 'owner', role: 'user' }, 'project-a');
    assert.equal(result.project.state, 'Initializing');
    assert.match(result.reports[0].evidence.reason, /isolation has not been verified/);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.WORKSPACE_PROVIDER_URL; else process.env.WORKSPACE_PROVIDER_URL = oldUrl;
    if (oldToken === undefined) delete process.env.WORKSPACE_PROVIDER_TOKEN; else process.env.WORKSPACE_PROVIDER_TOKEN = oldToken;
  }
});

test('a recovered VM is marked ready before bots recheck it, and its source revision must match', async () => {
  const f = fixture();
  const vm = { providerId: 'vm', sourceRevision: 'revision', state: 'Blocked' };
  const original = f.module.database.unsafe;
  f.module.database.unsafe = async function (sql, args = []) {
    if (sql.includes("update bp_project_vms set state='Ready'")) { vm.state = 'Ready'; return [{ projectId: 'project-a' }]; }
    if (sql.includes('from bp_project_vms')) return [vm];
    return original.call(this, sql, args);
  };
  f.module.definitionFor = async () => ({ business: { roles: [{ id: 'qa', startupChecks: [{ id: 'role-ready', kind: 'role-ready' }] }], initialization: { workspace: { kind: 'vm' }, requiredArtifacts: [] } } });
  const oldFetch = globalThis.fetch, oldUrl = process.env.WORKSPACE_PROVIDER_URL, oldToken = process.env.WORKSPACE_PROVIDER_TOKEN;
  process.env.WORKSPACE_PROVIDER_URL = 'http://provider.invalid'; process.env.WORKSPACE_PROVIDER_TOKEN = 'test-token';
  let sourceRevision = 'old-revision';
  globalThis.fetch = async url => ({ ok: true, json: async () => url.pathname === '/check' ? { id: 'vm', ready: true, isolated: true } : { hasProject: true, revision: sourceRevision } });
  try {
    let probed = false;
    const probe = async () => { probed = true; assert.equal(vm.state, 'Ready'); return { ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'checked' }] }; };
    await readinessOperations(f.module, probe).refresh({ id: 'owner', role: 'user' }, 'project-a');
    assert.equal(probed, false);
    assert.equal(f.project.state, 'Initializing');
    sourceRevision = 'revision';
    await readinessOperations(f.module, probe).refresh({ id: 'owner', role: 'user' }, 'project-a');
    assert.equal(probed, true);
    assert.equal(vm.state, 'Ready');
    assert.equal(f.project.state, 'Operational');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.WORKSPACE_PROVIDER_URL; else process.env.WORKSPACE_PROVIDER_URL = oldUrl;
    if (oldToken === undefined) delete process.env.WORKSPACE_PROVIDER_TOKEN; else process.env.WORKSPACE_PROVIDER_TOKEN = oldToken;
  }
});

test('project setup hides restricted source details from members without artifact access', async () => {
  const f = fixture();
  f.module.definitionFor = async () => ({ business: {
    roles: [{ id: 'qa', startupChecks: [] }], artifactTypes: [{ id: 'source-code', owner: 'other-role', producers: [], consumers: [] }],
    initialization: { workspace: { kind: 'vm' }, requiredArtifacts: [] },
  } });
  const original = f.module.database.unsafe;
  f.module.database.unsafe = async function (sql, args = []) {
    if (sql.includes('from bp_project_vms')) return [{ state: 'Ready', sourceRevision: 'private-revision', excludedPaths: ['private/path'], excludesUncommittedChanges: true, reason: 'Cannot read private/path' }];
    if (sql.includes('from bp_artifacts') && sql.includes('allowed_user_ids')) {
      assert.deepEqual(args, ['project-a', 'viewer']);
      return [];
    }
    if (sql.includes('from bp_artifacts')) return [{ typeKey: 'source-code' }];
    return original.call(this, sql, args);
  };
  const result = await readinessOperations(f.module).inspect({ id: 'viewer', role: 'user' }, 'project-a');
  assert.deepEqual(result.artifacts, []);
  assert.equal(result.workspace.sourceRevision, null);
  assert.deepEqual(result.workspace.excludedPaths, []);
  assert.equal(result.workspace.excludesUncommittedChanges, false);
  assert.equal(result.workspace.reason, 'Workspace details are unavailable.');
  assert.deepEqual(result.reports[0].evidence, { reason: 'Some readiness details are restricted.', checks: [] });
});

test('a bot must report every declared check with evidence', async () => {
  const f = fixture();
  await readinessOperations(f.module, async () => ({ ready: true, checks: [] }))
    .refresh({ id: 'owner', role: 'user' }, 'project-a');
  assert.equal(f.project.state, 'Initializing');
  assert.equal(f.saved[0].status, 'Blocked');
  const g = fixture();
  await readinessOperations(g.module, async input => {
    assert.equal(input.nativeBotId, 'qa-bot');
    return { ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'checked by qa-bot' }] };
  }).refresh({ id: 'owner', role: 'user' }, 'project-a');
  assert.equal(g.project.state, 'Operational');
});

test('readiness preserves a green report for the same probe scope and retries changed or warning results', async () => {
  const f = fixture();
  const actor = { id: 'owner', role: 'user' };
  const projectId = 'project-a';
  let warnings = [];
  let attempts = 0;
  const readiness = readinessOperations(f.module, async () => {
    attempts++;
    return { ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'verified' }], issues: warnings };
  });
  await readiness.refresh(actor, projectId);
  const original = f.saved[0];
  await readiness.refresh(actor, projectId);
  assert.equal(attempts, 1);
  assert.deepEqual(f.saved, [original]);
  assert.equal(f.project.state, 'Operational');

  await readiness.refresh({ ...actor, id: 'second-manager' }, projectId);
  assert.equal(attempts, 2);
  f.assignment.revision++;
  warnings = [{ severity: 'warning', message: 'Optional service unavailable' }];
  await readiness.refresh({ ...actor, id: 'second-manager' }, projectId);
  assert.equal(attempts, 3);
  assert.notEqual(f.saved[2].inputDigest, f.saved[1].inputDigest);
  warnings = [];
  await readiness.refresh({ ...actor, id: 'second-manager' }, projectId);
  assert.equal(attempts, 4);
  assert.deepEqual(f.saved.at(-1).issues, []);
});

test('malformed bot readiness output is blocked without crashing or being persisted as evidence', async () => {
  const f = fixture();
  const result = await readinessOperations(f.module, async () => ({ ready: true, checks: [{ id: 'role-ready', passed: 'yes', evidence: {} }] }))
    .refresh({ id: 'owner', role: 'user' }, 'project-a');
  assert.equal(result.project.state, 'Initializing');
  assert.equal(result.reports[0].status, 'Blocked');
  assert.deepEqual(result.reports[0].evidence.checks, []);
});

test('readiness probes receive only artifacts visible to the actor and granted to the role', async () => {
  const f = fixture();
  const original = f.module.database.unsafe;
  f.module.definitionFor = async () => ({ business: {
    roles: [{ id: 'qa', startupChecks: [{ id: 'role-ready', kind: 'role-ready' }] }],
    artifactTypes: [
      { id: 'allowed', owner: 'qa', producers: [], consumers: [] },
      { id: 'other-role', owner: 'pm', producers: [], consumers: [] },
      { id: 'restricted', owner: 'qa', producers: [], consumers: [] },
      { id: 'source-code', owner: 'qa', producers: [], consumers: [] },
    ], initialization: { workspace: { kind: 'none' }, requiredArtifacts: [] },
  } });
  const records = ['allowed', 'other-role', 'restricted', 'source-code'].map(typeKey => ({ typeKey, status: 'supplied', source: { secret: typeKey } }));
  f.module.database.unsafe = async function (sql, args = []) {
    if (sql.includes('from bp_project_vms')) return [{ providerId: 'private-vm', sourceRevision: 'private-revision', state: 'Ready' }];
    if (sql.includes('from bp_artifacts')) return sql.includes('allowed_user_ids') ? records.filter(item => !['restricted', 'source-code'].includes(item.typeKey)) : records;
    return original.call(this, sql, args);
  };
  await readinessOperations(f.module, async input => {
    assert.deepEqual(input.artifacts.map(artifact => artifact.typeKey), ['allowed']);
    assert.equal(input.workspace, null);
    return { ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'ready' }] };
  }).refresh({ id: 'owner', role: 'user' }, 'project-a');
});

test('a readiness response cannot activate a project changed during the probe', async () => {
  const f = fixture();
  await assert.rejects(readinessOperations(f.module, async () => {
    f.project.revision++;
    return { ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'checked' }] };
  }).refresh({ id: 'owner', role: 'user' }, 'project-a'), error => error.code === 'readiness_stale');
  assert.equal(f.project.state, 'Initializing');
  assert.equal(f.saved.length, 0);
});


test('native readiness addresses the assigned bot as the authenticated owner and refuses unverified VM access', async () => {
  let turn;
  const probe = createNativeReadinessProbe(async input => {
    turn = input;
    return { replyText: JSON.stringify({ ready: true, checks: [
      { id: 'role-ready', passed: true, evidence: 'I am available' },
      { id: 'source-access', passed: true, evidence: 'I can access it' },
    ] }) };
  }, () => 'fresh-thread');
  const result = await probe({ actorId: 'owner', projectId: 'p', nativeBotId: 'qa', assignmentId: 'a', roleKey: 'qa',
    checks: [{ id: 'role-ready', kind: 'role-ready' }, { id: 'source-access', kind: 'artifact-access' }], artifacts: [], workspace: null });
  assert.equal(turn.ownerUserId, 'owner');
  assert.equal(turn.agentId, 'qa');
  assert.equal(turn.threadId, 'fresh-thread');
  assert.equal(turn.workspaceRequired, true);
  assert.equal(result.ready, false);
  assert.equal(result.checks[1].passed, false);
});

test('native readiness rejects invalid or incomplete bot output', async () => {
  const input = { actorId: 'owner', projectId: 'p', nativeBotId: 'qa', assignmentId: 'a', roleKey: 'qa',
    checks: [{ id: 'role-ready', kind: 'role-ready' }], artifacts: [], workspace: null };
  for (const replyText of ['not json', '{"ready":true,"checks":[]}', '{"ready":true,"checks":[{"id":"other","passed":true,"evidence":"x"}]}']) {
    await assert.rejects(createNativeReadinessProbe(async () => ({ replyText }), () => 'thread')(input));
  }
});

test('roles without workspace checks do not receive workspace verification as a requirement', async () => {
  const input = { actorId: 'owner', projectId: 'p', nativeBotId: 'pm', assignmentId: 'a', roleKey: 'pm',
    checks: [{ id: 'role-ready', kind: 'role-ready' }], artifacts: [], workspace: null };
  let scope;
  const probe = createNativeReadinessProbe(async turn => {
    scope = turn;
    return { replyText: JSON.stringify({ ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'available' }] }) };
  }, () => 'thread');
  assert.equal((await probe(input)).ready, true);
  assert.equal(scope.workspaceRequired, false);
});

test('readiness accepts a single fenced JSON report without relaxing workspace verification', async () => {
  const input = { actorId: 'owner', projectId: 'p', nativeBotId: 'qa', assignmentId: 'a', roleKey: 'qa',
    checks: [{ id: 'source-access', kind: 'artifact-access', artifactType: 'source-code' }], artifacts: [], workspace: null };
  const report = JSON.stringify({ ready: true, checks: [{ id: 'source-access', passed: true, evidence: 'checked' }] });
  const verifier = async () => ({ verified: true, evidence: 'Verified project source.' });
  const probe = createNativeReadinessProbe(async turn => { await turn.checkWorkspace(); return { replyText: `\`\`\`json\n${report}\n\`\`\`` }; }, () => 'thread', verifier);
  assert.equal((await probe(input)).ready, true);
  const noTool = createNativeReadinessProbe(async () => ({ replyText: `\`\`\`json\n${report}\n\`\`\`` }), () => 'thread', verifier);
  assert.equal((await noTool(input)).ready, false);
  const extraText = createNativeReadinessProbe(async () => ({ replyText: `Here is the report:\n\`\`\`json\n${report}\n\`\`\`` }), () => 'thread', verifier);
  await assert.rejects(extraText(input));
});

test('a bot must invoke the bound workspace check before source access can pass', async () => {
  const input = { actorId: 'owner', projectId: 'p', nativeBotId: 'qa', assignmentId: 'a', roleKey: 'qa',
    checks: [{ id: 'source-access', kind: 'artifact-access', artifactType: 'source-code' }], artifacts: [], workspace: null };
  const report = JSON.stringify({ ready: true, checks: [{ id: 'source-access', passed: true, evidence: 'checked' }] });
  let verifies = 0;
  const verifier = async scope => { assert.equal(scope.assignmentId, 'a'); verifies++; return { verified: true, evidence: 'Read the project revision.' }; };
  const withoutTool = createNativeReadinessProbe(async () => ({ replyText: report }), () => 'thread', verifier);
  assert.equal((await withoutTool(input)).ready, false);
  const withTool = createNativeReadinessProbe(async turn => { await turn.checkWorkspace(); return { replyText: report }; }, () => 'thread', verifier);
  assert.equal((await withTool(input)).ready, true);
  assert.equal(verifies, 1);
  assert.equal((await withTool({ ...input, checks: [{ id: 'source-access', kind: 'artifact-access', artifactType: 'other' }] })).ready, false);
});


const owner = { id: 'owner', role: 'user' };
const check = { id: 'role-ready', kind: 'role-ready' };
const roster = [
  { id: 'lead', agentId: 'lead-bot', responsibility: 'Coordinates the team', startupChecks: [check] },
  { id: 'pm', agentId: 'pm-bot', startupChecks: [check] },
  { id: 'eng', agentId: 'eng-bot', startupChecks: [check] },
  { id: 'qa', agentId: 'qa-bot', startupChecks: [check] },
];
const passed = { id: 'role-ready', passed: true, evidence: 'checked' };
const report = (roleKey, status, extra = {}) => ({
  assignmentId: `assignment-${roleKey}`, assignmentRevision: 1, inputDigest: 'digest', status, roleKey, checkedAt: '2026-01-01T00:00:00Z',
  evidence: { checks: status === 'Pending' ? [] : [passed] }, ...extra,
});

/** Build an inspect-only fixture with a roster, stored report rows and optional workspace or artifact state. */
function rosterFixture({ rows, roles = roster, required = [], vm = 'none', hidden = false, permissions = ['read', 'manage'], workspace } = {}) {
  const f = fixture();
  f.project.permissions = permissions;
  f.module.definitionFor = async () => ({
    agents: [{ id: 'lead-bot', name: 'Team Lead' }, { id: 'pm-bot', name: 'Product Manager' }, { id: 'eng-bot', name: 'Engineer' }, { id: 'qa-bot', name: 'QA' }],
    business: { teamLeadRole: 'lead', roles, initialization: { workspace: { kind: vm }, requiredArtifacts: required },
      artifactTypes: [{ id: 'source-code', owner: 'eng', producers: [], consumers: [] }] },
  });
  const original = f.module.database.unsafe;
  f.module.database.unsafe = async function (sql, args = []) {
    if (sql.includes('left join bp_readiness r')) return rows;
    if (sql.includes('from bp_project_vms')) return workspace ? [workspace] : [];
    if (sql.includes('from bp_artifacts') && sql.includes('allowed_user_ids')) return [];
    if (sql.includes('from bp_artifacts')) return hidden ? [{ typeKey: 'source-code' }] : [];
    return original.call(this, sql, args);
  };
  return f;
}

test('every configured worker appears once, and missing reports stay pending', async () => {
  const f = rosterFixture({ rows: [report('qa', 'Ready')] });
  const { workers } = await readinessOperations(f.module).inspect(owner, 'project-a');
  assert.deepEqual(workers.map(worker => worker.roleKey), ['lead', 'pm', 'eng', 'qa']);
  assert.deepEqual(workers.map(worker => worker.state), ['pending', 'pending', 'pending', 'green']);
  assert.equal(workers[0].assignmentId, null);
  assert.equal(workers[0].name, 'Team Lead');
  assert.equal(workers[3].label, 'Ready');
});

test('pending, green, yellow and red states are projected with one name and label each', async () => {
  const warning = [{ severity: 'warning', message: 'Slow test runner' }];
  const f = rosterFixture({ rows: [
    report('lead', 'Pending'), report('pm', 'Ready'), report('eng', 'Ready', { issues: warning, capabilities: [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }] }),
    report('qa', 'Blocked', { evidence: { reason: 'Cannot run the suite.', checks: [{ ...passed, passed: false, evidence: 'no runner' }] } }),
  ] });
  const { workers } = await readinessOperations(f.module).inspect(owner, 'project-a');
  assert.deepEqual(workers.map(worker => [worker.state, worker.label]), [
    ['pending', 'Checking'], ['green', 'Ready'], ['yellow', 'Ready with a warning'], ['red', 'Blocked'],
  ]);
  assert.deepEqual(workers[2].issues, warning);
  assert.equal(workers[2].capabilities[0].provider, 'git');
  assert.equal(workers[3].reason, 'Cannot run the suite.');
  assert.equal(workers[3].checks[0].passed, false);
});

test('a blocker or pending check always outranks a warning', async () => {
  const warning = [{ severity: 'warning', message: 'Heads up' }];
  const f = rosterFixture({ rows: [
    report('lead', 'Blocked', { issues: warning }),
    report('pm', 'Pending', { issues: warning }),
    report('eng', 'Ready', { issues: warning, evidence: { checks: [{ ...passed, passed: false }] } }),
    report('qa', 'Ready', { issues: warning, evidence: { checks: [] } }),
  ] });
  const { workers } = await readinessOperations(f.module).inspect(owner, 'project-a');
  assert.deepEqual(workers.map(worker => worker.state), ['red', 'pending', 'red', 'red']);
});

test('reports saved before capabilities and issues existed stay valid', async () => {
  const f = rosterFixture({ rows: roster.map(role => report(role.id, 'Ready')) });
  const { workers, reports } = await readinessOperations(f.module).inspect(owner, 'project-a');
  assert.ok(workers.every(worker => worker.state === 'green' && worker.issues.length === 0 && worker.capabilities.length === 0));
  assert.equal(reports.length, 4);
});

test('restricted viewers keep each worker status but not its evidence, warnings or capabilities', async () => {
  const f = rosterFixture({ hidden: true, rows: [
    report('lead', 'Ready', { issues: [{ severity: 'warning', message: 'private/path is slow' }],
      capabilities: [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }], environmentRevision: 'private-env', artifactRevision: 'private-art' }),
    report('pm', 'Blocked', { evidence: { reason: 'secret reason', checks: [{ ...passed, passed: false, evidence: 'secret' }] } }),
  ] });
  const { workers } = await readinessOperations(f.module).inspect({ id: 'viewer', role: 'user' }, 'project-a');
  assert.deepEqual(workers.slice(0, 2).map(worker => worker.state), ['yellow', 'red']);
  for (const worker of workers.slice(0, 2)) {
    assert.deepEqual([worker.checks, worker.issues, worker.capabilities], [[], [], []]);
    assert.equal(worker.reason, 'Some readiness details are restricted.');
    assert.equal(worker.detailsRestricted, true);
    assert.equal(worker.environmentRevision, null);
    assert.equal(worker.artifactRevision, null);
  }
  assert.doesNotMatch(JSON.stringify(workers), /private|secret/);
});

test('corrective actions are offered only to project managers and never on archived projects', async () => {
  const rows = [report('lead', 'Blocked', { evidence: { reason: 'x', checks: [] } }), report('pm', 'Ready')];
  const manager = await readinessOperations(rosterFixture({ rows }).module).inspect(owner, 'project-a');
  assert.deepEqual(manager.workers[0].actions.map(action => action.id), ['check-readiness']);
  assert.deepEqual(manager.workers[1].actions, []);
  const member = await readinessOperations(rosterFixture({ rows, permissions: ['read'] }).module).inspect(owner, 'project-a');
  assert.deepEqual(member.workers[0].actions, []);
  const archived = rosterFixture({ rows });
  archived.project.state = 'Archived';
  assert.deepEqual((await readinessOperations(archived.module).inspect(owner, 'project-a')).workers[0].actions, []);
});

test('a shared blocker is separate from worker status and still holds operational work', async () => {
  const rows = roster.map(role => report(role.id, 'Ready'));
  const missing = rosterFixture({ rows, required: ['source-code'] });
  missing.project.state = 'Operational';
  const result = await readinessOperations(missing.module).inspect(owner, 'project-a');
  assert.equal(result.sharedBlocker.kind, 'artifacts');
  assert.match(result.sharedBlocker.reason, /source-code/);
  assert.deepEqual(result.sharedBlocker.actions.map(action => action.id), ['supply-artifacts']);
  assert.ok(result.workers.every(worker => worker.state === 'green'));
  assert.equal(result.project.state, 'Initializing');

  const workspace = rosterFixture({ rows, vm: 'vm', workspace: { providerId: 'vm', sourceRevision: 'r', state: 'Blocked', reason: null } });
  workspace.project.state = 'Operational';
  const blocked = await readinessOperations(workspace.module).inspect(owner, 'project-a');
  assert.equal(blocked.sharedBlocker.kind, 'workspace');
  assert.equal(blocked.project.state, 'Initializing');

  const clear = rosterFixture({ rows });
  clear.project.state = 'Operational';
  const ready = await readinessOperations(clear.module).inspect(owner, 'project-a');
  assert.equal(ready.sharedBlocker, null);
  assert.equal(ready.project.state, 'Operational');
});

test('refresh stores verified capabilities, warnings and revisions only for a valid Ready report', async () => {
  const f = fixture();
  await readinessOperations(f.module, async () => ({
    ready: true, checks: [passed],
    capabilities: [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }, { provider: 'deploy', actions: ['push'], checkId: 'unchecked' }],
    issues: [{ severity: 'warning', message: 'Slow runner' }, { severity: 'blocker', message: 'ignored' }],
  })).refresh(owner, 'project-a');
  assert.equal(f.saved[0].status, 'Ready');
  assert.deepEqual(f.saved[0].capabilities, [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }]);
  assert.deepEqual(f.saved[0].issues, [{ severity: 'warning', message: 'Slow runner' }]);
  assert.equal(f.project.state, 'Operational');

  const blocked = fixture();
  await readinessOperations(blocked.module, async () => ({
    ready: false, checks: [{ ...passed, passed: false }], reason: 'No access.',
    capabilities: [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }], issues: [{ severity: 'warning', message: 'Heads up' }],
  })).refresh(owner, 'project-a');
  assert.equal(blocked.saved[0].status, 'Blocked');
  assert.deepEqual([blocked.saved[0].capabilities, blocked.saved[0].issues], [[], []]);
  assert.equal(blocked.project.state, 'Initializing');
});

test('native readiness accepts optional capabilities and warnings and drops malformed extras', async () => {
  const input = { actorId: 'owner', projectId: 'p', nativeBotId: 'qa', assignmentId: 'a', roleKey: 'qa',
    checks: [{ id: 'role-ready', kind: 'role-ready' }], artifacts: [], workspace: null };
  const base = { ready: true, checks: [{ id: 'role-ready', passed: true, evidence: 'available' }] };
  const run = extra => createNativeReadinessProbe(async () => ({ replyText: JSON.stringify({ ...base, ...extra }) }), () => 'thread')(input);
  const plain = await run({});
  assert.equal(plain.ready, true);
  assert.equal('capabilities' in plain || 'issues' in plain, false);
  const full = await run({ capabilities: [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }, { provider: 'x', actions: 'bad', checkId: 'role-ready' }, 7],
    issues: [{ severity: 'warning', message: 'Slow' }, { severity: 'error', message: 'no' }, 'text'] });
  assert.equal(full.ready, true);
  assert.deepEqual(full.capabilities, [{ provider: 'git', actions: ['read'], checkId: 'role-ready' }]);
  assert.deepEqual(full.issues, [{ severity: 'warning', message: 'Slow' }]);
  const malformed = await run({ capabilities: 'all', issues: { severity: 'warning' } });
  assert.equal(malformed.ready, true);
  assert.equal('capabilities' in malformed || 'issues' in malformed, false);
});
