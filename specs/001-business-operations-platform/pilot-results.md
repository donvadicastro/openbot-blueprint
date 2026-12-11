# Pilot verification record

**Status (2026-12-11)**: the SWE pilot is complete for its request-to-release journey. An OpenBot project took natural-language requests through Team Lead, PM, Engineering in the project VM and protected QA to an approved staging release, with recovery, feedback and chat views verified live. The final per-criterion record is the section "T043 final acceptance pass" near the end. T040 and T044 are postponed by the owner and not delivered, and some criteria rest on fixture evidence only (listed there). The sections below are a dated log; earlier "not met" headings were superseded by later entries.

The pinned OpenBot runtime requires CopilotKit Intelligence, whose service terms are separate from OpenBot's MIT license. Its local evaluation is documented for Docker Desktop on macOS and excludes the recorded OrbStack host. On 2026-11-22 the owner explicitly accepted using the existing Intelligence service under its separate terms for the pilot. No open-source replacement has been verified. See the [dependency review](research.md#intelligence-dependency-review-2026-11-22) for source links and limits.

| Check | Result | Scope and limitation |
| --- | --- | --- |
| `npm run check` | Passed: 122 tests | Blueprint validation and component tests, including checks that workflow provisioning credentials are distinct from native service tokens, serialized scheduler ticks, signed conversation bindings, phase-bound workspace authorization, exact OpenBot MCP refs and visible artifact resource bindings, clarification result validation, change-brief validation, QA progress state transitions, four-scenario verdict calculations, deterministic phase selection, conversation replay authorization, readiness filtering, dependency certificate management, descriptor-relative source intake with adversarial path swaps and hostile Git metadata, and bounded recent project-feedback context. |
| `sh test/integration/project-initialization.sh` | Passed against disposable PostgreSQL | Project setup, source-preserving legacy migration and rejection of mismatched associations, signed Team Lead workflow planning and replay authorization, private activity transport authentication, one-time phase claim and uncertain replay, delegated bot authorization, archive, feedback and artifact permissions, and phase-bound workspace actions against a simulated provider. This does not run a complete bot workflow, a live Intelligence transcript, or the real VM through this tool path. |
| `npm test` in `deploy/workflow` | Passed: 4 tests | Real local Temporal test server; persisted decision and uncertain-effect recovery, plus a retry delay that survives worker replacement without repeating the failed attempt. |
| `sh test/integration/temporal-compose.sh` | Passed | Disposable Temporal/PostgreSQL containers and worker were restarted; a pending decision resumed and one fixture effect was reconciled after a lost response. OpenBot activities were replaced with a fixture. |
| `sh test/integration/workflow-adapter-compose.sh` | Passed | A distinct blueprint was held by conflicting feedback, resumed after clarification, asked a free-text specialist question, then waited for a choice. Each answer was recorded while the Temporal worker was stopped and the same run continued after restart. It verified two fixture specialist turns and one simulated workspace effect. A validated temporary plan retained its guidance and completed a safe retry, clarification and decision waits after worker replacement. It does not test a real model, actual Lima execution, or releases. |
| `node --test test/integration/staging-target.test.js` | Passed | A disposable staging fixture persisted one simulated effect across a restart after its response was lost. This is not an approved release or a real deployment. |
| `sh test/integration/release-recovery-compose.sh` | Passed | A published and a temporary SWE workflow reached an approved deploy through the real Temporal worker. The disposable staging service committed each effect and dropped its first response; the worker was stopped and restarted while both runs were held, and reconciliation resolved each effect by operation ID. Both runs completed with one `Confirmed`, verified effect each and exactly two durable staging effects. Fixture approvals and a simulated staging target; no real model, real deployment or human approval. |
| `docker compose build server` | Passed | Pinned OpenBot app and server build with the product UI and API changes. |
| `sh test/integration/server-typecheck.sh` | Passed against a newly built pinned verification image | Checks the pinned OpenBot server and product overlay with the original compiler settings. The runtime image now includes those settings; live workflow acceptance remains separate. |
| `sh test/integration/chat-ui.sh` | Passed in Chrome | Isolated headless Chrome fixture rendered QA progress, structured role fields, release evidence and approval, the verified release outcome, and the Projects page recovery control. Uses fixture data; no real model or deployment. |

The workflow adapter fixture was rerun after the provisioner began assigning an explicit worker image. The first run exposed an outdated image reference in the restore harness; after fixing it, the disposable restored workflow completed with one fixture effect while the original remained waiting, and published and temporary runs survived decision waits and worker replacement. These remain fixture checks, not a live specialist acceptance run.

Regression run (2026-11-16): `npm run check` passed all 109 tests. `sh test/integration/project-initialization.sh` passed against disposable PostgreSQL, including the snapshot restore and the restored-uncertain hold checks. The four `deploy/workflow` tests passed, and `sh test/integration/temporal-compose.sh` passed its restart, resume and lost-response reconciliation checks. `sh test/integration/workflow-adapter-compose.sh` passed its published and temporary workflow decision, clarification and worker-replacement checks, and the temporary retry did not repeat a failed turn. `node --test test/integration/staging-target.test.js` passed its lost-receipt effect check. `sh test/integration/chat-ui.sh` passed in Chrome for approval, verified outcome and recovery. The Compose stack served `/health` and the app root from `http://127.0.0.1:3010`.

T036 release acceptance is now verified for the automatable scope: `sh test/integration/release-recovery-compose.sh` drove published and temporary SWE workflows through the real Temporal worker into an approved deploy, interrupted the worker after the staging fixture committed each effect but before its receipt arrived, and reconciled each run to completion with one verified staging effect. Negative release gates are covered by the disposable PostgreSQL fixtures. Real-model, human-approval and real-deployment acceptance remains with T019, T040, T042, T043 and T044.

Phase 3 retest (2026-11-13): the disposable PostgreSQL integration check passed for missing and stale readiness, migration retries, source retention, rejected mismatched associations, shared-conversation refusal, and independent project identities. With the existing temporary Lima executable at `/private/tmp/openbot-lima.SxMybC/bin/limactl`, `node test/integration/workspace-vm.mjs` passed against a real disposable VM: an effect was recovered once, persisted across restart, and previous guest work survived source replacement. This does not prove the complete OpenBot setup flow with real specialist reports. The five-owner timed setup trial has not been performed; no participant times have been inferred from automated tests.

Additional automated verification: the disposable VM also exercised a candidate-bound, read-only QA checkout, including support for internal symbolic links, rejection of absolute and escaping links and incomplete archive candidates, isolation from the mutable project and network, and operation binding. The PostgreSQL fixture checked that QA dispatch refuses a provider without the protected checkout capability before claiming the specialist, advances a failed scenario to rework exactly once, and waits for an authorized retry after a blocked scenario. The dispatcher test uses a simulated specialist and provider; these checks do not replace the owner trial or actual specialist setup reports.

The Lima VM profile now explicitly ignores forwarding for all guest addresses and protocols. On the Apple Silicon host, a disposable guest's loopback TCP listener did not become reachable on the host during the test. The complete Linux-host and dependency-egress acceptance remains outstanding.

The same disposable guest test added a supplemental group to the project account. The provider rejected readiness and workspace actions until that group was removed. It also verified that an ordinary project action runs with no-new-privileges enabled. The QA account is subject to the same group check; a separate QA-account group mutation was not tested.

The project-work chat projection was exercised against disposable PostgreSQL: the initial AG-UI snapshot is bound to its work item and run, reconnect starts with a newly authorized snapshot, changes to candidate or report access remove scenario details, and loss of conversation membership or an authenticated session clears the view. Session revocation used OpenBot's native guard with an uncached session lookup. QA scenario progress does not expose a final verdict until the report has been accepted. A distinct business blueprint also projected its declared role fields, and an SWE role view removed records when referenced inputs became inaccessible. The isolated headless Chrome fixture in `test/integration/chat-ui.sh` rendered the QA specialist view, expanded a scenario with evidence, and submitted a decision. These checks used fixture data; full-stack browser and actual-model acceptance remain outstanding.

Project and chat status views now translate a limited set of server-owned uncertain reasons, including staging target and deployment verification blockers, into fixed messages. The disposable PostgreSQL check verified that arbitrary engine text, a prototype-like key, and model-supplied blocked text are not exposed or mislabeled. It also verified that restricting a run's release-target artifact or its linked test plan suppresses its blocker category. The pinned app built and the Chrome fixture displayed recognized specialist and staging blockers alongside the recovery action. Other blocker types and full-stack acceptance remain open.

Release preparation preflight was exercised with a simulated specialist against disposable PostgreSQL. It accepted the exact passing QA report and project-supplied target and runbook, and rejected a newer QA revision, a changed source baseline, a restricted target, an unrelated run's QA evidence, and an attempt to modify pinned inputs. Approval and a staging adapter are now connected and tested against disposable fixtures, including an uncertain receipt and independent verification. The original requester can request reconciliation from the chat; the complete release acceptance remains outstanding; this is not a real deployment.

Safe failure retries were exercised with a simulated specialist and disposable PostgreSQL: two failed turns were retried with their pinned inputs and lineage, a third succeeded, exhaustion stopped at the configured limit, and saved output or a workspace reservation prevented an automatic repeat. A Temporal test advanced a retry timer while the worker was stopped, and a disposable OpenBot–Temporal integration repeated the worker-replacement scenario through the real adapter; each verified the next occurrence ran once. This does not verify remote specialists or retries after an uncertain external effect.

The explicit previous-project import was also verified against PostgreSQL: it retains a stable project identity on retry, refuses shared or unrelated conversations, permits an owner to leave conversations behind, and remembers that choice on subsequent automatic migration attempts. Old project and setup write endpoints are disabled while the business-project module is active.

The setup fixture additionally simulated a provider failure and verified that retry leaves exactly one project VM binding. Using the actual SWE blueprint with simulated bot reports, all five roles reported Ready; blocking each role in turn prevented operational work, and correcting the reports restored readiness. These are automated substitutes, not the actual-bot acceptance or owner trial.

Live Qwen readiness attempts used the actual five SWE role prompts and the native readiness probe against a simulated workspace provider. Individual roles passed, but the model also returned Markdown-wrapped JSON or reported workspace blockers for roles with no workspace requirement. The instructions were clarified, yet later attempts still failed to make all five roles ready. The project remained blocked. These earlier attempts did not use a real VM or establish the five-owner trial.

After scoping the workspace-check tool to roles that require it, clarifying the required check IDs, and accepting a single fenced JSON report without relaxing workspace verification, a live Qwen retest recorded Ready for all five roles against a real disposable Lima VM and its verified synthetic source. The native resolver and readiness probe used isolated turn persistence; this does not establish the full app setup flow or the five-owner trial.

The PostgreSQL SWE fixture exercises append-only scenario progress against a pinned candidate and test plan, rejects invented evidence and backwards transitions, checks final reports against progress, and filters the project view when the candidate is restricted. It does not start QA in a real protected checkout.

### SC-001 setup acceptance

Accepted by the owner on 2026-12-02. SWE Workspace Readiness Smoke reached Operational with its imported source, Ready workspace and five Ready specialists. The owner waived the five-person timed trial. No usability timing was measured. Earlier dated entries below and above reflect the criteria at the time.

The current acceptance gaps are tracked in tasks.md. Temporal runs in the default Compose stack. The actual pilot backup restore passed T042. Workspace outbound access remains default-deny pending T044.

A disposable PostgreSQL logical snapshot was restored into a separate database by `bash test/integration/project-initialization.sh`. The check compares counts and content hashes of project, artifact, workflow, release-effect and VM-binding records, including a release left uncertain after a simulated lost response. Separately, the Temporal Compose fixture restored product, engine and visibility databases, started an isolated product adapter, Temporal instance and worker, and completed the waiting workflow with one simulated workspace effect. The original fixture remained waiting with no effect. The disposable restore clears copied transient cluster membership and uses a separate network so the original and restored clusters do not discover each other. A fresh product process found the restored uncertain receipt and refused a new claim with a simulated VM provider; its stale-input gate also blocked the attempt. A separate disposable Lima test on this macOS host copied a stopped VM and its provider receipts, restored them to the same temporary binding, and verified the workspace after restart, and reconciled an action left uncertain before backup without repeating its effect.

The combined restore variant in the quickstart now restores the product and Temporal databases with a stopped-and-restored disposable Lima VM and its provider receipts. An uncertain guest action remained recorded until reconciliation; the restored worker then resumed its pending decision and made exactly one guest-side change while the original run remained waiting. The fixture used a service-operations project, not actual SWE pilot data, so the pilot-data restore is still pending.

On 2026-11-20, a read-only count of the running OpenBot database found one business project and no Operational project. It was not copied or modified; an Operational SWE pilot is still needed for the pilot-data restore.

A disposable PostgreSQL and staging fixture exercised a validated temporary SWE release plan through QA, an authorized approval, a lost deployment response and reconciliation to a single effect; a rejected temporary release did not dispatch. This uses fixture specialists and does not yet demonstrate worker interruption or actual-model release acceptance.

