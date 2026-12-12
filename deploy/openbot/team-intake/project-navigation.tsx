import { useEffect, useId, useRef, useState, type ComponentType, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconArchive, IconArrowLeft, IconFolder, IconPlus } from "@tabler/icons-react";
import { tryClient } from "@/lib/client";

/** Navigation supplied by the host app. `go` receives an app-relative URL such as /channel/abc. */
export type MenuNavigation = { pathname: string; createBotHref: string; go: (href: string) => void };
export type MenuProject = { id: string; name: string; state: string; teamLeadChannelId?: string | null };
export type MenuBot = { id: string; name: string; hidden?: boolean };

export const PROJECTS_MENU_QUERY_KEY = ["projects-menu"] as const;
const channelHref = (channelId: string) => `/channel/${encodeURIComponent(channelId)}`;
const detailsHref = (projectId: string) => `/projects?businessProject=${encodeURIComponent(projectId)}`;

async function responseError(response: Response, fallback: string) {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error || fallback;
}

// Plain left-click navigates in-app; modified clicks keep the browser's link behavior
function follow(go: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go();
  };
}

function Hinted({ hint, children }: { hint: string; children: (describedBy: string) => ReactNode }) {
  const id = useId();
  return <span className="bp-hinted">
    {children(id)}
    <span id={id} role="tooltip" className="bp-hint">{hint}</span>
  </span>;
}

/** Projects sidebar menu: create, archive-only selection, and direct links to canonical Team Lead chats. */
export function ProjectsMenu({ navigation }: { navigation: MenuNavigation }) {
  const cache = useQueryClient();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const projects = useQuery({
    queryKey: PROJECTS_MENU_QUERY_KEY,
    queryFn: async ({ signal }): Promise<MenuProject[] | null> => {
      const response = await tryClient("/api/products", { signal });
      // Without the business module the menu offers no project actions
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(await responseError(response, "Could not load projects."));
      return (await response.json() as { projects: MenuProject[] }).projects;
    },
  });
  const available = projects.data !== null;
  const visible = (projects.data ?? []).filter(project => (project.state === "Archived") === archived);
  const listLabel = archived ? "Archived projects" : "Projects";

  function closeDialog() {
    setCreating(false);
    // Focus moves back once the modal dialog has left the page
    setTimeout(() => createButton.current?.focus(), 0);
  }
  async function created(project: MenuProject) {
    await Promise.all([
      cache.invalidateQueries({ queryKey: PROJECTS_MENU_QUERY_KEY }),
      cache.invalidateQueries({ queryKey: ["business-projects"] }),
    ]);
    setCreating(false);
    setArchived(false);
    // Setup continues in the project's canonical chat; fall back to details when no authorized channel exists
    navigation.go(project.teamLeadChannelId ? channelHref(project.teamLeadChannelId) : detailsHref(project.id));
  }

  return <div className="bp-menu" data-bp-surface="projects-menu">
    <div className="bp-menu-header">
      <a className="bp-menu-title" href="/projects" aria-current={navigation.pathname === "/projects" ? "page" : undefined}
        onClick={follow(() => navigation.go("/projects"))}>
        <IconFolder aria-hidden="true" /><span>Projects</span>
      </a>
      {available && <div className="bp-menu-actions">
        <Hinted hint="Show archived projects (read-only)">{describedBy =>
          <button type="button" className="bp-icon-button" aria-label="Show archived projects" aria-pressed={archived}
            aria-describedby={describedBy} onClick={() => setArchived(value => !value)}>
            <IconArchive aria-hidden="true" />
          </button>}
        </Hinted>
        <Hinted hint="Create a project and open its Team Lead chat">{describedBy =>
          <button type="button" className="bp-icon-button" ref={createButton} aria-label="Create project"
            aria-haspopup="dialog" aria-describedby={describedBy} onClick={() => setCreating(true)}>
            <IconPlus aria-hidden="true" />
          </button>}
        </Hinted>
      </div>}
    </div>
    {available && archived && <div className="bp-menu-subheader">
      <span>Archived projects</span>
      <button type="button" className="bp-button" onClick={() => setArchived(false)}>
        <IconArrowLeft aria-hidden="true" />Back to projects
      </button>
    </div>}
    {projects.isPending && <p className="bp-menu-note" role="status">Loading projects…</p>}
    {projects.isError && <div className="bp-menu-list">
      <p className="bp-menu-note" role="alert">{projects.error.message}</p>
      <button type="button" className="bp-button" onClick={() => void projects.refetch()}>Retry loading projects</button>
    </div>}
    {projects.isSuccess && available && visible.length === 0 && <p className="bp-menu-note" role="status">
      {archived ? "No archived projects." : "No projects yet. Use Create project to start one."}
    </p>}
    {visible.length > 0 && <ul className="bp-menu-list" aria-label={listLabel}>{visible.map(project => {
      const href = project.teamLeadChannelId ? channelHref(project.teamLeadChannelId) : detailsHref(project.id);
      const current = Boolean(project.teamLeadChannelId) && navigation.pathname === channelHref(project.teamLeadChannelId!);
      return <li key={project.id}>
        <a className="bp-menu-item" href={href} aria-current={current ? "page" : undefined} onClick={follow(() => navigation.go(href))}>
          <span>{project.name}</span>
          <span className="bp-menu-note">{project.state}</span>
        </a>
      </li>;
    })}</ul>}
    {creating && <CreateProjectDialog onCancel={closeDialog} onCreated={created} />}
  </div>;
}

