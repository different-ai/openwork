import { composerSources, librarySections, type ModuleTarget, type ModuleView } from "@openwork/types/modules";
import { node, resolveExclusive, type PublicNode } from "@openwork/ui/modules";
import type { ComposerPolicy } from "./composer-policy";

export type RegistryChoice = {
  target: string;
  candidates: string[];
  selected: string;
  conflict: boolean;
  preview: boolean;
};

type Options = {
  previews?: ReadonlyMap<string, number>;
  registryChoices?: RegistryChoice[];
  reviewedSpeech?: boolean;
};

const attribution = (source: ModuleView) => "registry/" + source.id;

function owner(target: string, modules: ModuleView[], { previews, registryChoices }: Options, enabled = true) {
  if (!modules.length) return;
  const offers = modules.map(module => ({ module, owner: attribution(module), generation: previews?.get(module.id) }));
  const newest = offers.reduce((latest, offer) => Math.max(latest, offer.generation ?? 0), 0);
  const { chosen, conflict } = resolveExclusive(newest ? offers.filter(offer => offer.generation === newest) : offers);
  if (!enabled && chosen) return;
  registryChoices?.push({
    target, candidates: offers.map(item => item.owner).sort(),
    selected: chosen?.owner ?? "openwork", conflict, preview: !!newest,
  });
  return chosen?.module;
}

function rewriteAction(module: ModuleView) {
  const id = module.surfaces?.composer?.rewrite;
  if (!id) return;
  return module.actions.find(action => action.id === id && action.kind === "local" && action.input === "text" && !action.result);
}

export function composerDeclarations(modules: ModuleView[], options: Options = {}, policy?: ComposerPolicy) {
  const replace = modules.filter(module => module.permissions.includes("composer.replace"));
  const view = owner("composer.render", replace.filter(module => module.surfaces?.composer?.view), options, !policy || policy.surface === "view");
  const styled = modules.filter(module => module.permissions.includes("composer.style"));
  const controls = policy?.surface === "view" ? [] : styled;
  const fallbackOptions = view ? { previews: options.previews } : options;
  const owners = {
    view,
    placeholder: owner("composer.placeholder", controls.filter(module => module.surfaces?.composer?.placeholder), fallbackOptions, !policy?.nativePrompt),
    tone: owner("composer.tone", styled.filter(module => module.surfaces?.composer?.tone), options, !policy?.nativeTone),
    send: owner("composer.button.send.showLabel", controls.filter(module => module.modifications?.["composer.button.send"]), fallbackOptions, policy?.placements),
    plus: owner("composer.button.plus.action", replace.filter(module => module.modifications?.["composer.button.plus"]), fallbackOptions, policy?.attachments),
    voice: owner("composer.button.voice.style", controls.filter(module => module.modifications?.["composer.button.voice"]), fallbackOptions),
    rewrite: policy?.surface === "view" ? undefined
      : owner("composer.rewrite", modules.filter(module => module.permissions.includes("composer.rewrite") && rewriteAction(module)), fallbackOptions),
  };
  return {
    owners,
    placeholder: owners.placeholder?.surfaces?.composer?.placeholder,
    tone: owners.tone?.surfaces?.composer?.tone,
    view: owners.view?.surfaces?.composer?.view,
    showSendLabel: owners.send?.modifications?.["composer.button.send"]?.showLabel,
    plus: owners.plus?.modifications?.["composer.button.plus"],
    voice: owners.voice?.modifications?.["composer.button.voice"] ?? composerSources()["composer.button.voice"].source,
    rewrite: owners.rewrite && rewriteAction(owners.rewrite),
  };
}

export function speechProvider(modules: ModuleView[], options: Options = {}) {
  return owner("composer.button.voice.provider", modules.filter(module => module.speech && module.permissions.includes("speech.local")), options);
}

export function artifactDeclarations(modules: ModuleView[], options: Options = {}) {
  const artifactModules = modules.filter(module => module.permissions.includes("artifacts.style"));
  const gallery = owner("artifacts.presentation", artifactModules.filter(module => module.surfaces?.artifacts), options);
  const search = owner("artifacts.search.placeholder", artifactModules.filter(module => module.modifications?.["artifacts.search"]), options);
  return {
    artifactModules, gallery, search, presentation: gallery?.surfaces?.artifacts,
    searchHint: search?.modifications?.["artifacts.search"]?.placeholder,
  };
}

export function placementsFor(target: ModuleTarget, modules: ModuleView[], options: Options = {}) {
  const placements = modules.flatMap(module => (module.placements ?? []).flatMap((item, index) => {
    if (item.target !== target) return [];
    const action = module.actions.find(entry => entry.id === item.action);
    return action ? [{ module, action, index, position: item.position }] : [];
  }));
  const permission = target === "artifacts.search" ? "artifacts.style" : "composer.replace";
  const candidates = placements.filter(item => item.position === "replace" && item.module.permissions.includes(permission));
  const replacement = owner(target + ".replacement", candidates.map(item => item.module), options);
  return placements.map(item => ({ ...item, visible: item.position !== "replace" || item.module === replacement }));
}

export const placementId = (module: ModuleView, index: number) => attribution(module) + "/placement/" + index;
export const sectionId = (module: ModuleView, index: number) => attribution(module) + "/library/" + index;
export function actionId(module: ModuleView, action: string, slot: string) {
  const parent = slot.startsWith("registry/") ? slot : attribution(module) + "/" + slot;
  return parent + "/button/" + action;
}

