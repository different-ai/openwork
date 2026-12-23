import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { loadChatMedia } from "../src/react-app/domains/session/surface/chat-media/media-source";
import { openTargetFromLocalPath } from "../src/react-app/domains/session/artifacts/resolve-open-target";

const objectUrl = "blob:video-fixture";

afterEach(() => mock.restore());

function trackObjectUrl() {
  const create = spyOn(URL, "createObjectURL").mockReturnValue(objectUrl);
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { create, revoke };
}

function fixture(path: string, { contentType = "application/octet-stream", found = true, onDownload = () => {} } = {}) {
  const target = openTargetFromLocalPath(path);
  if (!target) throw new Error("Invalid video fixture path");
  const server = createOpenworkServerClient({ baseUrl: "https://worker.example.test" });
  const data = new Uint8Array([0, 255, 42]);
  const client = {
    ...server,
    resolveArtifacts: mock<typeof server.resolveArtifacts>(async () => ({
      items: found ? [{ ...target, fileScope: "workspace", exists: true }] : [],
    })),
    downloadWorkspaceFile: mock<typeof server.downloadWorkspaceFile>(async () => {
      onDownload();
      return { data: data.buffer, contentType, filename: path };
    }),
  };
  const context = { client, workspaceId: "work", workspaceRoot: "/fixture/workspace", sessionId: "chat" };
  return { target, client, context, data };
}

test("passes through an HTTPS URL without managing an object URL", async () => {
  const { create, revoke } = trackObjectUrl();
  const href = "https://example.test/clip.mp4?version=1";
  const loaded = await loadChatMedia(href, null, {}, new AbortController().signal);
  expect(loaded.url).toBe(href);
  loaded.release();
  expect(create).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
});

test.each([
  ["clip.mp4", "", "video/mp4"],
  ["clip.webm", "application/octet-stream", "video/webm"],
  ["clip.MOV", "application/octet-stream", "video/quicktime"],
  ["clip.ogv", "application/octet-stream", "video/ogg"],
  ["clip.m4v", "application/octet-stream", "video/mp4"],
  ["clip.mp4", "video/webm", "video/webm"],
])("loads %s with response type %j as %s", async (path, contentType, expectedType) => {
  const { create } = trackObjectUrl();
  const { target, client, context, data } = fixture(path, { contentType });
  const loaded = await loadChatMedia(path, target, context, new AbortController().signal);
  expect(client.resolveArtifacts).toHaveBeenCalledWith("work", [target], { sessionId: "chat", search: true });
  expect(client.downloadWorkspaceFile).toHaveBeenCalledWith("work", path, { sessionId: "chat", fileScope: "workspace" });
  expect(loaded.url).toBe(objectUrl);
  expect(create).toHaveBeenCalledTimes(1);
  const blob = create.mock.calls[0]?.[0];
  if (!(blob instanceof Blob)) throw new Error("Expected a Blob");
  expect(blob.type).toBe(expectedType);
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data);
  loaded.release();
});

test("rejects a local video without a client, workspace, or target", async () => {
  const { target, client, context } = fixture("clip.mp4");
  const signal = new AbortController().signal;
  await expect(loadChatMedia("clip.mp4", target, { workspaceId: "work" }, signal)).rejects.toThrow();
  await expect(loadChatMedia("clip.mp4", target, { client }, signal)).rejects.toThrow();
  await expect(loadChatMedia("clip.mp4", null, context, signal)).rejects.toThrow();
  expect(client.resolveArtifacts).not.toHaveBeenCalled();
});

test("rejects a non-workspace plan without downloading", async () => {
  const { create } = trackObjectUrl();
  const { target, client, context } = fixture("clip.mp4", { found: false });
  await expect(loadChatMedia("clip.mp4", target, context, new AbortController().signal)).rejects.toThrow();
  expect(client.resolveArtifacts).toHaveBeenCalledTimes(1);
  expect(client.downloadWorkspaceFile).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

test("revokes the object URL and rejects when aborted after download", async () => {
  const { create, revoke } = trackObjectUrl();
  const controller = new AbortController();
  const { target, client, context } = fixture("clip.mp4", { onDownload: () => controller.abort() });
  await expect(loadChatMedia("clip.mp4", target, context, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(client.downloadWorkspaceFile).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith(objectUrl);
});

test("release revokes the object URL only once", async () => {
  const { revoke } = trackObjectUrl();
  const { target, context } = fixture("clip.mp4");
  const loaded = await loadChatMedia("clip.mp4", target, context, new AbortController().signal);
  expect(revoke).not.toHaveBeenCalled();
  loaded.release();
  loaded.release();
  expect(revoke).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith(loaded.url);
});
