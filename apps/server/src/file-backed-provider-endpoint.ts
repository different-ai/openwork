import { readBoundedRegularTextFile } from "./jsonc.js";
import { readUserConfigProviders } from "./opencode-v2-local-auth.js";
import { resolveProviderConfigTemplates } from "./provider-config-templates.js";
import { opencodeConfigPath } from "./workspace-files.js";

export async function hasReadyFileBackedProviderEndpoint(workspacePath: string, providerID: string): Promise<boolean> {
  const { providers, directory } = await readUserConfigProviders(opencodeConfigPath(workspacePath));
  const provider = Object.hasOwn(providers, providerID) ? providers[providerID] : undefined;
  if (provider?.npm !== "@ai-sdk/openai-compatible") return false;
  const options = provider.options;
  if (!options || typeof options !== "object" || !("baseURL" in options)) return false;
  const { baseURL } = options;
  if (typeof baseURL !== "string" || !/\{file:[^}]+\}/.test(baseURL)) return false;

  const resolved = await resolveProviderConfigTemplates({ [providerID]: { baseURL } }, {
    directory,
    environment: new Map(),
    inheritedEnvironment: {},
    localProviderIds: new Set([providerID]),
    remoteEnvironmentNames: new Map(),
    readText: path => readBoundedRegularTextFile(path, { maxBytes: 16 * 1024 }),
  });
  const value = Object.hasOwn(resolved.providers, providerID) ? resolved.providers[providerID] : undefined;
  if (!value || typeof value !== "object" || !("baseURL" in value) || typeof value.baseURL !== "string") return false;
  try {
    const url = new URL(value.baseURL);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}
