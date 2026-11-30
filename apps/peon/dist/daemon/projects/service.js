import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { projectDocumentation, readProjectDoc } from "./docs.js";
import { listProjectSkills } from "./skills.js";
import { createProjectTask, disableProjectTasks, enableProjectTasks, moveProjectTask, projectTaskBoard, projectTasksEnabled, updateProjectTask } from "./tasks.js";
import { slugify, suggestDir, } from "./state.js";
export const MAX_PROJECT_QUICK_LINKS = 100;
export const MAX_PROJECT_QUICK_LINK_TITLE_LENGTH = 120;
export const MAX_PROJECT_QUICK_LINK_URL_LENGTH = 2_048;
export const MAX_PROJECT_QUICK_LINKS_BYTES = 32 * 1024;
export class ProjectServiceError extends Error {
    status;
    kind;
    constructor(status, kind, message) {
        super(message);
        this.status = status;
        this.kind = kind;
    }
}
export const PROJECT_ONBOARDING_PROMPT = `Help the user create lightweight baseline documentation for this project.

For this first turn:
1. Inspect the project folder read-only so you do not ask questions the repository already answers.
2. Do not edit any files yet.
3. Ask the user 3–5 concise, high-value questions in one message. Cover only what is useful and still unclear, such as the project's purpose and users, current stage, important workflows or commands, and non-obvious constraints. Make it easy to answer briefly, and allow “not sure” where appropriate.
4. Stop after the questions and wait for the user's follow-up.

After the user answers, create or update docs/index.md as a concise project hub; it is injected into every session's prompt, so keep it lean. While the documentation is small, keep it in docs/index.md itself; add focused documents under docs/ only for topics substantial enough to deserve their own page. Capture useful commands, workflows, architecture, and constraints that are supported by the repository or the user's answers. Keep it practical and lightweight; do not manufacture process or excessive documentation.`;
export class ProjectService {
    projects;
    sessionIndex;
    constructor(projects, sessionIndex) {
        this.projects = projects;
        this.sessionIndex = sessionIndex;
    }
    list() {
        return this.projects.list().map((record) => this.toListView(record));
    }
    detail(key) {
        const record = this.requireProject(key);
        return { ...this.toListView(record), documentation: projectDocumentation(record.dir) };
    }
    detailById(projectId) {
        const record = this.requireProjectId(projectId);
        return { ...this.toListView(record), digest: this.digest(record), documentation: projectDocumentation(record.dir) };
    }
    documentationById(projectId) {
        return projectDocumentation(this.requireProjectId(projectId).dir);
    }
    documentById(projectId, docPath) {
        return readProjectDoc(this.requireProjectId(projectId).dir, docPath);
    }
    // The projects that opted in to task files, for the Tasks sidebar, with
    // how many tasks each has and how many are open (not in the last status).
    taskProjects() {
        return {
            projects: this.projects.list()
                .filter((record) => !record.archivedAt && projectTasksEnabled(record.dir))
                .map((record) => {
                const board = projectTaskBoard(record.dir);
                const last = board.statuses[board.statuses.length - 1];
                return {
                    projectId: record.projectId,
                    key: record.key,
                    total: board.tasks.length,
                    open: board.tasks.filter((task) => task.status !== last).length,
                };
            }),
        };
    }
    tasksById(projectId) {
        return projectTaskBoard(this.requireProjectId(projectId).dir);
    }
    enableTasksById(projectId) {
        return enableProjectTasks(this.requireProjectId(projectId).dir);
    }
    disableTasksById(projectId) {
        return disableProjectTasks(this.requireProjectId(projectId).dir);
    }
    createTaskById(projectId, input) {
        return createProjectTask(this.requireProjectId(projectId).dir, input);
    }
    updateTaskById(projectId, taskId, input) {
        return updateProjectTask(this.requireProjectId(projectId).dir, taskId, input);
    }
    moveTaskById(projectId, taskId, input) {
        return moveProjectTask(this.requireProjectId(projectId).dir, taskId, input);
    }
    skillsById(projectId) {
        return { skills: listProjectSkills(this.requireProjectId(projectId).dir) };
    }
    listQuickLinksById(projectId) {
        const record = this.requireProjectId(projectId);
        return { links: structuredClone(record.quickLinks), digest: this.digest(record) };
    }
    createQuickLinkById(projectId, input, expectedDigest) {
        const record = this.requireProjectId(projectId);
        this.requireDigest(record, expectedDigest);
        const link = this.createQuickLink(record.key, input);
        return { link, digest: this.digest(this.requireProjectId(projectId)) };
    }
    updateQuickLinkById(projectId, id, input, expectedDigest) {
        const record = this.requireProjectId(projectId);
        this.requireDigest(record, expectedDigest);
        const link = this.updateQuickLink(record.key, id, input);
        return { link, digest: this.digest(this.requireProjectId(projectId)) };
    }
    removeQuickLinkById(projectId, id, expectedDigest) {
        const record = this.requireProjectId(projectId);
        this.requireDigest(record, expectedDigest);
        this.removeQuickLink(record.key, id);
        return { projectId, linkId: id, digest: this.digest(this.requireProjectId(projectId)) };
    }
    documentation(key) {
        return projectDocumentation(this.requireProject(key).dir);
    }
    document(key, docPath) {
        return readProjectDoc(this.requireProject(key).dir, docPath);
    }
    skills(key) {
        return { skills: listProjectSkills(this.requireProject(key).dir) };
    }
    listQuickLinks(key) {
        return { links: structuredClone(this.requireProject(key).quickLinks) };
    }
    createQuickLink(key, input) {
        const record = this.requireProject(key);
        if (record.quickLinks.length >= MAX_PROJECT_QUICK_LINKS) {
            throw new ProjectServiceError(400, "BAD_REQUEST", `a project may have at most ${MAX_PROJECT_QUICK_LINKS} quick links`);
        }
        const body = this.body(input);
        const link = {
            id: randomUUID(),
            title: this.quickLinkTitle(body.title),
            url: this.quickLinkUrl(body.url),
            order: record.quickLinks.reduce((maximum, item) => Math.max(maximum, item.order), -1) + 1,
        };
        const quickLinks = [...record.quickLinks, link];
        this.validateQuickLinksSize(quickLinks);
        this.projects.update(key, { quickLinks });
        return structuredClone(link);
    }
    updateQuickLink(key, id, input) {
        const record = this.requireProject(key);
        const index = record.quickLinks.findIndex((link) => link.id === id);
        if (index < 0)
            throw new ProjectServiceError(404, "UNKNOWN_QUICK_LINK", "unknown project quick link");
        const body = this.body(input);
        if (!("title" in body) && !("url" in body)) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "at least one of title or url is required");
        }
        const current = record.quickLinks[index];
        const updated = {
            ...current,
            ...("title" in body ? { title: this.quickLinkTitle(body.title) } : {}),
            ...("url" in body ? { url: this.quickLinkUrl(body.url) } : {}),
        };
        const quickLinks = [...record.quickLinks];
        quickLinks[index] = updated;
        this.validateQuickLinksSize(quickLinks);
        this.projects.update(key, { quickLinks });
        return structuredClone(updated);
    }
    removeQuickLink(key, id) {
        const record = this.requireProject(key);
        const quickLinks = record.quickLinks.filter((link) => link.id !== id);
        if (quickLinks.length === record.quickLinks.length) {
            throw new ProjectServiceError(404, "UNKNOWN_QUICK_LINK", "unknown project quick link");
        }
        this.projects.update(key, { quickLinks });
    }
    settings(key) {
        return this.toSettingsView(this.requireProject(key));
    }
    settingsById(projectId) {
        const record = this.requireProjectId(projectId);
        return { ...this.toSettingsView(record), digest: this.digest(record) };
    }
    suggest(labelInput) {
        const label = typeof labelInput === "string" ? labelInput.trim() : "";
        if (!label)
            throw new ProjectServiceError(400, "BAD_REQUEST", "label query param is required");
        const key = slugify(label);
        if (!key) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "label must contain at least one letter or number");
        }
        return { key, dir: suggestDir(label) };
    }
    create(input, author) {
        const body = this.body(input);
        const label = typeof body.label === "string" ? body.label.trim() : "";
        if (!label)
            throw new ProjectServiceError(400, "BAD_REQUEST", "label is required");
        const key = slugify(label);
        if (!key) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "label must contain at least one letter or number");
        }
        if (this.projects.get(key)) {
            throw new ProjectServiceError(409, "PROJECT_EXISTS", `a project named "${label}" already exists`);
        }
        const dir = typeof body.dir === "string" && body.dir.trim() ? body.dir.trim() : suggestDir(label);
        if (!path.isAbsolute(dir)) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "dir must be an absolute path");
        }
        if (body.metadata !== undefined && body.metadata !== null && typeof body.metadata !== "string") {
            throw new ProjectServiceError(400, "BAD_REQUEST", "metadata must be a string or null");
        }
        const metadata = typeof body.metadata === "string" ? body.metadata : null;
        const project = this.projects.createProject({ key, label, dir, metadata });
        let onboardingSessionId = null;
        try {
            const onboarding = this.sessionIndex.start({
                prompt: PROJECT_ONBOARDING_PROMPT,
                dir: project.dir,
                projectKey: project.key,
                author,
            });
            onboardingSessionId = onboarding.id;
            this.sessionIndex.rename(onboarding.id, "Set up project documentation");
        }
        catch {
            // Project creation is the primary operation. A temporarily unavailable
            // agent must not roll it back or turn a successful create into a 500.
        }
        return { ...project, onboardingSessionId };
    }
    createRevisioned(input, author) {
        const project = this.create(input, author);
        return { ...project, digest: this.digest(project) };
    }
    updateSettings(key, input) {
        const record = this.requireProject(key);
        const body = this.body(input);
        const patch = {};
        if ("key" in body) {
            const nextKey = typeof body.key === "string" ? body.key.trim() : "";
            if (!nextKey || slugify(nextKey) !== nextKey) {
                throw new ProjectServiceError(400, "BAD_REQUEST", "key must contain only lowercase letters, numbers, and single hyphens");
            }
            if (nextKey !== record.key && this.projects.get(nextKey)) {
                throw new ProjectServiceError(409, "PROJECT_EXISTS", `project key "${nextKey}" already exists`);
            }
            patch.key = nextKey;
        }
        if ("name" in body) {
            const name = typeof body.name === "string" ? body.name.trim() : "";
            if (!name)
                throw new ProjectServiceError(400, "BAD_REQUEST", "name must be a non-empty string");
            patch.label = name;
        }
        if ("dir" in body) {
            const dir = typeof body.dir === "string" ? body.dir.trim() : "";
            if (!dir || !path.isAbsolute(dir)) {
                throw new ProjectServiceError(400, "BAD_REQUEST", "dir must be a non-empty absolute path");
            }
            patch.dir = dir;
        }
        if (Object.keys(patch).length === 0) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "at least one of key, name, or dir is required");
        }
        const updated = this.projects.update(record.key, patch);
        if (updated.key !== record.key)
            this.sessionIndex.renameProjectKey(record.key, updated.key);
        return this.toSettingsView(updated);
    }
    updateSettingsById(projectId, input, expectedDigest) {
        const record = this.requireProjectId(projectId);
        this.requireDigest(record, expectedDigest);
        const settings = this.updateSettings(record.key, input);
        return { ...settings, digest: this.digest(this.requireProjectId(projectId)) };
    }
    remove(key) {
        this.requireProject(key);
        if (this.sessionIndex.list().some((session) => session.status === "running" && session.projectKey === key)) {
            throw new ProjectServiceError(409, "PROJECT_RUNNING", "a session is currently running against this project");
        }
        this.projects.remove(key);
    }
    removeById(projectId, expectedDigest) {
        const record = this.requireProjectId(projectId);
        this.requireDigest(record, expectedDigest);
        this.remove(record.key);
        return { projectId, digest: expectedDigest };
    }
    archive(key) {
        return this.setArchived(this.requireProject(key), true);
    }
    unarchive(key) {
        return this.setArchived(this.requireProject(key), false);
    }
    archiveById(projectId) {
        const record = this.requireProjectId(projectId);
        const changed = record.archivedAt === null;
        return { project: this.setArchived(record, true), changed };
    }
    unarchiveById(projectId) {
        const record = this.requireProjectId(projectId);
        const changed = record.archivedAt !== null;
        return { project: this.setArchived(record, false), changed };
    }
    requireProject(key) {
        const record = this.projects.get(key);
        if (!record)
            throw new ProjectServiceError(404, "UNKNOWN_PROJECT", "unknown project");
        return record;
    }
    requireProjectId(projectId) {
        const record = this.projects.getById(projectId);
        if (!record)
            throw new ProjectServiceError(404, "UNKNOWN_PROJECT", "unknown project");
        return record;
    }
    digest(record) {
        const value = {
            projectId: record.projectId,
            key: record.key,
            label: record.label,
            dir: record.dir,
            quickLinks: record.quickLinks,
            archivedAt: record.archivedAt,
        };
        return createHash("sha256").update(JSON.stringify(value)).digest("hex");
    }
    requireDigest(record, expectedDigest) {
        if (!/^[0-9a-f]{64}$/.test(expectedDigest) || this.digest(record) !== expectedDigest) {
            throw new ProjectServiceError(409, "PROJECT_CONFLICT", "project changed since it was read");
        }
    }
    setArchived(record, archived) {
        if ((record.archivedAt !== null) === archived)
            return this.toListView(record);
        return this.toListView(this.projects.update(record.key, { archivedAt: archived ? Date.now() : null }));
    }
    body(input) {
        return typeof input === "object" && input !== null ? input : {};
    }
    toListView(record) {
        return {
            projectId: record.projectId,
            key: record.key,
            label: record.label,
            dir: record.dir,
            quickLinks: structuredClone(record.quickLinks),
            archivedAt: record.archivedAt,
            lastSyncedAt: record.lastSyncedAt,
        };
    }
    toSettingsView(record) {
        return { projectId: record.projectId, key: record.key, name: record.label, dir: record.dir };
    }
    quickLinkTitle(value) {
        const title = typeof value === "string" ? value.trim() : "";
        if (!title || title.length > MAX_PROJECT_QUICK_LINK_TITLE_LENGTH || /[\0-\x1f\x7f]/.test(title)) {
            throw new ProjectServiceError(400, "BAD_REQUEST", `title must be 1-${MAX_PROJECT_QUICK_LINK_TITLE_LENGTH} characters without control characters`);
        }
        return title;
    }
    quickLinkUrl(value) {
        const raw = typeof value === "string" ? value.trim() : "";
        if (!raw || raw.length > MAX_PROJECT_QUICK_LINK_URL_LENGTH) {
            throw new ProjectServiceError(400, "BAD_REQUEST", `url must be 1-${MAX_PROJECT_QUICK_LINK_URL_LENGTH} characters`);
        }
        let parsed;
        try {
            parsed = new URL(raw);
        }
        catch {
            throw new ProjectServiceError(400, "BAD_REQUEST", "url must be an absolute HTTP or HTTPS URL");
        }
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "url must be an absolute HTTP or HTTPS URL without credentials");
        }
        return parsed.href;
    }
    validateQuickLinksSize(links) {
        if (Buffer.byteLength(JSON.stringify(links)) > MAX_PROJECT_QUICK_LINKS_BYTES) {
            throw new ProjectServiceError(400, "BAD_REQUEST", "project quick links exceed the 32 KiB synchronization limit");
        }
    }
}
export function createProjectService(projectStore, sessionIndex) {
    return new ProjectService(projectStore, sessionIndex);
}
