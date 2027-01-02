import type { ExtensionRelease } from "#extension-schema"
import { inSharedCollection, pathOf, permits, roleRules, workspaceData, workspaceOperation, type Rules } from "#workspace-schema"
import { CliError } from "./io.ts"
import { isRecord } from "./json.ts"

const workspaceId = "00000000-0000-4000-8000-000000000001"
const example = {
  "shared": {
    "collection": "notes",
    "data": {
      "text": "Bring two printed copies."
    }
  },
  "private": {
    "collection": "notes",
    "data": {
      "text": "Internal revision."
    }
  },
  "edit": {
    "text": "Bring three printed copies."
  }
}

function invalid(): never {
  throw new CliError("invalid_fixture", "Supply shared and private records with collection, optional parent and data fields, plus edit fields for the shared item.")
}

function record(value: unknown, id: string) {
  if (!isRecord(value) || Object.keys(value).some(key => !["collection", "parent", "data"].includes(key))) invalid()
  const result = workspaceOperation.safeParse({ ...value, op: "put", workspaceId, id, expected: 0 })
  if (!result.success || result.data.op !== "put") invalid()
  return result.data
}

export function scenario(release: ExtensionRelease, input: unknown = example) {
  const keys = release.workspacePermissions ?? []
  if (!release.client || !keys.includes("workspace.read") || !keys.includes("workspace.write") || !keys.includes("workspace.share")) {
    throw new CliError("workspace_required", "Rehearse a workspace client with read, write and share permissions. Keep narrower releases as they are and use extensions review instead.")
  }
  if (!isRecord(input) || Object.keys(input).length !== 3) invalid()
  const shared = record(input.shared, "00000000-0000-4000-8000-000000000002")
  const other = record(input.private, "00000000-0000-4000-8000-000000000003")
  const edit = workspaceData.safeParse(input.edit)
  if (!edit.success) invalid()
  const guest = keys.includes("workspace.app") ? "app" : keys.includes("workspace.guests") ? "collection" : "disabled"
  if (guest === "collection" && shared.parent) {
    throw new CliError("invalid_fixture", "Collection invitations need a top-level shared record.")
  }
  const resources: Rules = guest === "app" ? [{ path: pathOf(shared), access: ["read", "update"] }]
    : guest === "collection" ? [{ path: ["data", shared.collection], access: "viewer" }] : []
  function role(identity: string, rules: Rules, collection?: string) {
    return {
      identity, shared: permits(rules, pathOf(shared), "read"),
      private: collection ? inSharedCollection(other, collection) : permits(rules, pathOf(other), "read"),
      edit: permits(rules, pathOf(shared), "update"),
    }
  }
  const roles = [
    role("Owner", roleRules("admin")), role("Editor", roleRules("editor")),
    role("Viewer", roleRules("viewer")), role("Guest", resources, guest === "collection" ? shared.collection : undefined), role("Revoked editor", []),
  ]
  const assistant = keys.includes("workspace.agent") ? "no-model" : "disabled"
  return { workspaceId, shared, other, edit: edit.data, resources, expected: { roles, guest, assistant } }
}
