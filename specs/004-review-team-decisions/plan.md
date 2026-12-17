# Implementation Plan — Review TEAM_LEAD Decisions Before Work

**Branch** `004-review-team-decisions` | **Feature directory** `004-review-team-decisions` | **Date** December 16, 2026 | **Spec** [Review TEAM_LEAD Decisions Before Work](spec.md)

## Summary

Make the request thread the only way to reach a bot, and build a five-stage review on top of it. Every collaboration step is a thread message with a text summary, named recipients, and an optional typed payload. A bot runs only because a delivery row exists for a message that names it. The stage review is derived from those messages, and a server gate refuses any phase start until the preceding stage has advanced.

- **Stages and scores:** Brief, design/plan, implementation, verification, and release are gated. TEAM_LEAD proposes participants on top of a fixed minimum. Participants score the stage's work from 0 to 10, and the server computes the unrounded mean, which must be 8 or higher. The user never scores. They acknowledge or reject a stage, settle conflicts, and steer, and roles incorporate those decisions as settled.
- **Methods:** PM, the Software Engineer, and the Architect each apply a declared method through a preconfigured tool. The tool run is recorded by the workspace provider as evidence, and the stage's review cannot start without it. PM's work is structured into area-tagged items so reviewers receive only their slice. New dependencies need Architect and Security scores, upgrades need the user, and new architecture patterns need user review.
- **Memory:** A bot remembers user feedback that resolves a recurring problem, per project and per bot. It adds the entry immediately, states it in the thread, and loads every active entry on every turn. The user can ask for removal. The existing memory tables already key entries by bot assignment and project, so this extends them and replaces the Team Lead's guidance policy.
- **Engine:** The largest change. Today the workflow engine starts phases and retries turns headlessly, with no thread message. After this feature, a phase starts only through an assignment message, and every retry or failure appears in the thread as a message.

## What exists today

From the investigations of the current code (paths relative to `deploy/openbot/` unless noted):

- **Thread messages:** User messages wake only TEAM_LEAD. `product/team-lead-threads.ts` records the message and a pending turn, and a poller claims it (`product/dispatch-scheduler.ts`). Thread messages have one author, no recipients, and no structured payload.
- **Specialist asks:** `project_ask_specialist` in `team-intake/install.ts` runs the specialist inline in the Lead's turn, with one recipient. The record, `bp_thread_specialist_messages`, has typed `request_data` and `reply_data` (up to six records and six artifact references, 48 KB), validated in `product/thread-specialist-data.ts` against blueprint artifact types.
- **Workflow phases:** They start without a thread message. `product/workflow-engine.ts` posts to Temporal, and `product/phase-executor.ts` runs the specialist headlessly. Other background wake-ups are Temporal delays, bounded retries (`product/phase-retry.ts`), monitored changes, reconciliation, notices, and strategy reviews, all polled every five seconds.
- **Failed turns:** Not posted to the thread. No error reason is stored.
- **Tools:** The blueprint declares four tools. A tool has a transport (`mcp`, `native`, `http`), env-var names for its endpoint and credential, and an access level, with no per-role arguments. Project-scoped MCP grants exist only for read tools with resource bindings, and every call is checked against a pinned input artifact. Write and execute MCP tools are not supported, and MCP runs are not recorded anywhere. Workspace commands are different: `workspace-actions.ts` limits them to `workspace-edit` and `test-runner`, and the workspace provider writes immutable evidence for each command (`bp_phase_workspace_commands`, `bp_phase_workspace_evidence`), never the bot. The guest toolchain installs only Node, with a pinned checksum. Nothing in the repository mentions Spec Kit, dependency audits, or architecture pattern tools.
- **Memory:** `bp_memory_entries` and immutable `bp_memory_revisions` (migrations 005 and 034) already belong to an assignment in one project. Specialists read it in phase turns and through `project_memory`, and the Lead reads it as guidance. Writes go through `project_memory_propose`, which can park ambiguous feedback in `bp_memory_conflicts` (migration 017). Reads are bounded to 8,000 characters and 20 entries, keep the newest, and hide entries whose source channel the reader cannot see. Memory belongs only to roles bound to a business role, and the blueprint has five business roles (team-lead, pm, engineer, qa, release).
- **Roles:** The blueprint has 12 agents. The reporting line comes from `connections[]`: user, then Team Lead, then Delivery Lead, then every specialist. There is no `reportsTo` field. PM is a specialist under the Delivery Lead.

