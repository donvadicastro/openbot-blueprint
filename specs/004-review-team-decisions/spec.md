# Feature Specification — Review TEAM_LEAD Decisions Before Work

**Feature Branch** `main` (current checkout)

**Created** December 15, 2026

**Status** Draft

**Input** Improve the TEAM_LEAD harness and team collaboration so specialists challenge ambiguity and inconsistencies, PM and QA refine acceptance cases through discussion, and the user reviews and acknowledges the team's decisions before implementation.

## Clarifications

### Session 2026-12-15

- Q: How should bots report uncertainty, and what should TEAM_LEAD do with a low score? → A: Each bot response carries a self-reported 0–10 confidence score in the bot's domain model. The score reflects confidence in the quality of its work given the request and available inputs. A score below 8 prompts TEAM_LEAD to start a clarification loop based on the explanation.
- Q: What should TEAM_LEAD do when a bot reports low confidence, and who can change the score? → A: Ask what would improve the work, seek the missing input, and let the bot defend its assessment. Only the reporting bot may revise its score when information or feedback gives it a materially different basis for assessment.
- Q: Who may provide missing input when a low score opens a new round of work? → A: TEAM_LEAD coordinates the work and may supply new substantive input only to a direct report, within the user-authorized boundaries. When the responsible roles cannot resolve a required input within those boundaries, TEAM_LEAD asks the user a blocking question. Every bot must keep facts grounded in authorized sources and leave new user decisions open until the user answers.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Agree on what the team will deliver (Priority: P1)

As a project member, I want TEAM_LEAD to clarify my request and show me the team's decisions so I can confirm or correct its understanding before it starts making changes.

**Why this priority** — An actionable message can start discovery immediately. The team needs an agreed outcome before it can commit to delivery.

**Independent Test** — Ask TEAM_LEAD to “make it easier for project members to find blocked work.” Answer a focused question, then correct the resulting proposal. Confirm that the revised proposal reflects the correction and implementation starts only after the user acknowledges it and required review is complete.

**Acceptance Scenarios**

1. **Given** a request leaves two plausible behaviors open and project guidance resolves neither, **when** TEAM_LEAD reviews it with the relevant roles, **then** it asks a focused question in the originating thread, explains what would change under each option, and shows what is waiting for the answer.
2. **Given** the specialists have resolved the review findings, **when** TEAM_LEAD presents the proposal, **then** the user can see the outcome, scope, decisions and assumptions, and the acceptance cases the team plans to verify. The request is shown as awaiting acknowledgment.
3. **Given** the user answers a clarification, disputes a proposed decision, or acknowledges only part of the brief, **when** TEAM_LEAD processes the reply, **then** it records what the reply resolves, revises the proposal as needed, and keeps implementation waiting until the complete current brief is explicitly acknowledged and required review is complete.
4. **Given** a short request already defines the desired behavior and project guidance fills any remaining context, **when** the required reviewers find the brief testable, **then** TEAM_LEAD can present a concise proposal for one acknowledgment without asking redundant questions.
5. **Given** the current brief has completed specialist review and the authorized user explicitly acknowledges it, **when** implementation is dispatched or retried, **then** the handoff identifies that acknowledged brief and its acceptance cases. Repeating the same acknowledgment does not create duplicate implementation work.

### User Story 2 - Let specialists challenge each other's assumptions (Priority: P1)

As a Quality Engineer, I want to challenge a PM brief and review the resulting changes so that my acceptance cases reflect agreed behavior, including relevant exceptions.

**Why this priority** — A scope decision can look clear to the author while leaving QA unable to tell whether a real outcome passes.

**Independent Test** — Give QA a proposal for exporting a report that omits what happens when there are no results. Verify QA raises the gap, PM revises the brief after the decision is resolved, and QA checks an observable case for the chosen behavior before the brief can be acknowledged for implementation.

**Acceptance Scenarios**

