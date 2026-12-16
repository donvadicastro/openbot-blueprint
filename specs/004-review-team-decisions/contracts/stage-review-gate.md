# Contract — Stage review and implementation gate

Every interaction below is a thread entry as described in [Thread messages and delivery](thread-messages.md). The server derives stage state from those entries and enforces the gate.

## Thread interaction

| Entry point | Required behavior |
| --- | --- |
| Actionable request | TEAM_LEAD starts discovery in the originating thread by messaging the responsible roles. PM proposes the brief and the Business Analyst, when assigned, turns it into observable requirements. No project deliverable changes until the stages that precede it have advanced. |
| Informational question | Answer in the thread with no stage, review, or acknowledgment. |
| Participant proposal | Before a stage's review starts, TEAM_LEAD posts a `participant-proposal` with a reason for each role, merged with the stage's fixed minimum. The thread shows who was added and why. The user can add participants or remove non-minimum ones with a `participant-change` entry. The final list and who changed it are recorded. |
| Review request | The stage owner or TEAM_LEAD sends each participant a `review-request` naming the work and the round. Only named participants act. |
| Specialist challenge | A participant posts a `review-finding` against a named item in the current round, or against an earlier stage's artifact revision. The finding shows its reporter, reason, requested change, owner, and whether it blocks. |
| QA review | At the brief stage, QA maps every in-scope requirement to cases with observable results and returns gaps to PM or the Business Analyst as findings. QA reviews affected cases after each revision. The exchange repeats while a blocking gap is open. |
| Confidence scores | Each participant posts a `confidence-assessment` with its response. The thread shows each score, the stage mean, who has not scored, and what keeps the stage from advancing. |
| Awaiting replies | When TEAM_LEAD acts, it posts an `awaiting-reply` entry listing participants whose requests have no reply, with the request and its age. TEAM_LEAD can send a `retry-request` that references the original. A participant can post an `unavailable-declaration` with a reason. |
| Clarification question | When evidence leaves material alternatives open, TEAM_LEAD asks one focused question in the thread. It states the practical difference between options and names the waiting work. |
| Stage presentation | When the mean is 8 or higher and the other requirements are met, TEAM_LEAD posts a `stage-result` addressed to the user with the work, the participants and scores, decisions, and assumptions. The stage appears as awaiting the user's acknowledgment. |
| User reply | The user can acknowledge the stage, reject it with direction, record a decision, answer a question, or withdraw. Silence, ambiguous assent, partial answers, and replies about a superseded round leave the stage waiting. |
| Bare approval | When exactly one stage awaits acknowledgment and the message text matches the fixed approval allowlist, the composer attaches a `stage-acknowledgment` record for that stage and round to the user's own message. |
| User decision | A `user-decision` entry appears in the thread as settled and is delivered to the affected roles. Each role incorporates it and may post one `risk-note`. |
| After advancing | The acknowledgment names the previous stage's owner and TEAM_LEAD. The owner posts a `phase-assignment` to the responsible role when the role and work are clear, or an `assignment-redirect` to TEAM_LEAD when not. TEAM_LEAD then posts the assignment. Until one arrives, the thread shows the stage as awaiting assignment. |
| Status view | The thread shows the current stage, the outstanding review or decision, its owner, the next action, and what the user is asked to acknowledge. |

## Product boundary

- **Entries and controls** — Stage controls in the thread are shortcuts that post entries as the user: acknowledge, reject with direction, decide, change participants, and withdraw. Each posts the corresponding record under the user's identity. No control writes state without an entry.
- **Acknowledgment acceptance** — The server accepts a `stage-acknowledgment` only for the current round, a verified user with permission, and only when the recomputed mean is 8 or higher with every participant scored, no blocking finding, and required reviews complete. A stale round or foreign thread returns a conflict notice. A repeat returns the existing record and creates no second assignment.
- **Participant rules** — The server refuses a change that removes a minimum participant. It accepts a substitution of a qualified role for an unavailable minimum participant with a recorded reason.
- **Rejection** — A `stage-rejection` closes the round and opens the next. Earlier scores stop counting, and every participant must score the revised work.
- **Findings** — A resolution must cite authorized evidence, a brief revision, or a recorded user decision. A bot-supplied answer leaves a blocking question open. A finding that disputes a settled user decision is refused, and the role is told to incorporate it or post a single risk note.
- **Revision** — The stage's authoring role creates the next revision of the work. The server decides whether the change is material. A material change returns the stage and every later stage to review, pauses affected work, and leaves independent work running.
- **Gate** — `requireStageAdvanced(transaction, thread, phase)` runs in the transaction that starts a phase, any workspace mutation tool, and any retry or resume. It confirms that the preceding stage advanced, an assignment entry names this run and phase, and the request is not withdrawn. It returns the stage round, artifact revision, and case IDs it relied on, or a refusal naming the unmet condition. The refusal is posted as a system notice in the thread. A user without thread access gets the generic refusal.
- **Projection** — The thread view lists each stage with its state, participants, scores, mean, open findings with owner, pending user questions with dependent work, open requests, and acknowledgment state. Read access follows thread permissions.
- Release and merge approvals continue to use their existing authenticated decision actions. Acknowledging a stage never grants them.

**Verification** — Exercise ambiguous request, short clear request, QA gap and PM revision, contradiction resolved by evidence, contradiction escalated to the user, unavailable participant, partial acknowledgment, bare approval, stale round, foreign-thread reply, replayed acknowledgment, withdrawal, material revision after acknowledgment, participant proposal and user edits, mean arithmetic at the threshold, rejection and re-scoring, owner assignment and redirect, and a later-stage finding against an earlier stage. Covers FR-001 through FR-008, FR-015 through FR-019, FR-023, and SC-001 through SC-004.