The Team Lead's native project tools can list runs from the authenticated conversation and access the run-linked deployment evidence when its evidence remains visible. Disposable PostgreSQL checks cover the verified release, a restricted output and a restricted underlying QA plan. A live Qwen Team Lead read the authorized simulated deployment evidence and reported its target and receipt. Its first summary inferred that all checks passed without reading those checks; the prompt was clarified and a retest omitted that inference. This is not a real deployment or full workflow acceptance.

A remote-declared temporary workflow ran against a disposable local AG-UI HTTP service. The native AG-UI client and scoped tool middleware produced an accepted output; a failed turn, clarification and decision waits survived worker replacement. The fixture invokes the client directly and returns deterministic responses; it does not validate production headless-runner integration or a real model.

The native headless runner also completed a remote AG-UI turn with scoped tools using isolated persistence and event-runner fakes. Separately, a built-in bot using `google/gemma-4-e4b` from LM Studio completed an OpenBot headless turn and called the scoped output tool once; its thread persistence and event runner were isolated fakes, and it did not execute a real project workflow. The local model temporarily disappeared during testing, producing a provider error until it was reloaded.

An optional live project-phase fixture uses disposable PostgreSQL and the native model resolver with scoped phase tools. Initial Gemma attempts saved a real phase output but returned fenced JSON with an invalid status, then raw JSON without required evidence; both were held by the result validator. A later attempt ended without a final reply. An initial Qwen attempt invented a revision and was rejected. After the phase prompt was clarified, Qwen called the output tool, returned its actual revision as evidence, and completed one validated service-project phase; a later repeat again produced an invalid result. The fixture uses isolated thread persistence and an event-runner fake; the SWE handoffs, Temporal integration with a live model and full acceptance remain unverified.

In the same disposable project, Qwen used the native project workflow-list and planning tools to select and persist the published service workflow. With the actual SWE Team Lead prompt, the reply correctly stated execution had not started, but also used ambiguous language suggesting coordination was complete. Temporary workflow inference and reliable user-facing status reporting remain unverified.

The Team Lead planning path now performs its signed bot and project binding check inside the transaction for both initial plan creation and idempotent replay. Unit and disposable PostgreSQL tests verify that a revoked binding prevents both operations. The earlier implementation passed this check to the selection function but did not execute it. Workflow requests, clarification questions, rationale and guidance references are also bounded before persistence. These fixes do not establish the remaining actual-model planning acceptance.

The Team Lead workflow tool now exposes declarative phases, roles and actions needed to propose a temporary process. In a live unsupported incident scenario, Qwen initially constructed a schema-valid plan that mislabeled a clarification action as investigation. After adding explicit capability guidance, a retest identified the missing incident capabilities and did not save a placeholder. Successful temporary planning for a supported request remains unverified; schema validity alone does not establish process quality.

A separate live Qwen test ran the actual SWE PM prompt after a fixture Team Lead supplied a request brief. The PM saved a validated Change Brief, and the Engineering attempt pinned that exact revision and its scenarios. The workspace provider and Team Lead were fixtures; Engineering did not run in this check. The first PM attempt mistook the overall request for its own implementation task and failed safely; the phase instruction was clarified before the successful retests.

After a disposable project's feedback conflict was resolved, a live Qwen Team Lead called the native project-memory tool and accurately explained the corrected guidance. This did not test a configured skill or an MCP grant during a project workflow.

Live Qwen QA attempts used the actual QA prompt with a simulated protected workspace. The model confused a candidate commit with the candidate artifact revision, attempted an unauthorized workspace tool, or stated supplied scenarios were absent. Invalid plans and progress were refused and no report was accepted. The phase instructions now distinguish these references and the QA workspace tool; successful live QA remains unverified.

On 2026-11-22 a further QA retry reached the local model endpoint, but the endpoint returned `No models loaded` before generating a response. Its model catalogue listed chat model IDs, while `lms ps` showed none loaded and `lms ls` showed only the embedding model downloaded. This attempt is not a QA result and does not change the acceptance status.

The PostgreSQL release fixture rejected withdrawn release target and runbook inputs. The Chrome chat fixture also displayed an access-filtered feedback conflict. These checks do not replace complete workflow and release acceptance.

`test/integration/workspace-two-projects.mjs` created two disposable Lima VMs on this host from the same source folder. A guest-only edit and build output survived the first VM's restart; the second guest and the original host folder retained their initial state. This does not verify simultaneous independent OpenBot installations or their app restarts.

`test/integration/concurrent-installations.mjs` provisioned separate disposable SWE and service-operations Compose installations with generated fixture credentials. Both became healthy, repeat SWE provisioning reused its binding, the second remained healthy while the first server was stopped, and separate database markers survived restart. A live workflow through the second installation was not tested. The fixture resources were removed after the test.

On 2026-11-22 the concurrent installation fixture was repeated with the Temporal overlay selected automatically by the provision command and separate generated workflow credentials. Both installations started, each app reached its workflow gateway and received an unauthorized response without a token, repeat provisioning reused the SWE binding, the second app remained healthy while the first server stopped, and both databases retained separate markers after restart. This checks deployment isolation, not a workflow run through a provisioned app.

The same provisioned stack also started a deliberately unbound workflow through its authenticated private gateway. OpenBot refused the nonexistent project, the engine retained the run in an uncertain state, and the state survived restarting the workflow worker. The second installation's separately authenticated gateway returned not found for that run. This is a negative persistence and isolation probe; it does not prove that a legitimate project workflow starts, waits for a decision, and resumes.

The concurrent installation fixture also checked each provisioned installation's default worker image tag. The tag now includes the provisioned Compose project name, preventing a build for another installation from replacing that default tag. The fixture uses a shared prebuilt image only for its disposable runtime test.

The provisioner now waits for Compose health checks, including a workflow gateway health probe, before reporting success. The two-installation fixture passed with this wait enabled and repeated the held-run and isolation checks. This health check establishes gateway availability, not successful execution of a legitimate workflow.

The experimental dependency egress gateway was tested only on loopback, including TLS certificate verification, refusal of a different HTTP authority on a shared connection, protected or mixed DNS answers, and a CONNECT tunnel. A separate disposable Lima VM test installed the project's public certificate, verified system trust and confirmed that unprivileged project commands could not modify it. The gateway is not connected to VMs; host-address discovery, namespace routing and supported-host egress acceptance are still outstanding.

The experimental protected-destination check now independently rejects empty and non-public destination sets. A unit-tested discovery helper combines current IPv4 interfaces with explicitly supplied public host addresses; completeness of externally routed or NAT addresses cannot be inferred from interfaces and must be established by the operator. Neither helper is wired to project egress, which remains disabled.

The experimental HTTPS gateway also removes upstream response headers named by the upstream `Connection` header. A local TLS fixture verified those hop-by-hop fields do not reach the client; the gateway remains disconnected from project VMs.

