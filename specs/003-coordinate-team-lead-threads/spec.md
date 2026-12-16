# Feature Specification — Coordinated TEAM_LEAD Threads

**Created** December 12, 2026

**Status** Draft

**Input** Give each top-level TEAM_LEAD message a Slack-style thread that can drive independent work. Have a coordinator resolve collisions when threads need to merge into the same codebase or deploy to the same environment.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run separate requests in parallel (Priority: P1)

As a project member, I want each top-level TEAM_LEAD message to start its own thread so I can submit a second request while the first is underway and follow each request where I posted it.

**Why this priority** — Members can manage several requests in one conversation without mixing their instructions or waiting for each request to finish.

**Independent Test** — Post two unrelated requests, leave one waiting on a clarification, and complete the other. Reopen the conversation and verify each thread shows its own history and outcome.

**Acceptance Scenarios**

1. **Given** a project member can submit work, **When** they post two unrelated top-level requests, **Then** each request has a distinct thread and both can make progress during the same period.
2. **Given** two active threads, **When** the member answers a clarifying question in one thread, **Then** it updates that thread's context and waiting decision, and the other thread retains its own scope and state.
3. **Given** a top-level message that only asks a question, **When** TEAM_LEAD handles it, **Then** the answer appears in that thread and no delivery work starts.
4. **Given** an active thread uses shared project guidance and explicitly references an authorized decision from another thread, **When** TEAM_LEAD uses the decision, **Then** its source is visible to authorized members, and the rest of the referenced thread stays outside the working context.
5. **Given** work continued while the member was away, **When** they reopen the thread, **Then** its replies, work status, decisions, and results are available there subject to existing access controls.
6. **Given** the Team Lead needs a specialist, **When** it asks that specialist to do something, **Then** the assignment and the named specialist's reply appear as messages in the original thread. The Team Lead uses the reply, thread context, and authorized project knowledge to choose its next action.
7. **Given** QA has no automated test harness for the requested behavior and has access to an authorized browser and test target, **When** the Team Lead asks QA to exercise the feature manually, **Then** QA follows the interaction in the browser and reports what it tried, what it observed, and any blocker. The Team Lead decides whether to close the request, ask a follow-up, or revise the approach.

### User Story 2 - Integrate changes from concurrent threads (Priority: P1)

As a team member, I want a coordinator to resolve shared-code collisions so each thread can prepare changes independently and the shared codebase retains the outcomes already integrated.

**Why this priority** — Work can proceed in parallel only if integrating one change preserves other accepted work.

**Independent Test** — Prepare two candidates from the same starting state. Integrate the first, then try to integrate the second. Verify that it is checked against the latest shared state, and that unresolved conflicts hold only the affected work.

**Acceptance Scenarios**

1. **Given** two threads preparing changes for the same codebase, **When** both are active, **Then** each thread's draft changes and verification results remain attributable to that thread, and either candidate can be revised without changing the other's draft.
2. **Given** two ready candidates from the same starting state, **When** one lands first, **Then** the coordinator checks the other against the updated shared state and requires the resulting change to preserve the first outcome and pass applicable checks before integration.
3. **Given** two changes cannot be combined without deciding between competing requirements, **When** the affected change reaches integration, **Then** the coordinator records the conflict, asks for an authorized decision, and holds only the steps that depend on that decision. Unrelated work continues.
4. **Given** one thread explicitly depends on a result from another, **When** that result is pending, **Then** the dependent step shows what it is waiting for and can resume when the required result is available. Independent steps remain eligible to proceed.

### User Story 3 - Deploy to a shared environment safely (Priority: P1)

As a release approver, I want the coordinator to account for what is already deployed before releasing another thread's changes so that later releases preserve earlier verified outcomes.

**Why this priority** — Deploying a candidate prepared against an older environment state can undo changes that another thread has already shipped.

**Independent Test** — Prepare two releases for one environment, deploy the first, then try to deploy the second from an older state. Verify the stale release is held and the replacement can ship only with matching evidence and approval.

