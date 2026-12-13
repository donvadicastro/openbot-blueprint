# Feature Specification: Simplify Team Workflows

**Feature Branch**: `main` (current branch)

**Created**: 2026-12-12

**Status**: Draft

**Input**: Simplify the Team experience with worker readiness icons, natural conversation with the Team Lead, visible assignments prompted by requests or monitored changes, and a strategy that adapts to available artifacts and access. Refresh the project interface around a single Team Lead conversation, project details, and a compact Projects menu with on-demand creation and archive access. Simplify the Bots menu with on-demand creation and direct access to individual bots. Carry decisions and feedback forward as concise project knowledge.

## Clarifications

### Session 2026-12-12

- Q: Should authorized members be able to scroll back to messages older than 24 hours in the project's Team Lead chat? → A: Yes. Older messages stay accessible in the same chat. The rolling 24-hour limit applies to raw messages included automatically in the Team Lead’s context.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See which workers are ready (Priority: P1)

As a project owner, I want to scan a list of worker icons during setup and open details for an individual worker when I need them.

**Why this priority**: Owners need to know who is ready and where their help is needed before work begins.

**Independent Test**: Bootstrap a project with a configured roster and exercise pending, ready, warning, and blocked startup results. Open each worker by click and keyboard.

**Acceptance Scenarios**:

1. **Given** a new project is being initialized, **When** the owner opens Team, **Then** the list contains one icon for every configured worker and each ring reflects that worker's current initialization state.
2. **Given** one worker passes all checks, one has a non-blocking issue, one is blocked, and one is still initializing, **When** the owner scans the list, **Then** the rings show green, yellow, red, and neutral progress respectively, with the states also distinguishable without color.
3. **Given** a worker has a warning or blocker, **When** the owner clicks or activates its icon with the keyboard, **Then** they see the status, affected checks, and any known corrective action. The list starts with worker details collapsed.
4. **Given** all workers have passed their checks without warnings and shared prerequisites are ready, **When** initialization finishes, **Then** every ring is green and the project is Operational. A non-blocking warning can coexist with Operational status when every existing readiness gate is satisfied.

### User Story 2 - Open a project and continue with its Team Lead (Priority: P1)

As a project member, I want each project to open straight into its Team Lead chat, with project details one action away. I want to continue the discussion in plain language and have the Lead remember earlier decisions without needing to restate them.

**Why this priority**: The Projects menu gives members a quick way to open or create a project and to find archived projects when needed. The project chat is where members return to request work, make decisions, and see results.

**Independent Test**: Start with archived and non-archived projects. Check the default menu, open and leave the archive view, then create a project from the header. Access details from the Team Lead chat, request work in everyday language, and verify assignment visibility for both delivery paths. Reopen a project with messages and decisions older than 24 hours and verify chat scrollback, the context cutoff, and recall of relevant decisions.

**Acceptance Scenarios**:

1. **Given** an Operational project, **When** a member describes a desired outcome, **Then** the Team Lead responds in plain language and handles scope questions, approvals, progress, and results in the main conversation. The member can complete the request without naming a workflow or manipulating workflow records.
2. **Given** the Team Lead is ready to delegate, **When** it issues an assignment in the main conversation or through the team's internal messaging, **Then** the main conversation records the assignee, task, and reason by the time work starts. Subsequent progress and results can be traced back to that assignment.
3. **Given** a conversation contains a status question without a request for new work, **When** the Team Lead answers using available context, **Then** no new assignment starts.
4. **Given** a proposed action needs a consequential decision, approval, or permission, **When** the Team Lead considers that action, **Then** it explains what is needed in the conversation and the action waits until the applicable condition is met.

5. **Given** two projects in the project list, **When** a member opens either project, **Then** it opens that project's Team Lead chat directly. The project name, chat, and project details have clear visual hierarchy. The member can open project details in one action and return to the same chat position. The project offers a single ongoing conversation, with no conversation picker or new-chat control.
6. **Given** a project chat contains messages older than 24 hours, **When** an authorized member scrolls back, **Then** they can read those messages in the same chat. **When** the Team Lead responds to a new message, **Then** automatically supplied raw messages come from the previous 24 hours and relevant durable guidance can come from any date.
7. **Given** a member gives actionable feedback or confirms a project decision, **When** the Team Lead handles it, **Then** it records a concise, reusable entry. A later correction supersedes the current entry and any affected guidance, preserving its source and revision history.
8. **Given** an older decision is relevant to the current request and unrelated old feedback is also stored, **When** the Team Lead responds, **Then** it applies the decision and omits unrelated feedback from context. An eligible older decision can inform the answer without reopening a closed assignment.
9. **Given** reusable feedback calls for a change to a project rule or skill, **When** the Team Lead records the feedback, **Then** it updates the applicable guidance if authorized. If approval is required, it records the proposed update and keeps the current rule or skill in effect until approval.
10. **Given** a member uses a narrow display or navigates by keyboard, **When** they switch projects, read chat, open details, and open worker status, **Then** text remains readable, focus is visible, and each action is reachable without horizontal page scrolling.

