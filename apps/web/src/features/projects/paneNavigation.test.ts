import assert from "node:assert/strict";
import test from "node:test";
import { visibleCrumbs } from "../../shared/PaneHeader";
import { filePathCrumbs } from "./ProjectFilePreview";
import { revealFolders } from "./ProjectFiles";

test("a file's path leads back to each folder above it", () => {
  const went: string[] = [];
  const crumbs = filePathCrumbs("docs/features/brd.md", "Project", (folder) => went.push(folder));
  assert.deepEqual(crumbs.map((crumb) => crumb.label), ["Project", "docs", "features", "brd.md"]);
  for (const crumb of crumbs) crumb.onSelect?.();
  // Project is the root; the file itself is where you are, not a link.
  assert.deepEqual(went, ["", "docs", "docs/features"]);
  assert.equal(crumbs.at(-1)!.onSelect, undefined);
});

test("without anywhere to go, no crumb is a link", () => {
  assert.ok(filePathCrumbs("docs/a.md", "Project").every((crumb) => !crumb.onSelect));
});

test("a long path keeps its start and where you are", () => {
  const crumbs = ["Project", "apps", "web", "src", "shared", "RichText.tsx"].map((label) => ({ label }));
  assert.deepEqual(visibleCrumbs(crumbs, 5).map((crumb) => crumb?.label ?? "…"), ["Project", "…", "src", "shared", "RichText.tsx"]);
  assert.equal(visibleCrumbs(crumbs, 6).length, 6);
  assert.equal(visibleCrumbs(crumbs, Infinity).length, 6);
});

test("revealing opens the folders a row needs, and a folder opens itself", () => {
  assert.deepEqual(revealFolders({ path: "docs/features/brd.md", kind: "file" }), ["docs", "docs/features"]);
  assert.deepEqual(revealFolders({ path: "docs/features", kind: "dir" }), ["docs", "docs/features"]);
  assert.deepEqual(revealFolders({ path: "README.md", kind: "file" }), []);
  assert.deepEqual(revealFolders({ path: "", kind: "dir" }), []);
});