**Acceptance Scenarios**

1. **Given** two threads have releases ready for the same environment, **When** either begins deploying, **Then** the coordinator holds the other deployment until it can confirm the first attempt's outcome and the current environment state. Preparation for the other release can continue.
2. **Given** a pending release would undo an earlier verified outcome, **When** the coordinator checks it against the current environment, **Then** deployment is held until an updated candidate preserves that outcome or an authorized decision explicitly permits its removal. A changed candidate or target requires applicable verification and fresh approval.
3. **Given** a deployment was interrupted and its outcome is uncertain, **When** work resumes or another thread requests deployment to the same environment, **Then** the coordinator confirms the current state before retrying or permitting the next deployment. The affected threads show the reason for the hold.
4. **Given** an authorized release, **When** deployment and post-deployment verification succeed, **Then** the originating thread records the deployed candidate, environment, and verification result before reporting the release complete.

### Edge Cases

- A repeated submission of the same top-level message resolves to the same thread. Two intentionally separate messages with identical text remain distinct requests.
- If another update changes the shared codebase or environment after a candidate was checked, the affected operation must be checked again against the new state before proceeding.
- If the coordinator detects a circular dependency, affected threads show the cycle and the decision needed to break it. Independent steps remain eligible.
- If an integration or deployment fails or its outcome is unknown after an interruption, the coordinator reconciles the current shared state before retrying or releasing a conflicting operation.
- If a member cannot access a referenced thread or its evidence, any visible blocker explains what the member can act on within their permissions.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** — OpenBot MUST give each top-level message in an authorized TEAM_LEAD conversation one durable thread. Replies MUST stay associated with that thread. Redelivery of the same message MUST preserve a single thread and work intake.
- **FR-002** — TEAM_LEAD MUST use the root message and replies as the thread's working context. It MAY apply authorized shared project guidance and explicitly reference specific authorized cross-thread inputs with a visible source. Other threads' messages MUST stay outside the working context by default.
- **FR-003** — TEAM_LEAD MUST handle informational messages within their thread. For actionable requests it MUST associate resulting work, questions, decisions, status, and outcomes with the thread where the request originated. Members MUST be able to reopen the thread and see that history within existing permissions.
- **FR-004** — OpenBot MUST allow eligible work from multiple threads to run concurrently within available capacity. Each thread MUST be able to prepare and verify its own candidate with changes and evidence attributable to that work. A wait, failure, or revision in one thread MUST hold another thread's step only when that step depends on the affected result or shares the affected operation.
- **FR-005** — OpenBot MUST identify a coordinator responsible for decisions about overlapping work on shared project resources. The coordinator MUST record the affected threads and resource, the dependency or collision, the next action or required decision, and the resolution. Authorized members MUST be able to see how those decisions affect their thread.
- **FR-006** — The coordinator MUST confine coordination holds to affected steps. It MUST allow independent work to continue and order, combine, or defer conflicting steps as needed. If preserving accepted outcomes requires a change to scope, a priority decision, or additional authorization, the affected step MUST wait for an authorized decision. Once the blocker clears, the existing work MUST be eligible to resume.
- **FR-007** — Before merging into a shared codebase, the coordinator MUST check the candidate against the latest accepted state and confirm that the combined result preserves previously accepted outcomes, subject to explicitly authorized changes. A changed candidate MUST pass applicable checks before integration. If the shared state changes before integration takes effect, the coordinator MUST recheck against that state.
- **FR-008** — The coordinator MUST prevent overlapping deployments to the same environment. Before deployment it MUST check that the candidate preserves the outcomes of prior verified releases in the current environment, subject to explicitly authorized changes. Deployment MUST use matching verification and approval for the exact candidate and target under the existing release rules. A changed candidate or target MUST receive applicable verification and fresh approval.
- **FR-009** — After failure, interruption, or retry, OpenBot MUST retain thread and coordination history and reconcile any uncertain shared operation before retrying it or allowing a conflicting operation. A retry of the same approved operation MUST preserve a single external outcome. Release completion MUST include post-deployment verification evidence.
- **FR-010** — Thread context, cross-thread references, coordination records, and status MUST respect existing project, artifact, and role permissions. The coordinator MUST act within existing authorization and approval requirements.
- **FR-011** — Ordinary work MUST advance through messages in the originating thread. The Team Lead addresses a specific project bot and states the task. The thread shows the assignment, who sent and received it, and the specialist's reply, including a result, question, or blocker.
- **FR-012** — The Team Lead MUST receive specialist replies as context for its next decision. It chooses the next action from the observed result, the goal, and authorized project knowledge. It can ask another question, change the approach, delegate to a different specialist, or report the outcome.
- **FR-013** — The Team Lead MUST be able to request manual verification when the available tools fit the task. A QA bot with browser access can perform the requested interaction and report its observations. If the required access or tool is missing, it reports the blocker in the thread.
- **FR-014** — Shared merges and deployments requested from a thread MUST still satisfy the coordinator's resource checks, evidence requirements, and approvals. The outcome or blocker appears in the same thread.
- **FR-015** — The Team Lead MUST treat a matching published workflow as the default starting path for a new actionable message. The Lead can continue along that path or revise the next step based on the discussion and observed results.
- **FR-016** — Specialist assignments and replies MUST be able to carry a readable summary, typed records from the participating roles' data models, and references to exact artifact revisions. The Team Lead can use the structured values in its next decision. Artifact access is checked when shared and when the exchange is read.
- **FR-017** — QA can report individual scenarios, execution method, observed behavior, and coverage gaps. The application derives coverage counts from the reported scenarios. Conversational observations retain their provenance and are distinct from the evidence required for shared integration or deployment.

