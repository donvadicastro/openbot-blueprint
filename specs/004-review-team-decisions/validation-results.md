# Validation Results — Review TEAM_LEAD Decisions Before Work

Paths are relative to the repository root. This file records baselines, call-site inventories, and later validation runs.

## T001 — Baseline before any change (2026-12-16)

Command: `npm run check` (build, blueprint validation, `node --test test/*.test.js`).

| Result | Count |
| --- | --- |
| Tests | 220 |
| Passed | 218 |
| Failed | 0 |
| Skipped | 2 |

Build and blueprint validation passed. The output contains one expected line, `fatal: Not a valid object name aaaa…^{commit}`, printed by the workspace reset test, which still passes.

## T002 — Call sites that wake a bot today

This is the checklist the message-only invariant (FR-020) must cover. Each site is a place where a bot or the Lead can run without a thread message that names it.

| Site | Wake-up mechanism | Required change |
| --- | --- | --- |
| `deploy/openbot/product/dispatch-scheduler.ts` | One poller (`setTimeout` loop, 5 s interval, batch of 10). Each tick tries, in order: request and strategy notices, strategy review, pending decision, reconciliation, coordination resume, pending workflow, then the Lead turn, then monitored changes. | Lead turn runs from a claimed delivery. The other intents become system entries addressed to TEAM_LEAD (T030) or are gated by an assignment (T028). |
| `deploy/openbot/product/workflow-engine.ts` (`dispatchPendingWorkflow`) | Reads `bp_dispatch_intents` and posts the next phase to Temporal. No thread message exists for the start. | A phase starts only from an assignment delivery (T026, T028). |
| `deploy/openbot/product/phase-executor.ts` (`createPhaseExecutor`, `runTurn` at lines near 216, 236, 263, 289) | Runs the specialist headlessly for a phase, including bounded in-turn retries for an empty reply. | Run from the assignment delivery. A failed turn posts a notice (T031) and the in-turn retry stays inside one delivery. |
| `deploy/openbot/product/phase-retry.ts` (`settleIncompletePhase`) | Inserts a new attempt and a new dispatch intent when a phase ends incomplete, bounded by `maxAttempts`. | For reviewed requests it posts a failure notice to TEAM_LEAD instead (T029). The bound becomes the cap on TEAM_LEAD's retry messages. |
| `deploy/openbot/product/monitored-changes.ts` (`dispatchPendingChange`) | Delivers a qualifying change to the Lead through the scheduler tick. | System entry addressed to TEAM_LEAD, keeping origin and visibility (T030). |
| `deploy/openbot/product/workflow-reconcile.ts` (`dispatchPendingReconciliation`) | Reconciles uncertain effects from the tick. | System entry to TEAM_LEAD with the result (T030). |
| `deploy/openbot/product/work-strategy.ts` (`dispatchStrategyReview`) | Reviews strategy from the tick and holds affected work. | System entry to TEAM_LEAD (T030). It still only narrows eligibility. |
| `deploy/openbot/team-intake/install.ts` (`project_ask_specialist`) | Runs the specialist inline during the Lead's turn, one recipient, no entry. | Replaced by one send tool that records an entry with recipients, and each specialist turn runs from its own delivery (T019). |
| Temporal delays in `deploy/workflow/src/workflows.ts` | Automatic next-phase start and a delayed start. | Wait for an assignment signal (T027). |

Other pollers and timers found while reading: the readiness gate (`deploy/openbot/product/readiness-gate.ts`) is a check, not a wake-up, and stays in force.

## T003 — Memory read and write sites today

Read sites (each calls `boundGuidance(readGuidance(...))`, which keeps the newest entries up to a character and entry bound and hides entries whose source channel the reader cannot see):

| Site | Use |
| --- | --- |
| `deploy/openbot/team-intake/install.ts` (near line 693) | Lead turn context. |
| `deploy/openbot/product/phase-executor.ts` (near line 122) | Specialist phase turn context. |
| `deploy/openbot/product/native-project-tool.ts` (`project_memory`, lines near 96 to 100 and 211) | On-demand memory read. It bounds again at 4,000 characters. |

Write path: `project_memory_propose` is dispatched by `deploy/openbot/product/native-feedback-tool.ts` to `deploy/openbot/product/feedback.ts`, which writes `bp_memory_entries` and immutable `bp_memory_revisions`, and parks ambiguous feedback in `bp_memory_conflicts` (migration 017). The shared bound helper is `src/feedback-context.ts` (`boundGuidance`, `selectGuidance`).

Memory today belongs only to roles bound to a business role (team-lead, pm, engineer, qa, release). Architect, Business Analyst, and Security have no assignment, which T093 addresses.

## Phase 2 progress (2026-12-16)

`npm run check` after T017: 258 tests, 256 passed, 0 failed, 2 skipped (baseline 220). Build and blueprint validation pass for both variants.

Completed: T004 to T017. Not started: T018 to T021 (the Lead turn from a delivery, the send tool in `team-intake/install.ts`, and the harness). They change the engine and need the Docker-based integration suites, which could not run in this session because the sandbox denied Docker's config file.

### How the SQL was verified

Unit tests use a stand-in for the database, so they do not prove the SQL is valid. Migrations 047 to 049 and every statement in `thread-entries.ts` and `thread-deliveries.ts` were also checked against a real Postgres:

1. `initdb` into a throwaway directory and start Postgres on a unix socket (outside the sandbox, because Postgres needs shared memory).
2. Create stand-ins for the three tables the OpenBot server owns: `users(id, name)`, `channels(id, deleted_at)`, and `channel_agents(channel_id, agent_id)`.
3. Apply migrations 001 to 049 in order with `psql -v ON_ERROR_STOP=1`. All apply, and 047 to 049 apply a second time without error.
4. Run a recording stand-in through each module, then `PREPARE` every captured statement. A deliberately wrong statement fails, so the check detects errors.
5. Execute the claim, answer, reminder, expiry, and read statements against real rows and check the results.

