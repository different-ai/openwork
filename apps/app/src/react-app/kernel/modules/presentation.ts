import { defaultToolResults, type PartHost, type PublicNode } from "@openwork/ui/modules";
import type { ComposerPolicy } from "./composer-policy";

export type PresentedNode = Omit<PublicNode, "children"> & {
  children: PresentedNode[];
  configured: boolean; mounted: boolean; instances: number; disabled?: boolean; label?: string;
  visibility: "visible" | "hidden" | "unknown"; failures?: number;
  nativeInstances?: number; effective?: "native" | "mixed" | "fallback" | "deferred";
  observations?: ReturnType<PartHost["samples"]>; effectiveOwner?: string;
  truncated?: boolean;
};

function present(element: Element) {
  if (element.closest("[hidden],[inert],[aria-hidden=true]")) return false;
  return element.getClientRects().length > 0 &&
    (typeof element.checkVisibility !== "function" || element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
}

export function inspectPresentation(root: PublicNode, host?: PartHost, policy?: ComposerPolicy) {
  const elements = new Map<string, HTMLElement[]>();
  for (const element of document.querySelectorAll<HTMLElement>("[data-public-ui]")) {
    const id = element.dataset.publicUi;
    if (id) elements.set(id, [...(elements.get(id) ?? []), element]);
  }
  const markers: { element: Element; sample: { documentOrder?: number } }[] = [];
  function project(node: PublicNode): PresentedNode {
    const all = elements.get(node.id) ?? [];
    const element = all.find(present) ?? all[0];
    const children = node.children.map(project);
    const button = element?.tagName === "BUTTON";
    const label = button && node.id.startsWith("composer.button.") && element.getAttribute("aria-label")?.slice(0, 256);
    const instances = Math.max(host?.count(node.id) ?? 0, all.length, node.id === "app" ? 1 : 0);
    const nativeInstances = host?.inactive(node.id) ?? 0;
    const observations = host?.samples(node.id, 32, (element, sample) => {
      if (element.isConnected && element.ownerDocument === document) markers.push({ element, sample });
      return (node.visible || !sample.active) && present(element);
    }) ?? [];
    const deferred = host?.deferred(node.id);
    const failures = (host?.errors(node.id) ?? 0) + (host?.errors(node.id + "/" + node.owner + "/render") ?? 0)
      + (host?.errors(node.id + "/" + node.owners.icon + "/icon") ?? 0);
    const replaced = node.children.some(child => child.visible && child.props.position === "replace");
    const mounted = instances > 0 || (!replaced && children.some(child => child.mounted));
    const hidden = !node.visible && !nativeInstances && !deferred;
    const measured = observations.length === instances && instances > 0 && observations.every(item => item.visibility === "hidden");
    const visible = !hidden && ((element && present(element)) || observations.some(item => item.visibility === "visible"));
    const visibility = visible ? "visible" : element || measured || !mounted || hidden ? "hidden" : "unknown";
    const props = node.id === "tools.group" && node.owners.results === "openwork"
      ? { ...node.props, results: defaultToolResults } : node.props;
    return {
      ...node, props, children, configured: node.visible, instances, mounted, visibility,
      visible: visibility === "visible",
      ...(observations.length > 0 && { observations, truncated: observations.length < instances }),
      ...(observations.length === 1 && observations[0].disabled !== undefined && { disabled: observations[0].disabled }),
      ...(deferred && { effective: "deferred" as const, effectiveOwner: host?.read(node.id)?.node.owner ?? "openwork" }),
      ...(nativeInstances && { nativeInstances, effective: nativeInstances === instances ? "native" as const : "mixed" as const }),
      ...(node.id === "composer.button.voice" && policy?.nativeVoice && { effective: "native" as const, effectiveOwner: "openwork" }),
      ...(failures && { failures, effective: "fallback" as const }),
      ...(button && { disabled: element.matches(":disabled,[aria-disabled=true]") }),
      ...(label && { label }),
    };
  }
  const result = project(root);
  markers.sort((left, right) => {
    const position = left.element.compareDocumentPosition(right.element);
    if (position & Node.DOCUMENT_POSITION_DISCONNECTED) return 0;
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });
  markers.forEach(({ sample }, index) => { sample.documentOrder = index; });
  return result;
}
