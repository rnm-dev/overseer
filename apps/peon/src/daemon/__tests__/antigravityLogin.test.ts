import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

// Every real `agy` this file starts runs in a private HOME with file token
// storage, so no test can read or clear the developer's real Google login
// (on macOS the keychain is not scoped by HOME).
const temp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "peon-agy-login-")));
mkdirSync(path.join(temp, "home"), { recursive: true });
process.env.HOME = path.join(temp, "home");
process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "true";
process.env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
delete process.env.GEMINI_API_KEY;

const { AntigravityLoginService, antigravityAuthorizationUrl, antigravityLoginCode } = await import("../agents/antigravityLogin.js");
const { antigravityLogout, antigravityQuotaFromOutput, getAntigravityQuota, parseAntigravityUsage } = await import("../agents/antigravity.js");
const { createAntigravityLoginRouter } = await import("../agents/antigravityLoginRoutes.js");
const { startTerminal } = await import("../agents/terminalHarness.js");
const { getAgentDriver } = await import("../agents/index.js");
type TerminalOptions = import("../agents/terminalHarness.js").TerminalOptions;
type TerminalFactory = import("../agents/terminalHarness.js").TerminalFactory;
test.after(() => rmSync(temp, { recursive: true, force: true }));

const GOOGLE_URL = "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=private-client.apps.googleusercontent.com"
  + "&code_challenge=private-challenge&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback"
  + "&response_type=code&state=private-state";