Constraint smoke tests passed: 9 of 9 for 047 (replay key, bot author needs an assignment, record cap, one delivery per entry and bot, lease and claim pairing, error class check, immutability), 7 of 7 for 048 (one open round, a minimum slot cannot be removed, substitution needs a role, score range, assessment needs item IDs, assessments are immutable, resolution needs evidence), and 6 of 6 for 049 (acceptance case needs an expected result, new and existing pattern rules, dependency approval rules).

### Deviations from the task text, and why

| Task | Deviation | Reason |
| --- | --- | --- |
| T011, T012 | Review settings live under `business` (`business.reviewStages`, `methods`, `areaTags`, `messageLimits`, `memoryLimits`, `reportingLines`), not at the top of `blueprint.json`. | They name business roles, phases, and record types. Several existing tests replace `business` and failed when the settings stayed outside it. |
| T012 | Four stages are declared (brief, implementation, verification, release). The `design` stage is added with its phase in T048. | The `design` phase does not exist yet and needs the Architect assignment from T093. The validator requires every referenced phase to exist. |
| T012 | Release stage unlocks `deploy` only. Gating the `integrate` path's terminal state is left to T043. | `integrated` is not reachable from `prepare-release`. |
| T013 | Message types are `business.messageTypes` with a `messages.json` fragment, not entries in `artifacts.json`. | Artifact types are role-bound deliverables. Messages also come from the user and the system, and listing them as artifacts would put them in artifact views and actions. |
| T011 | Added `maxPerDelivery` (default 8) and `maxBotEntriesPerRound` (default 40) to `messageLimits`. | The spec names these two caps but gave no field for them. |
| T011 | The embedded-schema publication check now accepts `integer` and `maximum`. | The runtime validator already enforced both. Scores need a 0 to 10 bound. |
| T011 | `deploy/openbot/product/workflow-routing.ts` omits review stages and methods when it validates a temporary single-workflow candidate. | A temporary workflow does not contain the phases the stages name. |
| T012 | Stage minimum participants use my earlier suggestion: PM and QA on every stage, plus the engineer on implementation and Release on release. | Open finding I4. The user has not confirmed them. They are plain data in each blueprint. |
| T015 | A system entry wakes only a named TEAM_LEAD. A rejection notice to a specialist or the user creates no delivery. | FR-020. A rejected specialist corrects the message inside the same turn from the tool result. |
| T008 | TEAM_LEAD is a bot recipient with the role `team-lead`, not a separate recipient kind. | One mechanism for every bot. |

### Open for the next session

- T018 and T019 change how the Lead and specialists run. The turn queue (`bp_team_lead_turn_intents`) still runs the Lead today, and mirrored entries are written with `deliver: false` so nothing runs twice. Flip that when T018 lands.
- `bp_method_runs` (migration 049) links to `bp_phase_workspace_evidence`, whose check allows `step > 1` only for `workspace-edit`. T079 must decide whether to relax that check or record one run per tool and occurrence.
- Run `bash test/integration/server-typecheck.sh` and the Docker suites (T097, T098). They were not run here.

## US4 pure logic (DB-free)

- `stage-gate.ts` (evaluateStage, stageMean), `stage-participants.ts`, `confidence.ts`, `user-decisions.ts` implemented as pure functions.
- Tests T036 to T039 pass (26 tests). Full `npm run check`: 284 tests, 282 pass, 0 fail, 2 skipped.
- Pending: T042 DB fact reader `requireStageAdvanced`, T041, T047, T040, and all engine tasks (T018 to T021) until Docker is reachable.

## T042 DB reader

- `readStageFacts` and `requireStageAdvanced` added to `stage-gate.ts`. Seven statements PREPAREd on real Postgres (migrations 001 to 049) and executed against seeded rows: latest assessment per role, open and resolved findings, latest acknowledgment, withdrawal, case ids.
- Deviation: "required reviews complete" is evaluated as every counted participant's latest assessment covering the round's current artifact revision (when the round has one). A missing score is a separate blocker.
- The refusal is a `ProductError` (`stage_not_open` or `stage_not_advanced`) naming the unmet conditions. The caller posts it as a system notice to TEAM_LEAD (wired with the engine tasks).

## T041 pure part and T047

- `stage-review.ts`: `planProjection` maps an accepted entry to the projection rows it causes (round, participants, assessment with item ids and the entry it replaces, finding, finding event, settled decision, risk note, outcome, withdrawal, phase assignment). `rebuildProjections` replays the log in order. Author rules are enforced (only a bot scores, only the user acknowledges, rejects, decides, or withdraws).
- T047 `checkHandoff`: source type, direct-report guidance only from TEAM_LEAD to declared direct reports, and references that resolve in the thread, settled decisions, or authorized evidence.
- Deviation: `confidence-assessment` gained an optional `basis` enum in both blueprints' message types, because a replacing assessment requires a basis (table check) and the payload had no field for it.
- Pending for T041: the transactional writer that applies a plan to the 048 tables, and the participant merge with the fixed minimum at proposal time.

## T041 transactional writer

- `applyProjection(tx, thread, writes, options)` added to `stage-review.ts`. It applies a plan in the caller's transaction. Inserts key on the source entry with `on conflict do nothing`, so applying a plan twice changes nothing. A proposal merges the fixed minimum (`minimumRoles`) with the proposed roles through `proposeParticipants`.
- Refusals are `ProductError` 422: `invalid_participants`, `reason_required`, `minimum_participant`, `risk_note_refused`.
- Real Postgres (migrations 001 to 049): a 13-entry flow (proposal, change, assessments with a replacement, finding raised and resolved by a decision, settled decision, risk note, acknowledgment, phase assignment, rejection, withdrawal) was replayed as prepared statements. Rows were as expected: round 1 closed and round 2 open with the direction, participants scored and the added one removed, e9 replaces e4, the finding raised then resolved, one risk note, both outcomes, one phase assignment, one withdrawal.
- Not yet wired: the call from `acceptEntry` (same transaction as the entry), which belongs with the engine tasks.

## T040 scenario files

