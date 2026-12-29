import { expect, test } from "bun:test";
import { moduleSet, moduleView, type ModuleView } from "@openwork/types/modules";
import { compose, defaultsFor, propose } from "@openwork/ui/modules";
import { inspectionBranch } from "../src/react-app/kernel/modules/inspection";
import { artifactDeclarations, composerDeclarations, speechProvider, withRegistry, type RegistryChoice } from "../src/react-app/kernel/modules/manifest-ui";

function installed(...manifests: unknown[]) {
  return moduleSet.parse(manifests).map(manifest => moduleView.parse({ ...manifest, hosting: "client" }));
}

function writer(id: string) {
  return {
    id, name: id, version: "1", reason: "Customize the draft",
    permissions: ["composer.style", "composer.replace", "composer.rewrite", "artifacts.style", "speech.local"],
    actions: [{ id: "edit", kind: "local", input: "text", title: "Edit with " + id, code: "return input.text.toUpperCase()" }],
    surfaces: {
      composer: { placeholder: "Write for " + id, tone: "accent", rewrite: "edit" },
      artifacts: { layout: "grid", sort: "recent" },
    },
    modifications: {
      "composer.button.plus": "hidden", "composer.button.send": { showLabel: id === "alpha" },
      "composer.button.voice": { action: "dictation.toggle", appearance: "label", when: "empty" },
      "artifacts.search": { placeholder: "Search " + id },
    },
    speech: { contract: "audio.transcribe@1", binding: id },
  };
}

const [alpha, beta] = installed(writer("alpha"), writer("beta"));
const app = { id: "office", name: "Office", version: "1", sources: [] };
const state = { app, workspaceId: "desk", recording: false };
function inspect(modules: ModuleView[], previews?: Map<string, number>, layout: "grid" | "list" | null = null) {
  const { report } = compose(app, state);
  const registryChoices: RegistryChoice[] = [];
  const tree = withRegistry(report.tree, modules, layout, undefined, { previews, registryChoices });
  return { ...report, tree, registryChoices, preview: null };
}

test("no offers leave OpenWork intact and an eligible owner keeps each independent field", () => {
  expect(inspect([]).registryChoices).toEqual([]);
  expect(composerDeclarations([]).voice).toMatchObject({ appearance: "icon", when: "always" });
  const modules = [moduleView.parse({ ...alpha, permissions: [] }), beta];
  expect(composerDeclarations(modules)).toMatchObject({
    placeholder: "Write for beta", tone: "accent", plus: "hidden", showSendLabel: false,
    voice: { appearance: "label", when: "empty" }, rewrite: { title: "Edit with beta" },
  });
  expect(artifactDeclarations(modules).searchHint).toBe("Search beta");
  expect(speechProvider(modules)).toBe(beta);
  expect(inspect(modules).registryChoices.every(choice => choice.selected === "registry/beta")).toBe(true);
});

for (const modules of [[alpha, beta], [beta, alpha]]) {
  test("competing placeholders keep the native prompt with " + modules[0].id + " first", () => {
    expect(composerDeclarations(modules).placeholder).toBeUndefined();
    const { tone, plus, voice, showSendLabel, rewrite } = composerDeclarations(modules);
    expect({ tone, plus, voice, showSendLabel, rewrite }).toEqual({
      tone: undefined, plus: undefined, voice: { action: "dictation.toggle", appearance: "icon", when: "always" },
      showSendLabel: undefined, rewrite: undefined,
    });
    expect(artifactDeclarations(modules).presentation).toBeUndefined();
    expect(artifactDeclarations(modules).searchHint).toBeUndefined();
    expect(speechProvider(modules)).toBeUndefined();
    const report = inspect(modules);
    expect(report.registryChoices.map(choice => choice.target).sort()).toEqual([
      "artifacts.presentation", "artifacts.search.placeholder", "composer.button.plus.action", "composer.button.send.showLabel",
      "composer.button.voice.provider", "composer.button.voice.style", "composer.placeholder", "composer.rewrite", "composer.tone",
    ]);
    for (const choice of report.registryChoices) expect(choice).toMatchObject({
      selected: "openwork", candidates: ["registry/alpha", "registry/beta"], conflict: true, preview: false,
    });
    expect(inspectionBranch(report, "artifacts.search").registryChoices?.map(item => item.target)).toEqual(["artifacts.search.placeholder"]);
    expect(report.tree.children[3].props).toEqual({ layout: "list", sort: "title" });
    expect(inspect(modules, undefined, "grid").tree.children[3].props.layout).toBe("grid");
    expect(JSON.stringify(report)).not.toContain("input.text");
  });

  test("the last approved preview wins per target with " + modules[0].id + " first", () => {
    const previews = new Map([["alpha", 1], ["beta", 3]]);
    expect(composerDeclarations(modules, { previews }).placeholder).toBe("Write for beta");
    expect(artifactDeclarations(modules, { previews }).searchHint).toBe("Search beta");
    expect(speechProvider(modules, { previews })).toBe(beta);
    const report = inspect(modules, previews);
    for (const choice of report.registryChoices) expect(choice).toMatchObject({ selected: "registry/beta", conflict: false, preview: true });
    expect(report.tree.children[2].owners.placeholder).toBe("registry/beta");
    previews.delete("beta");
    expect(composerDeclarations(modules, { previews }).placeholder).toBe("Write for alpha");
    previews.clear();
    expect(composerDeclarations(modules, { previews }).placeholder).toBeUndefined();
  });
}

