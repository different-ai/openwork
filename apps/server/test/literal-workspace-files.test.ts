import { expect, test } from "bun:test";
import { normalizeWorkspaceRelativePath } from "../src/routes/files";

test("literal catalog entries never resolve to another file through a workspace alias", () => {
  for (const path of ["a.md", "workspaces/alpha/a.md", "workspace/ws_demo/a.md", "workspace/notes/a.md", "reports/A.md", "README"]) {
    expect(normalizeWorkspaceRelativePath(path, { allowSubdirs: true, literal: true })).toBe(path);
  }
  expect(normalizeWorkspaceRelativePath("workspaces/alpha/a.md", { allowSubdirs: true })).toBe("a.md");
  for (const path of ["../x", "/other", "a/../x", "a//b", "a\\b", "a/CON", "./x", " spaced.md"]) {
    expect(() => normalizeWorkspaceRelativePath(path, { allowSubdirs: true, literal: true })).toThrow();
  }
});
