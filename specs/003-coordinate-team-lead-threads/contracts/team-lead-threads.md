# Contract — Team Lead threads

## Chat interaction

| Entry point | Required behavior |
| --- | --- |
| Canonical channel composer | An authorized top-level user message creates one durable root. Persist the native message and its verified identity before dispatching a Lead turn. A durable receipt or outbox repairs interruptions between native persistence and product intake. Retrying the same persisted message returns the same root and existing disposition. A fresh message with identical text creates a different root. |
| Thread composer | Send a reply with an explicit thread selector. Verify project, canonical channel, root, author, and current permission before recording membership. Continue that thread's context. Replies to an existing workflow decision use its scoped decision action. |
| Root row and thread view | Show the root, authorized replies, current work status, latest result or blocker and next action. Keep the main timeline available while work runs. Opening or closing a thread preserves the main conversation position and draft. Place status notices, assignments and decisions at their originating root. |
| Reopen or reconnect | Read the current authorized snapshot and replay or refetch subsequent changes. Reopening does not dispatch work. If access is lost, clear protected content and stop updates. Archive permits authorized history reads. |
| Informational question | Answer in the root thread with no work item or workflow dispatch. Existing setup and monitored-change handling use their verified purpose and provenance. |
| Specialist assignment | The Team Lead addresses an authorized project bot with a concrete request. Record the assignment in the originating thread, with the sender, recipient, and time. Give the specialist the authorized context it needs for that request. |
| Specialist reply | Record the named bot's result, question, or blocker in the same thread. Deliver that reply to the Team Lead as context so it can decide what message or action comes next. |
| Manual QA | When the requested behavior can be checked with an authorized browser, QA can perform the interaction and report the steps and observations in the thread. If a required tool or permission is missing, QA reports the blocker there. |
| Structured specialist exchange | Share a chat summary, optional typed records, and optional exact artifact revision references. Validate a record against its published model and the sender and recipient roles. Include record values in the receiving bot's context. Readers can inspect the values the channel and artifact permissions allow. |
| QA coverage | Keep scenario method, status, expectation and observation as structured fields. Derive passed, failed, blocked, and skipped counts from the reported cases, with declared gaps beside them. Preserve the separate governed evidence checks for merges and releases. |

## Product boundary

- Read the thread list and thread detail through authenticated product projections scoped to project and canonical channel. The list returns stable thread IDs, safely visible root information, summary state, and an opaque pagination cursor. Detail includes replies, visible references, work and decision IDs, state, and permitted status/evidence links. A thread key alone grants no access.
- Extend the native send path with an explicit root/reply binding. Use typed same-project IDs and a verified native message receipt. The adapter passes a server-bound root/reply membership to the existing signed-turn seam. Native chat identifiers keep their role in channel authorization.
- Require a trusted binding before exposing work intake tools. Current root, latest reply, prior same-thread messages within the bounded raw window, authorized pinned cross-thread records, and shared project guidance are eligible context. Always include the original request and current input. Retain same-turn tool results and disable implicit provider history replay. Recheck permissions on retries.
- Link the work item and signed Lead request to the root transactionally before dispatch. Publish root-aware notices through the existing durable projection. An answer to a clarification resumes the original work. Require the scoped decision identifier and current state for material choices. Release and scope authorization continue to require the existing authenticated decision action.
- Keep normal inaccessible-resource semantics. Return a safe missing-resource response for an undiscoverable thread or reference and a conflict for a stale decision, reused key with changed input, or invalid work state. Restricted coordination data projects a generic actionable reason without hidden project, thread, or artifact identifiers.

**Verification** — Exercise initial send and retry, separate identical sends, simultaneous roots, wrong project and noncanonical origins, reply after reconnect, informational questions, old authorized thread context, explicit references and revoked access, and historical channel-only records. Covers FR-001 through FR-004, FR-009, and FR-010.
