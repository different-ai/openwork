import { composerSources, librarySections, type ModuleView } from "@openwork/types/modules";
import { node, type PublicNode } from "@openwork/ui/modules";
import type { ComposerPolicy } from "./composer-policy";

export function composerDeclarations(modules: ModuleView[]) {
  const styled = modules.filter(module => module.permissions.includes("composer.style"));
  const replace = modules.filter(module => module.permissions.includes("composer.replace"));
  const owners = {
    placeholder: styled.find(module => module.surfaces?.composer?.placeholder),
    tone: styled.find(module => module.surfaces?.composer?.tone),
    send: styled.find(module => module.modifications?.["composer.button.send"]),
    plus: replace.find(module => module.modifications?.["composer.button.plus"]),
    voice: styled.find(module => module.modifications?.["composer.button.voice"]),
    view: replace.find(module => module.surfaces?.composer?.view),
  };
  return {
    owners,
    placeholder: owners.placeholder?.surfaces?.composer?.placeholder,
    tone: owners.tone?.surfaces?.composer?.tone,
    view: owners.view?.surfaces?.composer?.view,
    showSendLabel: owners.send?.modifications?.["composer.button.send"]?.showLabel,
    plus: owners.plus?.modifications?.["composer.button.plus"],
    voice: owners.voice?.modifications?.["composer.button.voice"] ?? composerSources()["composer.button.voice"].source,
  };
}

export function artifactDeclarations(modules: ModuleView[]) {
  const artifactModules = modules.filter(module => module.permissions.includes("artifacts.style"));
  const gallery = artifactModules.find(module => module.surfaces?.artifacts);
  const search = artifactModules.find(module => module.modifications?.["artifacts.search"]);
  return {
    artifactModules, gallery, search, presentation: gallery?.surfaces?.artifacts,
    searchHint: search?.modifications?.["artifacts.search"]?.placeholder,
  };
}

const attribution = (source: ModuleView) => "registry/" + source.id;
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

export function withRegistry(root: PublicNode, modules: ModuleView[], layout: "grid" | "list" | null, policy?: ComposerPolicy) {
  const tree = structuredClone(root);
  const composer = tree.children.find(child => child.id === "composer");
  const mic = composer?.children.find(child => child.id === "composer.button.voice");
  if (!composer || !mic) throw new Error("The public composer target is missing.");
  const { owners, view: configuredView, placeholder, tone, showSendLabel, plus, voice } = composerDeclarations(policy && !policy.registry ? [] : modules);
  const view = !policy || policy.surface === "view" ? configuredView : undefined;
  const toolbar = policy?.placements ?? !view;
  const nativeVoice = composerSources()["composer.button.voice"].source;
  const attachment = node("composer.button.plus", "openwork", 0, !view && plus !== "hidden" && (policy?.attachments ?? true), { action: "menu" });
  if (plus) property(attachment, "action", plus, owners.plus);
  const send = node("composer.button.send", "openwork", 2, policy?.send ?? true, { action: "composer.send", showLabel: "false" });
  if (toolbar && showSendLabel !== undefined) property(send, "showLabel", String(showSendLabel), owners.send);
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
  if (view || placeholder) property(composer, "placeholder", view?.placeholder ?? placeholder ?? "", owners.view ?? owners.placeholder);
  if (tone) property(composer, "tone", tone, owners.tone);
  composer.children = [attachment, mic, send, ...composer.children.filter(child => child !== mic)];

  const { gallery, search, presentation, searchHint } = artifactDeclarations(modules);
  const field = node("artifacts.search", "openwork", 0, true, { placeholder: "Search artifacts" });
  if (searchHint) property(field, "placeholder", searchHint, search);
  const artifacts = node("artifacts", "openwork", 3, true, { layout: "list", sort: "recent" }, [field]);
  const additions = tree.children.filter(child => child !== composer && child.id !== "sidebar" && child.id !== "content");
  tree.children = tree.children.filter(child => !additions.includes(child));
  if (presentation) {
    property(artifacts, "layout", layout ?? presentation.layout, gallery);
    if (presentation.sort) property(artifacts, "sort", presentation.sort, gallery);
  }
  const library = node("library", "openwork", 4, true, {});
  tree.children.push(artifacts, library);
  const targets = new Map([mic, send, field].map(target => [target.id, target]));
  const replaced = new Set<string>();
  let rewriteVisible = false;
  for (const module of modules) {
    const owner = attribution(module);
    function addButton(parent: PublicNode, id: string, key: string, position: string, visible = true) {
      const action = module.actions.find(item => item.id === key);
      if (!action) return;
      parent.children.push(node(id, owner, parent.children.length, visible, { label: action.title, action: key, position }));
    }
    for (const [index, item] of (module.placements ?? []).entries()) {
      const target = targets.get(item.target);
      if (!target) continue;
      const replace = item.position === "replace";
      const allowed = target === field || (target === mic ? policy?.voicePlacements ?? toolbar : toolbar);
      const shown = allowed && (!replace || !replaced.has(item.target)) && (target.visible || replaced.has(item.target));
      addButton(target, placementId(module, index), item.action, item.position, shown);
      if (replace && shown) {
        replaced.add(item.target);
        target.visible = false;
      }
    }
    for (const id of module.surfaces?.composer?.buttons ?? []) addButton(composer, actionId(module, id, "composer"), id, "toolbar", !view && (policy?.registry ?? true));
    const rewrite = module.surfaces?.composer?.rewrite;
    if (rewrite) {
      addButton(composer, actionId(module, rewrite, "rewrite"), rewrite, "selection", !rewriteVisible && !view && (policy?.registry ?? true));
      rewriteVisible = true;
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