11. **Given** a member can create projects, **When** they activate the **+** icon in the Projects header, **Then** a compact creation flow asks for the project name. On success it opens the new project’s Team Lead chat, where the existing setup flow continues. The default project list has no expanded creation form.
12. **Given** a member can access both archived and non-archived projects, **When** they open Projects, **Then** only non-archived projects appear. When they activate the **Show archived projects** icon, the view shows only their archived projects, with a clear indication that it is the archive view and an action to return to the default list. An archived project opens its existing Team Lead chat and details for authorized review.
13. **Given** a member navigates the Projects header by keyboard, **When** they focus a header icon, **Then** they can identify and activate the action. The icon also provides a short hint on hover and focus, and the archive control conveys its active state without relying on color.

14. **Given** a member can create bots, **When** they activate **+ Create bot** in the Bots header by pointer or keyboard, **Then** the bot creation flow opens directly. After successful creation, the bot appears in the menu for members who can access it.
15. **Given** a member can access existing bots, **When** they open the Bots menu, **Then** selecting a bot opens that bot directly. The menu provides no separate all-bots page. A member without bot creation permission can still open any bot they are authorized to access.
16. **Given** a newer OpenBot revision compatible with the product's existing behavior, **When** a maintainer updates the revision and adjusts any changed theme integration points, **Then** the same project theme renders and the Projects and Bots menus, Team Lead chat, project details, and worker readiness controls pass the same interaction and accessibility checks.

### User Story 3 - React to declared changes (Priority: P2)

As a project owner, I want each worker to declare which changes it watches and the Team Lead to decide whether a matching change calls for work, so the team remains idle between relevant changes and requests.

**Why this priority**: Monitoring can surface useful changes while keeping the reason for every assignment visible.

**Independent Test**: In a ready project, compare an idle period, changes outside declared interests, and matching file, metric, and queue changes. Repeat one matching event and revoke access to another monitored source.

**Acceptance Scenarios**:

1. **Given** a project roster, **When** an authorized member opens a worker's details, **Then** they can see its declared interests, including their source, scope, and qualifying change, or an explicit declaration that it watches no sources.
2. **Given** an Operational project, **When** no user requests work and no authorized change matches a declaration, **Then** no new operational work starts.
3. **Given** a permitted change matches an active interest, **When** the Team Lead determines that the change warrants a response, **Then** it requests the work and records the triggering change in the main conversation before the assignee starts. A matching change can also be evaluated without issuing an assignment.
4. **Given** a worker reports an event or hands off a result, **When** another worker would need to act, **Then** that next assignment requires a request from the Team Lead. Repeated delivery of the same event cannot start the same assignment twice.

### User Story 4 - Adapt the strategy as project access changes (Priority: P2)

As a project member, I want the Team Lead to choose a workable build and verification strategy from the artifacts and access actually available, and update it when I provide new information.

**Why this priority**: Teams can make progress with sandbox access and take advantage of additional environments and evidence as they become available.

**Independent Test**: Run the same build-and-verify request in a sandbox-only project and a project with an authorized development deployment target. During an active request, grant metrics access and verify that the Team Lead updates the remaining verification work.

**Acceptance Scenarios**:

1. **Given** worker summaries confirm sandbox access for Engineering and QA but no eligible development deployment target, **When** a member requests a build and verification, **Then** the Team Lead assigns the Software Engineer to build in the sandbox and QA to verify there, and explains the environment choice in the conversation.
2. **Given** a request that calls for a development deployment and worker summaries confirm a suitable target, **When** the Release Engineer has the necessary access and the candidate and approvals satisfy existing rules, **Then** the Team Lead assigns the deployment to the Release Engineer and routes verification to workers with the required access.
3. **Given** verification is under way and the member supplies a metrics provider or grants metrics access, **When** the Team Lead confirms access and determines that the metrics are relevant, **Then** it explains the revised strategy in the same conversation, adds applicable monitoring and authorized load testing for the remaining verification, and preserves completed evidence with its original context.
4. **Given** a later access change invalidates part of the strategy, **When** the Team Lead revisits the work, **Then** it holds affected actions, describes the blocker or an eligible fallback, and allows independent eligible work to continue, subject to project readiness.