### Key Entities *(include if feature involves data)*

- **TEAM_LEAD Thread** — A top-level message, its replies, and any resulting work, decisions, status, and outcome.
- **Candidate** — A thread's proposed change, its starting state, and the evidence for the specific version being considered for integration or release.
- **Shared Resource** — A codebase or deployment environment with a current state and a history of accepted changes or verified releases.
- **Coordination Record** — The affected threads and resource, observed dependency or collision, decision or required action, and outcome.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** — In a trial with three independent requests and available capacity, all three show overlapping work. After one is held for clarification, the other two reach their expected outcomes. Every reply, decision, and result appears in its originating thread.
- **SC-002** — In two shared-code trials, one with compatible changes and one requiring a scope decision, the compatible changes both appear in the accepted codebase. The incompatible change is held until an authorized decision, and independent work proceeds during the hold.
- **SC-003** — In a shared-environment trial with two releases and one candidate prepared against an older state, zero stale deployments take effect and zero verified outcomes are unintentionally reverted. Both releases are visible in the final environment once a valid, approved candidate is deployed.
- **SC-004** — In interrupted merge and deployment trials, every affected thread recovers its history and displays the correct waiting or completed state. Retrying the same operation produces zero duplicate external outcomes.
- **SC-005** — In a usability trial, at least 4 of 5 project members can find a thread's latest outcome or identify its blocker and next action within one minute without assistance.
- **SC-006** — In a browser verification trial without an automated test harness, the thread contains the Lead's task message, QA's observed browser result, and the Lead's follow-up based on that result. Another thread can continue during the exchange.

## Assumptions

- A top-level message starts a thread. A reply supplies context to the existing thread. Members start a separate top-level message when they intend a new independent request.
- Thread isolation covers conversation context, work state, and draft changes. Existing project-wide guidance and authorized shared artifacts remain available. Cross-thread dependencies are explicit when work genuinely needs another thread's result.
- Coordination is an operational responsibility with the existing authority of the participating roles. Decisions that change scope, priorities, or release authorization go to the appropriate authorized person.
- This feature builds on the existing [Team Lead conversation and release workflow](../001-business-operations-platform/spec.md). The scope is TEAM_LEAD work and coordination over its shared codebases and environments.