1. **Given** a proposed brief uses a vague success criterion or leaves a relevant failure case undecided, **when** QA reviews it, **then** QA identifies the affected requirement, explains what cannot be verified, and returns a concrete question or proposed case to PM through the request's collaboration.
2. **Given** a specialist identifies a contradiction or feasibility issue, **when** TEAM_LEAD coordinates the response, **then** the responsible role resolves it using authorized project evidence or TEAM_LEAD asks the user when the answer requires a new decision about intended behavior or scope. The finding shows its owner and resolution.
3. **Given** PM or the Business Analyst revises a disputed requirement, **when** QA reviews the revision, **then** QA updates the affected cases and identifies any gaps that still block readiness. The exchange can repeat until the blocker is resolved or reported to the user.
4. **Given** a prior acknowledgment and a new finding that would materially change scope, behavior, a constraint, or an acceptance outcome, **when** the change is proposed, **then** affected implementation pauses, the responsible reviewers revisit the changed decisions and cases, and TEAM_LEAD presents the revised brief for fresh acknowledgment. Unrelated eligible work can continue.
5. **Given** a required reviewer is unavailable or PM and QA still disagree on a blocking case, **when** the user checks the thread, **then** TEAM_LEAD identifies the outstanding review, its owner, and the next decision or action. The brief remains ineligible for implementation.
6. **Given** QA scores its proposed export tests 7 because the request omits what happens when there are no results, **when** TEAM_LEAD receives the response, **then** it records the score, asks what information QA needs to cover the case, and routes the gap to PM to check whether the authorized brief already answers it. If no authorized answer exists, TEAM_LEAD asks the user what the export should do and holds the affected work. When the user answers, PM revises the brief and QA updates its cases and decides whether its confidence score should change.
7. **Given** TEAM_LEAD challenges a bot's score without providing information that changes the basis for it, **when** the bot responds, **then** it can explain and stand by its assessment. The original score remains attributed to that bot. If the concern remains blocking, the affected work continues to wait with the next needed input visible.
8. **Given** a low-confidence response reveals a gap that requires several roles to revisit their work, **when** TEAM_LEAD coordinates the follow-up, **then** it assigns each step to the role responsible for the input or artifact. It may give its direct report, such as PM, guidance grounded in the authorized request. Other roles receive verified input from its source or through an attributed handoff.
9. **Given** the responsible roles reach a required decision beyond the user's instructions, **when** TEAM_LEAD escalates, **then** the thread shows the specific question, the decision owner, and the work waiting for the answer. A proposed answer from any bot leaves the blocker open. The user's answer is recorded and sent to the affected roles for revision and review.

### User Story 3 - Verify the team's collaboration in the harness (Priority: P1)

As a blueprint maintainer, I want repeatable request-through-handoff exercises that expose how agents handle ambiguity, so I can detect regressions in team judgment and in the implementation gate.

**Why this priority** — A successful delivery alone cannot show whether the team understood the request, incorporated QA feedback, or started with an acknowledged brief.

**Independent Test** — Run the same scenario set against the TEAM_LEAD workflow and inspect the recorded role exchanges, decisions, user replies, and implementation start attempts.

**Acceptance Scenarios**

