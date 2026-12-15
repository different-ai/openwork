import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  LINUX_MANAGED_UPDATE_POLICY_PATH,
  MACOS_MANAGED_UPDATE_DOMAIN,
  MACOS_MANAGED_UPDATE_PREFERENCE_KEY,
  WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS,
  macosManagedPreferencePaths,
  readLinuxManagedUpdatePolicy,
  readMacosManagedUpdatePolicy,
  readManagedUpdatePolicy,
  readWindowsManagedUpdatePolicy,
} from "./managed-updates.mjs";

const execFileAsync = promisify(execFile);

function xmlPlist(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entries}
</dict>
</plist>
`;
}

async function writePlist(filePath, entries, { binary = false } = {}) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, xmlPlist(entries), "utf8");
  if (binary) {
    await execFileAsync("/usr/bin/plutil", ["-convert", "binary1", filePath]);
  }
}

describe("macosManagedPreferencePaths", () => {
  it("lists machine-level and MDM preference paths in precedence order and excludes user ~/Library/Preferences", () => {
    const paths = macosManagedPreferencePaths({
      domain: MACOS_MANAGED_UPDATE_DOMAIN,
      username: "alice",
    });
    assert.deepEqual(paths, [
      "/Library/Managed Preferences/com.differentai.openwork.plist",
      "/Library/Managed Preferences/alice/com.differentai.openwork.plist",
      "/Library/Preferences/com.differentai.openwork.plist",
    ]);
  });

  it("omits the user-scoped managed path when username contains path traversal or invalid characters", () => {
    for (const username of ["", ".", "..", "../root", "a/b", "alice bob"]) {
      const paths = macosManagedPreferencePaths({
        domain: MACOS_MANAGED_UPDATE_DOMAIN,
        username,
      });
      assert.deepEqual(paths, [
        "/Library/Managed Preferences/com.differentai.openwork.plist",
        "/Library/Preferences/com.differentai.openwork.plist",
      ]);
    }
  });
});

describe("readMacosManagedUpdatePolicy", () => {
  it("blocks on command failure but falls through for a missing preference", async () => {
    const attempted = [];
    const warnings = [];
    const policy = await readMacosManagedUpdatePolicy({
      platform: "darwin", username: "alice", fileExists: () => true,
      execPlist: async (_file, args) => {
        attempted.push(args.at(-1));
        if (attempted.length === 1) throw Object.assign(new Error("missing"), {
          code: 1, stdout: "Could not extract value, error: No value at that key path or invalid key path: OpenWorkUpdateMode\n",
        });
        throw Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" });
      },
      warn: message => warnings.push(message),
    });
    assert.equal(attempted.length, 2);
    assert.deepEqual(policy, { managed: true, mode: "managed", source: attempted[1], policyReadError: "timeout" });
    assert.match(warnings[0], /blocking updates.*macOS/);
  });
  it("returns unmanaged off macOS without inspecting plists", async () => {
    let called = false;
    for (const platform of ["linux", "win32"]) {
      const policy = await readMacosManagedUpdatePolicy({
        platform,
        fileExists: () => {
          called = true;
          return true;
        },
        execPlist: async () => {
          called = true;
          return { stdout: "managed\n" };
        },
      });
      assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    }
    assert.equal(called, false);
  });

  it("reads binary and XML plists via real plutil on macOS, including plists with date/data keys", {
    skip: process.platform !== "darwin",
  }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openwork-managed-prefs-"));
    try {
      const managedDir = path.join(root, "Managed Preferences");
      const machineDir = path.join(root, "Preferences");
      const domain = "com.differentai.openwork";

      // Absent -> unmanaged
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: false, mode: "self", source: null },
      );

      // Machine-wide /Library/Preferences binary plist with unrelated date/data keys -> managed
      const machinePlist = path.join(machineDir, `${domain}.plist`);
      await writePlist(
        machinePlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <string>managed</string>
  <key>DeployedAt</key>
  <date>2026-11-30T12:00:00Z</date>
  <key>OpaqueBlob</key>
  <data>YWJj</data>`,
        { binary: true },
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: true, mode: "managed", source: machinePlist },
      );

      // User-scoped MDM profile overrides /Library/Preferences
      const userManagedPlist = path.join(managedDir, "alice", `${domain}.plist`);
      await writePlist(
        userManagedPlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <string>self</string>`,
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: false, mode: "self", source: userManagedPlist },
      );

      // Device-level MDM profile overrides user-scoped MDM profile (case-insensitive)
      const deviceManagedPlist = path.join(managedDir, `${domain}.plist`);
      await writePlist(
        deviceManagedPlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <string>MANAGED</string>`,
        { binary: true },
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: true, mode: "managed", source: deviceManagedPlist },
      );

      // Non-string values (boolean/integer) do not match "managed"
      await writePlist(
        deviceManagedPlist,
        `  <key>${MACOS_MANAGED_UPDATE_PREFERENCE_KEY}</key>
  <true/>`,
      );
      assert.deepEqual(
        await readMacosManagedUpdatePolicy({
          platform: "darwin",
          domain,
          username: "alice",
          managedPreferencesDir: managedDir,
          machinePreferencesDir: machineDir,
        }),
        { managed: false, mode: "self", source: deviceManagedPlist },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("readWindowsManagedUpdatePolicy", () => {
  const [machine, user] = WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS;
  const parent = String.raw`HKLM\SOFTWARE\Policies`;
  const software = String.raw`HKLM\SOFTWARE`;
  const expand = key => key.replace(/^HKLM/, "HKEY_LOCAL_MACHINE").replace(/^HKCU/, "HKEY_CURRENT_USER");
  const listing = (key, ...rows) => `\r\n${expand(key)}\r\n${rows.join("\r\n")}\r\n`;
  const absent = { managed: false, mode: "self", source: null };
  const localized = ["Erreur : clé introuvable.", "Fehler: Schlüssel nicht gefunden.", "エラー: キーが見つかりませんでした。"];
  const failed = (stderr = "") => Object.assign(new Error("registry query failed"), { code: 1, stderr });

  async function probe(responses, expectedKeys) {
    const keys = [];
    const warnings = [];
    const policy = await readWindowsManagedUpdatePolicy({
      platform: "win32", env: { SystemRoot: "C:\\Windows" }, warn: message => warnings.push(message),
      execReg: async (file, args, options) => {
        assert.equal(file, "C:\\Windows\\System32\\reg.exe");
        assert.deepEqual(args, ["query", args[1], "/reg:64"]);
        assert.ok(options.timeout > 0 && options.timeout <= 1_500);
        assert.equal(options.windowsHide, true);
        keys.push(args[1]);
        assert.ok(responses.has(args[1]), `unexpected registry query: ${args[1]}`);
        const result = responses.get(args[1]);
        if (result instanceof Error) throw result;
        return { stdout: result };
      },
    });
    assert.deepEqual(keys, expectedKeys);
    return { policy, warnings };
  }

  it("does not start a registry probe off Windows", async () => {
    for (const platform of ["darwin", "linux"]) {
      const policy = await readWindowsManagedUpdatePolicy({ platform, execReg: async () => assert.fail("unexpected Windows registry query") });
      assert.deepEqual(policy, absent);
    }
  });

  for (const stderr of localized) {
    it(`confirms an absent parent without reading localized diagnostics: ${stderr}`, async () => {
      const answer = await probe(new Map([
        [machine, failed(stderr)], [parent, failed(stderr)], [software, listing(software, `${expand(parent)}Extra`)], [user, listing(user)],
      ]), [machine, parent, software, user]);
      assert.deepEqual(answer, { policy: absent, warnings: [] });
    });
  }

  it("replays the German Windows Server 2025 headerless Policies listings with no OpenWork policy", async () => {
    const stderr = "FEHLER: Der angegebene Registrierungsschl?ssel bzw. Wert wurde nicht gefunden.\r\n";
    const userParent = String.raw`HKCU\SOFTWARE\Policies`;
    const answer = await probe(new Map([
      [machine, failed(stderr)],
      [parent, "HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n"],
      [user, failed(stderr)],
      [userParent, "HKEY_CURRENT_USER\\SOFTWARE\\Policies\\Microsoft\r\nHKEY_CURRENT_USER\\SOFTWARE\\Policies\\Power\r\n"],
    ]), [machine, parent, user, userParent]);
    assert.deepEqual(answer, { policy: absent, warnings: [] });
  });

  for (const stdout of ["", "\r\n\r\n", `\r\n${expand(parent)}\r\n\r\n`]) {
    it(`accepts an empty Policies listing: ${JSON.stringify(stdout)}`, async () => {
      const answer = await probe(new Map([
        [machine, failed(localized[1])], [parent, stdout], [user, "\r\n"],
      ]), [machine, parent, user]);
      assert.deepEqual(answer, { policy: absent, warnings: [] });
    });
  }

  for (const mode of ["managed", "in_app"]) {
    it(`honors a headerless ${mode} value listing`, async () => {
      const { policy } = await probe(new Map([
        [machine, `\r\n    OpenWorkUpdateMode    REG_SZ    ${mode}\r\n\r\n`],
      ]), [machine]);
      assert.deepEqual(policy, { managed: mode === "managed", mode, source: machine });
    });
  }

  it("confirms an absent OpenWork key by exact parent child name, then checks HKCU", async () => {
    const { policy } = await probe(new Map([
      [machine, failed()], [parent, listing(parent, `${expand(machine)}Other`)],
      [user, listing(user, "    OpenWorkUpdateMode    REG_SZ    managed")],
    ]), [machine, parent, user]);
    assert.deepEqual(policy, { managed: true, mode: "managed", source: user });
  });

  it("falls through when a readable OpenWork key has no update value", async () => {
    const answer = await probe(new Map([
      [machine, listing(machine, "    Other value    REG_SZ    something", `${expand(machine)}\\Child`)], [user, listing(user)],
    ]), [machine, user]);
    assert.deepEqual(answer, { policy: absent, warnings: [] });
  });

  for (const [value, mode] of [["REG_SZ    MANAGED", "managed"], ["REG_SZ    IN_APP", "in_app"], ["REG_DWORD    0x1", "self"]]) {
    it(`honors a machine ${mode} policy over HKCU`, async () => {
      const { policy } = await probe(new Map([[machine, listing(machine, `    OpenWorkUpdateMode    ${value}`)]]), [machine]);
      assert.deepEqual(policy, { managed: mode === "managed", mode, source: machine });
    });
  }

  it("blocks when a successful parent listing shows the unreadable OpenWork key", async () => {
    const { policy, warnings } = await probe(new Map([
      [machine, failed("FEHLER: Zugriff verweigert.")], [parent, `${expand(machine).toUpperCase()}\r\n`],
    ]), [machine, parent]);
    assert.equal(policy.managed, true);
    assert.match(warnings[0], /blocking updates.*registry listing/);
  });

  it("retries a timeout once with the same key and uses the successful policy", async () => {
    let attempts = 0;
    const warnings = [];
    const policy = await readWindowsManagedUpdatePolicy({
      platform: "win32", warn: message => warnings.push(message),
      execReg: async (_file, args) => {
        assert.deepEqual(args, ["query", machine, "/reg:64"]);
        if (++attempts === 1) throw Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" });
        return { stdout: listing(machine, "    OpenWorkUpdateMode    REG_SZ    in_app") };
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(warnings, []);
    assert.deepEqual(policy, { managed: false, mode: "in_app", source: machine });
  });

  it("caps a retry to the time remaining in the shared read budget", async t => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const timeouts = [];
    const policy = await readWindowsManagedUpdatePolicy({
      platform: "win32", warn: () => {},
      execReg: async (_file, args, options) => {
        timeouts.push(options.timeout);
        if (args[1] === machine) {
          now = 4_000;
          return { stdout: listing(machine) };
        }
        now += options.timeout;
        throw Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" });
      },
    });
    assert.deepEqual(timeouts, [1_500, 1_500, 500]);
    assert.equal(now, 6_000);
    assert.equal(policy.managed, true);
  });

  for (const [result, reason, policyReadError = "unreadable", attempts = 1] of [
    [Object.assign(new Error("two consecutive timeouts"), { killed: true, signal: "SIGTERM" }), /timed out/, "timeout", 2],
    [Object.assign(new Error("maxBuffer exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true }), /read or validate/],
    [Object.assign(new Error("unexpected exit"), { code: 2 }), /read or validate/],
    ["unrecognized output", /read or validate/],
    [listing(machine, "    OpenWorkUpdateMode    damaged row"), /read or validate/],
  ]) {
    it(`blocks on ${result instanceof Error ? result.message : "garbled exit-0 output"}`, async () => {
      const { policy, warnings } = await probe(new Map([[machine, result]]), Array(attempts).fill(machine));
      assert.equal(policy.managed, true);
      assert.equal(policy.policyReadError, policyReadError);
      assert.match(warnings[0], reason);
    });
  }
});

it("native Windows reg.exe lists the 64-bit view, distinguishes absent keys, and reads both policy modes", { skip: process.platform !== "win32" }, async t => {
  const parent = `HKCU\\Software\\OpenWorkRegistryTest-${randomUUID()}`;
  const key = `${parent}\\Policies\\OpenWork`;
  const regExe = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  const call = (...args) => execFileAsync(regExe, [...args, "/reg:64"], { timeout: 5_000, windowsHide: true });
  await call("add", parent, "/f");
  t.after(() => call("delete", parent, "/f"));
  const read = () => readWindowsManagedUpdatePolicy({ registryPaths: [key] });
  await assert.rejects(() => call("query", key), { code: 1 });
  assert.deepEqual(await read(), { managed: false, mode: "self", source: null });
  await call("add", `${parent}\\Policies`, "/f");
  assert.deepEqual(await read(), { managed: false, mode: "self", source: null });
  await call("add", key, "/f");
  const expanded = key.replace(/^HKCU/, "HKEY_CURRENT_USER");
  assert.ok((await call("query", `${parent}\\Policies`)).stdout.split(/\r?\n/).includes(expanded));
  assert.deepEqual(await read(), { managed: false, mode: "self", source: null });
  for (const mode of ["managed", "in_app"]) {
    await call("add", key, "/v", "OpenWorkUpdateMode", "/t", "REG_SZ", "/d", mode, "/f");
    assert.match((await call("query", key)).stdout, /OpenWorkUpdateMode\s+REG_SZ\s+(managed|in_app)/);
    assert.deepEqual(await read(), { managed: mode === "managed", mode, source: key });
  }
});

describe("readLinuxManagedUpdatePolicy", () => {
  function statEntry({ file = false, dir = false, uid = 0, mode = 0o100644, size = 64 } = {}) {
    return {
      isFile: () => file,
      isDirectory: () => dir,
      uid,
      mode,
      size,
    };
  }

  it("returns unmanaged off Linux without touching the filesystem", async () => {
    let called = false;
    for (const platform of ["darwin", "win32"]) {
      const policy = await readLinuxManagedUpdatePolicy({
        platform,
        lstatPath: async () => {
          called = true;
          return statEntry({ file: true });
        },
      });
      assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    }
    assert.equal(called, false);
  });

  it("returns unmanaged quietly when /etc/openwork/policies.json does not exist", async () => {
    const warnings = [];
    const policy = await readLinuxManagedUpdatePolicy({
      platform: "linux",
      lstatPath: async () => {
        const error = new Error("ENOENT");
        Object.assign(error, { code: "ENOENT" });
        throw error;
      },
      warn: (message) => warnings.push(message),
    });
    assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    assert.deepEqual(warnings, []);
  });

  it("honors a root-owned, non-group/world-writable /etc/openwork/policies.json", async () => {
    const warnings = [];
    const lstatPath = async (target) => (
      target === LINUX_MANAGED_UPDATE_POLICY_PATH
        ? statEntry({ file: true, uid: 0, mode: 0o100644 })
        : statEntry({ dir: true, uid: 0, mode: 0o40755 })
    );

    assert.deepEqual(
      await readLinuxManagedUpdatePolicy({
        platform: "linux",
        lstatPath,
        readTextFile: async () => JSON.stringify({ OpenWorkUpdateMode: "MANAGED" }),
        warn: (message) => warnings.push(message),
      }),
      { managed: true, mode: "managed", source: LINUX_MANAGED_UPDATE_POLICY_PATH },
    );

    assert.deepEqual(
      await readLinuxManagedUpdatePolicy({
        platform: "linux",
        lstatPath,
        readTextFile: async () => JSON.stringify({ OpenWorkUpdateMode: "self" }),
        warn: (message) => warnings.push(message),
      }),
      { managed: false, mode: "self", source: LINUX_MANAGED_UPDATE_POLICY_PATH },
    );
    assert.deepEqual(warnings, []);
  });

  it("ignores untrusted policy files and blocks unreadable trusted policy", async () => {
    const unsafeCases = [
      {
        name: "non-root file owner",
        fileStat: statEntry({ file: true, uid: 1000, mode: 0o100644 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40755 }),
        content: '{"OpenWorkUpdateMode":"managed"}',
      },
      {
        name: "group-writable file",
        fileStat: statEntry({ file: true, uid: 0, mode: 0o100664 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40755 }),
        content: '{"OpenWorkUpdateMode":"managed"}',
      },
      {
        name: "world-writable file",
        fileStat: statEntry({ file: true, uid: 0, mode: 0o100646 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40755 }),
        content: '{"OpenWorkUpdateMode":"managed"}',
      },
      {
        name: "symlink / non-regular file",
        fileStat: statEntry({ file: false, uid: 0, mode: 0o120777 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40755 }),
        content: '{"OpenWorkUpdateMode":"managed"}',
      },
      {
        name: "non-root parent directory",
        fileStat: statEntry({ file: true, uid: 0, mode: 0o100644 }),
        parentStat: statEntry({ dir: true, uid: 1000, mode: 0o40755 }),
        content: '{"OpenWorkUpdateMode":"managed"}',
      },
      {
        name: "group-writable parent directory",
        fileStat: statEntry({ file: true, uid: 0, mode: 0o100644 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40775 }),
        content: '{"OpenWorkUpdateMode":"managed"}',
      },
      {
        name: "malformed JSON",
        fileStat: statEntry({ file: true, uid: 0, mode: 0o100644 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40755 }),
        content: "{not-json",
      },
      {
        name: "non-object JSON",
        fileStat: statEntry({ file: true, uid: 0, mode: 0o100644 }),
        parentStat: statEntry({ dir: true, uid: 0, mode: 0o40755 }),
        content: '["managed"]',
      },
    ];

    for (const testCase of unsafeCases) {
      const warnings = [];
      const policy = await readLinuxManagedUpdatePolicy({
        platform: "linux",
        lstatPath: async (target) => (
          target === LINUX_MANAGED_UPDATE_POLICY_PATH ? testCase.fileStat : testCase.parentStat
        ),
        readTextFile: async () => testCase.content,
        warn: (message) => warnings.push(message),
      });
      assert.deepEqual(
        policy,
        ["malformed JSON", "non-object JSON"].includes(testCase.name)
          ? { managed: true, mode: "managed", source: LINUX_MANAGED_UPDATE_POLICY_PATH, policyReadError: "unreadable" }
          : { managed: false, mode: "self", source: null },
        testCase.name,
      );
      assert.equal(warnings.length, 1, `expected warning for ${testCase.name}`);
    }
  });
});

describe("readManagedUpdatePolicy", () => {
  it("returns unmanaged for unrecognized platforms", async () => {
    assert.deepEqual(
      await readManagedUpdatePolicy({ platform: "freebsd" }),
      { managed: false, mode: "self", source: null },
    );
  });
});
