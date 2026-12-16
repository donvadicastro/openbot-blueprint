# Research — Coordinated TEAM_LEAD Threads

## Bind chat and work to the root message

**Decision** — Keep the canonical Team Lead channel as the project entry point. Add a product-owned thread and message index keyed by the verified root message. Run each thread's Lead turns with explicit thread input and a stable, independent provider session or stateless provider call. Serialize turns within one thread as needed, with no channel-wide execution lock.

**Rationale** — The current native overlay uses the channel's provider thread for history and builds a 24-hour raw context from authorized project origins. This is a useful authentication and provider replay seam, but a project-wide transcript would mix requests. Keep the existing time cutoff for automatically included prior raw messages. Always include the persisted root and current input, and use scoped durable decisions or summaries to carry earlier work forward. Extend the signed initiator and existing request and notice paths with server-resolved thread provenance. [Overlay installation](../../deploy/openbot/team-intake/install.ts) · [Native context](../../deploy/openbot/product/native-context.ts) · [Lead requests](../../deploy/openbot/product/lead-requests.ts)

**Alternatives considered** — A new project channel per request adds navigation and permission complexity. Prompt-only isolation leaves both provider history replay and work attachment unverified.

## Keep workflow admission and add resumable step-level holds

**Decision** — Keep the existing workflow per work item and its signed Lead admission, immutable plan, and durable dispatch. Put a deterministic coordinator in the product runtime. Bind operational responsibility to the project's Team Lead assignment and apply each protected action's existing authority. Use the existing approval/decision path for human choices and a durable, keyed wake-up for resource or dependency changes. Carry thread and hold provenance through the originating status view.

**Rationale** — The scheduler dispatches eligible workflows separately. A clarification already has a durable wait, while a terminal blocked outcome is unsuitable for routine contention. A step-level wait with an explicit resume key lets other runs and unrelated steps proceed. Concurrent dependency changes must commit together with their cycle check. [Dispatch scheduler](../../deploy/openbot/product/dispatch-scheduler.ts) · [Phase transitions](../../deploy/openbot/product/phase-transition.ts) · [Workflow runner](../../deploy/workflow/src/workflows.ts)

**Alternatives considered** — A coordinator bot with direct merge/deploy tools would make policy enforcement depend on model output. A project-wide workflow lock would make an unrelated request wait on any open decision.

## Isolate draft execution in the existing provider

**Decision** — Provision a provider-controlled checkout and restricted execution context per work item's draft generation within its existing project VM. Pin the starting revision and pass the server-resolved draft binding through edit, retry/reconcile, candidate verification, and QA. Retain immutable candidate commits for QA and integration. Keep provider project setup and shared reference changes under separate, short resource locks.

**Rationale** — The current phase reset and candidate verification share the same editable checkout. Provider actions also hold a per-VM lock during command execution. Git branches alone would leave file writes, resets, receipts, and capacity coupled. Use provider-owned paths and command isolation so one draft cannot reach another draft or the protected accepted ref. Narrow command locking to a draft or operation while maintaining project-wide lifecycle protection and configured capacity. [Workspace phase](../../deploy/openbot/product/phase-workspace.ts) · [Lima provider](../../deploy/workspace-provider/lima.ts) · [Candidate provenance](../../deploy/openbot/product/swe-candidate.ts)

**Alternatives considered** — A worktree under the same unrestricted shell identity leaves other drafts and Git metadata writable. One VM per request would multiply provisioning and change the project workspace model.

## Coordinate effects using current state and a stable operation identity

**Decision** — Add a durable shared-resource reservation and an adapter contract for reading current state, applying a change only if its expected state matches, and reconciling by stable operation ID. Use the provider-managed accepted Git ref for the first integration adapter and the existing private staging protocol for deployment, extended with authoritative current state. Key reservations by the actual resource, including when projects share a target. Hold unsupported bindings with a visible capability reason.

**Rationale** — Existing deploy and lookup use an idempotent operation binding and compare a receipt with exact approval. These checks alone do not detect a concurrent deployment or drift. The adapter must check expected state atomically with application and return a stable receipt. Before writing, require evidence for the combined candidate against the observed state, including regression checks for retained outcomes or an explicit authorized retirement. Where evidence is insufficient, hold for rework or a decision. [Release deployment](../../deploy/openbot/product/release-deployment.ts) · [Release effect checks](../../deploy/openbot/product/release-effect.ts) · [Staging adapter](../../deploy/openbot/product/staging-target.ts)

**Alternatives considered** — A read followed by an unconditional write races changes made after validation. A database lock held across an external call is lost on restart. Automatically rerunning uncertain effects can duplicate an operation.

## Preserve earlier records and verify the supported path

**Decision** — Add migrations for new thread and coordinator records. Bind pre-feature messages or work only where trustworthy native evidence proves provenance. Retain unlinked history and existing runs at their original entry points. Project-scoped backend tests, the pinned overlay build, browser harness, workflow recovery Compose tests, disposable Git fixtures, and an upgraded staging fixture cover the first supported path.

**Rationale** — The repo already records the canonical channel and authorizes historical reads per origin. Tests cover activation, UI mount points, and interrupted deployment receipts. Extend those seams with same-base merge races, stale deployments, multi-project target aliases, and interrupted operations. Existing runs with external effects must converge through the same shared-resource gate or be reconciled before a new conflicting effect is permitted. [Canonical chat migration](../../deploy/openbot/product/migrations/032-canonical-project-chat.sql) · [UI harness](../../test/integration/chat-ui.sh) · [Release recovery harness](../../test/integration/release-recovery-compose.sh)

**Alternatives considered** — Inferring thread membership from message proximity could route work and decisions into the wrong thread. An in-memory-only test cannot establish recovery correctness.
