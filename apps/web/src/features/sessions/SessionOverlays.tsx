import { useCallback, useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { parentPath } from "../projects/fileTransfers";
import { createPortal } from "react-dom";
import { useT } from "../../shared/i18n";
import { ProjectFilePreview, type LeaveGuard } from "../projects/ProjectFilePreview";
import type { TreeReveal } from "../projects/ProjectFiles";
import { AttachmentPreview } from "./AttachmentPreview";
import { PreviewPanel, type PreviewTarget } from "./PreviewPanel";
import type { MessageAttachment } from "./parsing";
import type { SessionPaneTab } from "./SessionHeader";
import { SessionSidePane } from "./SessionSidePane";
import { TaskPanel } from "../tasks/TaskPanel";

// Whether a path is somewhere under a folder; everything is under the root.
export function isWithinFolder(path: string, folder: string): boolean {
  return !folder || path.startsWith(`${folder}/`);
}

interface FilePreview {
  path: string;
  size?: number;
  viewerUrl?: string;
}
interface Props {
  peonId: string;
  base: string;
  sid: string;
  projectKey: string | null;
  // Whether anything has told us yet which project this session belongs to.
  // Absent and not-yet-known are different states and must not read alike.
  projectKeyKnown: boolean;
  filesOpen: boolean;
  // A file preview is shown in the side pane rather than over the transcript.
  // False below the breakpoint, where the pane does not exist.
  fileDocked: boolean;
  paneTab: SessionPaneTab;
  // Leaves the file shown in the pane for the Files tab.
  onShowFiles: () => void;
  // Set while a docked project file is shown, so the page can ask before a tab
  // takes the pane away from an unsaved draft.
  fileLeaveGuardRef: MutableRefObject<LeaveGuard | null>;
  fileRefreshRevision: number;
  projectFilePreview: FilePreview | null;
  setProjectFilePreview: Dispatch<SetStateAction<FilePreview | null>>;
  projectId: string | null;
  // The id of a task a chat linked to (docs/project-task-files.md).
  taskPreview: string | null;
  setTaskPreview: Dispatch<SetStateAction<string | null>>;
  attachmentPreview: string | null;
  setAttachmentPreview: Dispatch<SetStateAction<string | null>>;
  sentAttachmentPreview: MessageAttachment | null;
  setSentAttachmentPreview: Dispatch<SetStateAction<MessageAttachment | null>>;
  artifactPreview: PreviewTarget | null;
  setArtifactPreview: Dispatch<SetStateAction<PreviewTarget | null>>;
  previewPinned: boolean;
  setPreviewPinned: Dispatch<SetStateAction<boolean>>;
}

export function SessionOverlays({
  peonId, base, sid, projectKey, projectKeyKnown, filesOpen, fileDocked, paneTab, onShowFiles, fileLeaveGuardRef,
  fileRefreshRevision, projectFilePreview, setProjectFilePreview,
  projectId, taskPreview, setTaskPreview,
  attachmentPreview, setAttachmentPreview, sentAttachmentPreview,
  setSentAttachmentPreview, artifactPreview, setArtifactPreview,
  previewPinned, setPreviewPinned,
}: Props) {
  const t = useT();
  const [localFileRefreshRevision, setLocalFileRefreshRevision] = useState(0);
  // The folder the Files view is in. A path crumb goes to one; closing a file
  // goes to the one holding it, unless the view already shows it.
  const [folder, setFolder] = useState("");
  useEffect(() => setFolder(""), [projectKey]);
  const [reveal, setReveal] = useState<TreeReveal | null>(null);
  // The tree keeps marking the file last read after it is closed, so going
  // back shows where the operator came from.
  const [lastFilePath, setLastFilePath] = useState<string | null>(null);
  const revealInTree = useCallback((path: string, kind: TreeReveal["kind"]) => {
    setReveal((current) => ({ path, kind, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  const openPath = projectFilePreview?.path ?? null;
  const showFolder = useCallback((target: string) => {
    if (openPath) setLastFilePath(openPath);
    onShowFiles();
    setFolder(target);
  }, [onShowFiles, openPath]);

  // Only one file is shown at a time: opening a project file clears the
  // session artifact and the other way round (see PeonSessionDetail).
  const projectFile = projectKey && projectFilePreview
    ? (
      <ProjectFilePreview
        chrome={fileDocked ? "pane" : "modal"}
        source={{ kind: "project", base, projectKey, path: projectFilePreview.path }}
        path={projectFilePreview.path}
        size={projectFilePreview.size}
        viewerUrl={projectFilePreview.viewerUrl}
        onSaved={() => setLocalFileRefreshRevision((value) => value + 1)}
        onKeep={(shown) => setProjectFilePreview((current) => current ? { ...current, path: shown.path, size: shown.size, viewerUrl: shown.viewerUrl } : current)}
        onClose={() => {
          const path = projectFilePreview.path;
          setProjectFilePreview(null);
          setLastFilePath(path);
          // Closing returns to the file's place in the tree, if the tree is
          // what the pane goes back to.
          if (!isWithinFolder(path, folder)) setFolder(parentPath(path));
          revealInTree(path, "file");
        }}
        onNavigate={fileDocked ? showFolder : undefined}
        leaveGuardRef={fileDocked ? fileLeaveGuardRef : undefined}
      />
    )
    : null;
  const taskFile = !projectFile && projectId && taskPreview
    ? (
      <TaskPanel
        key={taskPreview}
        base={base}
        projectId={projectId}
        taskId={taskPreview}
        docked={fileDocked}
        onClose={() => setTaskPreview(null)}
        onOpenFile={projectKey ? (path) => {
          setTaskPreview(null);
          setArtifactPreview(null);
          setProjectFilePreview({ path });
        } : undefined}
      />
    )
    : null;
  const artifactFile = !projectFile && !taskFile && artifactPreview
    ? (
      <PreviewPanel
        base={base}
        sessionId={sid}
        target={artifactPreview}
        pinned={previewPinned}
        onPinnedChange={setPreviewPinned}
        onClose={() => {
          setArtifactPreview(null);
          setPreviewPinned(false);
        }}
        t={t}
        docked={fileDocked}
      />
    )
    : null;
  const dockedFile = fileDocked ? projectFile ?? taskFile ?? artifactFile : null;
  const view = dockedFile ? "file" : paneTab === "docs" && projectKey ? "docs" : "files";

  return (
    <>
      {(filesOpen || dockedFile) && (
        <SessionSidePane
          peonId={peonId}
          base={base}
          projectKey={projectKey}
          projectKeyKnown={projectKeyKnown}
          view={view}
          label={dockedFile ? (projectFile ? projectFilePreview?.path : taskFile ? taskPreview : artifactPreview?.path) ?? "" : view === "docs" ? t("session.tab.docs") : t("session.files.title")}
          file={dockedFile}
          activePath={projectFilePreview?.path ?? lastFilePath}
          folder={folder}
          reveal={reveal}
          onFolderChange={setFolder}
          onOpenFile={(path, size) => {
            setArtifactPreview(null);
            setProjectFilePreview({ path, size });
          }}
          onFileMoved={(source, destination) => setProjectFilePreview((current) => current?.path === source ? { ...current, path: destination } : current)}
          onFileDeleted={(path) => setProjectFilePreview((current) => current?.path === path ? null : current)}
          refreshRevision={fileRefreshRevision + localFileRefreshRevision}
        />
      )}
      {attachmentPreview && createPortal(
        <div className="fixed inset-0 z-50 grid cursor-zoom-out place-items-center bg-black/85 p-8" onClick={() => setAttachmentPreview(null)}>
          <img src={attachmentPreview} alt="" className="max-h-[90vh] max-w-[90vw] rounded-lg" />
        </div>,
        document.body,
      )}
      {sentAttachmentPreview && <AttachmentPreview base={base} attachment={sentAttachmentPreview} onClose={() => setSentAttachmentPreview(null)} />}
      {/* Below the breakpoint there is no pane: the file opens over the page. */}
      {!fileDocked && (projectFile ?? taskFile ?? artifactFile)}
    </>
  );
}
