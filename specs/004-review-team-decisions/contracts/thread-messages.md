# Contract — Thread messages and delivery

The thread is the only way to reach a bot. A bot runs only because a delivery exists for an entry that names it.

## Message shape

| Part | Rule |
| --- | --- |
| Sender | A user, a bot, or the system. The server sets it from the verified identity. A sender cannot claim another identity. |
| Recipients | One or more named recipients. Only named bot recipients get a delivery and act. All authorized readers see the entry. |
| Summary | Human-readable text. For a gate-critical type, it contains the canonical summary line rendered from the payload. |
| Payload | Optional typed records and artifact references, validated against the blueprint type, sender role, and recipient role. Large content is referenced as an artifact revision. |
| References | The entry being answered, and for a retry the original request entry. |

## Addressing

- A bot may address another bot only when both are participants of the current stage round, or one of them is TEAM_LEAD or the user is a recipient.
- Participants can address each other, TEAM_LEAD, and the user. TEAM_LEAD adds a participant through the stage rules before a non-participant can be addressed.
- A bot not named on an entry never acts on it.
- Each delivery runs once per entry. Replaying an entry returns the existing record and creates no second delivery.
- A sender's messages per delivery and bot-to-bot entries per round are capped. When a cap is reached, the system posts a notice to TEAM_LEAD.

## Validation

1. Verify the sender's identity, thread access, and role.
2. Verify recipients against the addressing rules.
3. Validate each record against its declared type and schema, and check that the sender is a producer and each bot recipient is a consumer of the type.
4. For a gate-critical type, require the canonical summary line and reject extra text that states a different value for a declared field.
5. On any failure, write no entry, change no state, and post a system notice that names the sender and the rule that failed, so the sender can send a corrected message.

## Message types

| Type | Producer | Consumer | Gate-critical |
| --- | --- | --- | --- |
| `participant-proposal` | TEAM_LEAD | User, stage participants | Yes |
| `participant-change` | User | TEAM_LEAD, stage participants | Yes |
| `review-request` | Stage owner, TEAM_LEAD | Participants | No |
| `review-finding` | Participants | Owner, TEAM_LEAD | Yes |
| `finding-answer` | Owner, participants | Reporter, TEAM_LEAD | No |
| `blocking-question` | TEAM_LEAD | User | No |
| `response-confidence` | Responding bot | Recipients of its response | No |
| `input-handoff` | Any bot with a verified source | Named affected roles | No |
| `confidence-assessment` | Any bot | TEAM_LEAD, stage participants | Yes |
| `stage-result` | TEAM_LEAD | User | Yes |
| `user-decision` | User | Affected roles, TEAM_LEAD | Yes |
| `stage-acknowledgment` | User | Previous stage owner, TEAM_LEAD | Yes |
| `stage-rejection` | User | Stage participants, TEAM_LEAD | Yes |
| `risk-note` | Any bot | TEAM_LEAD, User | No |
| `phase-assignment` | Previous stage owner, TEAM_LEAD | Responsible role | Yes |
| `assignment-redirect` | Previous stage owner | TEAM_LEAD | No |
| `retry-request` | TEAM_LEAD | Unanswered recipient | No |
| `awaiting-reply` | TEAM_LEAD | User, TEAM_LEAD | No |
| `unavailable-declaration` | Any bot | TEAM_LEAD, User | No |
| `withdrawal` | User | TEAM_LEAD | Yes |
| `brief-structure` | PM | TEAM_LEAD, reviewers | Yes |
| `reuse-decision` | Software Engineer | Architect, Security, TEAM_LEAD | Yes |
| `dependency-approval` | Architect, Security | Software Engineer, TEAM_LEAD | Yes |
| `dependency-upgrade` | Software Engineer | User, TEAM_LEAD | Yes |
| `pattern-decision` | Architect | User, TEAM_LEAD, reviewers | Yes |
| `method-declaration` | Any bot with no declared method | Stage participants | No |
| `memory-statement` | Any bot | User | No |
| `memory-removal-request` | User | The bot holding the entry | Yes |
| `memory-removal-confirmation` | Any bot | User | No |
| `failure-notice` | System | TEAM_LEAD, or User when TEAM_LEAD failed | No |
| `message-rejection` | System | Sender | No |

## Delivery and failure

- Deliveries are claimed with a lease. A turn whose lease expires without a reply shows as failed with the error class `lease-expired`.
- An invalid or empty bot reply fails the delivery with the error class `invalid-reply`.
- The system posts a `failure-notice` entry with the bot, the request, and the error class. It never includes a stack trace, internal identifier, or credential.
- A failed delivery does not change any score, gate, or participant state. The participant stays awaiting.
- A background process never retries a failed delivery. TEAM_LEAD retries with a `retry-request` entry or escalates to the user.

## Compatibility

- User messages in the canonical channel and the existing specialist exchange are mirrored into entries in the same transaction as today. Historical threads keep their records.
- `project_ask_specialist` and `project_reply_to_lead` are replaced by one send tool that creates an entry with recipients and payload. The tool returns when the entry is accepted. It does not run the recipient inline.
- Informational questions and legacy channel-only records keep their current path.

**Verification** — Exercise multi-recipient delivery, an unnamed bot staying idle, an addressing refusal, a replayed entry, a rejected contradiction with no state change, a failed delivery with the notice, a reminder skipped after an answer, a cap notice, and the invariant that no bot invocation exists without a delivery. Covers FR-020, FR-021, FR-022, FR-024.
