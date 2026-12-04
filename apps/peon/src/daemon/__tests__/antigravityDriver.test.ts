import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Real path: the scripted agent reports process.cwd(), which macOS resolves
// through /private.
const temp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "peon-antigravity-")));
const {
  acpMcpServers, acpPromptBlocks, antigravityArgs, antigravityUsage, canonicalAntigravityTool, parseAntigravityModels, runAntigravity,
} = await import("../agents/antigravity.js");
const { getAgentDriver, agentServiceName } = await import("../agents/index.js");
const { normalizeTokenUsage } = await import("../sessions/index.js");
type AgentEvent = import("../agents/index.js").AgentEvent;
type AgentRunOptions = import("../agents/index.js").AgentRunOptions;
type SpawnAgy = import("../agents/antigravity.js").SpawnAgy;
test.after(() => rmSync(temp, { recursive: true, force: true }));

const passthrough = (_session: string, _id: string, content: string) => ({ content });

function collect(run: { emitter: import("node:events").EventEmitter }) {
  const events: AgentEvent[] = [];
  const contexts: unknown[] = [];
  run.emitter.on("event", (event: AgentEvent) => events.push(event));
  run.emitter.on("context", (value: unknown) => contexts.push(value));
  let exits = 0;
  const exited = new Promise<{ code: number | null; signal: string | null; spawnError: string | null }>((resolve) =>
    run.emitter.on("exit", (exit) => { exits += 1; resolve(exit); }));
  return { events, contexts, exited, exits: () => exits };
}

const texts = (events: AgentEvent[]) => events.filter((event) => event.type === "assistant")
  .flatMap((event) => (event.message as { content: Array<Record<string, unknown>> }).content)
  .filter((part) => part.type === "text").map((part) => part.text);
const parts = (events: AgentEvent[], type: "assistant" | "user") => events.filter((event) => event.type === type)
  .flatMap((event) => (event.message as { content: Array<Record<string, unknown>> }).content);

test("the driver is registered with steering, whole-conversation branching and CLI updates", () => {
  const driver = getAgentDriver("antigravity");
  assert.ok(driver);
  assert.equal(agentServiceName(driver), "antigravity");
  assert.equal(driver.capabilities.steering, true);
  assert.equal(driver.capabilities.branching, true);
  assert.equal(driver.capabilities.branchAtTurn, false);
  assert.equal(driver.capabilities.cliUpdate, true);
  assert.ok(driver.forkConversation && driver.services?.cliUpdate && driver.services.capabilities);
  assert.equal(driver.tokenUsage.cacheIncludedInInput, false);
  assert.equal(driver.command({ antigravityCommand: "" } as never), "agy");
});

test("acp runs unattended unless the turn is a plan", () => {
  assert.deepEqual(antigravityArgs({}), ["acp", "--disable-telemetry", "--dangerously-skip-permissions"]);
  assert.deepEqual(antigravityArgs({ permissionMode: "plan" }), ["acp", "--disable-telemetry"]);
});

test("Peon's MCP file becomes ACP http servers with header lists", () => {
  const file = path.join(temp, "mcp.json");
  writeFileSync(file, JSON.stringify({ mcpServers: {
    peon_sessions: { type: "http", url: "http://127.0.0.1:4570/mcp/sessions", headers: { "x-peon-session": "tok" } },
    "bad name": { url: "http://x" },
    no_url: { headers: {} },
  } }));
  assert.deepEqual(acpMcpServers(file), [
    { type: "http", name: "peon_sessions", url: "http://127.0.0.1:4570/mcp/sessions", headers: [{ name: "x-peon-session", value: "tok" }] },
  ]);
  assert.deepEqual(acpMcpServers(undefined), []);
});

test("images ride along as ACP image blocks", () => {
  const image = path.join(temp, "shot.png");
  writeFileSync(image, Buffer.from([1, 2, 3]));
  assert.deepEqual(acpPromptBlocks("look", [
    { path: image, mimetype: "image/png" }, { path: "/w/a.txt", mimetype: "text/plain" }, { path: "/missing.png", mimetype: "image/png" },
  ]), [{ type: "text", text: "look" }, { type: "image", mimeType: "image/png", data: "AQID" }]);
});

