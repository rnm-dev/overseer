import { createPortal } from "react-dom";
import { FileText, RefreshCw, X } from "lucide-react";
import { useT } from "../../shared/i18n";
import { Markdown } from "../../shared/RichText";
import { PaneHeader } from "../../shared/PaneHeader";
import { toolbarItemClass } from "../../shared/ui";
import { useApiResource } from "../../shared/useApiResource";
import { TaskSessionList, type ProjectTaskBoard } from "./PeonTasks";

// A task a chat linked to, shown as a task — status, assignee, description,
// sessions — rather than as the Markdown file that stores it. Read from the
// board, so the id resolves wherever the file has moved since.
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
  const iconButton = toolbarItemClass();

  const actions = <>
    <button type="button" className={iconButton} title={t("proj.tasks.refresh")} aria-label={t("proj.tasks.refresh")} onClick={() => void board.reload()}><RefreshCw size={16} aria-hidden /></button>
    {task && onOpenFile && (
      <button type="button" className={iconButton} title={t("proj.tasks.openFile")} aria-label={t("proj.tasks.openFile")} onClick={() => onOpenFile(`docs/${task.path}`)}><FileText size={16} aria-hidden /></button>
    )}
    <button type="button" className={iconButton} title={t("session.preview.close")} aria-label={t("session.preview.close")} onClick={onClose}><X size={16} aria-hidden /></button>
  </>;

  const panel = (
    <aside className={docked
      ? "flex min-h-0 flex-1 flex-col"
      : "fixed bottom-0 right-0 top-0 z-[45] flex w-full flex-col border-l border-edge-strong bg-surface shadow-2xl sm:w-[min(54rem,70vw)]"}>
      <PaneHeader
        label={t("proj.tasks.task")}
        crumbs={[{ label: t("tasks.tab") }, ...(task ? [{ label: task.status }] : []), { label: taskId }]}
        actions={actions}
      />
      <div className="min-h-0 flex-1 overflow-auto bg-canvas/40">
        {board.loading && !board.data ? <div className="loading-spinner mt-8" role="status" aria-label={t("proj.tasks.loading")} />
          : board.error != null && !board.data ? <p role="alert" className="m-4 font-mono text-sm text-danger">⚠ {t("error.loadFailed")}</p>
          : !board.data?.enabled ? <p className="m-4 font-mono text-sm text-ink-faint">{t("proj.tasks.off")}</p>
          : !task ? (
            <p className="m-4 font-mono text-sm text-ink-faint">
              {t("proj.tasks.notFound", { id: taskId })}
              {problem && onOpenFile && <> <button type="button" className="text-accent-strong hover:underline" onClick={() => onOpenFile(`docs/${problem.path}`)}>docs/{problem.path}</button></>}
            </p>
          ) : (
            <article className="mx-auto max-w-4xl p-5 text-sm leading-relaxed text-ink">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] text-ink-faint">
                <span>{task.id}</span>
                <span className="rounded-full bg-accent/15 px-2 font-body font-semibold uppercase tracking-[0.08em] text-accent-strong">{task.status}</span>
                {task.assignee && <span className="font-body text-ink-muted">{task.assignee}</span>}
                {task.updated && <span className="ml-auto">{task.updated}</span>}
              </div>
              <h2 className="mt-2 font-display text-lg font-semibold leading-snug">{task.title}</h2>
              <div className="mt-3">
                {task.body ? <Markdown source={task.body} /> : <p className="text-xs text-ink-faint">{t("proj.tasks.noBody")}</p>}
              </div>
              <TaskSessionList task={task} />
              <p className="mt-3 break-all font-mono text-[0.625rem] text-ink-faint">docs/{task.path}</p>
            </article>
          )}
      </div>
    </aside>
  );
  return docked ? panel : createPortal(panel, document.body);
}