## Technical Context

| Area | Approach |
| --- | --- |
| Language and runtime | TypeScript on Node.js 22 or newer, as in `deploy/openbot/product/`, `deploy/openbot/team-intake/`, `deploy/workflow/src/`, `deploy/workspace-provider/`, and `src/`. |
| Dependencies | Existing OpenBot authorization, PostgreSQL product migrations (next number is 047), Temporal workflows, the 003 thread records and specialist data validator, and the workspace provider. The product module gets no new packages. Method tools added to the guest toolchain are dependencies and follow the approval rule below. |
| Storage | An append-only thread entry log is the source of truth. Delivery rows carry mutable delivery state. Review state is a projection written in the same transaction as the entry that causes it and can be rebuilt from entries. Memory reuses `bp_memory_*`. |
| Testing | Node test runner (`test/*.test.js`), product database fixtures, the pinned server typecheck, and a scenario harness under `test/integration/` that drives the workflow with scripted bots and scripted method tools. |
| Target platform | Existing OpenBot Compose stack and Lima workspace provider. |
| Project type | Blueprint overlay: product module, team-intake UI, workflow package, workspace provider, blueprint message types and methods, prompts, and a harness. |
| Performance goals | The gate adds one indexed read set per phase start. One projection call returns every stage, each participant's score, the mean, and the blocker, so a member finds what holds work up within a minute (SC-004). Loading all memory adds at most 50 short entries to a turn. |
| Constraints | A bot runs only from a delivery. The server computes eligibility and never trusts a stored or bot-supplied mean. A rejected message changes no state. The user is never a score source. Memory is per bot and project and never crosses either. Memory holds no secrets or personal data. |
| Scope | Software-development blueprint and its custom-bot variant. Methods are declared for PM, Software Engineer, and Architect only. Other blueprints opt in by declaring stages, message types, and methods. Merge and release approvals stay as defined in 003. |

## Constitution Check

| Gate | Before research | After design |
| --- | --- | --- |
| Ratified project principles | The constitution is the unfilled Spec Kit template. | No ratified gates or exceptions apply. |
| Existing platform contract | Preserve authorization, readiness, immutable evidence, thread provenance, exact release approval, bounded workflow retries, and client data isolation. | The gate runs in addition to the readiness gate. Stage acknowledgment never replaces merge or release approval. Bounded retries move into the thread. Memory stays scoped to one project and one bot. |
| Organization rules | Audit dependencies before adding them, never upgrade without confirmation, never log secrets or personal data, and show no internals in errors. | Method tools enter the guest toolchain only after an audit and the user's confirmation. Memory entries and failure notices exclude secrets and internals. |
| Verification | Cover the seven stories, edge cases, FR-001 through FR-033, and SC-001 through SC-015. | The quickstart maps each requirement to a scenario, and the harness checks each success criterion. |

## Open items

Resolved in the spec since the last plan: removal versus substitution of minimum participants, who counts in the mean, and the missing success criteria.

