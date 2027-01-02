/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ModelOption } from "../src/app/types";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ModelSelect } = await import("../src/components/model-select");
const features = await import("../src/react-app/domains/session/status/use-desktop-feature");
const { ModelPickerList } = await import("../src/react-app/domains/models/model-picker-list");
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { ModelPickerMediaContext, resolvePickerMediaCapabilities } = await import("../src/react-app/kernel/model-picker-media");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { CommandPalette } = await import("../src/react-app/shell/command-palette");
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  mock.restore();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function model(providerID: string, modelID: string, title: string, description: string): ModelOption {
  return { providerID, modelID, title, description, behaviorTitle: "Effort", behaviorLabel: "Default", behaviorDescription: "", behaviorValue: null, behaviorOptions: [], isFree: false };
}
const claude = model("ipr_a", "gwm_a", "Claude Opus 5.5", "OpenWork Anthropic");
const sol = model("ipr_b", "gwm_b", "Sol 6.1", "OpenWork Models");
const unrelated = model("302ai", "claude-opus-6.1", "Claude Opus 6.1", "302.AI");

async function mount(query: string, options = [claude, sol, unrelated], mediaCapabilities = resolvePickerMediaCapabilities(false, undefined)) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onQueryChange = mock((value: string) => {});
  const render = async (value: string, media = mediaCapabilities) => {
    await act(async () => root.render(<PlatformProvider value={createDefaultPlatform()}>
      <TooltipProvider>
        <ModelPickerMediaContext.Provider value={media}>
          <ModelPickerList options={options} current={sol} query={value} onQueryChange={onQueryChange} onSelect={() => {}} autoFocusSearch={false} />
        </ModelPickerMediaContext.Provider>
      </TooltipProvider>
    </PlatformProvider>));
  };
  cleanups.push(async () => { await act(async () => root.unmount()); host.remove(); });
  await render(query);
  return { host, render, onQueryChange };
}

type CloudCatalogProps = Pick<Parameters<typeof ModelSelect>[0], "cloudCatalogState" | "cloudCatalogMessage" | "onRetryCloudCatalog" | "fallbackOptions" | "sessionId">;

async function mountCloudCatalog(props: CloudCatalogProps, initiallyOpen = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onChange = mock(() => {});
  function CloudCatalog(catalog: CloudCatalogProps) {
    const [open, setOpen] = useState(initiallyOpen);
    return <ModelSelect {...catalog} cloudCatalog open={open} onOpenChange={setOpen} value={sol} onChange={onChange} />;
  }
  const render = async (catalog: CloudCatalogProps) => {
    await act(async () => root.render(<PlatformProvider value={createDefaultPlatform()}>
      <TooltipProvider><CloudCatalog {...catalog} /></TooltipProvider>
    </PlatformProvider>));
  };
  cleanups.push(async () => { await act(async () => root.unmount()); host.remove(); });
  await render(props);
  const trigger = host.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]');
  if (!trigger) throw new Error("Model trigger is missing");
  return { trigger, onChange, render };
}

const cloudPicker = () => document.querySelector('[data-testid="composer-model-picker"]');
const catalogNotice = (state: string) => cloudPicker()?.querySelector(`[data-testid="model-catalog-${state}"]`);

test.each(["loading", undefined] as const)("cloud catalog %s keeps the disabled trigger and skeleton with no options", async (cloudCatalogState) => {
  const { trigger } = await mountCloudCatalog({ cloudCatalogState }, true);
  expect(trigger.disabled).toBe(true);
  expect(trigger.textContent).toBe("Select model");
  expect(catalogNotice("loading")?.getAttribute("role")).toBe("status");
  expect(catalogNotice("error")).toBeNull();
  expect(catalogNotice("empty")).toBeNull();
});

test("ready cloud catalog allows choosing a model", async () => {
  const { trigger, onChange } = await mountCloudCatalog({ cloudCatalogState: "ready", fallbackOptions: [sol, claude] });
  expect(trigger.disabled).toBe(false);
  expect(trigger.textContent).toBe(sol.title);
  await act(async () => trigger.click());
  expect(catalogNotice("loading")).toBeNull();
  const row = cloudPicker()?.querySelector<HTMLElement>(`[data-testid="model-option-${claude.providerID}-${claude.modelID}"]`);
  expect(row).toBeDefined();
  await act(async () => row?.click());
  expect(onChange).toHaveBeenCalledWith({ providerID: claude.providerID, modelID: claude.modelID });
});