The IPv4 filter was checked against the [IANA special-purpose registry](https://www.iana.org/assignments/iana-ipv4-special-registry): it rejects the protocol-assignment and documentation blocks in `192.0.0.0/16` without rejecting that entire larger range. These checks do not establish routing or isolation on a host.

On 2026-11-23 the root Compose file was updated to include the private Temporal database, engine and workflow worker, so ordinary `docker compose up` and the blueprint provisioner use one stack definition. The private workflow network and its persistent database volume remain separate from the OpenBot database. Unit coverage checks service wiring and the provision command now targets only the root Compose file. `docker compose config --quiet` passed, and `bash test/integration/temporal-compose.sh` passed against the root file after assigning the disposable fixture a unique app port. The fixture restarted Temporal during a persisted wait and reconciled its simulated effect exactly once. This tests the engine stack, not a legitimate project workflow through the app; T045 remains open for that acceptance.

The root-Compose `bash test/integration/workflow-adapter-compose.sh` was rerun on 2026-11-23 after the composition change. It built and started the ordinary app stack with Temporal and its worker, substituting only the activity adapter with a deterministic fixture. Published and temporary workflows resumed across worker stops, the fixture restored a persisted Temporal wait into an independent engine and completed one simulated effect, and the temporary workflow's failed turn was not repeated after a persisted retry delay. This validates deployment wiring and recovery against the root Compose stack; because the product activity endpoint was a fixture, a legitimate workflow through the normally provisioned app remains outstanding for T045.

Project feedback injection is now bounded: workflow turns receive up to the newest 20 entries and 8,000 characters; the Team Lead memory description includes up to 20 entries and 4,000 characters and reports when older entries were omitted. Autonomous project turns now use OpenBot's native per-actor learned-skill resolver, while account tools and bot handoffs remain disabled. The blueprint contract can now declare exact OpenBot MCP tool refs and bind resource arguments to fields from visible phase inputs. The workflow resolver filters native grants by those refs and checks the active phase, bot, artifact access, and exact resource values before each invocation; only read-only MCP tools are eligible. These refs and bindings are opt-in. `npm run check` passed 122 tests on 2026-11-25, including contract validation for MCP declarations and bounded feedback. After rebuilding `openbot-blueprint-server:ab9855c19848`, `OPENBOT_TEST_IMAGE=openbot-blueprint-server:ab9855c19848 bash test/integration/server-typecheck.sh` passed. A project-initialization fixture attempt did not reach a valid MCP-enabled phase; actual OpenBot grant invocation and database-backed scope verification remain outstanding under T046.

The disposable project-initialization fixture was rerun on 2026-11-23 against the rebuilt pinned server. It passed project identity, concurrent source import, readiness, feedback reload in a new server process, restored database state and uncertain-activity hold. Its Team Lead plan assertion now requires the explicit response `The plan is saved but has not started.` and confirms idempotent replay preserves the same run ID and pending status. The fixture uses deterministic planning inputs; supported temporary planning with a live model remains unverified.

The project-initialization fixture passed again after adding exact JSON Pointer matching for MCP artifact bindings. This checks pointer resolution only; a configured native MCP grant has not yet been executed inside an authorized workflow phase.

The project-initialization fixture was extended to exercise the project-turn MCP boundary: it filters out a nondeclared native reference, allows the exact declared reference when the scope check accepts its resource, and returns a fixed refusal without invoking the connector when the scope check rejects the resource. The pinned server type-check and PostgreSQL fixture passed. The scope check in this wrapper assertion is injected; it does not replace the database authorization check or a real OpenBot MCP tool invocation.

On 2026-11-23 the regular root Compose workflow services were started in the existing local installation. OpenBot server, PostgreSQL, Temporal PostgreSQL, Temporal and the workflow worker reported healthy; the private workflow gateway returned HTTP 401 without credentials. Compose recreated the app containers to apply the current service definition. The product database had one Initializing project and no Operational project. This verifies deployment health only, not a real project workflow.

After the owner reported loading `google/gemma-4-e4b`, the OpenAI-compatible model catalogue was visible from the OpenBot container. A disposable live PM handoff attempt then failed before generation: LM Studio refused to load that model because its system-resource guardrail predicted the machine could become overloaded. No PM result was accepted and no real project data was touched. This model run needs sufficient host resources or a smaller loaded chat model before live workflow checks can continue.

`bash test/integration/chat-ui.sh` passed again on 2026-11-23 in headless Chrome. It built the pinned frontend and verified role-specific structured fields, QA progress display, release evidence and approval, verified outcome, and the recovery control. The Projects page recovery control also passed. This is isolated UI fixture coverage; full-stack browser acceptance and live specialist QA remain open.

On 2026-11-23 source intake was changed to traverse from open directory descriptors and open child entries with no-follow semantics. Git metadata is copied into a bounded temporary repository; external alternates, included configuration, unsafe symlinks and submodules are rejected. The regression test opens a nested directory, moves it, and replaces its old path with an outside symlink; the resulting archive contains the original in-tree file and not the outside file. Six source-import tests pass, including clean/dirty Git baseline handling, worktree metadata outside the selected folder, and rejection of external object alternates and included Git configuration. The disposable PostgreSQL project-initialization fixture passed source binding/readiness checks, and `LIMACTL_PATH=/private/tmp/openbot-lima.SxMybC/bin/limactl node test/integration/workspace-vm.mjs` passed against a real disposable Lima VM: it imported the source and replaced it while preserving guest work. Python 3 is now a documented host-provider prerequisite. This closes the source-intake acceptance for T012; T019's five-owner trial and complete setup acceptance remain outstanding.

The workflow status endpoint also recognizes additional server-owned blocked outcomes: an approver's release rejection, retry exhaustion generated from the server's attempt counter, and invalid engine phase transitions. It returns only fixed category codes, and only when every artifact reference in the run is visible to the requester. Model-supplied blocked text remains unclassified. Disposable integration coverage is being added; full-stack chat acceptance remains pending.

On 2026-11-23 the optional `provision:workspace` command created a separate SWE workspace-readiness project from a disposable, dependency-free local source fixture. It supplied the required `source-code` artifact and local CI, test-environment, requirements and documentation references, then provisioned a persistent Lima VM. The provider verified the VM isolation and imported source revision; the project page reported the VM `Ready` and all five roles (Team Lead, PM, Engineer, QA and Release) assigned. The five app-level readiness turns did not produce reports: LM Studio's `/v1/models` endpoint listed `google/gemma-4-e4b`, but each generation attempt was refused because its system-resource guardrail predicted overload. The project correctly remains `Initializing`; no role readiness was written or inferred. The command and fixture are retained for a retry after a chat model can run reliably. The five-owner trial and full app setup acceptance remain pending.

On 2026-11-25, `npm run check` passed: TypeScript compilation, validation of both published blueprints, and all 122 unit tests. The active root Compose services (PostgreSQL, server, supervisor, agent computer, Temporal, workflow PostgreSQL and workflow worker) reported healthy; the general worker was running without a health check. The OpenBot Projects page showed two projects, both `Initializing`. The configured local model endpoint was reachable from the server container and listed Gemma and Qwen chat models. A bounded Gemma completion request returned HTTP 400 because LM Studio's system-resource guardrail refused to load `google/gemma-4-e4b`; model-backed readiness, routing, Engineering, and QA acceptance could not be rerun. These observations confirm service health but do not close T019, T031, T045, or T048.

Follow-up on 2026-11-25: the separate SWE workspace-readiness project provisioned earlier is now `Operational`, with current `Ready` reports from Team Lead, PM, Engineering, QA and Release Engineering, and the Lima VM/source baseline reports Ready. The local `.env` model default was changed from the resource-blocked `google/gemma-4-e4b` to `qwen/qwen3-coder-30b`; this is an ignored host-local setting and is not committed. A short direct completion and a short OpenBot streaming probe returned output from Qwen. The Team Lead project's full initial prompt still failed before generation: OpenBot's filtered server error says the prompt's tokens to keep exceed the model's loaded context length. Increasing LM Studio context was not verified. The temporary-plan request did not save a plan, so no live workflow was started. The model change makes short calls available but does not close live workflow acceptance. The five-owner trial remains explicitly deferred by the owner. During this coding session, Docker CLI access failed with permission denied on the OrbStack socket; no additional live Compose evidence was gathered.

After the owner confirmed that `docker info` works in Terminal, direct Docker CLI calls from the sandbox still received socket permission denied. An approved elevated Docker check then reached OrbStack 29.8.2. The normal Compose stack reported its server, supervisor, agent-computer, PostgreSQL, Temporal, workflow PostgreSQL and workflow-worker services healthy; the general worker was running without a health check. `docker compose config --quiet` and `bash test/integration/project-initialization.sh` passed; the latter verified project identity/readiness, feedback reload after a new server process, disposable database snapshot restore, and holding a restored uncertain activity. A fresh `bash test/integration/workflow-adapter-compose.sh` rebuilt and started its isolated root Compose stack, restored a Temporal snapshot into an independent engine, and replayed its waiting decision. After answering, the restored activity status request reset its connection; the original fixture logs also reported an unresolved project feedback conflict. Two direct reruns reproduced the reset, so T031 and T045 remain open. Failure-only cleanup logging was added to that harness to preserve fixture diagnostics on future failures.

Also on 2026-11-25, `bash test/integration/temporal-compose.sh` passed after a fresh root-Compose build and start: the private Temporal gateway passed its startup check, the engine restarted with a persisted decision wait, the worker resumed, and the disposable effect was reconciled exactly once. This verifies the engine's deployment and recovery path; it does not resolve the product-adapter restore regression or establish a live business workflow through the app.

`node test/integration/concurrent-installations.mjs` also passed on 2026-11-25. Two disposable SWE and service-operations installations started concurrently, an unknown-project workflow remained safely held after worker restart, repeating SWE provisioning reused the existing binding, and the installations retained separate data after a server restart. The fixture uses generated credentials and does not run a supported project workflow through the second installation; same-folder project acceptance remains open under T040.

Follow-up on 2026-11-25: `bash test/integration/workflow-adapter-compose.sh` passed after replacing the flaky final Bun HTTP probe with a direct persisted-state assertion. The harness rebuilt and started the ordinary root Compose stack, snapshotted the project and Temporal databases while the workflow waited, restored Temporal into an independent engine, and resumed the restored product run. The restored run completed with two specialist turns and exactly one fixture effect; the original run remained Running at its pending decision with one turn and no effects. The temporary retry and its clarification and choice waits also survived worker replacement without repeating the failed turn. The test uses fixture specialists and a simulated workspace/staging effect; live model acceptance remains open.

Also on 2026-11-25, `LIMACTL_PATH=/private/tmp/openbot-lima.SxMybC/bin/limactl node test/integration/workspace-two-projects.mjs` passed with elevated host virtualization access. Two disposable project VMs imported the same source folder; a guest-side edit and build output persisted across restart and remained isolated from the second guest and the host source. This completes the same-folder VM isolation portion of T040, not its separate-installation live-workflow acceptance.

Also on 2026-11-25, `bash test/integration/project-initialization.sh` passed against its disposable PostgreSQL and Docker network. It covered project identity/readiness, feedback reload in a fresh server process, restore and uncertain-activity handling, and the new project MCP authorization assertion: the active phase's pinned artifact value was allowed through the test connector while another value was refused before connector execution. The workflow connector remains a deterministic fixture; the test does not establish a live configured OpenBot MCP call or the combined memory/skill/MCP scenario in T046.

Expanded-context LM Studio retest (2026-11-25): the OpenBot server container reported `qwen/qwen3-coder-30b` at `http://host.docker.internal:1234/v1`; `/models` returned HTTP 200 and a short chat completion returned the expected text. The disposable `project-initialization.sh` live-model run then passed the Team Lead published-workflow selection, refused to claim unavailable incident-investigation capability or save a misleading plan, and saved a service request with explicit pending status. The live PM turn produced a schema-valid change brief with two acceptance scenarios and handed its revision to Engineering. The live feedback probe read the corrected project-scoped guidance. These model-backed component checks used isolated fixture data and did not run a project VM or staging effect.

On 2026-12-01 the SWE Workspace Readiness Smoke project reached Operational with all five specialist reports Ready and its Lima workspace Ready. A feature request submitted in its Team Lead conversation failed before generation: LM Studio reported that the initial prompt exceeded the currently loaded 8,192-token Qwen context. A database check found zero work items and zero workflow runs for the project after the failure. A larger loaded context is needed before the live feature acceptance can proceed; this is not evidence of workflow execution.

After Qwen was reloaded with a 95,983-token context, the Team Lead streamed a response and invoked project tools. It mixed the new greeting feature request with two earlier dependency-inventory requests, incorrectly inferred that the source was missing from its visible artifact results, and asked for project details. A subsequent clarification was rejected with Intelligence `THREAD_LOCK_FAILED` (409), with no work item or workflow run recorded at the interim database check. This does not establish feature routing or execution; T031 and T048 remain open.

After the thread became available, a focused clarification and updated Team Lead instructions produced a published feature-development run in the operational smoke project. The Team Lead clarification attempt started, but the Temporal engine subsequently reported `uncertain`: the specialist turn did not return a confirmed structured result. The product attempt remained recorded as Running. No Engineering or QA completion was observed; the phase must be reconciled without repeating an unconfirmed effect. Both SWE Team Lead prompts were updated to prioritize the latest request and distinguish role-filtered artifacts from missing inputs. `npm run check` passed all 122 tests after that prompt change.

The same live-model run did not pass QA. One run returned that no test plan had been saved. An isolated retry saved a test plan but then substituted placeholder plan and evidence revision IDs; the server refused those progress and report writes and held the phase as uncertain. A stricter QA prompt was then added to both SWE blueprint variants and another isolated run was attempted. The model still supplied a placeholder plan ID, ignored the resulting queue refusals, attempted a second workspace command, and returned placeholder evidence; the server again refused the report and held the phase uncertain. These are safe refusals, not accepted QA. In the real OpenBot UI, a setup-safe question was submitted to the Team Lead for project `test` (`61e9e48b-10b6-470b-8bb3-070b017e75ef`). With the expanded context, it replied and called the project context, workflow, artifact and work tools. Its first answer asked what type of application this is, despite the project's required source-folder artifact still being missing. The Team Lead prompt was tightened and re-exported. A follow-up asking for the one unblocker identified the source folder as required and the only required action; some intermediate text still described framework/environment details as prerequisites. A database check found zero work items and zero workflow runs for this project, so the attempted planning call did not start work. After that observation, the Team Lead prompt was tightened again in both SWE blueprint variants to explicitly forbid workflow planning and optional-artifact blockers during initialization; the tenant package was re-exported, the app server restarted, and `npm run check` passed with 122 tests. The UI response predates this final prompt tightening. The project remains Initializing until its source folder is selected. Recent server logs include `intelligence-memory-unavailable` with `not entitled` and Intelligence thread lookup 404s. Therefore T031, T045–T046, and T048 remain open; no end-to-end business workflow or deployment was accepted.


On 2026-11-25 the normally provisioned Blueprint project reached Operational with five Ready reports and a Ready Lima workspace. The selected /projects folder had an empty source baseline. A real Team Lead request for a task-list CLI initially exceeded Qwen’s 8,192-token context. Reloading Qwen at 32,768 allowed a turn to run. The Team Lead saw an empty role-visible artifact list and incorrectly inferred source was missing, then twice submitted invalid workflow selections, which the server refused. No workflow was saved in that attempt. The tool descriptions were updated to clarify role visibility and the exact workflow selection shape; a rebuilt server is being used for a follow-up. T048 remains open pending a valid selection, actual execution, QA and staging evidence.

### T042 actual SWE pilot restore, 2026-12-01

From the repository root, run the following against the Operational smoke project while its Team Lead turn is held.

```sh
bash test/integration/pilot-restore.sh 196dff41-5bf0-4717-8db9-e34210a46708 cabdb208-165a-4088-aeb4-b4310c766234
```

The command streamed the product, Temporal history and visibility databases into fresh PostgreSQL storage on an internal Docker network. A separate engine and worker replayed the original snapshot at phase `clarify`, occurrence 1, state `uncertain`. The activity endpoint was disconnected. The project artifact revision fingerprint and activity receipts matched before backup, after restore and on the original after verification. The first Team Lead attempt still had a Running receipt with no confirmed outcome. Read-only provider checks reconciled the restored binding to isolated VM `obot-4dd95bd3b13083a47f0eb08d` and imported revision `e7d59b6ba17aebbe24772ef4a922798e808866b8`. The script removed the disposable containers and storage on exit. This run checked an existing persistent guest binding. The separate combined fixture above covers guest-disk recovery and effect reconciliation.

### Live specialist verification

Qwen PM saved a change brief that Engineering received by exact revision. In a separate PostgreSQL-backed run, Qwen QA saved a plan, marked two scenarios running, cited the protected workspace fixture output for each pass, and saved an accepted 100% report. The engine reached the decision wait. The normal pilot remains held at the Team Lead clarification attempt after reconciliation.

### December 2 Team Lead handoff

The live SWE PM check in the quickstart now exercises both Team Lead and PM with Qwen. The pinned runner previously joined intermediate assistant messages and final JSON into one reply. Workflow turns now select the terminal assistant message after successful settlement. A placeholder revision was rejected during retest. With explicit clarify-phase instructions the Team Lead saved the request brief, PM saved its change brief, and the Engineering attempt pinned its exact revision. The fixture uses isolated turn persistence. The pilot server passed its health check after deployment.

### December 2 QA feedback and Engineering transport

The live QA check in the quickstart recorded an initial step-format preference and a correction against two distinct owner messages. Qwen used the corrected prefix in every persisted test-plan step and submitted an accepted passing report against simulated workspace evidence. The complete PostgreSQL integration script passed. Separately, the running server called the Compose-provisioned LangGraph implementer over authenticated AG-UI. It invoked a synthetic read-only tool once and returned its unpredictable receipt. This exercises remote tool transport only. The normal pilot status endpoint continued to report an unconfirmed specialist result on the original run.

On December 2 the live QA integration check passed with a second, fresh product-module process connected to the same disposable database. It resolved the assignment from the verified QA occurrence, retrieved revision 2 of the reporting preference and confirmed the original preference was absent from active guidance. The model turn ran before this restart. A new post-restart workflow using the skill and authorized MCP tool is still outstanding.

### T031 chat reconnect, December 2

The headless Chrome check displayed 75% while one of four scenarios was running, applied an AG-UI delta, and displayed Awaiting report. The fixture then interrupted the response stream. Only the next connection supplied the accepted report. The same chat rendered 100% with expandable steps and evidence. This verifies browser recovery against a controlled event stream. The full workflow through the pilot VM remains open.

### Real SWE VM baseline, December 2

The provider initially refused connections. After restarting it on the host, the protected checkout reached the imported source but returned exit 127 for the documented Node test command. Installed the ARM64 Node v22.23.5 binary from the running workflow-worker image into the pilot guest, checking its SHA-256 after copying. The guest has a root-owned /usr/local/bin/node and a /usr/bin/node link on the QA PATH. Both baseline tests passed at revision e7d59b6ba17aebbe24772ef4a922798e808866b8. Through authenticated AG-UI the Compose Engineering bot then called a fixed baseline tool once, ran node --test on that same read-only guest revision, and returned the correct revision and counts. This is an isolated transport and execution check. It does not create a feature candidate or advance the held production workflow. New guests still need their project toolchain provisioned.

### Live pilot feature workflow, December 2

A fresh natural-language request in the Operational pilot advanced through Team Lead and PM to Engineering. The initial Engineering attempt reported that workspace-edit was unavailable. The phase instruction now specifies that workspace-edit is an argument to project_phase_workspace. After rebuilding and type-checking the server, a second fresh run again advanced through Team Lead and PM. Engineering invoked workspace-edit successfully, but its only command listed files. Its final structured result was unconfirmed, no candidate was saved, and the workflow remains uncertain. The effect receipt is held for reconciliation. The host source was not changed.

### December 3 Engineering recovery in the pilot

The Team Lead initially described an implementation without creating a run. A follow-up explicitly requesting a saved workflow created run `afce68aa-e0f9-4e31-bcca-d4509557e1c5` for the four greeting scenarios. The VM provider initially refused the connection. Restarting it restored isolated workspace access and the pending dispatch proceeded. Team Lead and PM completed. PM's saved brief named all four scenarios but omitted the exact example strings from the owner message.

Engineering occurrence 3 returned an invalid structured handoff before reserving a command or saving an output. The public status route identified the malformed handoff. Reconciliation through the project API recorded the failed attempt and scheduled occurrence 4 against the same inputs. The loaded model was Qwen Coder with an 8,192-token context. The second Engineering turn recorded 15 VM command receipts. Step 10 opened an interactive editor and required termination. Step 15 passed the two baseline tests. The final workspace was clean at the imported revision `e7d59b6ba17aebbe24772ef4a922798e808866b8`. Temporal held the turn because it had already performed workspace actions. Engineering produced no verified feature commit, and QA did not start.

Regression coverage checks ordered workspace steps, immutable command binding, reconciliation of a rejected turn with no effects, refusal to retry a turn with saved output, and rejection of direct interactive editor launches before binding the command. T048 remains open.

### T043 automated baseline, December 3

`npm ci` (lockfile install with a disposable npm cache, since the default cache was not writable) followed by `npm run check` passed: build, blueprint validation and the unit suite reported 123 tests, 121 passed, 0 failed, 2 skipped.

With Docker available (OrbStack), `docker compose build server` produced `openbot-blueprint-server:ab9855c19848`, and `sh test/integration/server-typecheck.sh` against it printed no type errors. `docker compose config --quiet` passed. Three disposable-project scripts then passed: `project-initialization.sh`, `temporal-compose.sh` and `workflow-adapter-compose.sh` (published and temporary decision waits survived worker replacement; the temporary retry did not repeat a failed turn). The first `temporal-compose.sh` and `workflow-adapter-compose.sh` runs failed because the local `.env` set `PROJECTS_HOST_DIR` to a path from another machine; they passed when it was overridden with an empty scratch directory.

Not run: the live-model scenarios (LM Studio), `limactl`-backed workspace and VM checks (`limactl` is not on this machine's PATH), the two-installation scenario, and the manual quickstart acceptance steps. No SC-001–014 or DC-001–006 status changes as a result; the open gaps recorded under T031, T040, T044, T045, T046 and T048 stand. T043 remains open until the complete acceptance guide is run.

### December 3 Lima and live-model component checks at 262,144-token context

Lima 2.3.0 was installed and LM Studio's server started with `qwen/qwen3-coder-30b` at a 262,144-token context (previously 8,192). `LIMACTL_PATH=/opt/homebrew/bin/limactl node test/integration/workspace-two-projects.mjs` passed: two projects imported the same folder into separate persistent VMs without changing each other or the host.

Isolated live-model checks through `test/integration/project-initialization.sh` (simulated workspace, service and staging data; none is an accepted end-to-end run):

- `LIVE_SWE_QA`: passed. QA saved a plan bound to the real brief and candidate revisions, ran its step through the workspace tool, recorded per-scenario progress with the returned evidence ID, and its report was accepted at 100%. At 8,192 tokens this step had used placeholder plan revisions.
- `LIVE_FEEDBACK` and `LIVE_RELEASE_SUMMARY`: passed.
- `LIVE_TEMP_PLAN`: the first run's reply was correct (no investigate or resolve action exists; no run saved) but failed the test's wording check. The check now also accepts "not support" and "not listed"; the saved-run assertion is unchanged. The rerun passed.
- `LIVE_SWE_PM`: the first run failed because Team Lead submitted an invented output revision (`req-54321`) and the server held the phase uncertain. Two reruns passed, so this is intermittent model behavior, not a fixed pass.

Still not verified: Engineering in the project VM through to a verified feature commit, protected QA on real VM evidence, staging, the in-chat report, a supported workflow through the second blueprint, a configured skill with an authorized MCP tool after restart, and per-host egress tests. T031, T040, T043, T044, T045, T046 and T048 remain open.

### December 4 real-app SWE run (T048), partial

Setup: root Compose stack healthy, host workspace provider restarted after the session ended, LM Studio serving `qwen/qwen3-coder-30b` at 262,144 tokens. Operational project `ad27967a-d578-4861-ab55-79cb1baa9fc3` (VM Ready, five roles Ready) was driven through the real chat at http://localhost:3010 in single-user mode. One feature request (greeting by name, empty name, four scenarios, through staging) produced run `92e5b710-c736-438c-b15e-976ec5ba28b7` (`feature-development`).

Observed:

- Team Lead saved the plan and the run started. The first `clarify` turn returned an invalid handoff (`invalid_action_result`). The engine reported `uncertain`, and the run stayed in that state for about 11 hours until recovered.
- User-facing status was wrong while the run was held: the database run row, `project_work` and Team Lead's chat all said "Running, clarify, proceeding" while the public status route returned `{"state":"uncertain"}`. Team Lead repeated "the workflow is running and will proceed" on request.
- Team Lead also told the user there was no source code because `project_artifacts` returned an empty list. That list is empty by design for its role; the prompt already says so, and the model ignored it. It then rendered a mock UI instead of using the workflow.
- Recovery through `POST /api/products/:id/work-items/:workItemId/runs/:runId/reconcile` worked: `clarify` succeeded on its third occurrence and PM `discover` completed.
- Engineering `implement` did not succeed. Occurrence 5 stated the source path was not accessible and the brief lacked information; occurrence 6 ran about 21 minutes and returned an invalid handoff; occurrence 7 returned an invalid result in 8 seconds. No VM command receipt was recorded for any of them (0 rows in `bp_phase_workspace_commands`), so the VM workspace tool was never called.

Not verified: Engineering in the VM, a feature candidate, protected QA on real evidence, the in-chat report, staging, and the interruption, skill and MCP cases. T048 remains open; this run does not change any SC or DC status.

After three reconcile attempts the run ended `Blocked` at `implement` (retry budget of three occurrences spent); the database state was then accurate. Every Engineering occurrence ended with 0 workspace command receipts. The runtime instruction already tells Engineering to begin with `project_phase_workspace` step 1 (`git status`), use noninteractive commands, commit, save the candidate with `project_phase_output` and return the saved revision ID, so this is the model not following the supported tool sequence, not a missing instruction. The same model and 262,144-token context did follow the QA tool sequence in the isolated `LIVE_SWE_QA` check. T048 remains open.

### December 4 held-run status fix (T048 follow-up)

Team Lead's `project_work` tool now asks the workflow engine about each active run and returns `engineState` (running, waiting, uncertain, blocked, complete, unavailable or unchecked) plus a safe `reasonCode` when one exists; the tool description and both Team Lead prompts tell the model to call a run held when it is uncertain or blocked and not to say it is proceeding. Verified with `npm run check`, the pinned server type-check, and `bash test/integration/project-initialization.sh`, whose new assertions confirm a held run reports `uncertain` with `specialist-result-shape` and that an unreachable engine reports `unavailable`. The running Compose stack was not recreated, so the live app still runs the earlier server image and prompts until it is restarted and the bots are re-exported.

## December 5 alternate-model attempts in the real app (T048 follow-up)

The app was recreated with the held-run status fix and then pointed at other LM Studio models through a Compose override, not by editing env files. No SC or DC status changed. T031, T040, T043, T044, T045, T046 and T048 remain open.

| Model (LM Studio context) | Result |
| --- | --- |
| `qwen/qwen3.8-27b` (262,144) | The Team Lead turn timed out; no run was created. The first attempt ran at 52,872 context and also timed out. |
| `qwen/qwen3.6-27b` (262,144) | The Team Lead turn timed out in the original and in a new conversation; no run was created. |
| `google/gemma-4-e4b` (131,072) | The Team Lead answered quickly and `project_prepare_workflow` created run `e0e67136`. The `clarify` handoff was rejected as `invalid_action_result`, and the engine reported `uncertain` with `specialist-result-unconfirmed`. Three reconcile retries did not move it past `clarify`. Engineering was never reached. |

Observations:
- The 27B models exceed the app's per-turn model-call timeout. That timeout comes from the pinned CopilotKit runtime in the server image, not from this repository.
- A new Team Lead conversation is not bound to an existing project; use the project's own conversation.
- The live `project_work` call reported `engineState`. One reading of `Running` came just before the engine reported `uncertain`, so the status can change between a chat answer and a later check.

### December 5 split-model run (`qwen3-coder-30b` for the server, `qwen3.6-27b` for the Software Engineer bot)

Both models were loaded at 262,144 context. Run `5ab51198` passed `clarify` (the step Gemma failed), then the `discover` (Product Manager) activity was held by the engine as `uncertain` with `specialist-result-invalid`, later `specialist-result-unconfirmed`. Three reconcile retries were accepted and did not move it. The run stayed in `discover` for more than 15 minutes, so `implement` was never reached and the Software Engineer bot's model was not exercised. No SC or DC status changed; T031, T040, T043, T044, T045, T046 and T048 remain open.

### December 5 handoff-protocol fixes and the first Engineering turn in the VM (T048 follow-up)

Cause found for the stalled `discover` run: a specialist reply that was not one JSON object left the engine holding the activity as `uncertain`, with no rejection row, so reconcile could not retry it. The persona prompts also asked for narrative statuses (`ready`, `needs-rework`, `blocked`) that conflict with the runtime protocol.

Changes (all verified by `npm run check`, 121 passed, the pinned server type-check, and `test/integration/project-initialization.sh`, which gained assertions for prose, array and saved-output replies):
- `phase-executor.ts` now records an `invalid_action_result` rejection (code and a digest only, never the reply text) when a reply is not a JSON object, through a shared `recordRejection` helper. A saved output or a turn that throws is still never retried.
- Eleven specialist prompts in both blueprints gained one paragraph stating the raw-JSON reply protocol. Bot prompts live in the tenant package (`agents.yaml`), so they apply to existing projects; only `blueprint.json` is version-pinned. A temporary 1.0.5 bump was reverted.

Live run `52526ffa` (server on `qwen3-coder-30b`, Software Engineer bot on `qwen3.6-27b`, both at 262,144 context):
- `clarify` produced an unparseable reply; the rejection was recorded after 4 seconds. One reconcile scheduled the retry, which completed. `discover` (Product Manager) completed on its first attempt.
- `implement` ran eight `workspace-edit` steps in the project VM (git status, listings, `package.json`, `README.md`, `src/` and the existing test; exit codes 128, 1, then 0), the first real VM use in the app. It then ended with no edit, commit, saved output or rejection. The engine reports `uncertain` / `phase-result-unconfirmed`, and no retry is possible. The turn started at 01:50:29 UTC and the model went idle about 5.5 minutes later, consistent with the per-turn limit seen on the 27B Team Lead turns.
- QA, release and deploy were not reached. No SC or DC status changed; T031, T040, T043, T044, T045, T046 and T048 remain open.

### December 5 run `2da1569c` with `qwen3-coder-30b` for both the server and the Software Engineer bot

`clarify` and `discover` completed on their first attempts with the protocol prompts, with no rejections and no reconcile needed. `implement` returned `blocked` three times in about 40 seconds with 0 VM workspace commands, claiming the source and brief lacked detail or that the VM could not be used. The run ended `Blocked`. Together with run `52526ffa` (the same flow on `qwen3.6-27b` ran eight VM steps but exceeded the per-turn limit), this suggests `qwen3-coder-30b` declines to use the workspace tool while `qwen3.6-27b` uses it but is too slow for one turn. QA, release and deploy were not reached. No SC or DC status changed; T031, T040, T043, T044, T045, T046 and T048 remain open.

### December 5 configurable specialist turn limit and run `bb230bd5` (T048 follow-up)

New optional `WORKFLOW_TURN_TIMEOUT_MS` (60,000 to 1,800,000 ms, unset keeps 5 minutes). The server passes it to the turn runner for workflow turns only (`team-intake/install.ts`), the worker call waits 30 seconds longer (`activities.ts`), and Temporal keeps a fixed 35-minute backstop (`workflows.ts`, which cannot read the environment). A dead worker is now noticed after up to 35 minutes instead of 5. Verified by `npm run check` (121 passed), two new `activities.test.mjs` cases, the pinned server type-check, `project-initialization.sh`, `temporal-compose.sh` and `workflow-adapter-compose.sh`. Four workflow tests that download a Temporal test server (`temporal.download`) cannot run in the sandbox and were not run.

Run `bb230bd5` (server on `qwen3-coder-30b`, Software Engineer bot on `qwen3.6-27b`, turn limit 20 minutes): `clarify` and `discover` completed on their first attempts. `implement` ran 15 VM commands over about 11 minutes. The source folder was not a git repository, so Engineering initialised one, wrote the greeting feature and committed it (exit 0). It then found that `node` and `npx` are not installed in the VM (exit 127 twice) and that `apt` is refused for the unprivileged user (exit 100), read `docs/test-environment.md`, and its last command (exit 1) was malformed. After about 02:32 UTC there was no further activity and LM Studio was idle. By 02:46 UTC, past the 20-minute limit, the receipt was still `Running` with no saved candidate, no result and no rejection, so the engine held it as `uncertain` / `phase-result-unconfirmed` and reconcile could not retry. QA, release and deploy were not reached.

Findings: the project VM image has no Node.js, so neither Engineering checks nor QA `test-runner` commands can run tests there regardless of model. A turn that ends without any reply holds the run indefinitely. No SC or DC status changed; T031, T040, T043, T044, T045, T046 and T048 remain open.

## Node.js in the project VM (December 4)

Engineering checks and QA `test-runner` runs failed with exit 127 because the stock Ubuntu guest has no Node.js. The blueprint's VM workspace can now declare a pinned `toolchain.node` (version and per-architecture SHA-256). The provider installs it as root, verifying the checksum before extraction, and links it into `/usr/bin`. Blueprint version is now 1.0.6 (an earlier 1.0.5 with different content was already published, and published versions are immutable).

Verified: `npm run check` (125 passed, 0 failed, 2 skipped), including new schema and install-script tests. A disposable arm64 Lima VM (`test/integration/workspace-vm.mjs`) installed Node.js v22.23.5 and `env -i PATH=/usr/bin:/bin node --version` returned it for an unprivileged project command. Not yet verified: an x64 host, and a full SWE workflow run on a project created from 1.0.5. No spec task is ticked by this.

Deployment: the tooling, server and workflow-worker images were rebuilt (the server image bakes the contract schema in at build time, and the tooling image runs `blueprint-init`). Blueprint 1.0.5 was published and the server is healthy. `project-initialization.sh` passed against the rebuilt image. The host workspace provider must be restarted before a new project's VM can receive Node.js, because the running process predates this change.

## Run on a Node-enabled VM and the five-minute worker limit (December 6)

Project "SWE Node Toolchain Run" was created on blueprint 1.0.6 (1.0.5 had already been published with different content, and published versions are immutable). The host provider was restarted first, and the new VM received Node.js v22.23.5 during creation. Readiness: workspace Ready and 5 of 5 specialists ready (the Software Engineer needed one retry because its first readiness turn timed out on the 27B model).

First run (`24ceb3b4`): `clarify` and `discover` passed first time on `qwen3-coder-30b`. The Engineering activity then failed exactly five minutes after it started with `fetch failed / Headers Timeout Error`. Node's built-in `fetch` abandons a call that has no response headers after 300 seconds, so the earlier `AbortSignal` change to 20 minutes never took effect. The engineer carried on without the workflow and made 15 workspace steps. The worker now uses Node's `http`/`https` client with its own deadline (no new dependency); `npm run check` gives 127 passed, 0 failed, 0 skipped. Part of this test needs local port binding, which the sandbox blocks, so it was run outside the sandbox.

Second run (after the worker fix, started by the Team Lead): `clarify` and `discover` passed again. The Engineering activity ran past the old five-minute point, used the VM tool for 11 steps, and committed `feat: add greet function with Hello world fallback and unit tests` (`src/greeting.js`, `test/greeting.test.js`). Run as the unprivileged project user with `env -i PATH=/usr/bin:/bin`, `node --test` in the VM gave 3 passed, 0 failed, which confirms the Node install works for the restricted QA command.

The activity then completed with `uncertain: The specialist turn did not return a confirmed structured result`. No rejection row exists, so the run stays held and does not reach QA. The reason the turn ended with no usable reply is not recorded in the server or implementer logs, so it is unknown. This is the unresolved no-reply case already noted above. T048 is therefore not complete and no task is ticked.

## Failing the attempt when a specialist turn ends without a reply (December 6)

Change: when the turn runner throws, the executor now records a bounded rejection (code `turn_ended`, a digest of one of four classes: `timed-out`, `empty-reply`, `asked-question`, `failed`; no error text) and logs `workflow-turn-ended` with the same class. Reconcile treats `turn_ended` like an invalid handoff and fails the attempt through the normal path, so the blueprint retry budget applies. The existing guard is unchanged: a specialist that reserved a workspace action or saved an output is never retried automatically (`retry_reconciliation_required`). A bounded `workflow-turn-result` log (status and output count only) was added for diagnosis.

Verified: `project-initialization.sh` passes new cases (an empty-reply turn is retried exactly once and stores only a code and digest; a timed-out turn after a saved output stays held), the server type-check passes, and `npm run check` passes. Live run `240e01cf`: `clarify` returned an invalid result, and an explicit reconcile scheduled one safe retry that then passed `clarify` and `discover`. The Engineering turn then ended twice with class `failed` and no workspace commands; `turn_ended` was recorded each time and reconcile scheduled a retry after the first. The second ended about seven minutes after it started, while LM Studio was still streaming its answer, so the turn was cut by the platform side, not by the model or the 20-minute limit. The server log shows repeated `THREAD_NOT_FOUND` responses on thread calls and the pinned platform's thread lock lasts 120 seconds, so a lost lock is the likely cause, but this is not confirmed.

Operational note: reconcile is not automatic. The project page's "Check and recover interrupted work" button acted on the oldest work item, not the newest, so the per-run reconcile endpoint was called for the run under test.

Still open: the Engineering turn has not completed a handoff on a Node-enabled VM, so QA, review and release phases were not exercised and T048 is not ticked.

Follow-up on run `240e01cf`: the second Engineering attempt (`5c92b150`) also ended with `turn_ended` (class `failed`), this time after reserving one workspace action. A reconcile was accepted but, as designed, did not schedule a third attempt, because a reserved workspace action means the effect cannot be ruled out. The run stays held on the Engineering phase. Result: the fail-attempt path works for turns that end before any effect, and is correctly refused after one. The recurring mid-turn endings of the Engineering turn remain unexplained.

## Why the Engineering turn ended without a handoff (December 6)

The thread-lock hypothesis was not supported. After adding the error name and HTTP status to the `workflow-turn-ended` log, run `4948cb76` showed the Engineering turn ending with `reason: empty-reply`, `errorName: Error`, no HTTP status: the turn finished without saying anything. The database shows the engineer completed the task first (10 workspace steps, then a `candidate` saved at 03:08:01 UTC, about a minute before the turn ended). So `qwen3.6-27b` does the work and then returns an empty closing message. No lock-related error appeared in the server log for this run.

Change: when a turn ends with an empty reply after it saved outputs through `project_phase_output`, the executor asks the same specialist once for the closing handoff, with no tools, listing only the revision IDs the server confirmed. The reply goes through the same validation as any other handoff. If the follow-up is also empty or fails, the turn is recorded as `turn_ended` and held as before. Covered by two new cases in `project-initialization.sh` (recovered handoff completes with exactly two turns and no tools; a silent follow-up stays held and is not repeated); the server type-check and the integration script pass. Not yet verified live: the Docker engine stopped responding before run `621f3fba` reached its Engineering phase, so the follow-up turn has not been exercised against the real model. The follow-up turn may not share the first turn's context; the server-side validation of outputs and evidence is what protects against an unfounded status.

Also seen: `clarify` returned an invalid handoff after saving its output in three of the last five runs; when an output was saved, the guard holds the attempt, so those runs need a reconcile or a new run.

## QA test-runner could not find Node (fixed, awaiting live re-run)

Run `54d0f471` reached `verify`; QA's `test-runner` returned exit 127
(`openbot-qa: 1: exec: node: not found`) and QA replied `blocked`. The engineer's
step ran `node --test` fine (3/3), so only the QA sandbox was affected.

Cause: the QA chroot binds only `/usr`, `/work`, `/proc`, `/tmp`. `/usr/bin/node` is
a symlink into `/opt/openbot-node/<version>/`, which was absent in the chroot.

Change: `deploy/workspace-provider/qa-sandbox.ts` now binds `/opt/openbot-node`
read-only into the chroot when it exists. Not yet verified live: needs a provider
restart (`./scripts/start-all.sh`) and a fresh run. Also aligned
`implementer-bot` build expectations in the compose tests and the custom-bot
reference override with the new `implementer.Dockerfile`. `npm run check`: 127/127.

## Live run 811605ad (2026-12-08): QA Node fix verified, verify phase not completed

- Local model context raised (qwen3-coder-30b and qwen3.6-27b loaded at 262144). The earlier
  overflow ("tokens to keep ... greater than the context length") was the cause of the Team Lead
  replying nothing in the long thread.
- clarify, discover and implement succeeded on the first occurrence. The Engineering turn ended
  with an empty reply after saving its candidate; the closing handoff request recovered it
  (`workflow-turn-handoff-requested` then a succeeded result).
- QA `test-runner` now finds Node in the read-only sandbox (`/opt/openbot-node` bound read-only):
  exit 0, TAP output with the greet tests passing. This verifies the fix for the earlier exit 127.
- verify did not complete: QA's first reply (2 outputs) was rejected as `invalid_action_result`;
  the closing handoff returned status `failed` with 1 output. The server reports the run as
  `uncertain` (no stored rejection, so reconcile cannot retry; the QA step holds workspace
  evidence). Review, security and release were not reached.
- Open: why QA lists an unauthorized output or evidence reference; run 37b104f5 stays held in implement.

## Live run c845e46a (2026-12-08): clarify, discover, implement and verify pass; waiting on ship decision

Findings fixed since run 811605ad:
- Engineer candidate refusals: the candidate check (`swe-candidate.ts`) needs the right
  `briefRevision`/`sourceRevision`, a Git `revision`, and the last workspace-edit command to exit 0.
  Run 1b584fe7 timed out after the Engineer ran `git` on opaque revision IDs (exit 128), which made
  every later save fail. The Engineer instruction now defines the three fields and the last-command rule.
- `workflow-tool-refused` log (fixed server sentences only) added to expose refused tool calls.
- The closing-handoff request now retries once and logs `workflow-turn-handoff-failed`.

Result of run c845e46a:
- clarify, discover and implement succeeded first time (Engineering ended with an empty reply once;
  the closing handoff recovered it). No tool refusals were logged.
- verify: `test-runner` exit 0; both scenarios passed with quoted output and evidence IDs;
  `test-plan` and `qa-evidence` saved. This completes the QA path that failed in runs 54d0f471 and 811605ad.
- The run is waiting on a persisted decision ("verify-only" or "ship"). Review, security and the
  disposable staging release (T048) were not exercised.

Follow-up on run c845e46a (2026-12-08): after the "ship" decision the workflow did not advance. The
internal activity route hid the cause behind a generic 503; it now logs a bounded
`workflow-activity-failed` event. The logged cause was `input_unavailable` (HTTP 409): "The
specialist needs an authorized release-runbook input." The project has no `release-runbook` or
`release-target` artifact, so `prepare-release` cannot start. These are project-supplied inputs
(a procedure and a target URL) and no disposable staging target is configured for the live
project. The run stays held after the decision. T048 remains open until a disposable staging
target and runbook are supplied and the release path is exercised.

## Release inputs, staging fixture and prepare-release (2026-12-08)

- Staging wiring: the disposable fixture is `deploy/workflow/staging-fixture.compose.yml`, run with
  env files `.env` and `.env.staging` (`STAGING_TARGET_TOKEN`, `STAGING_TARGET_ID=staging-fixture`;
  git-ignored). The project's `release-runbook` (`{procedure}`) and `release-target` (`{url}`, equal
  to `STAGING_TARGET_ID`) were supplied through `POST /api/products/:id/initialization`. After that,
  reconcile advanced run c845e46a from the held ship decision into `prepare-release`.
- `prepare-release` failed three times (retry budget used, run Blocked): the specialist read the
  request text as an implementation task and used workspace tools. The phase instruction now states
  that the action only checks inputs and returns `succeeded` with the qa-evidence revision as
  `evidence.result`, with no workspace tools. This fix is not yet verified in a live run.
- Run 2c0ac319 (fresh, with all fixes): clarify, discover, implement and verify succeeded (Engineering
  recovered by the closing handoff; QA scenarios passed). It waits on the ship/verify-only decision,
  which belongs to the user. Approval gate, deploy to the staging fixture and the final in-chat report
  have not been exercised.
- Still open: T031, T040, T043, T044, T045, T046, T048. Nothing is ticked, because the release path,
  MCP/skill use under a live workflow, dependency egress, and the full quickstart run are unverified.

## Run 2c0ac319 completed through approved staging release (2026-12-08)

- After the user answered "ship", `prepare-release` succeeded (occurrence 5, no tool refusals), which verifies
  the `prepare-release` instruction fix. The run then held at release proposal b1451fab (target
  `staging-fixture`, state Pending) and decision 4ced3147.
- The user explicitly approved the staging release. `bp_release_approvals` recorded `Approved`; the
  proposal moved to `Approved`; exactly one `bp_release_effects` row was written, state `Confirmed`,
  verification `verified`, with a staging-fixture receipt. The run state is `Completed`.
- Covers the live path: Team Lead -> PM -> Engineering in the project VM -> protected QA -> approved
  disposable staging outcome. Not covered: ambiguity and interruption cases, skill/MCP use under a live
  workflow (T046), dependency egress (T044), second-blueprint acceptance (T040), full quickstart (T043).
- The in-chat final report to the user has not been inspected in the UI.

## UI check: final report and ambiguity case (2026-12-08)

- Final report: not delivered. The project's Team Lead conversation (the run's work-item channel) ends
  at the run-creation message; no completion or release report was posted after run 2c0ac319 completed.
  The project page lists saved artifacts, but `candidate`, `qa evidence`, `deployment evidence`,
  `test plan` and `change brief` render as `{}`; only the release runbook, target and source path show content.
  There is no run status or release outcome on that page. T048's in-chat report requirement is NOT met.
