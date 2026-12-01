# Showing a file

Every file the web client displays is still named by `FileSource` in
`apps/web/src/features/projects/fileLinks.ts` and rendered by `FileView.tsx`. Public
browser and mobile routes are unchanged:

| Source | Overseer route |
| --- | --- |
| attachment | `GET .../peons/:id/attachments?path=` |
| project | `GET .../peons/:id/projects/:key/files/<path>` |
| project by stable ID | `GET .../peons/:id/projects/by-id/:projectId/files/<path>` |
| session artifact | `GET .../peons/:id/sessions/:sid/file[/raw]?path=` |

## One byte plane

Overseer authorizes the workspace, Peon, project/session and operator, then
streams the request through the direct authenticated Peon Fleet HTTP API over
mesh. This is the only authority for:

- sandbox and project file bodies, metadata and Range downloads;
- attachment and project uploads;
- project move/delete mutations;
- session artifact metadata, raw/download bytes, preview handoff and watch SSE.

There is no transfer WebSocket, transfer capability negotiation, socket
fallback or reverse-command byte payload. Browser abort closes the upstream
HTTP request. Node/HTTP stream backpressure bounds bytes in flight. Peon keeps
its existing path normalization, realpath containment, symlink defenses, size
limits, checksum validation, temporary-file cleanup and atomic commit.

Live web directory invalidations use [project directory watches](project-directory-watch.md).
Directory listings use the same Fleet HTTP plane. Overseer strips only its
private `directory=1` hint and preserves every other raw query parameter. An
upload relays no query parameter except `parents=1`.

Peon self-update packages are not file traffic: Peon fetches them directly from
the public npm registry after an owner-authorized Fleet HTTP apply request.

The project Files page is one surface, not two cards: the tree and the viewer
sit inside a single pane and share a border, and on a desktop viewport that
border is the separator the operator drags. `useSplitPane`
(`apps/web/src/shared/splitPane.ts`) owns the gesture — pointer drag, arrow
keys, a width persisted per surface — and `clampSplit` gives the trailing pane
its minimum room before the leading pane may grow, re-clamping on window
resize so a width stored on a wide monitor cannot starve the viewer in a narrow
window. Below the breakpoint the panes stack and no separator is rendered.

It is also a workspace rather than an article, so on a desktop viewport it ends
where the viewport ends. `useViewportFill`
(`apps/web/src/shared/viewportFill.ts`) measures where the pane actually starts
and claims the rest, instead of subtracting a guessed height for the fixed pane
header, the page header and a subnav that may wrap. Below its minimum, or on a
narrow viewport, the pane keeps its natural height and the page scrolls.

## One drag-and-drop layer

A file surface owns how it draws a tree; it never owns how bytes travel.
`apps/web/src/features/projects/fileTransfers.ts` holds the whole transfer
layer — the drag payload, the dropped-entry walk, and the `useFileTransfers`
hook that performs uploads and moves and reports one status. `ProjectFileTree`
is a view over that hook, so the session Files pane and the project Files page
behave identically; both accept drops and both move entries.

Dropped folders exist only as `webkitGetAsEntry` entries — `dataTransfer.files`
reports a directory as a zero-byte file — and the entry list is emptied as soon
as the drop handler yields, so entries are taken synchronously and walked
after. Names coming from the operator's filesystem are folded to single
segments, so a dropped tree can only land under the directory it was dropped
on. A walk stops at 500 files and 16 levels.

Dragging is not the only road in. Right-clicking a folder, or the empty space
around the rows (which stands for the project root), offers *Upload files* and
*Upload folder*, which drive hidden pickers through the same hook; a folder
pick reports its tree in `webkitRelativePath`. A file keeps its open/download
menu. A menu with nothing to offer — the root of a read-only tree — does not
open at all.

An upload draws itself before it exists. `pendingRows` reduces what was dropped
to one row per immediate child of the target — a plain file is its own row, a
whole folder is one row carrying every byte beneath it — and the tree sorts
those rows in among the real entries, so each appears where it will finally
live. The row shows a progress ring in the place the icon will occupy, and is
replaced by the real entry, not removed and re-added. Reporting sent bytes is
why project uploads use `apiUpload` (XHR) rather than `api`: `fetch` cannot
observe a request body leaving. A zero-byte body has no ratio to draw and
spins instead.

