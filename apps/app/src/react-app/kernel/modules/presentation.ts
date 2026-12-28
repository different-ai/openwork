import type { PublicNode } from "@openwork/ui/modules";

export function inspectPresentation(root: PublicNode) {
  const elements = new Map<string, HTMLElement>();
  for (const element of document.querySelectorAll<HTMLElement>("[data-public-ui]")) {
    const id = element.dataset.publicUi;
    if (id && (!elements.has(id) || element.getClientRects().length > 0)) elements.set(id, element);
  }
  function project(node: PublicNode): PublicNode & { mounted: boolean; disabled?: boolean; label?: string } {
    const element = elements.get(node.id);
    const children = node.children.map(project);
    const label = element?.getAttribute("aria-label");
    const button = element?.tagName === "BUTTON";
    return {
      ...node, children, mounted: node.id === "app" || !!element || children.some(child => child.mounted),
      ...(button && { disabled: element.matches(":disabled,[aria-disabled=true]") }),
      ...(label && button && { label }),
    };
  }
  return project(root);
}
