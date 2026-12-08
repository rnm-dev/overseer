// How a chat names a project task (docs/project-task-files.md): by id, the
// way the task README tells agents to (`T-42`), or by the path of its file
// (`docs/tasks/todo/T-42-file-based-tasks.md`, relative or absolute).

export const TASK_ID = /^T-\d+$/;

// Matches ids in prose. The word boundaries keep `ABT-12` and `T-12a` out.
export const TASK_ID_IN_TEXT = /(?<![\w-])T-\d+(?![\w-])/g;

// Agents write the path from wherever they stand: `docs/tasks/todo/T-1-x.md`,
// `tasks/todo/T-1-x.md`, `in-progress/T-1-x.md`, or just the name. The file
// name is what says it is a task; this is only consulted in projects that
// keep task files, and the task is then looked up on the board by id.
const TASK_FILE = /(?:^|[\\/])(T-\d+)(?:-[^\\/]*)?\.md$/;

/** The task id a file path names, or null when it is not a task file. */
export function taskIdFromPath(path: string): string | null {
  return TASK_FILE.exec(path.replace(/#L\d+(?:-L?\d+)?$/, "").replace(/:\d+(?::\d+)?$/, ""))?.[1] ?? null;
}

// The scheme a task link carries through Markdown; never leaves this app.
export const TASK_LINK_PREFIX = "task:";

export function taskIdFromHref(href: string | undefined): string | null {
  if (!href?.startsWith(TASK_LINK_PREFIX)) return null;
  const id = href.slice(TASK_LINK_PREFIX.length);
  return TASK_ID.test(id) ? id : null;
}

/**
 * A task `sessions` entry: a bare session id, or the older
 * `peon-id/session-id`. Agents also write `project-key/session-id`, so the
 * prefix is not trusted: the session is always taken to be on this Peon.
 * Session ids are UUIDs; one that is not here just opens as not found.
 */
export function parseTaskSessionRef(ref: string, currentPeonId: string): { peonId: string; sessionId: string } {
  const slash = ref.lastIndexOf("/");
  return { peonId: currentPeonId, sessionId: slash >= 0 && slash < ref.length - 1 ? ref.slice(slash + 1) : ref };
}