const PROMPT = `Open this link in a browser to log in with Google:\n\n  ${GOOGLE_URL}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;

function fakeTerminal() {
  const runs: Array<{ options: TerminalOptions; input: string[]; stopped: number }> = [];
  const terminal: TerminalFactory = (options) => {
    const run = { options, input: [] as string[], stopped: 0 };
    runs.push(run);
    return { write: (value) => { run.input.push(value); }, stop: async () => { run.stopped++; } };
  };
  return { runs, terminal };
}

test("the driver advertises a link-and-code login, logout and an account quota", () => {
  const driver = getAgentDriver("antigravity")!;
  assert.equal(driver.visible, true);
  assert.equal(driver.capabilities.login, true);
  assert.equal(driver.capabilities.logout, true);
  assert.equal(driver.capabilities.loginKind, "attempt");
  assert.equal(driver.capabilities.quota, true);
  assert.ok(driver.services.loginRouter && driver.services.quota);
});

test("only a Google OAuth URL with PKCE and state is offered, and codes or callback URLs are accepted", () => {
  assert.equal(antigravityAuthorizationUrl(PROMPT), GOOGLE_URL);
  assert.equal(antigravityAuthorizationUrl("https://evil.example/o/oauth2/auth?state=a&code_challenge=b&client_id=c"), null);
  assert.equal(antigravityAuthorizationUrl("https://accounts.google.com/o/oauth2/auth?client_id=c"), null);
  assert.equal(antigravityLoginCode(" 4/0AeanS-private_code "), "4/0AeanS-private_code");
  assert.equal(antigravityLoginCode("https://antigravity.google/oauth-callback?state=s&code=4%2F0Aean-code"), "4/0Aean-code");
  assert.equal(antigravityLoginCode("a\ncommand"), null);
  assert.equal(antigravityLoginCode("http://antigravity.google/oauth-callback?code=x"), null);
  assert.equal(antigravityLoginCode(42), null);
});

test("an attempt runs agy acp --login, takes the code and verifies the sign-in", async () => {
  const { terminal, runs } = fakeTerminal();
  let verified = 0;
  let succeeded = 0;
  const service = new AntigravityLoginService({
    command: () => "custom-agy", terminal,
    verify: async () => { verified++; }, logout: async () => {},
    onSuccess: () => { succeeded++; },
  });
  try {
    const attempt = service.start("owner");
    assert.equal(service.start("owner").id, attempt.id);
    assert.throws(() => service.start("other"), /already in progress/);
    assert.equal(runs[0].options.command, "custom-agy");
    assert.deepEqual(runs[0].options.args, ["acp", "--login"]);
    assert.equal(runs[0].options.env?.BROWSER, "/usr/bin/false");
    for (let i = 0; i < PROMPT.length; i += 9) runs[0].options.onData(PROMPT.slice(i, i + 9));
    const waiting = service.get("owner", attempt.id);
    assert.equal(waiting.status, "awaiting_code");
    assert.equal(waiting.authorizationUrl, GOOGLE_URL);
    assert.throws(() => service.submitCode("owner", attempt.id, "bad\ncode"), /single authorization code/);
    const submitted = service.submitCode("owner", attempt.id, "https://antigravity.google/oauth-callback?code=4%2Fprivate&state=s");
    assert.equal(submitted.status, "verifying");
    assert.equal(submitted.authorizationUrl, null);
    assert.deepEqual(runs[0].input, ["4/private\n"]);
    runs[0].options.onExit(0);
    await delay(0);
    const done = service.get("owner", attempt.id);
    assert.equal(done.status, "succeeded");
    assert.equal(verified, 1);
    assert.equal(succeeded, 1);
    assert.equal(runs[0].stopped, 1);
    assert.doesNotMatch(JSON.stringify(done), /private/);
  } finally { await service.shutdown(); }
});

test("a rejected code, a failed verification, cancellation and expiry all end the attempt", async () => {
  const rejected = fakeTerminal();
  const service = new AntigravityLoginService({ command: () => "agy", terminal: rejected.terminal, verify: async () => {}, logout: async () => {} });
  try {
    const a = service.start("owner");
    rejected.runs[0].options.onData(PROMPT);
    service.submitCode("owner", a.id, "4/code");
    rejected.runs[0].options.onData("couldn't log in: token exchange failed: oauth2: \"invalid_grant\" \"Malformed auth code.\"\n");
    rejected.runs[0].options.onExit(1);
    assert.equal(service.get("owner", a.id).status, "failed");
    assert.match(String(service.get("owner", a.id).error), /Google rejected/);
  } finally { await service.shutdown(); }

  const unverified = fakeTerminal();
  const failing = new AntigravityLoginService({ command: () => "agy", terminal: unverified.terminal, verify: async () => { throw new Error("Please sign in"); }, logout: async () => {} });
  try {
    const a = failing.start("owner");
    unverified.runs[0].options.onExit(0);
    await delay(0);
    assert.equal(failing.get("owner", a.id).status, "failed");
    assert.match(String(failing.get("owner", a.id).error), /did not confirm/);
  } finally { await failing.shutdown(); }

  const cancelled = fakeTerminal();
  const cancelling = new AntigravityLoginService({ command: () => "agy", terminal: cancelled.terminal, verify: async () => {}, logout: async () => {}, ttlMs: 30 });
  try {
    const a = cancelling.start("owner");
    assert.equal(cancelling.cancel("owner", a.id).status, "cancelled");
    assert.equal(cancelled.runs[0].stopped, 1);
    await delay(5);
    const b = cancelling.start("owner");
    await delay(60);
    assert.equal(cancelling.get("owner", b.id).status, "expired");
  } finally { await cancelling.shutdown(); }
});

test("logout is refused while a login is pending and reports CLI failures", async () => {
  const { terminal } = fakeTerminal();
  let loggedOut = 0;
  let fail = false;
  const service = new AntigravityLoginService({
    command: () => "agy", terminal, verify: async () => {},
    logout: async () => { if (fail) throw new Error("boom"); loggedOut++; },
  });
  try {
    const a = service.start("owner");
    await assert.rejects(service.logout(), /current authentication operation/);
    service.cancel("owner", a.id);
    await delay(0);
    await service.logout();
    assert.equal(loggedOut, 1);
    fail = true;
    await assert.rejects(service.logout(), /Could not sign out/);
  } finally { await service.shutdown(); }
});

test("the login router speaks the Claude-shaped attempt API", async () => {
  const express = (await import("express")).default;
  const { terminal, runs } = fakeTerminal();
  const service = new AntigravityLoginService({ command: () => "agy", terminal, verify: async () => {}, logout: async () => {} });
  const app = express();
  app.use(express.json());
  app.use("/driver/antigravity", createAntigravityLoginRouter(() => service, (req) => req.get("x-actor") ?? null));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/driver/antigravity`;
  const call = (pathname: string, init: RequestInit = {}) => fetch(`${base}${pathname}`, {
    ...init, headers: { "content-type": "application/json", "x-actor": "owner", ...init.headers as Record<string, string> },
  });
  try {
    assert.equal((await fetch(`${base}/login`)).status, 403);
    const started = await call("/login", { method: "POST", body: "{}" });
    assert.equal(started.status, 202);
    const attempt = await started.json() as { id: string };
    runs[0].options.onData(PROMPT);
    assert.equal(((await (await call("/login")).json()) as { attempt: { status: string } }).attempt.status, "awaiting_code");
    const code = await call(`/login/${attempt.id}/code`, { method: "POST", body: JSON.stringify({ code: "4/code" }) });
    assert.equal(((await code.json()) as { status: string }).status, "verifying");
    assert.equal((await call(`/login/${attempt.id}/code`, { method: "POST", body: JSON.stringify({ code: "x", extra: 1 }) })).status, 400);
    assert.equal((await call("/login/nope")).status, 404);
    assert.equal((await call("/logout", { method: "POST", body: "{}" })).status, 409);
  } finally {
    server.close();
    await service.shutdown();
  }
});