Uploading a folder needs directories that do not exist yet, so a nested upload
asks for them with `PUT .../files/<path>?parents=1`. Without that flag a
missing folder is still `PARENT_NOT_FOUND`; with it, Peon creates the missing
segments through the same contained walk the sandbox upload uses, which refuses
to follow a symlink out of the project root.

Deleting is the one operation with no gesture behind it. A file's menu offers
*Delete* wherever the tree may write; it opens the shared `ConfirmationDialog`,
naming the path and saying plainly that Overseer cannot restore it, and only
then sends `DELETE`. A refusal is reported by the same status strip an upload
or a move uses. Peon deletes regular files only, so a folder is never offered
the action.

Moving a folder is `PATCH` with a `destination`, exactly like moving a file.
Peon's anchored move accepts a regular file or a directory and nothing else,
keeps its no-clobber rename and its dev/inode fencing, and returns
`INVALID_PATH` when the kernel refuses to move a directory inside itself. The
tree drops the cached subtree of a moved folder rather than rewriting the paths
it held.

## Links an agent writes

An agent links a file every way a person would: `/abs/app.ts:12`,
`file:///C:/work/a.html`, `docs/spec.md`, `report.md:12`.
`apps/web/src/shared/localFileLinks.ts` owns reading those, and `Markdown`
(`shared/RichText.tsx`) routes them. In a session with a known project, a path
under the project root (or relative to it) becomes a `/view/...` URL. Any other
absolute path opens the session-file preview. So does a relative path when there
is no project, because Peon resolves it against the session's directory.

`Markdown` passes its own `urlTransform`. react-markdown's default empties any
href whose scheme is not a web one, and it does so before a component sees the
link. `file://`, a drive letter and `name.ext:12` all came back as `href=""`,
and an empty href opened in a new tab is the same chat again (OVSR-597). An
href the renderer resolves itself is kept. Everything else still goes through
the library's sanitizer, and an emptied link is rendered as plain text. Tests
must render `<Markdown>` rather than call the path helpers alone, because the
helpers were correct the whole time this was broken.

Agents name a file in backticks far more often than they link it, so in an
assistant message a code span that names a file is a link too (OVSR-621). It is
rewritten into a link around the same code span — it still looks like code —
and then routed exactly like a written link. A code span is not a link, so the
test is stricter: `inlineCodeFilePath` wants no spaces or code punctuation, a
final extension containing a letter, and at least one folder. A bare
`RichText.tsx` is how an agent abbreviates a file it named in full earlier;
resolved against the project root it opened *file not found*, so bare names
stay code, as do `/api/v1/sessions`, `react-dom/server`, `item.text` and
`v1.2.3`. A linked code span drops its code box and reads as part of the
sentence, in the link colour with a dotted underline. A code span inside a link or a code block is left alone,
and the rewrite runs only where `Markdown` has an `onOpenFile`, so elsewhere a
relative path is never turned into an href against the current route.

The Flutter client does the same through `AppMarkdown(codeSpanFilePath:)`, a
custom inline syntax that runs before the default code syntax, and its
transcript link handler now accepts relative paths. Inside a project they mean
the project root; without one, the session's directory. The Dart rules mirror
the web ones in `file_link_transformer.dart`; change both together.

## Where a file opens in a session

On a wide viewport (`lg`, 1024px and up) a file opened from a session — a
transcript link, a path in backticks, a tree row, an agent's preview event —
opens in the session side pane, the one that holds the Files and Docs tabs,
so the chat stays readable beside it. Below the breakpoint there is no pane,
and files open over the page.

The pane is one frame with three views — Files, Docs, and the open file —
under one header. `PaneHeader` (`shared/PaneHeader.tsx`) is that header: a
breadcrumb path on the left, the view's actions on the right, the middle of a
long path collapsed to `…`. Moving between views changes the path, not the
frame. An open project file reads `Project › docs › features › brd.md`.

