#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_BUILDER_BASE_CONFIG = join(REPO_ROOT, "apps/desktop/electron-builder.base.yml");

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

function isUpdaterManifest(filePath) {
  return /^(?:latest|cloud|enterprise).*\.ya?ml$/.test(basename(filePath));
}

function isMacUpdaterManifest(name) {
  return /-mac\.ya?ml$/i.test(basename(name));
}

function isReleaseAsset(filePath) {
  if (isUpdaterManifest(filePath)) return false;
  if (!basename(filePath).startsWith("openwork-")) return false;
  return /\.(AppImage|blockmap|dmg|exe|rpm|zip)$/i.test(filePath) || /\.tar\.gz$/i.test(filePath);
}

function runGh(args) {
  const result = spawnSync("gh", args, { stdio: "inherit", encoding: "utf8" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function unquoteYamlScalar(value) {
  const trimmed = String(value || "").trim();
  return trimmed.replace(/^['"]|['"]$/g, "");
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

export function parseManifest(filePath) {
  const raw = readFileSync(filePath, "utf8");
  const parsed = { files: [] };
  let currentFile = null;

  for (const line of raw.split(/\r?\n/)) {
    const topLevel = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*?)\s*$/);
    if (topLevel) {
      const [, key, value] = topLevel;
      if (key !== "files") parsed[key] = unquoteYamlScalar(value);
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

  if (!parsed.version) throw new Error(`Missing version in ${filePath}`);
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new Error(`Missing files in ${filePath}`);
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
  const minimumMacOSVersion = result.minimumMacOSVersion || configuredMacMinOs || null;
  if (minimumMacOSVersion) {
    result.minimumMacOSVersion = minimumMacOSVersion;
    if (!result.minimumSystemVersion) {
      const darwinMinimum = macOSVersionToDarwinMinimum(minimumMacOSVersion);
      if (!darwinMinimum) {
        throw new Error(`${name} has unsupported mac.minimumSystemVersion: ${minimumMacOSVersion}`);
      }
      result.minimumSystemVersion = darwinMinimum;
    }
  }
  return result;
}

export function mergeManifests(name, paths, { configuredMacMinOs = null } = {}) {
  const manifests = paths.map(parseManifest);
  const version = manifests[0].version;
  for (const manifest of manifests) {
    if (manifest.version !== version) {
      throw new Error(`${name} has mixed versions: ${version} and ${manifest.version}`);
    }
  }

  const minimumSystemVersion = mergeConsistentField(name, manifests, "minimumSystemVersion");
  const minimumMacOSVersion = mergeConsistentField(name, manifests, "minimumMacOSVersion");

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
  if (releaseDates.length) merged.releaseDate = releaseDates[releaseDates.length - 1];
  return applyMacMinimumOsToManifest(name, merged, configuredMacMinOs);
}

export function stampMacMinimumOsInFile(filePath, configuredMacMinOs) {
  if (!configuredMacMinOs || !isMacUpdaterManifest(filePath)) return false;
  const darwinMinimum = macOSVersionToDarwinMinimum(configuredMacMinOs);
  if (!darwinMinimum) {
    throw new Error(`${filePath} has unsupported mac.minimumSystemVersion: ${configuredMacMinOs}`);
  }
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter((line, index, all) => !(index === all.length - 1 && line === ""));
  const filtered = lines.filter(
    (line) => !/^minimum(?:System|MacOS)Version:\s*/.test(line),
  );
  const releaseDateIndex = filtered.findIndex((line) => /^releaseDate:\s*/.test(line));
  const additions = [
    `minimumSystemVersion: ${quoteYamlScalar(darwinMinimum)}`,
    `minimumMacOSVersion: ${quoteYamlScalar(configuredMacMinOs)}`,
  ];
  if (releaseDateIndex >= 0) {
    filtered.splice(releaseDateIndex, 0, ...additions);
  } else {
    filtered.push(...additions);
  }
  writeFileSync(filePath, `${filtered.join("\n")}\n`, "utf8");
  return true;
}

export function validateManifest(name, manifest) {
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

function main(argv) {
  const stampMacosOnly = argv.includes("--stamp-macos-manifests");
  const manifestsOnly = argv.includes("--manifests-only");
  const positional = argv.filter((arg) => arg !== "--manifests-only" && arg !== "--stamp-macos-manifests");
  const configuredMacMinOs = readConfiguredMacMinimumSystemVersion();

  if (stampMacosOnly) {
    const [distRootArg] = positional;
    if (!distRootArg) {
      console.error("Usage: node scripts/release/publish-electron-assets.mjs --stamp-macos-manifests <dist-root>");
      process.exit(2);
    }
    if (!configuredMacMinOs) return;
    const distRoot = resolve(distRootArg);
    for (const filePath of walk(distRoot).filter((candidate) => isUpdaterManifest(candidate) && isMacUpdaterManifest(candidate))) {
      stampMacMinimumOsInFile(filePath, configuredMacMinOs);
    }
    return;
  }

  const [distRootArg, releaseTag] = positional;
  if (!distRootArg || !releaseTag) {
    console.error("Usage: node scripts/release/publish-electron-assets.mjs [--manifests-only] <dist-root> <release-tag>");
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

  for (const filePath of files.filter(isUpdaterManifest)) {
    const name = basename(filePath);
    const current = manifestsByName.get(name) || [];
    current.push(filePath);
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

  if (!manifestsOnly) {
    runGh(["release", "upload", releaseTag, ...releaseAssets, "--repo", repo, "--clobber"]);
  }

  for (const [name, paths] of [...manifestsByName.entries()].sort()) {
    const manifest = mergeManifests(name, paths, { configuredMacMinOs });
    validateManifest(name, manifest);
    const outputPath = join(outputDir, name);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, stringifyManifest(manifest), "utf8");
    runGh(["release", "upload", releaseTag, `${outputPath}#${name}`, "--repo", repo, "--clobber"]);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2));
}