test("the hosted phone picker uses local marks and lets touch generate a single native click", async () => {
  const original = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  const gateway = window.__OPENWORK_GATEWAY__;
  cleanups.push(async () => {
    if (original) Object.defineProperty(window.navigator, "userAgent", original);
    else Reflect.deleteProperty(window.navigator, "userAgent");
    if (gateway) window.__OPENWORK_GATEWAY__ = gateway;
    else Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
  });
  window.__OPENWORK_GATEWAY__ = { version: 1 };
  Object.defineProperty(window.navigator, "userAgent", { value: "iPhone", configurable: true });
  const paid = model("openwork", "deepseek/deepseek-v4-flash", "OpenWork: DeepSeek V4 Flash", "openwork");
  const { onChange } = await mountCloudCatalog({ cloudCatalogState: "ready", fallbackOptions: [paid] }, true);
  const row = cloudPicker()?.querySelector<HTMLElement>("[data-model-key]");
  if (!row) throw new Error("Missing paid model");
  expect(row.querySelector("img[src^=https]")).toBeNull();
  const down = new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true, cancelable: true });
  await act(async () => { row.dispatchEvent(down); });
  expect(down.defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => row.click());
  expect(onChange).toHaveBeenCalledTimes(1);
});

test("Use another model opens just the matching Cloud chat picker and waits for an explicit selection", async () => {
  const { openAlternativeModelPicker } = await import("../src/app/lib/inference-access");
  const { onChange } = await mountCloudCatalog({ sessionId: "chat", cloudCatalogState: "ready", fallbackOptions: [sol, claude] });
  await act(async () => openAlternativeModelPicker("other"));
  expect(cloudPicker()).toBeNull();
  await act(async () => openAlternativeModelPicker("chat"));
  expect(cloudPicker()).not.toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test("cloud catalog error shows recovery and retries", async () => {
  const onRetryCloudCatalog = mock(() => {});
  const { trigger, render } = await mountCloudCatalog({ cloudCatalogState: "error", onRetryCloudCatalog });
  expect(trigger.disabled).toBe(false);
  expect(trigger.textContent).toBe("Models unavailable");
  expect(trigger.getAttribute("aria-label")).toBe("Models unavailable");
  await act(async () => trigger.click());
  expect(catalogNotice("error")?.getAttribute("role")).toBe("alert");
  expect(catalogNotice("error")?.textContent).toContain("Couldn’t load models. Try again.");
  expect(catalogNotice("loading")).toBeNull();
  await render({ cloudCatalogState: "error", cloudCatalogMessage: "Models are temporarily unavailable.", onRetryCloudCatalog });
  const notice = catalogNotice("error");
  expect(notice?.textContent).toContain("Models are temporarily unavailable.");
  const retry = notice?.querySelector<HTMLButtonElement>("button");
  expect(retry?.textContent).toBe("Retry");
  await act(async () => retry?.click());
  expect(onRetryCloudCatalog).toHaveBeenCalledTimes(1);
});

test("empty cloud catalog explains model access and optionally checks again", async () => {
  const onRetryCloudCatalog = mock(() => {});
  const { trigger, render } = await mountCloudCatalog({ cloudCatalogState: "empty" });
  expect(trigger.disabled).toBe(false);
  expect(trigger.textContent).toBe("No models available");
  expect(trigger.getAttribute("aria-label")).toBe("No models available");
  await act(async () => trigger.click());
  expect(catalogNotice("empty")?.getAttribute("role")).toBe("status");
  expect(catalogNotice("empty")?.textContent).toContain("No models are available to you for Cloud chats. Ask an admin for model access.");
  expect(catalogNotice("empty")?.querySelector("button")).toBeNull();
  expect(catalogNotice("loading")).toBeNull();
  await render({ cloudCatalogState: "empty", cloudCatalogMessage: "Your admin manages model access.", onRetryCloudCatalog });
  const notice = catalogNotice("empty");
  expect(notice?.textContent).toContain("Your admin manages model access.");
  const checkAgain = notice?.querySelector<HTMLButtonElement>("button");
  expect(checkAgain?.textContent).toBe("Check again");
  await act(async () => checkAgain?.click());
  expect(onRetryCloudCatalog).toHaveBeenCalledTimes(1);
});

test("only supported Gateway models show accessible media hints while the flag is on", async () => {
  const astra = model("ipr_media", "gwm_astra", "Astra", "Gateway");
  const audio = model("ipr_media", "gwm_audio", "Audio reader", "Gateway");
  const video = model("ipr_vertex", "gwm_video", "Video reader", "Gateway Vertex");
  const text = model("ipr_media", "gwm_text", "Text reader", "Gateway");
  const sameAliasElsewhere = model("openai", astra.modelID, "Astra", "Local OpenAI");
  const gatewayModel = (id: string, upstreamModelId: string, input: string[]) => ({
    id, upstreamModelId, config: { id, modalities: { input, output: ["text", "audio", "video"] } },
    name: id, modelGroupId: "group", modelGroupName: "Group", credentialSetId: "set", credentialSetName: "Set",
  });
  const needsSignIn = model("ipr_signin", "gwm_signin", "Sign-in model", "Gateway pending");
  const catalog = (enabled: boolean) => resolvePickerMediaCapabilities(enabled, [
    { id: astra.providerID, providerNpm: "@ai-sdk/openai", credentialStatus: "ready", models: [
      gatewayModel(astra.modelID, "gpt-6.3-astra", ["text", "audio"]),
      gatewayModel(audio.modelID, "gpt-9-future", ["audio/wav"]),
      gatewayModel(text.modelID, "text-reader", ["text"]),
    ] },
    { id: video.providerID, providerNpm: "@ai-sdk/google", credentialStatus: "ready", models: [gatewayModel(video.modelID, "gemini-2.5-pro", ["video"])] },
    { id: needsSignIn.providerID, providerNpm: "@ai-sdk/openai", credentialStatus: "member_auth_required", models: [gatewayModel(needsSignIn.modelID, "gpt-6.3-astra", ["audio"])] },
  ]);
  const { host, render } = await mount("", [astra, audio, video, text, sameAliasElsewhere, needsSignIn], catalog(true));
  const row = (option: ModelOption) => host.querySelector(`[data-testid="model-option-${option.providerID}-${option.modelID}"]`);
  expect(row(astra)?.getAttribute("aria-label")).toBe("Astra, Gateway, OpenWork Gateway");
  expect(row(astra)?.getAttribute("aria-description")).toBe("Accepts audio and video");
  expect(row(astra)?.querySelectorAll("[data-model-input-capabilities] svg")).toHaveLength(2);
  expect(row(audio)?.getAttribute("aria-description")).toBe("Accepts audio");
  expect(row(video)?.getAttribute("aria-description")).toBe("Accepts video");
  expect(row(text)?.hasAttribute("aria-description")).toBe(false);
  expect(row(sameAliasElsewhere)?.hasAttribute("aria-description")).toBe(false);
  expect(row(needsSignIn)?.hasAttribute("aria-description")).toBe(false);
  expect(host.textContent).not.toContain("Accepts audio and video");
  const trigger = row(astra)?.querySelector<HTMLElement>("[data-model-input-capabilities]");
  expect(trigger?.tabIndex).toBe(-1);
  expect(trigger?.classList.contains("opacity-0")).toBe(true);
  expect(trigger?.classList.contains("group-hover/model:opacity-70")).toBe(true);
  expect(trigger?.classList.contains("group-focus-visible/model:opacity-70")).toBe(true);
  await act(async () => { trigger?.dispatchEvent(new MouseEvent("mouseenter")); });
  expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Accepts audio and video");
  await render("", catalog(false));
  expect(host.querySelectorAll("[data-model-input-capabilities], [aria-description]")).toHaveLength(0);
});

test("scoped search shows only models matching both provider terms", async () => {
  const { host } = await mount("ow anthropic");
  expect(host.querySelectorAll("[data-model-key]")).toHaveLength(1);
  expect(host.textContent).toContain("Claude Opus 5.5");
  expect(host.textContent).not.toContain("302.AI");
  expect(host.textContent).not.toContain("Sol 6.1");
});

test("an empty scoped match stays empty after a successful search", async () => {
  const { host, render, onQueryChange } = await mount("ow anthropic");
  await render("sol 6.1 ow anthropic");
  expect(host.querySelectorAll("[data-model-key]")).toHaveLength(0);
  expect(host.textContent).toContain("No models match “sol 6.1 ow anthropic”");
  expect(host.textContent).not.toContain("Showing other providers");
  expect(host.textContent).not.toContain("isn't connected");
  const recovery = [...host.querySelectorAll("button")].find((button) => button.textContent === "Show all OpenWork Anthropic models");
  expect(recovery).toBeDefined();
  await act(async () => recovery?.click());
  expect(onQueryChange).toHaveBeenCalledWith("ow anthropic");
  await render("ow anthropic");
  expect(host.querySelectorAll("[data-model-key]")).toHaveLength(1);
});

test("a provider-only miss never substitutes the unfiltered catalog", async () => {
  const { host } = await mount("ow anthropic", [sol, unrelated]);
  expect(host.querySelectorAll("[data-model-key]")).toHaveLength(0);
  expect(host.textContent).toContain("No models match “ow anthropic”");
  expect(host.textContent).not.toContain("302.AI");
});

test("each provider is reachable without searching through an aggregator's models", async () => {
  const many = Array.from({ length: 200 }, (_, index) => model("302ai", `model-${index}`, `Aggregator model ${index}`, "302.AI"));
  const { host, onQueryChange } = await mount("", [...many, claude, sol]);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Filter models by provider"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  const provider = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.includes("OpenWork Anthropic"));
  expect(provider).toBeDefined();
  await act(async () => provider?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
  await act(async () => provider?.click());
  expect(onQueryChange).toHaveBeenCalledWith("");
  expect(host.querySelectorAll("[data-model-key]")).toHaveLength(1);
  expect(host.textContent).toContain("Claude Opus 5.5");
  expect(host.textContent).not.toContain("Aggregator model");
  await act(async () => trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  const all = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "All providers");
  await act(async () => all?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
  await act(async () => all?.click());
  expect(host.querySelectorAll("[data-model-key]")).toHaveLength(202);
});

test("a device key and the organization's copy of one provider are told apart", async () => {
  const { host } = await mount("", [model("openai", "gpt-5", "GPT-5", "OpenAI"), model("ipr_c", "gwm_c", "GPT-5", "OpenAI"), sol]);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Filter models by provider"]');
  await act(async () => trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  const labels = [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"] span.truncate')].map((label) => label.textContent);
  expect(labels).toEqual(["OpenAI · Local", "OpenAI · OpenWork Gateway", "OpenWork Models"]);
  const rows = [...host.querySelectorAll<HTMLElement>("[data-model-key]")].map((row) => row.getAttribute("aria-label") ?? "");
  expect(rows.filter((row) => row.startsWith("GPT-5, OpenAI · Local"))).toHaveLength(1);
  expect(rows.filter((row) => row.startsWith("GPT-5, OpenAI · OpenWork Gateway"))).toHaveLength(1);
});

test("the command palette's Models mode uses the same scoped search and provider navigation", async () => {
  spyOn(features, "useDesktopFeature").mockReturnValue(true);
  spyOn(desktopConfig, "useCheckDesktopRestriction").mockReturnValue(() => ({ allowed: true }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => { await act(async () => root.unmount()); host.remove(); });
  await act(async () => root.render(<PlatformProvider value={createDefaultPlatform()}><CommandPalette open developerMode={false}
    onClose={() => {}} onOpenSession={() => {}} onCreateNewSession={() => {}} onOpenSettings={() => {}} onOpenExtensions={() => {}}
    sessions={[]} modelOptions={[claude, sol, unrelated]} selectedModel={sol} onSelectModel={() => {}} /></PlatformProvider>));
  const models = document.querySelector<HTMLElement>('[data-command-palette-item="models"]');
  expect(models).not.toBeNull();
  await act(async () => models?.click());
  expect(document.querySelector('[data-testid="palette-model-picker"] [aria-label="Filter models by provider"]')).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search all models"]');
  if (!input) throw new Error("Model search input is missing");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const type = async (query: string) => {
    await act(async () => {
      setValue?.call(input, query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await type("ow anthropic");
  expect(document.querySelectorAll('[data-testid="palette-model-picker"] [data-model-key]')).toHaveLength(1);
  await type("sol 6.1 ow anthropic");
  expect(document.querySelectorAll('[data-testid="palette-model-picker"] [data-model-key]')).toHaveLength(0);
  expect(document.body.textContent).toContain("Show all OpenWork Anthropic models");
});
