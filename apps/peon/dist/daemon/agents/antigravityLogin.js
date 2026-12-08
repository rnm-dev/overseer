import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { startTerminal } from "./terminalHarness.js";
export class AntigravityLoginError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
const CODE = /^[A-Za-z0-9_.~#%+/=-]{1,4096}$/;
// The operator may paste the code itself or the whole page URL Google sent
// them to; agy accepts both, Peon forwards only a well-formed code.
export function antigravityLoginCode(value) {
    if (typeof value !== "string")
        return null;
    const trimmed = value.trim();
    if (CODE.test(trimmed) && !trimmed.startsWith("http"))
        return trimmed;
    try {
        const url = new URL(trimmed);
        const code = url.protocol === "https:" ? url.searchParams.get("code") : null;
        return code && CODE.test(code) ? code : null;
    }
    catch {
        return null;
    }
}
export function antigravityAuthorizationUrl(output) {
    let found = null;
    // Terminal escapes are stripped first, so whitespace ends the URL.
    for (const match of stripVTControlCharacters(output).matchAll(/https:\/\/[^\s<>"']+/g)) {
        try {
            const url = new URL(match[0]);
            if (url.hostname === "accounts.google.com" && url.pathname.startsWith("/o/oauth2/") && !url.username && !url.password
                && url.searchParams.has("state") && url.searchParams.has("code_challenge") && url.searchParams.has("client_id")) {
                found = url.href;
            }
        }
        catch { /* An incomplete chunk; the next one completes it. */ }
    }
    return found;
}
export class AntigravityLoginService {
    options;
    attempt;
    logoutOperation;
    constructor(options) {
        this.options = options;
    }
    pending(a) { return ["starting", "awaiting_code", "verifying"].includes(a.view.status); }
    current(owner) {
        const a = this.attempt;
        return a?.owner === owner ? { ...a.view } : null;
    }
    get(owner, id) { return { ...this.require(owner, id).view }; }
    require(owner, id) {
        if (!this.attempt || this.attempt.owner !== owner || this.attempt.view.id !== id) {
            throw new AntigravityLoginError(404, "LOGIN_NOT_FOUND", "Login attempt not found or expired");
        }
        return this.attempt;
    }
    start(owner) {
        if (this.logoutOperation)
            throw new AntigravityLoginError(409, "LOGOUT_IN_PROGRESS", "Sign-out is in progress");
        const previous = this.attempt;
        if (previous && this.pending(previous)) {
            if (previous.owner === owner)
                return { ...previous.view };
            throw new AntigravityLoginError(409, "LOGIN_IN_PROGRESS", "An Antigravity login is already in progress");
        }
        if (previous?.cleanup)
            throw new AntigravityLoginError(409, "LOGIN_CLEANING_UP", "Previous login is closing; retry shortly");
        if (previous?.retirement)
            clearTimeout(previous.retirement);
        const ttlMs = this.options.ttlMs ?? 600_000;
        const a = { owner, output: "", view: {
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
                    if (!this.pending(a))
                        return;
                    if (code === 0) {
                        this.verify(a);
                        return;
                    }
                    this.finish(a, "failed", /token exchange failed|invalid_grant/i.test(a.output)
                        ? "Google rejected the authorization code. Start again and paste the newest code."
                        : "Antigravity login exited unsuccessfully. Check the configured agy CLI and try again.");
                },
            });
        }
        catch {
            this.finish(a, "failed", "Could not start Antigravity login. Check the configured CLI.");
        }
        return { ...a.view };
    }
    output(a, chunk) {
        if (!this.pending(a))
            return;
        a.output = (a.output + chunk).slice(-32_768);
        if (a.view.status !== "starting")
            return;
        const url = antigravityAuthorizationUrl(a.output);
        if (url)
            a.view.authorizationUrl = url;
        if (a.view.authorizationUrl && /paste the authorization code/i.test(stripVTControlCharacters(a.output)))
            a.view.status = "awaiting_code";
    }
    submitCode(owner, id, value) {
        const a = this.require(owner, id);
        if (a.view.status !== "awaiting_code")
            throw new AntigravityLoginError(409, "LOGIN_NOT_WAITING", "Antigravity is not waiting for a code");
        const code = antigravityLoginCode(value);
        if (!code)
            throw new AntigravityLoginError(400, "INVALID_LOGIN_CODE", "A single authorization code is required");
        a.view.status = "verifying";
        a.view.authorizationUrl = null;
        a.output = "";
        try {
            a.process.write(`${code}\n`);
        }
        catch {
            this.finish(a, "failed", "Antigravity login closed before receiving the code");
        }
        return { ...a.view };
    }
    verify(a) {
        a.view.status = "verifying";
        a.verifyTimer = setTimeout(() => this.finish(a, "failed", "Antigravity authentication verification timed out"), this.options.verificationTimeoutMs ?? 45_000);
        a.verifyTimer.unref();
        void this.options.verify().then(() => {
            if (!this.pending(a))
                return;
            this.finish(a, "succeeded");
            this.options.onSuccess?.();
        }, () => this.finish(a, "failed", "Antigravity did not confirm the sign-in"));
    }
    cancel(owner, id) {
        const a = this.require(owner, id);
        if (this.pending(a))
            this.finish(a, "cancelled");
        return { ...a.view };
    }
    finish(a, status, error = null) {
        if (!this.pending(a))
            return;
        clearTimeout(a.ttl);
        clearTimeout(a.verifyTimer);
        a.view = { ...a.view, status, error, authorizationUrl: null, pollAfterMs: 0 };
        a.output = "";
        a.cleanup = Promise.resolve(a.process?.stop()).then(() => { a.process = undefined; a.cleanup = undefined; });
        a.retirement = setTimeout(() => { if (this.attempt === a)
            this.attempt = undefined; }, this.options.retentionMs ?? 60_000);
        a.retirement.unref();
    }
    async logout() {
        if (this.logoutOperation || (this.attempt && (this.pending(this.attempt) || this.attempt.cleanup))) {
            throw new AntigravityLoginError(409, "AUTH_IN_PROGRESS", "Wait for the current authentication operation to finish");
        }
        if (this.attempt)
            clearTimeout(this.attempt.retirement);
        this.attempt = undefined;
        this.logoutOperation = this.options.logout();
        try {
            await this.logoutOperation;
            this.options.onLogout?.();
        }
        catch {
            throw new AntigravityLoginError(502, "LOGOUT_FAILED", "Could not sign out. Check the agy CLI and retry.");
        }
        finally {
            this.logoutOperation = undefined;
        }
    }
    async shutdown() {
        await this.logoutOperation?.catch(() => { });
        const a = this.attempt;
        if (!a)
            return;
        if (this.pending(a))
            this.finish(a, "cancelled");
        clearTimeout(a.retirement);
        await a.cleanup;
        this.attempt = undefined;
    }
}
