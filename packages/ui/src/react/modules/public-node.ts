export type PublicNode = {
  id: string
  owner: string
  order: number
  visible: boolean
  props: Record<string, string>
  owners: Record<string, string>
  displaced: Record<string, string>
  children: PublicNode[]
}
export type Choice = {
  target: string
  candidates: { owner: string; value: string; visible: boolean }[]
  selected: string
  conflict: boolean
}
export function node(id: string, owner: string, index: number, visible: boolean, props: Record<string, string>, children: PublicNode[] = []): PublicNode {
  return { id, owner, order: index, visible, props, owners: Object.fromEntries(Object.keys(props).map(key => [key, owner])), displaced: {}, children }
}

export type ItemDecision = {
  id: string
  owner: string
  target: string
  label: string
  enabled: boolean
}
