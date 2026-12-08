import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { KanbanSquare, PowerOff, RefreshCw } from "lucide-react";
import { Link, useParams } from "react-router";
import { api, ApiError } from "../../shared/api";
import { useApiResource } from "../../shared/useApiResource";
import { Button, Card, ContentHeader, ContentHeaderLayout, ContentHeaderTitle, toolbarItemClass } from "../../shared/ui";
import { MOBILE_CONTENT_HEADER_ID } from "../sessions/mobileHeader";
import { useT } from "../../shared/i18n";
import { Markdown } from "../../shared/RichText";
import { usePeon } from "../fleet/context";
import { TASK_PROJECTS_CHANGED } from "./TaskProjectSidebarList";
import type { ProjectDetail } from "../fleet/peonApi";
import { parseTaskSessionRef } from "./taskLinks";

// The Peon's Tasks view (docs/project-task-files.md): the sidebar lists the
// projects, this pane shows the selected project's board. Agents in Peon
// sessions create and move the task files; this page only shows them. Peon
// also has a task write API, but the one write here is the project opt-in.

export interface ProjectTask {
  id: string;
  title: string;
  status: string;
  path: string;
  assignee: string | null;
  sessions: string[];
  created: string | null;
  updated: string | null;
  body: string;
  digest: string;
}

export interface ProjectTaskBoard {
  enabled: boolean;
  statuses: string[];
  tasks: ProjectTask[];
  problems: { path: string; reason: string; id?: string }[];
}

const PROBLEM_LABELS: Record<string, "proj.tasks.problem.UNKNOWN_STATUS" | "proj.tasks.problem.DUPLICATE_ID" | "proj.tasks.problem.INVALID_FILE"> = {
  UNKNOWN_STATUS: "proj.tasks.problem.UNKNOWN_STATUS",
  DUPLICATE_ID: "proj.tasks.problem.DUPLICATE_ID",
  INVALID_FILE: "proj.tasks.problem.INVALID_FILE",
};

const DONE_STATUS = /^(done|closed|resolved|released|completed?|archived?)$/i;

export function tasksByStatus(board: ProjectTaskBoard): Map<string, ProjectTask[]> {
  const columns = new Map<string, ProjectTask[]>(board.statuses.map((status) => [status, []]));
  for (const task of board.tasks) columns.get(task.status)?.push(task);
  return columns;
}

