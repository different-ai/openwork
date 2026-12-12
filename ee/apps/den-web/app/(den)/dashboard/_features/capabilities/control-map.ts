import type { DeploymentCapabilities } from "@openwork/types/den/deployment-capabilities";
import type { ServiceId } from "@openwork/types/den/service-readiness";

export const catalog = {
  aiGateway: { label: "AI Gateway", verify: "Send a test prompt as a member with an assigned model. Confirm an unassigned model is unavailable." },
  desktopAutomations: { label: "Desktop Automations", verify: "Run a test schedule on a signed-in desktop and check the run history." },
  cloudAutomations: { label: "Cloud Automations", verify: "Run a connected-account task with the desktop closed and check its history." },
  workbot: { label: "Workbot", verify: "Start a new conversation as a member of the intended team. Check a second team separately." },
  cloudComputers: { label: "Cloud Computers", verify: "Check the available sizes and the member's computer grant before starting a billable machine." },
};
export type Capability = keyof typeof catalog;
type Facts = NonNullable<DeploymentCapabilities["controlMap"]>;
export type MapInput = {
  facts: Facts;
  gateway: boolean;
  workbot: boolean;
  services?: DeploymentCapabilities["serviceReadiness"];
  workbotPolicy?: "Everyone" | "Team exceptions" | "Off";
  needsProvider?: boolean;
  grants?: "No active provider" | "No model grants" | "Grants configured";
  computerSetup: boolean;
  inventory?: { total: number; online?: number };
};
export type ControlRow = {
  id: Capability;
  setup: string;
  policy: string;
  health: string;
  impact: string;
  next: string[];
};

function health(input: MapInput, id: ServiceId) {
  const item = input.services?.services.find(s => s.id === id);
  if (input.services?.checking) return "Checking";
  if (!item?.checkedAt) return "No check yet";
  if (item.stale) return "Out of date";
  if (item.state === "ready" && item.reason === "health_verified" && item.lastSuccessAt) return "Ready";
  if (item.reason === "configuration_only") return "Setup only";
  if (item.state === "unreachable") return "Unreachable";
  if (item.state === "misconfigured") return "Misconfigured";
  return "Not verified";
}

function row(id: Capability, setup: string, policy: string, status: string, actions: string[], deploymentChange: boolean): ControlRow {
  const next = [...actions];
  if (status === "Misconfigured" || status === "Unreachable") next.push("Ask the operator to check service diagnostics before changing member access.");
  if (["Not verified", "No check yet", "Out of date"].includes(status)) next.push("A platform admin can run a service check. Missing results do not mean the service is down.");
  const impact = deploymentChange ? "Deployment change needed"
    : status === "Ready" || status === "On device" ? "No deployment change indicated" : "Deployment impact not verified";
  return { id, setup, policy, health: status, next, impact };
}

export function controlRows(input: MapInput): ControlRow[] {
  const { facts, gateway, workbot, grants, workbotPolicy } = input;
  const rows: ControlRow[] = [];
  const gatewaySteps: string[] = [];
  if (!gateway) gatewaySteps.push("Ask the operator to configure AI Gateway and its HTTPS address.");
  else if (!grants) gatewaySteps.push("Ask a Gateway admin to check provider access and model grants.");
  else if (grants === "No active provider") gatewaySteps.push("A Gateway admin needs to connect a provider and grant access to an approved model.");
  else if (grants === "No model grants") gatewaySteps.push("A Gateway admin needs to assign an active model group and credential set.");
  rows.push(row("aiGateway", gateway ? "Configured" : "Management off", grants ?? "Not checked", gateway ? health(input, "gateway") : "Not checked", gatewaySteps, !gateway));

  for (const mode of ["desktop", "cloud"] as const) {
    const desktop = mode === "desktop";
    const steps: string[] = [];
    if (!facts.automationRuntime) steps.push("The operator needs to enable the Automations runtime on this installation.");
    if (desktop && facts.automationRuntime && !facts.desktopEnabled) steps.push("Ask the operator to enable Desktop Automations. A hosted runner is not required.");
    if (!desktop && !facts.runnerConfigured) steps.push("Ask the operator to configure a headless runner and its model. Workbot is not required.");
    if (!facts.policy[mode]) steps.push("A workspace admin can change where Automations run in General settings.");
    const setup = !facts.automationRuntime ? "Runtime off" : desktop ? (facts.desktopEnabled ? "Configured" : "Desktop off")
      : facts.runnerConfigured ? "Runner configured" : "Runner missing";
    const status = desktop ? "On device" : facts.runnerConfigured ? health(input, "headlessRunner") : "Not checked";
    rows.push(row(desktop ? "desktopAutomations" : "cloudAutomations", setup, facts.policy[mode] ? "Allowed" : "Off", status, steps,
      !facts.automationRuntime || (desktop ? !facts.desktopEnabled : !facts.runnerConfigured)));
  }

  const workbotSteps: string[] = [];
  if (!facts.runnerConfigured) workbotSteps.push("Ask the operator to configure the headless runner and its model.");
  if (!workbot) workbotSteps.push("Ask the operator to configure Workbot and its public address.");
  if (workbotPolicy === "Off") workbotSteps.push("A workspace admin can enable Workbot for Everyone or a specific team.");
  else if (!workbotPolicy || workbotPolicy === "Team exceptions") workbotSteps.push("Ask a workspace admin to check the intended team's Workbot policy.");
  if (input.needsProvider) workbotSteps.push("A Gateway admin needs to connect an active provider for the workspace default model.");
  if (input.needsProvider === undefined) workbotSteps.push("The workspace model requirements have not been verified.");
  const service = health(input, "workbot");
  const runner = health(input, "headlessRunner");
  const status = !workbot || !facts.runnerConfigured ? "Not checked" : service === "Ready" ? runner : service;
  rows.push(row("workbot", !workbot ? "Not configured" : !facts.runnerConfigured ? "Runner missing" : "Configured", workbotPolicy ?? "Not verified", status, workbotSteps, !workbot || !facts.runnerConfigured || (input.needsProvider === true && !gateway)));

  const sizes = facts.computerSizesConfigured;
  const computerSteps: string[] = [];
  if (!input.computerSetup) computerSteps.push("Ask the platform admin to review the rollout for computer setup. This is separate from existing computer access.");
  else if (sizes === undefined) computerSteps.push("Ask a computer admin to check which sizes are configured.");
  else if (!sizes) computerSteps.push("No size presets are set for new machines. Existing computers and the default runtime are separate.");
  const inventory = input.inventory;
  const count = inventory ? `${inventory.total} registered` : "Inventory unknown";
  const online = inventory?.online === undefined ? "Not checked" : `${inventory.online} online`;
  rows.push(row("cloudComputers", count, input.computerSetup ? (sizes ? "Sizes configured" : sizes === false ? "No size presets" : "Sizes unknown") : "Setup off", online, computerSteps, false));
  return rows;
}

export function customerNote(item: ControlRow) {
  return [catalog[item.id].label, `${item.impact}.`, `Setup: ${item.setup}. Policy: ${item.policy}. Health at last check: ${item.health}.`,
    ...item.next, `Verify: ${catalog[item.id].verify}`, "Individual access and billing are not verified."].join("\n");
}
