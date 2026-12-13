---
description: "Implementation tasks for Simplify Team Workflows"
---

# Tasks: Simplify Team Workflows

**Inputs** — [Spec](spec.md), [plan](plan.md), [research](research.md), [data model](data-model.md), [navigation and chat contract](contracts/navigation-and-chat.md), [coordination and strategy contract](contracts/coordination-and-strategy.md), and [validation guide](quickstart.md).

**Format** — `[P]` marks work that can run alongside other ready tasks in different files once its prerequisites are complete. `[USn]` links a task to its user story. Paths are relative to the repository root. New file paths identify the intended implementation location.

## Phase 1 — Setup

- [X] T001 Install the locked root and workflow dependencies and run the baseline checks from `package.json` and `deploy/workflow/package.json` using the commands in `specs/002-simplify-team-workflows/quickstart.md`.
- [X] T002 Confirm the configured OpenBot revision and the disposable app/server build inputs in `deploy/openbot/upstream.json`, `deploy/openbot/server.Dockerfile`, `test/integration/chat-ui.sh`, and `test/integration/server-typecheck.sh`. Record the baseline revision and image in the implementation validation results.

## Phase 2 — Foundational project chat binding

- [X] T003 Add the project-qualified canonical channel binding and verified source links in `deploy/openbot/product/migrations/032-canonical-project-chat.sql`. Preserve legacy rows and work/feedback foreign keys. Enforce one canonical channel per project and prevent a channel from belonging to multiple projects.
- [X] T004 Resolve the canonical Team Lead channel idempotently in `deploy/openbot/product/canonical-chat.ts`, `deploy/openbot/product/projects.ts`, and `deploy/openbot/product/legacy-projects.ts`. Reuse a verified binding or reconcile native creation with a stable key. Keep historical channel membership intact and leave unverified sources on their existing authorized routes.
- [X] T005 Expose the authorized canonical channel for project create, list and channel context in `deploy/openbot/product/store.ts`, `deploy/openbot/product/routes.ts`, `deploy/openbot/product/channel-context.ts`, and `deploy/openbot/product/readiness.ts`. Require current project and channel access before returning channel identifiers. Preserve existing archive restrictions.

**Checkpoint** — A new or existing project resolves to a single Team Lead channel under concurrent requests. Existing source records and access rules survive migration.

## Phase 3 — User Story 1: See which workers are ready (P1)

**Goal** — Show the configured roster and current readiness without changing the project’s operational gate.

**Independent test** — Exercise pending, Ready, Ready with a warning, and blocked workers. Open details by click and keyboard, and verify that a shared workspace blocker still holds operational work.

- [X] T006 [P] [US1] Add fixture cases for roster completeness, warning precedence, restricted evidence, and shared blockers in `test/product-readiness.test.js` and accessible worker status activation in `test/integration/chat-ui/harness.tsx`.
- [X] T007 [P] [US1] Extend startup reports with checked provider/action capabilities, environment and artifact revisions, and non-blocking issues in `src/readiness.ts`, `deploy/openbot/product/native-readiness.ts`, and `deploy/openbot/product/migrations/033-worker-capabilities.sql`. Keep existing Ready, Blocked, and workspace gates valid for old and new reports. (FR-001, FR-009)
- [X] T008 [US1] Project current pending, green, yellow, and red display states, authorized check details, and the separate shared blocker in `deploy/openbot/product/readiness.ts`. Base warning status on a valid Ready report and prioritize blockers. (FR-001–003, FR-006)
- [X] T009 [US1] Build the worker icon list in `deploy/openbot/team-intake/worker-readiness.tsx` and mount it in `deploy/openbot/team-intake/business-projects.tsx` through `deploy/openbot/server.Dockerfile`. Refresh while checks are pending, give rings non-color cues and accessible labels, and make details collapsed by default with pointer and keyboard activation. Keep sources and corrective actions permission-filtered. (FR-001–003)
- [X] T010 [US1] Run the readiness walkthrough in `specs/002-simplify-team-workflows/quickstart.md` and the roster coverage in `test/product-readiness.test.js`. Record the four states, one-action details, setup usability target, and shared blocker result. (SC-001)

## Phase 4 — User Story 2: Open a project and continue with its Team Lead (P1)

**Goal** — Deliver menu-first Projects and Bots, one persistent Team Lead chat, authorized scrollback, durable guidance, visible user-requested assignments, and an upgradeable theme.

**Independent test** — Create a project and a bot from their headers, open each directly, review an archived project, and use project details and historical chat. Ask the Lead for an assignment and verify its visible request and recall of relevant old guidance. Repeat the theme run on the deployed and newer compatible OpenBot revisions.

### Acceptance coverage

