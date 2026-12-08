import { useEffect, useRef, useState } from "react";
import { KanbanSquare } from "lucide-react";
import { useT } from "../../shared/i18n";
import { toolbarItemClass } from "../../shared/ui";
import { useApiResource } from "../../shared/useApiResource";
import { parseTaskSessionRef } from "./taskLinks";
import type { ProjectTask, ProjectTaskBoard } from "./PeonTasks";

/** The tasks whose `sessions` list names this session. */
export function tasksLinkedTo(board: ProjectTaskBoard, peonId: string, sessionId: string): ProjectTask[] {
  return board.tasks.filter((task) => task.sessions.some((ref) => parseTaskSessionRef(ref, peonId).sessionId === sessionId));
}

// A session header button for the tasks linked to the session
// (docs/project-task-files.md): one opens in the side pane at once, several
// are listed first. Nothing shows outside a task project or with no links.
export function SessionTasksButton({ base, projectId, peonId, sessionId, onOpen }: {
  base: string;
  // Null unless the session's project keeps task files.
  projectId: string | null;
  peonId: string;
  sessionId: string;
  onOpen: (taskId: string) => void;
}) {
  const t = useT();
  const board = useApiResource<ProjectTaskBoard>(projectId ? `${base}/projects/${encodeURIComponent(projectId)}/tasks` : null, { noStore: true });
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const linked = board.data?.enabled ? tasksLinkedTo(board.data, peonId, sessionId) : [];
  if (linked.length === 0) return null;
  const single = linked.length === 1 ? linked[0] : null;
  const label = single ? t("session.tasks.openOne", { id: single.id }) : t("session.tasks.open");

  return (
    <div ref={menuRef} className="relative flex-none">
      <button
        type="button"
        data-testid="session-tasks"
        title={label}
        aria-label={label}
        aria-haspopup={single ? undefined : "menu"}
        aria-expanded={single ? undefined : menuOpen}
        onClick={() => (single ? onOpen(single.id) : setMenuOpen((open) => !open))}
        className={toolbarItemClass(menuOpen)}
      >
        <KanbanSquare size={16} aria-hidden />
        <span className="font-mono">{single ? single.id : linked.length}</span>
      </button>
      {menuOpen && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-72 overflow-hidden rounded-lg border border-edge-strong bg-surface-raised py-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          {linked.map((task) => (
            <button
              key={task.id}
              type="button"
              role="menuitem"
              onClick={() => { setMenuOpen(false); onOpen(task.id); }}
              className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs hover-wash"
            >
              <span className="flex-none font-mono text-accent-strong">{task.id}</span>
              <span className="min-w-0 flex-1 truncate text-ink">{task.title}</span>
              <span className="flex-none text-[0.625rem] uppercase tracking-[0.08em] text-ink-faint">{task.status}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
