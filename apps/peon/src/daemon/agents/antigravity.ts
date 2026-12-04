import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import { promisify } from "node:util";
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from "../providers/providerQuota.js";
import { guardToolOutput, type AgentContextUsage, type GuardedToolOutput } from "../sessions/index.js";
import { outcomeInstructions, parseOutcomeText } from "./opencode.js";
import type { AgentEvent, AgentExit, AgentRun, AgentRunOptions, AgentSteerInput, ModelInfo } from "./registry.js";
import { normalizeFileToolInput } from "./toolPaths.js";

// Google Antigravity CLI (`agy`) driven over the Agent Client Protocol: one
// `agy acp` process per turn, speaking JSON-RPC on stdio. ACP is the one
// interface that takes the turn's MCP servers and an appended system prompt
// per session, and that can cancel and steer a running turn. Every shape used
// here was observed against agy 1.5.23; see docs/antigravity-driver.md.

type Json = Record<string, unknown>;

const SHUTDOWN_GRACE_MS = 5_000;
const CANCEL_GRACE_MS = 5_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function object(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

// --- invocation -------------------------------------------------------------

export function antigravityArgs(opts: Pick<AgentRunOptions, "permissionMode">): string[] {
  // Peon is unattended: nothing may stop to ask. Plan mode keeps the CLI's own
  // review policy, and the driver refuses whatever it would ask for.
  return ["acp", "--disable-telemetry", ...(opts.permissionMode === "plan" ? [] : ["--dangerously-skip-permissions"])];
}

export interface AcpMcpServer {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

// Peon writes the turn's servers in its own `{mcpServers: {name: {url, headers}}}`
// file; ACP takes them as a list on session/new and session/resume.
export function acpMcpServers(configPath: string | undefined): AcpMcpServer[] {
  if (!configPath) return [];
  const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { mcpServers?: Record<string, { url?: unknown; headers?: unknown }> };
  return Object.entries(parsed.mcpServers ?? {}).flatMap(([name, server]) => {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || typeof server.url !== "string") return [];
    const headers = Object.entries(object(server.headers) ?? {})
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .map(([header, value]) => ({ name: header, value }));
    return [{ type: "http" as const, name, url: server.url, headers }];
  });
}

export function antigravitySystemPrompt(opts: Pick<AgentRunOptions, "systemPromptAppend" | "outcomeSchema">): string {
  return [opts.systemPromptAppend.trim(), opts.outcomeSchema ? outcomeInstructions(opts.outcomeSchema) : ""].filter(Boolean).join("\n\n");
}

export function acpPromptBlocks(prompt: string, attachments: unknown[] = []): Json[] {
  const blocks: Json[] = [{ type: "text", text: prompt }];
  for (const attachment of attachments) {
    const value = object(attachment);
    if (!value || typeof value.path !== "string" || typeof value.mimetype !== "string" || !value.mimetype.startsWith("image/")) continue;
    try {
      if (statSync(value.path).size > MAX_IMAGE_BYTES) continue;
      blocks.push({ type: "image", mimeType: value.mimetype, data: readFileSync(value.path).toString("base64") });
    } catch {
      // The prompt already names the attachment's path; a missing file is not fatal.
    }
  }
  return blocks;
}

// --- tools ------------------------------------------------------------------

// Map agy's built-in tools onto the canonical (Claude-shaped) names clients
// render. MCP tools arrive as `mcp_<server>_<tool>`; the server is recognised
// from the turn's own server names, so `peon_sessions` is not split at `_`.
export function canonicalAntigravityTool(name: string, input: Json, servers: string[] = []): { name: string; input: Json } {
  const str = (value: unknown) => typeof value === "string" ? value : undefined;
  if (name === "run_command" && str(input.CommandLine) !== undefined) {
    return { name: "Bash", input: { command: input.CommandLine, ...(input.IsDaemon === true ? { run_in_background: true } : {}) } };
  }
  const file = str(input.Path);
  if (name === "read_file" && file) {
    return { name: "Read", input: { file_path: file, ...(typeof input.StartLine === "number" ? { offset: input.StartLine } : {}),
      ...(typeof input.StartLine === "number" && typeof input.EndLine === "number" ? { limit: input.EndLine - input.StartLine + 1 } : {}) } };
  }
  if (name === "write_file" && file && str(input.Content) !== undefined) {
    return { name: "Write", input: { file_path: file, content: input.Content } };
  }
  if (name === "edit_file" && file) {
    if (Array.isArray(input.Edits)) {
      const edits = input.Edits.map(object).filter((edit): edit is Json => !!edit)
        .map((edit) => ({ old_string: edit.Target, new_string: edit.Replacement }));
      return { name: "MultiEdit", input: { file_path: file, edits } };
    }
    if (str(input.Target) !== undefined && str(input.Replacement) !== undefined) {
      return { name: "Edit", input: { file_path: file, old_string: input.Target, new_string: input.Replacement } };
    }
  }
  if (name.startsWith("mcp_")) {
    const server = [...servers].sort((a, b) => b.length - a.length).find((candidate) => name.startsWith(`mcp_${candidate}_`));
    if (server) return { name: `mcp__${server}__${name.slice(`mcp_${server}_`.length)}`, input };
  }
  return { name, input };
}

function toolInput(update: Json): Json {
  const input = object(update.rawInput) ?? object(update.args) ?? {};
  // agy asks the model for a short label on most tools; it is not an input.
  const { toolSummary: _summary, ...rest } = input;
  return rest;
}

function toolOutput(update: Json): string {
  if (typeof update.rawOutput === "string") return update.rawOutput;
  const raw = object(update.rawOutput);
  if (typeof raw?.output === "string") return raw.output;
  const content = Array.isArray(update.content) ? update.content.map(object).filter((part): part is Json => !!part) : [];
  const texts = content.flatMap((part) => {
    const inner = object(part.content);
    if (part.type === "content" && typeof inner?.text === "string") return [inner.text];
    if (part.type === "diff" && typeof part.path === "string") return [`${part.oldText === undefined ? "Wrote" : "Edited"} ${part.path}`];
    return [];
  });
  return texts.join("\n");
}

// --- usage ------------------------------------------------------------------

// Observed: cache reads are disjoint from input (Gemini's prompt count less
// the cached part) and output already includes thinking.
export function antigravityUsage(raw: unknown): Json | null {
  const usage = object(raw);
  if (!usage) return null;
  return {
    input_tokens: count(usage.inputTokens),
    output_tokens: count(usage.outputTokens),
    cache_read_input_tokens: count(usage.cachedReadTokens),
    cache_creation_input_tokens: count(usage.cachedWriteTokens),
    reasoning_output_tokens: count(usage.thoughtTokens),
  };
}

// --- JSON-RPC over stdio ----------------------------------------------------

class AcpError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
    this.name = "AcpError";
  }
}