The Files view is in a folder, and its header is that folder's path
(`Project › docs › features`), each crumb a way back up. A folder crumb in an
open file goes into that folder; so does *Open* on a folder's menu. Inside a
folder the tree is rooted there (`rootPath` on `ProjectFileTree`): its rows,
its drops, its uploads and the menu on empty space all belong to that folder,
and listings already read are kept, so going back up is instant. Closing a
file returns to its row — flashed once (`TreeReveal`) and kept marked — and
moves to the file's folder only if the view was not already showing it. A
session artifact outside the project wears the same header, with crumbs that
lead nowhere.

Ownership is split so none of this sprawls:

- `SessionSidePane` is layout only: the frame, the resize handle, which view
  shows. Visited views stay mounted and hidden, so the tree comes back as it
  was left, scrolled and expanded. The pane keeps a separate remembered width
  for files (wider by default) and animates between the two.
- `SessionOverlays` owns the previews: it builds the file view, holds the
  tree reveal, and renders the narrow-viewport fallback.
- `PeonSessionDetail` owns which tab is shown and whether the pane is open;
  a tab click gives the pane back to that tab. Project files and session
  artifacts take turns: opening one closes the other.
- `ProjectFilePreview` (`projects/ProjectFilePreview.tsx`) is one file, read
  and edited, in `modal` or `pane` chrome.

Every way out of a draft asks the same three-answer question first: the close
button, a crumb, a pane tab (through `fileLeaveGuardRef`), and another file
asked for from the still-clickable chat. Declining a switch hands the
selection back to the caller through `onKeep`.

## Attachment paths

Transcript attachments may contain absolute Peon paths while `/files/...` is
relative to `fileTransferRoot`. `/attachments?path=` therefore resolves the
absolute path against the Peon's configured sandbox before proxying it. It
returns stable `PATH_ESCAPE` and `FILES_DISABLED` errors without exposing the
filesystem root.

## Editing

A text file opened on the project Files page can be edited in place: the
viewer header offers *Edit*, and while editing it offers *Save* and *Cancel*
in the same top-right corner. Saving is the ordinary project upload — `PUT` of
the draft over the same path — so it inherits the atomic commit, the size cap
and the refusals every other write has.