- **Reporting line** — FR-014 lets TEAM_LEAD originate guidance for its direct report, "such as PM". In the blueprint PM reports to the Delivery Lead, and TEAM_LEAD's only direct report is the Delivery Lead. The plan adds an explicit reporting declaration and defaults TEAM_LEAD's direct reports to PM so FR-014 holds. Confirmed in the spec (FR-014).
- **Memory for Architect, Business Analyst, and Security** — Memory belongs to an assignment, and only roles bound to a business role have one. These roles have none. The plan adds them to the project's roster so each has an assignment and memory. Readiness checks for them need a decision on whether they block project readiness. The plan makes them optional for readiness.
- **System messages that wake bots** — FR-020 allows no event to start a bot, but FR-024 has the system wake TEAM_LEAD. The plan allows system-attributed messages that name a recipient to wake only that recipient, limited to failure notices and monitored-change reports. Reconciliation, strategy review, and bounded retries in a reviewed request become system messages to TEAM_LEAD, who decides. Confirmed in the spec (FR-020).
- **Bare approval** — Free text from the user cannot author an acknowledgment. The plan matches a fixed allowlist of approval phrases in the composer when exactly one stage awaits acknowledgment and attaches the acknowledgment to the user's own message.
- **Summary versus payload** — A server can check only declared fields, not meaning. The plan renders a canonical summary line from the payload for gate-critical types and rejects extra text that states a different value for a declared field. Confirmed in the spec (FR-021).
- **Method tools in the guest** — The provider installs only Node. Spec Kit, a dependency audit tool, and a repository pattern scanner must be added to the guest toolchain with pinned versions and checksums. Each is a new dependency, so the plan requires an audit and the user's confirmation before adoption. Which tools to choose is left to those approvals.
- **Method tool evidence** — Workspace commands already produce provider-written evidence. MCP runs do not, and write or execute MCP tools are unsupported. The plan runs method tools as fixed command templates through the workspace provider, so evidence reuses the existing receipts. Tools backed by an external tool server stay out of scope.
- **Scope of FR-020** — The plan applies the message-only rule to every actionable request thread. Informational questions and legacy channel-only records keep today's path.

## Project Structure

### Documentation

```text
specs/004-review-team-decisions/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    ├── thread-messages.md
    ├── stage-review-gate.md
    ├── methods-and-memory.md
    └── confidence-and-harness.md
```

### Source Code

```text
deploy/openbot/product/
├── migrations/047-thread-entries.sql          # Entry log, recipients, deliveries, payloads
├── migrations/048-stage-review.sql            # Stage rounds, participants, scores, findings, decisions (projections)
├── migrations/049-methods-and-memory.sql      # Method runs, structured brief items, decisions, memory changes
├── thread-entries.ts                          # Accept, validate, record entries and recipients
├── thread-deliveries.ts                       # Claim, lease, retry-by-message, failure notices
├── message-types.ts                           # Summary rendering and contradiction checks
├── stage-review.ts, stage-gate.ts             # Projections, eligibility, and the mean
├── stage-participants.ts, user-decisions.ts   # Proposal, minimum, substitution, settled decisions
├── phase-assignment.ts                        # Assignment messages start phases
├── method-evidence.ts                         # Required steps, evidence lookup, blocking finding on a gap
├── brief-structure.ts                         # Typed items with area tags and per-reviewer slices
├── dependency-decisions.ts, pattern-decisions.ts   # Reuse-versus-build, approvals, pattern review
├── bot-memory.ts                              # Add, replace, remove, consolidate, load all active entries
├── feedback.ts, feedback-context.ts (src/)    # Reworked to the memory rules
├── native-feedback-tool.ts, native-project-tool.ts   # Memory tools and project_memory read
├── team-lead-threads.ts, dispatch-scheduler.ts, workflow-engine.ts,
│   phase-executor.ts, phase-retry.ts, monitored-changes.ts,
│   workflow-reconcile.ts, work-strategy.ts, delegation-guard.ts,
│   native-workspace-tool.ts, workspace-actions.ts   # Route through deliveries, the gate, and method tools
deploy/openbot/team-intake/
├── install.ts                                 # project_send_message replaces project_ask_specialist and project_reply_to_lead
└── project-chat-work.tsx                      # Stage card, scores, participants, controls, memory statements, notices
deploy/workflow/src/workflows.ts               # Phase transitions wait for an assignment message
deploy/workspace-provider/                     # Method tool provisioning, fixed command templates, evidence
src/blueprint-contract.ts, schemas/blueprint.schema.json   # reviewStages, methods, area tags, reporting line, message types
blueprints/software-development/
├── blueprint.json                             # reviewStages, methods, tools, reportsTo, roster additions
├── artifacts.json                             # Message record types and brief item types
├── workflows.json                             # design phase and assignment waits
└── prompts/{team-lead,product-manager,business-analyst,architect,implementer,qa,security}.md
blueprints/software-development-custom-bot/    # Same configuration and prompt changes
test/
├── thread-entries.test.js, stage-gate.test.js, stage-participants.test.js, confidence.test.js,
│   user-decisions.test.js, method-evidence.test.js, brief-structure.test.js,
│   dependency-decisions.test.js, bot-memory.test.js, message-only-wakeups.test.js
├── feedback-guidance.test.js, feedback-context.test.js   # Updated to the memory rules
├── integration/review-harness.sh              # Runs the Bun probe in the pinned server image
└── integration/review-harness/                # Scenario definitions, scripted bots and tools, runner, result writer
```