test("a full composer view reports its own prompt and voice without dormant control choices", () => {
  const [form] = installed({
    id: "form", name: "Form", version: "1", reason: "Customize the draft",
    permissions: ["composer.replace"], actions: [],
    surfaces: { composer: { view: {
      editor: "composer.draft", layout: "row", placeholder: "From Form", submit: "composer.send",
      voice: { action: "dictation.toggle", appearance: "icon", when: "always" },
    } } },
  });
  for (const styles of [[alpha], [alpha, beta]]) {
    const modules = [form, ...styles];
    for (const previews of [undefined, new Map([["alpha", 1]])]) {
      const branch = inspectionBranch(inspect(modules, previews), "composer");
      const composer = branch.tree.children.find(item => item.id === "composer");
      expect(composer?.props.placeholder).toBe("From Form");
      expect(composer?.owners.placeholder).toBe("registry/form");
      const mic = composer?.children.find(item => item.id === "composer.button.voice");
      expect(mic?.owners).toMatchObject({ appearance: "registry/form", when: "registry/form" });
      expect(branch.registryChoices?.map(item => item.target).sort()).toEqual([
        "composer.button.voice.provider", "composer.render", "composer.tone",
      ]);
      expect(branch.registryChoices?.find(item => item.target === "composer.render")?.selected).toBe("registry/form");
      expect(composerDeclarations(modules, { previews }).placeholder).toBe(
        styles.length === 1 || previews ? "Write for alpha" : undefined,
      );
    }
  }
});

test("two full composer views fall back together without suppressing independent controls", () => {
  const views = installed(...["row", "stack"].map(layout => ({
    ...writer(layout), modifications: {}, surfaces: { composer: { view: {
      editor: "composer.draft", layout, placeholder: layout, submit: "composer.send",
      voice: { action: "dictation.toggle", appearance: "icon", when: "always" },
    } } },
  })));
  for (const modules of [views, [...views].reverse()]) {
    const { view, placeholder } = composerDeclarations([...modules, alpha]);
    expect(view).toBeUndefined();
    expect(placeholder).toBe("Write for alpha");
    const report = inspect(modules);
    expect(report.tree.children[2].owner).toBe("openwork");
    expect(report.registryChoices.find(c => c.target === "composer.render")).toMatchObject({ conflict: true });
    const fallback = inspect([...modules, alpha]);
    expect(fallback.tree.children[2].owners.placeholder).toBe("registry/alpha");
    expect(fallback.registryChoices.find(c => c.target === "composer.placeholder")?.selected).toBe("registry/alpha");
    const preview = inspect([...modules, alpha], new Map([["stack", 1]]));
    expect(preview.tree.children[2].props.layout).toBe("stack");
    expect(preview.tree.children[2].owners.placeholder).toBe("registry/stack");
    expect(preview.registryChoices.some(c => c.target === "composer.placeholder")).toBe(false);
  }
});

test("typed decisions keep a missing owner native until the user restores automatic selection", () => {
  const sources = ["alpha", "beta"].map(id => ({
    ...app, id, digest: id, entry: "ui.tsx", files: [], permissions: [], features: {},
    exports: { settings: { providers: { heading: { label: id } } } },
  }));
  const target = "settings.providers.heading.label";
  for (const ordered of [sources, [...sources].reverse()]) {
    const config = { ...app, sources: ordered };
    const initial = compose(config, state);
    const pin = propose(initial.report, defaultsFor(config), { target, owner: "beta/main" });
    expect(compose(config, state, pin).parts.get("settings.providers.heading")?.props.label).toBe("beta");
    const remaining = { ...app, sources: [sources[0]] };
    const missing = compose(remaining, state, pin);
    expect(missing.report.choices[0].selected).toBe("openwork");
    const native = propose(missing.report, pin, { target, owner: "openwork" });
    expect(compose(config, state, native).report.choices[0]).toMatchObject({ selected: "openwork", conflict: false });
    const automatic = propose(missing.report, native, { target, owner: null });
    expect(compose(remaining, state, automatic).report.choices[0].selected).toBe("alpha/main");
  }
});
