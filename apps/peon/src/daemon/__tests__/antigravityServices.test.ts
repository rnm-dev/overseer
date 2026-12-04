import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AgentCliUpdateRuntime } from "../agents/cliUpdater.js";

const {
  antigravityMcpServers, antigravitySkills, parseAntigravityPlugins, antigravityPlatform, antigravityLatestVersion, createAntigravityCliUpdater,
} = await import("../agents/antigravityServices.js");
const { forkAntigravitySession } = await import("../agents/antigravity.js");

const temp = mkdtempSync(path.join(os.tmpdir(), "peon-agy-services-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

test("global MCP servers and skills are read from ~/.gemini", () => {
  const home = path.join(temp, "home");
  mkdirSync(path.join(home, ".gemini", "config", "skills", "deploy"), { recursive: true });
  mkdirSync(path.join(home, ".gemini", "skills", "deploy"), { recursive: true });
  mkdirSync(path.join(home, ".gemini", "skills", "lint"), { recursive: true });
  mkdirSync(path.join(home, ".gemini", "skills", "empty"), { recursive: true });
  writeFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: {
    files: { command: "npx", args: [] }, remote: { serverUrl: "https://example.test/mcp", disabled: true },
  } }));
  writeFileSync(path.join(home, ".gemini", "config", "skills", "deploy", "SKILL.md"), "---\nname: \"Deploy it\"\n---\nbody");
  writeFileSync(path.join(home, ".gemini", "skills", "deploy", "SKILL.md"), "shadowed");
  writeFileSync(path.join(home, ".gemini", "skills", "lint", "SKILL.md"), "no frontmatter");

  assert.deepEqual(antigravityMcpServers(home), [
    { id: "files", name: "files", enabled: true, source: "global", transport: "stdio" },
    { id: "remote", name: "remote", enabled: false, source: "global", transport: "http" },
  ]);
  assert.deepEqual(antigravitySkills(home), [
    { id: "deploy", name: "Deploy it", enabled: true, source: "global" },
    { id: "lint", name: "lint", enabled: true, source: "gemini" },
  ]);
  assert.deepEqual(antigravityMcpServers(path.join(temp, "nobody")), []);
  assert.deepEqual(antigravitySkills(path.join(temp, "nobody")), []);
});

test("plugin listings are read leniently", () => {
  assert.deepEqual(parseAntigravityPlugins("[]"), []);
  assert.deepEqual(parseAntigravityPlugins("No plugins installed."), []);
  assert.deepEqual(parseAntigravityPlugins("warning\n{\"plugins\":[{\"name\":\"a\",\"version\":\"1.0.0\",\"disabled\":true},{\"x\":1}]}"), [
    { id: "a", name: "a", enabled: false, version: "1.0.0" },
  ]);
});

test("release platform names follow agy's manifests", () => {
  assert.equal(antigravityPlatform("darwin", "arm64"), "darwin_arm64");
  assert.equal(antigravityPlatform("win32", "x64"), "windows_amd64");
  assert.match(antigravityPlatform("linux", "x64") ?? "", /^linux_amd64(_musl)?$/);
  assert.equal(antigravityPlatform("linux", "ia32"), null);
  assert.equal(antigravityPlatform("freebsd", "x64"), null);
});

test("the latest version comes from the release manifest", async () => {
  const urls: string[] = [];
  const ok = (async (url: string) => { urls.push(url); return new Response(JSON.stringify({ version: "1.2.3" })); }) as typeof fetch;
  assert.equal(await antigravityLatestVersion(ok), "1.2.3");
  assert.match(urls[0]!, /\/manifests\/[a-z]+_[a-z0-9_]+\.json$/);
  await assert.rejects(antigravityLatestVersion((async () => new Response("", { status: 503 })) as typeof fetch), /HTTP 503/);
  await assert.rejects(antigravityLatestVersion((async () => new Response("{}")) as typeof fetch), /no version/);
});

function runtime(realExecutable: string, version: string, calls: string[][] = []): AgentCliUpdateRuntime {
  return {
    resolve: async () => ({ executable: realExecutable, realExecutable }),
    magic: async () => "cffaedfe",
    run: async (_command, args) => { calls.push(args); return args[0] === "--version" ? version : ""; },
  };
}

test("the updater runs agy update only for an install agy owns", async () => {
  const updater = createAntigravityCliUpdater(async () => "9.9.9");
  const calls: string[][] = [];
  const native = await updater.inspect("agy", runtime("/Users/x/.local/bin/agy", "1.0.0\n", calls));
  assert.equal(native.installationKind, "native");
  assert.equal(native.updateSupported, true);
  await updater.apply(native, runtime("/Users/x/.local/bin/agy", "1.0.0", calls));
  assert.deepEqual(calls, [["--version"], ["update"]]);
  assert.equal(await updater.latestVersion(native), "9.9.9");

  const brew = await updater.inspect("agy", runtime("/opt/homebrew/Caskroom/antigravity/1.0/agy", "1.0.0"));
  assert.equal(brew.updateSupported, false);
  assert.match(brew.reason ?? "", /Homebrew/);
  await assert.rejects(updater.apply(brew, runtime("/x", "")), /Homebrew/);

  const impostor = await updater.inspect("agy", runtime("/Users/x/.local/bin/gemini", "1.0.0"));
  assert.equal(impostor.updateSupported, false);
  const noVersion = await updater.inspect("agy", runtime("/usr/local/bin/agy", "usage: agy"));
  assert.equal(noVersion.updateSupported, false);
});

function fakeFork(reply: (method: string, params: Record<string, unknown>) => unknown): ChildProcessWithoutNullStreams {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), kill: () => { child.emit("exit", null, "SIGTERM"); return true; } });
  let buffer = "";
  stdin.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    for (let index = buffer.indexOf("\n"); index !== -1; index = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, index)) as { id: number; method: string; params: Record<string, unknown> };
      buffer = buffer.slice(index + 1);
      stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: reply(message.method, message.params) })}\n`);
    }
  });
  stdin.on("finish", () => setImmediate(() => child.emit("exit", 0, null)));
  return child;
}

test("forking asks agy for a new ACP session", async () => {
  const seen: Array<[string, Record<string, unknown>]> = [];
  const forked = await forkAntigravitySession({ command: "agy", backendSessionId: "s1", cwd: temp },
    () => fakeFork((method, params) => { seen.push([method, params]); return method === "session/fork" ? { sessionId: "s2" } : {}; }));
  assert.deepEqual(forked, { backendSessionId: "s2" });
  assert.deepEqual(seen.map(([method]) => method), ["initialize", "session/fork"]);
  assert.equal(seen[1]![1].sessionId, "s1");
  await assert.rejects(forkAntigravitySession({ command: "agy", backendSessionId: "s1", cwd: temp },
    () => fakeFork((method) => method === "session/fork" ? { sessionId: "s1" } : {})), /no new session id/);
});

test("a missing agy fails the fork instead of hanging", async () => {
  await assert.rejects(forkAntigravitySession({ command: path.join(temp, "missing-agy"), backendSessionId: "s1", cwd: temp },
    (command, args, cwd) => spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] }), 5_000));
});