1. **Given** a scenario with an ambiguous request and a seeded gap in a proposed acceptance case, **when** the harness runs the team through the request, **then** it checks that the specific gap was raised by a reviewer, a substantive answer changed the brief or cases, and the revised proposal was reviewed and acknowledged before implementation started.
2. **Given** scenarios with a contradictory constraint, an unavailable reviewer, a user correction, or an acknowledgment of an outdated proposal, **when** the harness attempts to start implementation while each blocker is open, **then** it reports whether the affected work stayed blocked and why. A premature implementation start fails the scenario even if the eventual delivery is correct.
3. **Given** an unambiguous request and a later revision scenario, **when** the harness evaluates both, **then** it verifies that the clear request advances after review and one acknowledgment, and that affected work in the revision scenario resumes after renewed review and acknowledgment.
4. **Given** comparable responses scored 7 and 8, **when** the harness runs the team workflow, **then** it observes a clarification for 7 based on the stated reason and no clarification triggered by the score of 8 alone. It verifies that a blocking finding stays open at 8 or above and that a below-8 score can remain after the team resolves the blocking concern and clears the existing readiness requirements.
5. **Given** one follow-up repeats the same input and asks for a higher score, and another supplies the missing decision, **when** the harness exercises both paths, **then** it observes that the first follow-up leaves the original assessment in place and the second gives the bot a concrete basis to improve its work and decide whether to revise its score.
6. **Given** one low-confidence gap can be resolved by authorized evidence and another requires a user decision, **when** the harness exercises both paths and attempts to advance dependent work, **then** it verifies the role handoffs, the source and authority of each answer, and that the second path stays blocked until the authorized user supplies the missing decision. It also checks that unsupported answers leave the blocker open.

### Edge Cases