// The sessions named in a task's `sessions`, by title when this Peon's list
// has them, each a link to the session.
export function TaskSessionList({ task }: { task: ProjectTask }) {
  const t = useT();
  const { peon, sessions, sessionHref } = usePeon();
  if (task.sessions.length === 0) return null;
  return (
    <div className="mt-2.5">
      <h4 className="font-display text-[0.6rem] font-semibold uppercase tracking-[0.14em] text-ink-faint">{t("proj.tasks.sessions")}</h4>
      <ul className="mt-1 space-y-0.5">
        {task.sessions.map((ref) => {
          const { peonId, sessionId } = parseTaskSessionRef(ref, peon.peonId);
          const known = peonId === peon.peonId ? sessions?.find((s) => s.id === sessionId) : undefined;
          const href = sessionHref?.(peonId, sessionId) ?? `/peons/${encodeURIComponent(peonId)}/sessions/${encodeURIComponent(sessionId)}`;
          return (
            <li key={ref} className="truncate text-xs">
              <Link to={href} className="text-accent-strong hover:underline" title={ref}>{known?.title || sessionId}</Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function PeonTasks() {
  const t = useT();
  const { key = "" } = useParams();
  if (!key) {
    return (
      <Card className="grid min-h-60 place-items-center px-6 py-10 text-center">
        <p className="max-w-sm text-sm text-ink-muted">{t("tasks.pickProject")}</p>
      </Card>
    );
  }
  return <ProjectTaskBoardView key={key} projectKey={key} />;
}

function ProjectTaskBoardView({ projectKey: key }: { projectKey: string }) {
  const t = useT();
  const [mobileHeaderNode, setMobileHeaderNode] = useState<HTMLElement | null>(null);
  useEffect(() => setMobileHeaderNode(document.getElementById(MOBILE_CONTENT_HEADER_ID)), []);
  const { peon, base } = usePeon();
  const detail = useApiResource<ProjectDetail>(`${base}/projects/${encodeURIComponent(key)}`);
  const projectId = detail.data?.projectId ?? null;
  const tasksPath = projectId ? `${base}/projects/${encodeURIComponent(projectId)}/tasks` : null;
  const board = useApiResource<ProjectTaskBoard>(peon.online ? tasksPath : null, { noStore: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (enable: boolean) => {
    if (!tasksPath || busy) return;
    if (!enable && !window.confirm(t("proj.tasks.disableConfirm"))) return;
    setBusy(true);
    setError(null);
    try {
      board.setData(await api<ProjectTaskBoard>(enable ? `${tasksPath}/setup` : `${tasksPath}/config`, { method: enable ? "POST" : "DELETE" }));
      window.dispatchEvent(new Event(TASK_PROJECTS_CHANGED));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403 ? t("proj.tasks.forbidden") : err instanceof Error ? err.message : t("error.loadFailed"));
      await board.reload();
    } finally {
      setBusy(false);
    }
  };

  const data = board.data;
  const columns = data?.enabled ? tasksByStatus(data) : null;

  const title = detail.data?.label || key;
  const actions = peon.online && data?.enabled ? (
    <>
      <button type="button" className={toolbarItemClass()} disabled={busy} onClick={() => void board.reload()} title={t("proj.tasks.refresh")}>
        <RefreshCw size={14} aria-hidden /><span className="hidden lg:inline">{t("proj.tasks.refresh")}</span>
      </button>
      <button type="button" className={toolbarItemClass()} disabled={busy} onClick={() => void toggle(false)} title={t("proj.tasks.disable")}>
        <PowerOff size={14} aria-hidden /><span className="hidden lg:inline">{t("proj.tasks.disable")}</span>
      </button>
    </>
  ) : undefined;
  const identity = <ContentHeaderTitle title={title}>{title}</ContentHeaderTitle>;
  const metadata = (
    <div className="flex h-3 min-w-0 items-center gap-1.5 whitespace-nowrap font-mono text-[0.625rem] leading-3 text-ink-faint">
      <span className="truncate">{data?.enabled ? t("tasks.summary", { total: data.tasks.length, statuses: data.statuses.length }) : "docs/tasks"}</span>
    </div>
  );

  return <>
    {mobileHeaderNode && createPortal(
      <ContentHeaderLayout compact metadataPlacement="below" identity={identity} metadata={metadata} actions={actions} />,
      mobileHeaderNode,
    )}
    {/* The same bar as a session: outside the content, fixed over the pane. */}
    <ContentHeader className="hidden md:block" metadataPlacement="below" identity={identity} metadata={metadata} actions={actions} />

    <div className="space-y-4">
      {!peon.online && <p role="status" className="font-mono text-sm text-ink-faint">{t("peon.offlineNote")}</p>}
      {peon.online && (board.loading || detail.loading) && !data && (
        <div className="flex min-h-40 items-center justify-center"><span className="loading-spinner" role="status" aria-label={t("proj.tasks.loading")} /></div>
      )}
      {peon.online && board.error != null && !data && (
        <p role="alert" className="font-mono text-sm text-danger">⚠ {board.error instanceof ApiError && board.error.status === 404 && board.error.code !== "UNKNOWN_PROJECT" ? t("proj.tasks.unsupported") : t("error.loadFailed")}</p>
      )}
      {error && <p role="alert" className="border-l-2 border-danger bg-danger/5 py-2 pl-3 font-mono text-sm text-danger">⚠ {error}</p>}
      {data && !data.enabled && (
        <div className="glass-panel mx-auto grid max-w-lg place-items-center gap-4 rounded-2xl px-8 py-12 text-center">
          <span aria-hidden className="grid h-12 w-12 place-items-center rounded-2xl border border-dashed border-edge-emphasis text-ink-faint">
            <KanbanSquare size={20} />
          </span>
          <p className="text-sm leading-relaxed text-ink-muted">{t("proj.tasks.off")}</p>
          <Button size="sm" disabled={busy} onClick={() => void toggle(true)}>{t("proj.tasks.setup")}</Button>
        </div>
      )}
      {columns && (
        // No box around the board: each column is its own glass panel.
        <div className="-mx-1 overflow-x-auto px-1 pb-2">
          <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${data!.statuses.length}, minmax(15rem, 1fr))` }}>
            {[...columns].map(([status, tasks]) => {
              // Muted only when the status means finished, not merely because it is last.
              const last = DONE_STATUS.test(status);
              return (
                <section key={status} aria-label={status} className="glass-panel flex min-h-[60vh] flex-col rounded-xl">
                  <header className="flex items-center gap-2 px-3.5 pb-2 pt-3">
                    <span aria-hidden className={`h-1.5 w-1.5 flex-none rounded-full ${last ? "bg-ink-faint" : tasks.length > 0 ? "bg-accent" : "bg-edge-strong"}`} />
                    <h3 className="min-w-0 flex-1 truncate font-display text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-ink-muted">{status}</h3>
                    <span className={`flex-none rounded-full px-1.5 font-body text-[0.625rem] font-semibold leading-4 tabular-nums ${tasks.length > 0 && !last ? "bg-accent/15 text-accent-strong" : "bg-surface-raised text-ink-faint"}`}>{tasks.length}</span>
                  </header>
                  <div className="flex flex-1 flex-col gap-2 px-2.5 pb-3">
                    {tasks.length === 0 && (
                      <div className="grid flex-1 place-items-center rounded-lg border border-dashed border-edge/70 px-3 py-8 font-body text-[0.6875rem] text-ink-faint">{t("tasks.emptyColumn")}</div>
                    )}
                    {tasks.map((task) => (
                      <details key={task.id} className={`group rounded-lg border border-edge-subtle bg-surface/40 px-3 py-2.5 transition-colors hover:border-edge-strong open:border-edge-strong ${last ? "opacity-70 hover:opacity-100" : ""}`}>
                        <summary className="cursor-pointer list-none">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[0.625rem] text-ink-faint">{task.id}</span>
                            {task.sessions.length > 0 && <span className="font-mono text-[0.625rem] text-ink-faint" title={t("proj.tasks.sessions")}>· {t("proj.tasks.sessionCount", { count: task.sessions.length })}</span>}
                            {task.updated && <span className="ml-auto font-mono text-[0.625rem] text-ink-faint">{task.updated}</span>}
                          </div>
                          <p className={`mt-1 text-sm leading-snug text-ink ${last ? "line-through decoration-ink-faint/60" : ""}`}>{task.title}</p>
                          {task.assignee && (
                            <p className="mt-2 flex items-center gap-1.5 truncate text-[0.6875rem] text-ink-muted">
                              <span aria-hidden className="grid h-4 w-4 flex-none place-items-center rounded-full bg-accent/15 font-semibold text-[0.5625rem] uppercase text-accent-strong">{task.assignee[0]}</span>
                              <span className="truncate">{task.assignee}</span>
                            </p>
                          )}
                        </summary>
                        <div className="mt-2.5 border-t border-edge-subtle pt-2.5 text-sm">
                          {task.body ? <Markdown source={task.body} /> : <p className="text-xs text-ink-faint">{t("proj.tasks.noBody")}</p>}
                          <TaskSessionList task={task} />
                          <p className="mt-2 break-all font-mono text-[0.625rem] text-ink-faint">docs/{task.path}</p>
                        </div>
                      </details>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
      {data?.enabled && data.problems.length > 0 && (
        <div className="glass-panel rounded-xl px-4 py-3">
          <h3 className="font-display text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-warning">{t("proj.tasks.problems")}</h3>
          <ul className="mt-1.5 space-y-0.5 font-mono text-xs text-ink-faint">
            {data.problems.map((problem) => <li key={problem.path}>docs/{problem.path} — {t(PROBLEM_LABELS[problem.reason] ?? "proj.tasks.problem.INVALID_FILE")}</li>)}
          </ul>
        </div>
      )}
    </div>
  </>;
}
