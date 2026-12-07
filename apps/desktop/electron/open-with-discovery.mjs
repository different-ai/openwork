import { execFile } from "node:child_process";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const queryOptions = { timeout: 4_000, maxBuffer: 256 * 1024, encoding: /** @type {const} */ ("utf8") };

// Pass the file path as a separate argument. JSON preserves paths with spaces,
// quotes, or newlines without treating them as code or output delimiters.
const launchServicesScript = `
ObjC.import("AppKit");
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const workspace = $.NSWorkspace.sharedWorkspace;
  const preferred = workspace.URLForApplicationToOpenURL(url);
  const apps = workspace.URLsForApplicationsToOpenURL(url);
  const paths = [];
  if (!preferred.isNil()) paths.push(ObjC.unwrap(preferred.path));
  for (let i = 0; i < apps.count; i++) paths.push(ObjC.unwrap(apps.objectAtIndex(i).path));
  return JSON.stringify(paths);
}`;

/** @param {string} output @returns {string[]} */
export function parseLaunchServicesOutput(output) {
  try {
    const values = JSON.parse(output);
    if (!Array.isArray(values)) return [];
    return [...new Set(values.filter((value) =>
      typeof value === "string" && path.posix.isAbsolute(value) && value.endsWith(".app") &&
      !value.includes("\0") && path.posix.basename(value) !== ".app"
    ))];
  } catch {
    return [];
  }
}

/** @param {string} content */
export function parseDesktopEntry(content) {
  const fields = new Map();
  let inDesktopEntry = false;
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith("[")) {
      if (inDesktopEntry) break;
      inDesktopEntry = line.trimEnd() === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry) continue;
    const match = /^([\w-]+)\s*=\s*(.*)$/.exec(line);
    if (match) fields.set(match[1], match[2].trimEnd());
  }
  return {
    name: fields.get("Name"),
    hidden: fields.get("Hidden") === "true",
    noDisplay: fields.get("NoDisplay") === "true",
    launchable: fields.get("Type") === "Application" &&
      (Boolean(fields.get("Exec")) || fields.get("DBusActivatable") === "true"),
    mimeTypes: (fields.get("MimeType") ?? "").split(";").map((mime) => mime.trim()).filter(Boolean),
  };
}

/** @param {string[]} mimeTypes @param {string} targetMime */
export function matchesMimeType(mimeTypes, targetMime) {
  return mimeTypes.includes(targetMime) || mimeTypes.includes(`${targetMime.split("/")[0]}/*`);
}

function linuxApplicationDirectories() {
  const userData = process.env.XDG_DATA_HOME;
  const systemData = process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share";
  return [userData && path.isAbsolute(userData) ? userData : path.join(homedir(), ".local/share"),
    ...systemData.split(":").filter((dir) => path.isAbsolute(dir)),
  ].map((dir) => path.join(dir, "applications"));
}

/**
 * Find installed applications for an already-canonicalized target. Return only
 * installed app identifiers, never the Exec command from a desktop entry.
 * @param {string} target
 * @param {{ platform?: NodeJS.Platform; run?: typeof execFileAsync; desktopDirs?: string[] }} [options]
 * @returns {Promise<{ name: string; appPath: string }[]>}
 */
export async function discoverOpenWithApplications(target, { platform = process.platform, run = execFileAsync, desktopDirs } = {}) {
  try {
    if (platform === "darwin") {
      const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", launchServicesScript, "--", target], queryOptions);
      const apps = await Promise.all(parseLaunchServicesOutput(stdout).map(async (appPath) => {
        try {
          const canonical = await realpath(appPath);
          if ((await stat(canonical)).isDirectory()) return { name: path.basename(appPath, ".app"), appPath, canonical };
        } catch {}
        return null;
      }));
      const seenPaths = new Set();
      const seenNames = new Set();
      return apps.flatMap((entry) => {
        if (!entry || seenPaths.has(entry.canonical) || seenNames.has(entry.name)) return [];
        seenPaths.add(entry.canonical);
        seenNames.add(entry.name);
        return [{ name: entry.name, appPath: entry.appPath }];
      });
    }
    if (platform === "linux") {
      const { stdout } = await run("gio", ["info", "-a", "standard::content-type", "--", target], queryOptions);
      // Read the final attribute, not text in GIO's filename/URI preamble.
      const mime = /\n +standard::content-type: ([\w.+-]+\/[\w.+-]+)$/.exec(stdout.trimEnd())?.[1];
      if (!mime) return [];

      const seenIds = new Set();
      const seenPaths = new Set();
      const apps = [];
      for (const dir of desktopDirs ?? linuxApplicationDirectories()) {
        const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
        for (const entry of entries) {
          if (!entry.name.endsWith(".desktop") || (!entry.isFile() && !entry.isSymbolicLink())) continue;
          const appPath = path.join(entry.parentPath, entry.name);
          // Higher-precedence entries shadow lower-precedence ones even when
          // hidden or incompatible, per the desktop file ID rules.
          const id = path.relative(dir, appPath).replaceAll(path.sep, "-");
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          try {
            const canonical = await realpath(appPath);
            if (seenPaths.has(canonical) || !(await stat(canonical)).isFile()) continue;
            const { name, hidden, noDisplay, launchable, mimeTypes } = parseDesktopEntry(await readFile(canonical, "utf8"));
            if (!name || hidden || noDisplay || !launchable || !matchesMimeType(mimeTypes, mime)) continue;
            seenPaths.add(canonical);
            apps.push({ name, appPath });
          } catch {}
        }
      }
      return apps;
    }
  } catch {}
  return [];
}
