import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  discoverOpenWithApplications,
  matchesMimeType,
  parseDesktopEntry,
  parseGioMimeOutput,
  parseLaunchServicesOutput,
  rankMacApplications,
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
  assert.deepEqual(parseLaunchServicesOutput(JSON.stringify({ preferred, paths: [
    preferred, null, 42, "relative.app", "/path/tool", "/not\0valid.app", "/.app",
    "file:///Other.app", preferred, "/Another.app",
  ] })), { preferred, paths: [preferred, "/Another.app"] });
  assert.deepEqual(parseLaunchServicesOutput("not JSON"), { preferred: null, paths: [] });
  assert.deepEqual(parseLaunchServicesOutput('{"preferred":"relative.app","paths":[]}'), { preferred: null, paths: [] });
});

test("macOS ranks trusted apps before duplicate downloads and excludes caches, Trash and volumes unless explicitly default", () => {
  const home = "/Users/test";
  const download = `${home}/Downloads/Editor.app`;
  const installed = "/Applications/Editor.app";
  const trash = `${home}/.Trash/Trashed.app`;
  const cache = `${home}/Library/Caches/Cache.app`;
  const volume = "/Volumes/Disk/Image.app";
  const utility = "/Applications/Utilities/Utility.app";
  const userApp = `${home}/Applications/User App.app`;
  const other = `${home}/Projects/Custom.app`;
  const cacheAlias = "/Applications/Cache Alias.app";
  const apps = [download, trash, volume, cache, other, utility, userApp, installed, cacheAlias]
    .map((appPath) => ({ name: path.posix.basename(appPath, ".app"), appPath, canonical: appPath === cacheAlias ? cache : appPath }));
  const paths = (preferred) => rankMacApplications(apps, preferred, home).map((entry) => entry.appPath);
  assert.deepEqual(paths(null), [utility, userApp, installed, other]);
  assert.deepEqual(paths(download), [download, utility, userApp, other]);
  for (const defaultPath of [trash, cache, volume]) {
    assert.deepEqual(paths(defaultPath), [defaultPath, utility, userApp, installed, other]);
  }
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
  const run = t.mock.fn(async () => ({ stdout: JSON.stringify({ preferred, paths: [
    nonDirectory, path.join(dir, "Missing.app"), alias, duplicateName, other,
  ] }) }));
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
    name: "Editor", tryExec: undefined, launchable: true, hidden: true, noDisplay: false, mimeTypes: ["text/plain", "text/markdown"],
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

test("GIO MIME output puts default and recommended IDs ahead of registered and fallback IDs", () => {
  assert.deepEqual(parseGioMimeOutput([
    'Default application for “text/markdown”: default.desktop',
    'Registered applications:', '\tregistered.desktop', '\tdefault.desktop', '\t../outside.desktop',
    'Recommended applications:', '\tz.desktop', '\ta.desktop', '\t/usr/share/applications/unsafe.desktop',
    'Fallback applications:', '\tfallback.desktop', '\tz.desktop',
  ].join('\r\n')), ["default.desktop", "z.desktop", "a.desktop", "registered.desktop", "fallback.desktop"]);
  assert.deepEqual(parseGioMimeOutput('No default applications for “text/markdown”\n\tunscoped.desktop'), []);
  assert.deepEqual(parseGioMimeOutput('Default application for ?text/markdown?: default.desktop'), ["default.desktop"]);
});

const markdownInfo = "display name: example\n  standard::content-type: image/png\nattributes:\n  standard::content-type: text/markdown\n";

async function linuxFixture(t) {
  const fixture = await fixtureDir(t);
  const dir = fixture.slice(path.parse(fixture).root.length - 1);
  const env = { XDG_DATA_HOME: path.join(dir, "user"), XDG_DATA_DIRS: path.join(dir, "system"), PATH: path.join(dir, "bin") };
  const user = path.join(env.XDG_DATA_HOME, "applications");
  const system = path.join(env.XDG_DATA_DIRS, "applications");
  await Promise.all([mkdir(user, { recursive: true }), mkdir(system, { recursive: true }), mkdir(env.PATH)]);
  return { env, user, system };
}

const desktopEntry = (name, extra = "") => `[Desktop Entry]\nType=Application\nName=${name}\nExec=editor %f\n${extra}`;

test("Linux falls back to declared MIME matches in name order only when the GIO association query fails", async (t) => {
  const { env, user, system } = await linuxFixture(t);
  const nested = path.join(system, "suite");
  await mkdir(nested);
  const entry = desktopEntry;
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
  const run = t.mock.fn(async (_, [subcommand]) => {
    if (subcommand === "info") return { stdout: markdownInfo };
    throw new Error("MIME association query unavailable");
  });
  const apps = await discoverOpenWithApplications(target, { platform: "linux", run, env });
  assert.deepEqual(apps, [{ name: "Editor", appPath: systemEditor }, { name: "Wildcard", appPath: wildcard }]);
  assert.equal(run.mock.callCount(), 2);
  checkInvocation(run.mock.calls[0].arguments, "gio", ["info", "-a", "standard::content-type", "--", target]);
  checkInvocation(run.mock.calls[1].arguments, "gio", ["mime", "--", "text/markdown"]);
  assert.equal(run.mock.calls[1].arguments[2].env.LC_ALL, "C");
});

test("Linux respects GIO ordering and never re-adds omitted MIME matches", async (t) => {
  const { env, user, system } = await linuxFixture(t);
  const specs = [
    [user, "default.desktop", "User's default", "text/plain;"],
    [system, "default.desktop", "Shadowed default", "text/markdown;"],
    [system, "parent.desktop", "Parent editor", "text/plain;"],
    [system, "alias.desktop", "Alias editor", "text/x-markdown;"],
    [system, "omitted-wildcard.desktop", "Omitted wildcard match", "text/*;"],
    [system, "removed.desktop", "Removed association", "text/markdown;"],
    [system, "hidden.desktop", "Hidden", "text/markdown;\nHidden=true"],
    [system, "no-display.desktop", "No Display", "text/markdown;\nNoDisplay=true"],
    [system, "unregistered-parent.desktop", "Unregistered parent", "text/plain;"],
  ];
  await Promise.all(specs.map(([dir, id, name, mime]) => writeFile(path.join(dir, id), desktopEntry(name, `MimeType=${mime}`))));
  const run = async (_, [subcommand]) => ({ stdout: subcommand === "info" ? markdownInfo : [
    'Default application for “text/markdown”: default.desktop',
    'Registered applications:', '\talias.desktop', '\tparent.desktop', '\tdefault.desktop', '\thidden.desktop', '\tno-display.desktop',
    'Recommended applications:', '\tparent.desktop', '\tmissing.desktop',
  ].join('\n') });
  const apps = await discoverOpenWithApplications(target, { platform: "linux", run, env });
  assert.deepEqual(apps, [
    { name: "User's default", appPath: path.join(user, "default.desktop") },
    { name: "Parent editor", appPath: path.join(system, "parent.desktop") },
    { name: "Alias editor", appPath: path.join(system, "alias.desktop") },
  ]);
  const noAssociations = async (_, [subcommand]) => ({ stdout: subcommand === "info" ? markdownInfo :
    'No default applications for “text/markdown”\n' });
  assert.deepEqual(await discoverOpenWithApplications(target, { platform: "linux", run: noAssociations, env }), []);
});

test("Linux resolves TryExec on PATH or by absolute path and decodes desktop entry names", { skip: process.platform === "win32" }, async (t) => {
  const { env, user } = await linuxFixture(t);
  const executable = path.join(env.PATH, "working tool");
  const nonExecutable = path.join(env.PATH, "non-executable");
  await writeFile(executable, "fixture; do not run", { mode: 0o755 });
  await writeFile(nonExecutable, "fixture", { mode: 0o644 });
  await mkdir(path.join(env.PATH, "directory"));
  const specs = [
    ["absolute", "Absolute", executable.replaceAll(" ", String.raw`\s`)],
    ["search", String.raw`Tab\tSpace\sNewline\nReturn\rBackslash\\`, String.raw`working\stool`],
    ["missing", "Missing", "missing-tool"],
    ["non-executable", "Non-executable", nonExecutable],
    ["directory", "Directory", "directory"],
    ["relative", "Relative", "./working tool"],
    ["empty", "Empty", ""],
  ];
  await Promise.all(specs.map(([id, name, tryExec]) => writeFile(path.join(user, `${id}.desktop`),
    desktopEntry(name, `MimeType=text/markdown;\nTryExec=${tryExec}`))));
  const run = async (_, [subcommand]) => ({ stdout: subcommand === "info" ? markdownInfo : [
    'Default application for “text/markdown”: missing.desktop',
    'Registered applications:',
    ...specs.map(([id]) => `\t${id}.desktop`),
  ].join('\n') });
  const apps = await discoverOpenWithApplications(target, { platform: "linux", run, env });
  assert.deepEqual(apps, [
    { name: "Absolute", appPath: path.join(user, "absolute.desktop") },
    { name: "Tab\tSpace Newline\nReturn\rBackslash\\", appPath: path.join(user, "search.desktop") },
    { name: "Empty", appPath: path.join(user, "empty.desktop") },
  ]);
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
