import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  discoverOpenWithApplications,
  matchesMimeType,
  parseDesktopEntry,
  parseLaunchServicesOutput,
} from "./open-with-discovery.mjs";

async function fixtureDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "open-with-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const target = "/canonical/it's a `draft` $(example)\nfile.md";

function checkInvocation(call, command, args) {
  assert.equal(call?.[0], command);
  assert.deepEqual(call?.[1], args);
  assert.ok(call[2].timeout > 0 && call[2].timeout <= 5_000);
  assert.ok(call[2].maxBuffer > 0);
  assert.ok(!call[2].shell);
}

test("Launch Services JSON rejects invalid paths and preserves preferred order and special characters", () => {
  const preferred = "/Applications/It's an editor\n(the preferred one).app";
  assert.deepEqual(parseLaunchServicesOutput(JSON.stringify([
    preferred, null, 42, "relative.app", "/path/tool", "/not\0valid.app", "/.app",
    "file:///Other.app", preferred, "/Another.app",
  ])), [preferred, "/Another.app"]);
  assert.deepEqual(parseLaunchServicesOutput("not JSON"), []);
  assert.deepEqual(parseLaunchServicesOutput('{"apps":[]}'), []);
});

test("macOS queries Launch Services with a fixed script and filters missing, non-directory, and duplicate apps", { skip: process.platform === "win32" }, async (t) => {
  const dir = await fixtureDir(t);
  const preferred = path.join(dir, "Preferred Editor.app");
  const alias = path.join(dir, "Alias.app");
  const other = path.join(dir, "Other Editor.app");
  const duplicateName = path.join(dir, "alternate", "Preferred Editor.app");
  const nonDirectory = path.join(dir, "Not a bundle.app");
  await mkdir(preferred);
  await mkdir(other);
  await mkdir(duplicateName, { recursive: true });
  await symlink(preferred, alias);
  await writeFile(nonDirectory, "not an application");
  const run = t.mock.fn(async () => ({ stdout: JSON.stringify([
    preferred, preferred, nonDirectory, path.join(dir, "Missing.app"), alias, duplicateName, other,
  ]) }));
  assert.deepEqual(await discoverOpenWithApplications(target, { platform: "darwin", run }), [
    { name: "Preferred Editor", appPath: preferred },
    { name: "Other Editor", appPath: other },
  ]);
  assert.equal(run.mock.callCount(), 1);
  const call = run.mock.calls[0].arguments;
  const script = call[1][3];
  checkInvocation(call, "/usr/bin/osascript", ["-l", "JavaScript", "-e", script, "--", target]);
  assert.match(script, /fileURLWithPath\(argv\[0\]\)/);
  assert.match(script, /URLsForApplicationsToOpenURL/);
  assert.ok(!script.includes(target));
  await discoverOpenWithApplications("/different.pdf", { platform: "darwin", run });
  assert.equal(run.mock.calls[1].arguments[1][3], script);
});

test("parses only the main desktop entry, with CRLF, comments, and localized names", () => {
  const entry = parseDesktopEntry([
    "# Comment", "[Desktop Entry]", "Type=Application", "Name=Editor", "Name[fr]=Éditeur",
    "Exec=editor %F", "MimeType=text/plain; text/markdown;", "NoDisplay=false", "Hidden=true",
    "[Desktop Action New]", "Name=New file", "MimeType=image/png;", "Hidden=false",
  ].join("\r\n"));
  assert.deepEqual(entry, {
    name: "Editor", launchable: true, hidden: true, noDisplay: false, mimeTypes: ["text/plain", "text/markdown"],
  });
  assert.deepEqual(parseDesktopEntry("[Desktop Action Open]\nMimeType=text/plain;").mimeTypes, []);
  assert.equal(parseDesktopEntry("[Desktop Entry]\nType=Link\nExec=editor").launchable, false);
  assert.equal(parseDesktopEntry("[Desktop Entry]\nType=Application\nDBusActivatable=true").launchable, true);
});

test("matches MIME types exactly or by major-type wildcard", () => {
  assert.ok(matchesMimeType(["image/png", "text/markdown"], "text/markdown"));
  assert.ok(matchesMimeType(["text/*"], "text/markdown"));
  assert.ok(!matchesMimeType(["image/*", "text/plain"], "text/markdown"));
  assert.ok(!matchesMimeType(["text/mark"], "text/markdown"));
  assert.ok(!matchesMimeType([], "text/markdown"));
});

test("Linux finds compatible desktop file identities, respecting XDG directory precedence", async (t) => {
  const dir = await fixtureDir(t);
  const user = path.join(dir, "user");
  const system = path.join(dir, "system");
  const nested = path.join(system, "suite");
  await mkdir(user);
  await mkdir(nested, { recursive: true });
  const entry = (name, extra = "") => `[Desktop Entry]\nType=Application\nName=${name}\nExec=editor %f\n${extra}`;
  const systemEditor = path.join(nested, "editor.desktop");
  const wildcard = path.join(user, "wildcard.desktop");
  await Promise.all([
    writeFile(systemEditor, entry("Editor", "MimeType=text/plain;text/markdown;")),
    writeFile(wildcard, entry("Wildcard", "MimeType=text/*;")),
    writeFile(path.join(user, "overridden.desktop"), "[Desktop Entry]\nHidden=true"),
    writeFile(path.join(system, "overridden.desktop"), entry("Overridden", "MimeType=text/markdown;")),
    writeFile(path.join(system, "hidden.desktop"), entry("Hidden", "MimeType=text/markdown;\nHidden=true")),
    writeFile(path.join(system, "no-display.desktop"), entry("No display", "NoDisplay=true\nMimeType=text/markdown;")),
    writeFile(path.join(system, "unrelated.desktop"), entry("Unrelated", "MimeType=image/png;")),
    writeFile(path.join(system, "action-only.desktop"), entry("Action only", "[Desktop Action Edit]\nMimeType=text/markdown;")),
    writeFile(path.join(system, "no-mime.desktop"), entry("No MIME")),
    writeFile(path.join(system, "no-launch.desktop"), "[Desktop Entry]\nType=Application\nName=No launch\nMimeType=text/markdown;"),
  ]);
  const run = t.mock.fn(async () => ({ stdout: "display name: example\n  standard::content-type: image/png\nattributes:\n  standard::content-type: text/markdown\n" }));
  const apps = await discoverOpenWithApplications(target, { platform: "linux", run, desktopDirs: [user, system] });
  assert.deepEqual(apps, [{ name: "Wildcard", appPath: wildcard }, { name: "Editor", appPath: systemEditor }]);
  assert.equal(run.mock.callCount(), 1);
  checkInvocation(run.mock.calls[0].arguments, "gio", ["info", "-a", "standard::content-type", "--", target]);
});

test("missing, malformed, failed, and timed-out OS queries never fall back to unfiltered apps", async (t) => {
  for (const platform of ["darwin", "linux"]) {
    for (const error of [Object.assign(new Error("not found"), { code: "ENOENT" }), Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" })]) {
      const run = async () => { throw error; };
      assert.deepEqual(await discoverOpenWithApplications(target, { platform, run }), []);
    }
    const run = async () => ({ stdout: "" });
    assert.deepEqual(await discoverOpenWithApplications(target, { platform, run }), []);
  }
  const run = t.mock.fn();
  assert.deepEqual(await discoverOpenWithApplications(target, { platform: "win32", run }), []);
  assert.equal(run.mock.callCount(), 0);
});
