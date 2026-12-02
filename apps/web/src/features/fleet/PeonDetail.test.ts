import assert from "node:assert/strict";
import test from "node:test";
import { PEON_NAV_ITEMS } from "./PeonDetail";
import { sessionListRequestPath } from "./peonApi";

test("AI Stats is part of the navigation for every workspace member", () => {
  assert.deepEqual(PEON_NAV_ITEMS.map(({ to, key }) => ({ to, key })), [
    { to: "stats", key: "peon.tab.stats" },
  ]);
});

test("grouped session lists request one bounded project snapshot while Recent remains paginated", () => {
  assert.equal(
    sessionListRequestPath("workspace", "peon/id", "grouped", 7, 50),
    "/workspaces/workspace/sessions?peonId=peon%2Fid&perProjectLimit=7",
  );
  assert.equal(
    sessionListRequestPath("workspace", "peon/id", "flat", 7, 50),
    "/workspaces/workspace/sessions?peonId=peon%2Fid&limit=50&offset=50",
  );
});

test("a project-filtered flat list pages only those projects' sessions on the server", () => {
  assert.equal(
    sessionListRequestPath("workspace", "peon", "flat", 7, 0, ["my app", "api"]),
    "/workspaces/workspace/sessions?peonId=peon&projectKey=my%20app&projectKey=api&limit=50&offset=0",
  );
});
