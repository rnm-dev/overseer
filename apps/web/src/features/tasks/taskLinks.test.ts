import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTaskSessionRef, TASK_ID_IN_TEXT, taskIdFromHref, taskIdFromPath } from "./taskLinks";

test("a task file path names its task, wherever it sits", () => {
  assert.equal(taskIdFromPath("docs/tasks/todo/T-42-file-based-tasks.md"), "T-42");
  assert.equal(taskIdFromPath("/home/u/proj/docs/tasks/in-progress/T-7.md"), "T-7");
  assert.equal(taskIdFromPath("docs/tasks/done/T-3-x.md:12"), "T-3");
  assert.equal(taskIdFromPath("docs/tasks/README.md"), null);
  assert.equal(taskIdFromPath("in-progress/T-1-check-right-edge-fade-on-short-titles.md"), "T-1");
  assert.equal(taskIdFromPath("T-9-x.md"), "T-9");
  assert.equal(taskIdFromPath("docs/tasks/todo/notes.md"), null);
  assert.equal(taskIdFromPath("docs/XT-1-x.md"), null);
});

test("ids in prose are found, lookalikes are not", () => {
  const ids = (text: string) => [...text.matchAll(TASK_ID_IN_TEXT)].map((m) => m[0]);
  assert.deepEqual(ids("Done T-42, then T-7."), ["T-42", "T-7"]);
  assert.deepEqual(ids("ABT-12 OVSR-616 T-12a x-T-3"), []);
});

test("task links and session refs", () => {
  assert.equal(taskIdFromHref("task:T-5"), "T-5");
  assert.equal(taskIdFromHref("task:../x"), null);
  assert.equal(taskIdFromHref("docs/a.md"), null);
  assert.deepEqual(parseTaskSessionRef("abc", "p1"), { peonId: "p1", sessionId: "abc" });
  // The prefix (a Peon id, or a project key agents write instead) is ignored.
  assert.deepEqual(parseTaskSessionRef("p2/abc", "p1"), { peonId: "p1", sessionId: "abc" });
  assert.deepEqual(parseTaskSessionRef("fk/abc", "p1"), { peonId: "p1", sessionId: "abc" });
});
