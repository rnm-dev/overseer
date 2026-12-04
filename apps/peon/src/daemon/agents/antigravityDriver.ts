import { settings } from "../settings/index.js";
import { CODEX_OUTCOME_SCHEMA } from "../sessions/index.js";
import { antigravityLogout, discoverAntigravityModels, forkAntigravitySession, getAntigravityQuota, runAntigravity } from "./antigravity.js";
import { createAntigravityCliUpdater, getAntigravityCapabilities } from "./antigravityServices.js";
import { AntigravityLoginService } from "./antigravityLogin.js";
import { createAntigravityLoginRouter } from "./antigravityLoginRoutes.js";
import { canonicalStored, normalizeOutcome, type AgentAuthStatus, type AgentDriver } from "./registry.js";

const ID = "antigravity";
const command = () => settings.get().antigravityCommand || "agy";
const REFRESH_INTERVAL_MS = 15 * 60_000;
// Narrow on purpose: a run's failure text can be anything the model said.
// Signed out, agy says "Please sign in to view …" or "Authentication required".
const AUTH_FAILURE = /authentication required|please sign in|not (?:signed|logged) in|unauthenticated|GEMINI_API_KEY/i;
const MISSING_COMMAND = /\bENOENT\b|command not found|is not installed/i;

// agy has no auth-status command and keeps its credentials in the OS keyring,
// so Peon learns the state by listing models (which needs a signed-in CLI),
// from the usage probe, and from how runs end.
type AuthState = "unknown" | "authenticated" | "unauthenticated" | "broken";
const auth = {
  state: "unknown" as AuthState,
  available: true,
  error: null as string | null,
  checkedAt: undefined as number | undefined,
  observe(state: AuthState, error: string | null) {
    this.state = state;
    this.error = error;
    this.checkedAt = Date.now();
  },
  success() {
    this.available = true;
    this.observe("authenticated", null);
  },
  failure(message: string) {
    if (MISSING_COMMAND.test(message)) { this.available = false; this.observe("broken", message); return; }
    if (AUTH_FAILURE.test(message)) this.observe("unauthenticated", message);
  },
  async refresh() {
    try {
      await discoverAntigravityModels(command());
      this.success();
    } catch (error) {
      // Anything else (a network blip, a slow start) leaves the state as it was.
      this.failure(error instanceof Error ? error.message : String(error));
    }
  },
  status(): AgentAuthStatus & { error: string | null } {
    return { authState: this.state, available: this.available, checkedAt: this.checkedAt, error: this.error };
  },
};

const login = new AntigravityLoginService({
  command,
  verify: async () => { await discoverAntigravityModels(command()); },
  logout: () => antigravityLogout(command()),
  onSuccess: () => auth.success(),
  onLogout: () => auth.observe("unauthenticated", "Signed out"),
});

let refreshTimer: NodeJS.Timeout | null = null;

export const antigravityDriver: AgentDriver = {
  id: ID, label: "Antigravity", available: () => true, visible: true, models: [],
  canonicalModel: () => undefined,
  reasoningEffort: () => undefined,
  command: (current) => current.antigravityCommand || "agy",
  // The ACP session id is assigned by agy and arrives with `init`.
  conversation: { initialBackendId: () => null, recoverBackendId: (_id, persisted) => persisted },
  outcomeSchema: (expects) => expects ? CODEX_OUTCOME_SCHEMA : undefined,
  normalizeOutcome: (value) => normalizeOutcome(value, true),
  normalizeStoredEvent: canonicalStored,
  run: runAntigravity,
  steer: (run, input, callbacks) => {
    const attempt = run.steer?.(input);
    if (!attempt) return false;
    void attempt.then(callbacks.accepted, callbacks.rejected);
    return true;
  },
  forkConversation: ({ command: cmd, backendSessionId, cwd }) => forkAntigravitySession({ command: cmd, backendSessionId, cwd }),
  interrupt: (run) => run.kill(), shutdown: (run) => run.kill(),
  startRuntime() {
    void auth.refresh();
    refreshTimer = setInterval(() => { void auth.refresh(); }, REFRESH_INTERVAL_MS);
    refreshTimer.unref?.();
  },
  async shutdownRuntime() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
    await login.shutdown();
  },
  auth: {
    observeSuccess: () => auth.success(),
    observeFailure: (message) => auth.failure(message),
  },
  tokenUsage: { cacheIncludedInInput: false },
  capabilities: {
    steering: true, cancellation: true, recovery: true, quota: true, status: true, cliUpdate: true,
    // agy forks a whole conversation; it has no fork at an earlier turn.
    branching: true, branchAtTurn: false, login: true, logout: true, loginKind: "attempt",
  },
  services: {
    status: () => auth.status(),
    authStatus: () => {
      const { authState, available, checkedAt } = auth.status();
      return { authState, available, checkedAt };
    },
    // Account status first: a signed-out quota is what puts the sign-in
    // button on the client's provider card.
    quota: async () => {
      const snapshot = await getAntigravityQuota(command(), ID);
      if (snapshot.status === "ok") auth.success();
      else if (snapshot.error) auth.failure(snapshot.error);
      return snapshot;
    },
    capabilities: () => getAntigravityCapabilities(command(), ID),
    modelCatalog: { discover: discoverAntigravityModels },
    loginRouter: (actor) => createAntigravityLoginRouter(() => login, actor),
    // The latest version comes from agy's own release manifest, not npm.
    cliUpdate: createAntigravityCliUpdater(),
  },
};
