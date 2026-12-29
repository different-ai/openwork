import type { Choice, ItemDecision, PublicNode } from "@openwork/ui/modules";
import type { RegistryChoice } from "./manifest-ui";

type Change = { target: string; before: string | null; after: string | null };
type DecisionTree = { tree: PublicNode; items: ItemDecision[]; choices: Choice[]; registryChoices?: RegistryChoice[]; preview: Change[] | null };

export function inspectionBranch(input: DecisionTree, requested?: string): DecisionTree {
  if (!requested || requested === "app") return input;
  const path = requested === "composer.microphone" ? "composer.button.voice" : requested;
  const ids = new Set<string>();
  const properties = new Set<string>();
  function include(node: PublicNode) {
    ids.add(node.id);
    for (const field of Object.keys(node.props)) properties.add(node.id + "." + field);
    node.children.forEach(include);
  }
  function select(node: PublicNode): PublicNode | null {
    if (node.id === path) {
      include(node);
      return node;
    }
    const children = node.children.flatMap(child => select(child) ?? []);
    return children.length ? { ...node, children } : null;
  }
  const tree = select(input.tree);
  if (!tree) throw new Error("No such public UI path in the current app.");
  const targets = ({ target }: { target: string }) => ids.has(target) || properties.has(target);
  return {
    tree,
    choices: input.choices.filter(targets),
    registryChoices: input.registryChoices?.filter(({ target }) => ids.has(target.slice(0, target.lastIndexOf(".")))),
    items: input.items.filter(item => ids.has(item.id)),
    preview: input.preview?.filter(targets) ?? null,
  };
}