The same editor is in the file a chat opens (`ProjectFilePreview`, in the
side pane or as a modal): *Edit* sits in the title bar beside download and
close, and becomes *Save* with *Cancel*/*Done* beside it while editing. It
is one file rather than a pane over a tree, so leaving it — the X, the
backdrop, a crumb, a tab, a failed save — is the moment a draft has to be asked about, and it
asks with the same three-answer `UnsavedChangesDialog` the Files page uses when
another file is opened. Which files may be written is not the surface's
opinion: `fileWriteBase` answers with the project route that takes the `PUT`,
and with `null` for an attachment or a session artifact, neither of which has
one — so those are shown, never offered an editor.

`fileEditing.ts` owns the gate and the state. `canEditFile` allows anything the
app reads as text — an HTML page included, so *Edit* opens its markup — and the
kinds it refuses are the ones it cannot render either, an image, a PDF, an
archive. It allows them only where the tree may write, and only when the source
was read back at all.
`hasUnsavedChanges` treats a draft equal to the file on disk as no change, so
opening the editor and typing nothing neither arms *Save* nor warns on the way
out. Ctrl/⌘+S saves from anywhere while an editor is open; the shortcut lives
with the hook rather than with a view, so any surface that opens an editor
gets it.

Editing is a mode the operator is in, not something done to one file: once an
editor is open, the next file they open is opened for editing too, and a save
keeps it open rather than throwing them back to the rendered view. *Done* is
the deliberate way out. A file the app cannot edit — an image, a PDF — is shown
normally and does not end the mode.

A draft is only ever seeded from the file it belongs to. The pane still holds
the previous file's text for a render or two after being pointed at a new one,
and seeding from that would let a save write one file's contents into another,
so `useFileEditor` takes `originalPath` alongside `original` and ignores the
text until the two agree.

Opening another file with a draft in hand asks first, and the question has
three answers — cancel, discard, save and go — because being offered only
"discard or stay" makes losing the work the easy path. A refused save keeps
the dialog open with its error rather than moving on. Discarding drops the
draft without leaving the editor.

After a save the reader is told its bytes are stale through `useFileContent`'s
`revision`, rather than the pane rendering the draft it happens to still hold.
Until that re-read lands the reader still reports the pre-save text, so the
draft is measured against what was written instead (`editBaseline`) — comparing
it with the stale read would re-arm *Save* the instant it finished and claim
unsaved work that is already on disk. The written text stops standing in as
soon as the reader agrees with it, or the pane moves to another file.
A re-read of the file already on screen keeps what is rendered until the new
bytes arrive (`keepsShownContent`); blanking it to a spinner and back is what a
save would otherwise look like.

Both the read-only view and the editor number their lines. The gutter is one
text node inside the scrolling box rather than a second scroller kept in sync,
stuck to the left so a horizontal scroll cannot carry it away, and neither
surface wraps — a wrapped line would make the number beside it lie. The editor
grows to its whole content and lets the box around it scroll, which is what
keeps the gutter in step without a scroll listener. `shared/lineNumbers.ts`
holds the counting: a file ending in a newline has no empty last line to
number, and an empty file is still line one, because that is where the cursor
sits.

## HTML pages

A project page is shown as a page, on every surface that renders one: the
session Files sidebar, the project Files pane, the preview modal a chat opens.
`fileKind` answers `html` for `.html`, `.htm`, `.xhtml` or a `text/html`
response, and `FileView` frames it rather than painting its markup. Before this
the browser preview existed only on the path a transcript link took, which is
why the same file opened from a tree read as source.

Which routes may be framed is not the surface's opinion either.
`rendersHtmlInline` answers for the project routes alone, because Peon types
those bytes from the name (`res.sendFile`) — while the file transfer sandbox
answers every attachment as `application/octet-stream` and a session artifact
allows inline images and PDFs and nothing else, both deliberately. A frame
pointed at either downloads the file instead of rendering it, so an HTML
attachment or artifact keeps showing its markup as source.

The frame loads the file's own authenticated bytes URL — the project files
route, the one the reader would have fetched — so relative assets beside the
page resolve through that same route without a second addressing scheme. A
surface that already holds an address for the rendered page passes it as
`previewUrl`: a transcript link keeps the `/view/...` URL it was written with,
and with it the anchor or query a bare bytes URL would drop.

The frame is sandboxed without `allow-same-origin`, so the page runs in an
opaque origin and can neither read Overseer's cookie nor read back a response
from `/api`. It is still a page on Overseer's own origin, and the session
cookie is `SameSite=lax`, so a hostile file can still issue a blind
state-changing request the way it already could through `/view`. The
cookie-free `<token>.preview.<domain>` origin in `webPreview.ts` is the
stronger plane, and it is session-scoped: extending it to project files is the
open follow-up, not something this surface does today.

Source is one click away rather than a mode the operator has to leave: the
frame carries a Preview/Source toggle in the same place the image controls
sit, and the toggle appears only when the markup was actually read back. A
page over `MAX_VIEW_BYTES` is still framed and rendered — the frame fetches
those bytes itself, so capping the preview would buy nothing — but its source
is not read, and `canEditFile` refuses an editor without it rather than
opening an empty one over a file that is anything but.

## Images

An image fits its pane by default and is never enlarged to fill it — a 32px
icon is shown at 32px. Fitting is a state rather than a zoom level, because it
has to follow the pane as it is resized or the split is dragged. Zoom controls
sit over the image: step out, step in, fit, and a percentage label that toggles
between fitting and actual size (as does a double-click). Stepping starts from
the ratio currently on screen, so the first click after fitting moves relative
to the fitted ratio instead of jumping to a fixed level.

Fitting and zooming are one rendering path: the image is always drawn at an
explicit width and height, so nothing depends on `max-width` rules that a mode
switch could contradict. It is centred while it is smaller than the pane and
scrolls once it is larger, and every size change — a zoom step, or the pane
itself getting narrower — animates over 150ms unless the operator asks for
reduced motion. The pane is measured by its border box, so a scrollbar
appearing at high zoom cannot shrink the measured box, change the fit ratio,
remove the scrollbar and start again.

The controls live in `FileView`'s image branch, so every surface that renders a
file — the project pane, the preview modal, the attachment dialog — gets them
without knowing about them. `imageZoom.ts` holds the arithmetic.

## Display policy

Project/preview responses retain isolation headers, Range/Content-Range,
Content-Disposition, ETag and Last-Modified semantics from the Peon response.
The viewer keeps its existing type inference and size limits.
