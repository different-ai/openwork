#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  compareOsVersions,
  macOSVersionToDarwinMinimum,
  stripInlineYamlComment,
} from "../../apps/desktop/electron/os-version-gate.mjs";
import { assertMacManifestsMinimumOs } from "./verify-macos-manifest-min-os.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_BUILDER_BASE_CONFIG = join(REPO_ROOT, "apps/desktop/electron-builder.base.yml");
const DEFAULT_DESKTOP_PACKAGE_JSON = join(REPO_ROOT, "apps/desktop/package.json");

export { macOSVersionToDarwinMinimum };

function walk(dir) {
  const entries = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) entries.push(...walk(path));
    else if (stat.isFile()) entries.push(path);
  }
  return entries;
}

function isUpdaterManifest(path) {
  return /^(?:latest|cloud|enterprise).*\.ya?ml$/.test(basename(path));
}

function isMacUpdaterManifest(name) {
  return /-mac\.ya?ml$/i.test(basename(name));
}

function isReleaseAsset(path) {
  if (isUpdaterManifest(path)) return false;
  if (!basename(path).startsWith("openwork-")) return false;
  return /\.(AppImage|blockmap|dmg|exe|rpm|zip)$/i.test(path) || /\.tar\.gz$/i.test(path);
}

function runGh(args) {
  const result = spawnSync("gh", args, { stdio: "inherit", encoding: "utf8" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function unquoteYamlScalar(value) {
  return stripInlineYamlComment(value);
}

function parseYamlScalar(value) {
  const unquoted = unquoteYamlScalar(value);
  if (/^\d+$/.test(unquoted)) return Number(unquoted);
  return unquoted;
}

function quoteYamlScalar(value) {
  const string = String(value ?? "");
  if (!string || /^\d+(?:\.\d+)?$/.test(string) || /[:#\[\]{}&,*!|>'"%@`\s]/.test(string)) {
    return `'${string.replace(/'/g, "''")}'`;
  }
  return string;
}

export function readConfiguredElectronMajor(packageJsonPath = DEFAULT_DESKTOP_PACKAGE_JSON) {
  if (!packageJsonPath || !existsSync(packageJsonPath)) return null;
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const raw = pkg?.devDependencies?.electron ?? pkg?.dependencies?.electron;
  if (typeof raw !== "string") return null;
  const match = raw.match(/(\d+)\.\d+\.\d+/);
  return match ? Number(match[1]) : null;
}

export function readConfiguredMacMinimumSystemVersion(configPath = DEFAULT_BUILDER_BASE_CONFIG) {
  if (!configPath || !existsSync(configPath)) return null;
  const raw = readFileSync(configPath, "utf8");
  let macIndent = null;
  let childIndent = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.match(/^(\s*)/)[1].length;
    if (macIndent === null) {
      if (/^\s*mac:\s*(?:#.*)?$/.test(line)) {
        macIndent = indent;
        childIndent = null;
      }
      continue;
    }
    if (indent <= macIndent) {
      if (/^\s*mac:\s*(?:#.*)?$/.test(line)) {
        macIndent = indent;
        childIndent = null;
      } else {
        macIndent = null;
        childIndent = null;
      }
      continue;
    }
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue;
    const match = line.trim().match(/^minimumSystemVersion:\s*(.+)$/);
    if (match) {
      const value = unquoteYamlScalar(match[1]);
      return value || null;
    }
  }
  return null;
}

export function assertValidMacDarwinMinimum(name, value) {
  const normalized = unquoteYamlScalar(value);
  if (!/^\d+\.\d+\.\d+$/.test(normalized)) {
    throw new Error(
      `${name} has invalid minimumSystemVersion "${value}"; macOS feeds must use a 3-part Darwin kernel version (e.g. 22.0.0 for macOS 13).`,
    );
  }
  const major = Number(normalized.split(".")[0]);
  if (!Number.isInteger(major) || major < 20) {
    throw new Error(
      `${name} has non-Darwin minimumSystemVersion "${normalized}" (major ${major} < 20); use Darwin kernel version (e.g. 22.0.0 for macOS 13), not macOS product version.`,
    );
  }
  return normalized;
}

export function assertMacMinimumOsPolicy({ electronMajor, configuredMacMinOs }) {
  if (configuredMacMinOs) {
    const darwin = macOSVersionToDarwinMinimum(configuredMacMinOs);
    if (!darwin) {
      throw new Error(`Unsupported mac.minimumSystemVersion: "${configuredMacMinOs}".`);
    }
    if (electronMajor !== null && electronMajor >= 44) {
      const comparison = compareOsVersions(configuredMacMinOs, "13.0");
      if (comparison === null || comparison < 0) {
        throw new Error(
          `Electron ${electronMajor} requires mac.minimumSystemVersion >= 13.0, got "${configuredMacMinOs}".`,
        );
      }
    }
    return { configuredMacMinOs, darwinMinimum: darwin };
  }
  if (electronMajor !== null && electronMajor >= 44) {
    throw new Error(
      `Electron ${electronMajor} requires mac.minimumSystemVersion (e.g. "13.0") in apps/desktop/electron-builder.base.yml.`,
    );
  }
  return { configuredMacMinOs: null, darwinMinimum: null };
}

function parseStagingPercentage(value, source) {
  // Canonical decimal avoids ambiguous YAML forms such as 01, 1e2 and 10.0.
  const text = String(value);
  if (text.trim() !== text || !/^(?:0|[1-9][0-9]?|100)$/.test(text)) {
    throw new Error(`${source}: stagingPercentage must be an integer from 0 to 100.`);
  }
  return Number(value);
}

export function parseManifest(path) {
  const raw = readFileSync(path, "utf8");
  const parsed = { files: [] };
  let currentFile = null;

  for (const line of raw.split(/\r?\n/)) {
    const topLevel = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*?)\s*$/);
    if (topLevel) {
      const [, key, value] = topLevel;
      if (key === "stagingPercentage") {
        if (parsed.stagingPercentage !== undefined) {
          throw new Error(`${path}: duplicate stagingPercentage.`);
        }
        parsed.stagingPercentage = parseStagingPercentage(value.replace(/\s+#.*$/, ""), path);
      } else if (key !== "files") {
        parsed[key] = unquoteYamlScalar(value);
      }
      currentFile = null;
      continue;
    }

    const fileStart = line.match(/^\s*-\s+([A-Za-z][A-Za-z0-9_-]*):\s*(.*?)\s*$/);
    if (fileStart) {
      const [, key, value] = fileStart;
      currentFile = {};
      currentFile[key] = parseYamlScalar(value);
      parsed.files.push(currentFile);
      continue;
    }

    const fileProp = line.match(/^\s{4}([A-Za-z][A-Za-z0-9_-]*):\s*(.*?)\s*$/);
    if (fileProp && currentFile) {
      const [, key, value] = fileProp;
      currentFile[key] = parseYamlScalar(value);
    }
  }

  if (!parsed.version) throw new Error(`Missing version in ${path}`);
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new Error(`Missing files in ${path}`);
  }
  return parsed;
}

export function stringifyManifest(manifest) {
  const lines = [`version: ${quoteYamlScalar(manifest.version)}`, "files:"];
  for (const file of manifest.files) {
    lines.push(`  - url: ${quoteYamlScalar(file.url)}`);
    for (const [key, value] of Object.entries(file)) {
      if (key === "url") continue;
      lines.push(`    ${key}: ${typeof value === "number" ? value : quoteYamlScalar(value)}`);
    }
  }
  if (manifest.minimumSystemVersion) {
    lines.push(`minimumSystemVersion: ${quoteYamlScalar(manifest.minimumSystemVersion)}`);
  }
  if (manifest.minimumMacOSVersion) {
    lines.push(`minimumMacOSVersion: ${quoteYamlScalar(manifest.minimumMacOSVersion)}`);
  }
  if (manifest.stagingPercentage !== undefined) {
    lines.push(`stagingPercentage: ${parseStagingPercentage(manifest.stagingPercentage, "Merged manifest")}`);
  }
  if (manifest.releaseDate) lines.push(`releaseDate: ${quoteYamlScalar(manifest.releaseDate)}`);
  return `${lines.join("\n")}\n`;
}

function sortFiles(files) {
  const rank = (url) => {
    const value = String(url || "");
    if (value.includes("arm64")) return 0;
    if (value.includes("x64") || value.includes("x86_64")) return 1;
    return 2;
  };
  return [...files].sort((left, right) => {
    const byRank = rank(left.url) - rank(right.url);
    if (byRank !== 0) return byRank;
    const leftExt = extname(String(left.url || ""));
    const rightExt = extname(String(right.url || ""));
    if (leftExt === ".zip" && rightExt !== ".zip") return -1;
    if (rightExt === ".zip" && leftExt !== ".zip") return 1;
    return String(left.url || "").localeCompare(String(right.url || ""));
  });
}

function mergeConsistentField(name, manifests, field) {
  const values = manifests.map((manifest) => manifest[field] || null);
  const first = values[0];
  for (const value of values.slice(1)) {
    if (value !== first) {
      throw new Error(`${name} has mixed ${field}: ${first ?? "(unset)"} and ${value ?? "(unset)"}`);
    }
  }
  return first;
}

export function applyMacMinimumOsToManifest(name, manifest, configuredMacMinOs) {
  if (!isMacUpdaterManifest(name)) return manifest;
  const result = { ...manifest };

  if (result.minimumSystemVersion) {
    result.minimumSystemVersion = assertValidMacDarwinMinimum(name, result.minimumSystemVersion);
  }

  if (configuredMacMinOs) {
    const expectedDarwin = macOSVersionToDarwinMinimum(configuredMacMinOs);
    if (!expectedDarwin) {
      throw new Error(`${name} has unsupported mac.minimumSystemVersion: ${configuredMacMinOs}`);
    }
    if (result.minimumMacOSVersion && result.minimumMacOSVersion !== configuredMacMinOs) {
      throw new Error(
        `${name} has minimumMacOSVersion "${result.minimumMacOSVersion}", which disagrees with configured mac.minimumSystemVersion "${configuredMacMinOs}".`,
      );
    }
    if (result.minimumSystemVersion && result.minimumSystemVersion !== expectedDarwin) {
      throw new Error(
        `${name} has minimumSystemVersion "${result.minimumSystemVersion}", which disagrees with expected Darwin floor "${expectedDarwin}" for macOS "${configuredMacMinOs}".`,
      );
    }
    result.minimumMacOSVersion = configuredMacMinOs;
    result.minimumSystemVersion = expectedDarwin;
    return result;
  }

  if (result.minimumMacOSVersion && !result.minimumSystemVersion) {
    const darwinMinimum = macOSVersionToDarwinMinimum(result.minimumMacOSVersion);
    if (!darwinMinimum) {
      throw new Error(`${name} has unsupported minimumMacOSVersion: ${result.minimumMacOSVersion}`);
    }
    result.minimumSystemVersion = darwinMinimum;
  }

  return result;
}

export function mergeManifests(name, paths, { configuredMacMinOs = null, stagingPercentage } = {}) {
  const manifests = paths.map(parseManifest);
  const version = manifests[0].version;
  for (const manifest of manifests) {
    if (manifest.version !== version) {
      throw new Error(`${name} has mixed versions: ${version} and ${manifest.version}`);
    }
  }

  const minimumSystemVersion = mergeConsistentField(name, manifests, "minimumSystemVersion");
  const minimumMacOSVersion = mergeConsistentField(name, manifests, "minimumMacOSVersion");

  const percentages = new Set(manifests.map((manifest) => manifest.stagingPercentage));
  percentages.delete(undefined);
  if (stagingPercentage === undefined && percentages.size > 1) {
    throw new Error(`${name} has conflicting stagingPercentage values: ${[...percentages].join(", ")}.`);
  }
  const percentage = stagingPercentage === undefined
    ? percentages.values().next().value
    : parseStagingPercentage(stagingPercentage, name);

  const filesByUrl = new Map();
  for (const manifest of manifests) {
    for (const file of manifest.files) {
      if (!file?.url) throw new Error(`${name} contains a file entry without url.`);
      filesByUrl.set(file.url, file);
    }
  }

  const releaseDates = manifests.map((manifest) => manifest.releaseDate).filter(Boolean).sort();
  const merged = {
    version,
    files: sortFiles([...filesByUrl.values()]),
  };
  if (minimumSystemVersion) merged.minimumSystemVersion = minimumSystemVersion;
  if (minimumMacOSVersion) merged.minimumMacOSVersion = minimumMacOSVersion;
  if (percentage !== undefined) merged.stagingPercentage = percentage;
  if (releaseDates.length) merged.releaseDate = releaseDates[releaseDates.length - 1];
  return applyMacMinimumOsToManifest(name, merged, configuredMacMinOs);
}

export function stampMacMinimumOsInFile(path, configuredMacMinOs) {
  if (!configuredMacMinOs || !isMacUpdaterManifest(path)) return false;
  const existing = parseManifest(path);
  const validated = applyMacMinimumOsToManifest(basename(path), existing, configuredMacMinOs);
  const raw = readFileSync(path, "utf8");
  const lines = raw.split(/\r?\n/).filter((line, index, all) => !(index === all.length - 1 && line === ""));
  const filtered = lines.filter(
    (line) => !/^minimum(?:System|MacOS)Version:\s*/.test(line),
  );
  const releaseDateIndex = filtered.findIndex((line) => /^releaseDate:\s*/.test(line));
  const additions = [
    `minimumSystemVersion: ${quoteYamlScalar(validated.minimumSystemVersion)}`,
    `minimumMacOSVersion: ${quoteYamlScalar(validated.minimumMacOSVersion)}`,
  ];
  if (releaseDateIndex >= 0) {
    filtered.splice(releaseDateIndex, 0, ...additions);
  } else {
    filtered.push(...additions);
  }
  writeFileSync(path, `${filtered.join("\n")}\n`, "utf8");
  const reparsed = parseManifest(path);
  if (
    reparsed.minimumSystemVersion !== validated.minimumSystemVersion
    || reparsed.minimumMacOSVersion !== validated.minimumMacOSVersion
  ) {
    throw new Error(`Failed to verify stamped minimum OS fields in ${path}.`);
  }
  return true;
}

export function validateManifest(name, manifest, { configuredMacMinOs = null, electronMajor = null } = {}) {
  const distribution = name.startsWith("cloud")
    ? "cloud"
    : name.startsWith("enterprise")
      ? "enterprise"
      : "public";
  const feedName = name.replace(/^(?:cloud|enterprise)(?=\.|-)/, "latest");
  const urls = manifest.files.map((file) => String(file.url || ""));
  const expectedPrefix = distribution === "public" ? "openwork-" : `openwork-${distribution}-`;
  if (
    urls.some((url) => !url.startsWith(expectedPrefix))
    || (distribution === "public" && urls.some((url) => /^openwork-(?:cloud|enterprise)-/.test(url)))
  ) {
    throw new Error(`${name} contains an artifact from a different desktop distribution.`);
  }
  if (feedName === "latest-mac.yml") {
    for (const arch of ["mac-arm64", "mac-x64"]) {
      if (!urls.some((url) => url.includes(arch))) {
        throw new Error(`${name} is missing ${arch} artifacts.`);
      }
    }
    if (manifest.minimumSystemVersion) {
      assertValidMacDarwinMinimum(name, manifest.minimumSystemVersion);
    }
    const { darwinMinimum } = assertMacMinimumOsPolicy({ electronMajor, configuredMacMinOs });
    if (configuredMacMinOs) {
      if (manifest.minimumSystemVersion !== darwinMinimum || manifest.minimumMacOSVersion !== configuredMacMinOs) {
        throw new Error(
          `${name} must declare minimumSystemVersion=${darwinMinimum} and minimumMacOSVersion=${configuredMacMinOs}.`,
        );
      }
    }
  }
  if (feedName === "latest.yml") {
    for (const arch of ["win-arm64", "win-x64"]) {
      if (!urls.some((url) => url.includes(arch))) {
        throw new Error(`${name} is missing ${arch} artifacts.`);
      }
    }
  }
  if (feedName === "latest-linux.yml" && urls.some((url) => url.includes("arm64"))) {
    throw new Error(`${name} should remain the Linux x64 feed; arm64 belongs in latest-linux-arm64.yml.`);
  }
  if (feedName === "latest-linux-arm64.yml" && !urls.some((url) => url.includes("arm64"))) {
    throw new Error(`${name} is missing Linux arm64 artifacts.`);
  }
}

export function isExecutedAsMain(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try {
    return realpathSync(resolve(argv1)) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return pathToFileURL(resolve(argv1)).href === moduleUrl;
  }
}

function setStagingPercentage(dir, percentage, { configuredMacMinOs, electronMajor, darwinMinimum }) {
  const entries = readdirSync(dir, { withFileTypes: true }).filter((entry) => /\.ya?ml$/i.test(entry.name));
  if (!entries.length) throw new Error(`No stable updater manifests in ${dir}.`);

  const updates = entries.map((entry) => {
    const { name } = entry;
    if (!entry.isFile() || !/^(latest|cloud|enterprise)(-mac|-linux|-linux-arm64)?\.yml$/.test(name)) {
      throw new Error(`Unexpected updater manifest: ${name}. Use a directory of downloaded stable YAML assets.`);
    }
    const path = join(dir, name);
    const manifest = parseManifest(path);
    validateManifest(name, manifest, { configuredMacMinOs, electronMajor });
    // The parser is deliberately narrow. Refuse anything the stable publisher
    // cannot round-trip byte for byte, rather than silently losing other YAML.
    if (!readFileSync(path).equals(Buffer.from(stringifyManifest(manifest)))) {
      throw new Error(`${name} is not in the stable publisher's canonical format.`);
    }
    return { name, path, output: stringifyManifest({ ...manifest, stagingPercentage: percentage }) };
  });

  const macUpdates = updates.filter(({ name }) => isMacUpdaterManifest(name));
  if (macUpdates.length) {
    const temp = mkdtempSync(join(tmpdir(), "openwork-staging-verify-"));
    try {
      for (const { name, output } of macUpdates) writeFileSync(join(temp, name), output, "utf8");
      assertMacManifestsMinimumOs(temp, { expectedDarwin: darwinMinimum });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  for (const { path, output } of updates) writeFileSync(path, output, "utf8");
  console.info(`Set stagingPercentage=${percentage} in ${updates.length} local manifest(s); nothing uploaded.`);
}

const options = {
  "manifests-only": { type: "boolean" },
  "stamp-macos-manifests": { type: "boolean" },
  "staging-percentage": { type: "string" },
  "set-staging-percentage": { type: "string" },
  dir: { type: "string" },
};

function main(argv) {
  const { values, positionals: positional } = parseArgs({ args: argv, allowPositionals: true, options });
  const stampMacosOnly = values["stamp-macos-manifests"];
  const manifestsOnly = values["manifests-only"];
  const stagingPercentage = values["staging-percentage"] === undefined
    ? undefined
    : parseStagingPercentage(values["staging-percentage"], "--staging-percentage");
  const electronMajor = readConfiguredElectronMajor();
  const configuredMacMinOs = readConfiguredMacMinimumSystemVersion();
  const { darwinMinimum } = assertMacMinimumOsPolicy({ electronMajor, configuredMacMinOs });

  if (values["set-staging-percentage"] !== undefined) {
    if (!values.dir || positional.length || stampMacosOnly || manifestsOnly || stagingPercentage !== undefined) {
      throw new Error("Usage: node scripts/release/publish-electron-assets.mjs --set-staging-percentage <0–100> --dir <downloaded-manifests-dir>");
    }
    const percentage = parseStagingPercentage(values["set-staging-percentage"], "--set-staging-percentage");
    setStagingPercentage(resolve(values.dir), percentage, { configuredMacMinOs, electronMajor, darwinMinimum });
    return;
  }
  if (values.dir !== undefined) throw new Error("--dir requires --set-staging-percentage.");

  if (stampMacosOnly) {
    if (stagingPercentage !== undefined) {
      throw new Error("--staging-percentage is only supported when publishing merged manifests.");
    }
    const [distRootArg] = positional;
    if (!distRootArg) {
      console.error("Usage: node scripts/release/publish-electron-assets.mjs --stamp-macos-manifests <dist-root>");
      process.exit(2);
    }
    if (!configuredMacMinOs) {
      console.info(
        `[publish-electron-assets] Electron ${electronMajor ?? "unknown"}: mac.minimumSystemVersion is unset; leaving macOS manifests without a minimum OS floor.`,
      );
      return;
    }
    const distRoot = resolve(distRootArg);
    const macManifests = walk(distRoot).filter((candidate) => isUpdaterManifest(candidate) && isMacUpdaterManifest(candidate));
    if (macManifests.length === 0) {
      throw new Error(`No macOS updater manifests found under ${distRoot} to stamp with macOS ${configuredMacMinOs}.`);
    }
    for (const path of macManifests) {
      stampMacMinimumOsInFile(path, configuredMacMinOs);
      console.info(
        `[publish-electron-assets] stamped ${basename(path)} with minimumSystemVersion=${darwinMinimum} minimumMacOSVersion=${configuredMacMinOs}`,
      );
    }
    return;
  }

  const [distRootArg, releaseTag] = positional;
  if (!distRootArg || !releaseTag || positional.length !== 2) {
    console.error("Usage: node scripts/release/publish-electron-assets.mjs [--manifests-only] [--staging-percentage <0–100>] <dist-root> <release-tag>");
    process.exit(2);
  }

  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    console.error("GITHUB_REPOSITORY is required.");
    process.exit(2);
  }

  const distRoot = resolve(distRootArg);
  const outputDir = resolve(process.env.RUNNER_TEMP || ".", "openwork-electron-manifests");
  mkdirSync(outputDir, { recursive: true });

  const files = walk(distRoot);
  const releaseAssets = files.filter(isReleaseAsset);
  const manifestsByName = new Map();

  for (const path of files.filter(isUpdaterManifest)) {
    const name = basename(path);
    const current = manifestsByName.get(name) || [];
    current.push(path);
    manifestsByName.set(name, current);
  }

  if (!manifestsOnly && releaseAssets.length === 0) {
    console.error(`No Electron release assets found under ${distRoot}`);
    process.exit(1);
  }

  if (manifestsByName.size === 0) {
    console.error(`No Electron updater manifests found under ${distRoot}`);
    process.exit(1);
  }

  // Validate the whole set before uploading anything; a malformed percentage
  // (or other invalid manifest) must not leave a partially updated release.
  const manifestAssets = [];
  for (const [name, paths] of [...manifestsByName.entries()].sort()) {
    const manifest = mergeManifests(name, paths, { configuredMacMinOs, stagingPercentage });
    validateManifest(name, manifest, { configuredMacMinOs, electronMajor });
    const outputPath = join(outputDir, name);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, stringifyManifest(manifest), "utf8");
    if (isMacUpdaterManifest(name) && configuredMacMinOs) {
      const reparsed = parseManifest(outputPath);
      if (reparsed.minimumSystemVersion !== darwinMinimum || reparsed.minimumMacOSVersion !== configuredMacMinOs) {
        throw new Error(`Serialized ${name} failed minimum OS verification.`);
      }
    }
    manifestAssets.push(`${outputPath}#${name}`);
  }

  if (!manifestsOnly) {
    runGh(["release", "upload", releaseTag, ...releaseAssets, "--repo", repo, "--clobber"]);
  }
  for (const asset of manifestAssets) {
    runGh(["release", "upload", releaseTag, asset, "--repo", repo, "--clobber"]);
  }
}

if (isExecutedAsMain()) {
  main(process.argv.slice(2));
}
