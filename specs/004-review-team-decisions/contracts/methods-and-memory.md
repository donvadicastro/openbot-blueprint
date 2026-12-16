# Contract — Methods, structured briefs, decisions, and bot memory

All interactions are thread entries as described in [Thread messages and delivery](thread-messages.md).

## Methods and evidence

| Entry point | Required behavior |
| --- | --- |
| Method declaration | The blueprint lists, per role and stage, the method's ordered steps, the tool for each step, and the evidence kind it must produce. Methods exist for PM, Software Engineer, and Architect. |
| Method tool | A bot calls a method tool with declared parameters only. The tool runs a fixed command in the project's isolated workspace and returns a short result. The bot never assembles the command line. |
| Evidence | The workspace provider records every run with the method, tool, tool version, parameter digest, and result, as immutable evidence. Authorized readers can see which method and version produced each piece of evidence. A bot's own report of a run is not evidence. |
| Completeness check | Before a review request is sent, the server checks that every required step has evidence. A gap raises a blocking `review-finding` that names the step, and no review request is sent until it is resolved. |
| No method declared | A role without a declared method says so in a `method-declaration` message, and participants can challenge it. |
| Tool unavailable | The step's evidence is missing, so the stage's review does not start. The user can record a decision to accept the role's own judgment with its stated risk. |
| Provisioning | A method tool enters the guest toolchain only with a pinned version and checksum, after an audit and the user's confirmation. |

## PM method and structured brief

- PM produces the specification with its declared method and records an edge-case challenge before structuring the result.
- PM then sends a `brief-structure` entry that references the brief artifact revision. The brief holds typed items: requirement, decision, constraint, assumption, open question, and acceptance case. Each item has at least one area tag from the blueprint set.
- The server reports any untagged item to TEAM_LEAD as incomplete. No review request goes out until none is untagged.
- Each `review-request` to a participant names their areas and carries the matching items with a reference to the full brief. Every authorized reader can read the full brief, and a participant can raise a finding on any item.
- Scores and findings name the items they assessed.

## Software Engineer: reuse and dependencies

- Before writing code for a capability, the engineer uses its survey tool and sends a `reuse-decision` with the candidates, each license, maintenance status, and audit result, the choice, and the reason. A choice to build states why no option was suitable.
- A new dependency needs a `dependency-approval` from the Architect and from Security. Each carries a score, and each must be 8 or higher with no open blocking finding from that role. The stage mean does not apply.
- An upgrade needs a user decision with the audit result attached.
- The server refuses a workspace change that edits dependency manifests while the required approvals are missing, and posts a refusal notice in the thread.

## Architect: patterns

- The Architect first runs its repository scan tool to list the patterns the project already uses for the concern, with file references.
- If an existing pattern covers it, the `pattern-decision` cites the pattern and where it is used.
- If none does, the decision names the new pattern, cites the comparable applications or sources, and states why no existing pattern covers the concern.
- A new pattern and a deviation from an existing one each wait for a user decision. The design stage cannot advance without it.
- If no established pattern can be found, the Architect says so with the reason, and the user decides.
- Reviewers can challenge the cited pattern, the references, and the claim that no existing pattern applies.

## Bot memory

| Behavior | Required result |
| --- | --- |
| What is remembered | Feedback from the user that resolves a problem that can recur. The bot decides. A one-off decision for the current request is not remembered. |
| Who remembers | Each bot that is a named recipient of the feedback, or an affected role of a settled user decision, in that project. TEAM_LEAD can relay feedback to another bot with the source attributed, and that bot records it itself. |
| Adding | The bot adds the entry immediately through its memory tool, with the problem, the resolution, and when it applies. There is no approval step. |
| Statement | The bot posts a `memory-statement` addressed to the user with the problem, the resolution, when it applies, and the source message. |
| Content rules | At most 500 characters by default, no narrative or restatement, and no secrets or personal data. The server rejects an entry that breaks a rule, and the bot rewrites it. |
| Limit | At most 50 entries per bot by default. At the limit, the bot consolidates or removes redundant or superseded entries, states what it changed in the thread, and then adds the new entry. |
| Conflict | New feedback replaces a contradicting entry. The statement names the replaced entry and the reason, and the user can reverse it by message. A declared method still applies unless the feedback explicitly overrides it for the project, and an override is itself an entry. |
| Removal | The user sends a `memory-removal-request`. The bot removes the entry, posts a `memory-removal-confirmation`, and stops applying it from its next turn. The history keeps the removed entry marked as removed. |
| Loading | Every active entry for the bot and project is placed ahead of the message in every turn the bot runs. A turn that cannot load memory fails with an error class and a notice. |
| Use | When an entry shaped a response, the bot names that entry in its message. |
| Isolation | Entries never appear in another bot's context or another project's. Authorized thread readers can see statements and removals. |
| Lead migration | The Lead's current guidance entries are rewritten to the limits, shown in the thread as remembered with their original source, and loaded under the same rules. Superseded or unrelated entries are not migrated. |

## Product boundary

- **Method tools** — Invoked through the workspace provider with fixed templates. They do not accept arbitrary arguments and cannot be used for ordinary workspace commands.
- **Memory tool** — Replaces `project_memory_propose` for this flow. It writes through the same immutable revision records and enforces length, count, and content rules on the server.
- **Read sites** — The Lead turn, the phase turn, and the `project_memory` tool all use one shared loader.
- **Roster** — Architect, Business Analyst, and Security have assignments so they can hold memory and be stage participants. Readiness for these roles is optional and does not block project readiness.
- **Reporting line** — The blueprint declares TEAM_LEAD's direct reports. TEAM_LEAD may originate substantive guidance only for them.

**Verification** — Exercise a PM brief with a recorded edge-case challenge, a missing method step, an untagged item, a review slice and a finding outside the reviewer's area, a build decision with a reason, a new dependency with passing and failing approvals, an upgrade waiting for the user, an existing-pattern decision, a new-pattern decision awaiting the user, a deviation, memory add, one-off skip, removal, conflict and reversal, method override, consolidation at the limit, loading on every turn, a load failure, isolation across bots and projects, and the Lead's migration. Covers FR-025 through FR-033 and SC-012 through SC-015.
