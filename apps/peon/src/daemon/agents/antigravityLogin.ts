import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { startTerminal, type TerminalFactory, type TerminalProcess } from "./terminalHarness.js";

// Google sign-in for the Antigravity CLI. `agy acp --login` prints a Google
// OAuth URL, reads the authorization code (or the callback URL) from stdin,
// stores the token where agy keeps it, and exits. It needs no terminal, so it
// runs over pipes under the shared supervisor. The attempt shape is Claude's
// (link + pasted code), which the clients already render.

export interface AntigravityLoginAttempt {
  id: string;
  status: "starting" | "awaiting_code" | "verifying" | "succeeded" | "failed" | "cancelled" | "expired";
  authorizationUrl: string | null;
  expiresAt: number;
  pollAfterMs: number;
  error: string | null;
}

export class AntigravityLoginError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}

interface Attempt {
  owner: string;
  view: AntigravityLoginAttempt;
  process?: TerminalProcess;
  output: string;
  ttl?: ReturnType<typeof setTimeout>;
  verifyTimer?: ReturnType<typeof setTimeout>;
  retirement?: ReturnType<typeof setTimeout>;
  cleanup?: Promise<void>;
}

const CODE = /^[A-Za-z0-9_.~#%+/=-]{1,4096}$/;

// The operator may paste the code itself or the whole page URL Google sent
// them to; agy accepts both, Peon forwards only a well-formed code.
export function antigravityLoginCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (CODE.test(trimmed) && !trimmed.startsWith("http")) return trimmed;
  try {
    const url = new URL(trimmed);
    const code = url.protocol === "https:" ? url.searchParams.get("code") : null;
    return code && CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

export function antigravityAuthorizationUrl(output: string): string | null {
  let found: string | null = null;
  // Terminal escapes are stripped first, so whitespace ends the URL.
  for (const match of stripVTControlCharacters(output).matchAll(/https:\/\/[^\s<>"']+/g)) {
    try {
      const url = new URL(match[0]);
      if (url.hostname === "accounts.google.com" && url.pathname.startsWith("/o/oauth2/") && !url.username && !url.password
        && url.searchParams.has("state") && url.searchParams.has("code_challenge") && url.searchParams.has("client_id")) {
        found = url.href;
      }
    } catch { /* An incomplete chunk; the next one completes it. */ }
  }
  return found;
}

export class AntigravityLoginService {
  private attempt?: Attempt;
  private logoutOperation?: Promise<void>;

  constructor(private readonly options: {
    command: () => string;
    // Confirms the CLI now has a usable login (Peon lists models with it).
    verify: () => Promise<void>;
    // Signs out through agy's own ACP `logout`.
    logout: () => Promise<void>;
    terminal?: TerminalFactory;
    ttlMs?: number;
    retentionMs?: number;
    verificationTimeoutMs?: number;
    onSuccess?: () => void;
    onLogout?: () => void;
  }) {}

  private pending(a: Attempt) { return ["starting", "awaiting_code", "verifying"].includes(a.view.status); }

  current(owner: string): AntigravityLoginAttempt | null {
    const a = this.attempt;
    return a?.owner === owner ? { ...a.view } : null;
  }

  get(owner: string, id: string): AntigravityLoginAttempt { return { ...this.require(owner, id).view }; }

  private require(owner: string, id: string): Attempt {
    if (!this.attempt || this.attempt.owner !== owner || this.attempt.view.id !== id) {
      throw new AntigravityLoginError(404, "LOGIN_NOT_FOUND", "Login attempt not found or expired");
    }
    return this.attempt;
  }

  start(owner: string): AntigravityLoginAttempt {
    if (this.logoutOperation) throw new AntigravityLoginError(409, "LOGOUT_IN_PROGRESS", "Sign-out is in progress");
    const previous = this.attempt;
    if (previous && this.pending(previous)) {
      if (previous.owner === owner) return { ...previous.view };
      throw new AntigravityLoginError(409, "LOGIN_IN_PROGRESS", "An Antigravity login is already in progress");
    }
    if (previous?.cleanup) throw new AntigravityLoginError(409, "LOGIN_CLEANING_UP", "Previous login is closing; retry shortly");
    if (previous?.retirement) clearTimeout(previous.retirement);
    const ttlMs = this.options.ttlMs ?? 600_000;
    const a: Attempt = { owner, output: "", view: {
      id: randomUUID(), status: "starting", authorizationUrl: null,
      expiresAt: Date.now() + ttlMs, pollAfterMs: 1500, error: null,
    } };
    this.attempt = a;
    a.ttl = setTimeout(() => this.finish(a, "expired"), ttlMs);
    a.ttl.unref();
    try {
      a.process = (this.options.terminal ?? startTerminal)({
        command: this.options.command(),
        args: ["acp", "--login"],
        env: { ...process.env, BROWSER: "/usr/bin/false", NO_COLOR: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        onData: (text) => this.output(a, text),
        onExit: (code) => {
          if (!this.pending(a)) return;
          if (code === 0) { this.verify(a); return; }
          this.finish(a, "failed", /token exchange failed|invalid_grant/i.test(a.output)
            ? "Google rejected the authorization code. Start again and paste the newest code."
            : "Antigravity login exited unsuccessfully. Check the configured agy CLI and try again.");
        },
      });
    } catch { this.finish(a, "failed", "Could not start Antigravity login. Check the configured CLI."); }
    return { ...a.view };
  }

  private output(a: Attempt, chunk: string) {
    if (!this.pending(a)) return;
    a.output = (a.output + chunk).slice(-32_768);
    if (a.view.status !== "starting") return;
    const url = antigravityAuthorizationUrl(a.output);
    if (url) a.view.authorizationUrl = url;
    if (a.view.authorizationUrl && /paste the authorization code/i.test(stripVTControlCharacters(a.output))) a.view.status = "awaiting_code";
  }

  submitCode(owner: string, id: string, value: unknown): AntigravityLoginAttempt {
    const a = this.require(owner, id);
    if (a.view.status !== "awaiting_code") throw new AntigravityLoginError(409, "LOGIN_NOT_WAITING", "Antigravity is not waiting for a code");
    const code = antigravityLoginCode(value);
    if (!code) throw new AntigravityLoginError(400, "INVALID_LOGIN_CODE", "A single authorization code is required");
    a.view.status = "verifying";
    a.view.authorizationUrl = null;
    a.output = "";
    try { a.process!.write(`${code}\n`); }
    catch { this.finish(a, "failed", "Antigravity login closed before receiving the code"); }
    return { ...a.view };
  }

  private verify(a: Attempt) {
    a.view.status = "verifying";
    a.verifyTimer = setTimeout(() => this.finish(a, "failed", "Antigravity authentication verification timed out"),
      this.options.verificationTimeoutMs ?? 45_000);
    a.verifyTimer.unref();
    void this.options.verify().then(() => {
      if (!this.pending(a)) return;
      this.finish(a, "succeeded");
      this.options.onSuccess?.();
    }, () => this.finish(a, "failed", "Antigravity did not confirm the sign-in"));
  }

  cancel(owner: string, id: string) {
    const a = this.require(owner, id);
    if (this.pending(a)) this.finish(a, "cancelled");
    return { ...a.view };
  }

  private finish(a: Attempt, status: AntigravityLoginAttempt["status"], error: string | null = null) {
    if (!this.pending(a)) return;
    clearTimeout(a.ttl); clearTimeout(a.verifyTimer);
    a.view = { ...a.view, status, error, authorizationUrl: null, pollAfterMs: 0 };
    a.output = "";
    a.cleanup = Promise.resolve(a.process?.stop()).then(() => { a.process = undefined; a.cleanup = undefined; });
    a.retirement = setTimeout(() => { if (this.attempt === a) this.attempt = undefined; }, this.options.retentionMs ?? 60_000);
    a.retirement.unref();
  }

  async logout(): Promise<void> {
    if (this.logoutOperation || (this.attempt && (this.pending(this.attempt) || this.attempt.cleanup))) {
      throw new AntigravityLoginError(409, "AUTH_IN_PROGRESS", "Wait for the current authentication operation to finish");
    }
    if (this.attempt) clearTimeout(this.attempt.retirement);
    this.attempt = undefined;
    this.logoutOperation = this.options.logout();
    try {
      await this.logoutOperation;
      this.options.onLogout?.();
    } catch { throw new AntigravityLoginError(502, "LOGOUT_FAILED", "Could not sign out. Check the agy CLI and retry."); }
    finally { this.logoutOperation = undefined; }
  }

  async shutdown() {
    await this.logoutOperation?.catch(() => {});
    const a = this.attempt;
    if (!a) return;
    if (this.pending(a)) this.finish(a, "cancelled");
    clearTimeout(a.retirement);
    await a.cleanup;
    this.attempt = undefined;
  }
}