test("usage output becomes an account status the clients can act on", () => {
  const signedOut = antigravityQuotaFromOutput("antigravity", "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.");
  assert.equal(signedOut.status, "error");
  assert.match(String(signedOut.error), /please sign in/i);
  assert.equal(antigravityQuotaFromOutput("antigravity", "error: usage is not available with a Gemini API key; see …").status, "ok");
  const usage = antigravityQuotaFromOutput("antigravity", JSON.stringify({
    account: { email: "dev@example.com" },
    quota_buckets: [
      { window_id: "daily", display_name: "Daily requests", remaining_fraction: 0.25, reset_time: "2026-12-04T00:00:00Z" },
      { model: "gemini-4-neon", remainingFraction: 1, resetTime: 1_800_000_000 },
    ],
  }));
  assert.equal(usage.status, "ok");
  assert.equal(usage.accountEmail, "dev@example.com");
  assert.deepEqual(usage.windows, [
    { id: "daily", label: "Daily requests", usedPercent: 75, resetsAt: Date.parse("2026-12-04T00:00:00Z") },
    { id: "quota_buckets.1", label: "gemini-4-neon", usedPercent: 0, resetsAt: 1_800_000_000_000 },
  ]);
  assert.deepEqual(parseAntigravityUsage({ tier: "free" }), { windows: [] });
  assert.equal(antigravityQuotaFromOutput("antigravity", "garbage", "agy usage failed").status, "error");
});

// --- the real CLI, signed out, in the private HOME --------------------------

function realAgy(): string | null {
  const candidate = process.env.AGY_TEST_COMMAND || "agy";
  return spawnSync(candidate, ["--version"], { encoding: "utf8" }).status === 0 ? candidate : null;
}
const agy = realAgy();
const skip = agy ? false : "agy is not installed (set AGY_TEST_COMMAND)";

test("real agy: the login reaches Google's code prompt and reports a rejected code", { skip, timeout: 60_000 }, async () => {
  let verified = 0;
  const service = new AntigravityLoginService({ command: () => agy!, terminal: startTerminal, verify: async () => { verified++; }, logout: async () => {} });
  try {
    const attempt = service.start("owner");
    let view = service.get("owner", attempt.id);
    for (let i = 0; i < 200 && view.status === "starting"; i++) { await delay(100); view = service.get("owner", attempt.id); }
    assert.equal(view.status, "awaiting_code");
    const url = new URL(view.authorizationUrl!);
    assert.equal(url.hostname, "accounts.google.com");
    assert.equal(url.searchParams.get("redirect_uri"), "https://antigravity.google/oauth-callback");
    view = service.submitCode("owner", attempt.id, "4/not-a-real-code");
    for (let i = 0; i < 200 && view.status === "verifying"; i++) { await delay(100); view = service.get("owner", attempt.id); }
    assert.equal(view.status, "failed");
    assert.match(String(view.error), /Google rejected/);
    assert.equal(verified, 0);
  } finally { await service.shutdown(); }
});

test("real agy: ACP logout succeeds and a signed-out usage probe asks for sign-in", { skip, timeout: 60_000 }, async () => {
  await antigravityLogout(agy!, (command, args, cwd) => spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] }));
  const quota = await getAntigravityQuota(agy!);
  assert.equal(quota.status, "error");
  assert.match(String(quota.error), /please sign in/i);
});
