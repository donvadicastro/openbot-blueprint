# Contract: Navigation, Project Chat, and Readiness

## Sidebar and project lifecycle

| Entry | Contract |
| --- | --- |
| Projects header | Keep Projects in the app sidebar. **+ Create project** opens a compact name-only flow for eligible members. **Show archived projects** switches to a labeled archive-only list with a visible return action. Both controls have accessible names, visible focus, and hints on hover and focus. Start in the non-archived view. |
| Project list | Reuse authenticated `GET /api/products` and its project ID, name, state and authorized Team Lead channel information. For the new UI use a permission-filtered non-archived or archived result, either from the authorized list or an explicit state filter with identical access semantics. Show distinct loading, error, empty, and selected states. Opening a project navigates to its canonical Team Lead chat. |
| Project creation | Reuse `POST /api/products` with a project name and the existing idempotency mechanism. Preserve input on error. Cancel before submission creates nothing. On success navigate to the authorized canonical Team Lead chat and make setup accessible from chat and Project details. Existing bootstrapping and checks begin when their existing prerequisites are met. |
| Archived project | Open the same canonical chat and authorized details with read-only operational affordances. Viewing the archive never changes project state. Enforce archive restrictions server-side. |
| Bots header | **+ Create bot** opens the native creation flow for members with creation permission. Reuse native validation and error handling. Refresh the authorized bot list on success. The menu itself lists eligible bots and opens existing individual bot routes directly. The previous `/bots` entry and native creation deep link, where present in the pin, should land at the applicable menu or creation flow without rendering an all-bots roster. No duplicate directory entry. |

## Theme compatibility

Own the theme tokens and scoped CSS in the overlay. Apply them to blueprint-owned components and named project surfaces. Use OpenBot's available extension points and theme hooks where possible. Document necessary upstream component bindings, token mappings, and mount points where the overlay is installed. Keep selectors tied to owned markup or an upstream extension contract. A missing required binding fails the overlay build with a focused diagnostic. Theme compatibility checks run the same menu, chat, details, readiness, focus, and narrow-layout cases against the configured deployment revision and a newer compatible candidate.

### Mount points and token mappings

All OpenBot-specific bindings live in the top block of `deploy/openbot/team-intake/install.ts` (`THEME_ASSETS`, `THEME_MOUNT`, `THEME_HOST_TOKENS`, `nativeCreateBotHref`). `verifyThemeBindings()` runs first in the app stage and fails the image build with every missing binding named.

| Binding | Where | Used for | If it moves |
| --- | --- | --- | --- |
| Assets | `deploy/openbot/server.Dockerfile` copies `project-theme.css` and `project-navigation.tsx` into `app/src/components/channels/` | Blueprint-owned styles and menu components | Build fails: "Overlay asset ... was not copied". |
| Theme mount | `import "@/components/channels/project-theme.css"` added beside the `currentUserQueryOptions` import in `app/src/components/app-sidebar/app-sidebar.tsx` | Loads the theme on every authenticated page (the sidebar is always mounted) | Build fails: "Theme mount point not found". Update `THEME_MOUNT`. |
| Sidebar insertion | `<SidebarMenu className="gap-px">` and the per-item `.map(...)` in the same file | `ProjectsMenu` first; `BotsMenu` replaces the Bots item | The generic `edit()` match error names the missing text. |
| Chat header and history | Header slots and chat bodies in `channel/$channelId.tsx` and `group/$channelId.tsx` | `ProjectChatHeader`, `ProjectScrollback`, `ProjectChatWork` | The generic `edit()` match error names the missing text. |
| Bots landing | `bots.index.tsx` renders a short note instead of `BotRoster`; the native creation control and deep links stay | `/bots` and native creation links land without an all-bots roster | Update the `<BotRoster />` edit. |
| Create bot target | The first literal `navigate({ to: "/bots/<name>" })` in `bots.index.tsx`, else `/bots` | Target of the sidebar **+ Create bot** link | Falls back to `/bots` with a build warning. |

| Blueprint token | Host token | Fallback |
| --- | --- | --- |
| `--bp-surface` | `--background` (required, complete CSS color) | `Canvas` |
| `--bp-text` | `--foreground` (required, complete CSS color) | `CanvasText` |
| `--bp-muted` | `--muted-foreground` | `GrayText` |
| `--bp-line` | `--border` | 25% of the current color |
| `--bp-focus` | `--ring` | `Highlight` |
| `--bp-danger` | `--destructive` | `#b42318` |
| `--bp-radius` | `--radius` | `0.5rem` |

Owned markup is addressed only through `[data-bp-surface="<name>"]` and `bp-` classes. Surfaces: `projects-menu`, `bots-menu`, `create-project`, `project-header`, `project-details`, `scrollback`. Status colors, typography, spacing, focus, hint and narrow-layout (`max-width: 40rem`) rules are defined once in `project-theme.css`. A host that stores `--background` or `--foreground` as raw HSL components fails the build; wrap the mapping in the matching color function in `project-theme.css`.

History endpoint assumed by `ProjectScrollback`: `GET /api/products/:id/history?cursor=<opaque>&limit=<n>` returning `{ items: [{ conversationId, messageId, author: { name } | string, createdAt, text }], olderCursor: string | null }` with items chronological within a page and pages walking back in time. Items from the open conversation are not repeated; the native chat shows them.

## Project chat and details

- Canonical chat presents plain-language messages, assignments, decisions, and outcomes in one conversation. Individual work records, proof and approval details stay reachable on demand. The header shows the project name and a **Project details** control. Opening details in one activation and closing it preserves chat position and composer state.
- Historical read input is canonical project identity, optional opaque cursor, and page size. Output is chronological message items plus an older-page cursor. Item identity includes original conversation and native message ID. Render original author and time. The server checks project and origin authorization per request and omits inaccessible messages, including quote/reference payloads that would expose them. Return no legacy identifiers for hidden origins. History reads and internal dispatch notices do not initiate model runs.
- Bind raw Lead context to a server-recorded turn timestamp. Include only authorized raw project messages with timestamps in `[turn time − 24 hours, turn time]`. Supply the authorized current input explicitly. Resolve trustworthy timestamps from native server metadata or a project message-time index where needed. Exclude timestamp-unknown history from automatic context, without deleting its stored record. Apply the same rule on retries and suspended turns using the originating turn time. Use provider calls with no implicit history replay where required.
- Add only applicable, current, permission-filtered durable knowledge and authorized project/work records under a bounded context budget. Records and compact guidance may be older than the raw-message window. Do not reintroduce the old raw transcript via quoted record fields or provider replay.

## Team readiness

Reuse `GET /api/products/:id/readiness` and its project-level state. Extend the projection with a user-readable status, progress where available, and filtered details for every configured assignment. Red indicates a blocker, yellow a non-blocking issue on a Ready report, green Ready with no warning, and neutral a pending check. A shared project blocker is displayed separately. The icon has an accessible name with the worker and status, a non-color state cue, visible focus, and details opened by click or keyboard. Update status from readiness results while the view is open. Collapsed is the initial details state.
