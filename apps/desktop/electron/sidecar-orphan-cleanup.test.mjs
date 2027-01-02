import assert from "node:assert/strict";
import test from "node:test";
import {
  commandMatchesPackagedSidecar,
  orphanedPackagedSidecarPids,
  parsePsProcessRows,
  reapOrphanedPackagedSidecars,
} from "./sidecar-orphan-cleanup.mjs";

const bundle = "/Applications/OpenWork Beta.app/Contents";
const sidecarDir = `${bundle}/Resources/sidecars`;
const appExecutable = `${bundle}/MacOS/OpenWork`;
const selfPid = 88463;
const options = { sidecarDirs: [sidecarDir], appExecutables: [appExecutable], selfPid };

function processRow(pid, ppid, command) {
  return { pid, ppid, command };
}

function sidecarCommand(binary) {
  return `${sidecarDir}/${binary} serve --port 4096`;
}

for (const parentName of ["OpenWork", "Custom Brand"]) {
  test(`spares both packaged sidecars when ps shows the live app as ${parentName}`, () => {
    const parentPid = 88464;
    const rows = [
      processRow(parentPid, 1, parentName),
      processRow(88465, parentPid, sidecarCommand("opencode")),
      processRow(88466, parentPid, sidecarCommand("opencode2")),
    ];

    assert.deepEqual(orphanedPackagedSidecarPids(rows, options), []);
  });
}

test("selects reparented canonical and legacy target-triple sidecars after a crash", () => {
  const binaries = [
    "opencode",
    "opencode2",
    "opencode-aarch64-apple-darwin",
    "opencode2-x86_64-apple-darwin",
  ];
  const rows = binaries.map((binary, index) => processRow(88465 + index, 1, sidecarCommand(binary)));

  assert.deepEqual(orphanedPackagedSidecarPids(rows, options), [88465, 88466, 88467, 88468]);
});

for (const [description, executable] of [
  ["unquoted", `${sidecarDir}/opencode2`],
  ["double-quoted", `"${sidecarDir}/opencode2"`],
  ["single-quoted", `'${sidecarDir}/opencode2'`],
]) {
  test(`matches a ${description} executable in a spaced macOS bundle, but only reaps orphans`, () => {
    const command = `${executable} serve --port 4096`;
    const parentPid = 88464;
    const rows = [
      processRow(parentPid, 1, "OpenWork"),
      processRow(88465, 1, command),
      processRow(88466, parentPid, command),
    ];

    assert.equal(commandMatchesPackagedSidecar(command, options.sidecarDirs), true);
    assert.deepEqual(orphanedPackagedSidecarPids(rows, options), [88465]);
  });
}

test("rejects unrelated executables, sibling directories and non-serve subcommands", () => {
  const sidecarDirs = ["/install/sidecars"];
  const commands = [
    "/usr/bin/example --label /install/sidecars",
    "/usr/bin/opencode2 serve --label /install/sidecars",
    "/usr/bin/example --label /install/sidecars/opencode2 serve",
    "/install/sidecars-other/opencode2 serve",
    "/install/sidecars/opencode2 serve-other",
    "/install/sidecars/opencode2 version",
    "/install/sidecars/opencode2 version serve",
  ];

  for (const command of commands) {
    assert.equal(commandMatchesPackagedSidecar(command, sidecarDirs), false, command);
  }
  const valid = "/install/sidecars/opencode2 serve --port 4096";
  const rows = [
    processRow(88465, 1, valid),
    ...commands.map((command, index) => processRow(88466 + index, 1, command)),
  ];
  assert.deepEqual(orphanedPackagedSidecarPids(rows, { ...options, sidecarDirs }), [88465]);
});

test("spares self, own children, and sidecars whose non-init parent is missing from ps", () => {
  const command = sidecarCommand("opencode2");
  const rows = [
    processRow(selfPid, 1, command),
    processRow(88465, selfPid, command),
    processRow(88466, 88464, command),
    processRow(88467, 1, command),
  ];

  assert.deepEqual(orphanedPackagedSidecarPids(rows, options), [88467]);
});

test("does not treat children of PID 1 as orphans when the current app is PID 1", () => {
  const rows = [processRow(88465, 1, sidecarCommand("opencode2"))];

  assert.deepEqual(orphanedPackagedSidecarPids(rows, { ...options, selfPid: 1 }), []);
});

test("does not treat children of PID 1 as orphans when PID 1 is an app executable", () => {
  const rows = [
    processRow(1, 0, `${appExecutable} --profile smoke`),
    processRow(88465, 1, sidecarCommand("opencode2")),
  ];

  assert.deepEqual(orphanedPackagedSidecarPids(rows, options), []);
});

test("parsePsProcessRows parses pid, ppid, and spaced commands while ignoring malformed lines", () => {
  const rows = parsePsProcessRows([
    "  88464     1 OpenWork",
    `  88465 88464 ${sidecarCommand("opencode2")}`,
    "  0 1 invalid-pid",
    "  not-a-row",
  ].join("\n"));

  assert.deepEqual(rows, [
    processRow(88464, 1, "OpenWork"),
    processRow(88465, 88464, sidecarCommand("opencode2")),
  ]);
});

test("reapOrphanedPackagedSidecars skips Windows and failed ps snapshots without signaling", async () => {
  const calls = [];
  let listed = 0;

  await reapOrphanedPackagedSidecars({
    ...options,
    platform: "win32",
    listRows: () => {
      listed++;
      return [processRow(88465, 1, sidecarCommand("opencode2"))];
    },
    killPid: (pid, signal) => calls.push([pid, signal]),
    delay: async () => {},
  });
  assert.equal(listed, 0);
  assert.deepEqual(calls, []);

  await reapOrphanedPackagedSidecars({
    ...options,
    platform: "darwin",
    listRows: () => null,
    killPid: (pid, signal) => calls.push([pid, signal]),
    delay: async () => {},
  });
  assert.deepEqual(calls, []);
});

test("reapOrphanedPackagedSidecars rechecks ps before SIGKILL to avoid signaling a reused PID", async () => {
  const calls = [];
  const snapshots = [
    [
      processRow(88465, 1, sidecarCommand("opencode")),
      processRow(88466, 1, sidecarCommand("opencode2")),
      processRow(88467, 88464, sidecarCommand("opencode2")),
    ],
    [
      processRow(88465, 1, "/usr/bin/reused-process --other"),
      processRow(88466, 1, sidecarCommand("opencode2")),
      processRow(88468, 1, sidecarCommand("opencode2")),
    ],
  ];

  await reapOrphanedPackagedSidecars({
    ...options,
    platform: "darwin",
    listRows: () => snapshots.shift() ?? [],
    killPid: (pid, signal) => {
      calls.push([pid, signal]);
      return true;
    },
    delay: async () => {},
  });

  assert.deepEqual(calls, [
    [88465, "SIGTERM"],
    [88466, "SIGTERM"],
    [88466, "SIGKILL"],
  ]);
});