### Edge Cases

- A worker that has yet to return a startup report shows neutral progress while its check is pending. If existing readiness rules mark the check failed or blocked, the ring turns red and details explain the reason.
- A worker with both blocking and non-blocking issues shows a red ring. Its details explain both issues.
- A shared project prerequisite can keep the project from being Operational even when individual workers are ready. The Team Lead surfaces the shared blocker in the main conversation.
- Workers with unavailable or revoked source access cannot use those sources for monitoring or assignments. Their details show the affected declaration and the access issue to authorized viewers.
- When several workers declare interest in the same change, the Team Lead can coordinate distinct tasks from a single trigger. Each task retains its own assignee and purpose.
- A delayed or repeated event is evaluated against current access and prior assignments before it can start work. An archived project starts no new work.
- When metrics access is granted but no suitable environment or authorization exists for load testing, the Team Lead can add eligible monitoring and identifies what load testing still requires.

- If the selected Projects view is empty, it shows whether there are no non-archived projects or no archived projects. The applicable header actions remain available.
- If creation is canceled, no project is created. If creation fails, the member sees the error and can retry with the entered name. Repeated submission of the same creation attempt creates at most one project.
- If the Bots menu has no bots the member can access, it shows an empty state and keeps **+ Create bot** available to members with creation permission.
- If chat contains no messages within the last 24 hours, the Team Lead can rely on the incoming message, relevant durable knowledge, and authorized project and work records. Active work and outstanding approvals retain their recorded state.
- If older or conflicting feedback has unclear scope or authority, the Team Lead retains the current applicable guidance and asks a focused question before changing it. An explicit correction with matching authority takes effect within its stated scope.
- If an existing project has multiple stored user-facing conversations, their authorized messages remain accessible within the single project chat with original authorship and timestamps. Previously inaccessible messages remain inaccessible to that member.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** — OpenBot MUST provision the configured worker roster and apply the existing startup checks and project readiness rules. The Team list MUST show one worker icon per assignment as soon as the roster is available.
- **FR-002** — Each icon MUST be surrounded by an initialization indicator that updates as the worker progresses. The indicator MUST show neutral progress while checks are pending, green when all checks pass without warnings, yellow for an issue that permits readiness, and red for an issue that blocks readiness. State MUST be distinguishable without relying on color alone.
- **FR-003** — OpenBot MUST show the worker's identity and status in the icon's accessible label. Clicking or activating the icon with the keyboard MUST open its readiness details, including current status, check results, known corrective actions, and declared interests. Details MUST be collapsed by default and respect the viewer's access.
- **FR-004** — The Team Lead MUST be the primary entry point for setup and project work in the main project conversation. Members MUST be able to request outcomes, answer questions, provide context, and receive progress and results in plain language. Workflow records and detailed evidence MUST be available on demand to eligible viewers. The default conversation MUST omit mandatory workflow forms and role dashboards.
- **FR-005** — OpenBot MUST start new operational work only in response to an explicit authorized request or a permitted change matching a declared interest. Startup checks, passive monitoring, and conversational replies based on available context are outside operational execution. Each continued phase or retry MUST be covered by an existing Team Lead request or a new one and follow applicable project rules.
- **FR-006** — Each worker, including the Team Lead, MUST declare its areas of interest. Each interest MUST identify a source, the scope watched, and what change qualifies, such as a change in a specific directory, a metric crossing a threshold, or a matching queue event. Workers without monitoring duties MUST explicitly declare an empty set. Monitoring MUST use current project-scoped permissions.
- **FR-007** — A qualifying change MUST reach the Team Lead for a decision on whether work is warranted. OpenBot MUST guard against repeated delivery starting duplicate work for the same change and assignment. Worker reports and handoffs MAY supply events or context for a Team Lead decision.
- **FR-008** — Every worker assignment MUST have an explicit request from the Team Lead, delivered through the main conversation or internal team messaging. By the start of work the main conversation MUST show the assignee, requested outcome, and why it was requested, linked to the initiating request or permitted change. OpenBot MUST hold an assignment if this record cannot be made visible.
- **FR-009** — Workers MUST provide a startup summary with their specialization, verified artifact/provider access and permitted actions, available environments, limitations, and declared interests. The Team Lead MUST use the latest verified summaries, relevant project artifacts, and the requested outcome to infer the strategy, choose assignees and environments, and communicate material choices in the conversation.
- **FR-010** — When no eligible development deployment target is available and the applicable roles can use the project sandbox, the Team Lead MUST assign Engineering and QA to build and verify there. When development deployment is called for and prerequisites are met, the Team Lead MUST assign it to the authorized Release Engineer. If neither route is viable, the Team Lead MUST explain the blocker and what would make the affected action eligible.
- **FR-011** — The Team Lead MUST incorporate later changes to artifacts, provider capabilities, permissions, and user inputs into the strategy for affected work. It MUST communicate material revisions in the same conversation, update affected assignments before they proceed under the revised strategy, and retain completed evidence with the strategy and conditions under which it was obtained.
- **FR-012** — When relevant metrics become accessible, the Team Lead MUST evaluate whether monitoring and load testing can improve verification. The revised strategy MUST use available metrics where they support the verification goal and include load testing when it is relevant and permitted in an eligible test environment.
- **FR-013** — OpenBot MUST apply project membership, readiness, workflow validation, execution permissions, and applicable approval rules to conversation-driven and event-driven work. Changes to the strategy and assignments MUST remain traceable to the same work item.

