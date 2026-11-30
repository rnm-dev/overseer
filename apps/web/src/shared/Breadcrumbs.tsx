import { Fragment } from "react";
import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { useT } from "./i18n";

export interface Crumb {
  label: string;
  to?: string;
}

// A trail of where the page sits. Every crumb but the last links back; the last
// is the current page and is marked as such for assistive technology.
export function Breadcrumbs({ items, className = "" }: { items: Crumb[]; className?: string }) {
  const t = useT();
  return (
    <nav aria-label={t("a11y.breadcrumbs")} className={className}>
      <ol className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-xs text-ink-faint">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <Fragment key={`${index}:${item.label}`}>
              {index > 0 && <li aria-hidden className="flex"><ChevronRight size={12} /></li>}
              <li className="min-w-0 truncate">
                {item.to && !last
                  ? <Link to={item.to} className="transition-colors hover:text-ink">{item.label}</Link>
                  : <span aria-current={last ? "page" : undefined} className={last ? "text-ink-muted" : undefined}>{item.label}</span>}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
