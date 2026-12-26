import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import type { MicrosandboxMount } from "@openwork/sandbox-microsandbox";

import { runtimeStorageDir } from "./runtime-db.js";
import { sandboxWorkspace, windowsGuestFolder, windowsSandboxFolder } from "./sandbox-paths.js";
import type { ServerConfig } from "./types.js";

export function protectedMountPaths(config: Pick<ServerConfig, "configPath">) {
  return [runtimeStorageDir(config), process.env.MSB_HOME || join(homedir(), ".microsandbox"), join(homedir(), ".openwork", "msb")];
}

export class SandboxProtectedMountError extends Error {}

type Grant = { path: string; effect: "allow" | "ask" | "deny" };

function inside(child: string, parent: string, windows = process.platform === "win32"): boolean {
  if (windows) {
    const relative = win32.relative(parent, child);
    return relative !== ".." && !relative.startsWith("..\\") && !win32.isAbsolute(relative);
  }
  return child === parent || child.startsWith(`${parent}/`);
}

export function sandboxMountGrants(workspace: string, externalDirectory: Readonly<Record<string, unknown>>, readOnly = false, platform = process.platform): MicrosandboxMount[] {
  const windows = platform === "win32";
  const root = windows ? windowsSandboxFolder(workspace) : posix.resolve(workspace);
  if (root === "/") throw new Error("The host root cannot be a sandbox workspace.");
  const rules: Grant[] = [];
  for (const [pattern, value] of Object.entries(externalDirectory)) {
    if (value !== "allow" && value !== "ask" && value !== "deny") {
      throw new Error("An Authorized Folders permission cannot be represented by a bind mount.");
    }
    if (pattern === "*" || pattern === "**") {
      if (value === "allow") throw new Error("Authorize concrete folders, not every host directory, before starting a sandbox.");
      rules.push({ path: "/", effect: value });
      continue;
    }
    const folder = pattern.endsWith("/*") || (windows && pattern.endsWith("\\*")) ? pattern.slice(0, -2) : "";
    const path = windows ? windowsSandboxFolder(folder) : folder;
    if (!path || /[?*\[\]{}!]/.test(path) || (!windows && (!posix.isAbsolute(path) || path === "/" || posix.normalize(path) !== path))) {
      throw new Error("The sandbox needs concrete Authorized Folders entries; this external-directory pattern cannot be mounted safely.");
    }
    rules.push({ path, effect: value });
  }
  const folders = new Set([root]);
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (rule.effect !== "allow") continue;
    const later = rules.slice(index + 1);
    if (later.some(next => next.effect !== "allow" && (next.path === "/" || inside(rule.path, next.path, windows)))) continue;
    if (later.some(next => next.effect !== "allow" && inside(next.path, rule.path, windows))) {
      throw new Error("An Authorized Folder contains a restricted subtree; a live bind mount cannot enforce that exception.");
    }
    folders.add(rule.path);
  }
  if (rules.some(rule => rule.effect !== "allow" && rule.path !== "/" && inside(rule.path, root, windows))) {
    throw new Error("The workspace contains a restricted subtree that cannot be enforced by a live bind mount.");
  }
  return [...folders].sort().map(path => ({
    hostPath: path,
    guestPath: path === root ? sandboxWorkspace(root, platform) : windows ? windowsGuestFolder(path) : path,
    access: readOnly ? "ro" : "rw",
  }));
}

async function canonicalCandidate(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await canonicalCandidate(parent), basename(path));
  }
}

export class SandboxFolderError extends Error {
  constructor(readonly folder: string, cause?: unknown) {
    super(`The sandbox couldn't connect to “${basename(folder) || folder}”.`, { cause });
  }
}

function restrictionPaths(externalDirectory: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(externalDirectory)
    .filter(([path, value]) => value !== "allow" && isAbsolute(path) && (path.endsWith("/*") || (process.platform === "win32" && path.endsWith("\\*"))))
    .map(([path]) => resolve(path.slice(0, -2)));
}

function validateMount(mount: MicrosandboxMount, hostPath: string, directory: boolean, protectedPaths: string[], restrictions: string[]): MicrosandboxMount {
  if (!directory) throw new SandboxFolderError(mount.guestPath);
  if (hostPath === "/" || protectedPaths.some(path => inside(path, hostPath) || inside(hostPath, path))) {
    throw new SandboxProtectedMountError("A sandbox mount would expose protected runtime state. Remove that Authorized Folder.");
  }
  if (restrictions.some(path => inside(path, hostPath) || inside(hostPath, path))) {
    throw new Error("A sandbox bind aliases a restricted Authorized Folder subtree.");
  }
  if (process.platform === "win32" && win32.relative(windowsSandboxFolder(mount.hostPath), windowsSandboxFolder(hostPath)) !== "") {
    throw new SandboxFolderError(mount.hostPath);
  }
  return { ...mount, hostPath };
}

function canonicalCandidateSync(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(canonicalCandidateSync(parent), basename(path));
  }
}

export function sandboxMountFingerprintForWrite(directory: string, grants: Record<string, unknown>, readOnly: boolean, excluded: readonly string[]): string {
  const mounts = sandboxMountGrants(directory, grants, readOnly);
  const protectedPaths = excluded.map(path => canonicalCandidateSync(resolve(path)));
  const restrictions = restrictionPaths(grants).map(canonicalCandidateSync);
  return sandboxMountFingerprint(mounts.map(mount => {
    const path = realpathSync(mount.hostPath);
    return validateMount(mount, path, statSync(path).isDirectory(), protectedPaths, restrictions);
  }));
}

export async function resolveSandboxMounts(mounts: readonly MicrosandboxMount[], excluded: readonly string[], externalDirectory: Readonly<Record<string, unknown>> = {}): Promise<MicrosandboxMount[]> {
  const protectedPaths = await Promise.all(excluded.map(path => canonicalCandidate(resolve(path))));
  const restrictions = await Promise.all(restrictionPaths(externalDirectory).map(canonicalCandidate));
  const resolved: MicrosandboxMount[] = [];
  for (const mount of mounts) {
    const hostPath = await realpath(mount.hostPath).catch(error => { throw new SandboxFolderError(mount.guestPath, error); });
    const metadata = await stat(hostPath).catch(error => { throw new SandboxFolderError(mount.guestPath, error); });
    resolved.push(validateMount(mount, hostPath, metadata.isDirectory(), protectedPaths, restrictions));
  }
  return resolved;
}

export function sandboxMountFingerprint(mounts: readonly MicrosandboxMount[]): string {
  return createHash("sha256").update(JSON.stringify(mounts)).digest("hex");
}
