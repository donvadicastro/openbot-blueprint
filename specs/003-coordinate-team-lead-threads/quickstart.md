# Quickstart — Validate coordinated TEAM_LEAD threads

Use disposable local Git repositories, project VMs and the private staging fixture for these checks.

## Prerequisites and commands

- Use Node.js 22 or newer, Docker Compose, a usable Lima installation for provider checks, and the repository's pinned OpenBot build. Follow the [Compose guide](../../docs/docker-compose.md) for environment setup.
- Prepare a disposable project with capacity for three active workflow runs, a provider-managed accepted Git ref, and an initialized staging target. Use root-specific test fixtures and a staging target that supports authoritative state, exact receipt lookup, and expected-generation deployment.
- Give one test member work access and a designated approver the existing release authority. Use a second test identity with restricted thread, artifact, or project access for negative cases.

From the repository root, run:

```sh
npm ci
npm run check
npm test --prefix deploy/workflow
node test/integration/workspace-vm.mjs
bash test/integration/server-typecheck.sh
bash test/integration/chat-ui.sh
bash test/integration/project-initialization.sh
bash test/integration/workflow-adapter-compose.sh
bash test/integration/release-recovery-compose.sh
OPENBOT_COORDINATED_RELEASE_TEST=1 bash test/integration/release-recovery-compose.sh
node --test test/integration/staging-target.test.js
bash test/integration/staging-fixture-container.sh
```

For the interactive trials, start the local app:

```sh
docker compose up -d --build
```

Create the disposable project in **Projects**, finish the readiness checks, and open its Team Lead conversation. Use the authorized staging fixture configured for that project.
Set `OPENBOT_TEST_IMAGE` to the pinned server image built from the current source when running the server typecheck and Compose fixtures. Give a fresh staging fixture a stable `STAGING_FIXTURE_RESOURCE_ID` for coordinated staging trials.

## Acceptance trials

| Trial | Steps and expected outcome | Spec criteria |
| --- | --- | --- |
| Thread intake and context | Submit three unrelated actionable roots and confirm overlapping work. Leave one waiting on a clarification. The other two complete. Answer in the original thread and confirm only its work advances. Repeat the same persisted send and then intentionally send text of the same content as a fresh message. Expect one thread for the replay and a new thread for the fresh send. An information-only question produces a reply and no delivery run. | SC-001 |
| Reopen and authorize | Close chat while replies and status arrive, then reopen and check thread history. Refer to an authorized decision in another thread and verify only that record is used. Repeat with an inaccessible source, revoke access during a view, and open pre-feature history. Expect safe omission, cleared protected data, and no new work from history reads. | SC-001, SC-004 |
| Isolated drafts and compatible merge | Start two independent drafts from the same accepted commit. Edit and test them concurrently, and verify each working tree and candidate remains stable while the other changes. Integrate A, then verify B is rechecked and the verified combined result contains both changes. Advance the accepted ref between validation and apply in a repeat run. Expect the stale operation to leave the ref untouched. | SC-002 |
| Conflicting merge or dependency | Create two incompatible changes, plus a separate eligible thread. After A lands, confirm B shows the scope decision and the separate thread can finish. Resolve the decision and confirm only B's held step resumes. Repeat with a genuine prerequisite and a proposed dependency cycle. Expect the pinned result or a visible cycle decision with unrelated work still eligible. | SC-002 |
| Shared environment | Prepare two approved staging releases with the same initial target state. Deploy A and try B's stale candidate using another binding to the same staging target. Expect B to wait and never displace A. Verify a refreshed candidate containing both outcomes, approve it for the exact target, deploy and verify both outcomes in the environment. | SC-003 |
| Interruption and replay | In both Git and staging trials, interrupt after the destination applies the effect and before the product records the receipt. Restart, retry or reconcile the same operation ID, and observe no duplicate effect. Repeat before the effect, and hold a competing step while outcome is uncertain. Check the reservation clears only after the destination is reconciled and the correct status returns in chat. | SC-004 |
| Find the result or next action | Give five project members one minute each to find a specified thread's latest outcome or identify why it is held and what action is required. Record how many complete the trial without assistance. At least four members must succeed. | SC-005 |

Use the [chat contract](contracts/team-lead-threads.md) and [shared-operation contract](contracts/shared-operations.md) for status and authorization expectations. Keep the relevant test results, operation IDs, accepted state comparisons, and time measurements as validation evidence.
