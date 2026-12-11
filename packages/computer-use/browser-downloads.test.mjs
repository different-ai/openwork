import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createBrowserDownloads } from "./browser-downloads.mjs";
function item(filename = "document.pdf") {
  return Object.assign(new EventEmitter(), { getFilename: () => filename, getSavePath: () => "/downloads/document.pdf" });
}
test("only completed downloads report a saved path", () => {
  const downloads = createBrowserDownloads();
  const file = item(); downloads.track(file);
  assert.deepEqual(downloads.list(), [{ filename: "document.pdf", state: "in_progress" }]);
  file.emit("done", {}, "completed");
  assert.deepEqual(downloads.list(), [{ filename: "document.pdf", state: "completed", path: "/downloads/document.pdf" }]);
  const copy = downloads.list(); copy[0].path = "changed";
  assert.equal(downloads.list()[0].path, "/downloads/document.pdf");
});
test("cancelled and interrupted downloads never imply a saved file", () => {
  for (const state of ["cancelled", "interrupted"]) {
    const downloads = createBrowserDownloads(), file = item(); downloads.track(file); file.emit("done", {}, state);
    assert.deepEqual(downloads.list(), [{ filename: "document.pdf", state }]);
  }
});
test("download history is bounded and not shared across tabs", () => {
  const first = createBrowserDownloads(), second = createBrowserDownloads();
  for (let n = 0; n < 25; n++) first.track(item(`${n}.zip`));
  assert.equal(first.list().length, 20);
  assert.equal(first.list()[0].filename, "5.zip");
  assert.deepEqual(second.list(), []);
});
