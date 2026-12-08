import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FileText, KanbanSquare, RefreshCw, X } from "lucide-react";
import { useT } from "../../shared/i18n";
import { Markdown } from "../../shared/RichText";
import { PaneHeader } from "../../shared/PaneHeader";
import { toolbarItemClass } from "../../shared/ui";
import { useApiResource } from "../../shared/useApiResource";
import { Link } from "react-router";
import { usePeon } from "../fleet/context";
import { parseTaskSessionRef } from "./taskLinks";
import type { ProjectTask, ProjectTaskBoard } from "./PeonTasks";
import { SessionSidebarList } from "../sessions/SessionSidebarList";
import { sessionFromIndex, type IndexedSessionLite, type SessionLite } from "../sessions/sessionList";

const noViewers = () => [];
const unsupported = async () => { throw new Error("unsupported"); };

// The sessions named in a task's `sessions`, as the sidebar shows them:
// working edge, title, presence, last message and time. Rows come from the
// workspace session index by id; a row the sidebar already holds wins, since
// that one is kept live. Ids the index does not know are listed bare.
export function TaskSessionList({ task }: { task: ProjectTask }) {
  const t = useT();
  const { peon, wsId, sessions, sessionHref, viewersFor, renameSession, deleteSession } = usePeon();
  const refs = task.sessions.map((ref) => parseTaskSessionRef(ref, peon.peonId));
  const query = refs.map((ref) => `sessionId=${encodeURIComponent(ref.sessionId)}`).join("&");
  const indexed = useApiResource<{ sessions: IndexedSessionLite[] }>(refs.length ? `/workspaces/${encodeURIComponent(wsId)}/sessions?${query}&limit=100` : null, { noStore: true });
  const fetched = new Map((indexed.data?.sessions ?? []).map((row) => [`${row.peonId ?? ""}/${row.sessionId}`, sessionFromIndex(row)]));
  const rows: SessionLite[] = [];
  const missing: string[] = [];
  for (const ref of refs) {
    const live = ref.peonId === peon.peonId ? sessions?.find((s) => s.id === ref.sessionId) : undefined;
    const row = live ?? fetched.get(`${ref.peonId}/${ref.sessionId}`);
    if (row) rows.push({ ...row, peonId: row.peonId ?? ref.peonId });
    else if (indexed.data) missing.push(ref.sessionId);
  }
  const peonIdFor = (session: SessionLite) => session.peonId ?? peon.peonId;
  const hrefFor = (peonId: string, sessionId: string) => sessionHref?.(peonId, sessionId) ?? `/peons/${encodeURIComponent(peonId)}/sessions/${encodeURIComponent(sessionId)}`;

  return (
    <section className="mt-6 border-t border-edge-subtle pt-4">
      <h2 className="font-display text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-ink-faint">{t("proj.tasks.sessions")}</h2>
      {refs.length === 0 && <p className="mt-2 text-xs text-ink-faint">{t("proj.tasks.noSessions")}</p>}
      {indexed.loading && !indexed.data && refs.length > 0 && <div className="flex justify-center py-3"><span className="loading-spinner" role="status" aria-label={t("proj.tasks.loading")} /></div>}
      {rows.length > 0 && (
        <div className="-mx-3 mt-1 not-prose">
          <SessionSidebarList
            sessions={rows}
            appearance="panel"
            flush
            to={(session) => hrefFor(peonIdFor(session), session.id)}
            peonIdFor={peonIdFor}
            viewersFor={viewersFor ?? noViewers}
            onRename={renameSession ?? unsupported}
            onDelete={deleteSession ?? unsupported}
          />
        </div>
      )}
      {missing.length > 0 && (
        <ul className="mt-1 space-y-0.5 font-mono text-[0.6875rem] text-ink-faint">
          {missing.map((id) => <li key={id} className="truncate"><Link to={hrefFor(peon.peonId, id)} className="hover:underline">{id}</Link></li>)}
        </ul>
      )}
    </section>
  );
}

// A task shown as a task — status, assignee, description, sessions — rather
// than as the Markdown file that stores it. It wears the same two frames as a
// project file (ProjectFilePreview): the side pane's path header in a session,
// a window over the page everywhere else.

const ACTION = toolbarItemClass();
const CLOSE = toolbarItemClass(false, true);

type Chrome = "pane" | "modal";

