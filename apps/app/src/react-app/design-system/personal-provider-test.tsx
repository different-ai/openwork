import { useCallback, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { personalProviderEndpoints, type PersonalProviderTest, type PersonalProviderTestResult } from "@openwork/types/personal-provider-test";
import { captureAnalyticsEvent } from "@/app/lib/analytics";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { SecretFieldHandle } from "@/components/secret-field";
import { SecretTextInput } from "@/react-app/design-system/secret-text-input";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

type Outcome = PersonalProviderTestResult["outcome"];
const copy = {
  working: "Working",
  key: "The provider refused this key. Replace the key and try again.",
  credit: "This account has no available credit. Add credit or choose another provider.",
  access: "This account can’t use this model. Choose another model or check access.",
  unreachable: "Couldn’t reach the provider. Check the address and connection, then try again.",
  rate_limit: "Too many requests. Wait a moment and try again.",
  cancelled: "Test cancelled.",
  no_reply: "The model returned no text. Try another model.",
  rejected: "The provider rejected this request. Check the model and API address.",
  need_key: "Enter your API key to test this connection.",
  address: "Check the provider’s API address. Use HTTPS or a local address.",
} satisfies Record<Outcome, string>;

export type ProviderTestHandle = {
  reset: () => void;
  finish: () => { outcome: Outcome | "skipped"; model: string; standard: boolean };
};

export type PersonalTestReceipt = ReturnType<ProviderTestHandle["finish"]>;

export function personalTestSummary(provider: string, test: PersonalTestReceipt) {
  const outcome = test.standard ? test.outcome : "skipped";
  return {
    provider_group: personalProviderEndpoints.has(provider) ? provider : "custom",
    test_result: outcome === "working" ? "passed" : outcome === "skipped" || outcome === "cancelled" ? outcome : "failed",
    failure: ["working", "skipped", "cancelled"].includes(outcome) ? null : outcome,
  };
}

export function PersonalProviderTestFields(props: {
  provider: string;
  models?: string[];
  model?: string;
  endpoint?: string;
  disabled?: boolean;
  readKey?: () => string;
  handle?: Ref<ProviderTestHandle>;
  check: PersonalProviderTest;
  source: "setup" | "settings" | "chat" | "ollama";
}) {
  const id = useId();
  const [selected, setSelected] = useState(props.models?.[0] ?? "");
  const saved = props.source === "settings" || props.source === "chat";
  const [address, setAddress] = useState(() => {
    if (!props.endpoint || !URL.canParse(props.endpoint)) return "";
    const url = new URL(props.endpoint);
    return url.username || url.password || url.search || url.hash ? "" : props.endpoint;
  });
  const [result, setResult] = useState<PersonalProviderTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const fixed = personalProviderEndpoints.get(props.provider);
  const custom = !fixed || Boolean(props.endpoint && props.endpoint !== fixed);
  const model = (props.model ?? selected).trim();
  const baseUrl = custom ? address.trim() || undefined : undefined;
  const disabled = props.disabled || !model || (custom && !baseUrl && !saved);
  const reset = () => {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setResult(null);
  };
  const lifetime = useCallback(() => () => { pending.current?.abort(); }, []);
  useImperativeHandle(props.handle, () => ({
    reset,
    finish: () => {
      pending.current?.abort();
      const outcome = result?.outcome ?? (pending.current ? "cancelled" : "skipped");
      if (pending.current) reset();
      return { outcome, model, standard: !custom || baseUrl === props.endpoint };
    },
  }));
  const run = async () => {
    if (pending.current || disabled) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setResult(null);
    const key = props.readKey?.().trim() || undefined;
    const savedEndpoint = saved && !key && (!baseUrl || baseUrl === props.endpoint);
    const input = { provider: props.provider, model, key, baseUrl: savedEndpoint && props.provider !== "ollama" ? undefined : baseUrl };
    const response = await props.check(input, request.signal).catch((): PersonalProviderTestResult => ({ outcome: "unreachable" }));
    if (request.signal.aborted || pending.current !== request) return;
    pending.current = null;
    setBusy(false);
    setResult(response);
    captureAnalyticsEvent("personal_provider_test", {
      provider_group: fixed ? props.provider : "custom",
      source: props.source, result: response.outcome === "working" ? "passed" : "failed",
      failure: response.outcome === "working" ? null : response.outcome,
    });
  };
  const unlisted = !result && model && props.models?.length && !props.models.includes(model);
  return (
    <PublicPart path="connections.provider.detail.test" value={{ busy, disabled: Boolean(disabled) }}>
      <div ref={lifetime} className="space-y-2 text-xs">
        {custom ? <PublicPart path="connections.provider.test.address" value={{ disabled: Boolean(props.disabled) }}>
          <Input aria-label="OpenAI-compatible API address" data-testid="personal-test-address"
          placeholder={saved ? "Saved API address" : "https://example.com/v1"} value={address} disabled={props.disabled}
          onChange={event => { reset(); setAddress(event.target.value); }} />
        </PublicPart> : null}
        {props.model ? null : <PublicPart path="connections.provider.test.model" value={{ disabled: Boolean(props.disabled) }}>
          <Input aria-label="Model to test" data-testid="personal-test-model" list={id}
            placeholder="Model ID" value={selected} disabled={props.disabled}
            onChange={event => { reset(); setSelected(event.target.value); }} />
          <datalist id={id}>{props.models?.map(name => <option key={name} value={name} />)}</datalist>
        </PublicPart>}
        <p className="break-all text-muted-foreground">{fixed && !custom ? fixed : "OpenAI-compatible API"}{props.model ? ` · ${model}` : null}</p>
        <p className="text-muted-foreground">{props.provider === "ollama" ? "Sends one short message to Ollama on this device." : "Sends one short message using your account."}</p>
        {unlisted ? <p>This ID isn’t in the available model list. You can still test it or save your key.</p> : null}
        {busy ? <PublicPart path="connections.provider.test.cancel" value={{ label: "Cancel" }}>
          {({ label }) => <Button type="button" size="sm" variant="outline" onClick={() => { reset(); setResult({ outcome: "cancelled" }); }}>{label}</Button>}
        </PublicPart> : <PublicPart path="connections.provider.test.run" value={{ label: "Test connection", disabled: Boolean(disabled) }}>
          {({ label }) => <Button type="button" size="sm" variant="outline" data-testid="personal-test-run" disabled={disabled} onClick={() => void run()}>{label}</Button>}
        </PublicPart>}
        <div role="status" aria-live="polite">
          {busy ? "Waiting for a reply…" : result ? copy[result.outcome] : null}
          {result?.unlisted && result.outcome !== "working" ? <p>This model wasn’t on the provider’s list. Check the model ID.</p> : null}
        </div>
      </div>
    </PublicPart>
  );
}

export function PersonalProviderTestDialog(props: {
  provider: string;
  model?: string;
  models?: string[];
  endpoint?: string;
  check: PersonalProviderTest;
  source: "settings" | "chat";
  close: () => void;
}) {
  const key = useRef<SecretFieldHandle>(null);
  const handle = useRef<ProviderTestHandle>(null);
  return <PublicPart path="connections.provider.test.dialog" value={{ source: props.source }}>
    <Dialog open onOpenChange={open => { if (!open) props.close(); }}>
    <DialogContent>
      <DialogTitle>Test connection</DialogTitle>
      <DialogDescription>{props.provider} · No changes will be saved.</DialogDescription>
      {props.provider !== "ollama" ? <PublicPart path="connections.provider.test.key" value={{}}>
        <SecretTextInput id="personal-test-key" label="API key for this test"
        hint="If your saved key is unavailable, enter it here. It won’t replace a saved key." handleRef={key} onValueChange={() => handle.current?.reset()} />
      </PublicPart> : null}
      <PersonalProviderTestFields {...props} handle={handle} readKey={() => key.current?.read() ?? ""} />
    </DialogContent>
    </Dialog>
  </PublicPart>;
}
