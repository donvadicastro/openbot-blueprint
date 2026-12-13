# Implementation Plan: Simplify Team Workflows

**Branch** — `main` (current checkout). Spec Kit feature key `002-simplify-team-workflows`

**Date** — 2026-12-12

**Spec** — [Simplify Team Workflows](spec.md)

## Summary

Make the project sidebar the direct entry to a persistent Team Lead chat. Put project configuration, team readiness, and detailed work records one action away. Add on-demand creation to the Projects and Bots headers, an archive-only Projects view, and direct navigation from the Bots menu to individual bots. Refresh these project surfaces with a shared project theme. Keep theme assets and styling owned by the blueprint project, with documented bindings to the OpenBot app at a small integration boundary.

Preserve full authorized scrollback and limit automatically supplied raw Team Lead history to a rolling 24 hours. Capture confirmed decisions and actionable feedback as short, scoped guidance. Reuse existing product authorization, workspace provisioning, workflow validation, approvals, and execution recovery. Require durable Team Lead requests before operational dispatch and make those requests visible in the project chat. Route qualifying monitored changes to the Lead for a decision. Record strategy revisions as verified provider, artifact, or access information changes.

## Technical Context

| Area | Plan |
| --- | --- |
| Language and runtime | Repository TypeScript and Node.js 22+. The pinned OpenBot app and server build through Bun in the existing Docker build. |
| UI | React overlay on the configured OpenBot revision. Keep theme tokens and scoped styles in the overlay. Reuse verified native UI primitives through documented integration points. Keep upstream-specific imports, mount points, and token mappings at the boundary. |
| Server | Existing product module and native OpenBot channel/agent integrations, PostgreSQL product tables, and the existing Temporal workflow worker and product dispatch scheduler. |
| Workspace and providers | Existing project workspace and artifact/provider checks supply verified capability evidence. Phase-specific grants and release controls remain authoritative. |
| Testing | Root `npm run check`, pinned server typecheck, headless chat UI harness, and disposable PostgreSQL/Temporal integration and recovery fixtures. |
| Platform and scope | Existing Compose deployment and browser app at desktop and narrow widths. Existing projects, archived projects, and multiple simultaneous project histories are supported. |
| Performance | Use cursor pagination for chat, indexed event/dispatch lookups, and bounded prompt retrieval. Use the usability and correctness thresholds in SC-001–009 as acceptance targets. |

## Constitution Check

**Before design** — `.specify/memory/constitution.md` is an unfilled template. It supplies no ratified project-specific gates. Use the active spec and the baseline platform’s current product, workflow, workspace, and approval contracts as design constraints.

**After design** — The plan keeps the project and assignment authorization boundaries, verified readiness, workflow validation, and exact release approval checks. Archived access is read-only for operational work. Legacy scrollback rechecks original visibility. Event receipt, chat publication, retries, and strategy revisions preserve traceability and existing effect reconciliation. Theme validation uses the same checks on the current and a newer compatible OpenBot revision. No constitution exceptions are required.

## Project Structure

### Documentation

```text
specs/002-simplify-team-workflows/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── contracts/
│   ├── navigation-and-chat.md
│   └── coordination-and-strategy.md
├── quickstart.md
└── checklists/requirements.md
```

### Source Code

```text
src/                                 Blueprint schemas, readiness and bounded feedback context
schemas/blueprint.schema.json         Blueprint validation
blueprints/software-development*/    Worker declarations, Lead prompts and eligible workflow phases
deploy/openbot/team-intake/           Pinned-app installation overlay, menus, chat and project details
deploy/openbot/product/               Project APIs, native context, feedback, readiness and dispatch
deploy/openbot/product/migrations/    Additive product database changes
deploy/openbot/server.Dockerfile      Overlay build and installation
deploy/workflow/                     Existing Temporal activities, gateway and recovery
test/                                Product tests and pinned UI/Compose integration fixtures
```

**Structure decision** — Implement in the existing deployment overlay and product module. Keep workflow state and side effects in the current runtime and use PostgreSQL for project chat bindings, event receipts, request visibility, and versioned strategy records. [Phase 0 decisions](research.md) document the repository anchors.

## Phase 0 — Research

Resolve the pinned navigation and history integration, authority and delivery semantics for monitored requests, memory capture, readiness display, and strategy selection. Record decisions and evaluated alternatives in [research.md](research.md).

## Phase 1 — Design and Contracts

Use the [data model](data-model.md), [navigation and chat contract](contracts/navigation-and-chat.md), and [coordination and strategy contract](contracts/coordination-and-strategy.md). The [quickstart](quickstart.md) defines the implementation acceptance runs.

### Implementation sequence for task generation

| Order | Slice and entry points | Coverage |
| --- | --- | --- |
| 1 | Add reversible, additive project chat bindings and authenticated history projection. Reuse canonical bindings when present. Keep existing source conversations and work-item links during roll-forward. | FR-004, FR-013–015 |
| 2 | Update the app sidebar, project route and chat header. Deliver the Projects create and archive controls, direct Bot creation and bot links, legacy URL handling, and the shared theme. Isolate upstream theme mappings and mount points. Make the browser harness accept a candidate revision and verify the same theme on both revisions. Move detailed work views behind voluntary disclosure. | FR-004, FR-014–015, FR-018–023, SC-002, SC-006, SC-008–010 |
| 3 | Expose checked startup capability summaries and project-level blockers. Render live worker status rings and per-worker details without changing the Operational gate. | FR-001–003, FR-006, FR-009, SC-001 |
| 4 | Apply the raw-history cutoff at final Lead prompt assembly. Extend native feedback and decision capture, permission-checked retrieval, and rule/skill proposals. Validate both transcript and model context independently. | FR-015–017, SC-007 |
| 5 | Add declared-interest evaluation and durable change receipts. Integrate canonical-chat assignment publication with the dispatch and native delegation gates before enabling monitored assignments. Validate duplicate delivery and replay. | FR-005–008, FR-013, SC-003 |
| 6 | Record validated strategy revisions, gate affected queued assignments on the current eligible strategy, and exercise the sandbox, development deployment, and metrics paths through the current workflow runtime. | FR-009–013, SC-004–005 |

Apply authorization and recovery tests alongside each slice. Deploy additive migrations before new writers, resolve existing chat bindings idempotently, and enable qualifying event processing only after the dispatch visibility gate operates. Verify restored databases and repeated starts with disposable fixtures. Old chat links and historical rows remain available under their original access rules throughout rollout.
