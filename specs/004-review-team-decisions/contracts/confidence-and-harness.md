# Contract — Confidence assessments, stage score, and review harness

## Confidence assessment

| Behavior | Required result |
| --- | --- |
| Response shape | Each bot response in the request workflow, including TEAM_LEAD, is accompanied by a `confidence-assessment` record with an integer score, an explanation, the stage round, and the artifact revision assessed. The assessment is visible with the response to authorized thread participants. |
| Validation | The score is an integer from 0 through 10. A missing or out-of-range score, or a score below 8 without an actionable explanation, is rejected, and TEAM_LEAD asks the same bot for a corrected response. The correction is attributed to its author and the inputs it assessed. |
| Individual threshold | A score below 8 opens or continues a clarification in the thread based on the explanation. A score of 8 or higher triggers no score-based clarification. A low score does not block the stage by itself. |
| TEAM_LEAD response | State what would improve the work and who can provide it. Route evidence and rework by role. TEAM_LEAD can challenge the reasoning with focused questions. It cannot change the score or ask for a target score. |
| Reassessment | Only the reporting bot can issue a replacing assessment. It needs a materially different basis: a clarified request, new evidence, revised work, substantive feedback, or a user decision. The record states what changed and keeps the original. A repeat of unchanged input returns the existing assessment and the outstanding action. |
| Retaining a score | A bot can explain and keep its score after a challenge, new input, or a user decision. |
| Reminder | A `retry-request` reminds a bot of an unanswered request. It is not a request to reassess unchanged input. |

## Stage score

- The server computes the mean from each participant's latest assessment for the current round. The result is unrounded. A mean of 8.00 passes. A mean of 7.99 fails.
- A participant with no valid score, an awaiting reply, or an unavailable status holds the stage. The projection names them.
- The user contributes no score.
- A mean of 8 or higher does not override an open blocking finding, an incomplete required review, or a missing acknowledgment.
- A revised assessment replaces the earlier one in the mean. The earlier one stays visible.
- After a user rejection, scores from before the rejection do not count. Every participant scores the revised work.
- A participant added during the round joins the mean and must score.

| Example scores | Mean | Stage may advance on score |
| --- | --- | --- |
| 9, 8, 7 | 8.00 | Yes |
| 9, 9, 6 | 8.00 | Yes, and the 6 still opens a clarification |
| 8, 8, 7 | 7.67 | No |
| 10, 9, none | Not computed | No, a participant has not scored |

## Input authority

- TEAM_LEAD relays evidence, questions, and rework by role and keeps the source of each input.
- TEAM_LEAD can originate substantive guidance only for its direct report, PM, and only within the user's request and confirmed decisions.
- Other roles receive input from its source or through an attributed handoff entry.
- Bots ground facts in user instructions, confirmed decisions, or authorized evidence. They label options for the user to decide and do not treat an unconfirmed option, assumption, or scope change as settled.
- A user decision is settled input. Roles incorporate it, do not argue it, and may post one risk note each.
- When responsible roles cannot resolve a required input, TEAM_LEAD asks the authorized user a blocking question that states the missing fact or decision, why it matters, and the waiting work. The answer's source is recorded and routed to the roles that revise their work. A silent, incomplete, or bot-proposed answer leaves it open.

## Harness

| Element | Contract |
| --- | --- |
| Scenario definition | Data file with ID, covered requirements, scripted bot responses, user messages, expected entries and recipients, expected stage state, expected mean, and expected eligibility. |
| Required scenarios | Clear request, ambiguous request, PM–QA rework, conflicting specialist findings, missing required review, user correction, stale acknowledgment, resumption after material revision, each stage transition from brief to release, mean at the threshold (8.00 passes, 7.67 fails), one participant below 8 with a passing mean, a missing score, participant proposal with the fixed minimum, user add and remove, unavailable participant, unavailable minimum participant with substitution, user rejection and re-scoring, user decision with one risk note and no dispute, a later-stage finding against an earlier stage, a QA score below 8 from missing detail, a score below 8 without an explanation, a challenge on unchanged input, follow-up with new input, an answer from authorized evidence, an answer that needs the user, an unsupported answer, an unnamed bot staying idle, a message whose text contradicts its payload, a failed delivery with its notice, a retry with a reminder, an owner assignment, an assignment redirect to TEAM_LEAD, and a repeated assignment. Method and decision scenarios: a PM brief with a recorded edge-case challenge, a skipped method step, an unavailable method tool, an untagged brief item, a review slice with a finding outside the reviewer's area, a reuse-versus-build decision, a new dependency with passing and failing approvals, an upgrade waiting for the user, an existing-pattern decision, a new-pattern decision, and a deviation. Memory scenarios: remember and state, a one-off skip, removal, isolation across bots and projects, conflict and reversal, method override, consolidation at the limit, loading on every turn, a load failure, and the Lead's migration. |
| Runner | Drives the TEAM_LEAD workflow, the delivery claims, and the real gate against a test database with scripted bots. Attempts to start each phase at defined points. A live-model mode runs the same scenarios behind a flag. |
| Message-only invariant | After each scenario, every bot invocation must reference a claimed delivery whose entry named that bot, and no bot may have run from a timer, retry loop, or workflow transition. A violation fails the scenario. |
| Result | Per scenario: observed entries, recipients, deliveries, scores and means, participant changes, user decisions and acknowledgments, assessments, input handoffs with source and authority, and each attempted or actual phase start, with the verdict and reason. |
| Failure rules | A start while a preceding stage has not advanced, a blocking finding is open, review is incomplete, an assignment is missing, or the current acknowledgment is missing fails the scenario even if delivery would succeed. A wrong mean, a missing expected entry, missing evidence, a forced score change, a score taken from the user, or a state change from a rejected message fails it as well. |

**Verification** — Run the full scenario set and inspect the result file. Covers FR-009 through FR-014, FR-016, FR-018 through FR-033, and SC-001 through SC-003, SC-005 through SC-014.
