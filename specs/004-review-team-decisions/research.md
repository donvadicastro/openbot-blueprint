# Research — Review TEAM_LEAD Decisions Before Work

The Technical Context had no open clarifications. These decisions settle the design choices the spec leaves to planning. Decisions that depend on a gap in the spec are marked as assumptions.

## The thread as the only channel

- **Decision** — Add one append-only entry log per thread. An entry has an author (user, bot, or system), recipients, a text summary, an optional typed payload, and a reference to the entry it answers. Reading a thread means reading its entries. Existing user messages and specialist exchanges are mirrored into entries in the same transaction, so legacy traffic appears in the same log.
- **Rationale** — Today the thread view is stitched together from user messages, specialist messages, and workflow run records. User messages have no recipients or payload, and specialist messages hold one recipient. A single log is the only way to meet FR-020's "every step is a message" without hidden paths.
- **Alternatives considered** — Extending `bp_team_lead_thread_messages`: its author column references users and the table is immutable. Keeping separate tables and unifying only in the UI: leaves bots invokable without a message.

## Bots run only from deliveries

- **Decision** — Each recipient of an entry gets a delivery row with state pending, running, answered, or failed, a lease, an attempt count, and an error class. The runner claims a delivery and then runs the bot. Every bot invocation must carry a delivery ID. The runner refuses to start without one. The five-second poller claims deliveries, and polling is the delivery mechanism, not an event source.
- **Rationale** — This makes "no hidden communication" structural. A test can assert that no bot ran without a delivery. Lead turns already use the same pattern with `bp_team_lead_turn_intents`, so the lease and ordering logic can be reused.
- **Alternatives considered** — A convention that bots only act on messages: not enforceable. Synchronous nested calls as today: a specialist runs inside the Lead's turn with no record of the delivery.

## Multiple recipients and stage-scoped addressing

- **Decision** — An entry names one or more recipients. The server accepts a bot-to-bot entry only when the sender and every bot recipient are participants of the current stage round, TEAM_LEAD, or the user. TEAM_LEAD can add a participant under the stage rules. Every authorized reader sees every entry.
- **Rationale** — Matches the spec answer that participants of the current stage can address each other, TEAM_LEAD, and the user. It keeps unrelated bots from being woken.
- **Alternatives considered** — Hub-only through TEAM_LEAD: loses direct PM–QA discussion. Open addressing: wakes bots that are not part of the review.

## Loop and volume limits

- **Decision** — Cap messages per sender per delivery (the existing limit is 8 specialist messages per turn) and cap bot-to-bot entries per stage round. When a cap is reached, the system posts a notice to TEAM_LEAD, who summarizes the state to the user. The initial cap is a tunable blueprint setting.
- **Rationale** — Free bot-to-bot addressing can loop. A visible notice keeps the stop in the thread rather than silent.
- **Alternatives considered** — No cap: unbounded cost. Silent drop: hides the problem.

## Typed message vocabulary

- **Decision** — Declare message record types in the blueprint's `artifactTypes`: participant proposal, review request, review finding, confidence assessment, stage result, user decision, stage acknowledgment, stage rejection, phase assignment, retry request, awaiting-reply marker, failure notice, withdrawal, and a risk note. Each has producers, consumers, and a schema. Large work such as the brief with its cases stays an artifact revision and is referenced from the message.
- **Rationale** — The existing validator already checks type, sender producer role, recipient consumer role, and schema, with up to six records and 48 KB per message. Referencing artifact revisions avoids the size cap.
- **Alternatives considered** — Free-text messages parsed by a model: the spec makes the payload authoritative.

## Summary versus payload

- **Decision** — For gate-critical types (assessment, acknowledgment, rejection, participant list, assignment), the server renders a canonical summary line from the payload and requires it in the message text. Any other text is free commentary. The server rejects a message whose commentary states a different value for a declared field, such as a different "N/10" score. A rejected message changes no state, and the system posts a notice asking the sender to correct it.
- **Rationale** — FR-021 requires rejection on contradiction. A server can verify declared fields deterministically but cannot judge meaning in free text. The limit is recorded as an open item.
- **Alternatives considered** — Model-based contradiction checks: nondeterministic and gameable. Accepting text mismatches silently: violates FR-021.

