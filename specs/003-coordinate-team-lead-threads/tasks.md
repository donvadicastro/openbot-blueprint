# Tasks — Coordinated TEAM_LEAD Threads

**Inputs** [Plan](plan.md), [specification](spec.md), [research](research.md), [data model](data-model.md), [chat contract](contracts/team-lead-threads.md), [shared operations contract](contracts/shared-operations.md), and [quickstart](quickstart.md).

**Format** `- [X] T001 [P] [US1] Action and exact file path`. A `[P]` task can run alongside the peers named below once their shared dependencies are complete. Story IDs trace back to the specification. Use only disposable resources for acceptance trials.

## Phase 1 — Setup

**Purpose** Establish the baseline and confirm the pinned overlay can be validated.

- [X] T001 [P] Run `npm run check` from `package.json` and record the pre-change build, blueprint validation, and test results in `specs/003-coordinate-team-lead-threads/validation-results.md`.
- [X] T002 [P] Verify the pinned OpenBot send, message receipt, context, and UI mount seams using `deploy/openbot/upstream.json`, `deploy/openbot/team-intake/install.ts`, and `test/integration/server-typecheck.sh`. Verify local Docker Compose, Lima, and disposable staging prerequisites from `specs/003-coordinate-team-lead-threads/quickstart.md`.

## Phase 2 — Foundations

**Purpose** Establish the records and resumable workflow primitives shared across stories.

- [X] T003 Add `deploy/openbot/product/migrations/038-team-lead-threads.sql` for canonical root/reply membership, signed turn bindings and receipt recovery, one work item per root, and authorized cross-thread references. Keep existing channel-only rows intact and attach historical records only when native evidence proves provenance.
- [X] T004 Add `deploy/openbot/product/migrations/039-shared-coordination.sql` for draft binding, dependency pins, coordination history, checked state and operation intents, one active or uncertain reservation per canonical resource, and durable wait/resume intents. Enforce project scope on associations and resource identity across aliases.
- [X] T005 Implement claim, hold, durable receipt/finalization, and reconcile primitives in `deploy/openbot/product/shared-coordination.ts`. Check immutable operation bindings and current authority, record the responsible Lead and next action, and atomically queue eligible wake-ups after conflicts clear. Unknown effects retain the reservation.
- [X] T006 Extend `deploy/workflow/src/contracts.ts`, `deploy/workflow/src/workflows.ts`, `deploy/workflow/src/gateway.ts`, `deploy/openbot/product/phase-transition.ts`, and `deploy/openbot/product/dispatch-scheduler.ts` with versioned coordination waits and keyed resume signals. Preserve replay of existing runs. Prove duplicate or stale signals cannot wake the wrong step, and that an unrelated run can advance while another waits.

**Checkpoint** Confirm migrations apply to fresh and existing records and the runner can suspend and resume the same phase without treating resource contention as a terminal failure.

## Phase 3 — User Story 1 — Run separate requests in parallel (P1)

**Goal** Scope each Team Lead request, reply, decision, and outcome to its own thread while eligible work advances independently.

**Independent test** Start three eligible requests and observe overlapping work. Leave one waiting for clarification while the other two finish. Reopen the chat and verify the right history and status in each thread. An informational root answers without starting work.

### Acceptance tests to add first

- [X] T007 [P] [US1] Extend `test/canonical-chat.test.js` and `test/lead-requests.test.js` with replayed and intentionally identical roots, explicit reply binding, canonical-channel and actor validation, thread-scoped context, authorized references, stale decision targets, and informational requests.
- [X] T008 [P] [US1] Extend `test/integration/chat-ui/harness.tsx` and `test/integration/chat-ui.sh` with three independent roots, an in-thread clarification, reopen/reconnect, and removal of protected content on access loss.

### Implementation

