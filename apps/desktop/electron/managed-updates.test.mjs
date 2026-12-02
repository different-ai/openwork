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
  parseWindowsRegistryPolicyOutput,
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

describe("parseWindowsRegistryPolicyOutput", () => {
  it("parses REG_SZ values across CRLF, LF, and case variants", () => {
    const standard = [
      "",
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\OpenWork",
      "    OpenWorkUpdateMode    REG_SZ    managed",
      "",
    ].join("\r\n");
    assert.deepEqual(parseWindowsRegistryPolicyOutput(standard), {
      present: true,
      type: "REG_SZ",
      value: "managed",
    });

    const uppercase = "    openworkupdatemode    REG_SZ    MANAGED   \n";
    assert.deepEqual(parseWindowsRegistryPolicyOutput(uppercase), {
      present: true,
      type: "REG_SZ",
      value: "MANAGED",
    });
  });

  it("treats empty REG_SZ and missing values as absent, and rejects non-REG_SZ types", () => {
    assert.deepEqual(
      parseWindowsRegistryPolicyOutput("    OpenWorkUpdateMode    REG_SZ    \r\n"),
      { present: false, type: "REG_SZ", value: null },
    );
    assert.deepEqual(
      parseWindowsRegistryPolicyOutput("HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\OpenWork\r\n    OtherKey    REG_SZ    managed\r\n"),
      { present: false, type: null, value: null },
    );
    assert.deepEqual(
      parseWindowsRegistryPolicyOutput("    OpenWorkUpdateMode    REG_DWORD    0x1\r\n"),
      { present: true, type: "REG_DWORD", value: null },
    );
    assert.deepEqual(
      parseWindowsRegistryPolicyOutput("    OpenWorkUpdateMode    REG_EXPAND_SZ    managed\r\n"),
      { present: true, type: "REG_EXPAND_SZ", value: null },
    );
  });
});

describe("readWindowsManagedUpdatePolicy", () => {
  it("returns unmanaged off Windows without invoking reg.exe", async () => {
    let called = false;
    for (const platform of ["darwin", "linux"]) {
      const policy = await readWindowsManagedUpdatePolicy({
        platform,
        execReg: async () => {
          called = true;
          return { stdout: "    OpenWorkUpdateMode    REG_SZ    managed\r\n" };
        },
      });
      assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    }
    assert.equal(called, false);
  });

  it("queries HKLM then HKCU using fixed reg.exe arguments with HKLM precedence", async () => {
    const calls = [];
    const responses = new Map([
      [
        WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[0],
        () => Promise.reject(Object.assign(new Error("registry query failed"), { code: 1, stderr: "ERROR: The system was unable to find the specified registry key or value." })),
      ],
      [
        WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[1],
        async () => ({
          stdout: "\r\nHKEY_CURRENT_USER\\SOFTWARE\\Policies\\OpenWork\r\n    OpenWorkUpdateMode    REG_SZ    managed\r\n",
        }),
      ],
    ]);

    const policy = await readWindowsManagedUpdatePolicy({
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      execRegistryProbe: async (file, args, options) => {
        assert.equal(file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
        assert.match(args[3], /RegistryHive\]::LocalMachine.*RegistryView\]::Registry64/);
        assert.ok(args[3].includes("'SOFTWARE\\Policies\\OpenWork'"));
        assert.match(args[3], /GetSubKeyNames\(\).*GetValueNames\(\)/);
        assert.deepEqual(options, { timeout: 2_000, windowsHide: true });
        return { stdout: "absent\r\n" };
      },
      execReg: async (file, args, options) => {
        calls.push({ file, args, options });
        const handler = responses.get(args[1]);
        if (!handler) throw new Error("not found");
        return handler();
      },
    });

    assert.deepEqual(policy, {
      managed: true,
      mode: "managed",
      source: "HKCU\\SOFTWARE\\Policies\\OpenWork",
    });
    assert.deepEqual(calls, [
      {
        file: "C:\\Windows\\System32\\reg.exe",
        args: ["query", "HKLM\\SOFTWARE\\Policies\\OpenWork", "/v", "OpenWorkUpdateMode", "/reg:64"],
        options: { timeout: 2_000, windowsHide: true },
      },
      {
        file: "C:\\Windows\\System32\\reg.exe",
        args: ["query", "HKCU\\SOFTWARE\\Policies\\OpenWork", "/v", "OpenWorkUpdateMode", "/reg:64"],
        options: { timeout: 2_000, windowsHide: true },
      },
    ]);
  });

  it("lets HKLM explicit self or non-string override HKCU managed without falling through", async () => {
    for (const hklmLine of [
      "    OpenWorkUpdateMode    REG_SZ    self\r\n",
      "    OpenWorkUpdateMode    REG_DWORD    0x1\r\n",
    ]) {
      const queried = [];
      const policy = await readWindowsManagedUpdatePolicy({
        platform: "win32",
        execReg: async (_file, args) => {
          queried.push(args[1]);
          if (args[1] === WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[0]) {
            return { stdout: hklmLine };
          }
          return { stdout: "    OpenWorkUpdateMode    REG_SZ    managed\r\n" };
        },
      });
      assert.deepEqual(policy, {
        managed: false,
        mode: "self",
        source: "HKLM\\SOFTWARE\\Policies\\OpenWork",
      });
      assert.deepEqual(queried, ["HKLM\\SOFTWARE\\Policies\\OpenWork"]);
    }
  });

  for (const stderr of [
    "Erreur : Le système n’a pas trouvé la clé ou la valeur de Registre spécifiée.",
    "Fehler: Der angegebene Registrierungsschlüssel bzw. Wert wurde nicht gefunden.",
    "エラー: 指定されたレジストリ キーまたは値が見つかりませんでした。",
  ]) {
    it(`accepts confirmed absence with localized reg.exe stderr: ${stderr}`, async () => {
      const probes = [];
      const policy = await readWindowsManagedUpdatePolicy({
        platform: "win32",
        execReg: async () => { throw Object.assign(new Error("registry query failed"), { code: 1, stdout: "", stderr }); },
        execRegistryProbe: async (_file, args) => {
          probes.push(args[3]);
          return { stdout: "absent\r\n" };
        },
      });
      assert.equal(probes.length, 2);
      assert.match(probes[1], /RegistryHive\]::CurrentUser/);
      assert.deepEqual(policy, { managed: false, mode: "self", source: null });
    });
  }

  it("blocks when reg.exe times out or returns unexpected success output", async () => {
    for (const execReg of [
      async () => { throw Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" }); },
      async () => { throw Object.assign(new Error("unexpected exit"), { code: 2 }); },
      async () => ({ stdout: "unrecognized output" }),
    ]) {
      let probed = false;
      const policy = await readWindowsManagedUpdatePolicy({
        platform: "win32", execReg, warn: () => {},
        execRegistryProbe: async () => { probed = true; return { stdout: "absent" }; },
      });
      assert.equal(probed, false);
      assert.equal(policy.managed, true);
    }
  });
});

it("a Windows registry read error blocks rather than falling through to HKCU", async () => {
  const warnings = [];
  const sources = [];
  const policy = await readWindowsManagedUpdatePolicy({
    platform: "win32", warn: message => warnings.push(message),
    execRegistryProbe: async () => { throw new Error("Registry access denied"); },
    execReg: async (_file, args) => {
      sources.push(args[1]);
      throw Object.assign(new Error("access denied"), { code: 1, stderr: "ERROR: Access is denied." });
    },
  });
  assert.deepEqual(sources, [WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS[0]]);
  assert.equal(policy.managed, true);
  assert.match(warnings[0], /blocking updates.*Windows/);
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