class AcpPeer {
  private nextId = 1;
  private buffer = "";
  private readonly pending = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onNotification: (method: string, params: Json) => void,
    private readonly onRequest: (method: string, params: Json) => Json,
    private readonly onInvalid: (line: string) => void,
  ) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line) this.receive(line);
      }
    });
    child.stdin.on("error", () => {});
  }

  request(method: string, params: Json, onSent?: (id: number) => void): Promise<Json> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
      onSent?.(id);
    });
  }

  notify(method: string, params: Json): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  failAll(error: Error): void {
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private write(message: Json): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      this.onInvalid(line);
      return;
    }
    const id = message.id;
    if (typeof message.method === "string") {
      const params = object(message.params) ?? {};
      if (id === undefined || id === null) { this.onNotification(message.method, params); return; }
      let result: Json;
      try {
        result = this.onRequest(message.method, params);
      } catch (error) {
        this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: error instanceof Error ? error.message : String(error) } });
        return;
      }
      this.write({ jsonrpc: "2.0", id, result });
      return;
    }
    if (typeof id !== "number") return;
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    const error = object(message.error);
    if (error) waiter.reject(new AcpError(typeof error.code === "number" ? error.code : -32603, text(error.message) ?? "agy reported an error", error.data));
    else waiter.resolve(object(message.result) ?? {});
  }
}

