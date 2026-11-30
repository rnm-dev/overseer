import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { Check, ChevronRight, Crown, FolderKanban, Lock, Search, Server } from "lucide-react";
import { api, json } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { Avatar } from "../../shared/Avatar";
import { Breadcrumbs, type Crumb } from "../../shared/Breadcrumbs";
import { Button, Card, StatusDot } from "../../shared/ui";
import { useWorkspace } from "./workspace";

// Member access as pages: the member's Peons, then one Peon's level and
// projects. A Peon administrator (docs/project-administration.md) reaches every
// project on that Peon, but not its settings.

export interface ResourceAccess {
  peonIds: string[];
  projects: { peonId: string; projectKey: string; projectId?: string | null }[];
  administratorPeonIds?: string[];
}

interface AccessMember {
  userId: string;
  email: string;
  githubLogin: string | null;
  avatarUrl: string | null;
  role: "owner" | "member";
}

interface AccessPeon {
  peonId: string;
  name: string | null;
  online: boolean;
}

type Project = { key: string; projectId?: string | null };
type Level = "none" | "projects" | "admin";

const levelOf = (access: ResourceAccess, peonId: string): Level =>
  access.administratorPeonIds?.includes(peonId) ? "admin" : access.peonIds.includes(peonId) ? "projects" : "none";

const memberName = (member: AccessMember) => member.githubLogin ? `@${member.githubLogin}` : member.email;
const peonName = (peon: AccessPeon) => peon.name || peon.peonId;

const accessPath = (workspaceId: string, userId: string) =>
  `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}/access`;

async function loadProjects(workspaceId: string, peonId: string): Promise<Project[]> {
  try {
    const result = await api<{ projects?: Project[] }>(`/workspaces/${workspaceId}/peons/${encodeURIComponent(peonId)}/projects`);
    return result.projects ?? [];
  } catch {
    return [];
  }
}

interface Loaded {
  member: AccessMember;
  access: ResourceAccess;
  peons: AccessPeon[];
}

function useMemberAccess(workspaceId: string, userId: string) {
  const t = useT();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    Promise.all([
      api<{ members: AccessMember[] }>(`/workspaces/${workspaceId}/members`),
      api<{ access: ResourceAccess }>(`/workspaces/${workspaceId}/members/${encodeURIComponent(userId)}/access`),
      api<{ peons: AccessPeon[] }>(`/workspaces/${workspaceId}/peons`),
    ]).then(([members, access, peons]) => {
      if (!alive) return;
      const member = members.members.find((item) => item.userId === userId);
      if (!member) return setError(t("members.accessLoadFailed"));
      setData({ member, access: { ...access.access, administratorPeonIds: access.access.administratorPeonIds ?? [] }, peons: peons.peons });
    }).catch((err) => alive && setError(err instanceof Error ? err.message : t("members.accessLoadFailed")));
    return () => { alive = false; };
  }, [workspaceId, userId, t]);
  return { data, error };
}

function useOwnerGate(workspaceId: string) {
  const { workspaces, ready } = useWorkspace();
  const workspace = workspaces.find((item) => item.id === workspaceId);
  return { ready, workspace, allowed: workspace?.role === "owner" };
}

function PageShell({ crumbs, children }: { crumbs: Crumb[]; children: React.ReactNode }) {
  return (
    <div className="min-h-screen px-4 pb-24 pt-5 sm:px-6 sm:pt-8">
      <div className="mx-auto max-w-3xl">
        <Breadcrumbs items={crumbs} className="mb-6" />
        {children}
      </div>
    </div>
  );
}

function Loading({ error }: { error: string | null }) {
  return error
    ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger/5 px-4 py-3 font-mono text-xs text-danger">⚠ {error}</p>
    : <div className="grid min-h-40 place-items-center"><div className="loading-spinner" /></div>;
}

// ---------------------------------------------------------------------------
// The member's Peons

