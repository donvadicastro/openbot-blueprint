# Implementation Plan — Coordinated TEAM_LEAD Threads

**Branch** `codex/simplify-team-workflows` | **Feature directory** `003-coordinate-team-lead-threads` | **Date** December 13, 2026 | **Spec** [Coordinated TEAM_LEAD Threads](spec.md)

## Summary

Keep the canonical Team Lead conversation and organize requests by root message. Scope the Lead's context, specialist exchanges, work status, and decisions to that root. Use the existing workflow engine for governed work that needs isolated drafts or formal approvals. Enforce coordination at the shared Git ref and deployment target, with explicit dependencies, durable waits, current-state validation, and recovery by operation ID.

## Revised team communication

Use the originating thread as the place where ordinary work advances. Give the Team Lead a thread-scoped way to address an assigned project bot and record the task as a visible message. Record the specialist's reply with its own author and timestamp, then use the reply as input to the Lead's next decision. The Lead can ask for clarification, choose a different specialist or method, or report the outcome. Give each specialist access to the tools and resources authorized for the request. QA can use an authorized browser to exercise an available test target when that is the appropriate way to verify a feature.

Keep request isolation and route changes to shared Git and deployment targets through the coordinator's existing checks. For each new actionable message, start from the matching published workflow. The Lead can follow its steps as long as they fit, and revise the sequence or method when the thread supplies new information. Verify this revision with a manual browser scenario in which QA's observed result changes the Lead's next message.

## Technical Context

| Area | Approach |
| --- | --- |
| Language and runtime | TypeScript on Node.js 22 or newer for the blueprint and workspace provider. Use the pinned OpenBot server and React app overlay. |
| Dependencies | Existing OpenBot authorization, PostgreSQL product migrations, Temporal workflows, Lima workspace provider, Git, and private staging adapter. |
| Storage | Product records and resumable holds in PostgreSQL. Keep phase orchestration in Temporal and authoritative effect receipts at the destination. |
| Testing | Node test runner, product database and Compose integration fixtures, pinned server typecheck, browser overlay harness, disposable Git and staging trials. |
| Target platform | Existing OpenBot Compose stack and supported Lima provider hosts. |
| Performance goals | Three eligible requests advance concurrently in the acceptance fixture. A thread wait consumes no execution slot after the wait is recorded. |
| Constraints | Keep native channel authority, signed Lead admission, readiness, exact release approval, and permissions. Pin an immutable candidate and current shared state at each effect. |
| Scope | Canonical TEAM_LEAD chat, the local provider-managed Git integration path, and the configured private staging adapter. Other adapters need the same state and recovery guarantees before they can apply coordinated effects. |

## Constitution Check

| Gate | Before research | After design |
| --- | --- | --- |
| Ratified project principles | Constitution is the unfilled Spec Kit template. | No ratified gates or exceptions apply. |
| Existing platform contract | Preserve authorization, readiness, immutable evidence, approved release and reconciliation behavior. | Design carries forward these checks and adds thread provenance plus resource-specific guards at mutation boundaries. |
| Verification | Cover the three feature stories and their recovery and permission cases. | Contracts and quickstart map FR-001 through FR-010 and SC-001 through SC-005 to validation scenarios. |

## Project Structure

### Documentation

```text
specs/003-coordinate-team-lead-threads/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    ├── team-lead-threads.md
    └── shared-operations.md
```

### Source Code

```text
deploy/openbot/
├── team-intake/              # Native overlay installation and project chat UI
├── product/                  # Chat context, admission, work views, decisions, effect guards
│   └── migrations/           # Durable thread, dependency, and resource records
└── server.Dockerfile         # Pinned overlay build and asset integration
deploy/workflow/src/          # Existing workflow wait, signal, and recovery paths
deploy/workspace-provider/    # Bound draft execution, QA export, accepted Git ref adapter
blueprints/software-development/
test/                         # Product and provider tests
test/integration/             # Pinned UI, workflow, Git and release validation
```

Use existing runtime seams and add the coordinator to the product module. The software blueprint declares integration as a validated effect when authorized by the workflow. Preparing a candidate alone does not authorize integration.

## Design Sequence

1. **Thread identity and intake** — Add durable root/reply membership and bind signed turns to it before Lead execution. Route status, open decisions, and progress into the corresponding thread. Preserve historical and monitored-change origins.
2. **Independent work and dependencies** — Bind workspace mutations and read-only QA to an isolated draft and exact candidate. Add explicit prerequisite pins and a resumable step wait. Check authorization and cycle formation transactionally. Independent work stays eligible.
3. **Shared Git integration** — Prepare and verify the combined candidate in an isolated draft. Reuse existing verified outputs through validated workflow transitions or a linked successor run. Use the provider's expected-ref transaction with an operation receipt to apply the change.
4. **Shared deployment and recovery** — Gate all writes to a canonical target through one durable reservation and the expected-state staging protocol. Preserve exact candidate and target approval. Reconcile uncertain effects before retry or releasing the resource, including legacy effects that could still be in flight.
5. **Validation** — Exercise the pinned app and workflow fixtures against the [quickstart](quickstart.md). Keep results for automated, Compose, and usability trials distinct so each success criterion can be verified.
