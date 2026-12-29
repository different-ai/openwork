import type { DynamicToolUIPart } from "ai";
import { getCapabilityCallSentence, isServiceSearch, type CapabilityCallSentence } from "./capability-call";
import { codeModeScriptError } from "./code-mode-tools";
import { t } from "@/i18n";

export function codeModeSummary(
  calls: DynamicToolUIPart[],
  options: {
    running: boolean;
    failed: boolean;
    serviceName: (call: DynamicToolUIPart) => string | null;
    sentence?: (call: DynamicToolUIPart) => CapabilityCallSentence | null;
    isBlocked?: (call: DynamicToolUIPart) => boolean;
  },
): string {
  const sentenceOf = (call: DynamicToolUIPart, includeQuery = false) =>
    options.sentence?.(call) ?? getCapabilityCallSentence(call, { connectionName: options.serviceName(call), includeQuery });
  const blocked = calls.filter((call) => call.state === "output-error" && options.isBlocked?.(call) === true);
  if (blocked.length > 0 && blocked.length === calls.filter((call) => call.state === "output-error").length) {
    return blocked.length === 1 ? t("common.sharing_is_blocked_by_your_organization") : t("app.actions_are_blocked_by_your_organization", { total: blocked.length });
  }
  const failedCalls = calls.filter((call) => call.state === "output-error");
  const allFailed = !options.running && calls.length > 0 && failedCalls.length === calls.length;
  if (options.failed || allFailed) {
    const only = failedCalls.length === 1 ? failedCalls[0] : undefined;
    const failure = only ? sentenceOf(only).failure : undefined;
    return failure ?? t("app.script_failed");
  }
  if (calls.length === 0) return options.running ? t("app.running_a_script") : t("app.ran_a_script");

  const changes = calls.filter((call) => {
    const name = call.toolName.endsWith("_execute_capability") && typeof call.input === "object" && call.input !== null && "name" in call.input
      ? call.input.name : call.toolName;
    if (typeof name !== "string") return false;
    const action = name.split(/[.:/]/).at(-1) ?? "";
    return /(?:^|_)(create|save|add|send|post|update|edit|write|delete|remove|publish|move|rename)(?:_|[A-Z]|$)/i.test(action);
  });
  if (changes.length === 1) {
    const call = changes[0]!;
    const sentence = sentenceOf(call);
    const label = options.running && (call.state === "input-available" || call.state === "input-streaming") ? sentence.present : sentence.past;
    if (call.state !== "output-error") {
      const service = options.serviceName(call);
      const input = typeof call.input === "object" && call.input !== null ? call.input : null;
      const raw = input && "name" in input && typeof input.name === "string" ? input.name : call.toolName;
      const action = raw.split(/[.:/]/).at(-1) ?? "";
      const creating = options.running && (call.state === "input-available" || call.state === "input-streaming");
      const args = input && "arguments" in input && typeof input.arguments === "object" && input.arguments !== null ? input.arguments : null;
      const nested = args && "body" in args && typeof args.body === "object" && args.body !== null ? args.body : null;
      const body = nested ?? args ?? (input && "body" in input && typeof input.body === "object" && input.body !== null ? input.body : null);
      if (/(?:^|_)save_issue$/.test(action)) {
        const updating = body && "id" in body && typeof body.id === "string" && body.id.length > 0;
        const verb = updating ? (creating ? t("common.updating") : t("app.updated")) : (creating ? t("app.creating") : t("app.created"));
        return (service ? t("app.an_issue_in", { verb, service }) : t("app.an_issue", { verb }));
      }
      if (/(?:^|_)create_(issue|note|task|document)$/.test(action)) {
        const kind = action.split("_").at(-1);
        const subject = kind === "issue" ? t("app.an_issue_subject") : kind === "note" ? t("app.a_note_subject") : kind === "task" ? t("app.a_task_subject") : t("app.a_document_subject");
        const created = `${creating ? t("app.creating") : t("app.created")} ${subject}`;
        return service ? t("app.in", { label: created, service }) : created;
      }
      return service && !label.includes(service) ? t("app.in", { label, service }) : label;
    }
  }

  const services = [...new Set(calls.map(options.serviceName).filter((name): name is string => Boolean(name)))];
  const names = services.length > 2 ? t("app.and_others", { services: services.slice(0, 2).join(", ") })
    : services.length === 2 ? t("app.service_pair", { first: services[0] ?? "", second: services[1] ?? "" }) : services.join("");
  if (changes.length > 0) {
    const verb = options.running ? t("app.changing") : changes.every(call => call.state === "output-error") ? t("app.tried_to_change") : t("app.changed");
    return `${verb} ${names || t("app.connected_services")}`;
  }
  const allSearches = calls.length > 0 && calls.every((call) => {
    const { past, service } = getCapabilityCallSentence(call, { includeQuery: false });
    return past === t("app.searched_your_connections") || (service !== null && isServiceSearch(past, service));
  });
  if (allSearches && names) return (options.running ? t("app.searching", { names }) : t("app.searched", { names }));
  if (!names) return options.running ? t("app.looking_up_information") : t("app.looked_up_information");
  return options.running ? t("app.looking_up", { names }) : t("app.looked_up", { names });
}

export function shortFailureReason(part: DynamicToolUIPart): string | null {
  return shortFailureText(codeModeScriptError(part) ?? (part.state === "output-error" ? part.errorText : null));
}

const DROPPED_CONNECTION = /\bECONNRESET\b|socket connection was closed unexpectedly|\bsocket hang up\b/i;

export const DROPPED_CONNECTION_REASON = () => t("app.dropped_connection_reason");

export function isDroppedConnection(errorText: string): boolean {
  return DROPPED_CONNECTION.test(errorText);
}

export function shortFailureText(text: string | null | undefined): string | null {
  if (!text) return null;
  if (isDroppedConnection(text)) return DROPPED_CONNECTION_REASON();
  const first = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0] ?? "";
  return first.length > 90 ? `${first.slice(0, 89)}…` : first || null;
}

export function codeModeFailureReason(part: DynamicToolUIPart, failedCalls: DynamicToolUIPart[], running: boolean): string | null {
  if (running) return null;
  const own = part.state === "output-error" ? shortFailureReason(part) : null;
  if (own) return own;
  return failedCalls.length === 1 && failedCalls[0] ? shortFailureReason(failedCalls[0]) : null;
}
