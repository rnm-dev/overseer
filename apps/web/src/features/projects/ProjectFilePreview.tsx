import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, Pencil, Save, X } from "lucide-react";
import { useT } from "../../shared/i18n";
import { PaneHeader, type Crumb } from "../../shared/PaneHeader";
import { toolbarItemClass } from "../../shared/ui";
import { CodeEditor } from "./CodeEditor";
import { canEditFile, useFileEditor } from "./fileEditing";
import { FileTypeIcon } from "./FileTypeIcon";
import { FileDownloadButton, FileView, useFileContent } from "./FileView";
import { fileWriteBase, type FileSource } from "./fileLinks";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";

// A title-bar action: the same height and corner as the download and close
// buttons beside it, so the row reads as one set of controls rather than a
// button dropped into a header.
const ACTION = toolbarItemClass();
const ACTION_PRIMARY = toolbarItemClass(true);

export interface ShownFile {
  source: FileSource;
  path: string;
  size?: number;
  // The address a transcript link was written with, kept because it carries
  // the anchor or query the plain bytes URL would drop.
  viewerUrl?: string;
}

// Asks before the file's draft is left behind, then goes — or stays.
export type LeaveGuard = (go: () => void) => void;

// The folders above a project path, each with where it leads: docs/a/b.md is
// Project › docs › a › b.md, and choosing `a` shows docs/a.
export function filePathCrumbs(path: string, projectLabel: string, onNavigate?: (folder: string) => void): Crumb[] {
  const segments = path.split("/").filter(Boolean);
  return [
    { label: projectLabel, onSelect: onNavigate && (() => onNavigate("")) },
    ...segments.map((segment, index) => {
      const folder = segments.slice(0, index + 1).join("/");
      const last = index === segments.length - 1;
      return { label: segment, title: folder, onSelect: !last && onNavigate ? () => onNavigate(folder) : undefined };
    }),
  ];
}

interface Question {
  // Switching to another file can be declined, which hands the selection back;
  // leaving the file altogether cannot be half-done.
  kind: "switch" | "leave";
  go: () => void;
  stay?: () => void;
}

