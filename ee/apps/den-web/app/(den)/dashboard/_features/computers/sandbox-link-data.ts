import {
  sandboxLinkTestSchema,
  sandboxLinkViewSchema,
  type SandboxLinkInput,
  type SandboxLinkTest,
  type SandboxLinkView,
} from "@openwork/types/den/sandbox-link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "../../../_lib/den-flow";
import { permissionLockReason } from "../../../_lib/den-org";
import { ORG_SCOPE_HEADER } from "../../../_lib/org-scope";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { sandboxLinkAddressRefused, sandboxLinkKeyNeeded, sandboxLinkManagedByConfig, type SandboxLinkDraft } from "./sandbox-link-presentation";

const sandboxLinkPath = "/v1/org/sandbox-link";
export const sandboxLinkLoadFailure = "Couldn't load the sandbox connection.";
const pendingInputs = new WeakMap<object, SandboxLinkInput>();

function sandboxLinkQueryKey(orgId: string) {
  return ["org-sandbox-link", orgId];
}

export class SandboxLinkActionError extends Error {
  constructor(message: string, readonly options?: {
    field?: keyof SandboxLinkDraft;
    blocked?: "config" | "permission" | "feature" | "rate-limit";
  }) {
    super(message);
  }
}

function actionError(payload: unknown, response: Response, fallback: string, reading = false) {
  const code = payload && typeof payload === "object" && "error" in payload ? payload.error : null;
  if (response.status === 404 && code === "feature_disabled") {
    return new SandboxLinkActionError("Sandbox connections are turned off for this organization.", { blocked: "feature" });
  }
  if (response.status === 403) {
    return new SandboxLinkActionError(permissionLockReason(reading ? "computers.view" : "organization.update"), { blocked: "permission" });
  }
  if (response.status === 409 && code === "managed_by_config") {
    return new SandboxLinkActionError(sandboxLinkManagedByConfig, { blocked: "config" });
  }
  if (response.status === 400 && code === "address_not_allowed") return new SandboxLinkActionError(sandboxLinkAddressRefused, { field: "url" });
  if (response.status === 400 && code === "api_key_required") return new SandboxLinkActionError(sandboxLinkKeyNeeded, { field: "apiKey" });
  if (response.status === 400 && code === "invalid_request") return new SandboxLinkActionError("Couldn't use these settings. Check the fields and try again.");
  if (response.status === 429 && code === "rate_limited") {
    const seconds = payload && typeof payload === "object" && "retryAfterSeconds" in payload ? payload.retryAfterSeconds : null;
    const wait = typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0
      ? `${seconds} ${seconds === 1 ? "second" : "seconds"}`
      : "a few minutes";
    return new SandboxLinkActionError(`Too many connection tests. Try again in ${wait}.`, { blocked: "rate-limit" });
  }
  return new SandboxLinkActionError(fallback);
}

export function useSandboxLink(orgId: string, canView: boolean) {
  return useQuery({
    queryKey: sandboxLinkQueryKey(orgId),
    enabled: canView,
    retry: false,
    queryFn: async ({ signal }) => {
      const { response, payload } = await requestJson(sandboxLinkPath, {
        method: "GET", headers: { [ORG_SCOPE_HEADER]: orgId }, cache: "no-store", signal,
      }, 15000);
      if (!response.ok) throw actionError(payload, response, sandboxLinkLoadFailure, true);
      const parsed = sandboxLinkViewSchema.safeParse(payload);
      if (!parsed.success) throw new SandboxLinkActionError(sandboxLinkLoadFailure);
      return parsed.data;
    },
  });
}

type ResultSchema<Result> = { safeParse(payload: unknown): { success: true; data: Result } | { success: false } };

function useSandboxLinkWrite<Input extends SandboxLinkInput | void, Result>(orgId: string, options: {
  method: "PUT" | "POST" | "DELETE";
  action: string;
  schema: ResultSchema<Result>;
  failure: string;
}) {
  const { runReauthableAction } = useOrgDashboard();
  const queryClient = useQueryClient();
  const queryKey = sandboxLinkQueryKey(orgId);
  const mutation = useMutation({
    mutationKey: [...queryKey, options.action],
    retry: false,
    gcTime: 0,
    mutationFn: async (submission: object): Promise<Result> => {
      const body = pendingInputs.get(submission);
      const result: { value?: Result } = {};
      try {
        await runReauthableAction(options.action, async () => {
          const { response, payload } = await requestJson(options.method === "POST" ? `${sandboxLinkPath}/test` : sandboxLinkPath, {
            method: options.method,
            headers: { [ORG_SCOPE_HEADER]: orgId },
            cache: "no-store",
            ...(body ? { body: JSON.stringify(body) } : {}),
          }, options.method === "POST" ? 30000 : 15000);
          if (!response.ok) throw actionError(payload, response, options.failure);
          const parsed = options.schema.safeParse(payload);
          if (parsed.success) result.value = parsed.data;
        });
      } catch (error) {
        if (error instanceof SandboxLinkActionError) throw error;
        throw new SandboxLinkActionError(options.failure);
      }
      if (result.value === undefined) throw new SandboxLinkActionError(options.failure);
      return result.value;
    },
    onSuccess: async (result) => {
      if (options.method === "POST") return;
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, result);
    },
  });

  async function submit(input: Input) {
    const submission = {};
    if (input) pendingInputs.set(submission, input);
    try {
      return await mutation.mutateAsync(submission);
    } finally {
      pendingInputs.delete(submission);
    }
  }

  return { submit, isPending: mutation.isPending };
}

export function useSaveSandboxLink(orgId: string) {
  return useSandboxLinkWrite<SandboxLinkInput, SandboxLinkView>(orgId, {
    method: "PUT", action: "save-sandbox-link", schema: sandboxLinkViewSchema,
    failure: "Couldn't save the connection. Try again.",
  });
}

export function useTestSandboxLink(orgId: string) {
  return useSandboxLinkWrite<SandboxLinkInput, SandboxLinkTest>(orgId, {
    method: "POST", action: "test-sandbox-link", schema: sandboxLinkTestSchema,
    failure: "Couldn't test the connection. Try again.",
  });
}

export function useRemoveSandboxLink(orgId: string) {
  return useSandboxLinkWrite<void, SandboxLinkView>(orgId, {
    method: "DELETE", action: "remove-sandbox-link", schema: sandboxLinkViewSchema,
    failure: "Couldn't remove the connection. Try again.",
  });
}
