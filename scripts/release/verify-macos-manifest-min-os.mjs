#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_BUILDER_BASE_CONFIG = join(REPO_ROOT, "apps/desktop/electron-builder.base.yml");
const DEFAULT_DESKTOP_PACKAGE = join(REPO_ROOT, "apps/desktop/package.json");

function unquoteYamlScalar(value) {
  return String(value || "").trim().replace(/^['"]|['"]$/g, "");
}

export function macOSVersionToDarwinMinimum(macOSVersion) {
  const normalized = unquoteYamlScalar(macOSVersion);
  if (!/^\d+(?:\.\d+)*$/.test(normalized)) return null;
  const macMajor = Number(normalized.split(".")[0]);
  if (!Number.isInteger(macMajor)) return null;
  if (macMajor >= 11 && macMajor <= 15) return `${macMajor + 9}.0.0`;
  if (macMajor >= 26) return `${macMajor - 1}.0.0`;
  return null;
}

export function readConfiguredMacMinimumSystemVersion(configPath = DEFAULT_BUILDER_BASE_CONFIG) {
  if (!configPath || !existsSync(configPath)) return null;
  const raw = readFileSync(configPath, "utf8");
  let inMacSection = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/^[A-Za-z][A-Za-z0-9_-]*:\s*(?:#.*)?$/.test(line)) {
      inMacSection = /^mac:\s*(?:#.*)?$/.test(line);
      continue;
    }
    if (!inMacSection) continue;
    const match = line.match(/^  minimumSystemVersion:\s*(.+?)\s*(?:#.*)?$/);
    if (match) {
      const value = unquoteYamlScalar(match[1]);
      return value || null;
    }
  }
  return null;
}

export function readElectronMajorVersion(packageJsonPath = DEFAULT_DESKTOP_PACKAGE) {
  if (!packageJsonPath || !existsSync(packageJsonPath)) return null;
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const spec = String(pkg?.devDependencies?.electron ?? pkg?.dependencies?.electron ?? "").trim();
  const match = spec.match(/(\d+)\./);
  return match ? Number(match[1]) : null;
}

export function assertDesktopMacMinOsConfig({
  configPath = DEFAULT_BUILDER_BASE_CONFIG,
  packageJsonPath = DEFAULT_DESKTOP_PACKAGE,
} = {}) {
  const electronMajor = readElectronMajorVersion(packageJsonPath);
  const macMinimum = readConfiguredMacMinimumSystemVersion(configPath);
  if (electronMajor !== null && electronMajor >= 44) {
    if (!macMinimum) {
      throw new Error(
        `Electron ${electronMajor} requires macOS 13+, but mac.minimumSystemVersion is not set in ${configPath}.`,
      );
    }
    const macMajor = Number(macMinimum.split(".")[0]);
    if (!Number.isInteger(macMajor) || macMajor < 13) {
      throw new Error(
        `Electron ${electronMajor} requires macOS 13+, but mac.minimumSystemVersion is ${macMinimum}.`,
      );
    }
  }
  if (!macMinimum) return { electronMajor, macMinimum: null, darwinMinimum: null };
  const darwinMinimum = macOSVersionToDarwinMinimum(macMinimum);
  if (!darwinMinimum) {
    throw new Error(`Unsupported mac.minimumSystemVersion: ${macMinimum}`);
  }
  return { electronMajor, macMinimum, darwinMinimum };
}

function walk(dir) {
  const entries = [];
  for (const entry of readdirSync(dir)) {
    const entryPath = join(dir, entry);
    const stat = statSync(entryPath);
    if (stat.isDirectory()) entries.push(...walk(entryPath));
    else if (stat.isFile()) entries.push(entryPath);
  }
  return entries;
}

function isMacUpdaterManifest(filePath) {
  return /^(?:latest|cloud|enterprise)-mac\.ya?ml$/i.test(basename(filePath));
}

function readManifestTopLevelField(filePath, field) {
  const raw = readFileSync(filePath, "utf8");
  const pattern = new RegExp(`^${field}:\\s*(.*?)\\s*$`);
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(pattern);
    if (match) return unquoteYamlScalar(match[1]);
  }
  return null;
}

export function assertMacManifestsMinimumOs(manifestRoot, {
  expectedDarwin,
  requireChannels = [],
} = {}) {
  if (!expectedDarwin) return [];
  const root = resolve(manifestRoot);
  if (!existsSync(root)) {
    throw new Error(`macOS manifest path does not exist: ${root}`);
  }
  const candidates = statSync(root).isDirectory()
    ? walk(root).filter(isMacUpdaterManifest)
    : (isMacUpdaterManifest(root) ? [root] : []);

  if (candidates.length === 0) {
    throw new Error(`No macOS updater manifests (*-mac.yml) found under ${root}`);
  }

  const foundNames = new Set(candidates.map((filePath) => basename(filePath)));
  for (const channel of requireChannels) {
    const expectedName = `${channel}-mac.yml`;
    if (!foundNames.has(expectedName)) {
      throw new Error(`Missing required macOS updater manifest: ${expectedName} under ${root}`);
    }
  }

  for (const filePath of candidates) {
    const actual = readManifestTopLevelField(filePath, "minimumSystemVersion");
    if (actual !== expectedDarwin) {
      throw new Error(
        `${basename(filePath)} must declare minimumSystemVersion: ${expectedDarwin} (found ${actual ?? "none"}). Ship the macOS minimum-OS manifest stamper before publishing an Electron 44+ release.`,
      );
    }
  }
  return candidates;
}

function main(argv) {
  const checkConfigOnly = argv.includes("--check-config");
  const channelsArgIndex = argv.indexOf("--require-channels");
  const requireChannels = channelsArgIndex >= 0 && argv[channelsArgIndex + 1]
    ? argv[channelsArgIndex + 1].split(",").map((value) => value.trim()).filter(Boolean)
    : [];
  const positional = argv.filter((arg, index) => (
    arg !== "--check-config"
    && arg !== "--require-channels"
    && (channelsArgIndex < 0 || index !== channelsArgIndex + 1)
  ));

  const config = assertDesktopMacMinOsConfig();
  if (checkConfigOnly) return;

  const [manifestRoot] = positional;
  if (!manifestRoot) {
    console.error("Usage: node scripts/release/verify-macos-manifest-min-os.mjs [--check-config | <manifest-dir> [--require-channels latest,cloud,enterprise]]");
    process.exit(2);
  }
  const checked = assertMacManifestsMinimumOs(manifestRoot, {
    expectedDarwin: config.darwinMinimum,
    requireChannels,
  });
  console.log(
    `[verify-macos-manifest-min-os] Verified ${checked.length} macOS manifest(s) declare minimumSystemVersion: ${config.darwinMinimum}.`,
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2));
}