**Structure Decision** — Keep the entry log, deliveries, review, methods, and memory in the product module next to the thread and workflow records they use. Declare stages, minimum participants, message types, methods, and reporting lines in the blueprint so a team can change them without code. Keep scenarios as data so the harness runs the same set against the real gate and delivery paths.

## Stage and workflow mapping

| Stage | Work under review | Gate refuses until it advances |
| --- | --- | --- |
| Brief | Structured brief revision with acceptance cases (`clarify`, `discover` output) | The `design` phase |
| Design/plan | Design record from the new `design` phase | The `implement` phase and every workspace mutation |
| Implementation | Candidate revision from `implement` | The `verify` phase |
| Verification | QA evidence from `verify`, and `load-verify` where used | `prepare-release`, `integrate`, and `deploy` |
| Release | Release proposal from `prepare-release`, or the integration candidate | Terminal states `released` and `integrated`. Merge and release approvals still apply. |

## Design Sequence

1. **Entry log, recipients, and deliveries** — Add the append-only entry log and the delivery table. Mirror every existing user message and specialist exchange into entries in the same transaction. Covers FR-020.
2. **Typed message vocabulary** — Declare message record types in the blueprint, with producers and consumers by role, and extend validation to check sender role, recipient role, and the canonical summary. Covers FR-021.
3. **Bots run only from deliveries** — Move the Lead turn and specialist asks onto delivery claims, and refuse any bot invocation that lacks one. Covers FR-020.
4. **Stage review and gate** — Write projections as entries arrive, then implement the gate and call it from every phase start, workspace mutation, delegation, retry, and resume. Covers FR-006 through FR-008, FR-016 through FR-019.
5. **Assignment messages start phases** — Phase transitions in the Temporal workflow wait for an assignment message from the previous stage's owner or TEAM_LEAD. Covers FR-023.
6. **Background wake-ups become messages** — Remove automatic transitions and engine retries for reviewed requests, and turn each into a system message to TEAM_LEAD. Covers FR-020, FR-022, FR-024.
7. **Awaiting, retry, and failure notices** — Derive awaiting-reply from open requests, post failure notices with the error class only, and let TEAM_LEAD retry with a referencing message. Covers FR-022, FR-024.
8. **Methods and evidence** — Add the `methods` declaration to the blueprint schema and provision method tools through the workspace provider as fixed command templates. Record each run as provider evidence, check required steps before a stage's review starts, and raise a blocking finding on a gap. Covers FR-025.
9. **Structured brief and area slices** — Add typed brief item types with area tags, build per-reviewer slices into review requests, and report untagged items as incomplete. Covers FR-026.
10. **Dependency and pattern decisions** — Add the reuse-versus-build record, the Architect and Security approval rule, the user decision for upgrades, and the pattern decision with its user review. Covers FR-027 and FR-028.
11. **Memory** — Extend `bp_memory_*` to every participating role, replace the propose-and-conflict flow with immediate add, replace, and removal, enforce entry limits and consolidation, and load all active entries at the three context sites through one shared helper. Rewrite the Lead's existing entries to the limits. Covers FR-029 through FR-033.
12. **UI** — Show every entry with its summary, recipients, and expandable payload. Add the stage card, participant controls, memory statements, and removal control. Covers FR-006, FR-018, FR-019, FR-021, FR-030.
13. **Harness and prompts** — Add the scenario set with scripted bots and method tools, including the invariant that no bot invocation exists without a delivery. Update role prompts and run the [quickstart](quickstart.md). Covers FR-009, FR-012, and SC-001 through SC-015.
