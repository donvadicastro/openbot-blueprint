# Contract — Shared operations and coordination

## Coordinator entry points

| Operation | Required inputs and result |
| --- | --- |
| Declare dependency | Verified dependent step, prerequisite thread and expected result. Return a pinned revision when ready or a resumable wait with a visible next action. Reject unauthorized references. Persist a cycle decision when the proposed graph is cyclic. |
| Prepare an effect | Authorized workflow action, immutable candidate, canonical resource, authoritative observed state, retained-outcome evidence or matching authorized retirement decision, and applicable approval. Store the checked state token. Evidence for a revised candidate must reference that candidate. |
| Claim and apply | Atomically acquire a durable resource reservation and bind a stable operation ID before the external effect. Revalidate current authority and the candidate and state checks. If busy, record a retriable wait. The destination compares the expected state as part of applying. |
| Resolve a hold | Record the exact conflict and authorized scope or priority decision when required. Wake only eligible dependent steps, idempotently, with current grants and facts. |
| Reconcile | Load the prior operation and inquire by operation ID. Confirm and verify an applied effect. Permit an absent operation to retry only after revalidation. Keep an uncertain operation reserved and visible until its state is confirmed. |

## Destination adapter

- **Current state** — Resolve an administrator-bound resource to its canonical identity and an authoritative version token. Include the current candidate or Git tip and the verified outcome history needed for preservation checks. A missing, unknown, or unsupported state suspends the affected write.
- **Apply** — Accept a stable operation ID, resource identity, expected version token, and immutable candidate. Check for an exact replay first. Reject a changed binding under the same ID. Apply and advance from the expected token atomically. Return a durable matching receipt or an authoritative state mismatch without writing. An ambiguous result remains uncertain.
- **Lookup** — For that exact binding return confirmed with its receipt, definitively absent, or uncertain. A receipt remains discoverable after later resource advancement. The caller rechecks current state before any new effect.
- **Verify** — Confirm the outcome against the receipt, candidate, resource, and resulting state. Persist verification evidence before reporting completion.

## Git and staging bindings

- **Git integration** — Use the provider-owned accepted ref, pegged to the trusted imported baseline when first initialized. Prepare and verify the combined commit in an isolated workspace. Require checks for retained accepted outcomes affected by the change. Update the accepted ref with its expected old SHA and create a receipt ref keyed by operation ID in the same Git ref transaction. Only the trusted integration adapter writes the accepted and receipt refs. A non-mutating merge conflict creates a resumable hold with an authorized next action.
- **Staging deployment** — Extend the current private staging adapter with a current-state query and an atomic expected-generation check on deployment. Use a canonical environment identity independent of display name or project alias. All writers for the environment must use the same destination enforcement. Keep the in-flight reservation at the destination when separate installations share it, so a second installation cannot deploy while the first outcome is unverified or uncertain. Reuse the existing deploy, lookup and verify evidence bindings. A candidate that would displace a verified outcome waits for a combined candidate or explicit authorization to retire it. A changed candidate or target requires fresh exact approval and applicable QA.
- **Legacy recovery and capability** — Reconcile in-flight legacy effects before admitting a newer operation to the same resource. An adapter that cannot authoritatively report state and guard changes cannot execute the relevant effect. The originating thread sees a capability blocker and independent work remains eligible.

**Verification** — Race two same-base merges and two deployments across aliases. Change shared state after checking, retry with stale identities, interrupt immediately before and after mutation, and reconcile with the browser closed. Verify a changed candidate requires matching new evidence and approval. Covers FR-004 through FR-010.
