import {
  workbotDifferentlyConnectionViewSchema,
  workbotDifferentlyTestSchema,
  type WorkbotDifferentlyConnectionInput,
  type WorkbotDifferentlyConnectionView,
  type WorkbotDifferentlyTest,
} from "@openwork/types/den/workbot-differently";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRequestError, requestJson } from "../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { differentlyAddressRefusedMessage, differentlyKeyNeededMessage, type DifferentlyDraft } from "./workbot-differently-presentation";

const connectionPath = "/v1/org/workbot-settings/differently";
const loadFailure = "Couldn't load the computer connection.";
const pendingConnectionInputs = new WeakMap<object, WorkbotDifferentlyConnectionInput>();

function connectionQueryKey(orgId: string) {
  return ["org-workbot-differently", orgId];
}

export class DifferentlyActionError extends Error {
  constructor(message: string, readonly field?: keyof DifferentlyDraft, readonly blocked = false) {
    super(message);
  }
}

function connectionError(payload: unknown, response: Response, fallback: string) {
  const code = payload && typeof payload === "object" && "error" in payload ? payload.error : null;
  if (response.status === 404 && code === "feature_disabled") {
    return new DifferentlyActionError("Computer connections are turned off for this workspace.", undefined, true);
  }
  if (response.status === 400 && code === "address_not_allowed") return new DifferentlyActionError(differentlyAddressRefusedMessage, "url");
  if (response.status === 400 && code === "api_key_required") return new DifferentlyActionError(differentlyKeyNeededMessage, "apiKey");
  if (response.status === 400 && code === "invalid_request") return new DifferentlyActionError("Couldn't use these settings. Check the fields and try again.");
  if (response.status === 429 && code === "rate_limited") {
    const seconds = payload && typeof payload === "object" && "retryAfterSeconds" in payload ? payload.retryAfterSeconds : null;
    const wait = typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0
      ? `${seconds} ${seconds === 1 ? "second" : "seconds"}`
      : "a few minutes";
    return new DifferentlyActionError(`Too many connection tests. Try again in ${wait}.`, undefined, true);
  }
  return getRequestError(null, response, fallback);
}

export function useWorkbotDifferentlyConnection(orgId: string) {
  return useQuery({
    queryKey: connectionQueryKey(orgId),
    retry: false,
    queryFn: async ({ signal }) => {
      const { response, payload } = await requestJson(connectionPath, {
        method: "GET", headers: { [ORG_SCOPE_HEADER]: orgId }, cache: "no-store", signal,
      }, 15000);
      if (!response.ok) throw connectionError(payload, response, loadFailure);
      const parsed = workbotDifferentlyConnectionViewSchema.safeParse(payload);
      if (!parsed.success) throw new Error(loadFailure);
      return parsed.data;
    },
  });
}

type ResultSchema<Result> = { safeParse(payload: unknown): { success: true; data: Result } | { success: false } };

function useConnectionWrite<Input extends WorkbotDifferentlyConnectionInput | void, Result>(orgId: string, options: {
  method: "PUT" | "POST" | "DELETE";
  action: string;
  schema: ResultSchema<Result>;
  failure: string;
}) {
  const { runReauthableAction } = useOrgDashboard();
  const queryClient = useQueryClient();
  const queryKey = connectionQueryKey(orgId);
  const mutation = useMutation({
    mutationKey: [...queryKey, options.action],
    retry: false,
    gcTime: 0,
    mutationFn: async (submission: object): Promise<Result> => {
      const body = pendingConnectionInputs.get(submission);
      const result: { value?: Result } = {};
      try {
        await runReauthableAction(options.action, async () => {
          const { response, payload } = await requestJson(options.method === "POST" ? `${connectionPath}/test` : connectionPath, {
            method: options.method,
            headers: { [ORG_SCOPE_HEADER]: orgId },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }, options.method === "POST" ? 30000 : 15000);
          if (!response.ok) throw connectionError(payload, response, options.failure);
          const parsed = options.schema.safeParse(payload);
          if (parsed.success) result.value = parsed.data;
        });
      } catch (error) {
        if (error instanceof DifferentlyActionError) throw error;
        throw new DifferentlyActionError(options.failure);
      }
      if (result.value === undefined) throw new DifferentlyActionError(options.failure);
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
    if (input) pendingConnectionInputs.set(submission, input);
    try {
      return await mutation.mutateAsync(submission);
    } finally {
      pendingConnectionInputs.delete(submission);
    }
  }

  return { ...mutation, submit };
}

export function useSaveWorkbotDifferentlyConnection(orgId: string) {
  return useConnectionWrite<WorkbotDifferentlyConnectionInput, WorkbotDifferentlyConnectionView>(orgId, {
    method: "PUT", action: "save-workbot-differently", schema: workbotDifferentlyConnectionViewSchema,
    failure: "Couldn't save the connection. Try again.",
  });
}

export function useTestWorkbotDifferentlyConnection(orgId: string) {
  return useConnectionWrite<WorkbotDifferentlyConnectionInput, WorkbotDifferentlyTest>(orgId, {
    method: "POST", action: "test-workbot-differently", schema: workbotDifferentlyTestSchema,
    failure: "Couldn't test the connection. Try again.",
  });
}

export function useRemoveWorkbotDifferentlyConnection(orgId: string) {
  return useConnectionWrite<void, WorkbotDifferentlyConnectionView>(orgId, {
    method: "DELETE", action: "remove-workbot-differently", schema: workbotDifferentlyConnectionViewSchema,
    failure: "Couldn't remove the connection. Try again.",
  });
}
