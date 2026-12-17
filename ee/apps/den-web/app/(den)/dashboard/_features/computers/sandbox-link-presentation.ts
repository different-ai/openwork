import type {
  SandboxDecisionReason,
  SandboxLink,
  SandboxLinkInput,
  SandboxLinkPortMode,
  SandboxLinkProblem,
  SandboxLinkSource,
  SandboxLinkTest,
  SandboxLinkView,
  SandboxUse,
  SandboxUseStatus,
} from "@openwork/types/den/sandbox-link";
import { MASKED_SECRET } from "@openwork/ui/secret-input";

export type SandboxLinkDraft = {
  url: string;
  projectId: string;
  template: string;
  portMode: SandboxLinkPortMode;
  contractCommit: string;
  apiKey: string;
};

type SavedKey = Pick<SandboxLink, "url" | "hasApiKey"> | null;
type DraftValidation = { input: SandboxLinkInput } | { field: keyof SandboxLinkDraft; message: string };

type SectionState = {
  mode: "saved" | "deployment" | "empty";
  lock: "config" | "permission" | "unavailable" | null;
};

export function sandboxLinkSectionState(view: Pick<SandboxLinkView, "source" | "managedBy" | "editable">, canManage: boolean): SectionState {
  const mode = view.source === "organization" ? "saved" : view.source === "deployment" ? "deployment" : "empty";
  const lock = view.managedBy === "config" ? "config" : !canManage ? "permission" : !view.editable ? "unavailable" : null;
  return { mode, lock };
}

const problemMessages: Record<SandboxLinkProblem, string> = {
  address_not_allowed: "This address can't be used. Enter the server's public HTTPS address.",
  unreachable: "Couldn't reach the server. Check the address and try again.",
  key_rejected: "The server rejected this key. Check it or enter a new key.",
  operator_key: "This key is for the whole server. Use a key for this project instead.",
  wrong_project: "This key belongs to a different project. Check the project or use that project's key.",
  missing_scopes: "This key can't manage sandboxes. Ask for a project key that can read, change and run sandboxes.",
  template_not_found: "The server doesn't have this template. Check the template name and try again.",
  no_ready_pool: "No sandboxes are ready for this template. Ask your server admin to check it, or choose another template.",
};

export const sandboxLinkKeyNeeded = "Enter a key for this address.";
export const sandboxLinkAddressRefused = problemMessages.address_not_allowed;
export const sandboxLinkManagedByConfig = "Managed by your organization's configuration files. Make changes in those files.";

export function sandboxLinkTestMessage(result: Pick<SandboxLinkTest, "ok" | "problem">): string {
  if (result.ok) return "Connection works. This server is ready to open new sandboxes.";
  return result.problem ? problemMessages[result.problem] : "Couldn't verify the connection. Try again.";
}

const useLabels: Record<SandboxUse, string> = {
  workbot_computer: "Workbot computers",
  agent_computer: "Agent, Slack assistant and Automation computers",
  cloud_computer: "Cloud computers and OpenWork Web",
  registered_tool: "Tools on registered cloud computers",
};

const builtinLabel = "On OpenWork's servers";
const reasonLabels: Record<SandboxDecisionReason, string> = {
  not_configured: builtinLabel,
  feature_off: `${builtinLabel}. Turned off for this organization.`,
  not_supported: `${builtinLabel}. Not available on your own server yet.`,
};

export function sandboxUseLabel(use: SandboxUse): string {
  return useLabels[use];
}

export function sandboxUseStateLabel(status: Pick<SandboxUseStatus, "backend" | "reason">, source: SandboxLinkSource): string {
  if (status.backend !== "builtin") return source === "deployment" ? "On the deployment's server" : "On your server";
  return status.reason ? reasonLabels[status.reason] : builtinLabel;
}

export function sandboxLinkMaskedKeyLabel(hasApiKey: boolean): string {
  return hasApiKey ? `Saved ${MASKED_SECRET}` : "Not saved";
}

function parseAddress(value: string): URL | null {
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

function addressIdentity(value: string): string {
  return (parseAddress(value)?.href ?? value.trim()).replace(/\/+$/, "");
}

export function sameSandboxLinkAddress(first: string, second: string): boolean {
  return addressIdentity(first) === addressIdentity(second);
}

export function changeSandboxLinkDraft<Field extends keyof SandboxLinkDraft>(draft: SandboxLinkDraft, field: Field, value: SandboxLinkDraft[Field]): SandboxLinkDraft {
  const next = { ...draft, [field]: value };
  if (field === "url" && !sameSandboxLinkAddress(draft.url, next.url)) next.apiKey = "";
  return next;
}

export function sandboxLinkKeyRequired(url: string, saved: SavedKey): boolean {
  return !saved?.hasApiKey || !sameSandboxLinkAddress(url, saved.url);
}

export function makeSandboxLinkDraft(link: SandboxLink | null): SandboxLinkDraft {
  return {
    url: link?.url ?? "",
    projectId: link?.projectId ?? "",
    template: link?.template ?? "",
    portMode: link?.portMode ?? "native",
    contractCommit: link?.contractCommit ?? "",
    apiKey: "",
  };
}

export function savedSandboxLinkInput(link: SandboxLink): SandboxLinkInput {
  return {
    url: link.url,
    projectId: link.projectId,
    template: link.template,
    portMode: link.portMode,
    contractCommit: link.contractCommit,
  };
}

export function validateSandboxLinkDraft(draft: SandboxLinkDraft, saved: SavedKey): DraftValidation {
  const address = parseAddress(draft.url);
  if (!address || address.protocol !== "https:" || address.username || address.password || address.href.includes("?") || address.href.includes("#")) {
    return { field: "url", message: "Enter an HTTPS address without a password, username or anything after ? or #." };
  }
  const url = addressIdentity(draft.url);
  if (draft.url.trim().length > 512 || url.length > 512) return { field: "url", message: "Enter an address with 512 characters or fewer." };
  const projectId = draft.projectId.trim();
  if (!projectId || projectId.length > 128) return { field: "projectId", message: "Enter a project with 128 characters or fewer." };
  const template = draft.template.trim();
  if (!template || template.length > 128) return { field: "template", message: "Enter a template with 128 characters or fewer." };
  const apiKey = draft.apiKey.trim();
  if (!apiKey && sandboxLinkKeyRequired(url, saved)) return { field: "apiKey", message: sandboxLinkKeyNeeded };
  if (apiKey.length > 512) return { field: "apiKey", message: "Enter a key with 512 characters or fewer." };
  const contractCommit = draft.contractCommit.trim().toLowerCase();
  if (contractCommit && !/^[a-f0-9]{40}$/.test(contractCommit)) {
    return { field: "contractCommit", message: "Enter a server version with exactly 40 characters using numbers and the letters a to f." };
  }
  return { input: { url, projectId, template, portMode: draft.portMode, contractCommit: contractCommit || null, ...(apiKey ? { apiKey } : {}) } };
}