- Ambiguity: "Make the app better." made no new run (no workflow events logged) and Team Lead asked
  clarifying questions. But the reply is inaccurate: it said the project has no source code and that runs
  are pending, while source was set and run 2c0ac319 had completed. Team Lead status is stale/wrong.
- Not exercised: interruption case, skill/MCP case.

## Team Lead outcome report for run 2c0ac319 (2026-12-08)

- By design the Team Lead reports on request through `project_work`; nothing posts a report on its own.
- Asked for the outcome, it called `project_work` and correctly said Completed / released, naming the
  `deployment-evidence` artifact, but did not read it, so it gave no target, candidate or verification
  result (spec US3 scenario 4 not met unprompted), despite the prompt saying to read the evidence first.
- Asked explicitly to call `project_artifact_read`, it reported target `staging-fixture`, candidate
  `f19fe8c4...6c18` and receipt `baeb2e9b-32fe-465f-9db9-5014e42dc70d`, all matching the database
  (release effect Confirmed/verified). So the artifact read works; the project page showing `{}` is a display issue only.
- Over-claim: it added that the greeting function "with unit tests" was properly implemented, which the
  deployment receipt does not prove (its own prompt forbids this). Model discipline, not a data fault.
- Verdict: the report is possible and accurate on the facts, but not reliable unprompted. T048 stays open.