- **FR-014** — The project list MUST open each project directly into its single persistent Team Lead chat. The chat MUST offer a project details control that takes one action to open and a way back that preserves the member’s position. Project details MUST provide authorized access to the project’s configuration, team readiness, and existing project records. Project navigation MUST omit conversation lists and controls that create a second user-facing chat for the same project.
- **FR-015** — OpenBot MUST retain stored messages and let authorized members read older messages by scrolling back in the same project chat. This applies to user-facing messages from existing projects, preserving authorship, timestamps, and message-level access restrictions. For each Team Lead response, raw messages included automatically as context MUST be limited to the project’s preceding rolling 24 hours, measured from the current turn. Relevant durable knowledge and authorized project or work records MUST remain eligible regardless of age.
- **FR-016** — OpenBot MUST capture each consequential decision and actionable user feedback as compact, project-scoped durable knowledge when it is confirmed or received, without waiting for messages to age out. Each entry MUST state the decision or action, scope, and any condition needed to apply it in the fewest useful words. Entry metadata MUST retain source, time, and revision history. Repeated equivalent feedback MUST consolidate into the current entry. Explicit authorized corrections MUST supersede the affected entry. The Team Lead MUST select current, relevant guidance within the applicable project, role, and access boundaries.
- **FR-017** — When durable knowledge changes how work should be done, the Team Lead MUST use it to update the applicable project rule or skill guidance within existing authority. If a change requires separate approval, the Team Lead MUST retain the knowledge and record the proposed update for approval. Captured guidance MUST respect blueprint, permission, and approval rules. A question or suggestion that has yet to be decided MUST retain that status.
- **FR-018** — OpenBot MUST use a consistent visual theme across the project list, Team Lead chat, project details, and worker readiness. These views MUST share typography, spacing, status colors, focus indicators, and interaction patterns. The project name and the relevant primary action MUST be easy to locate. Chat, the message composer, and project details MUST remain readable and usable with keyboard navigation at desktop and narrow viewport widths.

- **FR-019** — The Projects header MUST group the **+** icon for **Create project** and an archive icon for **Show archived projects** alongside the title. Each control MUST have an accessible name, visible keyboard focus, and a short hint on hover and focus. The create control MUST be available to members with creation permission. The create flow MUST open only when requested, collect the project name, and open the new project’s Team Lead chat on success. Startup artifacts and readiness checks follow the existing setup flow.
- **FR-020** — The default Projects list MUST exclude every archived project. The archive icon MUST open a view filtered to archived projects the member can access, indicate that the archive view is active, and let the member return to the default list. Archived projects MUST open their existing Team Lead chat and details without starting new work. Opening the archive view MUST preserve project permissions and archive status.

- **FR-021** — The Bots menu header MUST show a **+** icon for **Create bot** to members with bot creation permission. The control MUST open the creation flow directly and provide an accessible name, visible keyboard focus, and a short hint on hover and focus. The creation flow MUST apply existing bot configuration and validation rules.
- **FR-022** — The Bots menu MUST list the bots the member is authorized to access, including newly created bots when eligible. Selecting a bot MUST open that bot directly. The Bots menu MUST be the bot directory in the application navigation and MUST omit a separate page listing all bots. Project team rosters continue to present project-specific worker assignments.

- **FR-023** — The project theme MUST be independently maintainable across OpenBot upgrades. Theme-related changes for an otherwise compatible revision MUST be confined to the OpenBot revision configuration and documented theme integration points. The visual design and product workflows MUST be reusable across those revisions. Maintainers MUST be able to run the same theme and interaction checks on the current revision and a newer candidate.

