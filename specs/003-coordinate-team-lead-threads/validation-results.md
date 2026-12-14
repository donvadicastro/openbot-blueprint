# Validation Results — Coordinated TEAM_LEAD Threads

## Baseline

- `npm run check` passed before implementation. The TypeScript build and blueprint validation succeeded, and all 214 tests passed.
- Pinned image `openbot-blueprint-server:ab9855c19848` passed the server typecheck. Its group send persists `group_messages` and queues the turn by message ID. The group runner derives the run from the same message and bot, and the overlay owns the project chat mount and Lead context hooks. Docker Compose 5.5.0, Lima 2.3.0, and the local private staging fixture image were available.

## Foundation

- `test/integration/project-initialization.sh` passed with migrations 038 and 039 mounted in the pinned image. The fixture applies migrations through both its bootstrap SQL and the product module, then verifies project initialization and snapshot recovery.
- The PostgreSQL fixture verified exclusive operation start, a hold during an uncertain effect, and a durable resume after the destination reported the effect absent.
- All seven Temporal tests passed, including scoped coordination resume, stale signal rejection, duplicate signal handling, and independent workflow progress.
- The final `npm run check` passed the build, blueprint validation, and all 219 tests. The current pinned runtime image and server typecheck passed.
- The workflow-adapter Compose suite restored an execution and its decision wait into a separate Temporal instance. Published and temporary workflows survived worker replacement, retries preserved a single fixture effect, and the monitored-change fixture preserved its original decision and request on replay. Metric replay used the original observation timestamp so the fixture could cross a time-window boundary without creating a new event.

## Thread intake and interface

- The pinned app built successfully. Chrome passed at desktop and narrow widths with the conversation inline: the latest request opens in the chat, switching requests keeps the draft, a sent message and the Team Lead reply appear in the same timeline with their authors, a new request starts its own conversation, and access loss clears the content. A live single-user session also sent a chat message and showed the Team Lead reply without a modal or thread list.
- The PostgreSQL fixture claimed three distinct roots in parallel, kept a reply behind its own root, and reconstructed history and provider input from the originating thread.
- The pinned server typecheck and signed SQL integration passed. Planning the same root twice reused its work item, and an invalid turn claim could not start work. An independent root retained its own history and no work link.
- A status lookup with a trusted thread claim returned only the work linked to that thread. An unlinked root received an empty work list even though there were other runs in the same conversation.

## Git coordination

- The disposable Lima VM started two drafts at the same accepted commit and ran their edits concurrently. QA read the exact first candidate through a read-only export. An overlapping edit produced an unresolved Git conflict inside a separate rework draft, and resetting the second draft left the original candidate intact. A different rework draft combined compatible changes and advanced the accepted ref.
- The Git adapter test disconnected immediately after `update-ref` committed. A fresh adapter found the original receipt, repeating the operation returned that receipt, and the store contained one operation receipt. A stale compare-and-set and a changed replay binding both left the accepted ref intact.
- The PostgreSQL fixture rejected a prerequisite cycle and resumed the dependent occurrence once it could pin the accepted result revision. It also exercised resource contention and durable resume in the product ledger.

## Staging coordination

- The staging adapter test held an unverified writer across two aliases, rejected an outdated generation after verification, and recovered the first receipt after the generation advanced. Both adapter tests passed. The container test verified receipt and generation persistence across a staging process restart.
- The coordinated Temporal and PostgreSQL trial restarted the worker before the first staging write, then restarted it again after a write whose receipt was lost. The competing release stayed held during recovery. Its stale approval produced zero writes. A separately verified and approved candidate advanced the fixture to generation 2. The destination recorded two effects total and both originating threads showed the exact candidate, target, and verified release result.
- Ordinary release approval left a proposed retirement held. The product rejected authorization for an older checked generation and accepted separate authorization for the exact current generation and candidate. The test stopped after recording that approval, leaving two destination effects.
- The legacy release fixture also passed. Its published and temporary workflows each recovered one verified effect after a worker restart.

## Acceptance trial status

| Criterion | Evidence and remaining trial scope |
| --- | --- |
| SC-001 | PostgreSQL verified simultaneous claims for three roots, isolated provider input, root-bound work, and ordered replies. The browser exercised switching conversations, replying in place, starting a separate request, and removing inaccessible content. The end-to-end trial with a live model and three independently completed outcomes after a deliberate clarification hold remains unrun. |
| SC-002 | Lima verified compatible integration, an isolated conflict, and a continuing independent draft. PostgreSQL covered prerequisite cycles and exact-result resume. The fixtures exercise the provider and coordinator separately. |
| SC-003 | The disposable staging target exercised contention, stale-generation rejection, candidate reapproval, and receipt verification. The Lima fixture exercised the underlying content preservation. The staging fixture records verified candidate identities, so the final environment content was not inspected on a live deployment. |
| SC-004 | Git and staging recovered the original effect receipts without duplicate writes. The browser independently verified hold and recovery views. |
| SC-005 | Pending the timed usability trial with five project members. No participant results have been recorded. |
