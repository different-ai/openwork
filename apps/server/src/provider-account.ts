import { ApiError } from "./errors.js";
import { ORGANIZATION_PROVIDER_ID } from "./organization-provider-gate.js";

type Account = { id: string; label?: string; method: "key" | "oauth" };
type Input = {
  provider: string;
  account: string;
  action: string;
  request: Request;
  read: (path: string) => Promise<unknown>;
  send: (path: string, method: string, body?: unknown) => Promise<Response>;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function changed() {
  return new ApiError(409, "provider_account_changed", "Refresh the provider list and choose the account again.");
}

export async function changeProviderAccount({ provider, account, action, request, read, send }: Input) {
  if (ORGANIZATION_PROVIDER_ID.test(provider) || provider === "claude-agent" || [provider, account].some(id => !id || id === "." || id === ".." || id.includes("/"))) {
    throw new ApiError(403, "provider_account_private", "Only personal keys and sign-ins can be changed here.");
  }
  const path = "/api/integration/" + encodeURIComponent(provider);
  const credential = "/api/credential/" + encodeURIComponent(account);
  const accounts = async (): Promise<Account[]> => {
    const result = await read(path);
    const integration = record(result) && result.data;
    if (!record(integration) || integration.id !== provider || !Array.isArray(integration.connections)) throw changed();
    const list: Account[] = [];
    for (const item of integration.connections) {
      if (!record(item)) throw changed();
      if (item.type !== "credential" || (item.method !== "key" && item.method !== "oauth")) continue;
      if (typeof item.id !== "string" || !item.id) throw changed();
      list.push({ id: item.id, method: item.method, label: typeof item.label === "string" ? item.label : undefined });
    }
    return list;
  };

  const before = await accounts();
  const selected = before.find(item => item.id === account);
  if (!selected) throw changed();
  const done = () => new Response(null, { status: 204 });
  const remove = async () => {
    const result = await send(credential, "DELETE");
    if ((!result.ok && result.status !== 404) || (await accounts()).some(item => item.id === account)) {
      throw new ApiError(502, "provider_disconnect_failed", "Could not confirm account removal.");
    }
    return done();
  };

  if (action === "remove" && request.method === "DELETE") return remove();
  if (action === "activate" && request.method === "POST") {
    const result = await send(credential + "/activate", "POST");
    if (!result.ok || (await accounts())[0]?.id !== account) throw changed();
    return done();
  }
  const body: unknown = await request.json().catch(() => null);
  if (action === "rename" && request.method === "PATCH" && record(body) && Object.keys(body).length === 1
    && typeof body.label === "string" && body.label.trim() && body.label.length <= 64) {
    const label = body.label.trim();
    const result = await send(credential, "PATCH", { label });
    if (!result.ok || (await accounts()).find(item => item.id === account)?.label !== label) throw changed();
    return done();
  }
  if (action === "replace" && request.method === "POST" && selected.method === "key" && record(body)
    && typeof body.key === "string" && body.key.trim() && (body.answer === undefined || record(body.answer))) {
    if (selected !== before[0]) throw changed();
    const saved = await send(path + "/connect/key", "POST", { key: body.key.trim(), answer: body.answer });
    if (saved.status !== 204) throw new ApiError(422, "provider_key_not_saved", "Could not save the new key.");
    const after = await accounts();
    const created = after.filter(item => !before.some(previous => previous.id === item.id));
    if (created.length !== 1 || created[0].method !== "key" || after[0] !== created[0]) throw changed();
    if (!after.some(item => item.id === account)) return done();
    return remove();
  }
  throw new ApiError(400, "invalid_provider_action", "Choose a valid account action.");
}
