import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { insideSharedFolder } from "@openwork/computers";
import { computerSharingSettingsSchema, DEFAULT_COMPUTER_SHARING_SETTINGS, type ComputerSharingSettings } from "@openwork/types/computer-sharing";
import { CLOUD_CHAT_SOURCE_ID, computerFolderSchema } from "@openwork/types/den/computers";
import { protectedMountPaths, resolveSandboxMounts, SandboxFolderError, SandboxProtectedMountError } from "../sandbox-mounts.js";
import type { ServerConfig } from "../types.js";
import { createWorkspaceKvStore } from "../workspace-kv-store.js";

const install = "__install__";
export const cloudWorkspace = "/shared";
export const conflictsWithCloudWorkspace = (path: string) => insideSharedFolder(path, [cloudWorkspace]);

export function incomingFolderGrant(folders: ComputerSharingSettings["folders"], cloudChat: boolean) {
  if (cloudChat && folders.some(({ path }) => conflictsWithCloudWorkspace(path))) return null;
  const shared = folders.map(({ path }) => path);
  const writable = folders.filter(({ access }) => access === "edit").map(({ path }) => path);
  return cloudChat
    ? { folders: [cloudWorkspace, ...shared], writableFolders: [cloudWorkspace, ...writable] }
    : { folders: shared, writableFolders: writable };
}
const store = createWorkspaceKvStore({
  tableName: "runtime_computer_sharing", valueColumn: "settings_json",
  parse: (json): ComputerSharingSettings => computerSharingSettingsSchema.parse(JSON.parse(json)), serialize: (value) => JSON.stringify(value),
});
export class ComputerSharingSettingsError extends Error {}

export async function validateComputerSharingSettings(config: ServerConfig, input: unknown): Promise<ComputerSharingSettings> {
  const parsed = computerSharingSettingsSchema.safeParse(input);
  if (!parsed.success) throw new ComputerSharingSettingsError("Choose existing folders and list each folder and source only once.");
  const folders: ComputerSharingSettings["folders"] = [];
  const home = await realpath(homedir()).catch(() => homedir());
  for (const folder of parsed.data.folders) {
    const canonical = await realpath(folder.path).catch(() => { throw new ComputerSharingSettingsError("Choose a folder that exists on this computer."); });
    if (canonical === "/") throw new ComputerSharingSettingsError("Choose a folder other than the root of this computer.");
    if (canonical === home) throw new ComputerSharingSettingsError("Choose a folder inside your home folder, not the home folder itself.");
    try { await resolveSandboxMounts([{ hostPath: canonical, guestPath: canonical, access: "ro" }], protectedMountPaths(config)); }
    catch (error) {
      if (error instanceof SandboxProtectedMountError) throw new ComputerSharingSettingsError("Choose a folder that doesn't overlap OpenWork's own storage.");
      if (error instanceof SandboxFolderError) throw new ComputerSharingSettingsError("Choose a folder that exists on this computer.");
      throw new ComputerSharingSettingsError("OpenWork couldn't verify that this folder is safe to share.");
    }
    if (!computerFolderSchema.safeParse(canonical).success) throw new ComputerSharingSettingsError("Choose a folder with a valid absolute path.");
    if (folders.some(({ path }) => insideSharedFolder(canonical, [path]) || insideSharedFolder(path, [canonical]))) {
      throw new ComputerSharingSettingsError("Shared folders can't overlap; choose one folder or the other.");
    }
    folders.push({ path: canonical, access: folder.access });
  }
  return { ...parsed.data, folders };
}

export const isCloudChatSource = (source: { kind: string; id?: string }) => source.kind === "computer" && source.id === CLOUD_CHAT_SOURCE_ID;
const withoutCloudChats = (settings: ComputerSharingSettings) => ({ ...settings, sources: settings.sources.filter(source => !isCloudChatSource(source)) });
const cloudChatOptInKey = (scope: string) => `cloud-chats:${scope}`;

export async function readComputerSharingSettings(config: ServerConfig, cloudChatScope?: string) {
  const settings = withoutCloudChats(await store.get(config, install) ?? DEFAULT_COMPUTER_SHARING_SETTINGS);
  const consent = cloudChatScope && settings.sources.length < 16 ? await store.get(config, cloudChatOptInKey(cloudChatScope)) : null;
  if (consent?.enabled && consent.folders.length === settings.folders.length &&
    consent.folders.every(({ path, access }, i) => path === settings.folders[i].path && access === settings.folders[i].access)) {
    settings.sources.push({ kind: "computer", id: CLOUD_CHAT_SOURCE_ID });
  }
  return settings;
}
export const saveComputerSharingSettings = (config: ServerConfig, settings: ComputerSharingSettings) => store.set(config, install, withoutCloudChats(settings));
export const saveCloudChatOptIn = (config: ServerConfig, scope: string, settings: ComputerSharingSettings) => {
  const enabled = settings.sources.some(isCloudChatSource);
  return store.set(config, cloudChatOptInKey(scope), { ...DEFAULT_COMPUTER_SHARING_SETTINGS, enabled, folders: enabled ? settings.folders : [] });
};