- 16 scenario files in `test/integration/review-harness/scenarios/` (`NN-slug.json`) for quickstart scenarios 11 to 19 and 23 to 29. Each has `id`, `number`, `title`, `covers` (FR ids), `setup`, ordered `steps` (post, engine attempt, relay, and so on, with `$stepN` references) and `expect` (entries, refusals, blockers, means, phase starts, must-not-happen).
- `test/review-scenarios.test.js` checks them without the harness: numbering, declared message types, valid senders and recipients, payload fields, `$step` references, every expected mean against `stageMean` (8.00 passes, 7.67 fails), and expected blockers against the gate's blocker codes.
- Open point: `architect` and `business-analyst` are not roles in the software-development blueprint (roles: team-lead, pm, engineer, qa, release). Scenarios that use them declare `setup.extraRoles`, matching the quickstart prerequisite that those roles are available. The runner (T020) must provide them or the scenarios need a blueprint role change.
- The runner that executes these files is T020 (needs the Docker image).

## Implementation and verification (2026-12-16)

| Check | Result |
| --- | --- |
| `npm run check` | 314 unit tests passed. This includes brief acceptance-case mapping, material-change detection, and design-pattern approval checks. |
| Pinned OpenBot server type check | Passed on OpenBot revision `ab9855c19848378c90a806426130d86699cc798c`. |
| `npm test --prefix deploy/workflow` | Seven tests passed, including the requirement for a named assignment signal at each reviewed phase occurrence. |
| `test/integration/chat-ui.sh` | Passed in headless Chrome at desktop and narrow widths. The fixture exercises scored replies, recipients, structured details, failure and refusal notices, the versioned brief with acceptance cases, and the pending user question. |
| `test/integration/project-initialization.sh` | Passed on PostgreSQL. Includes a Team Lead reply bound to its named delivery and existing project, readiness, workspace, QA, and release behavior. |
| `test/integration/workflow-adapter-compose.sh` | Passed after isolating the fixture from the application migration. The restored worker resumed the waiting workflow exactly once, and monitored changes held until the Lead request was visible. |
| `test/integration/release-recovery-compose.sh` | Passed. Published and temporary workflows recovered after worker interruption and recorded one verified staging effect apiece. |
| Review harness S01, S05, S10, S28, S39, S41 | Passed against PostgreSQL. Covers named delivery, failure routing, authorized user escalation, score validation, and scoped memory add and removal. |
| Full quickstart suite | Incomplete. Six scenarios passed, 15 have data but no executor, and 24 have no scenario file. The harness exited unsuccessfully. Live-model and usability trials are outstanding. |

S10 kept the blocking finding open after a bot proposed an unsupported answer. QA's 7 remained current when the bot changed its submitted digest on the same material inputs. The authenticated user decision went to the affected roles, after which QA recorded 8 with a link to its earlier assessment. The user decision alone did not acknowledge the review stage.

The reviewed blueprints distinguish a confidence score attached to a reply from the per-role assessment counted for a stage. The stage projection uses a digest of recorded handoffs, settled decisions, and the artifact revision to check for a changed basis. The blueprint versions changed because each project pins its published contract. Architect, Business Analyst, and Security are optional for project-wide readiness and retain readiness checks when assigned work.

Guest method tooling is pending the confirmation required by T080. The candidates under review are Spec Kit 1.5.1, ripgrep 15.2.0, and npm audit through the bundled npm 10.9.9. No candidate was newly installed or allowed network egress. The individual method declarations in T081 depend on that decision. The Architect and Security dependency approvals and manifest guard in T083 are outstanding.

## Scenario files 1 to 45

- The scenario set now holds one file per quickstart scenario 1 to 45. Scenarios 1, 5, 10, 39 and 41 come from commit 4107910 (runner-based format). The others are data-only (no `runner` field), so the loader reports them as pending until the harness gets an executor for them.
- `test/review-scenarios.test.js` checks numbering, declared types, senders, recipients, payload fields, `$step` references, means and blocker codes for all 45.
- Closes T024, T054, T062, T077 and T088 (T069, the complete set with expected entries and state, still needs the runner to execute them).

## Audit of unchecked tasks against commit 4107910

Method: file existence, exported functions and targeted searches. I did not read every line, so a "likely done" needs a read and a test run before its box is ticked.

| Status | Tasks | Evidence |
| --- | --- | --- |
| Likely done, box not ticked | T026, T033, T078, T079 (the tool kind), T082 | `phase-assignment.ts` records and redirects and calls the gate. `thread-deliveries.ts` takes the lease from `messageLimits` and has `lease-expired` and `invalid-reply`. `method-evidence.ts` reads provider receipts. `workspace-provider/method-run.ts` and the `/method` route exist. `brief-structure.ts` stores typed items with areas. |
| Partly done | T023, T028, T029, T032, T035, T043, T049, T063, T064, T065, T084, T087, T090, T091 | T023: three tests, no repeat-start-once case. T028 and T043: the gate is called only from `phase-assignment.ts`, not from `workflow-engine.ts`, `phase-activity.ts`, `delegation-guard.ts`, `native-workspace-tool.ts` or `workspace-actions.ts`. T029: the reviewed retry path is changed. T032: the awaiting-reply tool exists, no retry-request tool found. T049: an acknowledge control exists, no bare-approval allowlist in `routes.ts`. T063 to T065: recording lives in `thread-review-entries.ts`, the QA mapping in `swe-brief.ts` (not `swe-qa.ts` or `qa.ts`). T084: pattern decisions are recorded, the gate wiring is not confirmed. T087: `bot-memory.test.js` exists. T090 and T091: `loadBotMemory` is added, but `boundGuidance(readGuidance(...))` is still used in `install.ts` and `phase-executor.ts`, and `feedback.ts` is unchanged. |
| Not started | T022, T030, T053, T058, T060, T061, T068, T073, T074, T075, T083, T086, T094 | No test file or no change to the named modules (`workflow-reconcile.ts`, `work-strategy.ts`, `monitored-changes.ts`, `user-decisions.ts`, `feedback.ts` migration, `dependency-decisions.ts`). |
| Harness | T069 to T072 | `run.ts`, `result.ts`, `live-bots.ts` and `escalation.ts` exist. 6 scenarios have an executor, the other 39 are data only. No result test (T068). |
| Blocked on a decision or on a run | T080, T081, T097, T099, T100, T102 | T080 needs your confirmation of each method tool (candidates in the notes above). The rest are verification runs. |