- [X] T011 [P] [US2] Extend `test/integration/chat-ui/harness.tsx` and `test/integration/chat-ui/recovery.tsx` with Projects creation and archive navigation, Bots creation and direct links, on-demand details, restored chat position, and interactive theming at desktop and narrow widths.
- [X] T012 [P] [US2] Extend `test/integration/project-initialization.ts`, `test/integration/live-workflow-turn.ts`, and `test/integration/feedback-restart.ts` with authorized and restricted legacy history, the exact 24-hour boundary at final provider input, retry/continuation, durable guidance revisions, and visible user-requested assignments from both chat and internal workflow delivery, including failure or recovery of notice publication.

### Implementation

- [X] T013 [P] [US2] Implement blueprint-owned tokens and scoped styles in `deploy/openbot/team-intake/project-theme.css`. Base selectors on owned project markup and define shared typography, spacing, status, focus, and narrow layout styles. (FR-018, FR-023)
- [X] T014 [P] [US2] Make `test/integration/chat-ui.sh` accept an explicit candidate OpenBot revision, default to `deploy/openbot/upstream.json`, and report the exact revision exercised. Keep one fixture suite for both builds. (FR-023)
- [X] T015 [P] [US2] Implement authorization-aware cursor history in `deploy/openbot/product/project-history.ts` and `deploy/openbot/product/routes.ts`. Merge verified origins by timestamp and source/message identity. Preserve authorship and readable legacy history, apply source ACLs at each read, and skip unauthorized quote or reference payloads. (FR-014–015)
- [X] T016 [US2] Wire the Projects header, create dialog and archive-only selection in `deploy/openbot/team-intake/project-navigation.tsx`, `deploy/openbot/team-intake/install.ts`, and `deploy/openbot/team-intake/projects-route.tsx`. Reuse idempotent project creation and canonical chat links. Keep empty/loading/error states, cancellation and lost-response recovery, and server-enforced read-only archived access. (FR-014, FR-019–020)
- [X] T017 [US2] Wire permission-gated **+ Create bot**, native creation, bot query refresh, and direct bot links in `deploy/openbot/team-intake/install.ts`. Replace the all-bots roster landing with menu access while preserving native creation deep links and individual bot routes. Provide accessible names, focus, and hints on both menus. (FR-021–022)
- [X] T018 [US2] Integrate canonical scrollback, the chat composer and one-action project details in `deploy/openbot/team-intake/install.ts`, `deploy/openbot/team-intake/project-chat-work.tsx`, and `deploy/openbot/team-intake/business-projects.tsx`. Preserve scroll/composer state, surface setup and readiness, and put authorized work records and evidence behind on-demand detail controls. (FR-004, FR-014–015)
- [X] T019 [US2] Mount the theme from `deploy/openbot/team-intake/project-theme.css` through `deploy/openbot/server.Dockerfile` and isolate OpenBot-specific theme bindings in `deploy/openbot/team-intake/install.ts`. Document required mount points and token mappings in `specs/002-simplify-team-workflows/contracts/navigation-and-chat.md`. Fail required missing bindings with a targeted diagnostic. (FR-018, FR-023)
- [X] T020 [US2] Apply the raw history window at final Team Lead provider input in `deploy/openbot/product/native-context.ts` and `deploy/openbot/team-intake/install.ts`. Bind the inclusive cutoff to the originating turn time, authorize every raw item and resolve its timestamp from authoritative native metadata or a server-owned message-time index, block implicit provider replay, and reuse the cutoff for retries and continuations. Keep transcript reads independent. (FR-015) *(Wired into the per-run `handoffForActor` wrapper and built and typechecked with the deployed OpenBot revision. Final live provider payload capture is tracked in T025.)*
- [X] T021 [US2] Extend compact decision and feedback persistence in `deploy/openbot/product/feedback.ts`, `deploy/openbot/product/workflow-decision.ts`, `deploy/openbot/product/native-feedback-tool.ts`, and `deploy/openbot/product/migrations/034-guidance-proposals.sql`. Verify source and authority, deduplicate equivalent entries, supersede authorized corrections, and retain current guidance during unresolved conflicts. Apply authorized project rule/skill updates with revision checks and stage proposals for approval where required. (FR-016–017)
- [X] T022 [US2] Select current, relevant, scoped guidance under the model budget in `src/feedback-context.ts` and `deploy/openbot/product/native-project-tool.ts`. Preserve original-source visibility and use the same eligibility for automatic and explicit retrieval. Keep authorized work records available separately from raw history. (FR-015–017)
- [X] T023 [US2] Persist signed Team Lead requests and idempotent chat notice receipts in `deploy/openbot/product/migrations/035-lead-requests.sql`, `deploy/openbot/product/native-workflow-tool.ts`, `deploy/openbot/product/workflow-routing.ts`, and `deploy/openbot/product/chat-events.ts`. Capture assignee, outcome, reason and initiating user request, and hold dispatch until the authorized canonical chat projection is durable. Status replies do not require a work request. (FR-004–005, FR-008, FR-013)
- [X] T024 [US2] Enforce the visible request before initial and continuing execution in `deploy/openbot/product/workflow-engine.ts`, `deploy/openbot/product/phase-activity.ts`, `deploy/openbot/product/phase-transition.ts`, and `deploy/openbot/product/phase-retry.ts`. Recheck authority and readiness, preserve retry/effect identity, reconcile already-running work, and admit no new attempt without a verified Lead request. (FR-005, FR-008, FR-013)
- [X] T025 [US2] Run menu, chat, context and guidance acceptance from `specs/002-simplify-team-workflows/quickstart.md`. Use `test/integration/chat-ui.sh` on both the deployed revision and at least one newer compatible revision. Record both exact revisions and compatibility changes. Require the same menu, chat, details, readiness, focus and narrow-layout checks with unchanged visual definitions, workflows, permissions and stored data. Limit theme compatibility edits to the revision configuration and documented bindings. (SC-002, SC-006–010) *Both browser revisions passed. Live provider capture passed for the original turn, approval continuation, and retry.*