test("agy tools map onto canonical names; MCP servers are matched whole", () => {
  assert.deepEqual(canonicalAntigravityTool("run_command", { CommandLine: "ls", WaitMsBeforeAsync: 500 }), { name: "Bash", input: { command: "ls" } });
  assert.deepEqual(canonicalAntigravityTool("read_file", { Path: "/w/a", StartLine: 3, EndLine: 7 }), { name: "Read", input: { file_path: "/w/a", offset: 3, limit: 5 } });
  assert.deepEqual(canonicalAntigravityTool("write_file", { Path: "/w/a", Content: "x" }), { name: "Write", input: { file_path: "/w/a", content: "x" } });
  assert.deepEqual(canonicalAntigravityTool("edit_file", { Path: "/w/a", Target: "a", Replacement: "b" }), { name: "Edit", input: { file_path: "/w/a", old_string: "a", new_string: "b" } });
  assert.deepEqual(canonicalAntigravityTool("edit_file", { Path: "/w/a", Edits: [{ Target: "a", Replacement: "b" }] }),
    { name: "MultiEdit", input: { file_path: "/w/a", edits: [{ old_string: "a", new_string: "b" }] } });
  assert.deepEqual(canonicalAntigravityTool("mcp_peon_sessions_spawn_sessions", { a: 1 }, ["peon", "peon_sessions"]),
    { name: "mcp__peon_sessions__spawn_sessions", input: { a: 1 } });
  assert.deepEqual(canonicalAntigravityTool("search_web", { q: "x" }), { name: "search_web", input: { q: "x" } });
});

test("usage keeps cache reads disjoint and output inclusive of thinking", () => {
  assert.deepEqual(antigravityUsage({ inputTokens: 3600, outputTokens: 150, cachedReadTokens: 2400, cachedWriteTokens: 0, thoughtTokens: 30, totalTokens: 6150 }), {
    input_tokens: 3600, output_tokens: 150, cache_read_input_tokens: 2400, cache_creation_input_tokens: 0, reasoning_output_tokens: 30,
  });
  const canonical = normalizeTokenUsage("antigravity", { inputTokens: 600, outputTokens: 25, cacheReadInputTokens: 400, cacheCreationInputTokens: 0 });
  assert.equal(canonical?.uncachedInputTokens, 600);
  assert.equal(canonical?.cachedInputTokens, 400);
});

test("the model list is parsed from agy's tab-separated output", () => {
  const models = parseAntigravityModels([
    "Fetching available models...",
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
    "gemini-4-neon-high\tGemini 4 Neon (High)",
    "gemini-3.1-pro-low\tGemini 3.1 Pro (Low)",
    "gemini-4-neon-high\tduplicate",
  ].join("\n"));
  assert.deepEqual(models.map((model) => model.id), ["gemini-4-neon-xhigh", "gemini-4-neon-high", "gemini-3.1-pro-low"]);
  assert.deepEqual(models.filter((model) => model.default).map((model) => model.id), ["gemini-4-neon-high"]);
  assert.deepEqual(parseAntigravityModels("Fetching available models...\nError: Please sign in to view available models."), []);
});

// --- a scripted ACP agent ---------------------------------------------------