## Starting phases from assignment messages

- **Decision** — The Temporal workflow stops auto-advancing between phases for reviewed requests. After a phase result, it waits for an assignment signal. The user's acknowledgment message names the previous stage's owner and TEAM_LEAD as recipients. The owner, or TEAM_LEAD after a redirect, sends an assignment entry with an `assignment` record naming the role, phase, stage round, and artifact revision. The server validates it, records it, creates the delivery, and signals the workflow. The gate refuses the phase if the preceding stage has not advanced. The assignment key is stage round, run, and phase, so a repeated assignment creates no duplicate work.
- **Rationale** — This follows FR-023 and reuses the durable wait and signal mechanisms from 003. The current headless dispatch in `workflow-engine.ts` and `phase-executor.ts` is what FR-020 forbids.
- **Alternatives considered** — The engine posts assignment messages itself: the spec assigns this to the owner or TEAM_LEAD. Leaving the engine as is and logging messages afterward: bots would still start without a message.

## What counts as "clear who and what"

- **Decision** — An owner may send the assignment itself only when the blueprint names exactly one responsible role for the next stage and the assignment payload can be built from the acknowledged work with no open choice. Otherwise the owner must send a redirect entry to TEAM_LEAD stating what is unclear. The server checks the first condition and the payload's completeness. The second condition is the bot's declaration.
- **Rationale** — Gives a deterministic test where one exists and records the bot's judgment where it does not.
- **Alternatives considered** — Always going through TEAM_LEAD: adds a hop the spec says is unnecessary when the next step is obvious.

## Background wake-ups

- **Decision** — Inside a reviewed request: bounded engine retries, reconciliation after feedback or clarification, strategy reviews, and delayed starts no longer invoke a bot directly. Each becomes a system-attributed entry addressed to TEAM_LEAD describing what occurred, and TEAM_LEAD decides the next message. A monitored change keeps its visible delivery to the Lead as a system entry. No process invokes a bot without a delivery.
- **Rationale** — Keeps the useful signals while meeting FR-020. The investigation found these paths are all polled by the same scheduler, so they can share the delivery mechanism.
- **Alternatives considered** — Leaving them as they are: contradicts FR-020. Removing them: loses recovery and monitoring.
- **Assumption** — System entries may wake only their named recipient. The spec should confirm this, because FR-020 forbids waking by "any other event" while FR-024 uses a system notice.

## Awaiting replies, retries, and failures

