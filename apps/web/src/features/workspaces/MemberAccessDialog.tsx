import { useEffect, useState } from "react";
import { Check, Crown, FolderKanban, Lock, Search, Server } from "lucide-react";
import { api, json } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { Avatar } from "../../shared/Avatar";
import { Button, Dialog, StatusDot } from "../../shared/ui";

export interface ResourceAccess {
  peonIds: string[];
  projects: { peonId: string; projectKey: string; projectId?: string | null }[];
  administratorPeonIds?: string[];
}

interface AccessPeon {
  peonId: string;
  name: string | null;
  online: boolean;
  projects: { key: string; projectId?: string | null }[];
}

export interface AccessMember {
  userId: string;
  email: string;
  githubLogin: string | null;
  avatarUrl: string | null;
}

// One level per Peon. "admin" is a Peon administrator
// (docs/project-administration.md): every project there, not its settings.
type Level = "none" | "projects" | "admin";

const sameProject = (item: ResourceAccess["projects"][number], peonId: string, project: { key: string; projectId?: string | null }) =>
  item.peonId === peonId && (project.projectId ? item.projectId === project.projectId : item.projectKey === project.key);

const fingerprint = (access: ResourceAccess) => JSON.stringify([
  [...access.peonIds].sort(),
  access.projects.map((item) => `${item.peonId}\0${item.projectId ?? `key:${item.projectKey}`}`).sort(),
  [...(access.administratorPeonIds ?? [])].sort(),
]);

