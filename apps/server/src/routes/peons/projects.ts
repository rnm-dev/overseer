import express from "express";
import { PROVIDER_SLUG, registerProviderLoginRoutes } from "./providerLogin.js";
import { registry, toView } from "../../modules/fleet/index.js";
import { callPeon, connOfRecord, normalizePeonUrl, proxyFileDownload, proxyFileUpload, proxyGet, proxyUpload } from "../../infrastructure/peonHttp/index.js";
import { reconcilePeon } from "../../modules/sessions/index.js";
import {
  allowedProjects,
  canAccessProject,
  canManageProject,
  grantProjectAdministrator,
  listProjectMemberAccess,
  projectMemberCounts,
  setProjectMemberAccess,
} from "../../modules/access/index.js";
import { listMembers, membership } from "../../modules/workspaces/index.js";
import { ownerOnly, peonAdministratorOnly, relay, restSegments, unrestrictedOnPeon, withWorkspacePeon } from "../requestContext.js";
import { answerMemberPasswordReset } from "../memberPasswordReset.js";
import {
  folderBrowseSelector,
  forgetIndexedProject,
  getIndexedProject,
  getIndexedProjectById,
  getProjectCatalogState,
  hasCanonicalProjectCatalog,
  projectDocsFromSnapshot,
  projectFileProxyQuery,
  refreshIndexedProjectQuickLinks,
} from "../../modules/projects/index.js";
import { appendEvent } from "../../infrastructure/events/index.js";
import { auditSafeFileErrorBody } from "../../shared/fileErrorSafety.js";
import { FileSandboxError, resolveAttachmentPath, resolveSandboxSegments } from "../../infrastructure/peonHttp/peonFileSandbox.js";