// --- run --------------------------------------------------------------------

export type SpawnAgy = (command: string, args: string[], cwd: string) => ChildProcessWithoutNullStreams;

const spawnAgy: SpawnAgy = (command, args, cwd) => spawn(command, args, {
  cwd,
  stdio: ["pipe", "pipe", "pipe"],
  // A turn must not be the moment agy replaces itself.
  env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
});

const STOP_REASON_ERROR: Record<string, string> = {
  max_tokens: "Antigravity stopped: the model reached its output token limit",
  max_turn_requests: "Antigravity stopped: the turn reached its model request limit",
  refusal: "Antigravity stopped: the model refused to continue",
  cancelled: "Antigravity canceled the turn",
};

export function runAntigravity(
  opts: AgentRunOptions,
  spawnProcess: SpawnAgy = spawnAgy,
  guard: (sessionId: string, toolUseId: string, content: string, source?: string) => GuardedToolOutput = guardToolOutput,
): AgentRun {
  const emitter = new EventEmitter();
  const startedAt = Date.now();
  const emit = (event: AgentEvent) => emitter.emit("event", event);
  const servers = acpMcpServers(opts.mcpConfigPath);
  const serverNames = servers.map((server) => server.name);
  const tools = new Map<string, Json>();
  const finishedTools = new Set<string>();
  let sessionId: string | null = opts.resume ? opts.backendSessionId ?? null : null;
  let model: string | null = opts.model ?? null;
  let pendingText = "";
  let lastText = "";
  let latestPrompt: number | null = null;
  let finished = false;
  let interrupted = false;
  let stderrTail = "";
  let exitCode: AgentExit = { code: 0, signal: null, spawnError: null };
  let exitEmitted = false;
  const emitExit = (exit: AgentExit) => {
    if (exitEmitted) return;
    exitEmitted = true;
    setImmediate(() => emitter.emit("exit", exit));
  };

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawnProcess(opts.command, antigravityArgs(opts), opts.cwd);
  } catch (error) {
    queueMicrotask(() => emitter.emit("exit", { code: null, signal: null, spawnError: error instanceof Error ? error.message : String(error) } satisfies AgentExit));
    return { emitter, kill() {} };
  }

  const flushText = () => {
    if (!pendingText.trim()) { pendingText = ""; return; }
    lastText = pendingText;
    // A structured turn's final text is the JSON outcome, not conversation.
    if (!opts.outcomeSchema) emit({ type: "assistant", message: { ...(model ? { model } : {}), content: [{ type: "text", text: pendingText }] } });
    pendingText = "";
  };

  const report = (usage: Json | null) => ({
    usage: usage ?? antigravityUsage({})!,
    usage_by_model: { [model ?? "unknown"]: usage ?? antigravityUsage({})! },
    usage_quality: usage ? "reported" : "partial",
    usage_source: "antigravity-acp-prompt-usage-v1",
  });

  const close = (exit: AgentExit) => {
    if (finished) return;
    finished = true;
    exitCode = exit;
    peer.failAll(new Error("agy session closed"));
    if (child.exitCode !== null || child.signalCode !== null) { emitExit(exitCode); return; }
    child.stdin.end();
    const term = setTimeout(() => child.kill("SIGTERM"), SHUTDOWN_GRACE_MS);
    const killTimer = setTimeout(() => child.kill("SIGKILL"), SHUTDOWN_GRACE_MS * 2);
    term.unref?.();
    killTimer.unref?.();
  };

  const fail = (message: string, usage: Json | null = null) => {
    if (finished) return;
    flushText();
    emit({ type: "result", subtype: "error", is_error: true, errors: [message], num_turns: 1, duration_ms: Date.now() - startedAt, ...report(usage), ...(model ? { model } : {}) });
    close({ code: 1, signal: null, spawnError: null });
  };

  const complete = (result: Json) => {
    if (finished) return;
    flushText();
    const usage = antigravityUsage(result.usage);
    const stopReason = typeof result.stopReason === "string" ? result.stopReason : "end_turn";
    if (interrupted) {
      emit({ type: "system", subtype: "usage", ...report(usage), duration_ms: Date.now() - startedAt });
      close({ code: null, signal: "SIGTERM", spawnError: null });
      return;
    }
    if (stopReason !== "end_turn") { fail(STOP_REASON_ERROR[stopReason] ?? `Antigravity stopped: ${stopReason}`, usage); return; }
    const structured = opts.outcomeSchema ? parseOutcomeText(lastText) : undefined;
    if (opts.outcomeSchema && !structured) { fail("Antigravity finished without the structured outcome this session requires", usage); return; }
    emit({
      type: "result", subtype: "success", is_error: false, num_turns: 1,
      duration_ms: Date.now() - startedAt, ...report(usage), result: lastText,
      ...(structured ? { structured_output: structured } : {}),
      ...(model ? { model } : {}),
    });
    close({ code: 0, signal: null, spawnError: null });
  };

  const onTool = (update: Json) => {
    const id = text(update.toolCallId);
    if (!id || finishedTools.has(id)) return;
    const merged = { ...tools.get(id), ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined)) };
    tools.set(id, merged);
    if (merged.status !== "completed" && merged.status !== "failed") return;
    finishedTools.add(id);
    tools.delete(id);
    flushText();
    const tool = canonicalAntigravityTool(text(merged.name) ?? "tool", toolInput(merged), serverNames);
    const isError = merged.status === "failed";
    const output = toolOutput(merged) || (isError ? "Tool failed" : "");
    const guarded = guard(opts.sessionId, id, output, tool.name === "Bash" ? "command_output" : "tool_output");
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id, name: tool.name, input: normalizeFileToolInput(tool.name, tool.input, opts.cwd) }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: guarded.content, ...(isError ? { is_error: true } : {}) }] } });
    if (guarded.warning) emit({ type: "warning", ...guarded.warning } as AgentEvent);
  };

  const onUpdate = (params: Json) => {
    if (params.sessionId !== sessionId) return;
    const update = object(params.update) ?? {};
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const content = object(update.content);
        if (content?.type === "text" && typeof content.text === "string") pendingText += content.text;
        return;
      }
      case "tool_call":
      case "tool_call_update":
        onTool(update);
        return;
      case "usage_update":
        if (count(update.size) > 0) emitter.emit("context", { currentTokens: count(update.used), limitTokens: count(update.size) } satisfies AgentContextUsage);
        return;
      default:
        // Thoughts, plans, command lists, titles and config echoes are not
        // conversation history.
        return;
    }
  };

  const peer = new AcpPeer(child, (method, params) => {
    if (method === "session/update") onUpdate(params);
  }, (method, params) => {
    if (method !== "session/request_permission") throw new Error(`${method} is not supported by Peon`);
    // Approval was delegated with --dangerously-skip-permissions; anything
    // still asked for is approved once, except in plan mode, which refuses.
    const options = Array.isArray(params.options) ? params.options.map(object).filter((option): option is Json => !!option) : [];
    const wanted = opts.permissionMode === "plan" ? ["reject_once", "reject_always"] : ["allow_once", "allow_always"];
    const option = wanted.map((kind) => options.find((candidate) => candidate.kind === kind)).find(Boolean);
    return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
  }, (line) => emit({ type: "stderr", text: `unparseable agy output: ${line.slice(0, 500)}` }));

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-4_000);
    emit({ type: "stderr", text: chunk });
  });
  child.on("error", (error) => {
    if (finished) return;
    finished = true;
    peer.failAll(error);
    emitExit({ code: null, signal: null, spawnError: error.message });
  });
  child.on("exit", (code, signal) => {
    if (!finished) {
      const detail = stderrTail.trim().split("\n").slice(-3).join(" ").trim();
      fail(`agy exited before the turn finished (${signal ?? `code ${String(code)}`})${detail ? `: ${detail}` : ""}`);
    }
    emitExit(exitCode);
  });

  const sendPrompt = (prompt: string, attachments: unknown[] | undefined) => {
    const pending = peer.request("session/prompt", { sessionId, prompt: acpPromptBlocks(prompt, attachments) }, (id) => { latestPrompt = id; });
    const id = latestPrompt;
    void pending.then((result) => {
      // A steered turn resolves the earlier prompt early; the latest prompt
      // ends the turn and carries its whole usage.
      if (id === latestPrompt) complete(result);
    }, (error: unknown) => {
      if (!finished) fail(error instanceof Error ? error.message : String(error));
    });
    return pending;
  };

  void (async () => {
    try {
      await peer.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const system = antigravitySystemPrompt(opts);
      const sessionParams = {
        cwd: opts.cwd,
        mcpServers: servers,
        ...(system ? { _meta: { antigravity: { systemPrompt: { append: system } } } } : {}),
      };
      let session: Json;
      if (opts.resume) {
        if (!sessionId) throw new Error("Antigravity conversation cannot resume before its session id is known");
        session = await peer.request("session/resume", { ...sessionParams, sessionId });
      } else {
        session = await peer.request("session/new", sessionParams);
        sessionId = text(session.sessionId);
        if (!sessionId) throw new Error("agy returned no session id");
      }
      model = model ?? text(object(session.models)?.currentModelId);
      emit({ type: "system", subtype: "init", session_id: sessionId, ...(model ? { model } : {}) });
      if (opts.model) await peer.request("session/set_model", { sessionId, modelId: opts.model });
      if (opts.reasoningEffort) await peer.request("session/set_config_option", { sessionId, configId: "thought_level", value: opts.reasoningEffort });
      if (opts.permissionMode === "plan") await peer.request("session/set_mode", { sessionId, modeId: "plan" });
      if (finished) return;
      sendPrompt(opts.prompt, opts.attachments);
      opts.onAccepted?.();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  })();

  return {
    emitter,
    steer(input: AgentSteerInput) {
      if (finished || interrupted || !sessionId || latestPrompt === null) return undefined;
      // agy steers a running turn when another prompt arrives: the earlier
      // prompt resolves at once and the new text joins the same turn.
      sendPrompt(input.prompt, input.attachments);
      return Promise.resolve();
    },
    kill(signal?: NodeJS.Signals) {
      if (finished) return;
      if (signal === "SIGKILL") { child.kill("SIGKILL"); return; }
      if (interrupted) return;
      interrupted = true;
      if (!sessionId || latestPrompt === null) { close({ code: null, signal: "SIGTERM", spawnError: null }); child.kill("SIGTERM"); return; }
      // Cancel lets agy close the turn and its tool calls cleanly; stop the
      // process regardless if it does not answer in time.
      peer.notify("session/cancel", { sessionId });
      const timer = setTimeout(() => close({ code: null, signal: "SIGTERM", spawnError: null }), CANCEL_GRACE_MS);
      timer.unref?.();
    },
  };
}

