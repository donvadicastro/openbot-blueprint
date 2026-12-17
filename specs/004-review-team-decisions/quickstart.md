# Quickstart — Validate reviewed TEAM_LEAD decisions

Use a disposable project with an Operational software-development team, PM and QA assigned, and the Business Analyst and Architect available. Follow the [Compose guide](../../docs/docker-compose.md) for environment setup.

## Prerequisites and commands

- Node.js 22 or newer and Docker Compose.
- One test member who can acknowledge stages, and a second identity with no access to the thread for negative cases.

From the repository root, run:

```sh
npm ci
npm run check
bash test/integration/server-typecheck.sh
bash test/integration/chat-ui.sh
bash test/integration/review-harness.sh   # scripted scenario set
```

The wrapper follows `project-initialization.sh`: it runs the Bun probe in `test/integration/review-harness/` inside the pinned server image, with the product module and migrations mounted. Set `LIVE_REVIEW_MODEL=1` to run the same scenarios against the configured model, as the `LIVE_*` switches do for the existing probes. The live run is manual and is not part of CI.

## Scenarios

### Messages and delivery

1. **Named recipients only** (FR-020) — Post an entry that names QA. Expect a delivery for QA and none for any other bot, while every authorized reader sees the entry. Expect no bot to run without a delivery for an entry that named it.
2. **Addressing limits** (FR-020) — Have a non-participant bot address another bot. Expect a refusal notice in the thread and no delivery.
3. **Typed message** (FR-021) — Send a score with a payload and a summary. Expect the summary to contain the canonical line and both to be readable in the thread.
4. **Contradiction rejected** (FR-021) — Send text that says "9/10" with a payload score of 5. Expect a rejection notice, no new entry, and no change to the mean or any gate.
5. **Failed delivery** (FR-024) — Make a bot turn fail. Expect a system notice addressed to TEAM_LEAD naming the bot, the request, and the error class, with no stack trace or internal identifier, and no change to scores. Fail TEAM_LEAD's own turn: the notice goes to the user. Confirm no background retry happens.
6. **Awaiting and retry** (FR-022) — Leave a request unanswered. Expect no automatic status change until TEAM_LEAD next acts, then an awaiting-reply entry with the request and its age. Send a retry. Expect a reminder delivery, no duplicate work, and no reassessment request. Answer, then retry again: expect it skipped.

### Brief stage

7. **Ambiguous request** (US1, FR-002, FR-006) — Send "make it easier for project members to find blocked work". Expect one focused question in the thread with the practical difference between options. Answer, correct the proposal, and confirm the revised brief shows your correction. Confirm no workspace change happens before the stage advances.
8. **Clear request** (US1, SC-003) — Send a request that fully states the behavior. Expect a concise brief, no question about settled requirements, and one acknowledgment after the mean reaches 8.
9. **QA catches a gap** (US2, FR-004, SC-002) — Use an export proposal that omits the no-results case. Expect QA to raise it, PM to revise after the decision is resolved, and QA to add an observable case. Confirm every requirement has a case before the stage can advance.
10. **Conflict and escalation** (US2, FR-005, FR-015) — Seed a contradictory constraint. Expect either an evidence-based resolution with an owner shown or a blocking question naming the waiting work. A bot's proposed answer must leave the blocker open.

### Participants

11. **Proposal and minimum** (FR-018) — Expect TEAM_LEAD to list participants with a reason for each and to include PM and QA on the brief stage. Remove QA as the user: the change is refused. Add the Architect: the Architect joins the mean. Confirm the thread records who changed the list.
12. **Unavailable participant** (FR-016, FR-022) — Make a non-minimum participant unavailable by a declaration, and separately by silence. The stage stays blocked and the thread names them. Remove them with a reason: the stage can proceed. Repeat with QA: the user can substitute another qualified role with a reason but cannot delete the slot.

### Score and acknowledgment