export function MemberAccessDialog({ workspaceId, member, onClose }: { workspaceId: string; member: AccessMember; onClose: () => void }) {
  const t = useT();
  const name = member.githubLogin ? `@${member.githubLogin}` : member.email;
  const endpoint = `/workspaces/${workspaceId}/members/${encodeURIComponent(member.userId)}/access`;
  const [peons, setPeons] = useState<AccessPeon[] | null>(null);
  const [access, setAccess] = useState<ResourceAccess | null>(null);
  const [initial, setInitial] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [accessResult, peonResult] = await Promise.all([
        api<{ access: ResourceAccess }>(endpoint),
        api<{ peons: Omit<AccessPeon, "projects">[] }>(`/workspaces/${workspaceId}/peons`),
      ]);
      const withProjects = await Promise.all(peonResult.peons.map(async (peon) => {
        try {
          const result = await api<{ projects: { key: string; projectId?: string | null }[] }>(`/workspaces/${workspaceId}/peons/${encodeURIComponent(peon.peonId)}/projects`);
          return { ...peon, projects: result.projects ?? [] };
        } catch {
          return { ...peon, projects: [] };
        }
      }));
      if (!alive) return;
      const loaded = { ...accessResult.access, administratorPeonIds: accessResult.access.administratorPeonIds ?? [] };
      setAccess(loaded);
      setInitial(fingerprint(loaded));
      setPeons(withProjects);
    })().catch((err) => alive && setError(err instanceof Error ? err.message : t("members.accessLoadFailed")));
    return () => { alive = false; };
  }, [endpoint, workspaceId, t]);

  const levelOf = (peonId: string): Level => {
    if (!access?.peonIds.includes(peonId) && !access?.administratorPeonIds?.includes(peonId)) return "none";
    return access.administratorPeonIds?.includes(peonId) ? "admin" : "projects";
  };

  function setLevel(peonId: string, level: Level) {
    setAccess((current) => {
      if (!current) return current;
      const peonIds = current.peonIds.filter((id) => id !== peonId);
      const administratorPeonIds = (current.administratorPeonIds ?? []).filter((id) => id !== peonId);
      // Project picks survive a trip through "admin", so switching back does
      // not lose them; "none" clears them, as the server would.
      const projects = level === "none" ? current.projects.filter((item) => item.peonId !== peonId) : current.projects;
      return {
        peonIds: level === "none" ? peonIds : [...peonIds, peonId],
        projects,
        administratorPeonIds: level === "admin" ? [...administratorPeonIds, peonId] : administratorPeonIds,
      };
    });
  }

  function setProjects(peonId: string, targets: AccessPeon["projects"], enabled: boolean) {
    setAccess((current) => {
      if (!current) return current;
      const rest = current.projects.filter((item) => !targets.some((project) => sameProject(item, peonId, project)));
      return {
        ...current,
        projects: enabled ? [...rest, ...targets.map((project) => ({ peonId, projectKey: project.key, projectId: project.projectId ?? null }))] : rest,
      };
    });
  }

  const dirty = !!access && fingerprint(access) !== initial;
  const summary = access && peons ? {
    reachable: peons.filter((peon) => levelOf(peon.peonId) !== "none").length,
    admin: peons.filter((peon) => levelOf(peon.peonId) === "admin").length,
  } : null;

  async function save() {
    if (!access || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api(endpoint, { ...json(access), method: "PUT" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("members.accessSaveFailed"));
      setSaving(false);
    }
  }

  return (
    <Dialog
      size="lg"
      dismissible={!saving}
      onClose={onClose}
      title={<span className="flex min-w-0 items-center gap-3">
        <Avatar src={member.avatarUrl} label={member.githubLogin || member.email} size="lg" className="border-edge-strong" />
        <span className="min-w-0">
          <span className="block truncate">{t("members.accessFor", { name })}</span>
          <span className="mt-0.5 block font-body text-xs font-normal tracking-normal text-ink-muted">{t("members.accessHint")}</span>
        </span>
      </span>}
    >
      {!peons || !access ? (
        error ? <p role="alert" className="font-mono text-xs text-danger">⚠ {error}</p> : <div className="grid min-h-40 place-items-center"><div className="loading-spinner" /></div>
      ) : peons.length === 0 ? (
        <p className="py-8 text-center font-mono text-xs text-ink-faint">{t("members.noPeons")}</p>
      ) : (
        <div className="-mx-1 divide-y divide-edge/70">
          {peons.map((peon) => (
            <PeonAccessCard
              key={peon.peonId}
              peon={peon}
              level={levelOf(peon.peonId)}
              isChecked={(project) => access.projects.some((item) => sameProject(item, peon.peonId, project))}
              onLevel={(level) => setLevel(peon.peonId, level)}
              onProjects={(targets, enabled) => setProjects(peon.peonId, targets, enabled)}
            />
          ))}
        </div>
      )}

      {error && peons && <p role="alert" className="mt-4 font-mono text-xs text-danger">⚠ {error}</p>}
      <div className="sticky -bottom-6 -mx-6 mt-5 flex flex-col gap-3 border-t border-edge bg-surface-raised/95 px-6 py-4 backdrop-blur sm:flex-row sm:items-center">
        <p className="min-w-0 flex-1 font-mono text-[0.68rem] text-ink-faint">
          {summary && t("members.accessSummary", { peons: summary.reachable, admin: summary.admin })}
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>{t("action.cancel")}</Button>
          <Button onClick={() => void save()} disabled={!dirty || saving}>{saving ? t("peon.settings.saving") : t("members.saveAccess")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

function PeonAccessCard({ peon, level, isChecked, onLevel, onProjects }: {
  peon: AccessPeon;
  level: Level;
  isChecked: (project: AccessPeon["projects"][number]) => boolean;
  onLevel: (level: Level) => void;
  onProjects: (projects: AccessPeon["projects"], enabled: boolean) => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState("");
  const options: { value: Level; label: string; icon: typeof Lock }[] = [
    { value: "none", label: t("members.level.none"), icon: Lock },
    { value: "projects", label: t("members.level.projects"), icon: FolderKanban },
    { value: "admin", label: t("members.level.admin"), icon: Crown },
  ];
  const visible = peon.projects.filter((project) => project.key.toLowerCase().includes(filter.trim().toLowerCase()));
  const selected = peon.projects.filter(isChecked).length;
  const allVisibleOn = visible.length > 0 && visible.every(isChecked);

  return (
    <section className="px-1 py-3.5">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Server size={15} className="flex-none text-ink-faint" aria-hidden />
          <span className="truncate font-display text-sm font-semibold text-ink">{peon.name || peon.peonId}</span>
          <StatusDot state={peon.online ? "on" : "off"} />
        </div>
        <div role="radiogroup" aria-label={t("members.levelFor", { name: peon.name || peon.peonId })} className="grid grid-cols-3 rounded-lg bg-ink/[0.06] p-0.5">
          {options.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={level === value}
              onClick={() => onLevel(value)}
              className={`flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 font-display text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${level === value ? value === "admin" ? "bg-accent/15 text-accent-strong" : "bg-surface-raised text-ink shadow-sm" : "text-ink-faint hover:text-ink"}`}
            >
              <Icon size={13} aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </div>

      {level === "projects" && (
        <div className="mt-3 pl-[1.6rem]">
          {peon.projects.length === 0 ? (
            <p className="font-mono text-[0.68rem] text-ink-faint">{t("peon.projects.empty")}</p>
          ) : (
            <>
              {peon.projects.length > 6 && (
                <label className="mb-2.5 flex items-center gap-2 border-b border-edge/70 pb-1.5 text-ink-faint focus-within:border-accent/50 focus-within:text-ink">
                  <Search size={13} aria-hidden />
                  <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("members.findProject")} className="min-w-0 flex-1 bg-transparent font-body text-xs text-ink outline-none placeholder:text-ink-faint" />
                </label>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {visible.map((project) => {
                  const checked = isChecked(project);
                  return (
                    <button
                      key={project.projectId ?? project.key}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => onProjects([project], !checked)}
                      className={`inline-flex h-7 max-w-full items-center gap-1.5 rounded-full px-3 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${checked ? "bg-accent/15 text-accent-strong" : "bg-ink/[0.05] text-ink-muted hover:bg-ink/10 hover:text-ink"}`}
                    >
                      {checked && <Check size={12} aria-hidden />}
                      <span className="truncate">{project.key}</span>
                    </button>
                  );
                })}
                {visible.length === 0 && <p className="font-mono text-[0.68rem] text-ink-faint">{t("members.noProjectMatch")}</p>}
              </div>
              <p className="mt-2 flex items-center gap-2 font-mono text-[0.65rem] text-ink-faint">
                {t("members.projectsSelected", { n: selected, total: peon.projects.length })}
                <span aria-hidden>·</span>
                <button type="button" className="text-ink-muted underline-offset-2 transition-colors hover:text-ink hover:underline disabled:opacity-40" disabled={visible.length === 0} onClick={() => onProjects(visible, !allVisibleOn)}>
                  {allVisibleOn ? t("members.selectNone") : t("members.selectAll")}
                </button>
              </p>
            </>
          )}
        </div>
      )}

      {level === "admin" && (
        <div className="mt-3 grid gap-x-6 gap-y-1.5 pl-[1.6rem] font-body text-xs text-ink-muted sm:grid-cols-2">
          <ul className="space-y-1.5">
            {(["members.admin.can.projects", "members.admin.can.manage", "members.admin.can.create"] as const).map((key) => (
              <li key={key} className="flex gap-2"><Check size={13} className="mt-0.5 flex-none text-accent" aria-hidden />{t(key)}</li>
            ))}
          </ul>
          <ul className="space-y-1.5">
            {(["members.admin.cannot.settings", "members.admin.cannot.infra", "members.admin.cannot.people"] as const).map((key) => (
              <li key={key} className="flex gap-2 text-ink-faint"><Lock size={13} className="mt-0.5 flex-none" aria-hidden />{t(key)}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