// --- fork -------------------------------------------------------------------

// ACP `session/fork` (advertised as sessionCapabilities.fork) copies the whole
// conversation into a new session that continues on its own; the source is
// untouched. agy forks only at the end, so there is no branch-at-turn.
export async function forkAntigravitySession(
  input: { command: string; backendSessionId: string; cwd: string },
  spawnProcess: SpawnAgy = spawnAgy,
  timeoutMs = 30_000,
): Promise<{ backendSessionId: string }> {
  const child = spawnProcess(input.command, ["acp", "--disable-telemetry"], input.cwd);
  const peer = new AcpPeer(child, () => {}, () => { throw new Error("unsupported"); }, () => {});
  child.stderr.resume();
  let timer: NodeJS.Timeout | undefined;
  try {
    const forked = await Promise.race([
      (async () => {
        await peer.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
        return peer.request("session/fork", { sessionId: input.backendSessionId, cwd: input.cwd, mcpServers: [] });
      })(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Antigravity session fork timed out")), timeoutMs);
        child.once("error", reject);
        child.once("exit", () => reject(new Error("agy exited before forking the session")));
      }),
    ]);
    const sessionId = text(forked.sessionId);
    if (!sessionId || sessionId === input.backendSessionId) throw new Error("agy returned no new session id for the fork");
    return { backendSessionId: sessionId };
  } finally {
    clearTimeout(timer);
    peer.failAll(new Error("closed"));
    await closeGracefully(child);
  }
}