- [X] T009 [US1] Implement transactional root/reply intake, native receipt recovery, and trusted signed-turn lookup in `deploy/openbot/product/team-lead-threads.ts`. Verify root and actor against canonical channel authority, deduplicate retries, and reject client selectors inconsistent with recorded membership.
- [X] T010 [US1] Patch the native send and Lead execution seams in `deploy/openbot/team-intake/install.ts` and `deploy/openbot/product/native-context.ts`. Persist and bind the message before dispatch, use isolated or stateless provider input, and keep the root, current input, bounded same-thread history, and permitted references when constructing context. Preserve same-turn tool results, shared guidance, and legacy or monitored-change behavior.
- [X] T011 [US1] Bind work creation and signed admission to the root transactionally in `deploy/openbot/product/native-workflow-tool.ts`, `deploy/openbot/product/workflow-routing.ts`, and `deploy/openbot/product/lead-requests.ts`. Handle informational turns without work, keep one work item across native retries, and reuse the signed admission and readiness gates for each run.
- [X] T012 [US1] Project authorized thread summaries, replies, notices, work state, decisions, and evidence in `deploy/openbot/product/routes.ts`, `deploy/openbot/product/chat-events.ts`, `deploy/openbot/product/work-query.ts`, and `deploy/openbot/product/workflow-decision.ts`. Recheck source access on read and reconnect. Validate that the decision and expected state belong to the selected thread and keep the existing approval authority.
- [X] T013 [US1] Implement the conversation-first thread chat in `deploy/openbot/team-intake/project-chat-work.tsx` and `deploy/openbot/team-intake/project-theme.css`: requests, replies, published assignments, and the just-sent message share one inline timeline with the composer below it, and switching conversations keeps the draft. Update the pinned mount in `deploy/openbot/team-intake/install.ts` as needed. Expose blocker and next action, and support keyboard navigation and archived history.
- [X] T014 [US1] Run the thread and pinned chat checks in `test/integration/chat-ui.sh` and `test/integration/server-typecheck.sh` and verify the thread intake and authorization trials from `specs/003-coordinate-team-lead-threads/quickstart.md`.

## Phase 4 — User Story 2 — Integrate changes from concurrent threads (P1)

**Goal** Prepare and verify independent drafts, then coordinate narrowly scoped Git integration and explicit prerequisites.

**Independent test** Prepare two candidates from one accepted commit and integrate the first. Verify a stale attempt cannot change the ref, a compatible combined commit preserves both outcomes, and a conflict holds only the dependent step.

### Acceptance tests to add first

- [X] T015 [P] [US2] Extend `test/workspace-provider.test.js` and `test/swe-candidate.test.js` with independent draft edits and resets, immutable QA provenance, sibling/protected ref write prevention, and provider retry bindings.
- [X] T016 [P] [US2] Cover compatible and incompatible changes, concurrent resource claims, prerequisite cycles, stale refs and interrupted merge receipts in `test/shared-git-integration.test.js`, `test/integration/workspace-vm.mjs`, and `test/integration/project-initialization.ts`.

### Implementation

- [X] T017 [US2] Provision provider-owned per-work-item draft generations in `deploy/workspace-provider/lima.ts` and `deploy/workspace-provider/server.ts`. Use confined edit and reset execution and per-draft command locks. Limit cross-draft locks to shared lifecycle operations. Bind retries and recovery to the same draft.
- [X] T018 [US2] Carry server-resolved draft identity, immutable Git commit, accepted base SHA, and imported source anchor through `deploy/openbot/product/phase-workspace.ts`, `deploy/openbot/product/workspace-actions.ts`, `deploy/openbot/product/swe-candidate.ts`, and `deploy/workspace-provider/qa-sandbox.ts`. Verify candidate provenance from the bound checkout and use a trusted exact-commit QA export. Retain applicable source re-import fences.
- [X] T019 [US2] Record authorized dependency pins and check for cycles transactionally in `deploy/openbot/product/work-dependencies.ts`. Resolve pinned result revisions in `deploy/openbot/product/workflow-inputs.ts`. Hold only the dependent step and signal the existing occurrence when the required result is available.
- [X] T020 [US2] Implement current-state, merge preparation, and atomically guarded ref updates and receipt creation in `deploy/workspace-provider/git-integration.ts`. Expose authenticated provider operations in `deploy/workspace-provider/server.ts`. Initialize the accepted ref from the trusted baseline. Bind the receipt to the checked old SHA, new commit, and stable operation ID.
- [X] T021 [US2] Integrate the Git effect in `deploy/openbot/product/git-integration.ts` and `deploy/openbot/product/phase-executor.ts`. Pin the combined immutable candidate and verify retained outcomes or authorized retirements. Recheck the signed action and state before apply. Reconcile uncertain effects and surface conflicts or unsupported adapters as scoped holds.
- [X] T022 [US2] Declare an explicitly authorized integration action in `blueprints/software-development/workflows.json` and publish it under a new version in `blueprints/software-development/blueprint.json`. Preserve published definitions and existing run pins. Wire valid rework or linked successor execution through the existing workflow and decision paths. Present authorized conflict, prerequisite, and next-action details through `deploy/openbot/product/work-query.ts`.
- [X] T023 [US2] Run the disposable Git and workflow checks in `test/shared-git-integration.test.js`, `test/integration/workflow-adapter-compose.sh`, and `specs/003-coordinate-team-lead-threads/quickstart.md`. Confirm compatible and conflicting trials, independent progression, and recovered receipts.

## Phase 5 — User Story 3 — Deploy to a shared environment safely (P1)

**Goal** Coordinate deployment by canonical destination and preserve prior verified outcomes across releases.

**Independent test** Deploy one release and attempt a second that was prepared against older state. Confirm the old candidate cannot change staging. Verify and approve a combined candidate, deploy it, and prove both outcomes are present.

