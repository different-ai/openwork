"use client";

import { onlineManager } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { dashboardHost } from "../../_lib/dashboard-host";
import { getRequestOrgScope } from "../../_lib/org-scope";

type Action<Input, Result> = {
  mutationFn: (input: Input) => Promise<Result>;
  onSuccess?: () => unknown;
  authorizationId?: (input: Input) => string;
  replacePending?: boolean;
};

export function useSensitiveMcpAction<Input, Result>(orgId: string | null, action: Action<Input, Result>) {
  const host = dashboardHost();
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; });
  const [pending, setPending] = useState<{ id?: string } | null>(null);
  const active = useRef<typeof pending>(null);
  useLayoutEffect(() => () => { active.current = null; }, []);
  const reset = useCallback(() => {
    active.current = null;
    setPending(null);
  }, []);

  const mutateAsync = useCallback(async (input: Input) => {
    const { mutationFn, onSuccess, authorizationId, replacePending } = latest.current;
    const page = authorizationId ? host?.location().href : undefined;
    function checkScope(attempt?: typeof pending) {
      const scope = getRequestOrgScope();
      const dismissed = authorizationId && attempt && active.current !== attempt;
      if (dashboardHost() !== host || (scope && scope !== orgId) || dismissed || (page && page !== host?.location().href)) {
        throw new Error("The organization or page changed. Try again.");
      }
    }

    checkScope();
    if (!onlineManager.isOnline()) throw new Error("You’re offline. Reconnect and try again.");
    if (active.current && !replacePending) throw new Error("A connector request is already in progress.");
    const attempt = { id: authorizationId?.(input) };
    active.current = attempt;
    setPending(attempt);
    try {
      const result = await mutationFn(input);
      checkScope(attempt);
      await onSuccess?.();
      checkScope(attempt);
      return result;
    } finally {
      if (active.current === attempt) reset();
    }
  }, [host, orgId, reset]);

  return { mutateAsync, isPending: pending !== null, variables: pending?.id, reset };
}
