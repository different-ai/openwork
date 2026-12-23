import { execFile } from "node:child_process";
import { posix } from "node:path";
import { promisify } from "node:util";

const runIconCommand = promisify(execFile);
const ICON_SIZE = 32;
const MAX_PNG_BASE64_LENGTH = 8 * 1024;
const BATCH_SIZE = 32;
const CACHE_SIZE = 256;
const BATCH_TIMEOUT_MS = 750;
const LOOKUP_BUDGET_MS = 2_000;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

// Chromium's getFileIcon groups applications by content type on macOS.
// NSWorkspace looks up each bundle's own artwork (asset catalog or .icns).
// Keep the program static: the bundle paths reach run() only as argv.
const ICON_SCRIPT = `
ObjC.import('AppKit');
function run(paths) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const files = $.NSFileManager.defaultManager;
  return JSON.stringify(paths.map(function (appPath) {
    try {
      const isDirectory = Ref();
      if (!files.fileExistsAtPathIsDirectory(appPath, isDirectory) || !isDirectory[0]) return null;

      // Use the target bundle's icon, without Finder's alias badge on symlinks.
      const icon = workspace.iconForFile($(appPath).stringByResolvingSymlinksInPath);
      const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, ${ICON_SIZE}, ${ICON_SIZE}, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
      const context = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap);
      $.NSGraphicsContext.saveGraphicsState;
      try {
        $.NSGraphicsContext.setCurrentContext(context);
        context.setImageInterpolation($.NSImageInterpolationHigh);
        icon.drawInRect($.NSMakeRect(0, 0, ${ICON_SIZE}, ${ICON_SIZE}));
      } finally {
        $.NSGraphicsContext.restoreGraphicsState;
      }
      const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
    } catch (_) {
      return null;
    }
  }));
}
`;

/** @param {string} appPath */
function isBundlePath(appPath) {
  return typeof appPath === "string" && appPath.endsWith(".app") && posix.isAbsolute(appPath)
    && Buffer.byteLength(appPath) < 1024 && !appPath.includes("\0") && posix.normalize(appPath) === appPath;
}

/** @param {unknown} value */
function iconDataUrl(value) {
  if (typeof value !== "string" || !value || value.length > MAX_PNG_BASE64_LENGTH) return null;
  const png = Buffer.from(value, "base64");
  if (png.length < 45 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString("base64") !== value
    || png.readUInt32BE(8) !== 13 || png.toString("ascii", 12, 16) !== "IHDR"
    || png.readUInt32BE(16) !== ICON_SIZE || png.readUInt32BE(20) !== ICON_SIZE
    || !png.subarray(-12).equals(PNG_END)) return null;
  return `data:image/png;base64,${value}`;
}

/**
 * Create a main-process resolver for paths from the installed-app scan only.
 * A short TTL refreshes replaced bundles without any filesystem I/O on warm opens.
 * @param {{ run?: typeof runIconCommand; now?: () => number }} [options]
 */
export function createMacAppIconResolver({ run = runIconCommand, now = () => performance.now() } = {}) {
  /** @type {Map<string, { icon: string | null; expires: number }>} */
  const cache = new Map();
  /** @type {Promise<void> | undefined} */
  let inFlight;

  /** @param {string[]} paths @param {Map<string, string | null>} icons */
  function collectMissing(paths, icons) {
    return paths.filter((appPath) => {
      const entry = cache.get(appPath);
      if (!entry) return true;
      cache.delete(appPath);
      if (entry.expires <= now()) return true;
      cache.set(appPath, entry); // Touch the LRU without extending its TTL.
      icons.set(appPath, entry.icon);
      return false;
    });
  }

  /** @param {string[]} paths @param {Map<string, string | null>} icons @param {number} deadline */
  async function loadMissing(paths, icons, deadline) {
    for (let offset = 0; offset < paths.length; offset += BATCH_SIZE) {
      // A hung batch should not spend the entire lookup budget by itself.
      const timeout = Math.min(BATCH_TIMEOUT_MS, Math.floor(deadline - now()));
      if (timeout <= 0) break;
      const batch = paths.slice(offset, offset + BATCH_SIZE);
      let payloads = [];
      try {
        const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", ICON_SCRIPT, "--", ...batch], {
          encoding: "utf8",
          shell: false,
          timeout,
          killSignal: "SIGKILL",
          // Leave room to reject an oversized PNG per item instead of losing the batch.
          maxBuffer: Math.max(64 * 1024, batch.length * 2 * (MAX_PNG_BASE64_LENGTH + 3)),
        });
        const parsed = JSON.parse(stdout);
        // Reject mismatched arrays rather than attaching an icon to the wrong path.
        if (Array.isArray(parsed) && parsed.length === batch.length) payloads = parsed;
      } catch {}

      for (const [index, appPath] of batch.entries()) {
        const icon = iconDataUrl(payloads[index]);
        icons.set(appPath, icon);
        // Briefly cache failures too, so a slow/unavailable OS lookup isn't retried on every open.
        cache.set(appPath, { icon, expires: now() + (icon === null ? 5_000 : 5 * 60_000) });
        if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
      }
    }
  }

  /** @param {string[]} appPaths */
  return async function resolveMacAppIcons(appPaths) {
    const deadline = now() + LOOKUP_BUDGET_MS;
    /** @type {Map<string, string | null>} */
    const icons = new Map();
    let missing = collectMissing([...new Set(appPaths.filter(isBundlePath))], icons);
    // Concurrent opens normally need the same paths; share work rather than
    // launching one osascript process per IPC call.
    while (inFlight && missing.length && now() < deadline) {
      await inFlight;
      missing = collectMissing(missing, icons);
    }
    if (missing.length && now() < deadline) {
      inFlight = loadMissing(missing, icons, deadline).finally(() => { inFlight = undefined; });
      await inFlight;
    }
    return icons;
  };
}
