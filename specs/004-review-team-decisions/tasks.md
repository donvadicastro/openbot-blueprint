# Tasks: Review TEAM_LEAD Decisions Before Work

**Input**: Design documents from `specs/004-review-team-decisions/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/thread-messages.md](contracts/thread-messages.md), [contracts/stage-review-gate.md](contracts/stage-review-gate.md), [contracts/methods-and-memory.md](contracts/methods-and-memory.md), [contracts/confidence-and-harness.md](contracts/confidence-and-harness.md), [quickstart.md](quickstart.md)

**Tests**: Included. The specification requires a verification harness (FR-009, FR-012) and measurable outcomes (SC-001 through SC-015). Write each story's tests first and confirm they fail before implementing.

**Organization**: Tasks are grouped by user story. The stories depend on each other more than usual, because the thread engine (US5) and the stage gate (US4) carry the brief review (US1, US2). The phase order below follows those dependencies.

## Format: `- [ ] T001 [P] [US1] Description with file path`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: Traces to a user story in the specification
- Paths are relative to the repository root. Use only disposable projects, workspaces, and fixtures for validation.

## Organization rules for this repository

- Never add a dependency, a guest tool, or an upgrade without an audit and the user's confirmation. Tasks that introduce one say so and must stop for confirmation first.
- Never log secrets, credentials, or personal data. Error notices carry an error class and no internals.
- Follow the existing migration numbering. The next migrations are 047, 048, and 049.

---

## Phase 1: Setup

**Purpose**: Record the baseline and confirm the seams this feature changes.

- [X] T001 [P] Run `npm run check` from `package.json` and record the build, blueprint validation, and test results before any change in `specs/004-review-team-decisions/validation-results.md`.
- [X] T002 [P] Read and record the current call sites that wake a bot: `deploy/openbot/product/dispatch-scheduler.ts`, `deploy/openbot/product/workflow-engine.ts`, `deploy/openbot/product/phase-executor.ts`, `deploy/openbot/product/phase-retry.ts`, `deploy/openbot/product/monitored-changes.ts`, `deploy/openbot/product/workflow-reconcile.ts`, `deploy/openbot/product/work-strategy.ts`, and `deploy/openbot/team-intake/install.ts`, as the checklist the message-only invariant must cover, in `specs/004-review-team-decisions/validation-results.md`.
- [X] T003 [P] Read and record the three memory read sites (`deploy/openbot/team-intake/install.ts`, `deploy/openbot/product/phase-executor.ts`, `deploy/openbot/product/native-project-tool.ts`) and the write path in `deploy/openbot/product/feedback.ts` and `deploy/openbot/product/native-feedback-tool.ts`, in `specs/004-review-team-decisions/validation-results.md`.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The entry log, deliveries, message vocabulary, blueprint configuration, and harness runner that every story needs.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Tests first

- [X] T004 [P] Add `test/thread-entries.test.js` covering entry acceptance, named recipients only, addressing limits (non-participant bots refused), replayed entries returning the existing record, a rejected message writing no entry and changing no state, and the cap notice. Use the SQL stub pattern in `test/canonical-chat.test.js`.
- [X] T005 [P] Add `test/thread-deliveries.test.js` covering claim and lease, one delivery per entry and bot recipient, answered and failed states with an error class, reminder deliveries skipped after an answer, and refusal to run a bot without a claimed delivery.
- [X] T006 [P] Add `test/message-types.test.js` covering the canonical summary line for gate-critical types, rejection of text that states a different value for a declared field, payload validation by sender and recipient role, and the six-record and 48 KB limits.
- [X] T007 [P] Extend `test/blueprints.test.js` with failing cases for the new `reviewStages`, `methods`, `areaTags`, `messageLimits`, `memoryLimits`, and direct-report declarations, including a stage that unlocks a phase earlier than its source phase.

### Implementation

- [X] T008 Add `deploy/openbot/product/migrations/047-thread-entries.sql` for the append-only thread entry log (author kind, summary, typed records, references, digest), entry recipients, and deliveries (state, attempts, claim, lease, error class, reminder-of, answered-by). Apply the immutability trigger to entries as in `038-team-lead-threads.sql`.
- [X] T009 Add `deploy/openbot/product/migrations/048-stage-review.sql` for stage rounds, participants, confidence assessments, findings and finding events, blocking questions, settled decisions, risk notes, stage outcomes, withdrawals, and phase assignments, each with a source entry link and the immutability trigger where append-only.
- [X] T010 Add `deploy/openbot/product/migrations/049-methods-and-memory.sql` for method run evidence links, brief items and slices, reuse decisions, dependency approvals, pattern decisions, memory revision change kinds (added, replaced, consolidated, removed) with a bot-authored kind, memory statements, and the roster assignments for Architect, Business Analyst, and Security. Keep existing `bp_memory_*` data intact.
- [X] T011 Extend `schemas/blueprint.schema.json`, `src/types.ts`, and `src/blueprint-contract.ts` with `reviewStages` (order, reviewed record type, source and unlocked phases, minimum participants, optional single next-stage owner), `methods` (role, stage, ordered steps, tool, evidence kind), a `method` tool kind with a fixed command template, `areaTags`, `messageLimits` (including the lease length and the retries TEAM_LEAD may send per request, defaults 40 minutes and 3), `memoryLimits` (defaults 500 characters and 50 entries), and direct-report declarations. Make T007 pass.
- [X] T012 Declare the configuration in `blueprints/software-development/blueprint.json` and `blueprints/software-development-custom-bot/blueprint.json`: the five stages with minimum participants, methods for PM, Software Engineer, and Architect, the area tag set, limits, TEAM_LEAD's direct reports defaulting to PM, and Architect, Business Analyst, and Security added to the roster as optional for readiness. Keep the two variants in step.
- [X] T013 Declare the message record types with producers, consumers, schemas, and gate-critical flags in `blueprints/software-development/artifacts.json` and `blueprints/software-development-custom-bot/artifacts.json`, using the type list in `specs/004-review-team-decisions/contracts/thread-messages.md`.
- [X] T014 Implement `deploy/openbot/product/message-types.ts` for canonical summary rendering, the contradiction check on declared fields, and role checks. Reuse the validator in `deploy/openbot/product/thread-specialist-data.ts`. Make T006 pass.
- [X] T015 Implement `deploy/openbot/product/thread-entries.ts` for accepting entries, recording recipients, enforcing addressing and the message caps, mirroring entries from user messages, and posting system rejection and cap notices. Make T004 pass.
- [X] T016 Implement `deploy/openbot/product/thread-deliveries.ts` for claiming deliveries with a lease, recording replies and failures with an error class, creating reminder deliveries, and refusing any bot invocation without a claimed delivery. Make T005 pass.
- [X] T017 Mirror user messages into entries in the same transaction in `deploy/openbot/product/team-lead-threads.ts` (`acceptTeamLeadMessage`), and add a reader that returns entries with recipients and payloads for `readTeamLeadThread` and the routes in `deploy/openbot/product/routes.ts`. Existing records stay readable for historical threads.
- [X] T018 Run the Lead turn from a claimed delivery: update `deploy/openbot/product/dispatch-scheduler.ts`, `deploy/openbot/product/team-lead-threads.ts`, and the turn runner in `deploy/openbot/team-intake/install.ts`. Preserve turn ordering within a thread and the concurrency limit.
- [X] T019 Replace `project_ask_specialist` and `project_reply_to_lead` with one send tool in `deploy/openbot/team-intake/install.ts` that records an entry with recipients and an optional typed payload and returns when the entry is accepted. Run each specialist turn from its own claimed delivery. Keep the existing per-turn message limit.
- [X] T020 Add the harness skeleton in `test/integration/review-harness/run.ts`, `test/integration/review-harness/scenario.ts`, `test/integration/review-harness/scripted-bots.ts`, and `test/integration/review-harness/result.ts` for loading scenario data, scripting bot and method tool responses, recording entries and deliveries, and writing a result per scenario. Add a first scenario file in `test/integration/review-harness/scenarios/` for named-recipient delivery.
- [X] T021 Add `test/integration/review-harness.sh` modeled on `test/integration/project-initialization.sh` to run the Bun probe in the pinned server image with the product module, migrations, and scenario files mounted. Support `LIVE_REVIEW_MODEL=1` for the manual live mode.

**Checkpoint**: Migrations apply to fresh and existing databases, a message reaches only its named bots, the Lead and specialists run from deliveries, and the harness runs one scenario.

---

## Phase 3: User Story 5 — Collaborate only through the thread (Priority: P1)

**Goal**: Every exchange and every phase start is a thread message, with no hidden wake-ups.

**Independent Test**: Run a request end to end and compare the thread with a record of every bot invocation. Every invocation references a delivery whose entry named that bot (SC-009, SC-010, SC-011).

### Tests for User Story 5

- [ ] T022 (partial: retry, monitored change, strategy review, reconciliation and scheduler are asserted; the workflow-transition, inline-specialist and Temporal-delay call sites are still `test.todo`) [P] [US5] Add `test/message-only-wakeups.test.js` asserting that no bot runs from an engine retry, a workflow transition, a monitored change, a reconciliation, a strategy review, or a timer without a delivery. Cover each call site recorded in T002.
- [X] T023 [P] [US5] Add `test/phase-assignment.test.js` covering an owner assignment when the role and work are clear, a redirect to TEAM_LEAD when not, a repeated assignment starting the work once, a refused assignment while the preceding stage has not advanced, and the awaiting-assignment state.
- [X] T024 [P] [US5] Add scenario files in `test/integration/review-harness/scenarios/` for quickstart scenarios 1 through 6 (named recipients, addressing limits, typed message, contradiction rejected, failed delivery, awaiting and retry) and 20 through 22 (owner assignment, redirect, no automatic advance).
- [X] T025 [P] [US5] Extend `test/integration/chat-ui/harness.tsx` and `test/integration/chat-ui.sh` with entries that show recipients and payloads, a system rejection notice, a failure notice, and an awaiting-reply marker.

### Implementation for User Story 5

- [X] T026 [US5] Implement `deploy/openbot/product/phase-assignment.ts` to validate an assignment entry against the blueprint stage definition (single responsible role, complete payload), record it with its assignment key, create the delivery, and signal the workflow. Return the existing record on a repeat.
- [X] T027 [US5] Change the Temporal workflow to wait for an assignment signal between phases in `deploy/workflow/src/workflows.ts`, `deploy/workflow/src/contracts.ts`, `deploy/workflow/src/gateway.ts`, and `deploy/workflow/src/activities.ts`. Remove the automatic next-phase start and delayed start for reviewed requests.
- [X] T028 [US5] Update `deploy/openbot/product/workflow-engine.ts`, `deploy/openbot/product/phase-transition.ts`, and `deploy/openbot/product/phase-executor.ts` so a phase runs only from an assignment delivery and shows its task and result as entries instead of derived canned text.
- [X] T029 [US5] Replace bounded engine retries in `deploy/openbot/product/phase-retry.ts` with a failure notice to TEAM_LEAD for reviewed requests, and keep the retry bounds as the cap on TEAM_LEAD's retry messages.
- [X] T030 [P] [US5] Turn reconciliation, strategy review, and monitored-change wake-ups into system entries addressed to TEAM_LEAD in `deploy/openbot/product/workflow-reconcile.ts`, `deploy/openbot/product/work-strategy.ts`, and `deploy/openbot/product/monitored-changes.ts`. Preserve the monitored-change origin and visibility.
- [X] T031 [US5] Post failure notices from `deploy/openbot/product/thread-deliveries.ts` with the bot, the request, and the error class only, addressed to TEAM_LEAD, or to the user when TEAM_LEAD's own turn failed. Store the error class and never a stack trace, identifier, or credential. Make sure a failed delivery changes no score, gate, or participant state.
- [X] T032 [US5] Add the TEAM_LEAD tools for awaiting-reply markers and retry requests in `deploy/openbot/team-intake/install.ts`. Derive open requests from deliveries without an answering entry in `deploy/openbot/product/thread-deliveries.ts`, and never schedule a retry.
- [X] T033 [US5] Add a failure path for the invalid or empty bot reply case (`invalid-reply`) and the expired lease case (`lease-expired`) in `deploy/openbot/product/thread-deliveries.ts`. Take the lease length and the retry limit from the blueprint's `messageLimits` (T011). A lease expiry fails that turn only. It never marks a participant unavailable or changes a score.
- [X] T034 [US5] Update `deploy/openbot/team-intake/project-chat-work.tsx` to show every entry with sender, recipients, summary, and an expandable payload, plus system notices and awaiting markers. Keep the existing thread layout and drafts.
- [X] T035 [US5] Update the role prompts in `blueprints/software-development/prompts/team-lead.md` and `blueprints/software-development-custom-bot/prompts/team-lead.md` for message-only collaboration, retry-by-message, and failure handling. Keep the existing instructions that still apply.

**Checkpoint**: US5 passes its tests and scenarios, and the message-only invariant holds across every call site. Until T043 adds the stage gate, the engine waits for assignments but is guarded only by the existing readiness gate in `deploy/openbot/product/readiness-gate.ts`. Keep that gate in force and do not release this checkpoint on its own.

---

## Phase 4: User Story 4 — Move work through reviewed stages (Priority: P1)

**Goal**: Five gated stages with proposed participants, a stage score that must be 8 or higher, and the user's acknowledgment or rejection.

**Independent Test**: Run a request through brief, design, implementation, verification, and release with different participants at each stage. No stage starts early, the mean decides readiness, and the user's decision is last (SC-008, SC-001).

### Tests for User Story 4

- [X] T036 [P] [US4] Add `test/stage-gate.test.js` covering the unrounded mean (8.00 passes, 7.99 fails, 9-8-7 passes, 8-8-7 fails), a missing score holding the stage, one score below 8 with a passing mean, an open blocking finding blocking at any mean, stage order, a refused start naming the unmet stage, and a replayed acknowledgment starting the work once.
- [X] T037 [P] [US4] Add `test/stage-participants.test.js` covering the proposal merged with the fixed minimum, roster validation, refused removal of a minimum participant, substitution of an unavailable minimum participant, removal of a non-minimum participant, a participant added mid-round joining the mean, and the recorded actor and reason.
- [X] T038 [P] [US4] Add `test/user-decisions.test.js` covering a settled decision delivered to affected roles, one risk note per role and decision, a refused finding that disputes a decision, a rejection opening a new round that ignores earlier scores, and no path that accepts a score from the user.
- [X] T039 [P] [US4] Add `test/confidence.test.js` covering score validation, a corrected-response request for a missing score or a score below 8 without an actionable explanation, a clarification opened below 8 and not at 8, reassessment only by the reporting bot with a changed input digest, and the original assessment staying visible.
- [X] T040 [P] [US4] Add scenario files for quickstart scenarios 11 through 19 and 23 through 29 in `test/integration/review-harness/scenarios/`.

### Implementation for User Story 4

- [X] T041 [US4] Implement `deploy/openbot/product/stage-review.ts` to write stage rounds, participants, assessments, findings, decisions, and outcomes as projections in the same transaction as the entry that causes them, with a link back to the source entry, and to rebuild them from entries. Record the item IDs that each assessment and finding names.
- [X] T042 [US4] Implement `deploy/openbot/product/stage-gate.ts` with `requireStageAdvanced(transaction, thread, phase)`: recompute the mean from each participant's latest assessment for the round, require every participant scored, no open blocking finding, required reviews complete, and a matching acknowledgment, and return the stage round, artifact revision, and case IDs, or a refusal naming the unmet condition posted as a system notice. Make T036 pass.
- [X] T043 (gate coverage verified by reading, not by a run) [US4] Call the gate from every phase start and mutation path: `deploy/openbot/product/phase-activity.ts`, `deploy/openbot/product/workflow-engine.ts`, `deploy/openbot/product/delegation-guard.ts`, `deploy/openbot/product/native-workspace-tool.ts`, `deploy/openbot/product/workspace-actions.ts`, and the retry and resume paths. Keep the existing readiness gate in `deploy/openbot/product/readiness-gate.ts`.
- [X] T044 [US4] Implement `deploy/openbot/product/stage-participants.ts` for proposal validation, merging the fixed minimum, roster checks, user additions and removals, substitution of an unavailable minimum participant, and recorded actors and reasons. Make T037 pass.
- [X] T045 [US4] Implement `deploy/openbot/product/user-decisions.ts` for settled decisions with scope, delivery to affected roles, one risk note per role and decision, refusal of a disputing finding, acknowledgment, rejection with direction, and withdrawal. Make T038 pass.
- [X] T046 [US4] Implement `deploy/openbot/product/confidence.ts` for score validation, the below-8 clarification, reassessment rules, the input digest check, and the correction request. Make T039 pass.
- [X] T047 [US4] Add the input-authority check for relayed input in `deploy/openbot/product/stage-review.ts`: source type, direct-report guidance only from TEAM_LEAD to its declared direct reports, and source references that resolve in the thread or authorized evidence.
- [X] T048 [US4] Add the `design` phase and stage mapping to `blueprints/software-development/workflows.json` and `blueprints/software-development-custom-bot/workflows.json`, with assignment waits after each stage, and update `deploy/openbot/product/workflow-routing.ts` for the new phase. Keep the custom-bot variant's release differences.
- [X] T049 (allowlist lives in `team-lead-threads.ts`, controls in the `/review` route) [US4] Add the user controls and the bare-approval allowlist in `deploy/openbot/product/routes.ts` and the composer in `deploy/openbot/team-intake/project-chat-work.tsx`. Controls post entries as the user. The allowlist attaches an acknowledgment only when exactly one stage awaits it and the mean passes.
- [X] T050 [US4] Add the stage card to `deploy/openbot/team-intake/project-chat-work.tsx` showing the stage, participants with scores, the mean, open findings with owner, pending user questions with dependent work, open requests, and acknowledgment state. Add the stage projection to `deploy/openbot/product/team-lead-threads.ts`.
- [X] T051 [US4] Update the TEAM_LEAD participant proposal and stage presentation instructions in `blueprints/software-development/prompts/team-lead.md` and `blueprints/software-development-custom-bot/prompts/team-lead.md`, and the score and decision instructions in each role prompt under `blueprints/software-development/prompts/` and the custom-bot variant.

**Checkpoint**: US4 passes its tests and scenarios, and no phase starts while a stage is unmet.

---

## Phase 5: User Story 1 — Agree on what the team will deliver (Priority: P1) 🎯 MVP

**Goal**: The brief stage: a focused clarification, a versioned brief, a presentation of decisions and acceptance cases, and one explicit acknowledgment before work.

**Independent Test**: Ask TEAM_LEAD to "make it easier for project members to find blocked work", answer a focused question, correct the proposal, and confirm implementation starts only after the revised brief is acknowledged and review is complete.

### Tests for User Story 1

- [X] T052 [P] [US1] Extend `test/swe-brief.test.js` with the brief revision record, acceptance case mapping, a revision creating a new number, and a material-change comparison.
- [X] T053 [P] [US1] Add `test/brief-acknowledgment.test.js` covering a partial acknowledgment, a stale revision, a foreign-thread reply, a replay, a withdrawal ending eligibility, and the handoff naming the acknowledged brief and its cases.
- [X] T054 [P] [US1] Add scenario files for quickstart scenarios 7, 8, 15, 16, 17, and 26 in `test/integration/review-harness/scenarios/`.

### Implementation for User Story 1

- [X] T055 [US1] Extend `deploy/openbot/product/swe-brief.ts` and `deploy/openbot/product/phase-output.ts` to store brief revisions with outcome, scope, decisions, constraints, assumptions, and acceptance cases, and to compute whether a revision is material.
- [X] T056 [US1] Implement the clarification flow in `deploy/openbot/team-intake/install.ts` so TEAM_LEAD asks one focused question with the practical difference between options and names the waiting work, and settled answers carry into later rounds.
- [X] T057 [US1] Implement the brief stage presentation and acknowledgment handoff in `deploy/openbot/product/stage-review.ts` and `deploy/openbot/product/stage-gate.ts`: the presentation shows outcome, scope, decisions, assumptions, and cases, and the handoff identifies the acknowledged brief revision and case IDs.
- [X] T058 [US1] Handle edge cases in `deploy/openbot/product/user-decisions.ts`: silence, ambiguous assent, partial answers, and a superseded revision leave the stage waiting, informational questions open no request, and a withdrawal records and ends eligibility.
- [X] T059 [US1] Update `blueprints/software-development/prompts/product-manager.md`, `blueprints/software-development/prompts/business-analyst.md`, and the custom-bot copies for the brief stage and acknowledgment handoff.

**Checkpoint**: US1 passes its tests and the independent test works end to end. Foundational, US5, US4, and US1 together are the MVP.

---

## Phase 6: User Story 2 — Let specialists challenge each other's assumptions (Priority: P1)

**Goal**: Findings, QA coverage mapping, PM–QA rework, escalation to the user, and material changes after acknowledgment.

**Independent Test**: Give QA a proposal for a report export that omits the no-results case. QA raises it, PM revises after the decision is resolved, and QA checks an observable case before the brief is acknowledged.

### Tests for User Story 2

- [X] T060 (the reopen of later stages is covered in `test/brief-structure.test.js` through `returnStagesToReview`) [P] [US2] Add `test/review-findings.test.js` covering a finding with reporter, affected item, owner, and blocking flag, resolution only through evidence, a revision, or a user decision, a bot proposal leaving a blocking question open, an escalation to the user naming the waiting work, and a material finding against an earlier stage returning later stages to review.
- [X] T061 [P] [US2] Add `test/qa-coverage.test.js` covering every in-scope requirement mapped to an observable case, QA returning gaps to PM or the Business Analyst, and QA reviewing affected cases after a revision.
- [X] T062 [P] [US2] Add scenario files for quickstart scenarios 9, 10, and 14 and the unavailable-reviewer case in `test/integration/review-harness/scenarios/`.

### Implementation for User Story 2

- [X] T063 [US2] Implement finding recording, resolution, and the escalation path in `deploy/openbot/product/stage-review.ts`, reusing the workflow decision record for blocking questions via `deploy/openbot/product/workflow-decision.ts` and `deploy/openbot/product/phase-clarification.ts`.
- [X] T064 [US2] Implement the QA coverage mapping check in `deploy/openbot/product/swe-qa.ts` and `deploy/openbot/product/qa.ts`: each in-scope requirement has at least one case with an observable result, and gaps are returned as findings.
- [X] T065 [US2] Implement the material-change rule in `deploy/openbot/product/stage-review.ts`: a material finding or revision pauses affected work, returns the changed stage and all later stages to review with a new round, and leaves independent eligible work running.
- [X] T066 [US2] Show the outstanding review, its owner, and the next action in the stage card when a reviewer is unavailable, in `deploy/openbot/team-intake/project-chat-work.tsx` and `deploy/openbot/product/team-lead-threads.ts`.
- [X] T067 [US2] Update `blueprints/software-development/prompts/qa.md`, `blueprints/software-development/prompts/product-manager.md`, and the custom-bot copies for challenging assumptions, mapping cases, revising on findings, and low-confidence clarification.

**Checkpoint**: US2 passes its tests and scenarios.

---

## Phase 7: User Story 3 — Verify the team's collaboration in the harness (Priority: P1)

**Goal**: A repeatable scenario set that exposes how agents handle ambiguity and enforces the stage gate.

**Independent Test**: Run the scenario set against the TEAM_LEAD workflow and inspect the recorded entries, scores, decisions, and phase start attempts (SC-001, SC-005, SC-006, SC-007).

### Tests for User Story 3

- [X] T068 [P] [US3] Add `test/review-harness-result.test.js` covering the result record contents, a premature start failing a scenario, a wrong mean failing it, a bot invocation without a delivery failing it, and a state change from a rejected message failing it.

### Implementation for User Story 3

- [X] T069 [US3] Complete the scenario set under `test/integration/review-harness/scenarios/` for every scenario listed in `specs/004-review-team-decisions/contracts/confidence-and-harness.md`, with expected entries, stage state, mean, and eligibility in each. Add a completeness check in `test/integration/review-harness/run.ts` that fails the run unless FR-009's required scenarios are all present: a clear request, an ambiguous request, PM–QA rework, conflicting specialist findings, a missing required review, a user correction, a stale acknowledgment, and resumption after a material revision.
- [ ] T070 (partial: the failure rules are implemented and tested in `result.ts`; `run.ts` does not yet populate the observations for phase starts, means, scores or rejected messages) [US3] Implement the message-only invariant and the failure rules in `test/integration/review-harness/run.ts` and `test/integration/review-harness/result.ts`, and write a per-scenario result with the observed entries, deliveries, scores, participant changes, decisions, acknowledgments, and phase start attempts.
- [ ] T071 [US3] Add the live-model mode in `test/integration/review-harness/run.ts` behind `LIVE_REVIEW_MODEL=1`, reusing the approach in `test/integration/live-model-turn.ts` and `test/integration/live-workflow-turn.ts`.
- [ ] T072 [US3] Add the confidence and escalation checks in `test/integration/review-harness/run.ts` for threshold 7 and 8, a challenge on unchanged input, follow-up with new input, an answer from authorized evidence, an answer that needs the user, and an unsupported answer.

**Checkpoint**: The full scenario set runs from `test/integration/review-harness.sh` and every verdict includes evidence.

---

## Phase 8: User Story 6 — Apply established methods and show the evidence (Priority: P2)

**Goal**: PM, the Software Engineer, and the Architect use declared methods through preconfigured tools, with provider-recorded evidence, area-tagged briefs, and dependency and pattern decisions.

**Independent Test**: Run a feature request. PM's brief records an edge-case challenge before it is structured, the engineer records a reuse-versus-build decision before adding a dependency, and the Architect cites an existing pattern or a new-pattern decision that the user reviews (SC-012).

### Tests for User Story 6

- [X] T073 [P] [US6] Add `test/method-evidence.test.js` covering evidence written by the provider and not by a bot, required steps checked before a review request, a blocking finding naming a missing step, an unavailable tool, a role with no declared method, and the user decision to accept a role's own judgment.
- [ ] T074 (partial: typed items, untagged report and item ids covered; review slices and out-of-area findings are DB-side in `brief-structure.ts`) [P] [US6] Add `test/brief-structure.test.js` covering typed items with area tags, an untagged item reported as incomplete, a review slice holding only matching items with a reference to the full brief, a finding on an item outside the reviewer's areas, and scores and findings that identify the items they assessed.
- [X] T075 [P] [US6] Add `test/dependency-decisions.test.js` covering a reuse decision with candidates and reason, a new dependency needing the Architect and Security each at 8 or higher with no blocking finding, the stage mean not substituting, an upgrade waiting for the user, and a refused manifest change while approvals are missing.
- [X] T076 [P] [US6] Add `test/pattern-decisions.test.js` covering an existing-pattern decision with references, a new-pattern decision with comparable sources and a reason, a deviation, the design stage blocked until the user decides, and the no-pattern-found case.
- [X] T077 [P] [US6] Add scenario files for quickstart scenarios 30 through 38 in `test/integration/review-harness/scenarios/`.

### Implementation for User Story 6

- [X] T078 [US6] Implement `deploy/openbot/product/method-evidence.ts` to read the declared steps, look up provider evidence for the role and round, raise a blocking finding for a gap, and block review requests until none remains.
- [X] T079 [US6] Add the method tool kind to the workspace provider in `deploy/workspace-provider/server.ts` and `deploy/openbot/product/workspace-actions.ts` as a fixed command template with declared parameters, run in the isolated workspace, with the provider writing immutable evidence (method, tool, version, parameter digest, result digest) next to the existing records. Keep the existing `argv` workspace tool unchanged for ordinary commands.
- [X] T080 [US6] **Stop and ask the user before this task.** Present each candidate method tool (a specification workflow tool, a dependency audit tool, and a repository pattern scan tool) with its version, license, maintenance status, and audit result, and wait for the user's confirmation. Then add each confirmed tool to the guest toolchain with a pinned version and checksum in `deploy/workspace-provider/guest-toolchain.ts`, allow its network targets through `deploy/workspace-provider/egress-policy.ts`, and extend `test/workspace-toolchain.test.js`. Do not add an unconfirmed tool. If the user declines a tool, leave that method undeclared in T081 so the role states in its message that it relies on its own judgment, and record the declined tool and the effect in `specs/004-review-team-decisions/validation-results.md`.
- [X] T081 [US6] Declare the confirmed method tools and the PM, Software Engineer, and Architect methods in `blueprints/software-development/blueprint.json` and the custom-bot copy, with the evidence each step must attach.
- [X] T082 [US6] Implement `deploy/openbot/product/brief-structure.ts` for typed brief items with area tags, the incomplete report for untagged items, and per-reviewer slices in review requests. Add the item types to `blueprints/software-development/artifacts.json` and the custom-bot copy.
- [X] T083 [US6] Implement `deploy/openbot/product/dependency-decisions.ts` for reuse decisions, the Architect and Security approvals scored separately, the user decision for upgrades with the audit attached, and the manifest guard. Call the guard from `deploy/openbot/product/native-workspace-tool.ts` and `deploy/openbot/product/workspace-actions.ts`.
- [X] T084 [US6] Implement `deploy/openbot/product/pattern-decisions.ts` for existing-pattern, new-pattern, deviation, and no-pattern decisions, with the user review required before the design stage can advance, wired into `deploy/openbot/product/stage-gate.ts`.
- [X] T085 [US6] Update `blueprints/software-development/prompts/product-manager.md`, `blueprints/software-development/prompts/implementer.md`, `blueprints/software-development/prompts/architect.md`, `blueprints/software-development/prompts/security.md`, and the custom-bot copies for method use, the method declaration message for a role with none, reuse before build, and existing patterns first.
- [ ] T086 [US6] Show the method, tool version, and evidence for each piece of work, and the area-tagged items and slices, in `deploy/openbot/team-intake/project-chat-work.tsx`.

**Checkpoint**: US6 passes its tests and scenarios, and no unconfirmed tool is in the guest toolchain.

---

## Phase 9: User Story 7 — Remember resolutions of recurring problems (Priority: P2)

**Goal**: Per-bot, per-project memory added immediately, stated in the thread, loaded on every turn, removable by the user, and replacing the Lead's guidance.

**Independent Test**: Give a bot feedback that resolves a recurring problem, then ask for similar work. The bot applies the resolution, other bots and projects are unaffected, and removal stops it (SC-013, SC-014, SC-015).

### Tests for User Story 7

- [X] T087 [P] [US7] Update `test/feedback-guidance.test.js` and `test/feedback-context.test.js` to the new rules and add `test/bot-memory.test.js` covering immediate add with a statement, a one-off skip, removal with confirmation and history, replacement on conflict naming the replaced entry, a method override recorded as an entry, the 500-character and 50-entry limits, consolidation at the limit, rejection of secrets and personal data patterns, loading every active entry each turn, a load failure failing the turn, and isolation across bots and projects, a write refused for a bot that was neither a named recipient of the feedback nor an affected role of a settled decision, and a relayed entry attributed to its source.
- [X] T088 [P] [US7] Add scenario files for quickstart scenarios 39 through 45 in `test/integration/review-harness/scenarios/`.

### Implementation for User Story 7

- [X] T089 [US7] Implement `deploy/openbot/product/bot-memory.ts` for adding, replacing, consolidating, and removing entries as immutable revisions with a change kind, enforcing the length and count limits and rejecting secret or personal data patterns, and posting the memory statement entry.
- [X] T090 [US7] Rework the write path in `deploy/openbot/product/feedback.ts` and `deploy/openbot/product/native-feedback-tool.ts`: replace the propose-and-park flow with an immediate-add tool for every participating role, retire the pending conflict path in `deploy/openbot/product/migrations/017-memory-conflicts.sql` for this flow without deleting its data, generalize `captureDecisionGuidance` from the Lead to every affected role, and keep the rule and skill overlay permission from migration 034 unchanged. Accept a memory write only for a bot that was a named recipient of the feedback message or an affected role of the settled decision, and accept feedback relayed by TEAM_LEAD only when it carries its source, so the receiving bot records its own entry.
- [X] T091 [US7] Replace `boundGuidance(readGuidance(...))` at the three read sites with one shared loader that returns every active entry: `deploy/openbot/team-intake/install.ts`, `deploy/openbot/product/phase-executor.ts`, and `deploy/openbot/product/native-project-tool.ts`. Update `src/feedback-context.ts`, remove the channel-visibility filter in `readGuidance` for the bot's own entries, make a load failure fail the turn with an error class, and keep the entry-naming requirement in the prompts.
- [X] T092 [US7] Add the removal path in `deploy/openbot/product/bot-memory.ts` and `deploy/openbot/product/routes.ts`: a user removal request marks the entry removed, the bot posts a confirmation, the entry stays in the history, and it leaves the bot's context from its next turn.
- [X] T093 [US7] Give Architect, Business Analyst, and Security assignments in the roster so they hold memory, as optional for readiness, in `deploy/openbot/product/projects.ts`, `deploy/openbot/product/readiness.ts`, and the blueprint configuration from T012. Complete this task before US6 starts, because the Architect and Security need assignments to score decisions and hold memory.
- [X] T094 [US7] Add the Lead migration job in `deploy/openbot/product/feedback.ts` that rewrites each current guidance entry to the limits, posts it as remembered with its original source, and skips superseded or unrelated entries. Make it idempotent so a rerun adds nothing twice, and cover it in `test/bot-memory.test.js`.
- [X] T095 [US7] Show memory statements, removal controls, and removed entries in the history in `deploy/openbot/team-intake/project-chat-work.tsx`.
- [X] T096 [US7] Update the memory instructions in all role prompts under `blueprints/software-development/prompts/` and the custom-bot copies: what is worth remembering, concise entries, naming an entry when it shaped the output, and relaying feedback through TEAM_LEAD.

**Checkpoint**: US7 passes its tests and scenarios, and the Lead's entries load like any other bot's.

---

## Phase 10: Polish and Cross-Cutting Concerns

**Purpose**: Verification across stories.

- [X] T097 [P] Run `npm run check`, `bash test/integration/server-typecheck.sh`, `bash test/integration/chat-ui.sh`, and `bash test/integration/review-harness.sh`, and record the results in `specs/004-review-team-decisions/validation-results.md`.
- [X] T098 [P] Run the remaining existing integration suites affected by the engine change (`bash test/integration/project-initialization.sh`, `bash test/integration/workflow-adapter-compose.sh`, `bash test/integration/release-recovery-compose.sh`) and record that earlier behavior still holds, in `specs/004-review-team-decisions/validation-results.md`.
- [X] T099 Review every error notice, memory statement, and log line for secrets, credentials, personal data, stack traces, and internal identifiers, and confirm the migration rewrites and system notices expose none, in `deploy/openbot/product/thread-deliveries.ts`, `deploy/openbot/product/bot-memory.ts`, and `deploy/openbot/product/message-types.ts`.
- [ ] T100 Execute `specs/004-review-team-decisions/quickstart.md` end to end and record each scenario result, with the usability trials (SC-004 and SC-015) recorded separately from the automated runs, in `specs/004-review-team-decisions/validation-results.md`.
- [X] T101 [P] Update the user-facing documentation for the review stages, thread-only collaboration, method evidence, and bot memory in `README.md` and the existing guide under `docs/`.
- [X] T102 Confirm the migrations 047 through 049 apply to a fresh database and to a database with existing threads, memory, and workflow runs, and that the rollback path leaves existing records readable, using `test/integration/project-initialization.sh`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies.
- **Foundational (Phase 2)**: Depends on Setup and blocks every story.
- **US5 (Phase 3)**: Depends on Foundational. It supplies assignments and the message-only engine that the stage gate relies on.
- **US4 (Phase 4)**: Depends on Foundational and US5, because the gate checks assignment entries and the engine waits for them.
- **US1 (Phase 5)**: Depends on US4 for the stage machinery and acknowledgments.
- **US2 (Phase 6)**: Depends on US4 and US1 for findings against a brief.
- **US3 (Phase 7)**: The runner exists from Foundational, and the full scenario set depends on US5, US4, US1, and US2 behavior. US6 and US7 add their own scenario files.
- **US6 (Phase 8)**: Depends on US4 and US1. T093 (roster assignments for Architect, Business Analyst, and Security) must be complete first. The guest tool choice in T080 needs the user's confirmation.
- **US7 (Phase 9)**: Depends on Foundational and US5. T093 runs before US6, and the rest of US7 can run in parallel with US6.
- **Polish (Phase 10)**: Depends on the stories being delivered.

### Within Each Story

- Write the tests first and confirm they fail.
- Records and migrations, then services, then call sites, then UI and prompts.
- Complete a story and its checkpoint before the dependent story starts.

### Parallel Opportunities

- T001 through T003 can run together.
- T004 through T007 can run together, and T008 through T010 touch separate migrations.
- Within each story, the test tasks marked [P] can run together, and tasks that touch different files can run in parallel.
- US6 and US7 can run in parallel once Foundational and US5 are complete.

---

## Parallel Example: Foundational tests

```text
Task: "Add test/thread-entries.test.js covering entry acceptance and addressing limits"
Task: "Add test/thread-deliveries.test.js covering claim, lease, and failure states"
Task: "Add test/message-types.test.js covering canonical summaries and contradiction rejection"
Task: "Extend test/blueprints.test.js with failing cases for the new blueprint configuration"
```

## Parallel Example: User Story 7

```text
Task: "Update test/feedback-guidance.test.js and test/feedback-context.test.js and add test/bot-memory.test.js"
Task: "Add scenario files for quickstart scenarios 39 through 45"
```

---

## Implementation Strategy

### MVP: the gated brief flow

1. Complete Setup and Foundational.
2. Complete US5 (the thread is the only channel), then US4 (stages and scores), then US1 (the brief stage).
3. **Stop and validate**: ask for a feature, answer the clarification, review the brief with PM and QA scoring it, acknowledge it, and confirm nothing starts earlier. This is the first moment the feature changes how the team works.

### Incremental delivery

1. Add US2 for challenges and material changes, then US3 to lock the behavior in the harness.
2. Add US7 (memory) and US6 (methods) in either order. Each adds value without breaking the earlier stories.
3. Finish with Polish and the quickstart.

### Risks to watch

- The engine change (T027, T028, T029) alters how every workflow starts. Run the existing workflow and release suites after each of these tasks, not only at the end (T098).
- The memory rework (T090, T091) changes behavior for the Lead and every specialist. Keep the old records readable and make the migration job idempotent.
- T080 adds new tools to the guest. Do not proceed without the user's confirmation for each tool.

---

## Notes

- Existing behavior for informational questions and legacy channel-only records stays on today's path.
- Merge and release approvals keep their existing rules. A stage acknowledgment never grants them.
- Commit after each task or logical group, and stop at any checkpoint to validate.