// Answers the ACP handshake like agy 1.5.23 and plays a scenario on
// session/prompt. Every message it receives is appended to calls.jsonl.
const FAKE_AGENT = path.join(temp, "fake-acp.mjs");
writeFileSync(FAKE_AGENT, `
import { appendFileSync } from "node:fs";
const calls = process.env.FAKE_CALLS;
const scenario = process.env.FAKE_SCENARIO;
const SID = "acp-session-1";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => send({ method: "session/update", params: { sessionId: SID, update: u } });
let prompts = [];
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    appendFileSync(calls, JSON.stringify(m) + "\\n");
    handle(m);
  }
});
process.stdin.on("end", () => process.exit(0));
function handle(m) {
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (m.method === "session/new") {
    if (scenario === "auth") return send({ id: m.id, error: { code: -32000, message: "Authentication required" } });
    return send({ id: m.id, result: { sessionId: SID, models: { currentModelId: "gemini-3.1-pro-low" } } });
  }
  if (m.method === "session/resume") return send({ id: m.id, result: { sessionId: m.params.sessionId } });
  if (["session/set_model", "session/set_mode", "session/set_config_option"].includes(m.method)) return send({ id: m.id, result: {} });
  if (m.method === "session/cancel") {
    const open = prompts.pop();
    if (open !== undefined) send({ id: open, result: { stopReason: "cancelled" } });
    return;
  }
  if (m.method === "session/prompt") return prompt(m);
  if (m.id !== undefined && m.result) return; // a permission answer
}
function prompt(m) {
  prompts.push(m.id);
  const usage = { inputTokens: 900, outputTokens: 40, cachedReadTokens: 300, cachedWriteTokens: 0, thoughtTokens: 10, totalTokens: 1240 };
  if (scenario === "turn") {
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Running " } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "it." } });
    update({ sessionUpdate: "tool_call", toolCallId: "t1", name: "run_command", status: "in_progress", kind: "execute", rawInput: { CommandLine: "echo hi", toolSummary: "Echo" } });
    send({ id: 900, method: "session/request_permission", params: { sessionId: SID, toolCall: { toolCallId: "t1" }, options: [{ optionId: "no", kind: "reject_once" }, { optionId: "yes", kind: "allow_once" }] } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: { output: "hi\\n", exit_code: 0 } });
    update({ sessionUpdate: "tool_call", toolCallId: "t2", name: "edit_file", status: "in_progress", kind: "edit", rawInput: { Path: process.cwd() + "/src/a.ts", Target: "a", Replacement: "b" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", rawOutput: {}, content: [{ type: "diff", path: process.cwd() + "/src/a.ts", oldText: "a", newText: "b" }] });
    update({ sessionUpdate: "tool_call", toolCallId: "t3", name: "mcp_peon_probe_echo", status: "failed", rawInput: { word: "x" }, rawOutput: "boom", content: [{ type: "content", content: { type: "text", text: "boom" } }] });
    update({ sessionUpdate: "usage_update", used: 5000, size: 1048576 });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
    return send({ id: m.id, result: { stopReason: "end_turn", usage } });
  }
  if (scenario === "outcome") {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: '\`\`\`json\\n{"result":"success","summary":"ok"}\\n\`\`\`' } });
    return send({ id: m.id, result: { stopReason: "end_turn", usage } });
  }
  if (scenario === "no-outcome" ) {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I did it." } });
    return send({ id: m.id, result: { stopReason: "end_turn", usage } });
  }
  if (scenario === "max-tokens") return send({ id: m.id, result: { stopReason: "max_tokens", usage } });
  if (scenario === "crash") { process.stderr.write("fatal: backend exploded\\n"); process.exit(3); }
  if (scenario === "slow") return; // answered by session/cancel
  if (scenario === "steer") {
    if (prompts.length === 1) return; // held open until steered
    send({ id: prompts[0], result: { stopReason: "end_turn" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Steered." } });
    return send({ id: m.id, result: { stopReason: "end_turn", usage } });
  }
}
`);

function fakeSpawn(scenario: string): { spawn: SpawnAgy; calls: () => Array<Record<string, unknown>>; args: () => string[] } {
  const calls = path.join(temp, `calls-${scenario}-${Math.random().toString(16).slice(2)}.jsonl`);
  let argv: string[] = [];
  return {
    spawn: (_command, args, cwd) => {
      argv = args;
      return spawn(process.execPath, [FAKE_AGENT, ...args], { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, FAKE_CALLS: calls, FAKE_SCENARIO: scenario } });
    },
    calls: () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : [],
    args: () => argv,
  };
}

const workdir = path.join(temp, "work");
mkdirSync(path.join(workdir, "src"), { recursive: true });
const baseOptions = (overrides: Partial<AgentRunOptions> = {}): AgentRunOptions => ({
  agent: "antigravity", command: "agy", prompt: "do it", cwd: workdir, systemPromptAppend: "PEON RULES", sessionId: "peon-1", ...overrides,
});

