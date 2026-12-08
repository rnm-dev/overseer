import { useApiResource } from "../../shared/useApiResource";

// Whether a project keeps task files on this Peon: it is in the Peon's
// task-projects list. A Peon with tasks switched off, or too old to have the
// route, answers with an error, and that counts as no.
export function useProjectHasTasks(base: string, projectId: string | null): boolean {
  const rows = useApiResource<{ projects: { projectId: string }[] }>(projectId ? `${base}/task-projects` : null);
  return Boolean(projectId && rows.data?.projects.some((row) => row.projectId === projectId));
}