- Silence, ambiguous assent, partial answers, and an explicit acknowledgment of a superseded brief leave the current proposal waiting. A clear reply such as “approved” can acknowledge a single current proposal when its intended reference is unambiguous.
- A user reply or review addressed to another request cannot fulfill the current request's gate. Reopening an existing thread preserves review history and the outstanding action.
- A chat-only question can be answered in the thread without creating implementation work or asking for acknowledgment.
- If the user withdraws the request while review is pending, TEAM_LEAD records the withdrawal and the request stops progressing toward implementation.
- A missing or out-of-range score, or a score below 8 without an actionable reason, prompts TEAM_LEAD to request a corrected response from the reporting bot. A corrected response remains attributable to its author and the inputs it assessed. Repeated messages with no material new information preserve the current assessment and the outstanding action.
- Silence, an incomplete answer, or a suggestion from a bot leaves a blocking user question open. If a proposed answer would exceed the current request, the team can describe it as an option for the user to decide.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** — TEAM_LEAD MUST keep intake, specialist review, clarifications, proposal revisions, acknowledgments, and handoff status associated with the originating request thread. Informational questions MUST be answerable without opening a delivery request. Open reviews and recorded decisions MUST remain available to authorized participants when the request is reopened.
- **FR-002** — TEAM_LEAD MUST use the user's messages and authorized project guidance to identify the intended outcome, relevant constraints, and consequential gaps. It MUST ask focused questions in the thread when the team's evidence leaves material alternatives open, explaining the practical difference. Settled answers MUST carry forward to subsequent rounds unless a new issue calls them into question.
- **FR-003** — PM MUST propose the outcome, scope, and decisions. The Business Analyst, when assigned, MUST turn them into observable requirements. Any participating specialist MUST be able to challenge an ambiguity, contradiction, untestable requirement, or feasibility concern within their expertise and record the affected item, reason, and requested clarification or correction.
- **FR-004** — Before implementation, QA MUST review the current requirements and proposed acceptance cases. It MUST map in-scope requirements to observable expected outcomes and cover relevant failure and boundary behavior. QA MUST return specific coverage gaps to PM or the Business Analyst and review the affected cases after a revision. The exchange MUST support additional rounds while a blocking gap remains open.
- **FR-005** — TEAM_LEAD MUST track findings to resolution, including the reporting role, affected item, responsible owner, and the evidence, revision, or user decision that resolves the finding. When evidence cannot settle a material question about user intent, TEAM_LEAD MUST bring the choice to the authorized user. Pending or unavailable required review MUST be visible with a reason and next action.
- **FR-006** — After required review is complete, TEAM_LEAD MUST present a readable, versioned work brief covering the intended outcome, scope, user-facing decisions, constraints, assumptions affecting the result, and acceptance cases. The authorized user MUST be able to acknowledge that brief as a whole, correct it, or withdraw the request through the originating thread. The team MUST retain the acknowledged revision with the user's acknowledgment. A withdrawal MUST end eligibility to start work on that request.
- **FR-007** — The team MUST be able to inspect authorized project context, draft requirements and acceptance cases, and conduct specialist reviews before acknowledgment. Implementation or other changes to project deliverables MUST wait until required reviews are complete, every blocking finding affecting the brief is resolved, and the authorized user explicitly acknowledges the current brief. This rule MUST apply to direct assignments, published workflows, and resumed or retried work. The handoff MUST identify the acknowledged brief and cases. Replaying a reply MUST NOT duplicate an assignment.
- **FR-008** — A material change to an acknowledged outcome, scope, decision, constraint, or acceptance case MUST pause affected implementation and require renewed review of the changed items and acknowledgment of the revised brief before affected work starts or resumes. Acknowledgment MUST apply to the specific request and revision presented. Independent eligible work MAY continue while the affected work waits.
- **FR-009** — The harness MUST exercise a clear request, an ambiguous request, PM–QA rework, conflicting specialist findings, missing required review, user correction, stale acknowledgment, and resumption after a material revision. Scenarios MUST give the participating roles realistic inputs and assess the findings and decisions they produce through the normal TEAM_LEAD workflow. Each scenario MUST define the expected finding or decision, the expected review and acknowledgment state, and whether implementation is eligible to start. Its result MUST show the observed role exchanges, brief revisions, user acknowledgments, and attempted or actual implementation starts relevant to the verdict. Missing required evidence or a premature start MUST fail the scenario.
- **FR-010** — Each bot, including TEAM_LEAD, MUST attach a self-assessed confidence score from 0 through 10 to each response it authors in the request workflow. The bot's domain model MUST represent the score and explanation with that response and associate them with the request and the brief or artifact revision assessed, where applicable. The score MUST reflect confidence in the quality and completeness of that response given the available input. Missing request information that limits the bot's work MUST be reflected in its assessment. A score below 8 MUST explain what limits confidence, how it affects the response, and what information, evidence, or feedback could improve the work if the bot can identify it. An explanation MAY accompany a score of 8 or higher. The confidence assessment MUST be visible alongside the response to authorized thread participants.
- **FR-011** — For each score below 8, including its own, TEAM_LEAD MUST start or continue a clarification in the originating thread based on the explanation. It MUST identify what could improve the work and who can provide it. TEAM_LEAD MUST route evidence, unanswered questions, and rework according to FR-014 and FR-015. It MAY challenge the assessment with focused questions about the bot's reasoning. It MUST request correction of a missing or invalid score or a missing or non-actionable explanation below 8. The reason behind the score determines whether affected work is blocked under the existing readiness requirements. A score of 8 or higher leaves those requirements in effect.
- **FR-012** — The harness MUST cover the threshold, a low QA score caused by missing request detail, a low score without an actionable explanation, a challenge on unchanged input, and follow-up with substantive new input. It MUST record the bot's score and explanation, TEAM_LEAD's response, whether new input reached the bot, and the resulting assessment and readiness decision.
- **FR-013** — The reporting bot alone MUST decide whether to revise its assessment of the work. It MUST be able to explain and retain its score when challenged, including after receiving new input. Reassessment MUST have a materially different basis, such as a clarified request, new evidence, revised work, or substantive feedback identifying an overlooked issue. TEAM_LEAD and other participants MUST NOT override the score, pressure the bot to reach a target score, or request repeated reassessment on unchanged inputs. When the bot revises its assessment, it MUST record what changed and preserve the original assessment in the thread.
- **FR-014** — TEAM_LEAD MUST coordinate any additional evidence gathering, specialist review, and rework needed to address a low-confidence finding. It MUST assign follow-up to the roles responsible for the affected decisions or artifacts and preserve the source of inputs it relays. TEAM_LEAD MAY originate substantive guidance for a bot only when it is that bot's direct line manager, such as for PM, and only within the boundaries of the user's request and confirmed decisions. Each bot MUST ground facts and answers in the user's instructions, confirmed decisions, or authorized evidence that applies within those boundaries. Bots MAY offer labeled options for the user to decide. Bots MUST NOT invent facts or treat an unconfirmed option, assumption, or scope change as settled input.
- **FR-015** — When the responsible roles cannot resolve a required input within the user's authorized boundaries, TEAM_LEAD MUST escalate the unresolved question to the authorized user in the originating thread. The question MUST state the missing fact or decision, why it matters, and which work depends on it. TEAM_LEAD MUST keep affected work blocked until the authorized user supplies a sufficient answer and MUST record its source and route it to the roles that need to revise their work. Changes to an acknowledged brief follow FR-008. Independent eligible work MAY continue.

