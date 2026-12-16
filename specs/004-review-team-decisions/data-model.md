# Data Model — Review TEAM_LEAD Decisions Before Work

All records are scoped by project and reference the 003 thread. The entry log is append-only and uses the existing `bp_immutable_record` trigger. Delivery rows are mutable. Review state is a projection written in the same transaction as the entry that causes it, with a link back to that entry, and can be rebuilt from entries. Stage state, the mean, and eligibility are recomputed by the gate and are never trusted from a stored value.

## Configuration

| Record | Fields | Constraints |
| --- | --- | --- |
| Review stage definition (blueprint) | Stage key (`brief`, `design`, `implementation`, `verification`, `release`), order, reviewed record type, source phase, unlocked phases, single responsible role for the next assignment (optional), fixed minimum participant roles | Declared in `blueprint.json` under `reviewStages`. Roles must exist in the roster. Order is strict. The schema validator rejects a stage that unlocks a phase earlier than its source phase. |
| Message record type (blueprint) | Type ID, schema, producer roles, consumer roles, gate-critical flag, canonical summary template | Declared in `artifacts.json` next to the existing artifact types. A gate-critical type must have a summary template. |
| Message limits (blueprint) | Messages per sender per delivery, bot-to-bot entries per stage round | Tunable. The initial per-delivery limit is the existing 8. |

## Thread entries and delivery

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Thread entry | Project, thread, entry ID, author kind (user, bot, system), author reference, entry kind, text summary, typed records (up to six, 48 KB total), artifact references (up to six), references (entry it answers, original request), content digest, created time | Append-only. The author must be authorized in the thread. Records pass the declared type check, sender role, recipient role, and canonical summary check before the entry is accepted. A rejected message writes no entry and changes no projection. |
| Entry recipient | Entry ID, recipient kind (bot, user, TEAM_LEAD), recipient reference | At least one per entry. A bot recipient and a bot sender must be participants of the current stage round, TEAM_LEAD, or the user. The entry is visible to every authorized reader regardless of recipients. |
| Delivery | Entry ID, recipient, state (pending, running, answered, failed), attempts, claim ID, lease until, error class, reminder-of entry, answered-by entry | One per entry and bot recipient. A bot invocation must carry a claimed delivery ID. The error class is a short code and never contains a stack trace, identifier, or credential. A reminder delivery names the original request and is skipped when that request already has a reply. |
| Open request | Derived: delivery without an answering entry, with request entry, recipient, and age | Used for awaiting-reply markers and the stage blocker list. |
| Legacy mirror | Existing `bp_team_lead_thread_messages` and `bp_thread_specialist_messages` rows | Each is mirrored into an entry in the same transaction. Readers use entries. Existing rows remain the source for historical threads. |