### Key Entities *(include if feature involves data)*

- **Worker startup summary** — Project worker's specialization, readiness state, verified access and environments, limitations, and declared interests.
- **Declared interest** — Source, scope, and condition under which a worker considers a change relevant to its project duties.
- **Qualifying change** — Detected change with its source, identity, and matched interests, available to the Team Lead for evaluation.
- **Team Lead request** — Explicit assignment with a worker, expected outcome, reason, applicable limits, and a link to the originating user request or change.
- **Work strategy** — Current approach to a project's requested outcome, including the selected artifacts, workers, environments, verification activities, and rationale. Material revisions are linked to the same work item and its evidence.

- **Project chat** — One ongoing conversation per project with its Team Lead. Stored messages retain author, time, origin, and applicable access. The transcript and automatic context have independent inclusion rules.
- **Durable knowledge entry** — Compact project-scoped feedback or decision with relevant role or work scope, current guidance, conditions, source, time, and revisions. An entry can inform a project rule or skill guidance.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** — In a setup usability test, at least 90% of participants correctly identify ready, warning, blocked, and initializing workers within 15 seconds and can reach an individual worker's details in one activation.
- **SC-002** — Optional follow-up. At least 90% of participants in a first-use test request a build and verification through the main conversation without help selecting a workflow and correctly identify who is doing the work and why.
- **SC-003** — Across test cases for an idle project, unmatched changes, and inaccessible sources, zero new operational assignments start. In matching cases that warrant action, 100% of assignments show the Team Lead request and trigger in the main conversation by the time work begins.
- **SC-004** — In both reference build scenarios, the Team Lead selects a route that the available workers can execute and states the environment choice. The sandbox-only scenario produces sandbox build and QA evidence, and the authorized development deployment scenario produces Release Engineer deployment evidence.
- **SC-005** — In all strategy-change acceptance cases, the conversation explains the change before any affected next action starts, and previously completed evidence remains accessible to eligible viewers.

- **SC-006** — In a first-use test, at least 90% of participants open the correct Team Lead chat directly from the project list and locate project details within 15 seconds. The same flows are completable with keyboard navigation at desktop and narrow viewport widths.
- **SC-007** — In all history and memory acceptance cases, authorized members can reread retained older messages, zero raw messages older than 24 hours are supplied automatically, and the Team Lead applies all applicable confirmed decisions from the test set regardless of their age. Corrected, irrelevant, and out-of-scope entries do not guide the response.

- **SC-008** — In all Projects menu acceptance cases, the default list shows zero archived projects and the archive view shows only authorized archived projects. Eligible members can start creation or open archives in one activation from the Projects header, using either a pointer or keyboard.

- **SC-009** — In all Bots menu acceptance cases, eligible members can start creating a bot in one activation from the header or open an existing bot in one activation from the menu, using either a pointer or keyboard.

- **SC-010** — The same theme acceptance checks pass on the deployed OpenBot revision and at least one newer compatible revision. The theme requires zero changes to its visual definitions, project behavior, permissions, or stored data for that upgrade. Any theme-specific compatibility edits are limited to the documented integration points.

## Assumptions

- Clicking or keyboard activation opens worker details in the first increment. Hover behavior can be revisited independently.
- Yellow represents a warning that can coexist with a valid Ready report. The underlying project readiness rules determine whether operations may start.
- A qualifying monitored change is implicit permission for the Team Lead to evaluate the event. Execution still depends on the project's existing authority, readiness, and approval rules.
- The baseline project model and governance come from the existing platform specification. The default Team Lead conversation presentation specified here replaces mandatory in-chat role views while retaining access to relevant records and evidence. [Business Operations Platform](../001-business-operations-platform/spec.md)
- Subscription delivery and agent-to-agent transport are planning decisions. Any selected approach must preserve the Team Lead's authority over assignments and make their origin visible to the user.
- Actionable feedback includes reusable corrections, preferences, and operating guidance. Consequential decisions include confirmed changes to scope, constraints, acceptance criteria, or strategy. Routine conversation remains in the transcript.
- The visual refresh uses one shared project theme. The exact palette, typeface, and responsive layouts are design choices for planning. The deployment may pin a tested OpenBot revision for reproducibility and update that revision through its existing upgrade process.
- The archive control opens an archive-only view. The icon artwork is a visual design choice within the project theme.
- The Bots menu changes how members reach bots and their creation flow. Bot creation does not by itself assign the bot to a project.