## Phase 5 — User Story 3: React to declared changes (P2)

**Goal** — Route permitted matching changes to the Team Lead and admit only distinct, visible, authorized assignments.

**Independent test** — Compare idle time, unmatched and inaccessible signals, and matching file, metric and queue events. Redeliver a qualifying signal, revoke source access, and restart while notice publication is pending.

- [X] T026 [P] [US3] Extend the disposable PostgreSQL/Temporal fixtures in `test/integration/workflow-adapter-fixture.ts` and `test/integration/workflow-adapter-compose.sh` with file, metric and queue observations, duplicate and delayed events, dismiss and hold outcomes, visibility failure, revocation, idle behavior, and replay after restart.
- [X] T027 [P] [US3] Define versioned per-assignment interests with source, scope, condition and explicit empty sets in `src/types.ts`, `src/business.ts`, `schemas/blueprint.schema.json`, `blueprints/software-development/blueprint.json`, and `blueprints/software-development-custom-bot/blueprint.json`. Include Team Lead declarations and validate defaults and project-level changes. (FR-006)
- [X] T028 [US3] Add project declarations, qualifying receipts and evaluation state in `deploy/openbot/product/migrations/036-monitored-changes.sql` and `deploy/openbot/product/monitored-changes.ts`. Bind each declaration to its authorized registering principal, deduplicate on project/source/occurrence, and recheck current authority after changes and on retries. Expose permitted declarations and access issues through `deploy/openbot/product/readiness.ts`. (FR-006–007, FR-009)
- [X] T029 [US3] Normalize authorized file revisions, metric threshold transitions, and non-consuming queue observations in `deploy/openbot/product/monitor-sources.ts`. Filter unmatched, inaccessible and archived input before evaluation. Preserve stable occurrence keys and exclude internal chat notices from default matching. (FR-005–007)
- [X] T030 [US3] Process receipts through `deploy/openbot/product/dispatch-scheduler.ts` and the signed Lead path in `deploy/openbot/product/native-workflow-tool.ts` and `deploy/openbot/product/workflow-routing.ts`. Persist dismiss, hold or validated request decisions. Reuse canonical notice and admission checks, require a current project principal, and keep `deploy/openbot/product/delegation-guard.ts` blocking direct peer execution. Enable event evaluation only after request admission is in place. (FR-005, FR-007–008, FR-013)
- [X] T031 [US3] Run the monitored-change fixture and restart cases in `test/integration/workflow-adapter-compose.sh` and `specs/002-simplify-team-workflows/quickstart.md`. Verify zero assignments from idle, unmatched, inaccessible and archived input, and compare visible notice timing and assignment counts after replay. (SC-003)

## Phase 6 — User Story 4: Adapt the strategy as project access changes (P2)

**Goal** — Select eligible work from verified capabilities and revise only affected work while preserving evidence and release safeguards.

**Independent test** — Compare sandbox and development-target routes, grant and withdraw metrics access during verification, and verify the Lead’s revised choices and preserved evidence in the same work item.