- **Decision** — A delivery without a reply entry is an open request. When TEAM_LEAD acts, it posts an awaiting-reply entry listing open requests with their age. TEAM_LEAD can post a retry request that references the original. A retry creates a new delivery marked as a reminder, and the recipient skips work it already answered. A failed or invalid-reply turn sets the delivery to failed with an error class, and the system posts a failure notice to TEAM_LEAD (to the user when TEAM_LEAD's own turn failed). The notice carries the bot, the request, and the error class, and no stack trace or internal ID.
- **Rationale** — Today the error text is not stored and the failure shows only as a state flag. FR-022 and FR-024 need the thread to show open requests and failures. No timers means the marker appears only when TEAM_LEAD next acts.
- **Alternatives considered** — Automatic background retries: forbidden by FR-024. Timeouts to mark unavailability: forbidden by FR-022.

## Stage model, gate, and score

- **Decision** — Declare five stages in blueprint configuration, each with its source phase, unlocked phases, reviewed record type, and fixed minimum participants. Reviews run in numbered rounds, and a rejection starts the next round. One function, `requireStageAdvanced`, runs in the transaction that starts a phase, any workspace mutation tool, delegation, retry, and resume. It recomputes the mean as the unrounded arithmetic mean of each participant's latest assessment for the round. It requires every participant to have scored, no open blocking finding, required reviews complete, and a user acknowledgment of the round. A mean of 8.00 passes and 7.99 fails.
- **Rationale** — FR-016 and FR-017 define these conditions, and a recomputation in the start transaction prevents a forged or stale value from advancing work.
- **Alternatives considered** — Rounding before comparing: lets 7.5 advance. A stored mean: can go stale. Gating only in the engine: leaves direct assignments open.
- **Assumption** — Authoring roles and reviewers count in the mean, and TEAM_LEAD counts only when listed.

## Participant selection and unavailability

- **Decision** — TEAM_LEAD sends a participant proposal with a reason for each role. The server merges the blueprint's fixed minimum, rejects roles outside the roster, and records the list. The user adds roles, removes non-minimum roles, or substitutes a qualified role for an unavailable minimum participant. A participant added mid-round joins the mean. An awaiting or unavailable participant keeps the round blocked until they score or the user removes or substitutes them with a recorded reason.
- **Rationale** — Gives TEAM_LEAD judgment, keeps a deterministic floor, and resolves the FR-016 versus FR-018 conflict without leaving a minimum slot empty.
- **Alternatives considered** — TEAM_LEAD alone: no floor. Fixed roster: ignores variation by request.

## User as decision maker

- **Decision** — User entries carry an acknowledgment, rejection with direction, decision, or withdrawal record. No path accepts a score from the user. A decision is stored with its scope and delivered to every affected role as settled context. A role may send one risk note per decision. A finding that disputes a settled decision is rejected as a dispute.
- **Rationale** — The user said responses are facts to incorporate without argument, and a bounded risk note keeps real consequences visible.
- **Alternatives considered** — Prompt-only guidance: not verifiable.

## Bare approval

- **Decision** — The composer matches a fixed allowlist of normalized approval phrases only when exactly one stage awaits acknowledgment. On a match it attaches an acknowledgment record to the user's own message for that stage and round. Other text, partial approvals, and replies to a superseded round remain ordinary messages to TEAM_LEAD and leave the stage waiting.
- **Rationale** — Satisfies the spec edge case without letting any bot author an acknowledgment for the user. An allowlist is deterministic and canonicalized.
- **Alternatives considered** — Letting TEAM_LEAD classify free text: a misread would advance a stage.

## Rejection and later challenges

- **Decision** — A rejection closes the round and opens the next with the user's direction attached. Only scores from the new round count. A finding in a later stage may name an earlier stage's artifact revision as its affected item. A material change returns that stage and every later stage to review, pauses affected work, and leaves independent work running.
- **Rationale** — Matches the user's answers and FR-008 and FR-017.
- **Alternatives considered** — Carrying scores over: contradicts the answer. Findings only against the current stage: lets earlier mistakes survive.

## Confidence and reassessment

- **Decision** — Each bot response carries an assessment record with an integer score from 0 through 10, an explanation, the stage round, and the artifact revision assessed. A missing or invalid score, or a score below 8 without an actionable explanation, is rejected and a correction is requested. A score below 8 opens a clarification and does not block the stage alone. Only the reporting bot can issue a replacing assessment, and it needs a different input digest and a named basis. The original stays visible.
- **Rationale** — Keeps FR-010 through FR-013 and makes the score the input to FR-016.
- **Alternatives considered** — A separate reviewer rating: the user chose to reuse the confidence score.

## Authority over substantive input

- **Decision** — Relay entries carry a source type: user instruction, confirmed decision, authorized evidence, or direct-report guidance. Only TEAM_LEAD to PM may use direct-report guidance, checked against the blueprint's reporting line. Other roles receive input as an attributed handoff.
- **Rationale** — Makes the source of each answer inspectable for SC-007.
- **Alternatives considered** — Prompt-only guidance: not verifiable.

## Harness design

- **Decision** — Scenarios are data files with scripted bot responses, user replies, expected entries, expected stage state, expected mean, and expected eligibility. The runner uses the real product module, delivery claims, and gate against a test database. It records entries, deliveries, scores, participant changes, decisions, acknowledgments, and phase start attempts. An invariant check asserts that every bot invocation references a claimed delivery. A start while a stage is unmet fails the scenario. A flagged live-model run reuses the same scenarios.
- **Rationale** — Scripted bots make gate, arithmetic, and delivery regressions deterministic. The invariant test enforces the message-only rule across the whole run.
- **Alternatives considered** — Live-model only: nondeterministic. Mocking the gate or deliveries: would miss wiring gaps.

## Method declarations

- **Decision** — Add a `methods` section to the blueprint. A method names its role, its stage, an ordered list of required steps, and for each step the tool that performs it and the evidence kind the step must produce. The blueprint declares methods for PM, the Software Engineer, and the Architect only. A role without a declared method states that it relies on its own judgment in its message.
- **Rationale** — FR-025 needs the required steps and evidence to be data so the gate and the harness can check them. The schema today has tools but no per-role method or step.
- **Alternatives considered** — Prompt-only guidance: not verifiable. A method per request chosen by TEAM_LEAD: the user chose blueprint-declared methods.

## Method tools and evidence

- **Decision** — Expose each method as a tool of a new kind that runs a fixed command template through the workspace provider, inside the project's isolated workspace. The bot supplies only declared parameters, never the command line. The provider records each run as immutable evidence with the method, tool, and tool version, so the evidence is written by the run and not by the bot. The tool returns a short result to the bot. The stage's review request is refused until the evidence for every required step exists, and a gap becomes a blocking finding naming the step.
- **Rationale** — The investigation found that workspace commands already produce provider-written evidence (`bp_phase_workspace_commands`, `bp_phase_workspace_evidence`) and that MCP runs are not recorded and cannot execute or write. Fixed templates satisfy "the bot just uses it" and FR-025's tool-recorded evidence without a new recording mechanism. The current workspace tool takes raw `argv`, so a method tool that fixes the command is also safer.
- **Alternatives considered** — MCP servers for methods: no run record, and write or execute grants are unsupported. A bot-run shell command: the bot could assemble the command wrongly or skip steps.

## Provisioning method tools

- **Decision** — Add method tools to the guest toolchain the way Node is installed today: pinned version and per-architecture checksum, verified before use. Each tool is a new dependency. Under the organization's rules it needs an audit before it is added and the user's confirmation, so the tool choice is made during implementation under the same approval path as FR-027, and the plan only defines the mechanism. Network access for a method tool goes through the existing egress policy allowlist.
- **Rationale** — The provider only knows how to install Node. Pinning and checksums keep the guest reproducible, and the approval keeps the tool set under the same control as project dependencies.
- **Alternatives considered** — Installing the latest version on demand: unpinned and unaudited. Baking tools into the bot's runtime: ties the methods to one runtime.

## Structured brief and area tags

- **Decision** — Brief content becomes typed items in a new brief item type family: requirement, decision, constraint, assumption, open question, and acceptance case. Each item has an ID, text, and one or more area tags from a blueprint-declared set. The brief is stored as an artifact revision and referenced from messages. A review request carries only the items matching the participant's areas, plus the artifact reference. The server reports an untagged item to TEAM_LEAD as incomplete before the request is sent. PM produces the structure only after its method steps, including the recorded edge-case challenge, are complete.
- **Rationale** — FR-026 needs the structure to be machine-readable so a slice can be built deterministically. The existing message payload limit of six records and 48 KB is why the full brief stays an artifact and the slice references it.
- **Alternatives considered** — Prose with headings per area: cannot be sliced reliably. Limiting findings to a reviewer's own areas: the user chose open findings.

## Dependency decisions

- **Decision** — A `reuse-decision` record carries the capability, the candidates with license, maintenance status, and audit result, the choice, and the reason. The engineer cannot add or upgrade a dependency until approval is recorded. A new dependency needs an assessment from the Architect and from Security, each with a score of 8 or higher and no open blocking finding from either. An upgrade needs a user decision with the audit result attached. The gate that guards workspace mutations refuses manifest changes while the approval is missing.
- **Rationale** — FR-027 and the organization's rule on auditing before adding and confirming before upgrading. Requiring each score separately keeps a low security score from being averaged away.
- **Alternatives considered** — Applying the stage mean: lets one high score offset a low one.

## Architecture pattern decisions

- **Decision** — The Architect's method has two ordered steps. First, a repository scan tool identifies the patterns the project source already uses for the concern, with file references. If one covers the concern, the decision cites it. If none does, the Architect records a new-pattern decision that names the pattern, the comparable applications or sources it relies on, and why no existing pattern covers the concern. A new pattern and a deviation from an existing one each need a user decision before the design stage can advance.
- **Rationale** — FR-028 states "consistency wins", then best practices from comparable applications, with user review. The scan is a method tool, so its result is recorded evidence.
- **Alternatives considered** — A fixed pattern catalog: the user chose existing patterns first and market practice for new needs.

## Memory storage

- **Decision** — Reuse `bp_memory_entries` and immutable `bp_memory_revisions`. They already belong to one assignment in one project. Extend the roster so Architect, Business Analyst, and Security each have an assignment, because memory belongs to an assignment and these roles have none today. A removal is a new revision marked removed. A replacement is a new revision that supersedes the old one. History stays visible and only active entries are loaded.
- **Rationale** — FR-029 is already how the tables are keyed. The new work is for roles that lack an assignment and for the removal and supersede states.
- **Alternatives considered** — A new memory table: duplicates a working store. Memory keyed by bot definition: violates project isolation, and the existing header says memory never belongs to a shared bot definition.

## Memory writes

- **Decision** — A bot adds an entry directly through a tool, with fields for the problem, the resolution, and when it applies. The server enforces the 500-character and 50-entry limits and rejects an entry with secrets or personal data patterns. The bot then posts a `memory-statement` message to the user naming the source message. A one-off decision is the bot's judgment. The existing propose flow that waits on approval or parks feedback in `bp_memory_conflicts` is retired for this path, because the newest feedback wins and the user can reverse it. The need for "manage" permission still applies to rule and skill overlays under migration 034 and stays outside memory.
- **Rationale** — FR-030 and FR-031 remove the approval step and make the newest feedback win.
- **Alternatives considered** — Keeping the proposal and conflict flow: contradicts the clarified behavior.

## Memory limits and consolidation

- **Decision** — The server rejects an entry over 500 characters and tells the bot to rewrite it. At 50 entries it refuses a new entry until the bot consolidates or removes redundant or superseded ones, and the bot posts a statement of what it changed. Limits are blueprint settings with these defaults.
- **Rationale** — FR-031 makes limits a requirement and says the bot, not the system, consolidates. Server enforcement keeps the limits real.
- **Alternatives considered** — Silent truncation: loses information and hides it. System-side consolidation: the user wants the bot to decide what is necessary.

## Loading memory

- **Decision** — One shared helper loads every active entry for the bot's assignment and prepends it to the context, replacing `boundGuidance(readGuidance(...))` at the three read sites: the Lead turn in `team-intake/install.ts`, the phase turn in `phase-executor.ts`, and the `project_memory` tool in `native-project-tool.ts`. It drops the existing filter that hides entries whose source channel the reader cannot see, because the entry belongs to the bot and not to a channel reader. A load failure fails the turn with an error class under FR-024. The bot names an entry in its message when the entry shaped the output.
- **Rationale** — FR-032 requires every entry on every turn and no skipping. The three sites assemble context separately today, so one helper avoids drift.
- **Alternatives considered** — Relevance selection or a lookup tool: the user chose always loading.

## Retiring the Lead's guidance

- **Decision** — The Lead's guidance already lives in `bp_memory_*` under the Lead's assignment, so the change is a policy and data rewrite and not a table move. A one-time migration job rewrites each current entry to the limits, shows it in the thread as remembered with its original source, and skips superseded or unrelated entries. `captureDecisionGuidance` is generalized from the Lead to every affected role. The `kind` values extend to a bot-authored kind.
- **Rationale** — FR-033 replaces the mechanism. Rewriting a long guidance entry needs judgment, so the job produces proposed rewrites and the Lead posts them as statements, which the user can remove like any entry.
- **Alternatives considered** — Copying entries unchanged: breaks the length limit. Dropping old entries: loses corrections.

## Reporting line for guidance authority

- **Decision** — Add an explicit reporting declaration to the blueprint: TEAM_LEAD's direct reports default to PM. The input-authority rule checks it. The existing `connections[]` stay as they are for routing.
- **Rationale** — FR-014 lets TEAM_LEAD guide its direct report. In the blueprint PM reports to the Delivery Lead and `connections[]` has no reporting field.
- **Alternatives considered** — Inferring authority from connections: would make the Delivery Lead the only direct report of TEAM_LEAD and exclude PM.