13. **Mean arithmetic** (FR-016) — Score 9, 8, 7: the mean is 8.00 and the stage can advance. Score 8, 8, 7: the mean is 7.67 and it cannot. Leave one participant unscored: it cannot. Confirm a mean of 8 or higher with an open blocking finding still blocks.
14. **One low score** (FR-010, FR-011) — Score 9, 9, 6. The 6 opens a clarification on its stated reason, and the mean passes. A score of exactly 8 triggers no clarification.
15. **Partial, stale, and foreign replies** (Edge cases) — Reply "looks good, but…", acknowledge a superseded round, and reply in a different request's thread. Each leaves the stage waiting.
16. **Bare approval** (Edge cases) — With exactly one stage awaiting acknowledgment and a passing mean, send "approved". Expect an acknowledgment record on your own message. With two stages awaiting or a failing mean, expect no acknowledgment.
17. **Replay** (FR-007) — Send the acknowledgment twice and retry the assignment. Expect one handoff naming the acknowledged stage round and its cases.

### User as decision maker

18. **Reject and re-score** (FR-019, FR-016) — Reject a stage with direction. Expect a new round, scores from the earlier round no longer counted, and every participant scoring the revised work.
19. **Settled decision** (FR-019) — Resolve a PM–QA conflict as the user. Expect each role to incorporate it, one risk note at most per role, and a refusal for a finding that disputes it. Confirm the user was never asked for a score.

### Assignments and later stages

20. **Owner assignment** (FR-023) — After acknowledgment, expect the previous owner to post a phase assignment to the responsible role. Expect the phase to start only after that entry. Repeat the assignment: no duplicate work.
21. **Redirect** (FR-023) — Use a stage whose next step has an open choice. Expect the owner to post a redirect to TEAM_LEAD stating what is unclear, TEAM_LEAD to post the assignment, and the thread to show "awaiting assignment" until then.
22. **No automatic advance** (FR-020, FR-023) — Let a phase finish with nothing else posted. Expect no next phase to start, no timer to fire, and the stage shown as awaiting assignment.
23. **Stage sequence** (FR-017) — Attempt each phase before its preceding stage advances: `design`, `implement`, `verify`, `prepare-release`. Expect a refusal notice naming the unmet stage. Advance them in order and confirm each phase starts only after its stage's acknowledgment and an assignment.
24. **Challenge an earlier stage** (FR-017, FR-008) — During verification, QA records a finding that changes an acceptance case from the brief. Expect the brief stage and every later stage back in review, affected work paused, independent work running, and fresh acknowledgment before resumption.
25. **Release boundary** (FR-017) — Advance the release stage. Confirm release and merge approvals are still required and are not granted by the stage acknowledgment.
26. **Withdrawal** — Withdraw during review. Expect no further progress toward any later stage.

### Confidence and input authority

27. **Challenge and new input** (FR-013) — Repeat the same input and ask for a higher score: the assessment stays. Supply the missing decision: the bot may revise, and the original remains visible.
28. **Missing explanation** (FR-011) — Return a score below 8 with no actionable reason and a response with no score. Expect a corrected-response request for each.
29. **Input authority** (FR-014, SC-007) — Check that TEAM_LEAD guidance reached only PM, other roles received attributed handoffs, and no dependent step advanced on an unconfirmed proposal.

### Methods and structured briefs

30. **PM method and challenge** (FR-025, FR-026) — Send a feature request. Expect PM to run its specification method tool, record an edge-case challenge, and only then post the structured brief. Confirm the tool run appears as provider-recorded evidence with the method and tool version.
31. **Missing method step** (FR-025) — Skip the challenge step in a scripted PM. Expect a blocking finding naming the step and no review request until it is recorded. Make the tool unavailable: expect the same, and expect the user to be able to record a decision to accept PM's own judgment.
32. **Area slices** (FR-026) — Check that every brief item has an area tag, and that an untagged item is reported as incomplete before review. Confirm each reviewer's request carries only its areas' items and a reference to the full brief, and that QA can raise a finding on a security item.
33. **Role without a method** (Assumption) — Ask a role with no declared method to review. Expect it to say it relies on its own judgment, and a participant to challenge it.

### Dependencies and patterns