// Closing stdin lets agy finish saving the conversation before it exits;
// it is stopped only if it lingers.
async function closeGracefully(child: ChildProcessWithoutNullStreams, graceMs = SHUTDOWN_GRACE_MS): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.stdin.end();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([exited, new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs); })]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
}

// --- logout -----------------------------------------------------------------

// Sign out through agy's own ACP `logout` (advertised as agentCapabilities
// .auth.logout), which clears the CLI's stored Google login.
export async function antigravityLogout(command: string, spawnProcess: SpawnAgy = spawnAgy, timeoutMs = 15_000): Promise<void> {
  const child = spawnProcess(command, ["acp", "--disable-telemetry"], os.tmpdir());
  const peer = new AcpPeer(child, () => {}, () => { throw new Error("unsupported"); }, () => {});
  child.stderr.resume();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      (async () => {
        await peer.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
        await peer.request("logout", {});
      })(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("agy logout timed out")), timeoutMs);
        child.once("error", reject);
        child.once("exit", () => reject(new Error("agy exited before signing out")));
      }),
    ]);
  } finally {
    clearTimeout(timer);
    peer.failAll(new Error("closed"));
    await closeGracefully(child);
  }
}

// --- account status and quota -----------------------------------------------

export const ANTIGRAVITY_SIGNED_OUT = "Please sign in to Antigravity";

function epochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// `agy usage --json` has only been seen signed out. Its signed-in shape is
// read defensively: any object carrying a remaining fraction becomes a window,
// and the first e-mail found names the account. Anything else yields no
// windows rather than a wrong one.
export function parseAntigravityUsage(value: unknown): { accountEmail?: string; windows: ProviderQuotaWindow[] } {
  const windows: ProviderQuotaWindow[] = [];
  let accountEmail: string | undefined;
  const visit = (node: unknown, path: string, depth: number) => {
    if (depth > 8 || windows.length >= 32) return;
    if (Array.isArray(node)) { node.forEach((item, index) => visit(item, `${path}.${index}`, depth + 1)); return; }
    const item = object(node);
    if (!item) return;
    if (!accountEmail) {
      const email = text(item.email) ?? text(item.accountEmail) ?? text(item.account_email);
      if (email && /^[^\s@]+@[^\s@]+$/.test(email)) accountEmail = email;
    }
    const fraction = item.remaining_fraction ?? item.remainingFraction;
    if (typeof fraction === "number" && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1) {
      const label = text(item.display_name) ?? text(item.displayName) ?? text(item.label) ?? text(item.model) ?? text(item.name)
        ?? text(item.window_id) ?? text(item.id) ?? "Quota";
      windows.push({
        id: text(item.window_id) ?? text(item.id) ?? (path || "quota"),
        label,
        usedPercent: Math.round((1 - fraction) * 1000) / 10,
        resetsAt: epochMs(item.reset_time ?? item.resetTime ?? item.quota_reset_time ?? item.resetsAt),
      });
    }
    for (const [key, child] of Object.entries(item)) if (child && typeof child === "object") visit(child, path ? `${path}.${key}` : key, depth + 1);
  };
  visit(value, "", 0);
  return { ...(accountEmail ? { accountEmail } : {}), windows };
}

