import assert from "node:assert/strict";
import test from "node:test";
import { pathCrumbs, visibleCrumbs } from "../../shared/PaneHeader";
import { isWithinFolder } from "../sessions/SessionOverlays";
import { fileMenuItemCount, revealFolders } from "./ProjectFiles";

test("a file's path leads back to each folder above it", () => {
  const went: string[] = [];
  const crumbs = pathCrumbs("docs/features/brd.md", "Project", (folder) => went.push(folder));
  assert.deepEqual(crumbs.map((crumb) => crumb.label), ["Project", "docs", "features", "brd.md"]);
  for (const crumb of crumbs) crumb.onSelect?.();
  // Project is the root; the file itself is where you are, not a link.
  assert.deepEqual(went, ["", "docs", "docs/features"]);
  assert.equal(crumbs.at(-1)!.onSelect, undefined);
});

test("a folder's path is where the Files view is, and the root is just Project", () => {
  const went: string[] = [];
  const crumbs = pathCrumbs("docs/features", "Project", (folder) => went.push(folder));
  for (const crumb of crumbs) crumb.onSelect?.();
  assert.deepEqual(went, ["", "docs"]);
  const root = pathCrumbs("", "Project", () => went.push("again"));
  assert.deepEqual(root.map((crumb) => crumb.label), ["Project"]);
  assert.equal(root[0]!.onSelect, undefined);
});

test("without anywhere to go, no crumb is a link", () => {
  assert.ok(pathCrumbs("docs/a.md", "Project").every((crumb) => !crumb.onSelect));
});

test("closing a file stays in the folder shown when the file is inside it", () => {
  assert.equal(isWithinFolder("docs/features/brd.md", ""), true);
  assert.equal(isWithinFolder("docs/features/brd.md", "docs"), true);
  assert.equal(isWithinFolder("docs/features/brd.md", "src"), false);
  // A sibling whose name starts the same is not inside.
  assert.equal(isWithinFolder("docs-old/a.md", "docs"), false);
});

test("a folder the tree can go into is offered Open", () => {
  assert.equal(fileMenuItemCount("dir", "docs", true, true), fileMenuItemCount("dir", "docs", true) + 1);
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