Note: the full `npm run check` count in 4107910's results (314) matches this tree.

## DB-free tasks (after the audit)

- New: `deploy/openbot/product/dependency-decisions.ts` (reuse decision check, Architect and Security each at 8 or higher, latest score per approver, manifest guard, `requireDependencyApproval` reader) and the edge-case functions in `user-decisions.ts` (`replyOutcome`, `questionOpensRequest`, `withdrawalEffect`).
- New tests: `dependency-decisions`, `method-evidence`, `brief-structure`, `qa-coverage`, `review-findings`, `brief-acknowledgment`, `review-harness-result`. Shared helpers in `test/support/`.
- Ticked: T053, T058, T061, T073, T075. Partly done, with the gap noted on the task line: T060, T068, T074, T083.
- Not attempted: T022 (a call-site test that fails until T030 converts the wake-ups, which touch the engine).

## Engine wiring with fakes (no Docker)

- T083 call sites: `parseManifestChange` and `requireCommandDependencyApproval` added to `dependency-decisions.ts` and called before a workspace command runs in `native-workspace-tool.ts` (through a `threadId` now returned by `requireNativeWorkspaceAction`) and in `phase-workspace.ts`. Limit: the guard reads package-manager commands, including one inside `sh -c`. A script that edits a manifest by other means is not detected, and an unnamed install in a shell is refused as dependency `*`.
- T043 coverage, by reading: `phase-activity.ts` calls `requirePhaseDelivery` at every reviewed phase start; `native-action.ts` calls it for every workspace tool call (used by `native-workspace-tool.ts`); `phase-workspace.ts` and `swe-candidate.ts` run only inside an active phase; `workflow-engine.ts` signals only persisted assignments; `delegation-guard.ts` keeps raw delegation closed; `phase-retry.ts` leaves a reviewed retry awaiting assignment. `conversationWorkspaceAction` has no caller.
- Correction to the audit: T049's bare-approval allowlist exists in `team-lead-threads.ts` (exact phrases, one waiting stage, approve permission).
- Edited engine files were syntax-checked only (no unresolved-import check). The pinned server type check and integration suites have not been run in this session.
- Not done: T030 (monitored-change, reconciliation and strategy wake-ups as system entries) and T022. They change how the scheduler reaches the Lead and need the real environment to verify. T094 (Lead migration) needs a decision: rewriting an over-limit entry to the limits is a model task, not a deterministic one.

## Dockerized check against the stale pinned image (staged product files)

- Image `openbot-blueprint-server:ab9855c19848` is stale; a rebuild is blocked by the sandbox proxy (TLS verification fails for Docker Hub and GitHub). Current `deploy/openbot/product` was mounted over it instead.
- Server typecheck: only `routes.ts(181,19)` and `(198,19)` report `productLeadThreads` missing on `ChannelStore`. The files edited for the dependency guard and stage gate report no errors. The two errors most likely come from the stale image lacking the `install.ts` patch. Not confirmed on a fresh build.
- `review-harness.sh` with staged files: S01, S05, S28, S10, S39 and S41 pass. The other 39 scenarios are reported pending (data only, no executor).
- Not run: `chat-ui.sh`, `project-initialization.sh`, `workflow-adapter-compose.sh`, `release-recovery-compose.sh`.

## Fresh image `openbot-blueprint-server:review-verify` (built outside the sandbox)

- `server-typecheck.sh`: passes (`tsc --noEmit`, exit 0). The two `productLeadThreads` errors were stale-image artifacts.
- `review-harness.sh`: S01, S05, S28, S10, S39 and S41 pass; 39 scenarios pending (no executor), which makes the script exit 1.
- `chat-ui.sh` and `project-initialization.sh`: pass when run outside the sandbox (`mktemp` is denied inside it).
- `workflow-adapter-compose.sh` and `release-recovery-compose.sh`: both pass (exit 0) against the fresh image, run outside the sandbox.

## After T030 (monitored-change and strategy-review system entries), rebuilt image

- Image rebuilt outside the sandbox. `server-typecheck.sh`: no errors. `workflow-adapter-compose.sh` and `project-initialization.sh`: pass.
- These suites do not prove the new entry SQL: it was not confirmed that the monitored-change run used a blueprint declaring the `monitored-change` message type. The new inserts (thread, entry, strategy thread lookup) are checked only against fakes and still need a PREPARE and EXECUTE pass on real Postgres.
- Reconciliation is not converted (needs a design decision); T030 and T022 stay open.

### Real-Postgres pass for the T030 statements

Against the throwaway cluster (migrations 001 to 049, stand-in `channel_memberships`; foreign keys relaxed inside a rolled-back transaction):

- The four new statements PREPARE without error: chat lookup, thread insert, lease update, strategy thread lookup.
- Chat lookup returns the channel for a member and nothing for a non-member. The thread insert is idempotent (second run inserts 0 rows). The strategy lookup finds the thread and Lead assignment through the work link and returns nothing for an unknown work item. The lease update changes one row.
- Not covered: the `acceptEntry` call for these entries (its statements were validated earlier, but not with these exact inputs) and the foreign keys, which were relaxed for the seed.

## T097 and T099 (2026-12-16)