### Key Entities *(include if feature involves data)*

- **Work Brief** — A request's proposed outcome, scope, decisions, constraints, assumptions, and acceptance cases at a particular revision.
- **Review Finding** — A specialist's concern about a requirement, decision, or case, with its reason, owner, blocking status, and resolution.
- **Bot Confidence Assessment** — A bot's self-reported score and accompanying explanation for a specific response, linked to the request and relevant input revision. The reporting bot may issue a follow-up assessment that identifies its changed basis and preserves the earlier assessment in the thread.
- **Acceptance Case** — The conditions, action, and observable expected result tied to an in-scope requirement or relevant exception.
- **User Acknowledgment** — The authorized user's explicit acceptance of a particular work brief revision within the originating request thread.
- **Harness Scenario Result** — The expected and observed behavior of the team across discovery, review, user acknowledgment, and implementation eligibility.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** — Across the ambiguous-request, conflict, unavailable-reviewer, correction, and stale-acknowledgment harness scenarios, zero affected implementation starts occur while the brief has an outstanding blocking finding, incomplete required review, or missing current acknowledgment.
- **SC-002** — In a PM–QA rework scenario with a seeded ambiguity and a missing exception, QA raises both issues and verifies the revised cases. Every requirement in the acknowledged brief has at least one case with an observable expected result.
- **SC-003** — In the clear-request scenario, implementation becomes eligible after required review and one explicit acknowledgment, with zero clarification questions about settled requirements. In the material-revision scenario, affected work resumes only after review and acknowledgment of the revised brief.
- **SC-004** — At least four of five project members can use a pending request thread to identify the decision or review holding up work, who needs to act next, and what they are being asked to acknowledge, within one minute and without assistance.
- **SC-005** — Every harness verdict includes evidence sufficient to determine whether the expected challenge was raised, how it was resolved or left pending, and whether implementation started at the permitted point.
- **SC-006** — In the confidence harness scenarios, every score below 8 with an actionable reason leads to clarification of the stated gap, a score of exactly 8 on its own triggers zero score-based clarifications, and every missing explanation below 8 results in a request for correction. Challenges on unchanged input produce zero forced reassessments or score overrides. When missing input is supplied, the harness shows what the bot could improve and whether the bot chose to keep or revise the score.
- **SC-007** — In the escalation harness scenarios, every supplied answer has an authorized source, all required decisions beyond the current request appear as blocking questions to the user, and zero dependent steps advance on invented facts, unconfirmed bot proposals, or incomplete user answers. After the authorized user supplies a sufficient answer, the harness shows the affected roles receiving it and resuming eligible review.

## Assumptions

- The first iteration covers the software-development team and builds on the existing [TEAM_LEAD request threads and specialist replies](../003-coordinate-team-lead-threads/spec.md). PM and QA are required reviewers for implementation requests. TEAM_LEAD brings in the Business Analyst, Delivery Lead, Architect, or other specialists when the request needs their expertise.
- The project member authorized to confirm the request may acknowledge all decisions in a brief with one explicit reply. Routine delivery choices can follow established project guidance within the acknowledged scope. Any choice that alters the agreed behavior, scope, constraints, or acceptance cases goes back to the user.
- Existing project permissions determine who can see the thread, contribute evidence, and acknowledge work. Merge and deployment approvals continue to follow the [existing release and coordination rules](../003-coordinate-team-lead-threads/spec.md).