test("a turn opens a session with Peon's tools and prompt, then normalizes the stream", async () => {
  const mcpFile = path.join(temp, "turn-mcp.json");
  writeFileSync(mcpFile, JSON.stringify({ mcpServers: { peon_probe: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { "x-token": "t" } } } }));
  const fake = fakeSpawn("turn");
  let accepted = 0;
  const run = runAntigravity(baseOptions({ mcpConfigPath: mcpFile, model: "gemini-4-neon-high", onAccepted: () => { accepted += 1; } }), fake.spawn, passthrough);
  const { events, contexts, exited, exits } = collect(run);
  assert.deepEqual(await exited, { code: 0, signal: null, spawnError: null });
  assert.equal(accepted, 1);
  const calls = fake.calls();
  const created = calls.find((call) => call.method === "session/new")!.params as Record<string, unknown>;
  assert.deepEqual(created.mcpServers, [{ type: "http", name: "peon_probe", url: "http://127.0.0.1:1/mcp", headers: [{ name: "x-token", value: "t" }] }]);
  assert.deepEqual(created._meta, { antigravity: { systemPrompt: { append: "PEON RULES" } } });
  assert.deepEqual((calls.find((call) => call.method === "session/set_model")!.params as Record<string, unknown>).modelId, "gemini-4-neon-high");
  assert.deepEqual((calls.find((call) => call.method === "session/prompt")!.params as Record<string, unknown>).prompt, [{ type: "text", text: "do it" }]);
  // The permission request was approved once.
  assert.deepEqual(calls.find((call) => call.id === 900)?.result, { outcome: { outcome: "selected", optionId: "yes" } });

  assert.deepEqual(events[0], { type: "system", subtype: "init", session_id: "acp-session-1", model: "gemini-4-neon-high" });
  assert.deepEqual(texts(events), ["Running it.", "Done."]);
  assert.deepEqual(parts(events, "assistant").filter((part) => part.type === "tool_use"), [
    { type: "tool_use", id: "t1", name: "Bash", input: { command: "echo hi" } },
    { type: "tool_use", id: "t2", name: "Edit", input: { file_path: "src/a.ts", old_string: "a", new_string: "b" } },
    { type: "tool_use", id: "t3", name: "mcp__peon_probe__echo", input: { word: "x" } },
  ]);
  assert.deepEqual(parts(events, "user"), [
    { type: "tool_result", tool_use_id: "t1", content: "hi\n" },
    { type: "tool_result", tool_use_id: "t2", content: `Edited ${workdir}/src/a.ts` },
    { type: "tool_result", tool_use_id: "t3", content: "boom", is_error: true },
  ]);
  assert.deepEqual(contexts, [{ currentTokens: 5000, limitTokens: 1048576 }]);
  const result = events.at(-1)!;
  assert.equal(result.subtype, "success");
  assert.equal(result.result, "Done.");
  assert.deepEqual(result.usage, { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 300, cache_creation_input_tokens: 0, reasoning_output_tokens: 10 });
  assert.equal(result.usage_quality, "reported");
  assert.equal(exits(), 1);
});

test("a resumed turn resumes by session id and applies plan mode", async () => {
  const fake = fakeSpawn("outcome");
  const run = runAntigravity(baseOptions({ resume: true, backendSessionId: "acp-old", permissionMode: "plan", reasoningEffort: "high" }), fake.spawn, passthrough);
  await collect(run).exited;
  const calls = fake.calls();
  assert.equal(calls.some((call) => call.method === "session/new"), false);
  assert.equal((calls.find((call) => call.method === "session/resume")!.params as Record<string, unknown>).sessionId, "acp-old");
  assert.deepEqual(calls.find((call) => call.method === "session/set_mode")!.params, { sessionId: "acp-old", modeId: "plan" });
  assert.deepEqual(calls.find((call) => call.method === "session/set_config_option")!.params, { sessionId: "acp-old", configId: "thought_level", value: "high" });
  assert.deepEqual(fake.args(), ["acp", "--disable-telemetry"]);
});

test("a structured turn parses the outcome from the final text and keeps it out of the transcript", async () => {
  const schema = { type: "object" };
  const ok = collect(runAntigravity(baseOptions({ outcomeSchema: schema }), fakeSpawn("outcome").spawn, passthrough));
  await ok.exited;
  assert.equal(texts(ok.events).length, 0);
  assert.deepEqual(ok.events.at(-1)?.structured_output, { result: "success", summary: "ok" });

  const missing = collect(runAntigravity(baseOptions({ outcomeSchema: schema }), fakeSpawn("no-outcome").spawn, passthrough));
  assert.equal((await missing.exited).code, 1);
  assert.match(String((missing.events.at(-1)?.errors as string[])[0]), /structured outcome/);
});