export function registerProjectRoutes(router: express.Router): void {
  registerProviderLoginRoutes(router);
  const wp = "/workspaces/:wsId/peons/:id";
  const forgetDeletedProject = async (
    c: Parameters<Parameters<typeof withWorkspacePeon>[0]>[2],
    key: string,
    projectId: string | null,
  ) => {
    try {
      await forgetIndexedProject({ workspaceId: c.workspaceId, peonId: c.record.peonId, key, projectId });
    } catch (error) {
      // The Peon has already committed the deletion. Its catalog event will
      // eventually perform the same eviction, so do not turn success into 5xx.
      console.warn("project cache eviction failed:", error instanceof Error ? error.message : String(error));
    }
  };
  // Peon detail page — registry view (no fan-out) + proxied projects/settings.
  // `administrator` tells the web it may manage every project here; the Peon's
  // own settings stay owner-only regardless.
  router.get(wp, withWorkspacePeon(async (_req, res, c) => res.json({ ...toView(c.record), administrator: c.peonAdministrator === true })));

  // Edit how the OVERSEER reaches this peon (address + control port). This is
  // overseer-local registry data, not a peon proxy — so it works while the peon is
  // offline/unreachable, which is exactly when you need to fix a bad address. A
  // successful edit warms the session index against the now-reachable peon.
  router.patch(
    wp,
    withWorkspacePeon(async (req, res, c) => {
      if (!ownerOnly(res, c.role)) return;
      const b = req.body ?? {};
      const raw = typeof b.publicUrl === "string" ? b.publicUrl : typeof b.address === "string" ? b.address : "";
      const publicUrl = normalizePeonUrl(raw);
      if (!publicUrl) return res.status(400).json({ error: "callback URL must start with http:// or https:// and contain no credentials, query, or fragment", code: "BAD_URL" });
      const updated = await registry.updateConnection(c.record.peonId, publicUrl);
      if (!updated) return res.status(404).json({ error: "unknown peon", code: "UNKNOWN_PEON" });
      void reconcilePeon(updated).catch(() => null);
      res.json(toView(updated));
    }),
  );
  // Projects — rollup list + CRUD and consolidated settings proxies. Route
  // order matters: the literal /projects/suggest-dir must precede the
  // /projects/:key param route.
  const proj = (key: string) => `/projects/${encodeURIComponent(key)}`;
  const refreshQuickLinks = async (c: Parameters<Parameters<typeof withWorkspacePeon>[0]>[2], key: string) => {
    const result = await callPeon(connOfRecord(c.record), "GET", `${proj(key)}/quick-links`, { actor: c.operator.email });
    if (!result.ok || !result.json || typeof result.json !== "object") return;
    const links = (result.json as { links?: unknown }).links;
    if (!Array.isArray(links)) return;
    try {
      await refreshIndexedProjectQuickLinks({
        workspaceId: c.workspaceId,
        peonId: c.record.peonId,
        key,
        quickLinks: links,
      });
    } catch (error) {
      console.warn("project quick-link cache refresh failed:", error instanceof Error ? error.message : String(error));
    }
  };
  const revisionedProject = async (
    c: Parameters<Parameters<typeof withWorkspacePeon>[0]>[2],
    key: string,
  ) => {
    const indexed = await getIndexedProject(c.record.peonId, key);
    if (!indexed) return null;
    const base = `/projects/by-id/${encodeURIComponent(indexed.projectId)}`;
    const current = await callPeon(connOfRecord(c.record), "GET", `${base}/settings`, { actor: c.operator.email });
    const digest = current.ok && current.json && typeof current.json === "object"
      ? (current.json as { digest?: unknown }).digest : null;
    return { indexed, base, current, digest: typeof digest === "string" ? digest : null };
  };
  const withWorkspaceProject = (handler: Parameters<typeof withWorkspacePeon>[0]) => withWorkspacePeon(async (req, res, c) => {
    const key = String(req.params.key);
    let projectId: string | null = null;
    if (await hasCanonicalProjectCatalog(c.record.peonId)) {
      const project = await getIndexedProject(c.record.peonId, key);
      if (!project) return res.status(404).json({ error: "unknown project", code: "UNKNOWN_PROJECT" });
      projectId = project.projectId;
    } else if (!unrestrictedOnPeon(c)) {
      const detail = await callPeon(connOfRecord(c.record), "GET", proj(key), { actor: c.operator.email });
      if (!detail.ok) return relay(detail, res);
      projectId = detail.json && typeof detail.json === "object" && typeof (detail.json as { projectId?: unknown }).projectId === "string"
        ? (detail.json as { projectId: string }).projectId
        : null;
    }
    if (!(await canAccessProject(c.workspaceId, c.userId, c.role, c.record.peonId, key, projectId))) return res.status(404).json({ error: "unknown project", code: "UNKNOWN_PROJECT" });
    return handler(req, res, c);
  });
  router.get(`${wp}/projects`, withWorkspacePeon(async (_req, res, c) => {
        const result = await callPeon(connOfRecord(c.record), "GET", "/projects", { actor: c.operator.email });
        if (!result.ok || !result.json || typeof result.json !== "object") return relay(result, res);
        const access = (await allowedProjects(c.workspaceId, c.userId, c.role, c.record.peonId)) ?? [];
        const allowedIds = new Set(access.flatMap((item) => item.projectId ? [item.projectId] : []));
        const legacyKeys = new Set(access.filter((item) => !item.projectId).map((item) => item.projectKey));
        const body = result.json as { projects?: unknown[] };
        const visible = Array.isArray(body.projects) ? body.projects.filter((project) => {
          if (!project || typeof project !== "object" || typeof (project as { key?: unknown }).key !== "string") return false;
          if (unrestrictedOnPeon(c)) return true;
          const key = (project as { key: string }).key;
          const id = (project as { projectId?: unknown }).projectId;
          return typeof id === "string" ? allowedIds.has(id) : legacyKeys.has(key);
        }) : [];
        const typed = visible as Array<{ projectId?: string | null; key: string }>;
        const counts = await projectMemberCounts(c.workspaceId, c.record.peonId, typed);
        const projects = typed.map((project, index) => ({ ...project, memberCount: counts[index] ?? 0 }));
        res.status(result.status).json({ ...body, projects, catalog: await getProjectCatalogState(c.record) });
  }));
  router.get(`${wp}/projects/suggest-dir`, withWorkspacePeon(async (req, res, c) => {
    const label = typeof req.query.label === "string" ? req.query.label : "";
    relay(await callPeon(connOfRecord(c.record), "GET", `/projects/suggest-dir${label ? `?label=${encodeURIComponent(label)}` : ""}`, { actor: c.operator.email }), res);
  }, { allowWorkspaceMemberWithoutPeonAccess: true }));
  router.post(`${wp}/projects`, withWorkspacePeon(async (req, res, c) => {
    const result = await callPeon(connOfRecord(c.record), "POST", "/projects", { actor: c.operator.email, body: req.body, requestId: req.header("Peon-Request-Id") || undefined });
    // A Peon administrator is recorded as the creator too, so the project stays
    // theirs if the Peon-wide grant is later taken away.
    if (result.ok && c.role !== "owner" && result.json && typeof result.json === "object") {
      const created = result.json as { key?: unknown; projectId?: unknown };
      if (typeof created.key !== "string" || typeof created.projectId !== "string") {
        return res.status(502).json({ error: "Peon returned an invalid project", code: "INVALID_PEON_RESPONSE" });
      }
      try {
        await grantProjectAdministrator({
          workspaceId: c.workspaceId,
          userId: c.userId,
          peonId: c.record.peonId,
          projectKey: created.key,
          projectId: created.projectId,
          grantedBy: c.userId,
        });
      } catch (error) {
        console.error("created project administrator grant failed:", error);
        return res.status(500).json({ error: "project was created but its administrator access could not be saved", code: "PROJECT_ACCESS_FAILED" });
      }
    }
    relay(result, res);
  }, { allowWorkspaceMemberWithoutPeonAccess: true }));
  // Directory picker for new projects. Keep the public Overseer route stable,
  // but make the one authenticated Fleet HTTP request directly to the Peon's
  // host-filesystem listing endpoint over authenticated Fleet HTTP.
  router.get(`${wp}/folders`, withWorkspacePeon(async (req, res, c) => {
    if (!peonAdministratorOnly(res, c)) return;
    try {
      const selector = folderBrowseSelector(req.query.path, req.query.limit);
      const segments = selector.path === "/"
        ? []
        : selector.path.replaceAll("\\", "/").split("/").filter(Boolean);
      const suffix = segments.length ? `/${segments.map(encodeURIComponent).join("/")}` : "";
      relay(await callPeon(
        connOfRecord(c.record),
        "GET",
        `/filesystem${suffix}?stat=1`,
        { actor: c.operator.email },
      ), res);
    } catch (error) {
      const message = error instanceof Error ? error.message : "the folder could not be listed";
      res.status(400).json({ error: message, code: "BAD_REQUEST" });
    }
  }));
  router.get(`${wp}/projects/:projectId/docs`, withWorkspacePeon(async (req, res, c) => {
    const projectId = String(req.params.projectId);
    if (!(await canAccessProject(c.workspaceId, c.userId, c.role, c.record.peonId, "", projectId))) {
      return res.status(404).json({ error: "unknown project", code: "UNKNOWN_PROJECT" });
    }
    const result = await callPeon(connOfRecord(c.record), "GET", `/projects/by-id/${encodeURIComponent(projectId)}/docs`, { actor: c.operator.email });
    if (!result.ok || !result.json || typeof result.json !== "object") return relay(result, res);
    try {
      res.json(projectDocsFromSnapshot(result.json as Parameters<typeof projectDocsFromSnapshot>[0]));
    } catch {
      res.status(502).json({ error: "Peon returned unsafe project documentation", code: "UNSAFE_RESULT" });
    }
  }));
  // Project task files (docs/project-task-files.md). Agents mostly edit the
  // files; the web only reads the board. Task writes are open to anyone with
  // project access (Peon fences them by digest); turning tasks on or off is a
  // project setting and needs a project manager.
  const taskRoute = (method: "GET" | "POST" | "PATCH" | "DELETE", suffix: (req: express.Request) => string, manage: boolean) =>
    withWorkspacePeon(async (req, res, c) => {
      const projectId = String(req.params.projectId);
      if (!(await canAccessProject(c.workspaceId, c.userId, c.role, c.record.peonId, "", projectId))) {
        return res.status(404).json({ error: "unknown project", code: "UNKNOWN_PROJECT" });
      }
      if (manage && !(await canManageProject(c.workspaceId, c.userId, c.role, c.record.peonId, "", projectId))) {
        return res.status(403).json({ error: "project administrator access required", code: "FORBIDDEN" });
      }
      res.setHeader("Cache-Control", "no-store");
      relay(await callPeon(connOfRecord(c.record), method, `/projects/by-id/${encodeURIComponent(projectId)}/tasks${suffix(req)}`, {
        actor: c.operator.email,
        ...(method === "POST" || method === "PATCH" ? { body: req.body } : {}),
      }), res);
    });
  const fixed = (suffix: string) => () => suffix;
  const taskId = (req: express.Request) => `/${encodeURIComponent(String(req.params.taskId))}`;
  router.get(`${wp}/projects/:projectId/tasks`, taskRoute("GET", fixed(""), false));
  router.post(`${wp}/projects/:projectId/tasks`, taskRoute("POST", fixed(""), false));
  router.post(`${wp}/projects/:projectId/tasks/setup`, taskRoute("POST", fixed("/setup"), true));
  router.delete(`${wp}/projects/:projectId/tasks/config`, taskRoute("DELETE", fixed("/config"), true));
  router.patch(`${wp}/projects/:projectId/tasks/:taskId`, taskRoute("PATCH", taskId, false));
  router.post(`${wp}/projects/:projectId/tasks/:taskId/move`, taskRoute("POST", (req) => `${taskId(req)}/move`, false));
  router.get(`${wp}/projects/by-id/:projectId/files/{*rest}`, withWorkspacePeon(async (req, res, c) => {
    const projectId = String(req.params.projectId);
    if (!(await canAccessProject(c.workspaceId, c.userId, c.role, c.record.peonId, "", projectId))) {
      return res.status(404).json({ error: "unknown project", code: "UNKNOWN_PROJECT" });
    }
    const project = await getIndexedProjectById(c.record.peonId, projectId);
    if (!project) return res.status(404).json({ error: "unknown project", code: "UNKNOWN_PROJECT" });
    const rest = restSegments(req).map(encodeURIComponent).join("/");
    proxyGet(
      connOfRecord(c.record),
      `/projects/${encodeURIComponent(project.key)}/files/${rest}`,
      req,
      res,
      c.operator.email,
    );
  }));
  router.get(`${wp}/projects/:key`, withWorkspaceProject(async (req, res, c) => {
    const indexed = await getIndexedProject(c.record.peonId, String(req.params.key));
    const path = indexed ? `/projects/by-id/${encodeURIComponent(indexed.projectId)}` : proj(String(req.params.key));
    relay(await callPeon(connOfRecord(c.record), "GET", path, { actor: c.operator.email }), res);
  }));
  router.get(`${wp}/projects/:key/skills`, withWorkspaceProject(async (req, res, c) => {
    res.setHeader("Cache-Control", "no-store");
    const indexed = await getIndexedProject(c.record.peonId, String(req.params.key));
    const path = indexed ? `/projects/by-id/${encodeURIComponent(indexed.projectId)}/skills` : `${proj(String(req.params.key))}/skills`;
    relay(await callPeon(connOfRecord(c.record), "GET", path, { actor: c.operator.email }), res);
  }));
  router.get(`${wp}/projects/:key/quick-links`, withWorkspaceProject(async (req, res, c) => {
    const project = await getIndexedProject(c.record.peonId, String(req.params.key));
    const path = project ? `/projects/by-id/${encodeURIComponent(project.projectId)}/quick-links` : `${proj(String(req.params.key))}/quick-links`;
    relay(await callPeon(connOfRecord(c.record), "GET", path, { actor: c.operator.email }), res);
  }));
  router.post(`${wp}/projects/:key/quick-links`, withWorkspaceProject(async (req, res, c) => {
    if (!peonAdministratorOnly(res, c)) return;
    const key = String(req.params.key);
    const revision = await revisionedProject(c, key);
    if (!revision?.digest) return relay(revision?.current ?? { status: 404, ok: false, json: { error: "unknown project", code: "UNKNOWN_PROJECT" } }, res);
    const result = await callPeon(connOfRecord(c.record), "POST", `${revision.base}/quick-links`, { actor: c.operator.email, body: req.body, headers: { "Peon-Project-Digest": revision.digest }, requestId: req.header("Peon-Request-Id") || undefined });
    if (result.ok) await refreshQuickLinks(c, key);
    relay(result, res);
  }));
  router.patch(`${wp}/projects/:key/quick-links/:linkId`, withWorkspaceProject(async (req, res, c) => {
    if (!peonAdministratorOnly(res, c)) return;
    const key = String(req.params.key);
    const revision = await revisionedProject(c, key);
    if (!revision?.digest) return relay(revision?.current ?? { status: 404, ok: false, json: { error: "unknown project", code: "UNKNOWN_PROJECT" } }, res);
    const path = `${revision.base}/quick-links/${encodeURIComponent(String(req.params.linkId))}`;
    const result = await callPeon(connOfRecord(c.record), "PATCH", path, { actor: c.operator.email, body: req.body, headers: { "Peon-Project-Digest": revision.digest }, requestId: req.header("Peon-Request-Id") || undefined });
    if (result.ok) await refreshQuickLinks(c, key);
    relay(result, res);
  }));
  router.delete(`${wp}/projects/:key/quick-links/:linkId`, withWorkspaceProject(async (req, res, c) => {
    if (!peonAdministratorOnly(res, c)) return;
    const key = String(req.params.key);
    const revision = await revisionedProject(c, key);
    if (!revision?.digest) return relay(revision?.current ?? { status: 404, ok: false, json: { error: "unknown project", code: "UNKNOWN_PROJECT" } }, res);
    const path = `${revision.base}/quick-links/${encodeURIComponent(String(req.params.linkId))}`;
    const result = await callPeon(connOfRecord(c.record), "DELETE", path, { actor: c.operator.email, headers: { "Peon-Project-Digest": revision.digest }, requestId: req.header("Peon-Request-Id") || undefined });
    if (result.ok) await refreshQuickLinks(c, key);
    relay(result, res);
  }));
  router.get(`${wp}/projects/:key/settings`, withWorkspaceProject(async (req, res, c) => {
    const indexed = await getIndexedProject(c.record.peonId, String(req.params.key));
    const path = indexed ? `/projects/by-id/${encodeURIComponent(indexed.projectId)}/settings` : `${proj(String(req.params.key))}/settings`;
    relay(await callPeon(connOfRecord(c.record), "GET", path, { actor: c.operator.email }), res);
  }));
  router.get(`${wp}/projects/:key/members`, withWorkspaceProject(async (req, res, c) => {
    const key = String(req.params.key);
    const indexed = await getIndexedProject(c.record.peonId, key);
    if (!(await canManageProject(c.workspaceId, c.userId, c.role, c.record.peonId, key, indexed?.projectId))) {
      return res.status(403).json({ error: "project administrator access required", code: "FORBIDDEN" });
    }
    const [members, access] = await Promise.all([
      listMembers(c.workspaceId),
      listProjectMemberAccess(c.workspaceId, c.record.peonId, key, indexed?.projectId),
    ]);
    const byUser = new Map(access.map((item) => [item.userId, item]));
    res.json({ members: members.map((member) => ({
      ...member,
      access: byUser.get(member.userId)?.access ?? member.role === "owner",
      administrator: byUser.get(member.userId)?.administrator ?? false,
      peonAdministrator: byUser.get(member.userId)?.peonAdministrator ?? false,
    })) });
  }));
  // A project administrator may reset the password of a regular member; the
  // owner and self refusals live in adminResetMemberPassword.
  router.post(`${wp}/projects/:key/members/:userId/password-reset`, withWorkspaceProject(async (req, res, c) => {
    const key = String(req.params.key);
    const indexed = await getIndexedProject(c.record.peonId, key);
    if (!(await canManageProject(c.workspaceId, c.userId, c.role, c.record.peonId, key, indexed?.projectId))) {
      return res.status(403).json({ error: "project administrator access required", code: "FORBIDDEN" });
    }
    await answerMemberPasswordReset(req, res, c.workspaceId, c.userId, String(req.params.userId));
  }));
  router.put(`${wp}/projects/:key/members/:userId`, withWorkspaceProject(async (req, res, c) => {
    const key = String(req.params.key);
    const indexed = await getIndexedProject(c.record.peonId, key);
    if (!(await canManageProject(c.workspaceId, c.userId, c.role, c.record.peonId, key, indexed?.projectId))) {
      return res.status(403).json({ error: "project administrator access required", code: "FORBIDDEN" });
    }
    const userId = String(req.params.userId);
    const memberRole = await membership(c.workspaceId, userId);
    if (!memberRole) return res.status(404).json({ error: "not a member", code: "UNKNOWN_MEMBER" });
    if (memberRole === "owner") return res.status(409).json({ error: "owners always have full access", code: "OWNER_UNRESTRICTED" });
    if (typeof req.body?.access !== "boolean") return res.status(400).json({ error: "access must be boolean", code: "BAD_REQUEST" });
    if (!req.body.access && await canManageProject(c.workspaceId, userId, memberRole, c.record.peonId, key, indexed?.projectId)) {
      return res.status(409).json({ error: "project administrators always have project access", code: "PROJECT_ADMINISTRATOR" });
    }
    await setProjectMemberAccess({
      workspaceId: c.workspaceId,
      userId,
      peonId: c.record.peonId,
      projectKey: key,
      projectId: indexed?.projectId,
      enabled: req.body.access,
      grantedBy: c.userId,
    });
    res.json({ ok: true, access: req.body.access });
  }));
  router.patch(`${wp}/projects/:key/settings`, withWorkspaceProject(async (req, res, c) => {
    if (!peonAdministratorOnly(res, c)) return;
    const key = String(req.params.key);
    const revision = await revisionedProject(c, key);
    if (!revision?.digest) return relay(revision?.current ?? { status: 404, ok: false, json: { error: "unknown project", code: "UNKNOWN_PROJECT" } }, res);
    relay(await callPeon(connOfRecord(c.record), "PATCH", `${revision.base}/settings`, { actor: c.operator.email, body: req.body, headers: { "Peon-Project-Digest": revision.digest }, requestId: req.header("Peon-Request-Id") || undefined }), res);
  }));
  router.delete(`${wp}/projects/:key`, withWorkspaceProject(async (req, res, c) => {
    if (!peonAdministratorOnly(res, c)) return;
    const key = String(req.params.key);
    const revision = await revisionedProject(c, key);
    if (!revision?.digest) return relay(revision?.current ?? { status: 404, ok: false, json: { error: "unknown project", code: "UNKNOWN_PROJECT" } }, res);
    const result = await callPeon(connOfRecord(c.record), "DELETE", revision.base, { actor: c.operator.email, headers: { "Peon-Project-Digest": revision.digest }, requestId: req.header("Peon-Request-Id") || undefined });
    if (result.ok) await forgetDeletedProject(c, key, revision.indexed.projectId);
    relay(result, res);
  }));
  // Whether this Peon has sign-offs switched on, for every member: the menu
  // hides the Sign-offs view when it is off. Settings themselves stay owner-only.
  // A Peon too old to report the switch counts as off: its sign-offs are not
  // offered here until it is updated.
  router.get(`${wp}/signoffs-enabled`, withWorkspacePeon(async (_req, res, c) => {
    res.setHeader("Cache-Control", "no-store");
    const result = await callPeon(connOfRecord(c.record), "GET", "/settings", { actor: c.operator.email, timeoutMs: 10_000 });
    const value = result.ok && result.json && typeof result.json === "object"
      ? (result.json as { signoffsEnabled?: unknown }).signoffsEnabled
      : undefined;
    res.json({ enabled: value === true });
  }));
  // The same for project tasks: the Tasks view exists only while the Peon has
  // them switched on, and a Peon too old to report the switch has no task
  // routes at all, so it counts as off.
  // The projects that opted in to task files, narrowed to the ones the caller
  // may open; the Tasks sidebar lists only these.
  router.get(`${wp}/task-projects`, withWorkspacePeon(async (_req, res, c) => {
    res.setHeader("Cache-Control", "no-store");
    const result = await callPeon(connOfRecord(c.record), "GET", "/tasks/projects", { actor: c.operator.email, timeoutMs: 10_000 });
    if (!result.ok || !result.json || typeof result.json !== "object") return relay(result, res);
    const rows = Array.isArray((result.json as { projects?: unknown }).projects) ? (result.json as { projects: unknown[] }).projects : [];
    const projects: { projectId: string; key: string; total?: number; open?: number }[] = [];
    const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
    for (const row of rows) {
      const { projectId, key, total, open } = (row ?? {}) as { projectId?: unknown; key?: unknown; total?: unknown; open?: unknown };
      if (typeof projectId !== "string" || typeof key !== "string") continue;
      if (!(await canAccessProject(c.workspaceId, c.userId, c.role, c.record.peonId, key, projectId))) continue;
      // Counts are absent on a Peon from before they were reported.
      projects.push({ projectId, key, total: count(total), open: count(open) });
    }
    res.json({ projects });
  }));
  router.get(`${wp}/tasks-enabled`, withWorkspacePeon(async (_req, res, c) => {
    res.setHeader("Cache-Control", "no-store");
    const result = await callPeon(connOfRecord(c.record), "GET", "/settings", { actor: c.operator.email, timeoutMs: 10_000 });
    const value = result.ok && result.json && typeof result.json === "object"
      ? (result.json as { tasksEnabled?: unknown }).tasksEnabled
      : undefined;
    res.json({ enabled: value === true });
  }));
  router.get(`${wp}/settings`, withWorkspacePeon(async (_req, res, c) => {
    if (!ownerOnly(res, c.role)) return;
    relay(await callPeon(connOfRecord(c.record), "GET", "/settings", { actor: c.operator.email }), res);
  }));
  router.patch(`${wp}/settings`, withWorkspacePeon(async (req, res, c) => {
    if (!ownerOnly(res, c.role)) return;
    const current = await callPeon(connOfRecord(c.record), "GET", "/settings", { actor: c.operator.email });
    if (!current.ok || !current.json || typeof current.json !== "object") return relay(current, res);
    const configuration = (current.json as { configuration?: unknown }).configuration;
    if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) {
      return res.status(502).json({ error: "Peon settings response has no revision fence", code: "INVALID_PEON_RESPONSE" });
    }
    const identity = configuration as { epoch?: unknown; revision?: unknown; digest?: unknown };
    if (typeof identity.epoch !== "string" || !Number.isSafeInteger(identity.revision)
      || typeof identity.digest !== "string" || !/^[0-9a-f]{64}$/.test(identity.digest)) {
      return res.status(502).json({ error: "Peon settings response has an invalid revision fence", code: "INVALID_PEON_RESPONSE" });
    }
    const result = await callPeon(connOfRecord(c.record), "PATCH", "/settings", {
      actor: c.operator.email,
      body: req.body,
      requestId: req.header("Peon-Request-Id") || undefined,
      headers: {
        "Peon-Configuration-Epoch": identity.epoch,
        "Peon-Configuration-Revision": String(identity.revision),
        "Peon-Configuration-Digest": identity.digest,
      },
    });
    if (result.ok && result.json && typeof result.json === "object") {
      const body = result.json as { name?: unknown; configuration?: { revision?: unknown }; };
      if (typeof body.name === "string" && body.name.trim()) await registry.updateName(c.record.peonId, body.name.trim());
      await appendEvent({
        workspaceId: c.workspaceId,
        peonId: c.record.peonId,
        kind: "configuration",
        payload: {
          operation: "daemon.configuration.changed",
          peonId: c.record.peonId,
          revision: body.configuration?.revision,
          updatedAt: Date.now(),
        },
      }).catch((error) => {
        // The Peon has already committed the fenced HTTP mutation. Never turn
        // that success into a retryable 5xx that could mislead the caller.
        console.warn("configuration invalidation publish failed:", error instanceof Error ? error.message : String(error));
      });
    }
    relay(result, res);
  }));
  router.get(`${wp}/stats`, withWorkspacePeon(async (req, res, c) => {
    const period = typeof req.query.period === "string" ? req.query.period : "";
    relay(await callPeon(
      connOfRecord(c.record),
      "GET",
      `/stats${period ? `?period=${encodeURIComponent(period)}` : ""}`,
      { actor: c.operator.email },
    ), res);
  }));
  router.get(`${wp}/resources`, withWorkspacePeon(async (_req, res, c) => {
    relay(await callPeon(connOfRecord(c.record), "GET", "/resources", { actor: c.operator.email }), res);
  }));
  router.get(`${wp}/analytics`, withWorkspacePeon(async (req, res, c) => {
    const suffix = new URLSearchParams(req.query as Record<string, string>).toString();
    relay(await callPeon(
      connOfRecord(c.record),
      "GET",
      `/analytics${suffix ? `?${suffix}` : ""}`,
      { actor: c.operator.email },
    ), res);
  }));
  // Keep provider quota probes on separate requests. Some provider CLIs can be
  // slow or unavailable, and neither should hold up the other provider (or the
  // recorded /stats response).
  router.get(`${wp}/quota/:provider`, withWorkspacePeon(async (req, res, c) => {
    const provider = String(req.params.provider);
    if (!PROVIDER_SLUG.test(provider)) {
      return res.status(404).json({ error: "unknown quota provider", code: "UNKNOWN_PROVIDER" });
    }
    const refresh = req.query.refresh === "1" ? "?refresh=1" : "";
    relay(await callPeon(
      connOfRecord(c.record),
      "GET",
      `/quota/${provider}${refresh}`,
      { actor: c.operator.email },
    ), res);
  }));
  // Capability discovery is provider-scoped for the same reason as quota:
  // either CLI may be slow, so callers must be able to fetch them independently.
  router.get(`${wp}/capabilities/:provider`, withWorkspacePeon(async (req, res, c) => {
    const provider = String(req.params.provider);
    if (!PROVIDER_SLUG.test(provider)) {
      return res.status(404).json({ error: "unknown capabilities provider", code: "UNKNOWN_PROVIDER" });
    }
    const refresh = req.query.refresh === "1" ? "?refresh=1" : "";
    relay(await callPeon(
      connOfRecord(c.record),
      "GET",
      `/capabilities/${provider}${refresh}`,
      { actor: c.operator.email },
    ), res);
  }));

  // Express's named wildcard does not match an empty path, so expose the root
  // listing explicitly for filesystem pickers before the nested transfer route.
  router.get(`${wp}/files`, withWorkspacePeon((req, res, c) => proxyFileDownload(connOfRecord(c.record), [], req, res, c.operator.email)));
  // A transcript attachment carries the Peon's absolute path, so `/files/` can
  // be asked for one (`/files//tmp/peon-files/...`). Resolve it against the
  // Peon's file transfer root before proxying; see peonFileSandbox.ts.
  router.get(`${wp}/files/{*rest}`, withWorkspacePeon(async (req, res, c) => {
    const conn = connOfRecord(c.record);
    let segments: string[];
    try {
      segments = await resolveSandboxSegments(conn, restSegments(req), c.operator.email);
    } catch (err) {
      if (!(err instanceof FileSandboxError)) throw err;
      return res.status(err.status).json(auditSafeFileErrorBody(err));
    }
    return proxyFileDownload(conn, segments, req, res, c.operator.email);
  }));
  router.put(`${wp}/files/{*rest}`, withWorkspacePeon(async (req, res, c) => {
    const segments = restSegments(req);
    return proxyFileUpload(connOfRecord(c.record), segments, req, res, c.operator.email);
  }));

  // Read a message attachment by the path its transcript event carries. That
  // path is absolute for every message a client did not just send itself, so
  // this is the surface a client uses instead of guessing the sandbox layout.
  router.get(`${wp}/attachments`, withWorkspacePeon(async (req, res, c) => {
    const conn = connOfRecord(c.record);
    const rawPath = typeof req.query.path === "string" ? req.query.path.trim() : "";
    if (!rawPath) return res.status(400).json({ error: "path query parameter is required", code: "BAD_REQUEST" });
    let segments: string[];
    try {
      segments = await resolveAttachmentPath(conn, req.query.path, c.operator.email);
    } catch (err) {
      if (!(err instanceof FileSandboxError)) throw err;
      return res.status(err.status).json(auditSafeFileErrorBody(err));
    }
    return proxyGet(conn, `/files/${segments.map(encodeURIComponent).join("/")}`, req, res, c.operator.email);
  }));

  // Read-only project file browse. Directory listings always use the
  // authenticated Fleet HTTP API, for both listings and file bodies.
  router.get(`${wp}/projects/:key/files/{*rest}`, withWorkspaceProject(async (req, res, c) => {
    const key = String(req.params.key);
    const segments = restSegments(req);
    const rest = segments.map(encodeURIComponent).join("/");
    const qs = projectFileProxyQuery(req.originalUrl);
    proxyGet(connOfRecord(c.record), `/projects/${encodeURIComponent(key)}/files/${rest}${qs}`, req, res, c.operator.email);
  }));
  router.put(`${wp}/projects/:key/files/{*rest}`, withWorkspaceProject(async (req, res, c) => {
    const rest = restSegments(req).map(encodeURIComponent).join("/");
    // Only the folder-upload hint travels with an upload; every other query
    // parameter stays a browser concern and is not relayed.
    const parents = req.query.parents !== undefined ? "?parents=1" : "";
    return proxyUpload(connOfRecord(c.record), `/projects/${encodeURIComponent(String(req.params.key))}/files/${rest}${parents}`, req, res, c.operator.email);
  }));
  router.patch(`${wp}/projects/:key/files/{*rest}`, withWorkspaceProject(async (req, res, c) => {
    const rest = restSegments(req).map(encodeURIComponent).join("/");
    relay(await callPeon(connOfRecord(c.record), "PATCH", `/projects/${encodeURIComponent(String(req.params.key))}/files/${rest}`, { actor: c.operator.email, body: req.body }), res);
  }));
  router.delete(`${wp}/projects/:key/files/{*rest}`, withWorkspaceProject(async (req, res, c) => {
    const rest = restSegments(req).map(encodeURIComponent).join("/");
    relay(await callPeon(connOfRecord(c.record), "DELETE", `/projects/${encodeURIComponent(String(req.params.key))}/files/${rest}`, { actor: c.operator.email }), res);
  }));
}
