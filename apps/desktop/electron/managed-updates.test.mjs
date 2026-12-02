import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
    assert.deepEqual(policy, { managed: true, mode: "managed", source: attempted[1] });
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
  it("does not start a registry probe off Windows", async () => {
    for (const platform of ["darwin", "linux"]) {
      const policy = await readWindowsManagedUpdatePolicy({
        platform,
        execRegistryProbe: async () => assert.fail("unexpected Windows registry probe"),
      });
      assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    }
  });

  for (const [stdout, expected] of [
    ["absent\r\n", { managed: false, mode: "self", source: null }],
    ["0:managed\r\n", { managed: true, mode: "managed", source: WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[0] }],
    ["0:in_app\r\n", { managed: false, mode: "in_app", source: WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[0] }],
    ["0:self\r\n", { managed: false, mode: "self", source: WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[0] }],
    ["1:managed\r\n", { managed: true, mode: "managed", source: WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[1] }],
  ]) {
    it(`reads ${JSON.stringify(stdout.trim())} using one read-only 64-bit registry probe`, async () => {
      let calls = 0;
      const policy = await readWindowsManagedUpdatePolicy({
        platform: "win32", env: { SystemRoot: "C:\\Windows" },
        execRegistryProbe: async (file, args, options) => {
          calls++;
          assert.equal(file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
          assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
          assert.match(args[3], /LocalMachine.*CurrentUser/);
          assert.match(args[3], /RegistryView\]::Registry64/);
          assert.match(args[3], /OpenSubKey\(\$part, \$false\)/);
          assert.deepEqual(options, { timeout: 3_000, windowsHide: true });
          return { stdout };
        },
      });
      assert.equal(calls, 1);
      assert.deepEqual(policy, expected);
    });
  }

  it("recovers from one probe timeout without falsely managing an absent or in-app policy", async () => {
    for (const stdout of ["absent", "0:in_app"]) {
      const warnings = [];
      let attempts = 0;
      const policy = await readWindowsManagedUpdatePolicy({
        platform: "win32", warn: message => warnings.push(message),
        execRegistryProbe: async () => {
          if (++attempts === 1) throw Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" });
          return { stdout };
        },
      });
      assert.equal(attempts, 2);
      assert.equal(policy.managed, false);
      assert.deepEqual(warnings, []);
    }
  });

  it("fails closed on a second timeout, permission failure, or malformed probe output", async () => {
    for (const [exec, expectedAttempts, reason] of [
      [async () => { throw Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" }); }, 2, /timed out after retry/],
      [async () => { throw Object.assign(new Error("access denied"), { code: 1, stderr: "Accès refusé" }); }, 1, /probe failed/],
      [async () => ({ stdout: "unrecognized output" }), 1, /unexpected output/],
    ]) {
      let attempts = 0;
      const warnings = [];
      const policy = await readWindowsManagedUpdatePolicy({
        platform: "win32", warn: message => warnings.push(message),
        execRegistryProbe: async () => { attempts++; return exec(); },
      });
      assert.equal(attempts, expectedAttempts);
      assert.equal(policy.managed, true);
      assert.match(warnings[0], reason);
    }
  });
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
          ? { managed: true, mode: "managed", source: LINUX_MANAGED_UPDATE_POLICY_PATH }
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
