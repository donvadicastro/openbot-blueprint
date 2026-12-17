import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';

const { missingMethodSteps, requireMethodEvidence } = await compileProduct('method-evidence');
const { settleDecision } = await compileProduct('user-decisions');
const method = { role: 'pm', stage: 'brief', steps: [
  { id: 'draft', tool: 'spec-tool', required: true, evidence: 'draft' },
  { id: 'edge-case-challenge', tool: 'spec-tool', required: true, evidence: 'challenge' },
  { id: 'notes', tool: 'spec-tool', required: false, evidence: 'notes' }] };
const run = (step, extra = {}) => ({ step, tool: 'spec-tool', version: '1.5.1', exitCode: 0, ...extra });
const thread = { projectId: 'p1', threadId: 't1' };

test('required steps are checked against provider evidence and optional steps are not', () => {
  assert.deepEqual(missingMethodSteps(method, []).map(step => step.id), ['draft', 'edge-case-challenge']);
  assert.deepEqual(missingMethodSteps(method, [run('draft'), run('edge-case-challenge')]), []);
});

test('a run counts only with the declared tool, a recorded version and a zero exit code', () => {
  assert.deepEqual(missingMethodSteps(method, [run('draft'), run('edge-case-challenge', { tool: 'other' })]).map(step => step.id), ['edge-case-challenge']);
  assert.deepEqual(missingMethodSteps(method, [run('draft'), run('edge-case-challenge', { version: '' })]).map(step => step.id), ['edge-case-challenge']);
  // an unavailable tool exits non-zero, so the step stays missing
  assert.deepEqual(missingMethodSteps(method, [run('draft'), run('edge-case-challenge', { exitCode: 127 })]).map(step => step.id), ['edge-case-challenge']);
});

test('evidence is read from provider-written rows only and a gap is refused naming the step', async () => {
  const seen = [];
  const rows = [run('draft')];
  const tx = { async unsafe(sql, args) { seen.push(sql); return rows; } };
  await assert.rejects(requireMethodEvidence(tx, thread, method, 1), error => error.code === 'method_evidence_missing' && /edge-case-challenge/.test(error.message) && !/draft/.test(error.message));
  assert.ok(/bp_method_provider_receipts/.test(seen[0]), 'provider receipts are the evidence source');
  rows.push(run('edge-case-challenge'));
  await requireMethodEvidence(tx, thread, method, 1);
});

test('the user alone can accept a role\'s own judgment as a settled decision', () => {
  const decision = { id: 'd1', scope: 'PM method', decision: 'Accept the PM\'s own judgment for this brief', affectedRoles: ['pm'] };
  assert.equal(settleDecision({ author: { kind: 'user' }, authorized: true, ...decision }).ok, true);
  assert.equal(settleDecision({ author: { kind: 'bot' }, authorized: true, ...decision }).error, 'user-only');
});