## Stage review projections

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Stage round | Project, thread, work item, stage key, round number, artifact revision under review, source entry, direction from the previous rejection | One open round per thread and stage. Round numbers increase by one. A round opens only after the preceding stage advanced. |
| Work brief revision | Thread, revision number, author role, outcome, scope, decisions, constraints, assumptions, digest, supersedes revision, source entry | Unique per thread and revision. Stored as an artifact revision and referenced from entries. The payload passes `requireChangeBrief`. A change creates a new revision. |
| Acceptance case | Brief revision, case ID, requirement reference, conditions, action, expected observable result, kind (primary, exception, boundary), author role | Unique per brief revision and case ID. Every in-scope requirement has at least one case before the brief stage can complete. |
| Stage participant | Stage round, role, slot kind (minimum or added), reason, proposal entry, state (awaiting, scored, unavailable, removed, substituted), changed by, reason, source entry | One row per round and role. A minimum slot cannot be removed, only substituted. Removal or substitution records an actor and reason. A participant added mid-round joins the mean. |
| Confidence assessment | Stage round, author bot, score 0–10, explanation, assessed artifact revision, input digest, replaces assessment, basis (clarified request, new evidence, revised work, feedback, user decision), source entry | Integer score from 0 through 10. A score below 8 needs an actionable explanation. Only the author bot can write a replacing assessment, and it needs a different input digest. The original stays visible. |
| Stage score (derived) | Stage round, scores used, unrounded mean, participants missing or unavailable, unmet requirements | Mean of each participant's latest assessment for the round. A mean of 8.00 passes. The user contributes no score. |
| Review finding | Stage round, finding ID, reporting role, affected item (requirement, decision, case, or an earlier stage's artifact revision), reason, requested change, owner role, blocking flag, source entry | The affected item must exist. A material finding against an earlier stage returns that stage and every later stage to review. A finding that disputes a settled user decision is rejected. |
| Finding event | Finding ID, kind (raised, answered, revised, resolved, escalated, reopened, risk-noted), actor, evidence or revision reference, linked decision, source entry | Append-only. A resolution cites authorized evidence, a brief revision, or a user decision. A bot proposal is `answered` and leaves the finding open. |
| Blocking question | Finding ID, workflow decision ID, question, why it matters, dependent work, labeled options, recorded answer and source entry | Reuses the workflow decision record. Closes only on an answer from the authorized user. |
| Settled decision | Thread, ID, stage round, scope (items and roles affected), text, linked findings, source entry | Only the authorized user creates one. Delivered to every affected role. Never edited. |
| Risk note | Decision ID, role, concrete risk, source entry | At most one per role and decision. Does not reopen the decision. |
| Stage outcome | Stage round, user, action (acknowledge, reject), direction for a rejection, idempotency key, source entry | Unique per round, user, and acknowledge. An acknowledgment is accepted only while the gate conditions hold. A rejection closes the round and opens the next. |
| Withdrawal | Thread, user, source entry | Ends eligibility for every later stage of the request. |
| Phase assignment | Stage round, assigning role, responsible role, phase, artifact revision, case IDs, assignment key, source entry | Unique per stage round, run, and phase. Validated against the blueprint stage definition. A repeated assignment returns the existing record. |
| Input handoff | Recipient role, source type (user instruction, confirmed decision, authorized evidence, direct-report guidance), source reference, digest, source entry | Direct-report guidance is accepted only from TEAM_LEAD to PM. The source reference must resolve in the thread or authorized evidence. |

## Method, brief structure, and decision records

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Method declaration (blueprint) | Role, stage, ordered steps (step ID, tool, parameters, evidence kind, required flag), tool version policy | Declared in `blueprint.json` under `methods` for PM, Software Engineer, and Architect. A step names a tool declared in `tools`. A role without a declaration states that in its messages. |
| Method tool (blueprint) | Tool ID, kind `method`, command template with named parameters, guest tool and pinned version, allowed network targets | The bot supplies only declared parameters. The command is fixed. Each guest tool is a new dependency and needs an audit and the user's confirmation before adoption. |
| Method run evidence | Project, thread, stage round, role, method, step, tool and version, parameter digest, exit status, result digest, output reference, recorded time | Written by the workspace provider, never by a bot. Immutable. Extends the existing phase workspace evidence records. Visible to authorized readers. |
| Method completeness (derived) | Stage round, role, required steps, evidence found, missing steps | A missing required step creates a blocking finding that names the step. Review requests are refused until none is missing. |
| Brief item | Brief revision, item ID, kind (requirement, decision, constraint, assumption, open question, acceptance case), text, area tags, author role | Unique per revision and item ID. At least one area tag from the blueprint set. An untagged item is reported to TEAM_LEAD as incomplete before review starts. |
| Review slice | Review request entry, participant role, areas, item IDs, brief artifact reference | Holds only items whose tags match the participant's areas. The full brief stays readable by everyone. A finding may name any item. |
| Edge-case challenge | Brief revision, challenged cases, outcomes, recorded evidence reference | Recorded before the structured brief is produced. Part of PM's method evidence. |
| Reuse decision | Stage round, capability, candidates (license, maintenance status, audit result), choice (reuse or build), reason, source entry | A build choice states why no option was suitable. A dependency change is refused while no approval is recorded. |
| Dependency approval | Reuse decision, approver role (Architect, Security) or user, score, blocking finding state, kind (new or upgrade), source entry | A new dependency needs a score of 8 or higher and no open blocking finding from each of the Architect and Security. An upgrade needs a user decision with the audit result attached. |
| Pattern decision | Stage round, concern, existing pattern references or new pattern with comparable sources, reason no existing pattern applies, source entry | A new pattern and a deviation from an existing one each need a user decision before the design stage advances. |

## Memory records

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Memory entry | Project, assignment (one bot), entry ID, active revision, state (active, removed) | Existing `bp_memory_entries`. Extended to every participating role. Never read by another bot or another project. |
| Memory revision | Entry ID, revision number, problem, resolution, applies-when, kind (feedback, decision, bot-authored), source entry, supersedes revision, change kind (added, replaced, consolidated, removed), author | Existing `bp_memory_revisions`, immutable. At most 500 characters in total by default. Secrets and personal data are rejected. A removal or replacement is a new revision. |
| Memory statement | Thread entry naming the revision, the problem, the resolution, when it applies, and the source message | Posted to the user when an entry is added, replaced, consolidated, or removed. Visible to authorized readers. |
| Removal request | User entry naming the entry and the bot | The bot removes the entry, posts a confirmation, and stops applying it from its next turn. |
| Memory load (per turn) | Assignment, turn, entries loaded, entry IDs named in the response | Every active entry is loaded. A failed load fails the turn with an error class. |
| Memory limits (blueprint) | Maximum length per entry, maximum entries per bot | Defaults are 500 characters and 50 entries. |
| Reporting declaration (blueprint) | Role, direct reports | TEAM_LEAD's direct reports default to PM. Used by the input-authority rule. |

## Harness records

| Record | Identity and fields | Constraints |
| --- | --- | --- |
| Scenario | ID, covered requirements, scripted bot responses, user messages, expected entries and recipients, expected stage state and mean, expected eligibility | Stored as data. Each scenario names the requirements it covers. |
| Harness scenario result | Scenario ID, run time, observed entries and deliveries, scores and means, participant changes, decisions, acknowledgments, phase start attempts, verdict, failure reason | A missing expected entry, a wrong mean, a bot invocation without a delivery, or a start while a stage is unmet fails the scenario. |

## Lifecycles

- **Entry** — Submitted → validated → accepted (written with recipients and deliveries) or rejected with a system notice asking for a corrected message. A rejected message never changes state.
- **Delivery** — Pending → running → answered by a reply entry, or failed with an error class. A failed delivery stays visible. A retry is a new reminder delivery created by TEAM_LEAD's message, never by a background process.
- **Stage round** — Open → participants recorded → scoring and review → ready (mean at least 8, all scored, no blocking finding, required reviews complete) → advanced on user acknowledgment, or rejected, which opens the next round. Withdrawn is terminal for the request. After advancing, the thread shows the stage as awaiting assignment until an assignment entry arrives.
- **Eligibility to start a phase** — True only when the preceding stage advanced, an assignment entry names this run and phase, and the request is not withdrawn. Evaluated at each start, retry, and resume.
- **Finding** — Raised → answered (optional) → resolved. A blocking question moves it to escalated until the authorized user answers. A resolved finding can reopen if a later revision contradicts the resolution.
- **Participant** — Awaiting → scored. An unavailable participant keeps the round blocked until they score, or until the user removes a non-minimum participant or substitutes a minimum one, with a recorded reason.
- **Method** — Declared → tool run recorded as evidence → complete when every required step has evidence → review request allowed. A missing step raises a blocking finding that clears when the evidence is recorded.
- **Dependency change** — Capability surveyed → reuse decision recorded → approvals recorded (Architect and Security for new, the user for upgrade) → change allowed. Any missing approval refuses the manifest change.
- **Memory entry** — Added → statement posted → active in every later turn → replaced or consolidated by a newer revision, or removed on the user's request. A removed entry stays in history and leaves the bot's context from its next turn.
- **Material change** — A change to an advanced stage's outcome, scope, decision, constraint, or acceptance case opens a new round for that stage and every later stage. Affected work pauses and independent work continues.
