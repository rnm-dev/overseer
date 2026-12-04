# The Antigravity driver

Peon's fourth agent driver runs Google's Antigravity CLI (`agy`) over the
[Agent Client Protocol](https://agentclientprotocol.com) (ACP). It is an
ordinary `AgentDriver` (see
[sessions and turns](sessions-and-turns.md#agent-drivers-are-the-only-harness-specific-code));
the agent id and service name are both `antigravity`. The code is
`apps/peon/src/daemon/agents/antigravity.ts` (protocol, events, usage, model
list, logout, account status), `antigravityLogin.ts` with
`antigravityLoginRoutes.ts` (Google sign-in) and `antigravityDriver.ts`
(registration, steering, auth state).

The driver is visible, so it appears in pickers and gets a provider card in
Stats, which is where sign-in happens. Everything below was verified against
the real agy 1.5.23, in API-key mode with a fake Gemini endpoint and signed out
in a private `HOME`. What that does not cover is listed under
[before relying on it](#before-relying-on-it).

## Is this allowed

The Antigravity FAQ permits running the unmodified harness through its
supported interfaces, naming ACP wrappers and headless use from another harness.
It forbids extracting its OAuth tokens, calling Antigravity's backend directly,
using it as a raw model proxy, and sharing one person's entitlement across
users. Peon only spawns `agy acp` and speaks the protocol on stdio. Keep it that
way.

## Why ACP and not `agy -p`

Headless print mode (`agy -p --output-format stream-json`) has no per-run MCP
configuration, no system-prompt option, no cancel and no steering. agy reads MCP
servers only from `~/.gemini/config/mcp_config.json` and
`<workspace>/.agents/mcp_config.json`, and Peon's servers carry per-session
credentials, so they could not go in either file. ACP has all four:

- `session/new` and `session/resume` take the turn's `mcpServers`, and agy
  connects to each with the given headers. Peon's tools appear to the model as
  `mcp_<server>_<tool>`.
- `_meta.antigravity.systemPrompt.append` (advertised in `initialize`) appends
  Peon's instructions to agy's own system instruction.
- `session/cancel` ends the prompt with `stopReason: "cancelled"`.
- A second `session/prompt` during a running turn steers it.

## One process per turn

Each turn spawns `agy acp --disable-telemetry --dangerously-skip-permissions`
in the session directory, with `AGY_CLI_DISABLE_AUTO_UPDATE=true`, and sends:

1. `initialize` (protocol version 1, no client file-system or terminal
   capabilities: agy uses its own tools);
2. `session/new {cwd, mcpServers, _meta}`, or `session/resume {sessionId, …}`
   for a follow-up. The ACP session id is the session's backend id;
3. `session/set_model` when the turn has a model,
   `session/set_config_option {configId: "thought_level"}` when it has an
   effort, and `session/set_mode {modeId: "plan"}` for plan mode;
4. `session/prompt` with a text block plus image blocks for image attachments.

The turn ends when the prompt answers. Then stdin is closed, and the process
gets `SIGTERM` and later `SIGKILL` if it lingers. Conversations persist in
agy's own store, so a resumed session in a new process sees its history.

Approval: `--dangerously-skip-permissions` approves everything, and any
`session/request_permission` that still arrives is answered with an allow
option. A plan turn starts without the flag and refuses every request.

Cancellation sends `session/cancel`; the turn then reports usage only, and the
process is stopped if the prompt does not answer within 5 s.

Steering sends another `session/prompt` into the running turn. agy answers
the earlier prompt at once with `end_turn` and no usage, and the latest prompt
ends the turn with the combined usage, so only the latest prompt's answer
finishes the turn.

## Events, usage and outcomes

- `agent_message_chunk` text is buffered and emitted as one assistant text
  when a tool call starts or the turn ends. Thoughts, plans, command lists,
  titles and config echoes are dropped.
- A `tool_call`/`tool_call_update` that reaches `completed` or `failed` becomes
  `tool_use` + `tool_result` with agy's `toolCallId`. `run_command` becomes
  `Bash`, `read_file` `Read`, `write_file` `Write`, `edit_file` `Edit` (or
  `MultiEdit` for its `Edits` list). `mcp_<server>_<tool>` becomes
  `mcp__<server>__<tool>`, matching the turn's own server names so underscores
  in a server name survive. agy's `toolSummary` argument is dropped. The result
  text is `rawOutput` (a string, or `{output}` for commands), the text content,
  or `Wrote`/`Edited <path>` for a diff.
- `usage_update {used, size}` feeds the context gauge.
- Usage comes from the `session/prompt` answer. `cachedReadTokens` is disjoint
  from `inputTokens` (`cacheIncludedInInput: false`), and `outputTokens` already
  includes `thoughtTokens`, which is also reported as `reasoning_output_tokens`.
  agy reports no cost, so `maxBudgetUsd` does nothing.
- ACP has no structured-output option. Outcomes are requested in the appended
  system prompt and parsed from the final text (plain or fenced JSON), like the
  [opencode driver](opencode-driver.md). A missing outcome fails the turn.
- A JSON-RPC error, a `stopReason` other than `end_turn`, or the process ending
  before the prompt answers is a failed result carrying agy's message.

## Models and sign-in

The catalog is `agy models`: `slug<TAB>Display name` per line, depending on the
account. Effort is part of each slug (`gemini-4-neon-high`). The default is the
first `gemini-4-neon-high`, `gemini-4-neon` or `gemini-3.1-pro-high` model.

### Signing in from Overseer

The driver advertises `login`, `logout` and `loginKind: "attempt"`, with the
same routes and attempt shape as Claude: a link plus a pasted code (see
[agent provider login](agent-provider-login.md#antigravity)).

- **Login** runs `agy acp --login` under the shared terminal supervisor, over
  pipes with no tmux. agy prints a Google OAuth URL (PKCE, redirect to
  `https://antigravity.google/oauth-callback`) and waits on stdin. The
  attempt only offers an `accounts.google.com/o/oauth2/` URL carrying `state`,
  `code_challenge` and `client_id`. The operator pastes the code shown after
  Google sign-in, or the whole callback URL, from which Peon extracts `code`.
  When agy exits 0, `agy models` must succeed before the attempt reports
  `succeeded`. A rejected code makes agy print `token exchange failed`; that is
  reported as "Google rejected the authorization code".
- **Logout** calls agy's own ACP `logout` method, advertised in `initialize` as
  `agentCapabilities.auth.logout`. It clears the CLI's stored Google login.

Credentials live in the OS keyring; on Linux that needs a Secret Service. The
binary also reads `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`, which keeps tokens in
a file under `HOME` instead. It is undocumented, and Peon's tests use it to keep
the real `agy` away from the developer's keychain, which `HOME` does not scope
on macOS. The alternative to Google sign-in is a Gemini API key:
`"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json` plus
`GEMINI_API_KEY` in Peon's environment.

### Account status

The quota service runs `agy usage --json`. Signed out, agy prints "Please sign
in to view account usage", which becomes an error snapshot the clients read as
signed out, so the Stats card offers **Log in**. An `ok` snapshot makes it offer
**Log out**. In API-key mode agy says usage is not available for a key, and the
snapshot is `ok` with no windows. The signed-in JSON has not been seen yet. It
is read defensively: any object carrying `remaining_fraction` becomes a window
(`reset_time` for the reset), and the first `email` names the account. Anything
else yields no windows rather than a wrong one.

agy has no auth-status command. Peon lists models at startup and every 15
minutes, and the usage probe and every run feed the same state. Success means
`authenticated`, and "Please sign in" or "Authentication required" means
`unauthenticated`. A missing binary means `broken`. That feeds
`agentAuthByAgent.antigravity` on `/status`, so Overseer will not route sessions
to a Peon whose agy is signed out.

## Installation

`antigravityCommand` (default `agy`) selects the binary. Install with
`curl -fsSL https://antigravity.google/cli/install.sh | bash`. It lands in
`~/.local/bin`, which Peon's service PATH includes, and it updates itself in the
background; Peon disables that during turns.

**CLI updates.** agy is not on npm, so its updater
(`agents/antigravityServices.ts`) reads the latest version from the release
manifest the official installer uses,
`…/manifests/<platform>.json` (`darwin_arm64`, `linux_amd64[_musl]`,
`windows_amd64`, …), and applies with `agy update`. It only updates an
install agy owns: `~/.local/bin`, `%LOCALAPPDATA%\agy\bin`, or a standalone
native binary that is named `agy` and prints a semver for `--version`. It
refuses a Homebrew cask and anything else.

## Branching

Branching forks the whole conversation with ACP `session/fork` in a short-lived
`agy acp`, and the fork's new session id becomes the branch's backend id.
agy cannot fork at an earlier turn, so `branchAtTurn` is false.

## Stats inventory

Plugins come from `agy plugin list --json`, read leniently, because the shape of
an installed plugin has not been seen yet. MCP servers come from
`~/.gemini/config/mcp_config.json`, including its `disabled` flag. Skills are
the `SKILL.md` folders in `~/.gemini/config/skills` and `~/.gemini/skills`, with
the first location winning. Workspace servers and Peon's own per-turn servers
are not listed.

Cost is deliberately left out.

## Before relying on it

The fake Gemini endpoint and a signed-out CLI prove the protocol and the login
dialogue, not a Google account. On a Peon, sign in from Stats, then check:

1. the code Google shows after sign-in completes the attempt;
2. the usage card shows sensible windows (or none) from the real
   `agy usage --json`;
3. a real model calls Peon's MCP tools (sessions, sign-offs);
4. steering and cancel against a slow real turn;
5. the outcome prompt yields parseable JSON from Gemini models;
6. Linux: sign-in on a host without a desktop keyring.

## Tests

`apps/peon/src/daemon/__tests__/antigravityDriver.test.ts` drives the driver
against a scripted ACP agent: a full turn, resume and plan mode, outcomes,
failures, cancel and steering. One end-to-end test runs the real `agy acp` in a
private `HOME` in API-key mode, against a fake Gemini endpoint and a fake MCP
server. It checks Peon's MCP tool with its session header, the system prompt,
Bash/Write tools and a resumed turn's memory.

`antigravityLogin.test.ts` covers the login attempt, code and callback-URL
parsing, failures, cancellation, expiry, logout exclusion, the routes and the
usage parser. Two tests run the real signed-out agy in a private `HOME` with
file token storage. The first reaches Google's code prompt and reports a
rejected code. The second signs out over ACP and checks that the usage probe
asks for sign-in.

`antigravityServices.test.ts` covers the inventory readers, the plugin parser,
platform names, the manifest version, the updater's ownership refusals and the
fork request.

The real-binary tests are skipped without a binary; set `AGY_TEST_COMMAND` or
put `agy` on `PATH`. Verified with agy 1.5.23.
