# Simplify Team Workflows validation

## December 12, 2026 rerun

| Check | Result |
| --- | --- |
| Locked dependencies and package suites (T001) | Root `npm run check` passed all 214 tests. `npm --prefix deploy/workflow test` passed all seven tests. |
| Deployed OpenBot build inputs (T002) | Built and typechecked `openbot-blueprint-server:simplify-verification` on revision `ab9855c19848378c90a806426130d86699cc798c`. |
| Same theme on two revisions (SC-010) | The same Chrome fixtures passed at desktop and narrow widths on `ab9855c19848378c90a806426130d86699cc798c` and descendant `9ff961895603b563f21ad691ab4c41c0179cd65d`. The two runs used the same theme assets and product code. The native creation binding recognizes the existing `/bots?new=true` sheet entry. The suite checks project and bot navigation, archive access, history paging, Lead notices, project details, focus, and readiness. |
| Monitored changes and restart (T031) | The disposable workflow adapter fixture passed. Idle, unmatched and inaccessible input started no work. A qualifying change produced one visible request after restart and replay. The fixture substitutes the Lead's model decision. Production delivery now invokes an isolated Lead turn with the same governed request and decision paths. |
| Strategy and release recovery (T037) | The release recovery and workflow adapter Compose fixtures passed. The separate Temporal Compose fixture held a strategy without writing an effect, restarted, then released it exactly once. The uncertain-effect run reconciled without repeating the effect. The strategy suite also checks the sandbox and development routes and newly available verification inputs. |
| Fresh migrations and database restore (T038) | The pinned server typecheck and disposable PostgreSQL suite passed. The suite verified canonical project identity, live notice permissions, feedback recovery, snapshot equality for chat and workflow records, and retention of an unresolved effect after restore. |

The application now uses the server’s `cursor` and message fields for scrollback and exposes authorized Lead notices directly in the chat. The pinned build typechecks the native Lead evaluator and history integration. The browser harness and unit/Compose fixtures verify deterministic behavior. T040 remains open for the timed readiness and navigation checks (SC-001 and SC-006). Conversation-quality evaluation (SC-002) is an optional follow-up. No participant results were collected.

## Live Team Lead provider capture

The installed Team Lead history hook was exercised through OpenBot's native agent resolver in an isolated process inside the authorized test instance. The harness used synthetic history and project authorization records, and inspected the outbound JSON from three real requests to the instance's configured local model endpoint. It printed marker presence only. The continuation used OpenBot's approval snapshot and result path. The retry and continuation used the same original user message with distinct run IDs and an advanced fixture clock.

| Path | Result |
| --- | --- |
| Normal turn | The provider received the current message, recent authorized history, and the exact 24-hour boundary message. It received no older, restricted, undated, or future history. |
| Approval continuation | The provider received the same bounded history and the approved tool result. The origin cutoff stayed fixed. |
| Retry | The provider again received the same bounded history after the fixture clock advanced two hours. The origin cutoff stayed fixed. |