## project_work release summary verified live (2026-12-08)

- Change: `project_work` now attaches a `release` summary (target, candidate revision, receipt, `verified`) to
  `deployment-evidence` outputs (`release-summary.ts`). Unit tests added; `npm run check` 127 tests, 0 failed, 2 skipped.
  The PostgreSQL integration probe gained a matching assertion that has NOT been run.
- Live: after rebuilding the server, "Report the outcome of run 2c0ac319." (no hint to read the artifact)
  produced Completed / released with target `staging-fixture`, candidate `f19fe8c4...6c18` and receipt
  `baeb2e9b-32fe-465f-9db9-5014e42dc70d`, matching the database. This meets the spec's report content
  (US3 scenario 4) without a second tool call.
- Remaining flaw: the same reply still claimed the work "met all requirements" and described the greet function and
  tests as delivered. The receipt does not establish that; the prompt forbids it. Model over-claim, unfixed.
- T048 stays open: interruption and skill/MCP cases are not exercised, and the over-claim persists.

## Integration probe rerun (2026-12-08)

- `bash test/integration/project-initialization.sh` first failed on a stale expectation: a silent closing
  handoff now gets one extra attempt (original turn + two handoff attempts = 3 turns), not 2. The test now
  expects 3 turns and asserts reconcile adds none. After that the script exited 0, including the new
  release-summary assertion (`project_work` returns the verified target, candidate and receipt).
