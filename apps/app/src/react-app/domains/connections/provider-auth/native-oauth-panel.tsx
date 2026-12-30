/** @jsxImportSource react */
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getReactQueryClient } from "../../../infra/query-client";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { TextInput } from "../../../design-system/text-input";
import type { ProviderOAuthStartResult } from "./store";

type Result = { connected: boolean; pending?: boolean };

export function NativeOAuthPanel(props: {
  name: string;
  session: ProviderOAuthStartResult;
  check: (code?: string) => Promise<Result>;
  openBrowser: () => Promise<void>;
  onBack: () => void;
  onConnected: () => void;
}) {
  const { authorization, paste } = props.session;
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [polling, setPolling] = useState(authorization.method === "auto");
  const panel = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const busy = useRef(false);

  const connected = () => {
    if (!panel.current || finished.current) return;
    finished.current = true;
    props.onConnected();
  };

  const status = useQuery({
    queryKey: ["provider-oauth-attempt", props.session.attemptID],
    enabled: polling && !submitting,
    queryFn: async ({ signal }) => {
      const result = await props.check();
      if (result.connected && !signal.aborted) connected();
      return result;
    },
    refetchInterval: query => query.state.status === "error" || query.state.data?.connected ? false : 2000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  }, getReactQueryClient());
  const errorMessage = error || status.error?.message;

  const submit = async () => {
    if (busy.current || !input.trim()) return;
    busy.current = true;
    setSubmitting(true);
    setError("");
    try {
      const result = await props.check(input.trim());
      if (!panel.current || finished.current) return;
      if (result.connected) { connected(); return; }
      setInput("");
      setPolling(true);
    } catch (error) {
      if (panel.current && !finished.current) setError(error instanceof Error ? error.message : "Could not complete sign-in.");
    } finally {
      busy.current = false;
      if (panel.current && !finished.current) setSubmitting(false);
    }
  };

  return <div ref={panel} className="space-y-4 rounded-xl border border-gray-6/40 bg-gray-2/50 p-5">
    <div className="flex items-center justify-between gap-3">
      <div className="text-sm font-medium">{props.name}</div>
      <Button variant="outline" onClick={props.onBack}>Back</Button>
    </div>
    <PublicPart path="connections.signIn.browser" value={{ phase: errorMessage ? "error" : polling ? "waiting" : "instructions" }}>
      <div className="text-sm">{authorization.instructions}</div>
      {errorMessage && <p role="alert" className="text-sm text-red-11">{errorMessage}</p>}
      {polling && !status.isError && <p role="status" className="text-xs text-muted-foreground">Waiting for sign-in…</p>}
    </PublicPart>
    {(authorization.method === "code" || paste) && <form onSubmit={event => { event.preventDefault(); void submit(); }} className="space-y-3">
      <TextInput label={paste ? "Redirect URL" : "Authorization code"}
        hint={paste ? "If the browser cannot return to OpenWork, paste the full address after signing in." : undefined}
        autoComplete="off" autoCapitalize="off" spellCheck={false} value={input}
        onChange={event => setInput(event.currentTarget.value)} />
      <Button type="submit" disabled={submitting || !input.trim()}>Complete connection</Button>
    </form>}
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => void props.openBrowser().catch(() => setError("Could not open the browser."))}>Open browser again</Button>
      {status.isError && <Button variant="outline" onClick={() => { setError(""); void status.refetch(); }}>Check again</Button>}
    </div>
  </div>;
}
