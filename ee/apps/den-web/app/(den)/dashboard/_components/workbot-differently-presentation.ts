import type {
  WorkbotDifferentlyConnection,
  WorkbotDifferentlyConnectionInput,
  WorkbotDifferentlyPortMode,
  WorkbotDifferentlyProblem,
  WorkbotDifferentlyTest,
} from "@openwork/types/den/workbot-differently";
import { MASKED_SECRET } from "@openwork/ui/secret-input";

export type DifferentlyDraft = {
  url: string;
  projectId: string;
  template: string;
  portMode: WorkbotDifferentlyPortMode;
  contractCommit: string;
  apiKey: string;
};

type SavedKey = Pick<WorkbotDifferentlyConnection, "url" | "hasApiKey"> | null;
type DraftValidation = { input: WorkbotDifferentlyConnectionInput } | { field: keyof DifferentlyDraft; message: string };

const problemMessages: Record<WorkbotDifferentlyProblem, string> = {
  address_not_allowed: "This address can't be used. Enter the server's public HTTPS address.",
  unreachable: "Couldn't reach the server. Check the address and try again.",
  key_rejected: "The server rejected this key. Check it or enter a new key.",
  operator_key: "This key is for the whole server. Use a key for this project instead.",
  wrong_project: "This key belongs to a different project. Check the project or use that project's key.",
  missing_scopes: "This key can't manage computers. Ask for a project key that can read, change and run computers.",
  template_not_found: "The server doesn't have this template. Check the template name and try again.",
  no_ready_pool: "No computers are ready for this template. Ask your server admin to check it, or choose another template.",
};

export const differentlyKeyNeededMessage = "Enter a key for this address.";
export const differentlyAddressRefusedMessage = problemMessages.address_not_allowed;

export function differentlyTestMessage(result: Pick<WorkbotDifferentlyTest, "ok" | "problem">): string {
  if (result.ok) return "Connection works. This server is ready to open new computers.";
  return result.problem ? problemMessages[result.problem] : "Couldn't verify the connection. Try again.";
}

export function differentlyMaskedKeyLabel(hasApiKey: boolean): string {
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

export function sameDifferentlyAddress(first: string, second: string): boolean {
  return addressIdentity(first) === addressIdentity(second);
}

export function differentlyKeyRequired(url: string, saved: SavedKey): boolean {
  return !saved?.hasApiKey || !sameDifferentlyAddress(url, saved.url);
}

export function differentlyDraft(connection: WorkbotDifferentlyConnection | null): DifferentlyDraft {
  return {
    url: connection?.url ?? "",
    projectId: connection?.projectId ?? "",
    template: connection?.template ?? "",
    portMode: connection?.portMode ?? "native",
    contractCommit: connection?.contractCommit ?? "",
    apiKey: "",
  };
}

export function differentlySavedInput(connection: WorkbotDifferentlyConnection): WorkbotDifferentlyConnectionInput {
  return {
    url: connection.url,
    projectId: connection.projectId,
    template: connection.template,
    portMode: connection.portMode,
    contractCommit: connection.contractCommit,
  };
}

export function validateDifferentlyDraft(draft: DifferentlyDraft, saved: SavedKey): DraftValidation {
  const address = parseAddress(draft.url);
  if (!address || address.protocol !== "https:" || address.username || address.password || address.href.includes("?") || address.href.includes("#")) {
    return { field: "url", message: "Enter an HTTPS address without a password, username or anything after ? or #." };
  }
  const url = address.href.replace(/\/+$/, "");
  if (draft.url.trim().length > 512 || url.length > 512) return { field: "url", message: "Enter an address with 512 characters or fewer." };
  const projectId = draft.projectId.trim();
  if (!projectId || projectId.length > 128) return { field: "projectId", message: "Enter a project with 128 characters or fewer." };
  const template = draft.template.trim();
  if (!template || template.length > 128) return { field: "template", message: "Enter a template with 128 characters or fewer." };
  const apiKey = draft.apiKey.trim();
  if (!apiKey && differentlyKeyRequired(url, saved)) return { field: "apiKey", message: differentlyKeyNeededMessage };
  if (apiKey.length > 512) return { field: "apiKey", message: "Enter a key with 512 characters or fewer." };
  const contractCommit = draft.contractCommit.trim().toLowerCase();
  if (contractCommit && !/^[a-f0-9]{40}$/.test(contractCommit)) {
    return { field: "contractCommit", message: "Enter a server version with exactly 40 characters using numbers and the letters a to f." };
  }
  return { input: { url, projectId, template, portMode: draft.portMode, contractCommit: contractCommit || null, ...(apiKey ? { apiKey } : {}) } };
}