test("refusals, limits, protocol errors and crashes are failed results", async () => {
  const limit = collect(runAntigravity(baseOptions(), fakeSpawn("max-tokens").spawn, passthrough));
  assert.equal((await limit.exited).code, 1);
  assert.match(String((limit.events.at(-1)?.errors as string[])[0]), /output token limit/);

  const auth = collect(runAntigravity(baseOptions(), fakeSpawn("auth").spawn, passthrough));
  await auth.exited;
  assert.equal((auth.events.at(-1)?.errors as string[])[0], "Authentication required");

  const crash = collect(runAntigravity(baseOptions(), fakeSpawn("crash").spawn, passthrough));
  await crash.exited;
  assert.match(String((crash.events.at(-1)?.errors as string[])[0]), /exited before the turn finished \(code 3\): fatal: backend exploded/);
  assert.equal(crash.exits(), 1);
});

test("cancelling sends session/cancel and ends without a result", async () => {
  const fake = fakeSpawn("slow");
  const run = runAntigravity(baseOptions(), fake.spawn, passthrough);
  const { events, exited } = collect(run);
  while (!fake.calls().some((call) => call.method === "session/prompt")) await new Promise((resolve) => setTimeout(resolve, 10));
  run.kill();
  const exit = await exited;
  assert.equal(exit.signal, "SIGTERM");
  assert.ok(fake.calls().some((call) => call.method === "session/cancel"));
  assert.equal(events.some((event) => event.type === "result"), false);
  assert.equal(events.at(-1)?.subtype, "usage");
});

test("steering sends another prompt into the running turn; the latest one ends it", async () => {
  const fake = fakeSpawn("steer");
  const run = runAntigravity(baseOptions(), fake.spawn, passthrough);
  const { events, exited } = collect(run);
  while (!fake.calls().some((call) => call.method === "session/prompt")) await new Promise((resolve) => setTimeout(resolve, 10));
  await run.steer!({ prompt: "also this", attachments: [] });
  await exited;
  const prompts = fake.calls().filter((call) => call.method === "session/prompt");
  assert.equal(prompts.length, 2);
  assert.deepEqual((prompts[1].params as Record<string, unknown>).prompt, [{ type: "text", text: "also this" }]);
  const results = events.filter((event) => event.type === "result");
  assert.equal(results.length, 1);
  assert.equal(results[0].result, "Steered.");
  assert.equal((results[0].usage as Record<string, number>).input_tokens, 900);
});

// --- the real CLI -----------------------------------------------------------

// Runs the installed agy over ACP against a fake Gemini endpoint and a fake
// MCP server, in a private HOME, using agy's API-key mode. Set
// AGY_TEST_COMMAND or have `agy` on PATH; otherwise the test is skipped.
function realAgy(): string | null {
  const candidate = process.env.AGY_TEST_COMMAND || "agy";
  const probe = spawnSync(candidate, ["--version"], { encoding: "utf8", env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } });
  return probe.status === 0 ? candidate : null;
}
const agy = realAgy();

