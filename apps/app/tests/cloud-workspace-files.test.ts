import { expect, test } from "bun:test";
import { workspaceMentions, attachWorkspaceCopies } from "../src/react-app/domains/session/chat/cloud-workspace-files";
import { prepareCloudDraft } from "../src/react-app/domains/session/chat/cloud-draft";
import type { ComposerSessionState } from "../src/react-app/domains/session/surface/composer-state-store";

const state: ComposerSessionState = {
  draft: "Compare @project/team%20notes.md to @earlier.txt and @plain.txt",
  mentions: { "project/team notes.md": "file", "earlier.txt": "file", "obsolete.txt": "file" },
  attachments: [], pasteParts: [], revertMessageId: null,
};

test("review includes only selected files in the submitted draft, not text, removed references or earlier Cloud files", async () => {
  const paths = workspaceMentions(state, ["earlier.txt"]);
  expect(paths).toEqual(["project/team notes.md"]);
  const copies = await attachWorkspaceCopies(state, paths, {
    workspaceId: "workspace-one", searchFiles: async () => [],
    client: { async downloadWorkspaceFile(id, path, options) {
      expect([id, path, options]).toEqual(["workspace-one", paths[0], { fileScope: "workspace" }]);
      return { data: new TextEncoder().encode("team lunch").buffer, filename: null, contentType: "text/markdown" };
    } },
  });
  const turn = await prepareCloudDraft(copies, copies.draft);
  expect(turn.files).toEqual([{ name: "team notes.md", mime: "text/markdown", data: btoa("team lunch") }]);
  expect(turn.prompt).not.toContain("project/");
  expect(turn.prompt).toContain("@earlier.txt");
  expect(state.attachments).toHaveLength(0);
});

test("outside-workspace and directory paths do not initiate a read", async () => {
  for (const path of ["../outside", "folder/../other", "folder/", "/etc/notes", "C:\\notes"]) {
    let calls = 0;
    await expect(attachWorkspaceCopies(state, [path], {
      workspaceId: "one", searchFiles: async () => [],
      client: { async downloadWorkspaceFile() { calls++; throw new Error("unexpected read"); } },
    })).rejects.toThrow("Choose files");
    expect(calls).toBe(0);
  }
});