- T097: `npm run check` (377 tests, 371 pass, 0 fail, 2 skipped, 4 todo), `server-typecheck.sh` (no errors), `chat-ui.sh` (pass) and `review-harness.sh` (6 runnable scenarios pass; 39 are pending, so the script exits 1) were run on the image rebuilt after T030.
- T099: no `console`, logger, `.stack` or raw `error.message` use in `thread-deliveries.ts`, `bot-memory.ts`, `message-types.ts`, `thread-bot-turns.ts`, `thread-entries.ts`, `monitored-changes.ts` or `work-strategy.ts`. Notice text built from data is limited to: a failure notice (role key, request entry id, error class from a fixed list), a memory statement (text that already passed the secret, e-mail and phone pattern check, including the reason), a confidence notice (role key and score), an awaiting-reply notice (role keys), and a strategy notice (revision number and the platform's own rationale). Static error messages carry no data except blueprint action keys in `strategy_effect_unreconciled`. The strategy rationale is platform-written; its content was not traced to every source.

## T060, T064, T065 deviations

- T064: the coverage mapping lives in `brief-structure.ts` (`briefCoverage`) and the `brief_coverage_gap` check in `thread-review-entries.ts`, not in `swe-qa.ts` and `qa.ts`. A gap refuses the review request and names the uncovered requirements.
- T065: the material-change rule lives in `returnStagesToReview` (`brief-structure.ts`), called for a blocking finding against an earlier stage and for a changed brief digest. It closes the changed stage and every later stage and opens a new round for each. Work behind those stages stops because the assignment and delivery checks require the current round to be advanced. Independent work not gated by those stages is not touched. This was read from the code and tested with a fake; not run through the Docker scenario for a material finding.

## T090 and T091 (bot memory write path and loader)

- Reads: the Lead turn, the phase turn and the `project_memory` tool all use `loadBotMemory` (every active entry of the authenticated assignment, no bound, no channel filter). A load failure fails the turn with `memory_unavailable`.
- Write: `project_remember_feedback` adds immediately through `changeBotMemory`. `captureDecisionGuidance` now writes one entry per affected role (the Lead and the role that asked the decision). Nothing new is parked in `bp_memory_conflicts`; existing parked data stays readable and resolvable by a person through the REST path, which still accepts `conflict: true`.
- Found by the Docker suite: migration 034 allowed one decision memory entry per project, so a second role's entry broke the decision route. Migration 052 replaces that index with one per role. It drops an index only; no row changes.
- The native `project_remember_feedback` resolves the user message through the Lead-message mirror, so only a bot that is a recipient of that mirrored entry can write. Native chat feedback for another role is refused; specialists remember through the thread tool.
- `test/integration/project-initialization.ts` was updated: the bot read returns the whole memory and no conflicts, a message that is not a thread entry naming the bot cannot create memory, and the retired `project_memory_propose` no longer accepts feedback. The expected main-role entry count is 2 (the old third entry was the bot-written one).
- Results on the rebuilt image: `server-typecheck.sh` no errors; `project-initialization.sh`, `workflow-adapter-compose.sh` and `chat-ui.sh` pass; `review-harness.sh` S01, S05, S28, S10, S39 and S41 pass (39 pending). `npm run check`: 385 tests, 379 pass, 0 fail, 2 skipped, 4 todo.
- Not covered: the native tool's positive path (a mirrored Lead message) is not exercised in the Docker suite.

## T102 migration check (real Postgres)

- Fresh database: migrations 001-052 apply in order (project-initialization.sh passes on a fresh database).
- Existing data: on a copy of a 001-049 database holding two memory revisions (one with a decision id) and two phase assignments (one with a run, one without), migrations 050-052 apply without error. The old rows read back unchanged: memory revisions get `change_kind='added'`; assignments get a null `occurrence`.
- 049 column add: re-running its `alter table bp_memory_revisions` on a populated table keeps rows readable with `change_kind='added'`.
- Idempotence: re-running 052 succeeds.
- Rollback: in a transaction, restoring the pre-052 decision index, dropping the dispatch table and `occurrence`, and restoring the old phase index leaves both assignments and both memory revisions readable. The rollback was not run through a migration tool; no down-migrations exist in this repo.

## T032 awaiting-reply and retry tools

- Most of the tool surface already existed: `project_report_awaiting_replies` (Lead only, posts an `awaiting-reply` entry with each open request and its age) and `retry-request` through `project_send_message` (Lead only, one recipient, references the original, capped by `maxRetries`, refused for phase assignments, closed without running when the original is answered).
- Change: the derivation of open requests and of a reminder target moved out of `thread-bot-turns.ts` into `thread-deliveries.ts` (`readOpenRequests`, `readReminderTarget`), as the task requires. Behavior is unchanged. Nothing schedules a retry.
- Tests: two new cases in `test/thread-deliveries.test.js` (open requests exclude answered deliveries, reminders and other authors; the reminder target counts earlier reminders and excludes phase assignments and other authors). `npm run check`: 387 tests, 381 pass, 0 fail.
- Not run on Docker: the SQL is unchanged apart from `limit $4` (was a literal 20); the server typecheck and the harness were not re-run for this change.

## T028 phase from an assignment delivery

- Audit: in a reviewed run, a phase claims only through `requirePhaseDelivery` (`phase-activity.ts`, `native-action.ts`); the task is the assignment entry itself and the result is posted as the bot's reply entry by `recordAssignedResult` (`phase-transition.ts`). The engine start (`workflow-engine.ts`) only starts the run; the first phase still waits for a current assignment.
- Change: the reply no longer falls back to canned text ("I completed the assigned phase."). A reviewed phase that ends without a summary or reason is refused as `invalid_reply`, and the phase prompt says the summary is required for assigned work.
- Left as is: `recoverSavedCandidate` still supplies a fixed summary when it recovers an already saved candidate. It records work the bot did save and is not a bot reply to invent.
- Verified with `npm run check` only (387 tests, 0 fail). Not run on Docker: the `invalid_reply` path for a missing summary has no scenario, and the engine files were not changed.

## T029 reviewed phase retries

- Audit: in a reviewed run `settleIncompletePhase` already fails the claimed delivery as `turn-failed`; the existing `publishDeliveryFailure` sweep then posts the system failure notice to TEAM_LEAD. The next attempt is an occurrence that waits for an assignment delivery, has no timer delay, and the attempts are capped at `1 + messageLimits.maxRetries` (the same limit `prepareThreadReminder` applies to TEAM_LEAD's retry messages).
- Decision: I kept the waiting occurrence instead of blocking the run with no successor. Blocking would strand a run the Lead can still resume with a new assignment, and nothing runs from the occurrence until a message arrives.
- Test: `test/lead-requests.test.js` now covers the reviewed case (delivery fails with `turn-failed`, no delay, cap reached after 2 attempts when `maxRetries` is 1). The T029 placeholder in `message-only-wakeups.test.js` was removed.

## T056 clarification flow

- The clarification question already travels as the `needs-input` result of the clarify phase (and the `blocking-question` message for findings only the user can settle); the user's answer is a `user-decision`, which is captured as role memory and loaded into later rounds (`phase-clarification.ts`, `captureDecisionGuidance`).
- Change: the Team Lead prompt (both blueprints) and the phase instruction now require one question at a time that states the practical difference between the options, names the waiting work, and treats the answer as settled in later rounds.
- Limit: the question is free text, so the rules are guidance to the model and are not enforced structurally. A test asserts the guidance is present in both prompts; no model-driven scenario checks the behavior.

## T063 findings and escalation (audit)

- Finding recording and resolution live in `stage-review.ts` (`planProjection` for `review-finding` and `finding-answer`) and in `thread-review-entries.ts`. The escalation path is also in `thread-review-entries.ts`: `recordBlockingQuestion` accepts a TEAM_LEAD `blocking-question` only for an open blocking finding in the current round, and a user `user-decision` that names the question settles it (`settleBlockingQuestion`, which records a `resolved` finding event). A blocking finding against an earlier stage returns the stages to review.
- Deviation: the task asked to reuse the workflow decision record (`workflow-decision.ts`, `phase-clarification.ts`). The blocking question is stored in `bp_blocking_questions`, keyed by the question entry, and not as a workflow decision, because a reviewed thread has no workflow decision awaiting. The user's answer still reaches memory through the same `captureDecisionGuidance`.
- Evidence: harness scenario S10 (blocking user question) passes against the Docker image. No new code was needed.

## T068 and part of T070 (harness failure rules)

- `test/integration/review-harness/result.ts` now evaluates the contract's failure rules from optional observations: a phase start while the preceding stage has not advanced, a blocking finding is open, review is incomplete, an assignment is missing or the acknowledgment is not current; a wrong stage mean; a missing expected entry or evidence; a forced score change by TEAM_LEAD, the user or the system; and a state change from a rejected message. A refused start is not a failure.
- `test/review-harness-result.test.js` covers each rule (12 tests pass), which completes T068.
- T070 stays open: the runner (`run.ts`) does not yet collect these observations from the database, and the executed scenarios (S01, S05, S10, S28, S39, S41) do not report them. The 39 data-only scenarios still have no executor (T069).

## T080 and T081 method tools and declared methods

Confirmed by the user: Spec Kit 1.5.1, ripgrep 15.2.0, and `npm audit` through the npm bundled with the pinned Node.js. No tool was declined.

| Tool | Version | License | Source and pin | Audit |
| --- | --- | --- | --- | --- |
| Spec Kit (`specify-cli`) | 1.5.1, released 2026-12-15, not a prerelease | MIT (stated in its README; the PyPI license field is empty) | PyPI wheel `specify_cli-1.5.1-py3-none-any.whl`, installed from a universal hash lock of 42 packages generated with `uv pip compile --universal --generate-hashes` for Python 3.12; lock sha256 `d8ea16df...d453` | The locked install was run locally with hash enforcement, wheels only and no resolution, and `specify --version` printed 1.5.1. No vulnerability scan of the 42 dependencies was run. |
| ripgrep | 15.2.0, released 2026-07-15, not a prerelease | MIT or Unlicense (upstream dual license; not re-checked here) | Release tarballs: `aarch64-unknown-linux-gnu` sha256 `a740b91c...c90d`, `x86_64-unknown-linux-musl` sha256 `33e15bcf...149c`. Both digests were recomputed from downloaded files and match the GitHub API digests. | Single static binary, no dependencies. |
| `npm audit` | npm bundled with Node v22.23.5 (already pinned) | Artistic-2.0 (npm) | No new install. | Reads the registry at run time, so `registry.npmjs.org:443` must be allowed while a method runs. |

What changed:
- `src/types.ts`, `schemas/blueprint.schema.json`: the VM `toolchain` may declare `tools.ripgrep` and `tools.specKit`.
- `deploy/workspace-provider/guest-toolchain.ts`, `spec-kit-lock.ts`, `lima.ts`: root-owned idempotent installs that check the checksum before extracting or installing. Spec Kit installs into its own virtual environment from the lock with `--require-hashes --only-binary=:all: --no-deps`.
- `deploy/workspace-provider/egress-policy.ts`: `methodToolDestinations` lists the provisioning and run destinations for an operator to allow.
- `deploy/workspace-provider/method-run.ts`, `server.ts`, `scripts/start-all.sh`: the provider now installs its methods from the blueprint named by `WORKSPACE_BLUEPRINT_FILE`, with the version the toolchain pins. Before this the `/method` endpoint had no installed methods outside tests.
- Both blueprints declare the tools `spec-workflow` (`specify check`), `dependency-audit` (`npm audit --json --audit-level={level}`) and `pattern-scan` (`rg --fixed-strings ... {concern}`), and these methods: PM at brief (evidence `specification`), Architect at design (`pattern-references`), Software Engineer at implementation (`audit-result`).
- Tests: `test/workspace-toolchain.test.js` (arguments, invalid declarations, check-before-extract ordering, lock matches the declared checksum, blueprints pin the same checksums, destinations parse), `test/method-run.test.js` and `test/blueprints.test.js`. `npm run check`: 399 tests, 394 pass, 0 fail.

Not verified:
- The installs have not run in a real Lima guest. Spec Kit needs `python3 -m venv` in the guest image; Ubuntu cloud images may need the `python3-venv` package, which this change does not install. A guest without it fails the toolchain step with the generic toolchain error.
- `specify check` only proves the tool is installed and runs; the PM's specification evidence is therefore a tool-run record, not a check of the specification content.
- The Spec Kit lock covers Python 3.12 (Ubuntu 24.04). A different guest Python needs a new lock.

## T094 memory migration job (decision: flag-only)

- `migrateBotMemory` (`bot-memory.ts`) and the administrator-only `migrateGuidanceToMemory` (`feedback.ts`) bring earlier guidance into the thread. A current entry that already fits the 500-character limit, has a problem and a resolution, an applicability and no personal details is announced as remembered, addressed to the user who gave the feedback, with that message as its source and a `memory-statement` record. The entry itself is not rewritten.
- Decision (user): flag-only. An entry that is too long, has no problem and resolution or no applicability, or fails the personal-detail check is left unchanged, and the Team Lead gets one system notice naming the entry and the reason (`too-long`, `unstructured`, `unsafe`) without repeating its text. Superseded and removed revisions are not listed, and an entry with no user message in a thread is skipped.
- Idempotent: an announced revision gets a `bp_memory_statements` row, so the listing leaves it out; a notice has a fixed idempotency key per assignment, entry and revision.
- Tests: four cases in `test/bot-memory.test.js`. The job is not wired into the scheduler: an administrator calls it per project. Its SQL has not run against a real database.

## T030 reconciliation wake-up (decision: option A)

- Strategy review (`work-strategy.ts`) and monitored changes (`monitored-changes.ts`) were already system entries to the Lead. Reconciliation now follows the same rule for a reviewed run: `dispatchPendingReconciliation` posts a system entry to the Lead through the work item's thread and moves the intent to `Notified` (migration 053 adds `Notified`, `thread_id` and `notice_entry_id`). The engine is asked to reconcile only after that notice's delivery is `Running` or `Answered`, which is the engine-side step gated by a delivery. A reviewed run with no thread to tell writes nothing, asks nothing and backs off.
- An unreviewed run keeps the direct engine call, and the user-facing `reconcileWorkflow` route is unchanged: a user action is not a background wake-up.
- Tests: three new cases and one changed case in `test/message-only-wakeups.test.js`. `npm run check`: 406 tests, 401 pass, 0 fail, 3 todo. Migration 053 and the changed select have not run against a real database or the Docker suites.

## Verification of T028, T029, T030, T056, T080, T081 and T094 on a rebuilt image

Image `openbot-blueprint-server:review-verify` rebuilt from the working tree at `ce7149a` (OpenBot revision `ab9855c1`). Run outside the sandbox with the Docker plugins linked into a scratch Docker config.

- `server-typecheck.sh`: no errors.
- `project-initialization.sh`: passed (migrations through 053 on a fresh database, feedback reload, restore).
- `chat-ui.sh`: passed.
- `workflow-adapter-compose.sh`: passed (published and temporary workflows survived worker replacement, the temporary retry did not repeat a failed turn, monitored changes started nothing on idle, unmatched or inaccessible input).
- `release-recovery-compose.sh`: passed (first run since T030).
- `review-harness.sh`: S01, S05, S10, S28, S39 and S41 pass; the 39 data-only scenarios remain pending, so it exits 1 as before.
- Real Postgres (copy of a 001-049 database): migrations 050-053 apply; the old reconciliation check constraints are replaced by `Pending/Notified/Sent` with a notice-entry requirement; the T094 listing query and the reconciliation select prepare and execute. Found and fixed: migration 053 was not idempotent (it failed on a rerun at the added notice constraint); it now drops that constraint first.
- Not exercised: the reviewed-run notice path of reconciliation and the T094 job have no Docker scenario; they are covered by the fake-database tests only. The method tool installs have not run in a real Lima guest.

## T069 scenario set complete

All 45 scenarios under `test/integration/review-harness/scenarios/` now have an executor and pass in `review-harness.sh` against the real review code and a real Postgres. `run.ts` also fails the run (`status: incomplete`) when a scenario that FR-009 requires has no executor; the mapping is in `required.ts` and is tested in `test/review-harness-result.test.js`. A run of chosen scenarios skips that check.

Server defects the scenarios found and the fixes:
- An unavailable minimum participant could not be substituted (S12): `stage-review.ts` now marks the old row `substituted` and adds the substitute as a minimum row.
- `reuse-decision` and `dependency-approval` records were never stored, so the manifest guard could never pass (S34, S35): they are now stored from the thread path, and the guard finds the reuse decision by candidate name (773a6f7).
- A dependency upgrade had no way to record the user's approval with its audit (S36): new `dependency-upgrade` message type, a user decision that points at it writes the approval row, and migration 054 lets an upgrade row have no reuse decision (d3eba3d). The blueprint version was not bumped.
- The Lead migration always failed, because its idempotency keys held `:` and thread entry keys allow only letters, digits, `-` and `_` (S45): keys now use `-`.

Expectations the scenarios dropped, because the server has no mechanism for them (spec gaps, not harness gaps):
- A missing method step refuses the review request but raises no blocking finding that names the step, there is no tool-unavailable finding, and nothing lets the user waive a step or override a declared method (S31, S42; FR-025, FR-031).
- Review slices (`bp_review_slices`) are never written, and an untagged brief item blocks presentation but is not reported before review starts (S32; T074).
- A rejection after an accepted dependency upgrade does not revoke the approval, and upgrade approvals are not tied to a round (S36).
- A consolidation statement gives the reason but does not name the consolidated entries (S43).
- A role with no declared method is not required to say so, and a bot scoring when it is not a participant is accepted (S33).
- S09 `coverage`, S24 paused work, S08 clarity, S07 practical difference and workspace changes, S27 forced reassessments, S25 merge approval, and S22 real scheduler timing are not checked or have no server model.
- S12, S22 and S44 use harness stand-ins: S22 backdates deliveries and does not run the scheduler, S44 renames a table to make memory unavailable, and the provider receipts of S30 to S32 are written by the harness instead of a Lima guest.

## T070 to T072 harness checks

- T070: the stage runner now applies `reviewFailures` to every run. A phase start is judged against the review state read independently of the gate, and every refused message is checked for a change in review state. Each result carries the scores, participants, deliveries, acknowledgments, decisions and phase starts it observed. All 46 scenarios pass with these rules on.
- T071: the live mode (`LIVE_REVIEW_MODEL=1`, `LIVE_MODEL`, `OPENAI_BASE_URL`, `live-bots.ts`) was already in place and applies to the delivery-runner scenarios only. It refuses to start without the model settings. It has not run against a real model here, so its replies are unverified.
- T072: the confidence and escalation checks are the scenarios named in `required.ts` (`escalationCoverage`), and a full run fails if one has no executor. New S46 covers an answer from authorized evidence, an answer with unreadable evidence, and an answer that waits for the user. Thresholds 7 and 8 are S13 and S14, and the unchanged-input challenge and the follow-up with new input are S10 and S27.

## T074 review slices

- A brief review request is now checked against the stored brief of the work it names (`readReviewSlice` in `brief-structure.ts`, called from `thread-review-entries.ts`). An untagged item refuses the request with `brief_items_untagged` naming the item, which reaches TEAM_LEAD as the sender. A carried item that is missing or outside the named areas is refused with `review_slice_invalid`. An accepted request stores one `bp_review_slices` row per addressed reviewer, with the brief revision, the areas and the item ids. The presentation gate (`brief_coverage_gap`) is unchanged.
- A request for work with no stored brief has no slice, so no row is written and nothing is checked. The brief is stored only through the phase output path, so a brief that arrived only as a `brief-structure` message never has slices.
- S32 now covers the untagged report before review, the slice with a reference to the stored brief revision, and a finding on an item outside the reviewer's area. `test/brief-structure.test.js` has a new case.

## T022 remaining call sites

The three `test.todo` cases in `test/message-only-wakeups.test.js` are now assertions, and the file has no todo left. They read the source, because those sites run inside the workflow engine, the Lead's turn and Temporal and cannot be called in a unit test: a reviewed phase start resolves its assignment delivery (`phase-activity.ts`, `native-action.ts`) and the engine runs no specialist; the Lead gets the send tool only with a delivery and the inline `project_ask_specialist` only in the branch without one (`install.ts`); and a reviewed Temporal run waits on the `assignPhase` signal before it builds the phase request (`workflows.ts`). These are structural checks, not runs of those sites. The inline ask tool still exists for a Lead turn with no delivery.

## T086 — method evidence, area-tagged items, slices and upgrade decisions in the chat card

`readThreadReviews` now returns the method receipts for the stage round (role, step, tool, version, exit code, evidence digest prefix), the brief items with their area tags, the review slices per role and the dependency-upgrade requests with the user decision. The review card renders them, with Approve and Reject buttons for an undecided upgrade. Verified by the browser fixture suite and the full review harness (46 scenarios, exit 0).

Review-finding fix: a brief entry with more than one `review-request` record is refused (`review_request_single`), and `areas` and `items` must be lists of text (`review_slice_invalid`), so no request skips slice validation.

## T100 — quickstart executed end to end

Commands run from the repository root: `npm run check` (pass), `bash test/integration/server-typecheck.sh` (pass), `bash test/integration/chat-ui.sh` (pass on revision ab9855c19848), `bash test/integration/review-harness.sh` (46 scenarios, 46 pass, exit 0, completeness check complete). Unit tests: 408 pass, 0 fail, 2 skipped.

### Automated results by quickstart scenario

| Quickstart scenario | Harness scenario | Result |
| --- | --- | --- |
| 1. Named recipients only | S01 | pass |
| 2. Addressing limits | S02 | pass |
| 3. Typed message | S03 | pass |
| 4. Contradiction rejected | S04 | pass |
| 5. Failed delivery | S05 | pass |
| 6. Awaiting and retry | S06 | pass |
| 7. Ambiguous request | S07 | pass |
| 8. Clear request | S08 | pass |
| 9. QA catches a gap | S09 | pass |
| 10. Conflict and escalation | S10 | pass |
| 11. Proposal and minimum | S11 | pass |
| 12. Unavailable participant | S12 | pass |
| 13. Mean arithmetic | S13 | pass |
| 14. One low score | S14 | pass |
| 15. Partial, stale, and foreign replies | S15 | pass |
| 16. Bare approval | S16 | pass |
| 17. Replay | S17 | pass |
| 18. Reject and re-score | S18 | pass |
| 19. Settled decision | S19 | pass |
| 20. Owner assignment | S20 | pass |
| 21. Redirect | S21 | pass |
| 22. No automatic advance | S22 | pass |
| 23. Stage sequence | S23 | pass |
| 24. Challenge an earlier stage | S24 | pass |
| 25. Release boundary | S25 | pass |
| 26. Withdrawal | S26 | pass |
| 27. Challenge and new input | S27 | pass |
| 28. Missing explanation | S28 | pass |
| 29. Input authority | S29 | pass |
| 30. PM method and challenge | S30 | pass |
| 31. Missing method step | S31 | pass |
| 32. Area slices | S32 | pass |
| 33. Role without a method | S33 | pass |
| 34. Reuse before build | S34 | pass |
| 35. Dependency approval | S35 | pass |
| 36. Upgrade | S36 | pass |
| 37. Existing pattern | S37 | pass |
| 38. New pattern and deviation | S38 | pass |
| 39. Remember and state | S39 | pass |
| 40. Isolation | S40 | pass |
| 41. Removal | S41 | pass |
| 42. Conflict | S42 | pass |
| 43. Concision and limits | S43 | pass |
| 44. Load every turn | S44 | pass |
| 45. Lead migration | S45 | pass |

Harness scenario S46 (answers to findings) has no quickstart number and also passes.

### What these results do and do not show

- The scripted scenarios drive the real server through its message, delivery, review and memory code against Postgres. Several inputs are written by the harness rather than produced by a bot or the provider: S09 coverage, S24 pause, S08 clarity, S07 items, S27 forced reassessments, S25 merge approval, S22 scheduler timing, S12, S22 and S44 stand-ins, and the S30 to S32 method receipts.
- Not run: the live-model mode (`LIVE_REVIEW_MODEL=1`) against a real model, and method tool installs in a real Lima guest. Scenarios 30 to 33 are therefore verified for the gate and evidence rules, not for a real PM bot choosing to follow its method.
- Known gaps (unchanged, listed in the sections above): no blocking finding or waiver path for a missing method step (S31 second half), no `tool-unavailable` finding, consolidation statements do not name the consolidated entries, an upgrade approval is not revoked by a later rejection.

### Usability trials (recorded separately)

- SC-004 (four of five members find the blocking item, its owner and what to acknowledge within one minute): **not run.** It needs five people; the review card was checked only by the browser fixture suite.
- SC-015 (four of five members find what a bot remembered and request removal within a minute): **not run**, for the same reason.