/** Name-only create flow. The idempotency key survives failures so a lost response cannot create a second project. */
export function CreateProjectDialog({ onCancel, onCreated }: { onCancel: () => void; onCreated: (project: MenuProject) => Promise<void> | void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [creationKey, setCreationKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !name.trim()) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/products", {
        method: "POST", credentials: "include",
        headers: { "content-type": "application/json", "idempotency-key": creationKey },
        body: JSON.stringify({ name: name.trim() }),
      });
      if (!response.ok) throw new Error(await responseError(response, "Could not create the project."));
      const body = await response.json() as { project: MenuProject };
      await onCreated(body.project);
    } catch (cause) {
      // A network failure may hide a created project; retrying with the same key returns it instead of creating another
      setError(cause instanceof TypeError
        ? "The connection was interrupted. Retry; this will not create a second project."
        : cause instanceof Error ? cause.message : "Could not create the project.");
      setPending(false);
    }
  }

  return <dialog ref={dialog} className="bp-dialog" data-bp-surface="create-project" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!pending) onCancel(); }}>
    <form onSubmit={event => void submit(event)}>
      <h2 id={titleId}>Create project</h2>
      <label htmlFor={`${titleId}-name`}>Project name</label>
      <input id={`${titleId}-name`} className="bp-field" value={name} required
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${titleId}-error` : undefined}
        onChange={event => {
          setName(event.target.value);
          // A changed payload must use a new idempotency key
          setCreationKey(crypto.randomUUID());
        }} />
      {error && <p id={`${titleId}-error`} className="bp-error" role="alert">{error}</p>}
      <div className="bp-dialog-actions">
        <button type="button" className="bp-button" disabled={pending} onClick={onCancel}>Cancel</button>
        <button type="submit" className="bp-button" data-primary disabled={!name.trim() || pending}>{pending ? "Creating…" : "Create project"}</button>
      </div>
    </form>
  </dialog>;
}

/** Bots sidebar menu: native creation entry point and direct links to individual bots. */
export function BotsMenu({ navigation, bots, status, onRetry, onRefresh, icon: Icon, badge }: {
  navigation: MenuNavigation;
  bots: MenuBot[] | undefined;
  status: "pending" | "error" | "success";
  onRetry: () => void;
  /** Called when navigation reaches a /bots route, for example after the native flow creates a bot. */
  onRefresh?: () => void;
  icon: ComponentType<{ "aria-hidden"?: boolean | "true" | "false" }>;
  badge?: ReactNode;
}) {
  const visible = (bots ?? []).filter(bot => !bot.hidden);
  const mounted = useRef(false);
  // Refresh the authorized list when a bot route opens, since native creation lands on the new bot
  useEffect(() => {
    if (mounted.current && navigation.pathname.startsWith("/bots")) onRefresh?.();
    mounted.current = true;
  }, [navigation.pathname]);
  return <div className="bp-menu" data-bp-surface="bots-menu">
    <div className="bp-menu-header">
      <a className="bp-menu-title" href="/bots" aria-current={navigation.pathname === "/bots" ? "page" : undefined}
        onClick={follow(() => navigation.go("/bots"))}>
        <Icon aria-hidden="true" /><span>Bots</span>{badge}
      </a>
      <div className="bp-menu-actions">
        <Hinted hint="Create a bot with the native bot editor">{describedBy =>
          <a className="bp-icon-button" href={navigation.createBotHref} aria-label="Create bot" aria-describedby={describedBy}
            onClick={follow(() => navigation.go(navigation.createBotHref))}>
            <IconPlus aria-hidden="true" />
          </a>}
        </Hinted>
      </div>
    </div>
    {status === "pending" && <p className="bp-menu-note" role="status">Loading bots…</p>}
    {status === "error" && <div className="bp-menu-list">
      <p className="bp-menu-note" role="alert">Could not load bots.</p>
      <button type="button" className="bp-button" onClick={onRetry}>Retry loading bots</button>
    </div>}
    {status === "success" && visible.length === 0 && <p className="bp-menu-note" role="status">No bots available.</p>}
    {visible.length > 0 && <ul className="bp-menu-list" aria-label="Bots">{visible.map(bot => {
      const href = `/bots/${encodeURIComponent(bot.id)}`;
      return <li key={bot.id}>
        <a className="bp-menu-item" href={href} aria-current={navigation.pathname === href ? "page" : undefined}
          onClick={follow(() => navigation.go(href))}><span>{bot.name}</span></a>
      </li>;
    })}</ul>}
  </div>;
}
