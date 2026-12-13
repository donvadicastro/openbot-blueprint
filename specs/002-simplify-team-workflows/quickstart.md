# Quickstart: Validate Simplify Team Workflows

Run these checks after implementing the plan. The existing harnesses establish the platform baseline. Extend their fixtures with the cases below to verify this increment.

## Prerequisites

- Use Node.js 22+, npm, Docker with Compose and Buildx, and Chrome or Chromium. Set `CHROME_BIN` for the browser harness when needed.
- Configure a disposable OpenBot installation using the [Compose guide](../../docs/docker-compose.md). Use the pinned OpenBot source and the repository's SWE example project. Provide the configured test provider and workspace only for runs that need them.
- For authorization cases, use at least two project members with distinct project/channel access, a user without access, and an eligible creator. Use disposable source, metric, queue, workspace, and release fixtures.

## Build and run

From the repository root:

```sh
npm ci
npm run check
npm --prefix deploy/workflow ci
npm --prefix deploy/workflow test
bash test/integration/chat-ui.sh
```

The chat harness builds the app via Docker and runs against local fixture data. Extend its revision input so the same harness can build the configured deployment revision by default and accept a newer OpenBot revision for upgrade validation. For product/server and recovery checks, build the pinned server image from the configured [Compose stack](../../docs/docker-compose.md), then set `OPENBOT_TEST_IMAGE` to that image tag:

```sh
bash test/integration/server-typecheck.sh
bash test/integration/project-initialization.sh
bash test/integration/workflow-adapter-compose.sh
bash test/integration/release-recovery-compose.sh
```

For manual browser checks, start the configured disposable stack with `docker compose up --build -d` and use its configured app port. For provider-context assertions, capture the final request body at the fixture provider, including continuation and retry paths.

## Feature acceptance runs

| Run | Setup and steps | Expected result |
| --- | --- | --- |
| Project menus and navigation | Seed non-archived, archived, and unauthorized projects. Open Projects, toggle archives twice, open an archived project, and create a new project from the header. Cancel one create attempt and simulate a lost response to a submitted attempt. | Default list excludes archives. Archive view lists only authorized archived projects, whose chat and details permit historical review. One creation attempt creates at most one project, successful creation opens its chat, and setup continues there. **Project details** opens in one activation and preserves chat position on return. |
| Bots menu | Using a creator and a member without creation access, exercise the header actions, open a bot directly, create a bot through the native flow, and check the old Bots index. Repeat with keyboard at a narrow viewport. | Creation is available to the creator via **+**. The authorized list refreshes after success. Existing bots open directly from the menu. The former index does not display an all-bots list. Both sidebar menus have accessible hints and visible focus. |
| Bootstrap and readiness | Boot a project with pending, blocked, Ready-with-warning, and Ready workers. Change results and exercise a shared workspace blocker. Open every worker's detail using keyboard. | Every configured worker appears once. Rings and non-color cues distinguish all four states. Details are initially collapsed, show permitted explanations, and update while checks are running. A shared blocker still holds operational work. |
| Scrollback and bounded context | Seed an authorized and a restricted legacy origin, and set raw messages just inside, on, and outside the 24-hour boundary. Confirm one old decision, correct another, and create unrelated feedback. Restart, scroll across page boundaries, and send a Lead message with a captured provider request. Repeat across continuation and retry. | Authorized old text remains visible in scrollback with original author/time. No duplicate or unauthorized text appears. Raw input includes only authorized messages within the window, including the boundary. Current applicable old guidance is reused. Superseded, unrelated, and restricted guidance stays out of context. Original source access changes take effect on later reads. |
| Guidance authority | Confirm an actionable decision, submit equivalent feedback twice, then issue an authorized explicit correction. Propose a skill or rule update that requires approval and submit ambiguous competing feedback. | Current guidance is compact and traceable. Duplicate submissions do not create competing active entries. The correction supersedes the appropriate revision. An approval-required proposal and an unresolved conflict leave current guidance in effect until resolved. |
| Request, event and restart | Ask a status question, submit an authorized explicit request, and observe an idle interval. Send matching file, metric and queue fixture signals plus unmatched and unauthorized signals. Redeliver a matching event concurrently. Test dismiss and hold. Fail chat notice publication before dispatch and restart during recovery. | Passive and nonqualifying cases start zero assignments. A warranted event starts only the Lead-requested distinct work. No worker starts before a durable visible notice, including continued phases. A publication retry or scheduler restart does not produce duplicate assignments, notices, or external effects. |
| Strategy and release | Request build-and-verify in sandbox-only and development-target fixtures. Request deployment in the eligible development case. During verification change metrics access, then revoke access to an affected action before dispatch. Exercise an uncertain effect and restart. | The sandbox case produces Engineering and QA evidence. The development deployment is handled by Release Engineering only after the exact candidate/target approval. The Lead explains a revised monitoring or authorized load-testing strategy when applicable. Revised work stays on the same work item, older evidence remains traceable, affected actions are held or rerouted, and uncertain effects follow reconciliation. |

## OpenBot upgrade check

1. Run the browser harness on the deployed revision. Record the exact OpenBot revision and results.
2. Run the same harness with a newer compatible revision using the revision input added during implementation. If an upstream mount point or token binding moved, adjust the documented overlay integration and rerun. Keep the theme assets and product logic from the baseline build.
3. Compare theme rendering and keyboard behavior for Projects, Bots, Team Lead chat, project details, and readiness on desktop and narrow widths. Verify create, archive navigation, detail opening, worker status, and visible focus. Record any compatibility edits and confirm they are limited to revision configuration and theme integration points.

Use the [navigation and chat contract](contracts/navigation-and-chat.md) and [coordination and strategy contract](contracts/coordination-and-strategy.md) for decision and failure cases. Measure first-use readiness and navigation against SC-001 and SC-006. Check SC-003–005 and SC-007–010 from repeatable fixture evidence and pointer/keyboard runs. Record tested provider paths and any gaps in the acceptance run. Treat the conversation-quality evaluation in SC-002 as an optional follow-up.

## First-use usability session

Use a disposable setup project with one worker in each readiness state and a separate Operational project with an available sandbox. Reset to the starting view before each scenario. Give participants the prompts below without coaching. Record one row per participant using an anonymous ID. Ten participants is a practical sample for the 90% targets.

| Criterion | Prompt | Record |
| --- | --- | --- |
| SC-001 | From the Team readiness view, tell me who is ready, who has a warning, who is blocked, and who is still initializing. Open the blocked worker's details. | Seconds until all four are identified correctly. Number of activations to open worker details. Pass if the four are correct within 15 seconds and details open in one activation. |
| SC-006 | From Projects, open the named project's Team Lead chat and find Project details. | Correct project, direct navigation, and seconds to locate details. Pass if all three conditions are met within 15 seconds. Check the same flow with keyboard navigation at desktop and narrow widths. |
| SC-002 (optional follow-up) | Ask the Team Lead to build and verify a small change in the test project. Tell me who is doing the work and why. | Whether the participant asked in chat without help selecting a workflow, and whether they identified the assignee and reason from the Lead notice. Pass only if both are correct. |

Record the pass count and participant count for each criterion separately. If using ten participants, each criterion needs at least nine passes.
