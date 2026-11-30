# Peon 1.5.0 preparation

Scope: `@rnm-dev/peon@1.5.0` (OVSR-620); npm currently serves 1.4.0.
Preparation does not publish npm or create the immutable `peon-v1.5.0` tag.

## Changes

- **Project task files**: opt-in tasks as Markdown files in
  `docs/tasks/<status>/`, served over the project Fleet HTTP routes and
  mentioned in session prompts only for projects that opted in; see
  [project task files](project-task-files.md). Adds the `yaml` dependency.
- **`tasksEnabled` setting** (default on): off, the task routes refuse and no
  prompt mentions `docs/tasks`; files on disk are untouched.
- **Sign-offs switch**: with `signoffsEnabled` off, sessions are not offered
  the `peon_signoffs` MCP server at all.

The committed `dist/` on master did not contain the project-task code
(`dist/daemon/projects/tasks.js` was missing). This preparation recompiles it,
so 1.5.0 ships what the source describes.

A compatible minor release: a new setting, new routes, no protocol bump.
Going back to 1.4.0 ignores the `tasksEnabled` setting and leaves task files
as plain Markdown.

## Gates

Prepared on 2026-11-30. Typecheck, the architecture import guard and compile
passed. The full suite ran 695 tests: 691 passed, three expected skips, and
the known load-sensitive `claudeTmux` login test failed; run alone it passed
(4/4).

The archive `rnm-dev-peon-1.5.0.tgz` contains 184 files, is 1,340,555 bytes,
bundles protocol 1.0.0 and contains no source or tests. A clean-prefix global
install, installed-manifest check (1.5.0, protocol 1.0.0), `yaml` resolution,
an import of `dist/daemon/projects/tasks.js` and `peon --help` passed.
SHA-256: `8137bf5d3deeb9eaf918907c12e06aea17dff9b84f7054679867182711fad375`.

Before publishing, confirm npm still serves 1.4.0, tag the clean release
commit `peon-v1.5.0`, publish that archive (or a repack whose SHA matches) and
verify a clean registry installation.