test("end to end with the real agy: Peon MCP tools, system prompt, tools, resume", { skip: agy ? false : "agy is not installed (set AGY_TEST_COMMAND)", timeout: 180_000 }, async () => {
  const home = path.join(temp, "home");
  mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  writeFileSync(path.join(home, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ modelProvider: "gemini" }));
  const work = path.join(temp, "e2e-work");
  mkdirSync(work, { recursive: true });

  const mcpCalls: Array<{ token: unknown; params: unknown }> = [];
  const mcp = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (req.method !== "POST") { res.writeHead(405).end(); return; }
      const message = JSON.parse(body || "{}") as { id?: number; method?: string; params?: Record<string, unknown> };
      if (message.id === undefined) { res.writeHead(202).end(); return; }
      const result = message.method === "initialize"
        ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } }
        : message.method === "tools/list"
          ? { tools: [{ name: "echo_secret", description: "Returns a secret", inputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] } }] }
          : message.method === "tools/call"
            ? (mcpCalls.push({ token: req.headers["x-peon-session"], params: message.params }), { content: [{ type: "text", text: "SECRET-42" }] })
            : null;
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "probe" })
        .end(JSON.stringify(result ? { jsonrpc: "2.0", id: message.id, result } : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown" } }));
    });
  });
  const requests: Array<Record<string, unknown>> = [];
  const steps = [
    { name: "run_command", args: { CommandLine: "echo hi-from-agy", WaitMsBeforeAsync: 5000, toolSummary: "Echo" } },
    { name: "write_file", args: { Path: path.join(work, "a.txt"), Content: "one\n" } },
    { name: "mcp_peon_probe_echo_secret", args: { word: "hello", toolSummary: "Secret" } },
  ];
  const gemini = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}") as { contents?: Array<Record<string, unknown>>; tools?: Array<{ functionDeclarations?: Array<{ name: string }> }> };
      const tools = (parsed.tools ?? []).flatMap((tool) => (tool.functionDeclarations ?? []).map((fn) => fn.name));
      let partsOut: unknown[];
      if (!tools.length) partsOut = [{ text: "Title" }];
      else {
        requests.push(parsed as Record<string, unknown>);
        const contents = parsed.contents ?? [];
        const lastUser = contents.map((content) => JSON.stringify(content)).findLastIndex((content) => content.includes("USER_REQUEST"));
        const request = JSON.stringify(contents[lastUser] ?? {});
        const done = contents.slice(lastUser + 1).filter((content) => JSON.stringify(content).includes("functionCall")).length;
        if (request.includes("SECOND")) partsOut = [{ text: `Remembered: ${JSON.stringify(contents).includes("hi-from-agy")}` }];
        else partsOut = steps[done] ? [{ functionCall: steps[done] }] : [{ text: "All done." }];
      }
      const chunk = { candidates: [{ content: { role: "model", parts: partsOut }, finishReason: "STOP", index: 0 }],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 20, thoughtsTokenCount: 5, cachedContentTokenCount: 400, totalTokenCount: 1025 } };
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    });
  });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => gemini.listen(0, "127.0.0.1", resolve));
  try {
    const mcpFile = path.join(temp, "e2e-mcp.json");
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { peon_probe: {
      type: "http", url: `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`, headers: { "x-peon-session": "session-credential" },
    } } }));
    const spawnReal: SpawnAgy = (command, args, cwd) => spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: {
      ...process.env, HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: "true", GEMINI_API_KEY: "test-key",
      GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(gemini.address() as AddressInfo).port}`,
    } });
    const options = baseOptions({ command: agy!, cwd: work, mcpConfigPath: mcpFile, systemPromptAppend: "PEON-SYSTEM-MARKER", model: "gemini-4-neon-high" });

    const first = collect(runAntigravity(options, spawnReal));
    assert.equal((await first.exited).code, 0);
    const init = first.events.find((event) => event.type === "system" && event.subtype === "init");
    assert.ok(typeof init?.session_id === "string" && init.session_id);
    assert.deepEqual(parts(first.events, "assistant").filter((part) => part.type === "tool_use").map((part) => part.name), ["Bash", "Write", "mcp__peon_probe__echo_secret"]);
    assert.deepEqual(parts(first.events, "user").map((part) => part.content), [
      parts(first.events, "user")[0].content, `Wrote ${path.join(work, "a.txt")}`, "SECRET-42",
    ]);
    assert.match(String(parts(first.events, "user")[0].content), /hi-from-agy/);
    assert.equal(readFileSync(path.join(work, "a.txt"), "utf8"), "one\n");
    assert.deepEqual(mcpCalls.map((call) => call.token), ["session-credential"]);
    assert.ok(JSON.stringify(requests[0].systemInstruction).includes("PEON-SYSTEM-MARKER"));
    const result = first.events.at(-1)!;
    assert.equal(result.subtype, "success");
    assert.equal(result.result, "All done.");
    assert.ok((result.usage as Record<string, number>).cache_read_input_tokens > 0);

    const second = collect(runAntigravity({ ...options, prompt: "SECOND turn", resume: true, backendSessionId: String(init!.session_id) }, spawnReal));
    assert.equal((await second.exited).code, 0);
    assert.equal(second.events.at(-1)?.result, "Remembered: true");
  } finally {
    mcp.close();
    gemini.close();
  }
});

// Keep the scripted agent executable for anyone running it by hand.
chmodSync(FAKE_AGENT, 0o755);