export function MemberAccess() {
  const t = useT();
  const { workspaceId = "", userId = "" } = useParams();
  const { ready, workspace, allowed } = useOwnerGate(workspaceId);
  const { data, error } = useMemberAccess(workspaceId, userId);
  const [projectTotals, setProjectTotals] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!data || data.member.role === "owner") return;
    let alive = true;
    void Promise.all(data.peons.map(async (peon) => [peon.peonId, (await loadProjects(workspaceId, peon.peonId)).length] as const))
      .then((entries) => alive && setProjectTotals(Object.fromEntries(entries)));
    return () => { alive = false; };
  }, [data, workspaceId]);

  if (ready && !allowed) return <Navigate to="/" replace />;
  const membersPath = `/workspaces/${encodeURIComponent(workspaceId)}/members`;
  const crumbs: Crumb[] = [
    { label: workspace?.name ?? t("section.members"), to: `/workspaces/${encodeURIComponent(workspaceId)}` },
    { label: t("members.title"), to: membersPath },
    { label: data ? memberName(data.member) : "…" },
  ];

  return (
    <PageShell crumbs={crumbs}>
      {!data ? <Loading error={error} /> : (
        <>
          <header className="mb-7 flex items-center gap-4">
            <Avatar src={data.member.avatarUrl} label={data.member.githubLogin || data.member.email} size="xl" className="border-edge-strong" />
            <div className="min-w-0">
              <h1 className="truncate font-display text-2xl font-bold tracking-tight text-ink">{memberName(data.member)}</h1>
              <p className="mt-1 font-body text-sm text-ink-muted">{t("members.accessListHint")}</p>
            </div>
          </header>

          {data.member.role === "owner" ? (
            <p className="font-body text-sm text-ink-muted">{t("members.ownerUnrestricted")}</p>
          ) : data.peons.length === 0 ? (
            <p className="font-mono text-xs text-ink-faint">{t("members.noPeons")}</p>
          ) : (
            <Card className="overflow-hidden">
              <ul className="divide-y divide-edge">
                {data.peons.map((peon) => {
                  const level = levelOf(data.access, peon.peonId);
                  const chosen = data.access.projects.filter((item) => item.peonId === peon.peonId).length;
                  const total = projectTotals[peon.peonId];
                  return (
                    <li key={peon.peonId}>
                      <Link to={`${accessPath(workspaceId, userId)}/${encodeURIComponent(peon.peonId)}`} className="flex items-center gap-3 px-5 py-4 transition-colors hover-wash">
                        <Server size={16} className="flex-none text-ink-faint" aria-hidden />
                        <span className="min-w-0 truncate font-display text-sm font-semibold text-ink">{peonName(peon)}</span>
                        <StatusDot state={peon.online ? "on" : "off"} />
                        <span className={`ml-auto flex items-center gap-1.5 whitespace-nowrap font-mono text-xs ${level === "admin" ? "text-accent-strong" : level === "projects" ? "text-ink-muted" : "text-ink-faint"}`}>
                          {level === "admin" && <><Crown size={13} aria-hidden />{t("members.level.admin")}</>}
                          {level === "projects" && <><FolderKanban size={13} aria-hidden />{!total ? t("members.projectsChosen", { n: chosen }) : t("members.projectsSelected", { n: chosen, total })}</>}
                          {level === "none" && <><Lock size={13} aria-hidden />{t("members.level.none")}</>}
                        </span>
                        <ChevronRight size={16} className="flex-none text-ink-faint" aria-hidden />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </>
      )}
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// One Peon: the level, then its projects or what an administrator may do

export function MemberPeonAccess() {
  const t = useT();
  const navigate = useNavigate();
  const { workspaceId = "", userId = "", peonId = "" } = useParams();
  const { ready, workspace, allowed } = useOwnerGate(workspaceId);
  const { data, error } = useMemberAccess(workspaceId, userId);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [level, setLevel] = useState<Level>("none");
  const [chosen, setChosen] = useState<Project[]>([]);
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadProjects(workspaceId, peonId).then((items) => alive && setProjects(items));
    return () => { alive = false; };
  }, [workspaceId, peonId]);

  useEffect(() => {
    if (!data) return;
    setLevel(levelOf(data.access, peonId));
    setChosen(data.access.projects.filter((item) => item.peonId === peonId).map((item) => ({ key: item.projectKey, projectId: item.projectId ?? null })));
  }, [data, peonId]);

  if (ready && !allowed) return <Navigate to="/" replace />;
  const peon = data?.peons.find((item) => item.peonId === peonId);
  const back = accessPath(workspaceId, userId);
  const crumbs: Crumb[] = [
    { label: workspace?.name ?? t("section.members"), to: `/workspaces/${encodeURIComponent(workspaceId)}` },
    { label: t("members.title"), to: `/workspaces/${encodeURIComponent(workspaceId)}/members` },
    { label: data ? memberName(data.member) : "…", to: back },
    { label: peon ? peonName(peon) : "…" },
  ];
  if (data && !peon) return <PageShell crumbs={crumbs}><Loading error={t("members.peonNotFound")} /></PageShell>;
  if (data?.member.role === "owner") return <PageShell crumbs={crumbs}><p className="font-body text-sm text-ink-muted">{t("members.ownerUnrestricted")}</p></PageShell>;

  const isChosen = (project: Project) => chosen.some((item) => project.projectId ? item.projectId === project.projectId : item.key === project.key);
  const toggle = (targets: Project[], on: boolean) => setChosen((current) => {
    const rest = current.filter((item) => !targets.some((project) => project.projectId ? item.projectId === project.projectId : item.key === project.key));
    return on ? [...rest, ...targets] : rest;
  });
  const visible = (projects ?? []).filter((project) => project.key.toLowerCase().includes(filter.trim().toLowerCase()));
  const allVisibleOn = visible.length > 0 && visible.every(isChosen);

  const initialLevel = data ? levelOf(data.access, peonId) : "none";
  const initialChosen = data ? data.access.projects.filter((item) => item.peonId === peonId).map((item) => item.projectId ?? `key:${item.projectKey}`).sort().join("\0") : "";
  const currentChosen = chosen.map((item) => item.projectId ?? `key:${item.key}`).sort().join("\0");
  const dirty = level !== initialLevel || (level === "projects" && currentChosen !== initialChosen);

  async function save() {
    if (!data || saving) return;
    setSaving(true);
    setSaveError(null);
    // Only this Peon's rows change; every other grant is sent back as loaded.
    const others = data.access.projects.filter((item) => item.peonId !== peonId);
    const next: ResourceAccess = {
      peonIds: [...data.access.peonIds.filter((id) => id !== peonId), ...(level === "none" ? [] : [peonId])],
      projects: level === "projects" ? [...others, ...chosen.map((project) => ({ peonId, projectKey: project.key, projectId: project.projectId ?? null }))] : level === "none" ? others : data.access.projects,
      administratorPeonIds: [...(data.access.administratorPeonIds ?? []).filter((id) => id !== peonId), ...(level === "admin" ? [peonId] : [])],
    };
    try {
      await api(`/workspaces/${workspaceId}/members/${encodeURIComponent(userId)}/access`, { ...json(next), method: "PUT" });
      navigate(back);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t("members.accessSaveFailed"));
      setSaving(false);
    }
  }

  const options: { value: Level; icon: typeof Lock; title: string; hint: string }[] = [
    { value: "none", icon: Lock, title: t("members.level.none"), hint: t("members.level.none.hint") },
    { value: "projects", icon: FolderKanban, title: t("members.level.projects"), hint: t("members.level.projects.hint") },
    { value: "admin", icon: Crown, title: t("members.level.admin"), hint: t("members.level.admin.hint") },
  ];

  return (
    <PageShell crumbs={crumbs}>
      {!data || !peon ? <Loading error={error} /> : (
        <>
          <header className="mb-7">
            <div className="flex items-center gap-2.5">
              <Server size={20} className="text-ink-faint" aria-hidden />
              <h1 className="truncate font-display text-2xl font-bold tracking-tight text-ink">{peonName(peon)}</h1>
              <StatusDot state={peon.online ? "on" : "off"} />
            </div>
            <p className="mt-1.5 font-body text-sm text-ink-muted">{t("members.peonAccessFor", { name: memberName(data.member) })}</p>
          </header>

          <Card className="overflow-hidden">
            <div role="radiogroup" aria-label={t("members.levelFor", { name: peonName(peon) })} className="divide-y divide-edge">
              {options.map(({ value, icon: Icon, title, hint }) => {
                const active = level === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setLevel(value)}
                    className={`flex w-full items-start gap-3.5 px-5 py-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60 ${active ? "bg-accent/[0.06]" : "hover-wash"}`}
                  >
                    <span aria-hidden className={`mt-0.5 grid size-4 flex-none place-items-center rounded-full border ${active ? "border-accent" : "border-edge-strong"}`}>
                      {active && <span className="size-2 rounded-full bg-accent" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`flex items-center gap-2 font-display text-sm font-semibold ${active ? "text-ink" : "text-ink-muted"}`}>
                        <Icon size={14} className={active && value === "admin" ? "text-accent" : "text-ink-faint"} aria-hidden />{title}
                      </span>
                      <span className="mt-0.5 block font-body text-xs leading-relaxed text-ink-faint">{hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>

          {level === "projects" && (
            <section className="mt-8">
              <div className="mb-3 flex items-baseline gap-3">
                <h2 className="font-display text-sm font-semibold text-ink">{t("peon.tab.projects")}</h2>
                {projects && projects.length > 0 && (
                  <p className="flex items-center gap-2 font-mono text-[0.68rem] text-ink-faint">
                    {t("members.projectsSelected", { n: (projects ?? []).filter(isChosen).length, total: projects.length })}
                    <span aria-hidden>·</span>
                    <button type="button" className="text-ink-muted underline-offset-2 hover:text-ink hover:underline disabled:opacity-40" disabled={visible.length === 0} onClick={() => toggle(visible, !allVisibleOn)}>
                      {allVisibleOn ? t("members.selectNone") : t("members.selectAll")}
                    </button>
                  </p>
                )}
              </div>
              {projects === null ? <div className="loading-spinner" /> : projects.length === 0 ? (
                <p className="font-mono text-xs text-ink-faint">{peon.online ? t("peon.projects.empty") : t("members.peonOfflineProjects")}</p>
              ) : (
                <>
                  {projects.length > 6 && (
                    <label className="mb-3 flex items-center gap-2 border-b border-edge pb-2 text-ink-faint focus-within:border-accent/50 focus-within:text-ink">
                      <Search size={14} aria-hidden />
                      <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("members.findProject")} className="min-w-0 flex-1 bg-transparent font-body text-sm text-ink outline-none placeholder:text-ink-faint" />
                    </label>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {visible.map((project) => {
                      const on = isChosen(project);
                      return (
                        <button
                          key={project.projectId ?? project.key}
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          onClick={() => toggle([project], !on)}
                          className={`inline-flex h-8 max-w-full items-center gap-1.5 rounded-full px-3.5 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${on ? "bg-accent/15 text-accent-strong" : "bg-ink/[0.05] text-ink-muted hover:bg-ink/10 hover:text-ink"}`}
                        >
                          {on && <Check size={12} aria-hidden />}
                          <span className="truncate">{project.key}</span>
                        </button>
                      );
                    })}
                    {visible.length === 0 && <p className="font-mono text-xs text-ink-faint">{t("members.noProjectMatch")}</p>}
                  </div>
                </>
              )}
            </section>
          )}

          {level === "admin" && (
            <section className="mt-8 grid gap-6 sm:grid-cols-2">
              <div>
                <h2 className="mb-2.5 font-display text-sm font-semibold text-ink">{t("members.admin.can")}</h2>
                <ul className="space-y-2 font-body text-sm text-ink-muted">
                  {(["members.admin.can.projects", "members.admin.can.manage", "members.admin.can.create"] as const).map((key) => (
                    <li key={key} className="flex gap-2.5"><Check size={15} className="mt-0.5 flex-none text-accent" aria-hidden />{t(key)}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h2 className="mb-2.5 font-display text-sm font-semibold text-ink-muted">{t("members.admin.cannot")}</h2>
                <ul className="space-y-2 font-body text-sm text-ink-faint">
                  {(["members.admin.cannot.settings", "members.admin.cannot.infra", "members.admin.cannot.people"] as const).map((key) => (
                    <li key={key} className="flex gap-2.5"><Lock size={15} className="mt-0.5 flex-none" aria-hidden />{t(key)}</li>
                  ))}
                </ul>
              </div>
            </section>
          )}

          {saveError && <p role="alert" className="mt-6 font-mono text-xs text-danger">⚠ {saveError}</p>}
          <div className="mt-10 flex justify-end gap-2 border-t border-edge pt-5">
            <Button variant="secondary" onClick={() => navigate(back)} disabled={saving}>{t("action.cancel")}</Button>
            <Button onClick={() => void save()} disabled={!dirty || saving}>{saving ? t("peon.settings.saving") : t("members.saveAccess")}</Button>
          </div>
        </>
      )}
    </PageShell>
  );
}