- [X] T032 [P] [US4] Add the sandbox versus eligible development target cases, metrics access changes, exact candidate/target approval, and uncertain-effect recovery to `test/integration/temporal-fixture.mjs` and `test/integration/release-recovery-fixture.ts` using disposable targets.
- [X] T033 [P] [US4] Add append-only strategy revisions and project-qualified links to requests, attempts and evidence in `deploy/openbot/product/migrations/037-work-strategy.sql` and `deploy/openbot/product/work-strategy.ts`. Use compare-and-set publication, preserve immutable plan identities, and keep completed evidence addressable under its original revision. (FR-009, FR-011, FR-013)
- [X] T034 [US4] Validate proposed assignees and environments against current checked summaries, artifacts, readiness, grants and existing decisions in `deploy/openbot/product/work-strategy.ts`, `deploy/openbot/product/native-workflow-tool.ts`, and `deploy/openbot/product/release-preflight.ts`. Record the Lead's rationale and blockers, resolve sandbox Engineering/QA and eligible Release Engineering paths, and retain exact candidate/target approval. (FR-009–010, FR-013)
- [X] T035 [US4] Apply strategy reevaluation for relevant changes to access, provider capabilities, artifacts, and confirmed user inputs in `deploy/openbot/product/work-strategy.ts`, `deploy/openbot/product/workflow-routing.ts`, and `deploy/openbot/product/chat-events.ts`. Explain material revisions in the same chat before affected actions proceed, hold invalid actions, and use a legal transition or linked successor run for remaining work. (FR-011–013)
- [X] T036 [US4] Admit only current eligible strategy requests in `deploy/openbot/product/workflow-engine.ts`, `deploy/openbot/product/phase-activity.ts`, and `deploy/openbot/product/workflow-reconcile.ts`. Preserve approved independent work and prior evidence, and reconcile uncertain effects before a successor can repeat them. Route applicable metrics monitoring and test workloads through validated phases in `blueprints/software-development/workflows.json`, `blueprints/software-development-custom-bot/workflows.json`, and `deploy/openbot/product/phase-mcp.ts`. Require authorized metrics, an eligible test environment, and applicable limits. (FR-011–013)
- [X] T037 [US4] Run the strategy acceptance cases in `specs/002-simplify-team-workflows/quickstart.md`, `test/integration/workflow-adapter-compose.sh`, and `test/integration/release-recovery-compose.sh`. Verify both environment paths, visible revised strategy, access revocation handling, evidence provenance, and effect recovery. (SC-004–005)

## Phase 7 — Polish and cross-cutting validation

- [X] T038 Review fresh install, upgrade, and restored-data paths using `test/integration/project-initialization.sh`, `test/integration/workflow-adapter-compose.sh`, and `test/integration/server-typecheck.sh`. Verify additive migrations before writers and that canonical history, requests, strategy revisions and existing effects survive restore.
- [X] T039 Update the operator walkthrough in `docs/docker-compose.md` with Projects and Bots navigation, project setup, readiness, and the revision-override invocation for the theme compatibility suite in `test/integration/chat-ui.sh`.
- [ ] T040 Run `npm run check`, the workflow tests from `deploy/workflow/package.json`, and the cross-story checks in `specs/002-simplify-team-workflows/quickstart.md`. Record acceptance results against FR-001–023 and SC-001, SC-003–010, including the two exact OpenBot revisions, tested provider paths, and any remaining gaps. *Automated suites and live provider capture passed. Timed readiness and navigation checks remain open. Conversation quality (SC-002) is an optional follow-up.*

## Dependencies and execution order

```text
Setup (T001–T002) → Foundation (T003–T005)
Foundation → US1 readiness (T006–T010)
Foundation → US2 chat/navigation build (T011–T024)
US1 readiness + US2 chat/navigation build → US2 theme and chat acceptance (T025)
US2 request admission (T023–T024) → US3 event activation (T030) → US3 acceptance (T031)
US1 verified capabilities (T007–T008) + US2 request admission + US3 event path → US4 strategy integration (T034–T037)
All four acceptance checkpoints → Cross-cutting validation (T038–T040)
```

Define the acceptance cases before the implementation slices they cover, and keep fixture code and implementation in separate files. Apply migrations in numeric order and before corresponding writes. T017–T020 edit the same overlay and run serially after T016. T028 extends the readiness projection after T008. T030 and T035 extend the same workflow routing and run serially. T036 builds on T024. The task order permits direct sequential execution.

### Parallel examples

| Story | Example once prerequisites are ready |
| --- | --- |
| US1 | T006 fixture coverage and T007 report model can proceed together. |
| US2 | T011 browser fixtures and T012 server fixtures use separate files. After fixture setup, T013 styles, T014 revision selection, and T015 history implementation can proceed concurrently. |
| US3 | T026 fixture work and T027 declarations/schema can proceed together. Finish the shared Lead dispatch gate before activating T030. |
| US4 | T032 strategy fixtures and T033 strategy persistence can proceed together after their shared base is available. Wait for the event path and dispatch gate before wiring strategy revisions into execution. |

## Implementation strategy

**MVP** — Complete setup, foundation, and US1 for the first independently usable readiness increment. Deliver US2 next for the first complete menu and Team Lead chat experience, including the OpenBot upgrade check. Add event-driven assignments with US3, then capability-based strategy changes with US4. The events rollout waits for the visible request gate, and the shared validation phase closes the rollout against the full spec.