function TaskFrame({ chrome, crumbs, title, actions, onClose, children }: {
  chrome: Chrome;
  crumbs: string[];
  title: string;
  actions: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();
  useEffect(() => {
    if (chrome !== "modal") return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chrome, onClose]);
  const allActions = <>
    {actions}
    <button type="button" onClick={onClose} className={CLOSE} aria-label={t("session.preview.close")} title={t("session.preview.close")}><X size={16} /></button>
  </>;
  const body = <div className="min-h-0 flex-1 overflow-auto">{children}</div>;

  if (chrome === "pane") {
    return (
      <section aria-label={title} className="flex min-h-0 flex-1 flex-col">
        <PaneHeader crumbs={crumbs.map((label) => ({ label }))} label={t("proj.tasks.task")} actions={allActions} />
        {body}
      </section>
    );
  }
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-[radial-gradient(circle_at_50%_18%,rgba(149,201,103,0.08),transparent_38%),rgba(2,4,3,0.82)] p-4 backdrop-blur-md" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-label={title} className="relative flex h-[min(88vh,56rem)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-edge-strong/80 bg-surface/95 shadow-[0_28px_90px_rgba(0,0,0,0.65),0_0_0_1px_rgba(149,201,103,0.04)]">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-gradient-to-r from-transparent via-accent/45 to-transparent" />
        <header className="flex items-center gap-1 border-b border-edge bg-surface-raised/70 px-4 py-2.5">
          <KanbanSquare size={16} className="flex-none text-ink-faint" aria-hidden />
          <span className="ml-1 min-w-0 flex-1 truncate font-mono text-xs text-ink-muted" title={title}>{crumbs.join(" / ")}</span>
          {allActions}
        </header>
        {body}
      </section>
    </div>,
    document.body,
  );
}

// The task itself, laid out like a Markdown file in FileView.
export function TaskBody({ task }: { task: ProjectTask }) {
  const t = useT();
  return (
    <article className="mx-auto max-w-4xl p-6 text-sm leading-relaxed text-ink">
      <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] text-ink-faint">
        <span>{task.id}</span>
        <span className="rounded-full bg-accent/15 px-2 font-body font-semibold uppercase tracking-[0.08em] text-accent-strong">{task.status}</span>
        {task.assignee && <span className="font-body text-ink-muted">{task.assignee}</span>}
        {task.updated && <span className="ml-auto">{task.updated}</span>}
      </div>
      <h1 className="mt-2 font-display text-xl font-semibold leading-snug">{task.title}</h1>
      <div className="mt-4">
        {task.body ? <Markdown source={task.body} /> : <p className="text-xs text-ink-faint">{t("proj.tasks.noBody")}</p>}
      </div>
      <TaskSessionList task={task} />
      <p className="mt-4 break-all font-mono text-[0.625rem] text-ink-faint">docs/{task.path}</p>
    </article>
  );
}

/** A task already in hand (the board): no fetch. */
export function TaskModal({ task, onClose, onOpenFile }: { task: ProjectTask; onClose: () => void; onOpenFile?: (path: string) => void }) {
  const t = useT();
  return (
    <TaskFrame
      chrome="modal"
      crumbs={[t("tasks.tab"), task.status, task.id]}
      title={task.title}
      onClose={onClose}
      actions={onOpenFile && <button type="button" className={ACTION} title={t("proj.tasks.openFile")} aria-label={t("proj.tasks.openFile")} onClick={() => onOpenFile(`docs/${task.path}`)}><FileText size={16} aria-hidden /></button>}
    >
      <TaskBody task={task} />
    </TaskFrame>
  );
}

/** A task a chat linked to by id, read from the board so it survives moves. */
export function TaskPanel({ base, projectId, taskId, docked, onClose, onOpenFile }: {
  base: string;
  projectId: string;
  taskId: string;
  docked: boolean;
  onClose: () => void;
  // Falls back to the file, for a task the board cannot show.
  onOpenFile?: (path: string) => void;
}) {
  const t = useT();
  const board = useApiResource<ProjectTaskBoard>(`${base}/projects/${encodeURIComponent(projectId)}/tasks`, { noStore: true });
  const task = board.data?.tasks.find((candidate) => candidate.id === taskId) ?? null;
  const problem = board.data?.problems.find((candidate) => candidate.id === taskId) ?? null;

  const actions = <>
    <button type="button" className={ACTION} title={t("proj.tasks.refresh")} aria-label={t("proj.tasks.refresh")} onClick={() => void board.reload()}><RefreshCw size={16} aria-hidden /></button>
    {task && onOpenFile && (
      <button type="button" className={ACTION} title={t("proj.tasks.openFile")} aria-label={t("proj.tasks.openFile")} onClick={() => onOpenFile(`docs/${task.path}`)}><FileText size={16} aria-hidden /></button>
    )}
  </>;

  return (
    <TaskFrame
      chrome={docked ? "pane" : "modal"}
      crumbs={[t("tasks.tab"), ...(task ? [task.status] : []), taskId]}
      title={task?.title ?? taskId}
      actions={actions}
      onClose={onClose}
    >
      {board.loading && !board.data ? <div className="flex min-h-40 items-center justify-center"><span className="loading-spinner" role="status" aria-label={t("proj.tasks.loading")} /></div>
        : board.error != null && !board.data ? <p role="alert" className="m-4 font-mono text-sm text-danger">⚠ {t("error.loadFailed")}</p>
        : !board.data?.enabled ? <p className="m-4 font-mono text-sm text-ink-faint">{t("proj.tasks.off")}</p>
        : !task ? (
          <p className="m-4 font-mono text-sm text-ink-faint">
            {t("proj.tasks.notFound", { id: taskId })}
            {problem && onOpenFile && <> <button type="button" className="text-accent-strong hover:underline" onClick={() => onOpenFile(`docs/${problem.path}`)}>docs/{problem.path}</button></>}
          </p>
        ) : <TaskBody task={task} />}
    </TaskFrame>
  );
}