### Acceptance tests to add first

- [X] T024 [P] [US3] Extend `test/staging-target.test.js` and `test/integration/staging-target.test.js` with authoritative state, alias and multi-writer contention, stale generation rejection, changed replay binding, and receipt recovery after the current generation advances.
- [X] T025 [P] [US3] Extend `test/integration/release-recovery-fixture.ts` and `test/integration/release-recovery-compose.sh` with one in-flight deployment and a waiting competitor, crash recovery before and after the effect, and a revised candidate that requires new QA evidence and exact approval.

### Implementation

- [X] T026 [US3] Extend `deploy/openbot/product/staging-target.ts` and `test/fixtures/staging-target.mjs` with canonical resource identity, authoritative state, destination reservations, atomic expected-generation apply, receipt lookup, and verification. Preserve operation identity across retries and separate installations. Update the local fixture wiring in `deploy/workflow/staging-fixture.mjs` and `test/integration/staging-fixture-container.sh`.
- [X] T027 [US3] Bind preflight, proposal, approval, and retained-outcome evidence to the checked resource and exact candidate in `deploy/openbot/product/release-preflight.ts`, `deploy/openbot/product/release-proposal.ts`, `deploy/openbot/product/release-approval.ts`, and `deploy/openbot/product/release-effect.ts`. Supply applicable QA and fresh approval for changed candidate or target. Separately authorize any retirement of a verified outcome.
- [X] T028 [US3] Route release writes through the durable coordinator in `deploy/openbot/product/release-deployment.ts` and `deploy/openbot/product/workflow-reconcile.ts`. Hold the affected destination through uncertainty, reconcile legacy in-flight effects before new writes, require post-deployment verification before completion, and surface actionable holds through `deploy/openbot/product/release-summary.ts`.
- [X] T029 [US3] Run the same-target, stale-candidate, and restart scenarios from `specs/003-coordinate-team-lead-threads/quickstart.md` with `test/integration/release-recovery-compose.sh` and confirm the verified candidate and target reach the originating thread.

## Phase 6 — Cross-cutting verification

- [X] T030 [P] Update the behavior and supported adapter capabilities in `README.md`, `deploy/workspace-provider/README.md`, and `deploy/workflow/README.md`, including scoped holds, effect reconciliation, and permission-filtered status.
- [X] T031 Run the complete suite and pinned integration commands in `specs/003-coordinate-team-lead-threads/quickstart.md`. Record outcomes for SC-001 through SC-004, including any unavailable prerequisite, in `specs/003-coordinate-team-lead-threads/validation-results.md`.
- [ ] T032 Conduct the SC-005 trial with five project members and record time and completion counts in `specs/003-coordinate-team-lead-threads/validation-results.md`. Mark this task complete once the trial has actual results.

## Dependencies and execution order

```text
T001 and T002 → T003 → T004 → T005 → T006
T006 → US1 → US2 → US3 → final verification
```

- Run the tests at the start of each story before its implementation tasks. Within a phase, keep the listed order except for the parallel groups below. Each story has an acceptance trial that can be run in isolation from later stories.
- US1 supplies root identity, work linkage, and status projection for the other stories. US2 supplies immutable draft and candidate bindings used by the full release path. The US3 destination protocol can be developed with approved staging fixtures independently of the Git integration effect.
- T030 can run alongside T031 after all story checkpoints. T032 follows the verified interactive flow and shares the results file with T031.

## Parallel examples

| Scope | Parallel tasks | Prerequisite |
| --- | --- | --- |
| Setup | T001 runs baseline checks while T002 confirms overlay seams and environment. | Repository and dependencies available. |
| US1 | T007 covers server-side contracts while T008 extends the UI harness. | T006 complete. |
| US2 | T015 covers provider isolation while T016 exercises Git integration and workflow recovery. | US1 checkpoint complete. |
| US3 | T024 covers adapter behavior while T025 prepares two-release recovery scenarios. | US2 checkpoint complete. |

## Implementation strategy

Start with US1 as the demonstrable MVP. Verify concurrent conversations, scoped decisions, and reopening history. Add US2 for isolated drafts and coordinated Git integration. Add US3 for shared staging deployment, then run the combined validation. Before rollout of coordinated effects, verify any in-flight legacy work against the same destination state and reservation rules.

| Requirements | Primary tasks | Success criteria |
| --- | --- | --- |
| FR-001 to FR-003 and thread permissions in FR-010 | T007–T014 | SC-001 and SC-005 |
| FR-004 to FR-007 and Git recovery in FR-009 | T004–T006, T015–T023 | SC-002 and SC-004 |
| FR-008, release recovery in FR-009, and effect authorization in FR-010 | T004–T006, T024–T029 | SC-003 and SC-004 |