// One project file, read and edited. As a modal it is a window over the page;
// in a pane it fills the side pane under the same path header as the tree and
// the docs, and its folders lead back into the tree.
export function ProjectFilePreview({ chrome = "modal", writable = true, onSaved, onKeep, onClose, onNavigate, leaveGuardRef, ...requested }: ShownFile & {
  chrome?: "modal" | "pane";
  // Whether the surface that opened the file may write it back. The gate still
  // refuses anything the editor cannot represent, and a source with no write
  // route is never editable whatever this says.
  writable?: boolean;
  onSaved?: () => void;
  // The operator chose to stay on the file shown rather than leave its draft
  // for the one just requested; the caller points its selection back at it.
  onKeep?: (shown: ShownFile) => void;
  onClose: () => void;
  // Pane only: a folder in the path was chosen; "" is the project root.
  onNavigate?: (folder: string) => void;
  // Pane only: lets the surface around the file ask before taking the pane
  // away from it, the way the file's own close and crumbs do.
  leaveGuardRef?: MutableRefObject<LeaveGuard | null>;
}) {
  const t = useT();
  // Beside a live transcript another file can be asked for while this one
  // holds a draft; the request waits for an answer instead of silently
  // throwing the draft away.
  const [shown, setShown] = useState<ShownFile>(requested);
  const [question, setQuestion] = useState<Question | null>(null);
  const { source, path, size, viewerUrl } = shown;
  const [revision, setRevision] = useState(0);
  // An HTML file renders as a page here the way it does in every other pane —
  // the shared renderer owns that. A link clicked in a transcript still hands
  // over the address it was written with, so an anchor survives.
  const content = useFileContent({ source, size, fallback: "text", revision, previewUrl: viewerUrl });
  const writeBase = fileWriteBase(source);
  const editable = canEditFile(content.kind, writable && !!writeBase, content.text !== undefined);
  const editor = useFileEditor({
    filesBase: writeBase ?? "",
    path,
    original: content.text,
    originalPath: content.path,
    editable,
    // What is on disk is no longer what was read, so the viewer reads again
    // rather than rendering the draft it happens to still hold.
    onSaved: () => {
      setRevision((current) => current + 1);
      onSaved?.();
    },
  });

  // Every way out of a draft — close, a crumb, a tab, another file — asks the
  // same three-answer question the Files page asks.
  const leave = (go: () => void) => editor.dirty ? setQuestion({ kind: "leave", go }) : go();
  const requestClose = () => leave(onClose);
  const navigate = onNavigate && ((folder: string) => leave(() => onNavigate(folder)));

  useEffect(() => {
    if (!leaveGuardRef) return;
    leaveGuardRef.current = leave;
    return () => { leaveGuardRef.current = null; };
  });

  const requestedKey = `${requested.path}\n${requested.viewerUrl ?? ""}\n${JSON.stringify(requested.source)}`;
  const shownKey = `${path}\n${viewerUrl ?? ""}\n${JSON.stringify(source)}`;
  const dirtyRef = useRef(editor.dirty);
  dirtyRef.current = editor.dirty;
  useEffect(() => {
    if (requestedKey === shownKey) {
      setQuestion((current) => current?.kind === "switch" ? null : current);
      return;
    }
    const next = requested;
    if (!dirtyRef.current) return setShown(next);
    const kept = shown;
    setQuestion({ kind: "switch", go: () => setShown(next), stay: () => onKeep?.(kept) });
    // `requested` is a fresh object every render; its key is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedKey]);

  const actions: ReactNode = <>
    {/* Unsaved work is said in the title bar, where the operator is looking
        when they reach for the close button. */}
    {editor.dirty && <span className="flex-none rounded-full bg-warning/15 px-2 py-0.5 font-display text-[0.6rem] font-semibold uppercase tracking-[0.12em] text-warning-strong">{t("file.unsaved")}</span>}
    {editor.editing ? <>
      <button type="button" className={ACTION} onClick={editor.close} disabled={editor.saving}>{t(editor.dirty ? "action.cancel" : "file.closeEditor")}</button>
      <button type="button" className={ACTION_PRIMARY} title={t("file.saveShortcut")} onClick={() => void editor.save()} disabled={!editor.dirty || editor.saving}>
        {editor.saving ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Save size={16} aria-hidden />}
        {editor.saving ? t("file.saving") : t("file.save")}
      </button>
    </> : editable && (
      <button type="button" className={ACTION} onClick={editor.open}>
        <Pencil size={16} aria-hidden />
        {t("file.edit")}
      </button>
    )}
    <FileDownloadButton source={source} />
    <button type="button" onClick={requestClose} className={toolbarItemClass(false, true)} aria-label={t("session.preview.close")} title={t("session.preview.close")}><X size={16} /></button>
  </>;

  const body = <>
    {editor.error && <p role="alert" className="flex-none border-b border-danger/35 bg-danger/10 px-4 py-2 font-mono text-[0.68rem] text-danger">{editor.error}</p>}
    <div className="min-h-0 flex-1 overflow-auto">
      {editor.editing
        ? <CodeEditor value={editor.draft ?? ""} onChange={editor.setDraft} label={path} />
        : <FileView content={content} />}
    </div>
  </>;

  // The dialog portals itself, so it is a window over the page in either form.
  // A refused save keeps it open with its error rather than moving on.
  const answer = question && (
    <UnsavedChangesDialog
      name={path}
      error={editor.error}
      saving={editor.saving}
      onCancel={() => { setQuestion(null); question.stay?.(); }}
      onDiscard={() => { editor.discard(); setQuestion(null); question.go(); }}
      onSave={() => void editor.save().then((saved) => {
        if (!saved) return;
        setQuestion(null);
        question.go();
      })}
    />
  );

  if (chrome === "pane") {
    return (
      <section aria-label={path} className="flex min-h-0 flex-1 flex-col">
        <PaneHeader crumbs={filePathCrumbs(path, t("proj.docs.project"), navigate)} label={t("session.files.title")} actions={actions} />
        {body}
        {answer}
      </section>
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-[radial-gradient(circle_at_50%_18%,rgba(149,201,103,0.08),transparent_38%),rgba(2,4,3,0.82)] p-4 backdrop-blur-md" onMouseDown={(event) => event.target === event.currentTarget && requestClose()}>
      <section role="dialog" aria-modal="true" aria-label={path} className="relative flex h-[min(88vh,56rem)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-edge-strong/80 bg-surface/95 shadow-[0_28px_90px_rgba(0,0,0,0.65),0_0_0_1px_rgba(149,201,103,0.04)]">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-gradient-to-r from-transparent via-accent/45 to-transparent" />
        <header className="flex items-center gap-1 border-b border-edge bg-surface-raised/70 px-4 py-2.5">
          <FileTypeIcon name={path} size={16} />
          <span className="ml-1 min-w-0 flex-1 truncate font-mono text-xs text-ink-muted" title={path}>{path}</span>
          {actions}
        </header>
        {body}
      </section>
      {answer}
    </div>,
    document.body,
  );
}
