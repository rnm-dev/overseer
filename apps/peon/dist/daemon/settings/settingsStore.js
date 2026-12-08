import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmdirSync, statSync, } from "node:fs";
import os from "node:os";
import path from "node:path";
import { configDir } from "../runtime/xdgPaths.js";
import { ensurePrivateDirectory, secureExistingPrivateFile, writePrivateFileDurably, } from "../runtime/durablePrivateFile.js";
const SETTINGS_PATH = path.join(configDir(), "settings.json");
const SETTINGS_DEFAULTS_VERSION = 2;
const LEGACY_DEFAULT_MAX_TURNS = 300;
export const DEFAULT_MAX_TURNS = 1_000;
export const MIN_MAX_TURNS = 1;
export const MAX_MAX_TURNS = 10_000;
export const DEFAULT_TASK_TIMEOUT_MS = 30 * 60_000;
export const MIN_TASK_TIMEOUT_MS = 60_000;
export const MAX_TASK_TIMEOUT_MS = 24 * 60 * 60_000;
export const DEFAULT_MAX_BUDGET_USD = 0;
export const MAX_MAX_BUDGET_USD = 10_000;
function commandAvailableOnPath(command) {
    const candidates = command.includes("/") || command.includes("\\")
        ? [command]
        : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).flatMap((directory) => {
            if (process.platform !== "win32")
                return [path.join(directory, command)];
            const extensions = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";");
            return extensions.map((extension) => path.join(directory, `${command}${extension.toLowerCase()}`));
        });
    return candidates.some((candidate) => {
        try {
            accessSync(candidate, constants.X_OK);
            return true;
        }
        catch {
            return false;
        }
    });
}
function assertTestWriteIsIsolated(settingsPath) {
    const runningTests = Boolean(process.env.NODE_TEST_CONTEXT
        || process.env.PEON_TEST_RUN
        || process.argv.some((arg) => /\.test\.[cm]?[jt]s$/.test(arg)));
    if (!runningTests)
        return;
    const relative = path.relative(os.tmpdir(), path.resolve(settingsPath));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`refusing to write Peon settings outside the OS temp directory during tests: ${settingsPath}`);
    }
}
const DEFAULT_SETTINGS = {
    settingsDefaultsVersion: SETTINGS_DEFAULTS_VERSION,
    updateCheckIntervalMs: 15 * 60_000,
    maxTurns: DEFAULT_MAX_TURNS,
    taskTimeoutMs: DEFAULT_TASK_TIMEOUT_MS,
    paused: false,
    defaultAgent: "claude-code",
    agentCommand: "claude",
    codexCommand: "codex",
    opencodeCommand: "opencode",
    antigravityCommand: "agy",
    maxBudgetUsd: DEFAULT_MAX_BUDGET_USD,
    publicControlUrl: `http://127.0.0.1:${process.env.ACA_CONTROL_PORT ?? 4570}`,
    listenAddress: `0.0.0.0:${process.env.ACA_CONTROL_PORT ?? 4570}`,
    name: "",
    autoResumeInterrupted: true,
    signoffsEnabled: true,
    tasksEnabled: true,
    overseerToken: "",
    fileTransferRoot: "",
    overseerUrl: "",
    peonId: "",
    heartbeatIntervalMs: 15_000,
    pairingSecret: "",
    pairingSecretExpiresAt: 0,
    pairingTtlMs: 15 * 60_000,
    ai: { defaultModel: null, defaultReasoningEffort: null, soul: "" },
};
export class SettingsStore {
    settingsPath;
    commandAvailable;
    current;
    constructor(settingsPath = SETTINGS_PATH, commandAvailable = commandAvailableOnPath) {
        this.settingsPath = settingsPath;
        this.commandAvailable = commandAvailable;
        this.current = this.read();
    }
    get() {
        return this.current;
    }
    update(patch) {
        assertTestWriteIsIsolated(this.settingsPath);
        ensurePrivateDirectory(path.dirname(this.settingsPath));
        this.withWriteLock(() => {
            // Another daemon may have enrolled and persisted a fresh credential since
            // this instance was constructed. Merge the patch into the latest durable
            // value, never this process's potentially stale in-memory snapshot.
            const latest = this.read();
            const next = {
                ...latest,
                ...patch,
                // Deep-merge the one nested setting so a partial `{ ai: { ... } }` patch
                // keeps sibling ai fields rather than replacing the whole object.
                ...(patch.ai ? { ai: { ...latest.ai, ...patch.ai } } : {}),
            };
            this.writeAtomically(next);
            this.current = next;
        });
        return this.current;
    }
    read() {
        secureExistingPrivateFile(this.settingsPath);
        const hasSettingsFile = existsSync(this.settingsPath);
        const fromFile = hasSettingsFile
            ? JSON.parse(readFileSync(this.settingsPath, "utf8"))
            : {};
        const defaultsVersion = Number.isInteger(fromFile.settingsDefaultsVersion)
            ? fromFile.settingsDefaultsVersion
            : 1;
        // 1.0.1 and older persisted the then-default value, so merely changing
        // DEFAULT_SETTINGS would leave upgraded Peons at 300 forever. Migrate that
        // exact legacy default once; any non-default operator value is preserved.
        if (hasSettingsFile && defaultsVersion < 2 && fromFile.maxTurns === LEGACY_DEFAULT_MAX_TURNS) {
            fromFile.maxTurns = DEFAULT_MAX_TURNS;
        }
        fromFile.settingsDefaultsVersion = SETTINGS_DEFAULTS_VERSION;
        // `codex` was the retired `codex exec --json` driver. Its model catalog is
        // shared with app-server, so the configured model/effort remain valid.
        if (fromFile.defaultAgent === "codex")
            fromFile.defaultAgent = "codex-app-server";
        // Fleet HTTP is the only topology now. Ignore retired topology switches
        // from older settings files; the next update persists a clean document.
        delete fromFile.fleetMode;
        delete fromFile.publicDashboardUrl;
        const legacy = fromFile;
        if (typeof fromFile.listenAddress !== "string" && typeof legacy.bindHost === "string") {
            let port = Number(process.env.ACA_CONTROL_PORT ?? 4570);
            try {
                port = Number(new URL(fromFile.publicControlUrl ?? "").port) || port;
            }
            catch {
                // Keep the legacy/default control port.
            }
            fromFile.listenAddress = `${legacy.bindHost.includes(":") ? `[${legacy.bindHost}]` : legacy.bindHost}:${port}`;
        }
        delete legacy.bindHost;
        const initialDefaults = !hasSettingsFile
            && !this.commandAvailable(DEFAULT_SETTINGS.agentCommand)
            && this.commandAvailable(DEFAULT_SETTINGS.codexCommand)
            ? {
                ...DEFAULT_SETTINGS,
                defaultAgent: "codex-app-server",
                ai: { ...DEFAULT_SETTINGS.ai },
            }
            : DEFAULT_SETTINGS;
        return {
            ...initialDefaults,
            ...fromFile,
            // `ai` is the one nested (object-valued) setting; the top-level spread is
            // shallow, so deep-merge it here — an on-disk file written before a new
            // ai sub-key existed still inherits that key's default instead of a hole.
            ai: { ...initialDefaults.ai, ...(fromFile.ai ?? {}) },
        };
    }
    writeAtomically(value) {
        writePrivateFileDurably(this.settingsPath, JSON.stringify(value, null, 2));
    }
    withWriteLock(operation) {
        const lockPath = `${this.settingsPath}.lock`;
        const sleeper = new Int32Array(new SharedArrayBuffer(4));
        let acquired = false;
        for (let attempt = 0; attempt < 200; attempt++) {
            try {
                mkdirSync(lockPath, { mode: 0o700 });
                acquired = true;
                break;
            }
            catch (error) {
                if (error.code !== "EEXIST")
                    throw error;
                try {
                    if (Date.now() - statSync(lockPath).mtimeMs > 30_000)
                        rmdirSync(lockPath);
                }
                catch (staleError) {
                    if (!["ENOENT", "ENOTEMPTY"].includes(staleError.code ?? "")) {
                        throw staleError;
                    }
                }
                Atomics.wait(sleeper, 0, 0, 10);
            }
        }
        if (!acquired)
            throw new Error(`timed out acquiring settings lock: ${lockPath}`);
        try {
            return operation();
        }
        finally {
            try {
                rmdirSync(lockPath);
            }
            catch {
                // Lock cleanup is best effort and must not mask the settings write
                // result that controls credential handoff ordering.
            }
        }
    }
}
