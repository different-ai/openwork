/** @param {string} command @param {string[]} [sidecarDirs] */
export function commandMatchesPackagedSidecar(command, sidecarDirs = []) {
  const value = String(command ?? "").trimStart();
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
  return sidecarDirs.some((dir) => {
    const directory = String(dir ?? "").trim();
    if (!directory) return false;
    let end = directory.length;
    while (directory[end - 1] === "/" || directory[end - 1] === "\\") end--;
    const prefix = `${quote}${directory.slice(0, end)}`;
    if (!value.startsWith(prefix)) return false;
    const separator = value[prefix.length];
    if (separator !== "/" && separator !== "\\") return false;

    const suffix = value.slice(prefix.length + 1);
    const binary = suffix.match(/^opencode2?(?:-[a-z0-9_]+(?:-[a-z0-9_]+){2,})?(?:\.exe)?/);
    if (!binary) return false;
    const tail = suffix.slice(binary[0].length);
    return tail.startsWith(quote) && /^\s+serve(?=$|\s)/.test(tail.slice(quote.length));
  });
}

/** @typedef {{ pid: number, ppid: number, command: string }} PsProcessRow */
/** @typedef {{ sidecarDirs?: string[], appExecutables?: (string | undefined)[], selfPid?: number }} PackagedSidecarOptions */

/** @param {string} stdout @returns {PsProcessRow[]} */
export function parsePsProcessRows(stdout) {
  const rows = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const match = line.match(/^[ \t]*(\d+)[ \t]+(\d+)[ \t]+(\S.*)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(ppid)) continue;
    rows.push({ pid, ppid, command: match[3] });
  }
  return rows;
}

/**
 * Sidecars from this bundle whose parent process has exited and been reparented
 * to PID 1. Relying on parent process names misses live macOS instances whose
 * process title is set to the app display name.
 *
 * @param {PsProcessRow[]} rows
 * @param {PackagedSidecarOptions} [options]
 * @returns {number[]}
 */
export function orphanedPackagedSidecarPids(rows, { sidecarDirs = [], appExecutables = [], selfPid } = {}) {
  if (selfPid === 1) return [];
  const init = rows.find((row) => row.pid === 1);
  if (init && appExecutables.some((value) => {
    const executable = String(value ?? "").trim();
    return executable && [executable, `"${executable}"`, `'${executable}'`].some((prefix) =>
      init.command.startsWith(prefix) && (init.command.length === prefix.length || /\s/.test(init.command[prefix.length])));
  })) return [];

  return rows
    .filter((row) => row.pid !== selfPid && row.ppid !== selfPid && row.ppid === 1
      && commandMatchesPackagedSidecar(row.command, sidecarDirs))
    .map((row) => row.pid);
}

/**
 * @param {PackagedSidecarOptions & {
 *   platform?: NodeJS.Platform,
 *   listRows: () => PsProcessRow[] | null,
 *   killPid: (pid: number, signal: NodeJS.Signals) => boolean | void,
 *   delay?: (ms: number) => Promise<unknown>,
 * }} options
 */
export async function reapOrphanedPackagedSidecars({
  sidecarDirs, appExecutables, selfPid, platform = process.platform, listRows, killPid,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (platform === "win32") return;
  const options = { sidecarDirs, appExecutables, selfPid };
  const rows = listRows();
  if (!rows) return;

  const signaled = new Set();
  for (const pid of orphanedPackagedSidecarPids(rows, options)) {
    if (killPid(pid, "SIGTERM") !== false) signaled.add(pid);
  }
  if (signaled.size === 0) return;

  await delay(500);
  const freshRows = listRows();
  if (!freshRows) return;
  for (const pid of orphanedPackagedSidecarPids(freshRows, options)) {
    if (signaled.has(pid)) killPid(pid, "SIGKILL");
  }
}
