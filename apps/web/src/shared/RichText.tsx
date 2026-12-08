import { isValidElement, useCallback, useEffect, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { gutterWidthCh, lineNumberText } from "./lineNumbers";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import { inlineCodeFilePath, localFilePath, relativeFilePath } from "./localFileLinks";
import remarkGfm from "remark-gfm";
import { TASK_ID, TASK_ID_IN_TEXT, TASK_LINK_PREFIX, taskIdFromHref, taskIdFromPath } from "../features/tasks/taskLinks";
import { MermaidDiagram } from "./MermaidDiagram";
import hljs from "highlight.js/lib/core";
import type { LanguageFn } from "highlight.js";
// Grammars load on first use, so the core bundle carries none of them.
const grammars: Record<string, () => Promise<{ default: LanguageFn }>> = {
  bash: () => import("highlight.js/lib/languages/bash"),
  c: () => import("highlight.js/lib/languages/c"),
  cmake: () => import("highlight.js/lib/languages/cmake"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  csharp: () => import("highlight.js/lib/languages/csharp"),
  css: () => import("highlight.js/lib/languages/css"),
  dart: () => import("highlight.js/lib/languages/dart"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  go: () => import("highlight.js/lib/languages/go"),
  graphql: () => import("highlight.js/lib/languages/graphql"),
  ini: () => import("highlight.js/lib/languages/ini"),
  java: () => import("highlight.js/lib/languages/java"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  json: () => import("highlight.js/lib/languages/json"),
  kotlin: () => import("highlight.js/lib/languages/kotlin"),
  less: () => import("highlight.js/lib/languages/less"),
  lua: () => import("highlight.js/lib/languages/lua"),
  makefile: () => import("highlight.js/lib/languages/makefile"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  php: () => import("highlight.js/lib/languages/php"),
  powershell: () => import("highlight.js/lib/languages/powershell"),
  python: () => import("highlight.js/lib/languages/python"),
  r: () => import("highlight.js/lib/languages/r"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  rust: () => import("highlight.js/lib/languages/rust"),
  scala: () => import("highlight.js/lib/languages/scala"),
  scss: () => import("highlight.js/lib/languages/scss"),
  sql: () => import("highlight.js/lib/languages/sql"),
  swift: () => import("highlight.js/lib/languages/swift"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  xml: () => import("highlight.js/lib/languages/xml"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
};
const aliases: Record<string, string> = {
  sh: "bash", shell: "bash", zsh: "bash", h: "c", "c++": "cpp", cs: "csharp", docker: "dockerfile",
  golang: "go", toml: "ini", js: "javascript", jsx: "javascript", kt: "kotlin", md: "markdown",
  py: "python", rb: "ruby", rs: "rust", ts: "typescript", tsx: "typescript", html: "xml", yml: "yaml",
};

// Returns a counter that bumps once the grammar for `language` is registered.
function useGrammar(language: string | null): number {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    const name = language && (aliases[language] ?? language);
    const load = name ? grammars[name] : undefined;
    if (!name || !load || hljs.getLanguage(name)) return;
    let live = true;
    void load().then((m) => {
      if (!hljs.getLanguage(name)) hljs.registerLanguage(name, m.default);
      if (!hljs.getLanguage(language!)) hljs.registerAliases(language!, { languageName: name });
      if (live) setLoaded((n) => n + 1);
    });
    return () => { live = false; };
  }, [language]);
  return loaded;
}

function highlightedMarkup(source: string, language: string | null): string | null {
  if (!language || language === "plaintext" || !hljs.getLanguage(language)) return null;
  // highlight.js escapes source text before producing these markup-only spans.
  return hljs.highlight(source, { language, ignoreIllegals: true }).value;
}

function MarkdownCode({ className, children, node: _node, ...props }: ComponentPropsWithoutRef<"code"> & { node?: unknown }) {
  const source = String(children).replace(/\n$/, "");
  const language = /(?:^|\s)language-([^\s]+)/.exec(className ?? "")?.[1] ?? null;
  useGrammar(language);
  const highlighted = highlightedMarkup(source, language);
  if (highlighted !== null) {
    return <code className={`hljs language-${language}`} dangerouslySetInnerHTML={{ __html: highlighted }} />;
  }
  return <code className={className || "markdown-inline-code"} {...props}>{children}</code>;
}

function MarkdownPre({ children, node: _node, ...props }: ComponentPropsWithoutRef<"pre"> & { node?: unknown }) {
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null;
  const language = /(?:^|\s)language-([^\s]+)/.exec(code?.props.className ?? "")?.[1]?.toLowerCase();
  if (language === "mermaid") {
    return <MermaidDiagram source={String(code?.props.children ?? "").replace(/\n$/, "")} />;
  }
  return <pre {...props}>{children}</pre>;
}

const baseMarkdownComponents: Components = {
  table: ({ children }) => <div className="markdown-table-wrap"><table>{children}</table></div>,
  code: MarkdownCode,
  pre: MarkdownPre,
};

// The few mdast shapes the plugin below touches; the full types are a
// transitive dependency this package does not declare.
interface MdastNode { type: string; value?: string; url?: string; children?: MdastNode[] }

// Agents name a file in backticks far more often than they link it: "I rewrote
// the BRD: `docs/features/brd.md`". This turns such a code span into a link
// around the same code span, so it keeps its look and then goes through exactly
// the routing a written link does. Code already inside a link stays as it is.
function remarkInlineCodeFileLinks() {
  const visit = (node: MdastNode) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.map((child) => {
      if (child.type !== "inlineCode" || !child.value || !inlineCodeFilePath(child.value)) {
        visit(child);
        return child;
      }
      return { type: "link", url: child.value.trim(), children: [child] };
    });
  };
  return (tree: MdastNode) => visit(tree);
}

// Task ids in prose and in code spans (`T-42`) become `task:T-42` links, so a
// chat that names a task opens it (docs/project-task-files.md).
function remarkTaskLinks() {
  const split = (value: string): MdastNode[] | null => {
    const parts: MdastNode[] = [];
    let last = 0;
    for (const match of value.matchAll(TASK_ID_IN_TEXT)) {
      const at = match.index!;
      if (at > last) parts.push({ type: "text", value: value.slice(last, at) });
      parts.push({ type: "link", url: `${TASK_LINK_PREFIX}${match[0]}`, children: [{ type: "text", value: match[0] }] });
      last = at + match[0].length;
    }
    if (parts.length === 0) return null;
    if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
    return parts;
  };
  const visit = (node: MdastNode) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "text" && child.value) return split(child.value) ?? [child];
      if (child.type === "inlineCode" && child.value && TASK_ID.test(child.value.trim())) {
        return [{ type: "link", url: `${TASK_LINK_PREFIX}${child.value.trim()}`, children: [child] }];
      }
      visit(child);
      return [child];
    });
  };
  return (tree: MdastNode) => visit(tree);
}

export function Markdown({ source, className = "", onOpenFile, onOpenLink, onOpenTask, transformLink }: {
  source: string;
  className?: string;
  onOpenFile?: (path: string) => void;
  onOpenLink?: (href: string) => boolean;
  // Given only where the project keeps task files: ids and task-file links
  // then open the task instead of its file.
  onOpenTask?: (id: string) => void;
  transformLink?: (href: string) => string | null;
}) {
  const components = useMemo<Components>(() => ({
    ...baseMarkdownComponents,
    a: ({ children, href }) => {
      if (onOpenTask) {
        const taskPath = localFilePath(href) ?? relativeFilePath(href);
        const taskId = taskIdFromHref(href) ?? (taskPath ? taskIdFromPath(taskPath) : null);
        if (taskId) {
          return <a href={href} className="task-link" onClick={(event) => { event.preventDefault(); onOpenTask(taskId); }}>{children}</a>;
        }
      }
      if (taskIdFromHref(href)) return <>{children}</>;
      const transformed = href ? transformLink?.(href) : null;
      if (transformed && transformed !== href) {
        return <a href={transformed} target="_blank" rel="noopener noreferrer" onClick={(event) => {
          if (onOpenLink?.(transformed)) event.preventDefault();
        }}>{children}</a>;
      }
      const path = localFilePath(href) ?? relativeFilePath(href);
      if (path && onOpenFile) {
        return <a href={href} onClick={(event) => { event.preventDefault(); onOpenFile(path); }}>{children}</a>;
      }
      // An address the sanitizer emptied is no page at all: opened in a new
      // tab, an empty href is this chat again.
      if (!href) return <span>{children}</span>;
      // A fragment — a footnote, a heading — is a place on this page.
      const newTab = href.startsWith("#") ? {} : { target: "_blank", rel: "noopener noreferrer" };
      return <a href={href} {...newTab} onClick={(event) => {
        if (onOpenLink?.(href)) event.preventDefault();
      }}>{children}</a>;
    },
  }), [onOpenFile, onOpenLink, onOpenTask, transformLink]);
  // react-markdown empties every href whose scheme is not a web one, before
  // any component sees it — file:///C:/work/a.html, C:\work\a.html and
  // report.md:12 included. Whatever this renderer resolves itself keeps its
  // href; everything else still goes through the library's sanitizer.
  const urlTransform = useCallback(
    (url: string) => taskIdFromHref(url) || localFilePath(url) || relativeFilePath(url) || transformLink?.(url) ? url : defaultUrlTransform(url),
    [transformLink],
  );

  return (
    <div className={`markdown-body ${className}`}>
      <ReactMarkdown
        // Only where a file can be opened: elsewhere the link would be an
        // ordinary href resolved against the current route.
        remarkPlugins={[remarkGfm, ...(onOpenFile ? [remarkInlineCodeFileLinks] : []), ...(onOpenTask ? [remarkTaskLinks] : [])]}
        components={components}
        urlTransform={urlTransform}
        skipHtml
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  py: "python", rb: "ruby", php: "php", java: "java", kt: "kotlin", kts: "kotlin",
  go: "go", rs: "rust", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp",
  cs: "csharp", swift: "swift", scala: "scala", dart: "dart", lua: "lua", r: "r",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash", ps1: "powershell",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml", svelte: "xml",
  css: "css", scss: "scss", sass: "scss", less: "less",
  json: "json", jsonc: "json", json5: "json", yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini",
  sql: "sql", graphql: "graphql", gql: "graphql", md: "markdown", markdown: "markdown", mdx: "markdown",
  dockerfile: "dockerfile", makefile: "makefile", cmake: "cmake",
};

const LANGUAGE_BY_FILENAME: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  "cmakelists.txt": "cmake",
  "package.json": "json",
  "tsconfig.json": "json",
  ".babelrc": "json",
  ".eslintrc": "json",
  ".prettierrc": "json",
  ".env": "bash",
  ".gitignore": "plaintext",
};

export function languageForPath(filePath: string): string | null {
  const name = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (LANGUAGE_BY_FILENAME[name]) return LANGUAGE_BY_FILENAME[name];
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  return LANGUAGE_BY_EXTENSION[extension] ?? null;
}

export function HighlightedCode({ source, language, className = "", lineNumbers = false }: {
  source: string;
  language?: string | null;
  className?: string;
  // Off by default: a snippet inside a transcript is quoted prose, while a
  // whole file shown as a pane's content is something people cite by line.
  lineNumbers?: boolean;
}) {
  const loaded = useGrammar(language ?? null);
  const highlighted = useMemo(() => {
    return highlightedMarkup(source, language ?? null);
    // `loaded` is read only as a trigger: the grammar registers globally, so
    // the markup must be recomputed once it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, language, loaded]);
  const code = highlighted === null
    ? <code>{source}</code>
    : <code className={`hljs language-${language}`} dangerouslySetInnerHTML={{ __html: highlighted }} />;

  if (!lineNumbers) return <pre className={`code-view ${className}`}>{code}</pre>;
  return (
    <pre className={`code-view code-view--numbered ${className}`}>
      {/* Inside the scrolling box, so vertical scroll carries it; stuck to the
          left, so horizontal scroll does not take it away. */}
      <span aria-hidden className="code-gutter" style={{ width: `${gutterWidthCh(source)}ch` }}>{lineNumberText(source)}</span>
      {code}
    </pre>
  );
}