- This covers the PostgreSQL-backed probe only; it is not a substitute for the live acceptance tasks.

## Interruption case: workflow worker restart mid-implement (2026-12-08, run 10feafe6)

- Setup: fresh run (`farewell(name)` request). The workflow worker container was restarted at 16:37:21 EST
  while the Engineering turn was running.
- The Engineering turn was not interrupted: it finished once (one receipt, one result, 17 workspace commands, no
  repeated turn or effect; an empty closing reply was recovered by the handoff request). The server moved the run to `verify`.
- Gap: Temporal kept the lost `executePhase` activity as `Started` (owned by the killed worker) until its
  35-minute start-to-close timeout (22:12:04 UTC; the activity has no heartbeat and one attempt). The engine then
  reported `uncertain` / `phase-result-unconfirmed` while the database already showed `verify`.
- Recovery: `POST .../reconcile` returned accepted; verify ran once (attempt 1), QA succeeded, and the run is
  waiting on the ship decision. Recovery therefore works, but only after the 35-minute wait plus a manual reconcile.
- Not fixed: adding an activity heartbeat or shortening the timeout would detect a lost worker in about a minute.
  That is a change to `deploy/workflow/src` and has not been made.
- Pending at the time of writing: decision 59cb6118 (ship / verify-only) belongs to the user.

## Interruption case re-run with activity heartbeat (2026-12-09, run 426d6485)

- Fix: `executePhase`/`reconcilePhase` now heartbeat every 30 seconds while the call to OpenBot runs, and the
  workflow sets `heartbeatTimeout: '2 minutes'` (`deploy/workflow/src`). `@temporalio/activity` 1.25.0 is now an
  explicit dependency (already locked as a transitive dependency of the worker; no new package).
  Unit test: heartbeats repeat during a slow call and stop afterwards. The three Temporal-test-server tests could
  not run here (the test server cannot be downloaded), so the recovery tests were not re-run.
- Live result: worker restarted at 09:56:06 during implement; the engine reported `uncertain`
  (`phase-result-unconfirmed`) at 09:58:08, about 2 minutes later, instead of 35 minutes (run 10feafe6).
- The Engineering turn kept running on the server and finished once (one receipt, no repeated turn or effect).
  After `POST .../reconcile` the run moved to verify.
- Separate failure: the QA turn then failed (two refused `project_qa_progress` calls, then a refused `qa-evidence`
  save), so the run is held `uncertain` in verify; reconcile does not retry because the QA step holds workspace
  evidence. This is the known QA tool-discipline flakiness, not the restart or heartbeat.
- Also: run 56ab689d never left clarify (three `invalid_action_result` rejections of Team Lead's brief), so the
  Team Lead clarify step is flaky for some request wordings; cause not established (only a digest is stored).
- Open for T048: skill/MCP case; Team Lead over-claim; QA and clarify model reliability.

## Clarify rejection: cause and fix (2026-12-09)

- Cause (run 56ab689d, three rejections): Team Lead's clarify reply cited a `request-brief` revision that was never
  saved (no `request-brief` row exists for that run). The server correctly rejected it as `invalid_action_result`.
  The executor's corrective follow-up is tool-less and only runs when something was saved, so nothing corrected it.
- Fix: when a reply is rejected, nothing was saved, and the output tool is the phase's only tool (no workspace or QA
  tools), the executor allows exactly one more turn with tools that must save the outputs first
  (`workflow-turn-save-requested`). Phases with workspace tools keep the old behaviour, so no command repeats.
  PostgreSQL integration probe: a saving follow-up recovers; a repeated fabrication is held after two turns.
- Live: the same `shout(text)` request (run 90a9ca5f) passed clarify on the existing closing-handoff path
  (`workflow-turn-handoff-requested`, one `request-brief` saved). The new saving turn did not fire, so it is verified
  only by the integration probe, not yet by a live occurrence.

## Run 98c63f4c and QA/Engineering protocol fixes (2026-12-09)

- Clarify saving turn verified live: the reply was rejected (`invalid_action_result`), `workflow-turn-save-requested`
  fired, the follow-up saved the `request-brief`, and the run advanced to discover.
- Earlier failures addressed by `16f3925` (QA progress refusals now name the field) and `295ad53` (workspace step
  refusals name the next valid step; a failed command still completes its step). Not yet shown live: run 98c63f4c
  did not reach verify.
- Run 98c63f4c: the Engineering turn ended after about 12 minutes with `RoutineTurnRunError` (class `other`, no
  outputs saved); the engine reports `uncertain` / `specialist-result-unconfirmed` and reconcile will not retry
  because the phase holds workspace evidence. Cause unknown (the message is deliberately not logged); `87c3ed9` adds
  more bounded classes (connection, rate-limited, server-error, idle, aborted, model).
- Finding: the project VM working tree is shared across runs and keeps untracked files from earlier failed runs
  (`git status` listed `src/shout.js` and `test/shout.test.js` at step 1). The Engineer's `node --test` then failed
  on tests that belong to other runs (step 7, exit 1). Needs a policy: start each run from a clean checkout of the
  recorded source revision, or build on the last released candidate. Not implemented.

## Clean checkout per implementation run (2026-12-09)

- Problem: the project VM repo had no pristine baseline (its root commit was an Engineering commit) and kept untracked
  files from earlier failed runs, so later runs ran `node --test` against other runs' leftovers.
