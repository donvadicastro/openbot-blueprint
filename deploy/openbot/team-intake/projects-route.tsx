import { createFileRoute } from "@tanstack/react-router";
import { TeamProjects } from "@/components/channels/team-projects";
import { ProjectDomainReport } from "@/components/channels/domain-record-card";
import { searchTextEntry } from "@/lib/search-text";

type ProjectsSearch = { project?: string; businessProject?: string; report?: string };

export function validateProjectsSearch(search: Record<string, unknown>): ProjectsSearch {
  return {
    ...searchTextEntry("project", search.project),
    ...searchTextEntry("businessProject", search.businessProject),
    ...searchTextEntry("report", search.report),
  };
}

export const Route = createFileRoute("/_authed/_app/projects")({
  validateSearch: validateProjectsSearch,
  component: ProjectsPage,
});

function ProjectsPage() {
  const search = Route.useSearch();
  if (search.businessProject && search.report !== undefined) return <ProjectDomainReport projectId={search.businessProject} reference={search.report} />;
  return <TeamProjects projectId={search.project} businessProjectId={search.businessProject} />;
}
