/** @jsxImportSource react */
import type { PersonalProviderTest } from "@openwork/types/personal-provider-test";
import type { PersonalTestReceipt } from "../connections/provider-auth/personal-provider-test";
import type { ReactNode } from "react";
import type { McpDirectoryInfo } from "../../../app/constants";
import { extensionContribution } from "../../../app/extensions";
import type { OpenworkServerClient } from "../../../app/lib/openwork-server";
import type { LocalProviderInstallInput, LocalProviderSyncInput } from "./openai-image-extension";

export type ExtensionConfigContext = {
  openworkServerClient?: OpenworkServerClient | null;
  hostOpenworkServerClient?: OpenworkServerClient | null;
  restartLocalServer?: () => Promise<boolean>;
  localProvider: {
    busy: boolean;
    status: string | null;
    error: string | null;
    onTestProvider?: PersonalProviderTest;
    onInstall: (input: LocalProviderInstallInput, test?: PersonalTestReceipt) => void | Promise<void>;
    onSync: (input: LocalProviderSyncInput) => void | Promise<void>;
  };
};

export type ExtensionConfigFactory = (ctx: ExtensionConfigContext) => ReactNode;

const registry = new Map<string, ExtensionConfigFactory>();

export function registerExtensionConfig(id: string, factory: ExtensionConfigFactory) {
  registry.set(id, factory);
}

function configRegistryId(entry: McpDirectoryInfo) {
  return extensionContribution(entry.extensionManifest, "settings-panel")?.ref ?? entry.serverName ?? entry.name;
}

export function getExtensionConfigSlot(
  entry: McpDirectoryInfo,
  ctx: ExtensionConfigContext,
): ReactNode | null {
  const id = configRegistryId(entry);
  const factory = registry.get(id);
  return factory ? factory(ctx) : null;
}