All three requests used explicit input with no provider conversation or previous-response replay. T025 is complete. The remaining participant checks are specified in the [first-use usability session](quickstart.md#first-use-usability-session).

## Sidebar follow-up

The installed-sidebar regression check failed against the earlier app image because the native conversation list was still present. After the fix, the check and the Chrome interaction suite passed on both OpenBot revisions above. Projects and Bots now sit in the scrollable sidebar. Earlier messages are still reachable within the project chat. The root suite passed all 214 tests again.

<details>
<summary>Earlier implementation validation notes</summary>

# Validation Results: Phase 3 (See which workers are ready)

Status: partly verified. The readiness walkthrough in [quickstart.md](quickstart.md) ("Bootstrap and readiness") was **not** run, because Docker, a browser and a live OpenBot stack were unavailable in the implementing environment. The manual run is deferred.

## Verified by unit test (`test/product-readiness.test.js`, run with `npm run check`)

| Area | Result |
| --- | --- |
| Roster completeness (FR-001) | Every configured role yields exactly one worker entry, in blueprint order. Roles without an assignment or report appear as pending with no assignment ID. |
| Four display states (FR-002) | Pending, green (Ready), yellow (Ready with a warning) and red (Blocked) are projected with a distinct label each. |
| Warning precedence (FR-002, FR-009) | A warning colors only a Ready report whose mandatory checks all passed. Blocked, pending, and Ready-with-a-failed-or-missing-check reports stay red or pending. Reports stored before this change (no capabilities or issues) remain green. |
| Restricted evidence (FR-003) | A viewer without access to every artifact still sees each worker's state, but check results, warnings, capabilities and revisions are withheld. |
| Permission-filtered actions (FR-003) | Corrective actions appear only for project managers and never on archived projects. |
| Shared blocker (FR-001, operational gate) | Missing artifacts or an unready workspace are returned as a separate `sharedBlocker`, worker states are unchanged, and an Operational project is still shown as Initializing. The gate in `readiness-gate.ts` is untouched. |
| Startup summary storage (FR-009) | Refresh persists capabilities (only those citing a passed requested check), non-blocking warnings, and environment and artifact revisions for a valid Ready report. Blocked reports store none, and non-warning severities are dropped. |
| Native probe parsing | Optional capabilities and warnings are accepted when well formed and dropped when malformed, without affecting report validity. |

## Needs a Docker or browser run

| Item | Source | Note |
| --- | --- | --- |
| Four states visible in the project UI with rings and non-color cues | Quickstart "Bootstrap and readiness"; `bash test/integration/chat-ui.sh` | `test/integration/chat-ui/harness.tsx` now asserts the four icon labels, collapsed-by-default details, activation by `focus()` plus `click()`, the refresh from pending to Ready, and the shared blocker alert. It was written but not executed. |
| Real keyboard activation (Tab, Enter, Space) and visible focus ring | Manual browser check | The harness cannot send native key events. The control is a native button. |
| Live update while checks run | Manual or harness run | The list refetches every 3 seconds while any worker is pending, for at most 100 updates. |
| One-action details and setup usability target (SC-001: 90% identify states within 15 seconds) | Timed usability session | Not measurable without participants. |
| Migration `033-worker-capabilities.sql` applied to PostgreSQL | `bash test/integration/project-initialization.sh` | The migration is additive with defaults, and has not been applied to a database. |
| Server typecheck of `readiness.ts` and `native-readiness.ts` inside the image | `bash test/integration/server-typecheck.sh` | Not run. |
| Declared interests in worker details (FR-006) | Phase 5 | Not part of this increment. The blueprint has no interest declarations yet. |

# Validation Results: Phase 4 (Menus, project chat and theme), T025 not run

Status: written but not executed. Docker, Chrome and network access were unavailable, so neither the browser fixtures nor the typecheck of the `.tsx` overlay files ran. Only `npm run check` and a syntax-only `tsc` pass over the overlay files were run. T025 stays unchecked.

## Remains to run

1. `bash test/integration/chat-ui.sh` on the deployed revision (the default from `deploy/openbot/upstream.json`). It runs `harness.html` at 1280x900 and 500x900 and `recovery.html`, and prints `OpenBot revision under test` and `Chat UI suite passed on OpenBot revision <sha>`. Record that SHA.
2. `bash test/integration/chat-ui.sh --revision <newer 40-character commit>` (or `OPENBOT_REVISION=<commit>`) on at least one newer compatible revision. Record that SHA. If `verifyThemeBindings()` or an `edit()` match fails, record the binding, adjust only the revision configuration and the `THEME_*` / `nativeCreateBotHref` bindings in `install.ts`, and rerun. Theme assets and product logic stay unchanged.
3. Confirm on both runs: default project list excludes archives; archive view and return; creation cancel and lost-response retry; Bots menu list, `+ Create bot` target (note whether `nativeCreateBotHref` found a literal route or fell back to `/bots` with a warning), direct bot links; one-click Project details with preserved scroll and composer; earlier messages paging; theme tokens follow host changes; visible focus; no horizontal overflow at narrow width.
4. Manual check that the old Bots index no longer lists all bots while the native creation control still works for a creator and is absent for a member without permission, and that a bot created through the native flow appears in the menu without a reload (the menu refetches when a `/bots` route opens).
5. Manual keyboard pass at a narrow viewport for both sidebar menus and the details panel (Tab order, Enter and Space, Escape, focus return).
6. Server image checks that depend on concurrent work: `GET /api/products/:id/history` against the assumed shape in the navigation contract, and the T020 provider-input window once wired.
7. Timed usability observations for SC-002, SC-006 and SC-008 to SC-010.

# Validation Results: Phase 5 (React to declared changes), T031 not run

Status: partly verified. T026 to T030 are implemented and covered by unit tests and a scratch PostgreSQL run. T031 stays unchecked: Docker, Temporal and the pinned server image were unavailable, so `bash test/integration/workflow-adapter-compose.sh` and the quickstart row "Request, event and restart" were not run.

## Verified

| Area | How | Result |
| --- | --- | --- |
| Versioned per-assignment interests (FR-006) | `npm run check`: `test/business-schema.test.js`, `test/business-validation.test.js`, blueprint validation | Every role declares `interests` (`version` plus `items`), with `items: []` as the explicit empty set. File, metric and queue variants are schema-checked. Unsafe paths, unknown source types, duplicate IDs and a non-Lead role watching a source type it cannot read are rejected. Both shipped blueprints (bumped to 1.0.7) declare Team Lead interests and empty sets elsewhere. |
| Match, normalization and dedup (FR-005 to FR-007) | `test/monitored-changes.test.js` | Idle projects, unmatched paths and conditions, steady-state metrics, wrong queue events, internal notices and replies, unreadable or unsupplied sources, archived or initializing projects and outside reporters record no receipt. A repeated, delayed or concurrent delivery of one occurrence merges into one receipt. |
| Authority rechecks (FR-013) | Same file | The declaration query checks project state, the registering principal's read and work access, source readability and the latest set version on every match. A retry with no current authorized interest suspends the receipt. Dismiss, hold and accept require the signed Lead and the receipt's principal. Delegated, memory and deployment turns are refused. |
| Admission before events (FR-008) | Same file | Without a configured delivery nothing is read or changed. Without migration 035 tables nothing is evaluated. The scheduler publishes request notices first and evaluates changes last. `guardProjectDelegation` still refuses direct peer execution. |
| SQL against PostgreSQL | A disposable local PostgreSQL 14 outside the repository: migrations 001 to 036 applied in order on a fresh database, then the compiled product modules run against it | Defaults seeding, the readiness exposure, one receipt for sequential and concurrent redelivery, zero receipts for unmatched, revoked, restricted, archived and unavailable input, lease expiry and re-evaluation, dismiss, hold, an accepted request with its linked receipt and visible notice, a refused second request for the same change, rollback of the plan when the change is not the Lead's, project-level declaration versions and the immutability triggers. Docker-only pieces (Temporal, bun, the real stack) were not involved. |

## Needs a Docker run (T031)

1. `bash test/integration/workflow-adapter-compose.sh` with `OPENBOT_TEST_IMAGE` set. The new section starts `/fixture-monitor-start` in `test/integration/workflow-adapter-fixture.ts` and expects `Monitored changes: ...` and the counts `1|1|1|2|1` (one accepted-change request, one published notice, one accepted receipt, two dismissed or held receipts, one request link). This fixture code was syntax checked only.
2. The fixture runs the whole case in one process: idle interval, unmatched and internal input, an outside reporter, a restricted source, a revoked principal, an archived project, duplicate, delayed and concurrent delivery, a metric crossing and a queue event, an unreadable chat, a scheduler restart (stop, expire the lease, new scheduler), and replay. A real container restart is not exercised because the fixture rebuilds its tables at start.
3. Compare, on the real run, the notice's `published_at` and the work-item, request and notice counts before and after replay, and confirm that no specialist turn on the monitor project started before its notice was published (`fixture_monitor_turns.notice_published`).
4. The Lead is simulated by the fixture (`simulatedLead`): it calls the same signed save path and `decideChange`. A real Team Lead model turn, the evaluation delivery into OpenBot, and the registration of `project_decide_change` plus the `changeId` argument of `project_prepare_workflow` in `deploy/openbot/team-intake/install.ts` are not exercised.
5. `bash test/integration/server-typecheck.sh` for the new product files (they type-check under `tsc --strict` against a scratch copy of the contract files).
6. `test/integration/release-recovery-compose.sh` imports `./lead-fixture.ts` without mounting it, as `workflow-adapter-compose.sh` did before this change. The adapter script now mounts it.


## Phase 6: Adapt the strategy as project access changes (T032 to T037)

### Verified

| Area | How | Result |
| --- | --- | --- |
| Strategy revisions, eligibility, admission, release route, review (T033 to T036) | `npm run check`: `test/work-strategy.test.js` (15 cases), updated `test/workflow-engine.test.js` and `test/workflow-routing.test.js` | Pass. |
| SQL against PostgreSQL | A disposable local PostgreSQL 14 outside the repository: migrations 001 to 037 applied in order, then the compiled product modules driven through a scenario | Sandbox-only strategy, admission, development-target revision, compare-and-set conflict, idempotent retry, revocation hold, restoration needing a Lead revision, metrics grant and revoke, link provenance, immutability triggers, successor blocked by an open effect then linked, history notices under channel authorization. All steps passed. |
| Type check | `tsc --strict` over the touched product files | Only error is pre-existing, in `phase-mcp.ts` (`execute` implicit any). |

### Needs a Docker run (T037, left unchecked)

1. `bash test/integration/workflow-adapter-compose.sh` with `OPENBOT_TEST_IMAGE` set, for the real server image.
2. `POST /fixture-strategy` in the release-recovery fixture (`runStrategyCases`). It is written and syntax-checked only, and is not wired into `release-recovery-compose.sh`, which another worker owns.
3. The `strategy-held-run` and `strategy-effect-run` cases in `test/integration/temporal-fixture.mjs` are inert until `temporal-client.mjs` starts them.
4. `bash test/integration/server-typecheck.sh` for the new product files.
5. Migration 037 on the real server database.
6. The quickstart "Strategy and release" walkthrough with a real Team Lead turn. The tool registration in `install.ts` (`strategy` argument and `project_revise_strategy`) is not done yet.
7. Scheduler review and notice hooks (`dispatchStrategyReview`, `dispatchPendingStrategyNotice`) under real timing and restart.


# Acceptance record: Phase 7 (T038 to T040)

Status: partial. Recorded from `npm run check` and unit/scratch-database evidence only. No Docker suite, browser run, Temporal run, live provider, or usability session was executed in this environment, so T038 stays open and T040 is only recorded here.

## Commands run

| Command | Result |
| --- | --- |
| `npm run check` | Passed: 213 tests, 211 pass, 0 fail, 2 skipped. Blueprint validation green at version 1.0.9 for both shipped blueprints. |
| `npm --prefix deploy/workflow test` | Not clean: 1 of 7 pass. Six fail only for environment reasons: the Temporal test server could not be downloaded from `temporal.download` (network denied) and local `listen` on 127.0.0.1 was refused (EPERM) by the sandbox. These tests are unverified here, not shown failing on logic. Rerun with network and local listening allowed. |
| `bash -n` / `node --check` on edited scripts | `release-recovery-compose.sh` and `temporal-client.mjs` pass the syntax check. They were not executed. |

## OpenBot revisions

- Baseline (deployed pin, `deploy/openbot/upstream.json`): `ab9855c19848378c90a806426130d86699cc798c`.
- Newer candidate revision: none tested. `bash test/integration/chat-ui.sh --revision <sha>` has not been run on either revision, so no "revision under test" SHA exists yet. SC-010 and FR-023 cannot be confirmed.
- Provider paths: none exercised live. All Lead behavior in fixtures is simulated (`simulatedLead` in `test/integration/lead-fixture.ts`).

## Requirements

Status key: U = unit-tested (`npm run check`, some also against a scratch PostgreSQL 14); F = fixture authored but unexecuted; N = not verified.

| ID | Subject | Status | Evidence or gap |
| --- | --- | --- | --- |
| FR-001 | Full worker roster | U | `product-readiness.test.js`, `business-roster.test.js`. |
| FR-002 | Four readiness states with non-color cues | U for state projection; F for the UI | Icons and focus asserted only in the unrun `chat-ui` harness. |
| FR-003 | Identity and status with permitted details | U; F for UI | Restricted-evidence and action filtering are tested. |
| FR-004 | Team Lead as entry point | F | Team Lead tool registration (`install.ts`) and prompt are updated but no real Lead turn ran. |
| FR-005 | Work only from an authorized request or declared interest | U | `lead-requests.test.js`, `monitored-changes.test.js`. |
| FR-006 | Declared interests per worker | U | Schema and validation tests. |
| FR-007 | Qualifying change reaches the Lead | U for matching, receipts and decisions; N for delivery | `deliverChange` (evaluation delivery into OpenBot) and the `ingestSignal` adapters are not wired. |
| FR-008 | Visible request and notice before assignment | U; F for the full path | Notice-before-turn check is in the unrun `workflow-adapter` fixture. |
| FR-009 | Startup summary | U | Capabilities and warnings storage tested. |
| FR-010 | Sandbox route without a development target | U | `work-strategy.test.js`, `workflow-routing.test.js`. |
| FR-011 | Strategy revised for later changes | U; F for Temporal paths | `/fixture-strategy` and `strategy-*` runs are wired now but not executed. |
| FR-012 | Metrics monitoring and load testing | U for routing and grants | Opportunity auto-review is not wired. Real metrics sources not exercised. |
| FR-013 | Authority rechecks | U | Revocation, hold, restoration tested. |
| FR-014 | Project opens into the Lead chat; one-action details | F | `chat-ui` harness. |
| FR-015 | Scrollback of retained history | U for the history endpoint and authorization; F for UI paging | Endpoint shape assumed in the contract. |
| FR-016 | Durable decisions and feedback | U | `feedback-guidance.test.js`, `feedback-context.test.js`. |
| FR-017 | Guidance applied to rules and skills | U | Approval-required and conflict cases tested. |
| FR-018 | Consistent theme | F | Harness only. Theme build diagnostics are not wired. |
| FR-019 | Projects header controls | F | Harness only. |
| FR-020 | Archives excluded by default | U (`product-archive.test.js`); F for the UI | |
| FR-021 | Bots header **+** | F | `nativeCreateBotHref` fallback to `/bots` not observed. |
| FR-022 | Authorized bot list | F | Harness only. |
| FR-023 | Theme maintainable across upgrades | N | Needs the revision-override run on two revisions. |
| SC-001 | 90% identify states in 15 s | N | Needs a timed usability session. |
| SC-002 | First-use request without help | N | Needs a usability session. |
| SC-003 | Zero assignments on idle or unmatched input | U; F | Scratch PostgreSQL scenario passed. `fixture-monitor-start` unrun. |
| SC-004 | Both build scenarios and environment choice | U; F | Routing tested. Strategy acceptance (T037) not run. |
| SC-005 | Change explained before affected action; evidence kept | U; F | T037 not run. |
| SC-006 | Direct chat open and details in 15 s; keyboard | N | Usability session and manual keyboard pass needed. |
| SC-007 | History and memory acceptance, 24 h window | U | Boundary tests. The provider-input window (T020 seam) is unverified upstream. |
| SC-008 | Projects menu acceptance | F | Harness. Timing not measured. |
| SC-009 | Bots menu acceptance | F | Harness. |
| SC-010 | Theme checks on deployed and newer revision | N | Two `chat-ui.sh` runs required. |

## Unwired gaps

- `deliverChange` for monitored changes: receipts and decisions exist, but nothing delivers an evaluation turn to the Team Lead.
- `ingestSignal` adapters: no adapter feeds file, metric or queue signals into the product module.
- Opportunity auto-review: strategy review for new metrics or test-environment opportunities is not triggered automatically.
- T020 seam: the 24-hour raw window and guidance injection into the provider request is unverified against upstream OpenBot.
- Theme build diagnostics: a failed binding is not reported by a build-time check beyond `verifyThemeBindings()` in the unrun suite.
- T025, T031 and T037 were never run. Those runs cover the browser suite, monitored changes and strategy acceptance.
- `strategy-held-run` in `temporal-fixture.mjs` only holds when `/data/strategy-held` exists. Nothing creates that file yet, so the client run covers the release-once and effect-reconcile cases only.

## Needs Docker, a browser or network

1. `bash test/integration/chat-ui.sh` and `... --revision <sha>` (T025, SC-010, FR-023).
2. `bash test/integration/workflow-adapter-compose.sh`, `bash test/integration/release-recovery-compose.sh` (including `/fixture-strategy`), `bash test/integration/temporal-compose.sh` (now starts the strategy runs).
3. `bash test/integration/project-initialization.sh` and `bash test/integration/server-typecheck.sh` with `OPENBOT_TEST_IMAGE` (migrations 033 to 037, additive-before-writers, restored-data survival of history, requests, strategy revisions and effects). This is the T038 review.
4. `npm --prefix deploy/workflow test` with network and local listening.
5. Timed usability sessions for SC-001, SC-002, SC-006, SC-008 to SC-010, and the manual keyboard pass.

</details>