export function antigravityQuotaFromOutput(provider: string, output: string, failure?: string): ProviderQuotaSnapshot {
  const base = { provider, source: "cli-rpc" as const, updatedAt: Date.now(), windows: [] as ProviderQuotaWindow[] };
  if (/please sign in/i.test(output) || /authentication required/i.test(output)) {
    return { ...base, status: "error", error: `${ANTIGRAVITY_SIGNED_OUT}: sign in with Google from Peon` };
  }
  // API-key mode is signed in, but Google keeps that key's usage elsewhere.
  if (/not available with a Gemini API key/i.test(output)) return { ...base, source: "api", status: "ok" };
  const start = output.indexOf("{");
  if (start !== -1) {
    try {
      return { ...base, status: "ok", ...parseAntigravityUsage(JSON.parse(output.slice(start, output.lastIndexOf("}") + 1))) };
    } catch { /* Not JSON after all. */ }
  }
  if (failure) return { ...base, status: "error", error: failure };
  return { ...base, status: "unavailable", error: "agy usage returned no readable report" };
}

export async function getAntigravityQuota(command: string, provider = "antigravity"): Promise<ProviderQuotaSnapshot> {
  try {
    const { stdout, stderr } = await execFileAsync(command, ["usage", "--json"], {
      cwd: os.tmpdir(), timeout: 30_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    });
    return antigravityQuotaFromOutput(provider, `${String(stdout)}\n${String(stderr)}`);
  } catch (error) {
    const failed = error as { stdout?: unknown; stderr?: unknown; message?: string };
    return antigravityQuotaFromOutput(provider, `${String(failed.stdout ?? "")}\n${String(failed.stderr ?? "")}`,
      failed.message?.includes("ENOENT") ? `agy is not installed (${command})` : "agy usage failed");
  }
}

// --- model catalog ----------------------------------------------------------

const execFileAsync = promisify(execFile);
const DEFAULT_MODEL_PREFIXES = ["gemini-4-neon-high", "gemini-4-neon", "gemini-3.1-pro-high"];

// `agy models` prints `slug<TAB>Display name` per model, after a progress
// line. The list depends on the account; effort is part of each slug.
export function parseAntigravityModels(output: string): ModelInfo[] {
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*([a-z0-9][a-z0-9._-]{0,127})(?:\s{2,}|\t+)(\S.*?)\s*$/i.exec(line);
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    models.push({ id: match[1], label: match[2] });
  }
  const ids = models.map((model) => model.id);
  const defaultId = DEFAULT_MODEL_PREFIXES.map((prefix) => ids.find((id) => id.startsWith(prefix))).find(Boolean) ?? ids[0];
  return models.map((model) => model.id === defaultId ? { ...model, default: true as const } : model);
}

export async function discoverAntigravityModels(command: string): Promise<ModelInfo[]> {
  let output: string;
  try {
    const { stdout, stderr } = await execFileAsync(command, ["models"], {
      cwd: os.tmpdir(), timeout: 30_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    });
    output = `${String(stdout)}\n${String(stderr)}`;
  } catch (error) {
    const failed = error as { stdout?: unknown; stderr?: unknown; message?: string };
    const detail = `${String(failed.stdout ?? "")}\n${String(failed.stderr ?? "")}`.trim();
    throw new Error(detail || failed.message || "agy models failed", { cause: error });
  }
  const models = parseAntigravityModels(output);
  if (!models.length) throw new Error(output.trim() || "agy lists no models");
  return models;
}
