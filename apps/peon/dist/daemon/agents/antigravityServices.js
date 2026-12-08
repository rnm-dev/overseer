import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { agentCliUpdateRuntime, classifyAgentCliInstallation } from "./cliUpdater.js";
const execFileAsync = promisify(execFile);
const AGY_ENV = () => ({ ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
function object(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function text(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}
// --- inventory --------------------------------------------------------------
// agy's global MCP servers, documented at ~/.gemini/config/mcp_config.json.
// Workspace servers live in each project and Peon's own are added per turn,
// so neither belongs to the Peon-wide inventory.
export function antigravityMcpServers(home = os.homedir()) {
    const file = path.join(home, ".gemini", "config", "mcp_config.json");
    if (!existsSync(file))
        return [];
    const parsed = object(JSON.parse(readFileSync(file, "utf8")));
    return Object.entries(object(parsed?.mcpServers) ?? {}).flatMap(([name, raw]) => {
        const server = object(raw);
        if (!server)
            return [];
        const transport = typeof server.command === "string" ? "stdio" : typeof (server.serverUrl ?? server.url) === "string" ? "http" : undefined;
        return [{ id: name, name, enabled: server.disabled !== true, source: "global", ...(transport ? { transport } : {}) }];
    });
}
// Global skills: one folder per skill holding a SKILL.md. agy reads
// ~/.gemini/config/skills; ~/.gemini/skills is the shared Gemini location.
export function antigravitySkills(home = os.homedir()) {
    const seen = new Set();
    const items = [];
    for (const [directory, source] of [[path.join(home, ".gemini", "config", "skills"), "global"], [path.join(home, ".gemini", "skills"), "gemini"]]) {
        let names;
        try {
            names = readdirSync(directory);
        }
        catch {
            continue;
        }
        for (const name of names.sort()) {
            const skillFile = path.join(directory, name, "SKILL.md");
            try {
                if (!statSync(skillFile).isFile())
                    continue;
            }
            catch {
                continue;
            }
            if (seen.has(name))
                continue;
            seen.add(name);
            items.push({ id: name, name: skillTitle(skillFile) ?? name, enabled: true, source });
        }
    }
    return items;
}
function skillTitle(file) {
    try {
        const head = readFileSync(file, "utf8").slice(0, 4_096);
        const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
        const name = frontmatter ? /^name:\s*["']?(.+?)["']?\s*$/m.exec(frontmatter)?.[1] : undefined;
        return name?.trim() || null;
    }
    catch {
        return null;
    }
}
// `agy plugin list --json`; read leniently, the installed shape is unseen.
export function parseAntigravityPlugins(output) {
    const start = output.search(/[[{]/);
    if (start === -1)
        return [];
    let parsed;
    try {
        parsed = JSON.parse(output.slice(start));
    }
    catch {
        return [];
    }
    const root = object(parsed);
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(root?.plugins) ? root.plugins : [];
    return rows.flatMap((raw) => {
        const row = object(raw);
        const id = text(row?.id) ?? text(row?.name);
        if (!row || !id)
            return [];
        const version = text(row.version);
        const source = text(row.source) ?? text(row.marketplace);
        return [{ id, name: text(row.displayName) ?? text(row.name) ?? id, enabled: row.enabled !== false && row.disabled !== true,
                ...(version ? { version } : {}), ...(source ? { source } : {}) }];
    });
}
export async function getAntigravityCapabilities(command, provider = "antigravity") {
    const base = { provider, updatedAt: Date.now() };
    const errors = [];
    let plugins = [];
    let mcps = [];
    let skills = [];
    try {
        const { stdout } = await execFileAsync(command, ["plugin", "list", "--json"], { cwd: os.tmpdir(), timeout: 20_000, maxBuffer: 1024 * 1024, env: AGY_ENV() });
        plugins = parseAntigravityPlugins(String(stdout));
    }
    catch (error) {
        errors.push(`plugins: ${error instanceof Error && error.message.includes("ENOENT") ? `agy is not installed (${command})` : "agy plugin list failed"}`);
    }
    try {
        mcps = antigravityMcpServers();
    }
    catch {
        errors.push("mcp: ~/.gemini/config/mcp_config.json is unreadable");
    }
    try {
        skills = antigravitySkills();
    }
    catch {
        errors.push("skills: unreadable");
    }
    return { ...base, status: errors.length && !plugins.length && !mcps.length && !skills.length ? "error" : "ok", plugins, skills, mcps,
        ...(errors.length ? { error: errors.join("; ") } : {}) };
}
// --- CLI updates ------------------------------------------------------------
// The official installer reads the newest version from this manifest; Peon
// asks it the same question and lets `agy update` do the replacing.
const RELEASE_MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
export function antigravityPlatform(platform = process.platform, arch = process.arch) {
    const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
    if (!cpu)
        return null;
    if (platform === "darwin")
        return `darwin_${cpu}`;
    if (platform === "win32")
        return `windows_${cpu}`;
    if (platform === "linux") {
        const musl = ["/lib/libc.musl-x86_64.so.1", "/lib/libc.musl-aarch64.so.1"].some((file) => existsSync(file));
        return `linux_${cpu}${musl ? "_musl" : ""}`;
    }
    return null;
}
export async function antigravityLatestVersion(fetchImpl = fetch) {
    const platform = antigravityPlatform();
    if (!platform)
        throw new Error(`no Antigravity CLI release for ${process.platform}/${process.arch}`);
    const response = await fetchImpl(`${RELEASE_MANIFESTS}/${platform}.json`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok)
        throw new Error(`Antigravity release manifest returned HTTP ${response.status}`);
    const version = text(object(await response.json())?.version);
    if (!version)
        throw new Error("Antigravity release manifest has no version");
    return version;
}
export function createAntigravityCliUpdater(latest = antigravityLatestVersion) {
    return {
        async inspect(command, runtime = agentCliUpdateRuntime) {
            const resolved = await runtime.resolve(command);
            const classified = classifyAgentCliInstallation({
                realExecutable: resolved.realExecutable,
                magic: await runtime.magic(resolved.realExecutable),
                packageName: "antigravity-cli",
                nativePathFragments: ["/.local/bin/", "/appdata/local/agy/bin/"],
            });
            // A Homebrew cask is Homebrew's to update, not agy's.
            if (classified.installationKind === "homebrew") {
                return { ...resolved, installationKind: "homebrew", updateSupported: false, reason: "agy is installed by Homebrew; update it with brew upgrade" };
            }
            if (classified.updateSupported) {
                const name = path.basename(resolved.realExecutable).toLowerCase().replace(/\.exe$/, "");
                const version = (await runtime.run(resolved.executable, ["--version"])).trim();
                if (!["agy", "antigravity"].includes(name) || !/^v?\d+\.\d+\.\d+/.test(version)) {
                    return { ...resolved, installationKind: "unknown", updateSupported: false, reason: "resolved executable does not identify itself as the Antigravity CLI" };
                }
            }
            return { ...resolved, ...classified };
        },
        latestVersion: () => latest(),
        async apply(inspection, runtime = agentCliUpdateRuntime) {
            if (!inspection.updateSupported)
                throw new Error(inspection.reason ?? "automatic CLI update is not supported");
            await runtime.run(inspection.executable, ["update"], 30 * 60_000);
        },
        verify(inspection, runtime = agentCliUpdateRuntime) {
            return runtime.run(inspection.executable, ["--version"]);
        },
    };
}
