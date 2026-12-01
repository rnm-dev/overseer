import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../shared/i18n";
import { PaneHeader, pathCrumbs } from "../../shared/PaneHeader";
import { readStoredValue, writeStoredValue } from "../../shared/storedValue";
import { useApiResource } from "../../shared/useApiResource";
import type { ProjectDetail } from "../fleet/peonApi";
import { ProjectDocumentation } from "../projects/ProjectDocumentation";
import { ProjectFileTree, type TreeReveal } from "../projects/ProjectFiles";

const PANE_WIDTH_KEY = "overseer:session-pane:width";
// A file being read wants more room than a tree, so the two widths are kept apart.
const FILE_PANE_WIDTH_KEY = "overseer:session-pane:file-width";
const PANE_MIN_WIDTH = 260;
const PANE_MAX_WIDTH = 760;
// Leave the transcript at least this much room beside the pane.
const PANE_MIN_MAIN_WIDTH = 420;

export type SidePaneView = "files" | "docs" | "file";

function savedPaneWidth(storageKey: string): number | null {
  const value = Number(readStoredValue(storageKey));
  return Number.isFinite(value) && value >= PANE_MIN_WIDTH && value <= PANE_MAX_WIDTH ? value : null;
}

// Drags the pane's left edge. The width is published as
// --session-files-pane-width, which the transcript, composer and scroll
// control already use to stay clear of the pane.
function SessionPaneResizeHandle({ storageKey }: { storageKey: string }) {
  const [width, setWidth] = useState(() => savedPaneWidth(storageKey));
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (width === null) return;
    const root = document.documentElement;
    root.style.setProperty("--session-files-pane-width", `${width}px`);
    return () => { root.style.removeProperty("--session-files-pane-width"); };
  }, [width]);

  useEffect(() => {
    if (!resizing) return;
    const sidebar = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--peon-sidebar-width")) || 0;
    const resize = (event: PointerEvent) => {
      const maximum = Math.min(PANE_MAX_WIDTH, window.innerWidth - sidebar - PANE_MIN_MAIN_WIDTH);
      setWidth(Math.round(Math.max(PANE_MIN_WIDTH, Math.min(maximum, window.innerWidth - event.clientX))));
    };
    const stop = () => setResizing(false);
    document.documentElement.classList.add("peon-sidebar-resizing");
    window.addEventListener("pointermove", resize);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      document.documentElement.classList.remove("peon-sidebar-resizing");
      window.removeEventListener("pointermove", resize);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [resizing]);

  useEffect(() => {
    if (!resizing && width !== null) writeStoredValue(storageKey, String(width));
  }, [resizing, storageKey, width]);

  const nudge = useCallback((change: number) => {
    setWidth((current) => {
      const base = current ?? (document.querySelector(".session-files-pane")?.getBoundingClientRect().width ?? 344);
      return Math.round(Math.max(PANE_MIN_WIDTH, Math.min(PANE_MAX_WIDTH, base + change)));
    });
  }, []);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize pane"
      aria-valuemin={PANE_MIN_WIDTH}
      aria-valuemax={PANE_MAX_WIDTH}
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      className="absolute left-0 top-0 z-20 h-full w-2 cursor-col-resize touch-none outline-none panel-resize-handle"
      onPointerDown={(event) => {
        event.preventDefault();
        setResizing(true);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        nudge(event.key === "ArrowLeft" ? 16 : -16);
      }}
    />
  );
}

// The docs tab shows the same browser as the project overview, sized for the pane.
function SessionDocsPane({ base, projectKey }: { base: string; projectKey: string }) {
  const t = useT();
  const { data, error } = useApiResource<ProjectDetail>(`${base}/projects/${encodeURIComponent(projectKey)}`);
  if (error) return <p className="p-3 font-mono text-xs text-danger">⚠ {t("error.loadFailed")}</p>;
  if (!data) return <div className="grid flex-1 place-items-center"><span className="loading-spinner scale-75" role="status" aria-label={t("proj.docs.loading")} /></div>;
  return <ProjectDocumentation base={base} projectId={data.projectId ?? null} compact fill />;
}

// The session's side pane: one frame, one header, three views — the project's
// files, its docs, and a file being read. Views the operator has visited stay
// mounted and are only hidden, so going back to the tree finds it as it was
// left, scrolled and expanded, instead of reading it again.
export function SessionSidePane({
  peonId, base, projectKey, projectKeyKnown, view, label, file, activePath, folder, reveal,
  onFolderChange, onOpenFile, onFileMoved, onFileDeleted, refreshRevision,
}: {
  peonId: string;
  base: string;
  projectKey: string | null;
  projectKeyKnown: boolean;
  view: SidePaneView;
  label: string;
  // The file view, built by the owner of the preview state.
  file: ReactNode;
  activePath?: string | null;
  // The folder the Files view is in, "" for the project root. Its path is the
  // header, and each folder in it is a way back up.
  folder: string;
  reveal: TreeReveal | null;
  onFolderChange: (folder: string) => void;
  onOpenFile: (path: string, size?: number) => void;
  onFileMoved: (source: string, destination: string) => void;
  onFileDeleted: (path: string) => void;
  refreshRevision: number;
}) {
  const t = useT();
  const [docsVisited, setDocsVisited] = useState(view === "docs");
  useEffect(() => { if (view === "docs") setDocsVisited(true); }, [view]);

  return createPortal(
    <aside
      className="session-files-pane fixed bottom-1 right-1 z-30 hidden min-h-0 flex-col overflow-hidden glass-panel lg:flex"
      style={{ top: "var(--fixed-pane-header-height, 49px)", width: "calc(var(--session-files-pane-width) - 0.5rem)" }}
      aria-label={label}
    >
      {/* Keyed so each mode reads and publishes its own remembered width. */}
      <SessionPaneResizeHandle key={view === "file" ? "file" : "list"} storageKey={view === "file" ? FILE_PANE_WIDTH_KEY : PANE_WIDTH_KEY} />
      <div className="session-pane-view flex min-h-0 flex-1 flex-col" hidden={view !== "files"}>
        <PaneHeader
          label={t("session.files.title")}
          crumbs={pathCrumbs(folder, t("proj.docs.project"), projectKey ? onFolderChange : undefined)}
        />
        {projectKey ? (
          <ProjectFileTree
            peonId={peonId}
            projectKey={projectKey}
            filesBase={`${base}/projects/${encodeURIComponent(projectKey)}/files`}
            sourceFor={(path) => ({ kind: "project", base, projectKey, path })}
            activePath={activePath}
            onOpenFile={onOpenFile}
            onFileMoved={onFileMoved}
            onFileDeleted={onFileDeleted}
            refreshRevision={refreshRevision}
            rootPath={folder}
            onEnterFolder={onFolderChange}
            reveal={reveal}
            allowUpload
            className="flex-1"
          />
        ) : (
          <p className="p-3 font-mono text-xs leading-relaxed text-ink-faint">
            {t(projectKeyKnown ? "session.files.noProject" : "session.files.loading")}
          </p>
        )}
      </div>
      {docsVisited && projectKey && (
        <div className="session-pane-view flex min-h-0 flex-1 flex-col" hidden={view !== "docs"}>
          <SessionDocsPane base={base} projectKey={projectKey} />
        </div>
      )}
      {view === "file" && <div className="session-pane-view flex min-h-0 flex-1 flex-col">{file}</div>}
    </aside>,
    document.body,
  );
}
