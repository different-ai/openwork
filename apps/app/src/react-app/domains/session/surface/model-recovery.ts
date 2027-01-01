import { useRef } from "react";
import { gatewayModelCredentialSetId } from "@/app/lib/gateway-usable-model";
import type { ModelOption, ModelRef } from "@/app/types";
import { displayProviderId, modelTitle } from "@/react-app/kernel/model-display";
import { isFreeAutoModel as isAutoModel } from "@/react-app/kernel/model-routing";
import { sameChatModel } from "@/react-app/kernel/chat-defaults";
import { modelRefKey } from "@/react-app/kernel/model-ref-key";
import type { OpencodeSessionErrorPresentation } from "../sync/session-error";

export function recoveryChoice(
  failure: OpencodeSessionErrorPresentation,
  options: readonly ModelOption[],
  selected: ModelRef,
) {
  const failedId = failure.failedModelId;
  if (!failure.gatewayFailure || !failedId) return null;
  const failedSet = gatewayModelCredentialSetId(failedId);
  if (!failedSet) return null;
  const modelOnly = failure.gatewayFailure === "openwork_gateway_model_denied";
  const usable = options.filter(option => !option.disabled && !option.problem && !option.gatewayAuthorization
    && option.modelID !== failedId && (modelOnly || gatewayModelCredentialSetId(option.modelID) !== failedSet));
  const explicit = usable.find(option => sameChatModel(option, selected));
  const managed = usable.filter(option => option.source === "gateway" || displayProviderId(option).startsWith("ipr_")
    || isAutoModel(option) || option.providerID === "openwork");
  const choice = explicit ?? managed.find(option => option.startsNewChats)
    ?? managed.find(option => isAutoModel(option) || option.modelID === "openwork-free-auto") ?? managed[0];
  if (!choice) return null;
  const title = modelTitle(choice);
  const ambiguous = options.some(other => other !== choice && modelTitle(other) === title);
  const label = ambiguous && choice.description ? `${title} · ${choice.description}` : title;
  return { model: { providerID: choice.providerID, modelID: choice.modelID }, label };
}

type Continuation = {
  owner: string;
  turn: string | object;
  selected: ModelRef;
  target: ModelRef;
  select: (model: ModelRef) => void;
  send: () => void;
};

export function useModelContinuation(input: Continuation | null) {
  const click = useRef<{
    button: HTMLButtonElement;
    expires: number;
    request: Pick<Continuation, "owner" | "turn" | "target" | "selected">;
  } | null>(null);
  const sent = useRef<Pick<Continuation, "owner" | "turn"> | null>(null);
  const mounted = useRef<HTMLButtonElement | null>(null);
  if (!input) return undefined;
  const submit = () => {
    click.current = null;
    if (sent.current?.owner === input.owner && sent.current.turn === input.turn) return;
    sent.current = { owner: input.owner, turn: input.turn };
    input.send();
  };
  const selected = modelRefKey(input.selected);
  const target = modelRefKey(input.target);
  const attach = (button: HTMLButtonElement | null) => {
    mounted.current = button;
    const pending = click.current;
    if (!pending || !button) return;
    const { request } = pending;
    if (pending.button !== button || pending.expires <= Date.now() || request.owner !== input.owner
      || request.turn !== input.turn || modelRefKey(request.target) !== target) {
      click.current = null;
    } else if (selected === target) {
      submit();
    } else if (selected !== modelRefKey(request.selected)) {
      click.current = null;
    }
  };
  const proceed = () => {
    const button = mounted.current;
    if (!button || (click.current && click.current.expires > Date.now())
      || (sent.current?.owner === input.owner && sent.current.turn === input.turn)) return;
    if (selected === target) return submit();
    const { owner, turn, selected: before, target: requested } = input;
    click.current = { button, expires: Date.now() + 5_000, request: { owner, turn, selected: before, target: requested } };
    input.select(input.target);
  };
  return { attach, proceed };
}
