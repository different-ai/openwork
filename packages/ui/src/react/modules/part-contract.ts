import type { ComponentType, ReactNode } from "react"
import type { Icon, ViewState } from "./contract"
import type { Parts } from "./parts.generated"

export type EditableField<T extends boolean | string> = T
export type PartPath = keyof Parts
export type PartProps<P extends PartPath> = Readonly<Parts[P]>
export type PartCondition = (state: Readonly<ViewState>) => boolean
export type Insertion<V> = {
  id: string
  order?: number
  when?: PartCondition
  render: ComponentType<Readonly<Omit<V, "slots">>>
}
export type PartAction = (host: Readonly<{ invoke(): void }>) => void
type Modifiable = {
  label: string
  title: string
  placeholder: string
  compact: boolean
}
type Editable<V> = { [K in keyof Modifiable & keyof V]?: Modifiable[K] }
  & ("Icon" extends keyof V ? { icon?: Icon } : {})
  & ("invoke" extends keyof V ? { action?: PartAction } : {})

type Ownership<V> = (V extends { slots: object } ? {} : { visible?: boolean }) & {
  render?: ComponentType<Readonly<V> & { native: ReactNode }>
  wrap?: ComponentType<Readonly<V> & { children: ReactNode }>
}

export type PartChange<V, Preserve extends boolean = false> = Editable<V> & {
  when?: PartCondition
  order?: number
  before?: readonly (Insertion<V> | false | null | undefined)[]
  after?: readonly (Insertion<V> | false | null | undefined)[]
} & (Preserve extends true ? {} : Ownership<V>)