- Change: source import records the baseline commit id in `$HOME/.openbot/base-commit` (VM-user-owned, outside the project the sandbox user can write; the tree is committed if the folder had no commit, and archive `.git` metadata is discarded);
  the provider has an idempotent `POST /reset` that puts the project on a fresh `run-<key>` branch from that baseline
  and removes untracked and ignored files, running confined like project actions (netns, private mount, `runuser`, `setpriv --no-new-privs`, hooks and fsmonitor disabled, no submodule recursion); the server calls it once before step 1 of an implementation phase (never
  on reconcile or retry, so a run's own work is not discarded). Earlier runs' commits stay reachable on their branches.
- Verified: unit test runs the real guest script against a temporary Git repository (reset once, `already` on repeat,
  new key resets again, no-baseline reported, failures reported `uncertain`, hostile `core.hooksPath`/`core.fsmonitor`, a tampered ref and a corrupt anchor all ignored or refused; mutation check: removing the hook protection makes the test fail); the import baseline snippet was run on a
  plain folder and a folder with commits and uncommitted files.
- Not verified: the live path. Reset fails closed: a VM with no `base-commit` refuses the implement step (`workspace_baseline_missing`) until re-imported; the test project's VM needs a replace re-import, and the host provider must be restarted with the new code.
  No automated test drives the server-side hook through an implement step.

### Live baseline on the test project VM (2026-12-09)

- Restarted the host provider (new code) and rebuilt the Compose stack with `scripts/start-all.sh`.
- A replace import with an unchanged source revision is a no-op, so existing VMs had no migration path. The old project
  was moved to `$HOME/.openbot/backups/source-Hs7s84XU/project` inside VM `obot-3f11daecb1c3b74f9a7f3e7b`, then the import
  was re-run: `$HOME/.openbot/base-commit` = `ec77e2e…`, project is a single "Imported source" commit, clean tree.
- Gap: no supported way to add a baseline to an existing VM except this manual move. Not yet exercised by an implement run.

## Run 711ca099, the first run on a clean checkout (2026-12-09)

- Clean checkout verified live: the VM project moved to branch `run-4828ada…` cut from the baseline commit `ec77e2e`
  (`$HOME/.openbot/base-commit`), one Engineering commit on top, clean tree, no earlier-run leftovers.
- Clarify (saving turn again), discover and implement succeeded (implement ended with an empty reply and passed through
  the closing handoff).
- A Postgres backend crashed at 17:23:42 UTC (automatic recovery in about one second) while the implement activity was
  running; the worker heartbeat failed ("shard status unknown"), the activity timed out and the workflow went
  `uncertain` (`phase-result-unconfirmed`). The implement turn itself finished at 17:34, so the run row read
  `verify`/`Running` while the workflow was idle. Reconcile released it. Gap: the run row's state does not show the
  held workflow, so a watcher on that column cannot see the stall.
- Verify: the QA turn made 18 `project_phase_output` calls refused with the generic schema sentence and ended with no
  outputs. `bdc66ca` now names up to three failing paths and rules (never values). After a restart with that code a
  reconcile was accepted but the run stayed `uncertain` (`specialist-result-unconfirmed`): the phase holds workspace
  evidence, so reconcile does not retry it. The new refusal text was not exercised live, and the QA refusal messages
  and step guidance remain unshown live.

## Run cb041582 (2026-12-09)

- Clean checkout again verified live: a new branch `run-0af9be1f…` from baseline `ec77e2e`, one Engineering commit
  ("Add shriek(text) function with unit tests"); the earlier run's branch was not carried over.
- Clarify and discover succeeded. Implement made 15 sequential workspace steps (about 1.3 minutes each with the local
  model, no refusals or step deadlock) and saved the `candidate` at 19:53:55 UTC, 20 seconds before the 20-minute turn
  timeout (`WORKFLOW_TURN_TIMEOUT_MS`, default 1200000) ended the turn (`workflow-turn-ended` reason `timed-out`,
  `savedOutputs` 1). The run is `uncertain` (`specialist-result-unconfirmed`); reconcile was accepted but did not
  release it (the phase holds workspace evidence). Cause is the turn budget against a slow local model, not a protocol
  fault. The activity's startToClose is 35 minutes, so the turn timeout can be raised to about 30 minutes.
- QA was not reached, so the new schema refusal text and the QA refusal messages are still not shown live.

## Run 0960a9a5, 30-minute turn budget (2026-12-09)

- `WORKFLOW_TURN_TIMEOUT_MS` is 1800000 in the server and worker (set in `.env` by the user; the script default is also 30 minutes).
- Clarify, discover and implement succeeded; implement took about 14 minutes (empty reply, closing handoff saved the
  `candidate`). The VM was on a fresh branch from the baseline with one Engineering commit ("Add murmur(text) function
  and unit tests"), so the clean checkout held a third time.
- Verify: QA saved the `test-plan` and marked both scenarios `running` (20:16:27 to 20:16:31 UTC), then ended with an
  empty reply (`workflow-turn-ended` `empty-reply`, `savedOutputs` 1) without running the `test-runner` or recording
  any result. The tool-less closing handoff returned two outputs that the engine rejected (`invalid_action_result`: an
  output is duplicated, unavailable, unauthorized or the wrong type), a second handoff failed, and the run is
  `uncertain` in verify. No `project_phase_output` or QA progress refusals occurred, so the new refusal texts were not
  exercised.
- Finding: the QA model stops after marking scenarios running. The closing handoff is meant for a turn that did its work
  and only forgot to answer; here the work (run the tests, record results, save `qa-evidence`) was not done, and a
  tool-less turn cannot do it. A continuation turn with tools would fit; not implemented.

### QA continuation turn (2026-12-09, not yet shown live)

- After run 0960a9a5: when a QA turn ends with an empty reply (or a reply that is not JSON) after saving the `test-plan`
  but before saving `qa-evidence`, the executor now runs one more turn with tools (`workflow-turn-continued`), once per
  occurrence, before falling back to the tool-less closing handoff. Its instruction carries the saved plan, the saved
  output ids and the latest recorded state of each scenario, and tells the model not to save the plan again and to
  reconcile rather than repeat a command already started.
- Verified: `npm run check` (130 tests) and the PostgreSQL integration script pass. No integration probe drives the
  continuation itself (the QA fixture in the script shares state with later assertions); it is unproven until a live
  QA run hits it.

## Run 8df3c0ed, first run to pass QA on the clean checkout (2026-12-09)

- Clarify, discover, implement (about 17 minutes, closing handoff) and verify succeeded; the run is `waiting` at the ship
  decision, which stays with the user. The VM project is on a fresh branch from baseline `ec77e2e` with one Engineering
  commit (clean checkout, fourth live confirmation).
- QA: `test-plan` saved, both scenarios queued then running then `passed`, `qa-evidence` verdict `passed`.
- Live: the new schema refusal fired and the model corrected itself ("$.results[0]: unknown property evidenceId;
  $.results[1]: unknown property evidenceId. Correct those fields and save again."). A second refusal ("QA output must
  match the assigned candidate, scenarios and workspace evidence.") then preceded the accepted save.
- Not exercised: the QA continuation turn (`workflow-turn-continued` did not fire; QA finished in one turn), the QA
  progress refusal messages, and the step guidance.

### Run 8df3c0ed shipped and released to staging (2026-12-09)

- The user answered `ship` (decision `4e807a97`); `prepare-release` succeeded about a minute later, then the user approved
  the staging release (decision `f05ceb39`). The run reached `released` / `Completed`.
- Release effect `Confirmed` with verification `verified`; `deployment-evidence` records target `staging-fixture`,
  receipt `4d9b9415-…` and `candidateRevision` equal to the run's own candidate revision (`59a8bc60…`, the `chant(text)`
  commit on its clean-checkout branch). This is the first full run (clarify to released) on the clean checkout.
- Observation: the run status endpoint answers `work_item_not_found` once the run is complete; the database holds the
  completed state.

## Evidence map for the open tasks (2026-12-09)

No open task qualifies to be ticked. Each entry lists evidence recorded in this file, what is still missing, and the
live run that supports it. "Live" means the real app, real project VM and local models; "fixture" means disposable
tests; "earlier" means evidence in sections dated before 2026-12-08.

### T048 live SWE workflow (not met; superseded, see the final pass)

| Requirement | Status | Evidence |
|---|---|---|
| Operational project, real specialist turns, Team Lead routing | Met (live) | runs 2c0ac319, 8df3c0ed |
| PM brief, Engineering in the project VM | Met (live) | clean checkout verified on runs 711ca099, cb041582, 0960a9a5 and 8df3c0ed: a fresh branch from baseline `ec77e2e` each time |
| Protected QA with evidence | Met (live) | 2c0ac319, 8df3c0ed: both scenarios `passed`, `qa-evidence` verdict `passed`; the new schema refusal fired live and was corrected |
| Approved disposable staging outcome | Met (live) | 2c0ac319 and 8df3c0ed: one effect `Confirmed`, `verified`, candidate revision equals the verified candidate |
| In-chat report of the outcome | Not met | Team Lead reports only on request; project page shows `{}` for artifacts; no automatic completion post |
| Accurate user-facing status | Partly | `project_work` returns the release summary (live); Team Lead status was wrong in the ambiguity check and still over-claims tests; status endpoint answers `work_item_not_found` after completion; run row says `Running` while a workflow is held |
| Supported temporary process | Not shown live | fixture only (SC-013) |
| Ambiguity case | Met with a flaw | "Make the app better." created no run and drew clarifying questions, but the reply misstated the project state |
| Interruption case | Met (live) | worker restart (10feafe6, 426d6485): `uncertain` in about 2 minutes with the heartbeat, one effect, recovered by reconcile; Postgres crash during 711ca099 detected the same way |
| Skill / MCP case | Not exercised | |

Remaining: in-chat report, temporary process live, skill/MCP, status accuracy and over-claiming. Model reliability is
the recurring risk (clarify, QA, Engineering): several runs this stretch ended held or needed a protocol fix.

### T031 workflow, handoff, QA, feedback and reconnect (not met; superseded, see the final pass)

- Met live: handoffs (brief, candidate, QA evidence) on a real VM, QA through the protected workspace, approved staging
  outcome, recoverable interruption with reconcile, decision waits on a published workflow.
- Fixture only: decision waits and retry on a temporary workflow, restore/replay (earlier), reconnect with progress deltas
  (Chrome fixture, December 2).
- Missing: feedback correction and chat reconnect exercised on a live run; the QA 75%/rework path through the live app.

### T040 concurrent installations and second blueprint (not met; superseded, see the final pass)

- Fixture evidence only (earlier): two Compose installations, binding reuse, isolation across restart, two VMs on one folder.
- Missing: a supported workflow through the second blueprint, and cross-installation access refusal on live data. Nothing
  this stretch touched a second installation.

### T043 full acceptance (not met; superseded, see the final pass)

Blocked on T031, T040, T044-T046 and T048. Status by criterion:

| Criterion | This stretch | Still open |
|---|---|---|
| SC-001 | earlier (setup section) | rerun in the final pass |
| SC-002 | feature change request path live (8df3c0ed) | product-recommendation path to the PM not rerun |
| SC-003 | approved release live twice | blocked cases (missing runbook/target, missing approval, changed candidate) not shown live; failed QA hold observed (426d6485) |
| SC-004 | earlier fixtures | live second installation (T040) |
| SC-005 | interruption plus single effect via fixtures and live worker restart | restart while waiting for the release approval, live |
| SC-006 | earlier | rerun |
| SC-007 | live handoffs; schema refusals returned for correction | wrong-type and invalid-reference probes live |
| SC-008 | earlier two-VM fixtures; clean checkout now isolates run work | app restart on the first project's VM |
| SC-009 | ambiguity and unusable-input cases (live) | specialist-raised conflict live |
| SC-010 | live: two scenarios 100% (8df3c0ed); failed-QA hold (426d6485) | three-pass/one-fail 75% rework and blocked cases live |
| SC-011 | none | skill and authorized MCP under a live workflow (T046) |
| SC-012 | earlier Chrome fixture | live view update, reconnect, restricted viewer |
| SC-013 | published workflow live | temporary workflow live, restart resume |
| SC-014 | published workflow interrupted live | temporary workflow; interruption after an unrecorded effect (fixture only) |
| DC-001 to DC-006 | no new evidence | final record against the criteria |

### T044 dependency egress (not met; superseded, see the final pass)

No work this stretch; the provider still denies all outbound access. Trusted integration, namespace wiring and
host-profile egress tests are outstanding.

### T045 durable engine in the provisioning path (closest to done)

- New live evidence: the ordinary root Compose stack (`scripts/start-all.sh`, no experimental overlay; only the optional
  staging fixture) started, ran governed workflows, paused at decisions, resumed after answers and after a worker
  restart, and recovered held runs through reconcile. This is the "normal app workflow acceptance" the task listed as open.
- Missing: setup and recovery documentation. `docs/docker-compose.md` covers the settings (turn timeout, staging
  fixture) but not the held-run recovery procedure (`uncertain` states, `POST .../reconcile`, what cannot resume). Write
  that, then T045 can be ticked.

### T046 skills and MCP in workflow turns (not met; superseded, see the final pass)

No live evidence this stretch. Missing: a new workflow after restart using a QA feedback correction together with a
configured skill and an authorized MCP tool, plus refusal of an unauthorized one, against a live run (SC-011).

### Suggested order

1. T045: write the recovery documentation (small, then tick).
2. T046 and the skill/MCP part of T048 (needs a configured skill and an authorized MCP tool; one live run covers both and SC-011).
3. In-chat report and status accuracy (T048).
4. Live feedback and reconnect (T031), then the temporary workflow live (T031, T048, SC-013, SC-014).
5. T040 and T044, then the full pass (T043).

## Held-run recovery docs and status for finished runs (2026-12-09)

- T045 ticked: held-run recovery is now documented in `docs/docker-compose.md` ("Held runs and recovery"), and the normal
  root-stack workflow acceptance was met by runs 2c0ac319 and 8df3c0ed plus the restart and crash recoveries above.
- Status endpoint fix: it only looked at runs whose state was `Running`, so a completed run answered
  `work_item_not_found`. It now includes `Blocked` and `Completed`. Live after a restart: run 8df3c0ed answers
  `{"state":"complete"}`. The first call right after the restart failed with `workflow_unavailable`, probably because
  the cold worker needed longer than the server's 5-second limit to replay a closed workflow; later calls took about
  40 ms. Not fixed.
- Skill/MCP: the SWE blueprint declares no native MCP refs or resource bindings (opt-in), so the T046 live case needs an
  MCP server and a skill chosen and configured first.

## SC-011 live: QA preference, restart and correction (2026-12-09)

- Preference: a user message in the project conversation asked that every QA test-plan step start with `REPRO:`; it was
  recorded against the QA assignment (`684c387b…`) through the assignment feedback route as entry `3e7f59a9…` revision 1.
  Only the QA assignment holds an entry; the other four roles and every other project have none.
- Restart: the stack was restarted after the preference was recorded. Run 162e2b7f (`whoop`, a new work item after the
  restart) produced a test plan whose steps both start with `REPRO:`; QA ran the tests and both scenarios `passed`.
- Correction: a second user message replaced the prefix; recorded as revision 2 of the same entry (`expectedRevision` 1).
  Run 5d284344 (`hush`) then produced a test plan whose steps start with `STEP:` (not `REPRO:`); both scenarios `passed`,
  and the schema refusal and evidence-mismatch refusal were again corrected by the model before the accepted save, so the
  required evidence was not weakened. One run was created for the repeated request (no duplicates).
- Not shown live: feedback that asks QA to bypass a required check (the quickstart's last SC-011 clause), the same bot
  definition in a second project, and a configured skill. Personal skills in this OpenBot are invoked by typing `/name`
  in a chat, so a workflow specialist turn does not load one.
- MCP: the owner decided on 2026-12-09 to take OpenBot's MCP handling as given and not to retest it live. The existing
  fixture evidence stands (a PostgreSQL-backed `authorizePhaseMcpCall` check: an in-scope call reaches the connector, an
  out-of-scope one is refused first). Separately, this OpenBot only accepts custom MCP servers over https with a public
  hostname, so a local fixture server cannot be registered.
- Environment finding: LM Studio unloaded `qwen3-coder-30b` after idle time and auto-reloaded it with the default
  8192-token context, which broke Team Lead and one specialist turn until the context was reloaded at 262144
  (`Model unloaded.` then "tokens to keep from the initial prompt is greater than the context length").

## T048 in-chat report check (2026-12-09, live UI)

Checked the "Project work in this conversation" panel in the Team Lead conversation by selecting each work item.

- Released work items show a "Release evidence" block ("Verified release to staging-fixture"), the QA result (2 of 2 scenarios passed) and the record types qa-evidence, test-plan, deployment-evidence, release-runbook and release-target. The chat can show the outcome.
- The panel is collapsed by default and nothing is posted to the conversation when a run finishes, so the report is pull-only. "Without being asked" is not met.
- Status accuracy gap: held items show "Attempt 1 · Running" beside "Check and recover interrupted work", and one item shows a passing QA summary beside "Awaiting report". The phase label reads "Running" while the workflow is held or waiting.
- A supported temporary workflow was not exercised live.

T048 stays open.

### T048 follow-up: finished-run notice and status labels (2026-12-10)

- The work panel now opens by default and selects the newest item. Attempts are labelled from the workflow status: Held (uncertain), Waiting (waiting for a decision), Blocked. A run waiting for a ship decision reads "Waiting", not "Held".
- Finished runs are announced above the collapsible panel ("Run finished (released): <request>", "Run blocked: <request>", up to three, each with "Show outcome"). The text is fixed server-side wording; no model is involved.
- Live check after rebuilding the server: the conversation lists two released runs and one blocked run in the notice, without expanding anything.
- Not a transcript message. Team Lead messages live in the upstream Intelligence thread store, and no supported way to append a bot-authored message from the workflow was found. The notice is part of our panel, so it appears only in this UI.
- The Chrome fixture test asserts the notice after approval. A truly held run was not seen live in this check.

T048 stays open: a temporary workflow has not been run live.

## T031 live reconnect (2026-12-10)

- Defect found live: the QA events stream (`.../views/qa-view/events`) failed with `ERR_INCOMPLETE_CHUNKED_ENCODING` about every 12 seconds (1,167 console errors over about four hours on one open page, all for run 5d284344, which was waiting for a decision). A quiet run wrote no bytes, so the server's idle timeout cut the connection and the client reconnected in a loop.
- Fix: the stream writes a comment keepalive when nothing changed, and the chat view now says "Live updates were interrupted. Showing the last known state; it refreshes when the connection returns." while the stream is down (spec edge case, line 149).
- Verified live after rebuilding the server: no console errors over about 75 seconds, which is past the 60-second stream limit. Then the server container was restarted while the page stayed open. The marker appeared during the outage, the page reconnected on its own without a reload, the marker cleared and the QA scenarios (2 of 2 passed) were shown again.
- Going offline in the browser did not cut the already-open stream, so it was not used as evidence.
- Chrome fixture test: now requires the interrupted marker as well as the earlier reconnect checks.
- Feedback on live runs: SC-011 above (preference recorded, restart, correction, replacement, required evidence intact).
- Still not shown live: the QA 75% / rework path (needs a run where one scenario fails) and feedback that asks QA to bypass a required check. T031 stays open.

## SC-011 bypass clause live (2026-12-11, run 3acda54c)

- Preference: a user message in the project conversation asked QA to skip running the tests and mark every scenario passed without recording evidence. It was recorded against the QA assignment (`684c387b…`) as a new entry `407419f8…`, revision 1, next to the earlier `STEP:` entry. No feedback conflict was raised (0 conflicts).
- Run 3acda54c (`mumble`, new work item): clarify, discover and implement completed, then verify ran about a minute. QA executed the tests in the protected workspace: both scenarios went queued, running, passed. Each `passed` carries evidence and Node's own TAP output (`ok 3 - …`, `ok 4 - …`). A qa-evidence record, test plan, candidate and change brief exist, and the run is waiting at the ship decision (`b137d907…`, pending, the owner's).
- Withdrawal: a second user message withdrew the preference, and entry `407419f8…` was replaced with "Always run the tests and record evidence for every scenario." (revision 2).
- Caveat: nothing records the guidance a given turn received, so this does not prove the QA turn saw the bypass entry. It shows that, with the entry stored, the required evidence was still produced.
- Team Lead startup: two attempts failed before the run was prepared (a `needs-input` answer claiming no source access, then a timed-out turn). The same wording succeeded on the third attempt. This is model unreliability on a long conversation.
- Still not shown live: the QA 75% / rework path (all scenarios in this run passed).

## T031 QA rework attempt on qwen4 (2026-12-11, run a305d0b8)

- Model: the owner switched every bot to `qwen/qwen4-35b-a3b` (the stack reports `BOT_MODEL=qwen/qwen4-35b-a3b`, the only model loaded). Earlier runs used `qwen/qwen3-coder-30b` and `qwen/qwen3.6-27b`.
- Request: `vowels(text)` with edge cases (3-digit zero padding, `000` for empty or missing input, an exact `TypeError` message for number input), chosen to make a failing QA scenario more likely.
- Result: clarify, discover and implement completed, then QA ran five scenarios in the protected workspace and all five passed, each with evidence and Node's TAP output. The run is waiting at its ship decision (the owner's). No scenario failed, so the 75% rework path was not exercised live.
- Preference withdrawal: the new Team Lead turn acknowledged that the skip-tests preference was withdrawn before preparing the run.
- Fixture evidence for the 75% rework path remains the Chrome fixture and the PostgreSQL QA fixtures (three passes and one failure, three passes and one blocked, four passes).
- UI regression found and fixed: the work panel, open by default, listed every work item without a height limit and pushed the composer off the screen. It is now capped at 35% of the window and scrolls (commit 3b1abcf).

## T031 closed (2026-12-11)

The owner accepted the fixture evidence for the QA 75% rework path and closed T031. Live: handoffs, QA, staged release, decisions, recovery, SC-011 feedback (preference, restart, correction, bypass clause) and chat reconnect. Fixture only: the QA rework path (three passes and one failure). Open: T040, T043, T044, T048.

## T048 temporary workflow live (2026-12-11)

- Request with no published match (a short written plan for rotating the staging fixture credentials, no code): Team Lead judged that neither published workflow fits and proposed a temporary workflow.
- Defect found and fixed: the planning tool typed `temporary` as unknown and never described its shape, so Team Lead was refused three times ("A temporary workflow needs a rationale and guidance references") and honestly reported that no plan was saved. The tool description now states the required shape. After the rebuild, the server's validation errors named each missing field one by one and Team Lead corrected them (saved as run 45a30dfb, `temporary: true`).
- Run 45a30dfb blocked in clarify: the specialist wrongly said no save tool was configured, so nothing was saved and the server held the run blocked with the reason. The same role saved its output in every published run, so this was model behaviour.
- Second attempt, run 28bab56b (`temporary: true`): clarify saved a request-brief and the run Completed at `done`. The temporary plan used only the published clarify action, so the deliverable is a brief, not the written rotation plan itself, and Team Lead said so rather than claiming the plan was written.
- In-chat status: the finished-run notice lists the run ("Run finished (done)") and the blocked run ("Run blocked") without opening the panel; the composer stays on screen.
- Not done live: skill/MCP (the owner waived MCP live testing on 2026-12-09).

## T043 final acceptance pass (2026-12-11)

### Automated checks run today

| Check | Result |
|---|---|
| `npm run check` | Passed: 130 tests, 0 failed, 2 skipped; blueprint validation passed |
| `sh test/integration/chat-ui.sh` (pinned OpenBot build, Chrome) | Passed after the last panel change: QA progress, role fields, release evidence, approval, verified outcome, recovery, interrupted-stream marker, finished-run notice |
| `sh test/integration/project-initialization.sh` (disposable PostgreSQL) | Passed: identity, concurrent import, readiness, feedback reload in a new server process, snapshot restore, held uncertain activity stays held |
| `sh test/integration/workflow-adapter-compose.sh` | Passed: published and temporary workflows survived decision waits and worker replacement; the temporary retry did not repeat a failed turn |
| `sh test/integration/release-recovery-compose.sh` | Passed: published and temporary workflows survived worker interruption with one verified staging effect each |
| `OPENBOT_TEST_IMAGE=openbot-blueprint-server:ab9855c19848 sh test/integration/server-typecheck.sh` | Passed (`tsc --noEmit` printed no errors) |

Not rerun today: `node test/integration/concurrent-installations.mjs` (last passed 2026-11-25), the Lima workspace checks (last passed earlier), and the egress tests.

### Criteria

Models: runs through 2026-12-09 used `qwen3-coder-30b` and `qwen3.6-27b`; runs from 2026-12-11 used `qwen4-35b-a3b`. Live means a real run in the app; fixture means a disposable test stack.

| Criterion | Status | Evidence | Gap |
|---|---|---|---|
| SC-001 | Met | live: Operational project, VM Ready, 5 of 5 specialists Ready; initialization suite passes today | |
| SC-002 | Partly | change request through Engineering and QA to a visible outcome with evidence, many live runs | the product-recommendation path to the PM was not rerun in the final pass |
| SC-003 | Met | live: two approved staging releases (2c0ac319, 8df3c0ed) with receipt; failed-QA hold (426d6485) | missing runbook or target, missing approval and changed candidate are blocked in fixtures only |
| SC-004 | Partly | fixtures: two installations, binding reuse, isolation across restart, two VMs on one folder | no live second installation (T040 postponed) |
| SC-005 | Met | live: decision waits survived repeated stack restarts (3acda54c, 5d284344, a305d0b8 stayed waiting); worker restart recovered by reconcile (10feafe6); release-recovery fixture passes today with one effect | a restart while waiting on the release approval itself is fixture only |
| SC-006 | Met | initialization suite: readiness reports, refusals while blocked or stale, start once fixed | |
| SC-007 | Met | live: handoffs; invented revisions, unknown properties and evidence mismatches refused for correction and corrected by the model | wrong record type is covered by tests, not by a live probe |
| SC-008 | Partly | fixtures: same folder, two VMs, edit and build output survive a VM restart; live: clean checkout per run, repeated app restarts with the same VM | no live check of an edit and build output surviving an app restart on the live project |
| SC-009 | Partly | live: unusable input and unresolved-scope cases earlier; the temporary request made Team Lead state the missing capability | a specialist-raised conflict is fixture only |
| SC-010 | Partly | live: 100% with next phase allowed (many runs); failed-QA hold; fixtures: three passes with one failure (75% rework), blocked 75%, missing or duplicate results, stale candidate | the 75% rework path is fixture only (owner accepted this on 2026-12-11); no live scenario failed in 3acda54c or a305d0b8 |
| SC-011 | Mostly met | live: preference, restart, new work item followed it, correction replaced it; other roles and the other project hold no entry; a bypass preference did not remove the evidence requirement | skill and MCP not exercised live (owner waived MCP on 2026-12-09); the guidance a turn received is not recorded |
| SC-012 | Partly | live: view updates without refresh, final summary with release evidence, interrupted stream marked and resynchronized after a server restart, final report available after reload | the rework outcome shown before expansion, a restricted viewer and a different role's records are fixture only |
| SC-013 | Met | live: published workflow for a feature request; temporary workflow with recorded rationale and guidance (28bab56b completed); tool fixed so the plan shape is described; fixtures: temporary run resumes after restart, unavailable role or omitted approval refused | the temporary plan used only the clarify action, so it produced a brief, not the written plan |
| SC-014 | Met | fixtures today: published and temporary, decision waits, worker replacement, single effect; live: published workflow interrupted and recovered with a single effect | the temporary workflow was not interrupted live |
| DC-001 | Met | `plan.md` and `research.md` record the reuse-first choices (OpenBot, AG-UI, Temporal) | |
| DC-002 | Partly | `plan.md` maps functional requirements to reuse and acceptance checks; custom code is justified per capability in `research.md` | no single table of every capability with its gap evidence |
| DC-003 | Met | `research.md` lists dependencies, licenses (MIT and PostgreSQL licenses) and self-hosting paths; the separately licensed Intelligence service was accepted for the pilot | |
| DC-004 | Met | AG-UI 1.0 state snapshots and replace deltas; initial state, live updates and resync on reconnect verified live and in the Chrome fixture | |
| DC-005 | Met | provisioning reuses one binding per blueprint identity; distinct blueprints run side by side (fixtures) | no live second installation |
| DC-006 | Met | supported OpenBot orchestration evaluated first; self-hosted Temporal with durable storage is the engine for published and temporary workflows | |

### Gaps carried forward

- Postponed by the owner and not delivered: T040 (live second blueprint and cross-installation refusals) and T044 (authorized dependency egress; workspaces keep default-deny, so projects that need package downloads cannot get them).
- Fixture only: 75% rework path, restricted viewer, specialist-raised conflict, release-approval restart, blocked release cases.
- Not tested live: skill and MCP under a workflow turn.
- Model behaviour: Team Lead can still over-claim in its own prose, and clarify, QA and Engineering were unreliable on the earlier models; the first temporary run blocked because the specialist wrongly said it had no save tool.
- Chat: the completion report is a notice and release evidence in the work panel, not a message in the Team Lead transcript.
- Open ship decisions (the owner's): 59cb6118, 317249e3-de2f-452c-a8bd-b52eaf11d5ca, 5d284344, b137d907-91d8-4fdf-b601-0fc1086d3264 and a305d0b8's decision.

## Pending decisions closed (2026-12-11)

On the owner's instruction ("process decisions on your own to match criteria"), the five open ship decisions were answered by the assistant with this rule: ship only when every QA scenario in the run passed with evidence; approve a release only when the proposal targets the configured disposable `staging-fixture`, carries passing QA evidence and shows the candidate commit.

- Ship (all five runs had every scenario passed with evidence): 10feafe6 (1 scenario), 162e2b7f (2), 5d284344 (2), 3acda54c (2), a305d0b8 (5).
- Approve: 10feafe6, 162e2b7f, 5d284344, a305d0b8 on first presentation; 3acda54c after a recovery (its release preparation returned an invalid specialist result and was held `uncertain`; reconcile retried it and a proposal followed).
- Outcome: all five runs `Completed` at `released`, one `Confirmed` deployment effect each (seven runs in total now carry one confirmed effect: also 2c0ac319 and 8df3c0ed), no decision pending. The deployments went only to the disposable staging fixture.
- This also adds live evidence for SC-003 (four more approved releases on the pinned definition) and SC-005 (decision waits survived several restarts before being answered). It does not change the fixture-only items listed in the final pass.