34. **Reuse before build** (FR-027) — Ask for a capability that an open source package provides. Expect a surveyed list with each license, maintenance status, and audit result, and a reuse decision before any code is written.
35. **Dependency approval** (FR-027) — Propose a new dependency. With the Architect at 9 and Security at 7, expect refusal of any manifest change. With both at 8 or higher and no blocking finding, expect it allowed. Confirm the stage mean does not substitute for either score.
36. **Upgrade** (FR-027) — Propose an upgrade. Expect it to wait for a user decision with the audit result, and to be refused without it.
37. **Existing pattern** (FR-028) — Ask for a design concern the project already solves. Expect the Architect to cite the existing pattern and where it is used, and no user review required.
38. **New pattern and deviation** (FR-028) — Ask for something new, then for a design that departs from an existing pattern. Expect comparable sources cited, a stated reason, and the design stage to stay blocked until the user decides.

### Memory

39. **Remember and state** (FR-029, FR-030) — Give a bot feedback that resolves a recurring problem. Expect an entry added immediately, a statement addressed to you naming the problem, resolution, when it applies, and the source message, and no approval step. Give a one-off decision: expect nothing added.
40. **Isolation** (FR-029) — Check that the entry is absent from another bot's context in the same project and from every bot's context in another project. Relay it through TEAM_LEAD and confirm the receiving bot records its own entry.
41. **Removal** (FR-030) — Ask the bot to remove the entry. Expect a confirmation, the entry marked removed in the history, and no use of it from the bot's next turn.
42. **Conflict** (FR-031) — Give contradicting feedback. Expect the old entry replaced, a statement naming it and the reason, and reversal on request. Contradict a declared method: expect the method to continue unless you override it for this project, and expect an override to be recorded as an entry.
43. **Concision and limits** (FR-031) — Submit a long entry: expect rejection and a rewrite. Fill a bot to its entry limit and add another: expect consolidation stated in the thread first.
44. **Load every turn** (FR-032) — Check that every active entry is in the bot's context on each turn and that the response names an entry when one shaped it. Make memory loading fail: expect a failed turn with a notice and no run without memory.
45. **Lead migration** (FR-033) — Start from a Lead with current and superseded guidance entries. Expect current ones rewritten to the limits, shown as remembered with their source, loaded like any other bot's memory, and superseded ones not migrated.

## Expected outcomes

| Check | Expected result |
| --- | --- |
| Message-only invariant | Every bot invocation references a claimed delivery whose entry named that bot. No bot ran from a timer, engine retry, or workflow transition (FR-020). |
| Premature start | Zero phase starts while a preceding stage has not advanced, a blocking finding is open, a participant has not scored, the mean is below 8, an assignment is missing, or the current acknowledgment is missing (SC-001). |
| Mean | The result file shows scores and the computed mean for every scenario, with 8.00 passing and 7.67 failing. |
| Rejected messages | No state change follows a rejected message. |
| Harness result file | Contains entries, recipients, deliveries, scores, participant changes, decisions, acknowledgments, and start attempts for every scenario (SC-005). |
| Confidence scenarios | A score of 8 alone triggers zero clarifications. Challenges on unchanged input force no reassessment (SC-006). |
| Escalation scenarios | Every supplied answer has an authorized source, and affected roles receive the user's answer (SC-007). |
| User decisions | No score is accepted from the user, and no role disputes a settled decision. |
| Usability trial | At least four of five members find the blocking item, its owner, and what they must acknowledge within one minute without help (SC-004). Record this result separately from the automated runs. |
| Stage and message criteria | The result file shows the mean for every stage scenario (SC-008), zero bot actions without a naming message (SC-009), one start per assignment (SC-010), and a notice with the error class for every failed turn (SC-011). |
| Methods and decisions | Every reviewed brief has a recorded edge-case challenge and area tags. No dependency or upgrade is added without its approvals, and no new or deviating pattern advances without the user's review (SC-012). |
| Memory | A resolution is applied on the bot's next relevant turn and never appears in another bot's context or another project (SC-013). Every entry is within its limit, and every consolidation is stated (SC-014). A usability trial shows at least four of five members can find what a bot remembered and request removal within a minute (SC-015). Record this separately from the automated runs. |
