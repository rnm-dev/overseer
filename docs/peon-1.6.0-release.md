# Peon 1.6.0 preparation

Scope: `@rnm-dev/peon@1.6.0` (OVSR-627); npm currently serves 1.5.0.
Preparation does not publish npm or create the immutable `peon-v1.6.0` tag.

## Changes

- **Antigravity driver** (OVSR-623): Google's `agy` over ACP, Peon's fourth
  driver, with steering, branching, CLI updates and Google sign-in from Stats;
  see [the Antigravity driver](antigravity-driver.md). Its real-account checks
  are still open (that page, "Before relying on it"); the driver works only
  where `agy` is installed and signed in.
- **Session-linked tasks**: in a project with task files, the session prompt
  gives the agent its own session id and asks it to record the id in the
  `sessions` of every task it touches; see
  [project task files](project-task-files.md#task--session-links).

The committed `dist/` on master again lacked compiled source: the five
`agents/antigravity*.js` files and the task and prompt changes. This
preparation recompiles it.

A compatible minor release: a new driver and a prompt change, no new setting,
no protocol bump (still 1.0.0). Going back to 1.5.0 drops the Antigravity
driver; sessions created with it can no longer run turns there.

## Gates

Prepared on 2026-12-08. Typecheck, the architecture import guard and compile
passed. The full suite ran 726 tests: 719 passed, six skipped, and the known
load-sensitive `claudeTmux` login test failed; run alone it passed (4/4).

The archive `rnm-dev-peon-1.6.0.tgz` contains 189 files, is 1,355,389 bytes,
bundles protocol 1.0.0 and contains no source or tests. A clean-prefix global
install (1.6.0), `peon --help`, an import of `dist/daemon/projects/tasks.js`
and loading the drivers through `dist/daemon/agents/index.js` (registers
`claude-code`, `codex-app-server`, `opencode`, `antigravity`) passed.
Importing one driver module on its own first fails with a circular-import
error; `opencodeDriver.js` in 1.5.0 does the same, and the daemon never loads
them that way.
SHA-256: `ac4ddaf680e4d6795414111aa458bc1e7a9868b65905b469cff26b58e9c803e4`.

Before publishing, confirm npm still serves 1.5.0, tag the clean release
commit `peon-v1.6.0`, publish that archive (or a repack whose SHA matches) and
verify a clean registry installation.