function property(target: PublicNode, prop: string, value: string, owner?: ModuleView) {
  if (owner && target.props[prop] !== undefined) target.displaced[prop] = target.props[prop];
  target.props[prop] = value;
  target.owners[prop] = owner ? attribution(owner) : "openwork";
}

export function withRegistry(root: PublicNode, modules: ModuleView[], layout: "grid" | "list" | null, policy?: ComposerPolicy, options: Options = {}) {
  const tree = structuredClone(root);
  const composer = tree.children.find(child => child.id === "composer");
  const mic = composer?.children.find(child => child.id === "composer.button.voice");
  if (!composer || !mic) throw new Error("The public composer target is missing.");
  const { owners, view, placeholder, tone, showSendLabel, plus, voice } = composerDeclarations(policy && !policy.registry ? [] : modules, options, policy);
  const toolbar = policy?.placements ?? !view;
  const nativeVoice = composerSources()["composer.button.voice"].source;
  const attachment = node("composer.button.plus", "openwork", 0, !view && plus !== "hidden" && (policy?.attachments ?? true), { action: "menu" });
  if (!view && plus) property(attachment, "action", plus, owners.plus);
  const send = node("composer.button.send", "openwork", 2, policy?.send ?? true, { action: "composer.send", showLabel: "false" });
  if (toolbar && showSendLabel !== undefined) property(send, "showLabel", String(showSendLabel), owners.send);
  if (!options.reviewedSpeech) {
    const provider = speechProvider(modules, options);
    if (provider) property(mic, "provider", provider.name, provider);
  }
  mic.order = 1;
  mic.visible = policy?.voice ?? true;
  for (const prop of ["appearance", "when"] as const) {
    property(mic, prop, nativeVoice[prop]);
    const active = view ? owners.view : owners.voice;
    if (active) property(mic, prop, (view?.voice ?? voice)[prop], active);
  }
  if (owners.view && view) {
    composer.owner = attribution(owners.view);
    property(composer, "render", "Composer");
    property(composer, "render", "ComposerView", owners.view);
    property(composer, "layout", view.layout, owners.view);
  }
  if (view) property(composer, "placeholder", view.placeholder, owners.view);
  else if (placeholder) property(composer, "placeholder", placeholder, owners.placeholder);
  if (tone) property(composer, "tone", tone, owners.tone);
  composer.children = [attachment, mic, send, ...composer.children.filter(child => child !== mic)];

  const { artifactModules, gallery, search, presentation, searchHint } = artifactDeclarations(modules, options);
  const field = node("artifacts.search", "openwork", 0, true, { placeholder: "Search artifacts" });
  if (searchHint) property(field, "placeholder", searchHint, search);
  const artifacts = node("artifacts", "openwork", 3, true, { layout: "list", sort: "title" }, [field]);
  const additions = tree.children.filter(child => child !== composer && child.id !== "sidebar" && child.id !== "content");
  tree.children = tree.children.filter(child => !additions.includes(child));
  if (layout && artifactModules.length) property(artifacts, "layout", layout);
  else if (presentation) property(artifacts, "layout", presentation.layout, gallery);
  if (presentation?.sort) property(artifacts, "sort", presentation.sort, gallery);
  const library = node("library", "openwork", 4, true, {});
  tree.children.push(artifacts, library);
  function place(target: PublicNode, id: ModuleTarget, active: boolean) {
    const allowed = active && target.visible;
    for (const { module, index, action, position, visible } of placementsFor(id, modules, allowed ? options : { previews: options.previews })) {
      const shown = allowed && visible;
      target.children.push(node(placementId(module, index), attribution(module), target.children.length, shown, {
        label: action.title, action: action.id, position,
      }));
      if (shown && position === "replace") target.visible = false;
    }
  }
  place(mic, "composer.button.voice", policy?.voicePlacements ?? toolbar);
  place(send, "composer.button.send", toolbar);
  place(field, "artifacts.search", true);
  for (const module of modules) {
    const owner = attribution(module);
    function addButton(parent: PublicNode, id: string, key: string, position: string, visible = true) {
      const action = module.actions.find(item => item.id === key);
      if (!action) return;
      parent.children.push(node(id, owner, parent.children.length, visible, { label: action.title, action: key, position }));
    }
    for (const id of module.surfaces?.composer?.buttons ?? []) addButton(composer, actionId(module, id, "composer"), id, "toolbar", !view && (policy?.registry ?? true));
    const rewrite = module.surfaces?.composer?.rewrite;
    if (rewrite) {
      addButton(composer, actionId(module, rewrite, "rewrite"), rewrite, "selection", !view && owners.rewrite === module);
    }
    for (const action of module.actions) {
      if (action.kind === "layout" && !module.placements?.some(item => item.action === action.id)) {
        addButton(artifacts, actionId(module, action.id, "artifacts"), action.id, "toolbar");
      }
    }
    for (const [index, section] of librarySections(module.surfaces?.library).entries()) {
      const child = node(sectionId(module, index), owner, library.children.length, true, { label: section.title });
      for (const [i, view] of (section.views ?? []).entries()) {
        child.children.push(node(child.id + "/view/" + i, owner, child.children.length, true, { label: view.label, binding: view.binding }));
      }
      for (const id of section.buttons) addButton(child, actionId(module, id, child.id), id, "section");
      library.children.push(child);
    }
  }
  for (const addition of additions) {
    const host = addition.id === "artifacts" ? artifacts : addition.id === "library" ? library : null;
    if (!host) tree.children.push(addition);
    else host.children.push(...addition.children);
  }
  return tree;
}
