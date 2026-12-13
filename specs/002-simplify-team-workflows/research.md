# Phase 0 Research: Simplify Team Workflows

## Navigation and theme

**Decision** — Extend the pinned app sidebar overlay. Use the existing idempotent product creation API from a name-only dialog and open the returned Team Lead channel on success. Use an archive-only filter on the authenticated project list. Reuse the native bot creation flow from the Bots header and invalidate the authorized bot query after successful creation. Keep direct bot detail links. Treat `/bots` as a compatibility entry to the menu rather than rendering the duplicate `BotRoster`. Keep shared typography, spacing, focus, and status tokens and styles in blueprint-owned assets. Scope styles to owned components and named project surfaces. Prefer available upstream extension points and documented tokens. Isolate any necessary upstream imports, token mappings, or insertion points in the existing overlay installer or a small adapter. A required binding that moves must produce a focused compatibility error identifying the binding. Use a configurable revision in the browser harness to validate the theme on the current and a newer compatible build.

**Rationale** — The overlay already lists authorized projects and non-hidden bots. The business project UI currently displays an always-open form and the Bots index still renders `BotRoster`. The existing creation APIs and validation remain useful. Verify the native creation trigger and route composition on both validation builds during implementation. The deployment pin gives reproducible inputs. Keeping theme styling separate from upstream integration limits upgrade edits to the compatibility boundary. [App integration](../../deploy/openbot/team-intake/install.ts), [Project creation UI](../../deploy/openbot/team-intake/business-projects.tsx), [Source pin](../../deploy/openbot/upstream.json)

**Alternatives considered** — A second directory page would duplicate the menu. Building a new bot creation backend would duplicate native configuration and access checks. Styling upstream DOM through private selectors or copying upstream styles would require redesign work when app internals move.

## Project chat and raw context

**Decision** — Persist one canonical Team Lead channel per project. Reuse its verified existing binding when available. Compose an authorized, cursor-paginated scrollback from the canonical channel and verified legacy source conversations. Keep legacy messages in place and keep their original ACLs, authors, identifiers, and timestamps. Use a separate path for Lead prompt assembly to filter raw project messages to the current turn's rolling 24-hour window. Apply the cutoff after history resolution and before the provider receives input. For any provider that implicitly replays a stored thread, use a provider invocation without implicit thread replay and supply the bounded input explicitly. This rule applies to resumed and retried turns as well.

**Rationale** — `bp_conversations` can contain multiple native bindings with work and memory references. Copying messages or reusing an unrestricted provider thread could broaden access or bypass the prompt cutoff. Authenticated channel and project checks already exist. [Product store](../../deploy/openbot/product/store.ts), [Legacy project association](../../deploy/openbot/product/legacy-projects.ts), [Channel context](../../deploy/openbot/product/channel-context.ts)

**Alternatives considered** — Deleting older messages would remove user scrollback. Collapsing old memberships into a new shared channel would broaden access. Filtering only browser data or adding a prompt instruction would leave provider replay uncontrolled.

## Readiness and capability summaries

**Decision** — Keep authoritative `Ready`, `Blocked`, and pending behavior and project workspace prerequisites. Derive the four display states from checked results and explicit non-blocking metadata. Use verified, versioned startup summaries for Lead strategy input and revalidate at execution. Start with existing readiness refresh, using a bounded refresh while checks are pending.

**Rationale** — The current readiness response already joins the project roster to reports and redacts restricted evidence. Product operations independently check current readiness and workspace availability. [Readiness projection](../../deploy/openbot/product/readiness.ts), [Readiness gate](../../deploy/openbot/product/readiness-gate.ts), [Native readiness integration](../../deploy/openbot/product/native-readiness.ts)

**Alternatives considered** — Treating yellow as another authoritative lifecycle state would alter readiness semantics. Maintaining a separate realtime read model for the icon list would duplicate the readiness source.

## Durable project knowledge

**Decision** — Extend revisioned assignment-scoped guidance and the existing authoritative decision path. Classify candidate capture from verified user messages during a Lead turn and validate provenance, authority, scope, and idempotency server-side. Capture confirmed workflow decisions from their decision records. Persist concise current guidance, revision history, and proposals for approval-required changes. Resolve relevant authorized guidance for the current intent under a bounded budget. Keep existing applicable guidance during ambiguous conflict review.

**Rationale** — The native memory tool already checks signed context, source messages, permissions, revision history, and conflicts. The existing context helper supplies size limits and needs applicability/relevance selection. Rules or skill guidance are project-scoped overlays on existing configuration under the authorized publication or approval path. [Feedback store](../../deploy/openbot/product/feedback.ts), [Native feedback tool](../../deploy/openbot/product/native-feedback-tool.ts), [Context budget](../../src/feedback-context.ts), [Workflow decision](../../deploy/openbot/product/workflow-decision.ts)

**Alternatives considered** — Summarizing the full transcript into every turn would waste context and carry stale guidance. Rewriting global prompts from a chat message would bypass project authority.

## Auditable changes and assignments

**Decision** — Normalize authorized file, metric, and queue changes into a durable product inbox with stable occurrence identity. Use the existing scheduler for bounded receipt/decision processing and Temporal for workflow continuation. Bind event evaluation to a named, currently authorized project principal. Restrict Lead evaluation to eligible project context. Choose between dismissing, holding, or raising a typed request. Publish an idempotent chat projection before the existing workflow claim can start assignee execution. Preserve the raw project delegation guard on native `message_bot`.

**Rationale** — A database receipt and transactional state transitions give retry and audit semantics within the current stack. The signed native workflow path already checks the Lead role, and the dispatcher already verifies current permissions, readiness, digests, and durable workflow identity. Extend those controls through new assignments and follow-on phases. [Native workflow tool](../../deploy/openbot/product/native-workflow-tool.ts), [Delegation guard](../../deploy/openbot/product/delegation-guard.ts), [Dispatch scheduler](../../deploy/openbot/product/dispatch-scheduler.ts), [Workflow engine](../../deploy/openbot/product/workflow-engine.ts)

**Alternatives considered** — A separate message broker would add another source of retry and recovery state. Direct peer execution would bypass Lead and project checks. A chat message emitted after dispatch would allow silent starts.

## Strategy and verification

**Decision** — Infer a server-validated strategy from the user outcome, the pinned workflow, verified capabilities, and current permissions. Keep an append-only strategy revision per material change on the same work item. Use the workflow's existing legal transitions where possible. If an immutable run needs a changed plan, reconcile affected active attempts and start a linked, validated successor for remaining work. Retain completed outputs with their original candidate, environment, and strategy.

**Rationale** — The current SWE workflow distinguishes verification from shipping and handles QA evidence and release decisions explicitly. Existing immutable plan revisions and receipt handling protect against repeated or unapproved effects. Only an eligible development target and a permitted Release Engineer can take deployment, and all current candidate, approval, and target predicates still apply. Metrics may inform monitoring and an authorized test workload in an eligible test environment, subject to applicable permissions and limits. [SWE workflows](../../blueprints/software-development/workflows.json), [Workflow immutability](../../deploy/openbot/product/migrations/011-workflow-immutability.sql), [Release preflight](../../deploy/openbot/product/release-preflight.ts)

**Alternatives considered** — Rewriting active plans would break run and evidence identity. Selecting a hard-coded shipping path would miss the sandbox-only workflow and bypass capability differences.
