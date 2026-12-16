# Data Model — Coordinated TEAM_LEAD Threads

## Conversation and candidate records

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Team Lead thread | Project ID, canonical channel ID, root native message ID, product thread ID, verified author, created time, optional work item | Unique root per project/channel/message. Scope IDs to the parent records. A root can have one work item with multiple runs. An informational root can have none. Attach work and its first admission record transactionally. |
| Thread message and turn binding | Thread ID, persisted message ID, kind, verified author, recorded time, signed native run binding, optional parent and turn cutoff | A root or reply belongs to one thread. A retry of a persisted message resolves to the same thread. Reusing an idempotency key for a different payload is a conflict. Retain the native channel identity used for authorization. |
| Cross-thread reference | Requesting thread, exact source thread and decision or artifact revision, purpose, recorded actor | Resolve and authorize the source when recording and reading. Only the referenced material enters context. Revocation removes its content from projected views and new turns. |
| Draft and candidate provenance | Project/work item, draft generation and provider binding, imported source anchor, accepted Git base SHA, immutable candidate artifact revision and Git commit, evidence IDs | Reset initializes only the bound draft. An imported source anchor may be a snapshot digest and differs from the accepted Git SHA. Every mutation, retry, head check and QA export resolves the same binding. Evidence pins the exact commit and baseline. |

The canonical chat remains the project navigation entry point. Reuse work, run, attempt, decision, notice, and evidence records. Thread-backed work reaches the thread through its durable work binding. Preserve channel-only legacy and monitored-change rows without inferring root membership or initiating work during migration.

## Coordination records

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Shared resource | Resource kind, canonical provider or adapter identity, protected ref or physical environment ID, observed revision or generation, verified outcome refs | Aliases that resolve to the same destination use the same resource key. Scope authorization and projections to the actor's project even when a reservation covers multiple projects. |
| Dependency | Dependent run and step, prerequisite thread, required result type or revision, optional resolved artifact revision, wait key | Link an actionable prerequisite and check access before use. Serialize graph edits within the scope of the dependency graph. A proposed cycle raises a durable blocked decision for its affected steps. No cyclic prerequisite activates until resolved. |
| Coordination record | Project and thread/run/step, resource reference, responsible Lead assignment, reason, related authorized work, next action, decision reference, resolution and timestamps | Document and project a readable progress state. Scope or outcome exceptions require a matching authorized decision tied to the affected outcome and proposed change. Keep resolution history. |
| Operation intent | Stable operation ID, type, canonical resource, originating phase attempt, checked state token, candidate digest, evidence/decision references, optional exact release approval, receipt and verification | Write the intent and reservation before calling a mutating adapter. Permit one active or uncertain operation per resource. The same operation ID and payload returns the existing recorded effect. A changed binding requires a fresh intent and any applicable verification or approval. |

## Lifecycles and recovery

- **Thread** — Root recorded → handling → informational answer or work linked. Replies may produce further turns. Thread progress is derived from linked work, pending decisions and holds. Reopen from persisted records.
- **Step** — Eligible → waiting for prerequisite, resource, verification, or authorized decision → eligible after an idempotent wake-up and recheck. Persist the hold and resume intent so worker restarts preserve the same work. Failed terminal work retains its evidence.
- **Operation** — Prepared → reserved → applying → confirmed → verified. Ambiguous responses move to uncertain and keep the reservation. An authoritative lookup may confirm the original effect or prove it absent. Before a permitted retry, revalidate current state, permissions, and approval. A state mismatch invalidates the check and triggers revalidation. An effect with unsuccessful verification remains held until state is reconciled and the coordinator records the authorized recovery disposition.
- **Accepted or deployed outcome** — Advance the recorded state and release its reservation only after authoritative reconciliation. Deployment completion also requires verification tied to the current receipt, target, and candidate. Preserve immutable evidence for the old generation and explicitly authorized outcome changes.
