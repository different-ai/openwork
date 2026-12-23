import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, readdir, realpath, stat } from "node:fs/promises";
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
  for (let i = 0; i < apps.count; i++) paths.push(ObjC.unwrap(apps.objectAtIndex(i).path));
  return JSON.stringify({ preferred: preferred.isNil() ? null : ObjC.unwrap(preferred.path), paths });
}`;

/** @param {unknown} value @returns {value is string} */
function isMacApplicationPath(value) {
  return typeof value === "string" && path.posix.isAbsolute(value) && value.endsWith(".app") &&
    !value.includes("\0") && path.posix.basename(value) !== ".app";
}

/** @param {string} output @returns {{ preferred: string | null; paths: string[] }} */
export function parseLaunchServicesOutput(output) {
  try {
    const payload = JSON.parse(output);
    if (Array.isArray(payload?.paths)) {
      return {
        preferred: isMacApplicationPath(payload.preferred) ? payload.preferred : null,
        paths: [...new Set(payload.paths.filter(isMacApplicationPath))],
      };
    }
  } catch {}
  return { preferred: null, paths: [] };
}

/** @typedef {{ name: string; appPath: string; canonical: string }} MacApplication */

/**
 * Keep the explicit default even if it lives outside the usual app locations.
 * For other handlers, prefer installed copies over downloads before deduping.
 * @param {MacApplication[]} apps
 * @param {string | null} preferred
 * @param {string} home
 */
export function rankMacApplications(apps, preferred, home) {
  const trusted = ["/Applications", "/System/Applications", "/System/Library/CoreServices", path.posix.join(home, "Applications")];
  const excluded = ["/Volumes", path.posix.join(home, ".Trash"), path.posix.join(home, "Library/Caches"),
    path.posix.join(home, "Library/Developer/Xcode/DerivedData")];
  const inside = (file, dirs) => dirs.some((dir) => path.posix.normalize(file).startsWith(`${dir}/`));
  const rank = (entry) => entry.appPath === preferred ? 0 : inside(entry.appPath, trusted) ? 1 : 2;
  const seenPaths = new Set();
  const seenNames = new Set();
  return apps.filter((entry) => entry.appPath === preferred ||
    (!inside(entry.appPath, excluded) && !inside(entry.canonical, excluded)))
    .sort((a, b) => rank(a) - rank(b))
    .flatMap(({ name, appPath, canonical }) => {
      if (seenPaths.has(canonical) || seenNames.has(name)) return [];
      seenPaths.add(canonical);
      seenNames.add(name);
      return [{ name, appPath }];
    });
}

const desktopEscapes = { s: " ", n: "\n", t: "\t", r: "\r", "\\": "\\" };

/** @param {string | undefined} value */
function unescapeDesktopString(value) {
  return value?.replace(/\\([sntr\\])/g, (_, escape) => desktopEscapes[escape]);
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
    name: unescapeDesktopString(fields.get("Name")),
    tryExec: unescapeDesktopString(fields.get("TryExec")),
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

/** @param {string} output @returns {string[]} */
export function parseGioMimeOutput(output) {
  const groups = {
    "Recommended applications:": [],
    "Registered applications:": [],
    "Fallback applications:": [],
  };
  // IDs, not paths: only files found in the XDG application scan are eligible.
  const desktopId = /^[^/\\\t\r\n\0]+\.desktop$/;
  let preferred;
  let group;
  for (const line of output.split(/\r?\n/)) {
    const defaultId = /^Default application for [^:]+: (.+)$/.exec(line)?.[1];
    if (defaultId && desktopId.test(defaultId)) preferred = defaultId;
    if (line.startsWith("\t")) {
      const id = line.slice(1);
      if (desktopId.test(id)) group?.push(id);
    } else {
      group = Object.hasOwn(groups, line) ? groups[line] : undefined;
    }
  }
  return [...new Set([...(preferred ? [preferred] : []), ...Object.values(groups).flat()])];
}

/** @param {NodeJS.ProcessEnv} env @param {string} home */
function linuxApplicationDirectories(env, home) {
  const userData = env.XDG_DATA_HOME;
  const systemData = env.XDG_DATA_DIRS || "/usr/local/share:/usr/share";
  return [userData && path.isAbsolute(userData) ? userData : path.join(home, ".local/share"),
    ...systemData.split(":").filter((dir) => path.isAbsolute(dir)),
  ].map((dir) => path.join(dir, "applications"));
}

/** @param {string} executable @param {string | undefined} searchPath */
async function hasTryExec(executable, searchPath) {
  if (!executable || executable.includes("\0")) return false;
  const candidates = path.isAbsolute(executable) ? [executable] : executable.includes("/") ? [] :
    (searchPath ?? "/usr/bin:/bin").split(path.delimiter).map((dir) => path.resolve(dir, executable));
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return true;
    } catch {}
  }
  return false;
}

/** @param {{ name: string; appPath: string }} a @param {{ name: string; appPath: string }} b */
function byApplicationName(a, b) {
  return a.name.localeCompare(b.name, "en") || (a.appPath < b.appPath ? -1 : Number(a.appPath > b.appPath));
}

/**
 * Find installed applications for an already-canonicalized target. Return only
 * installed app identifiers, never the Exec command from a desktop entry.
 * @param {string} target
 * @param {{ platform?: NodeJS.Platform; run?: typeof execFileAsync; env?: NodeJS.ProcessEnv; home?: string }} [options]
 * @returns {Promise<{ name: string; appPath: string }[]>}
 */
export async function discoverOpenWithApplications(target, {
  platform = process.platform, run = execFileAsync, env = process.env, home = homedir(),
} = {}) {
  try {
    if (platform === "darwin") {
      const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", launchServicesScript, "--", target], queryOptions);
      const { preferred, paths } = parseLaunchServicesOutput(stdout);
      const candidates = new Set(preferred ? [preferred, ...paths] : paths);
      const apps = await Promise.all([...candidates].map(async (appPath) => {
        try {
          const canonical = await realpath(appPath);
          if ((await stat(canonical)).isDirectory()) return { name: path.basename(appPath, ".app"), appPath, canonical };
        } catch {}
        return null;
      }));
      return rankMacApplications(apps.filter(Boolean), preferred, home);
    }
    if (platform === "linux") {
      const gioOptions = { ...queryOptions, env: { ...env, LC_ALL: "C" } };
      const { stdout } = await run("gio", ["info", "-a", "standard::content-type", "--", target], gioOptions);
      // Read the final attribute, not text in GIO's filename/URI preamble.
      const mime = /\n +standard::content-type: ([\w.+-]+\/[\w.+-]+)$/.exec(stdout.trimEnd())?.[1];
      if (!mime) return [];

      // GIO honors removed associations. A successful empty list is not a
      // query failure: only fall back to declared MIME types if the query fails.
      const associations = await run("gio", ["mime", "--", mime], gioOptions)
        .then(({ stdout }) => parseGioMimeOutput(stdout), () => null);
      if (associations?.length === 0) return [];
      const associationOrder = associations && new Map(associations.map((id, index) => /** @type {const} */ ([id, index])));
      const seenIds = new Set();
      const tryExecChecks = new Map();
      const apps = [];
      for (const dir of linuxApplicationDirectories(env, home)) {
        const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
        for (const entry of entries) {
          if (!entry.name.endsWith(".desktop") || (!entry.isFile() && !entry.isSymbolicLink())) continue;
          const appPath = path.join(entry.parentPath, entry.name);
          // Higher-precedence entries shadow lower-precedence ones even when
          // hidden or incompatible, per the desktop file ID rules.
          const id = path.relative(dir, appPath).replaceAll(path.sep, "-");
          const rank = associationOrder?.get(id);
          if ((associationOrder && rank === undefined) || seenIds.has(id)) continue;
          seenIds.add(id);
          try {
            const canonical = await realpath(appPath);
            if (!(await stat(canonical)).isFile()) continue;
            const { name, tryExec, hidden, noDisplay, launchable, mimeTypes } = parseDesktopEntry(await readFile(canonical, "utf8"));
            if (!name || hidden || noDisplay || !launchable || (!associationOrder && !matchesMimeType(mimeTypes, mime))) continue;
            if (tryExec) {
              if (!tryExecChecks.has(tryExec)) tryExecChecks.set(tryExec, await hasTryExec(tryExec, env.PATH));
              if (!tryExecChecks.get(tryExec)) continue;
            }
            apps.push({ name, appPath, canonical, rank: rank ?? 0 });
          } catch {}
        }
      }
      const seenPaths = new Set();
      return apps.sort((a, b) => a.rank - b.rank || byApplicationName(a, b)).flatMap(({ name, appPath, canonical }) => {
        if (seenPaths.has(canonical)) return [];
        seenPaths.add(canonical);
        return [{ name, appPath }];
      });
    }
  } catch {}
  return [];
}
