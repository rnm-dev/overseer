import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

export interface Crumb {
  label: string;
  // A crumb with somewhere to go is a button; the last one is where you are.
  onSelect?: () => void;
  title?: string;
}

// A path read as places: docs/a/b.md is Root › docs › a › b.md, and choosing
// `a` goes to docs/a. The last crumb is where you are, so it leads nowhere;
// "" is the root itself.
export function pathCrumbs(path: string, rootLabel: string, onNavigate?: (path: string) => void): Crumb[] {
  const segments = path.split("/").filter(Boolean);
  return [
    { label: rootLabel, onSelect: segments.length && onNavigate ? () => onNavigate("") : undefined },
    ...segments.map((segment, index) => {
      const place = segments.slice(0, index + 1).join("/");
      const last = index === segments.length - 1;
      return { label: segment, title: place, onSelect: !last && onNavigate ? () => onNavigate(place) : undefined };
    }),
  ];
}

// Collapses the middle of a long path so the start and where you are stay
// readable in a narrow pane: Project › … › features › brd.md.
export function visibleCrumbs(crumbs: Crumb[], max: number): (Crumb | null)[] {
  if (crumbs.length <= max || max < 3) return crumbs;
  return [crumbs[0]!, null, ...crumbs.slice(crumbs.length - (max - 2))];
}

export function Breadcrumbs({ crumbs, label, max = 5, className = "" }: {
  crumbs: Crumb[];
  label: string;
  max?: number;
  className?: string;
}) {
  const shown = visibleCrumbs(crumbs, max);
  return (
    <nav aria-label={label} className={`flex min-w-0 flex-1 items-center gap-0.5 font-display text-[13px] ${className}`}>
      {shown.map((crumb, index) => {
        const last = index === shown.length - 1;
        return (
          <span key={crumb ? `${index}:${crumb.label}` : "gap"} className={`flex min-w-0 items-center gap-0.5 ${last ? "flex-[0_1_auto]" : "flex-[0_10_auto]"}`}>
            {index > 0 && <ChevronRight size={12} strokeWidth={2.25} className="shrink-0 text-ink-faint/40" aria-hidden />}
            {!crumb
              ? <span className="shrink-0 px-1 text-ink-faint" aria-hidden>…</span>
              : crumb.onSelect && !last
                ? <button type="button" onClick={crumb.onSelect} title={crumb.title ?? crumb.label} className="hover-wash min-w-0 truncate rounded px-1.5 py-0.5 text-ink-muted transition-colors hover:text-ink">{crumb.label}</button>
                : <span className={`min-w-0 truncate px-1.5 py-0.5 ${last ? "font-semibold text-ink" : "text-ink-muted"}`} title={crumb.title ?? crumb.label} aria-current={last ? "location" : undefined}>{crumb.label}</span>}
          </span>
        );
      })}
    </nav>
  );
}

// The title bar every view of a side pane shares — docs, the file tree, an
// open file — so moving between them changes the path, not the frame.
export function PaneHeader({ crumbs, label, actions, max }: {
  crumbs: Crumb[];
  label: string;
  actions?: ReactNode;
  max?: number;
}) {
  return (
    <header className="relative sticky top-0 z-10 flex h-10 flex-none items-center gap-3 border-b border-edge-subtle bg-canvas pl-1.5 pr-1.5">
      <Breadcrumbs crumbs={crumbs} label={label} max={max} className="font-medium" />
      {actions && <div className="flex flex-none items-center gap-0.5">{actions}</div>}
    </header>
  );
}
