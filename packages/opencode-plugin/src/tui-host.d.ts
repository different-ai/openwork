declare module "@opentui/core" {
  export class RGBA {
    static fromInts(r: number, g: number, b: number, a?: number): RGBA
  }

  export interface OptimizedBuffer {
    setCell(x: number, y: number, char: string, fg: RGBA, bg: RGBA, attributes?: number): void
  }

  export interface MouseEvent {
    readonly x: number
    readonly y: number
    readonly scroll?: { readonly direction: "up" | "down" | "left" | "right"; readonly delta: number }
    stopPropagation(): void
  }

  export interface KeyEvent {
    readonly name: string
    readonly ctrl: boolean
    readonly meta: boolean
    readonly shift: boolean
    readonly option: boolean
    readonly sequence: string
    preventDefault(): void
    stopPropagation(): void
  }

  export interface BoxOptions {
    readonly flexGrow?: number
    readonly width?: number | "100%"
    readonly height?: number | "100%"
    readonly live?: boolean
    readonly focusable?: boolean
    readonly backgroundColor?: RGBA
    readonly renderAfter?: (buffer: OptimizedBuffer, deltaTime: number) => void
    readonly onMouseDown?: (event: MouseEvent) => void
    readonly onMouseUp?: (event: MouseEvent) => void
    readonly onMouseMove?: (event: MouseEvent) => void
    readonly onMouseDrag?: (event: MouseEvent) => void
    readonly onMouseDragEnd?: (event: MouseEvent) => void
    readonly onMouseScroll?: (event: MouseEvent) => void
    readonly onMouseOut?: (event: MouseEvent) => void
    readonly onKeyDown?: (event: KeyEvent) => void
  }

  export class BoxRenderable {
    constructor(context: unknown, options: BoxOptions)
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly focused: boolean
    readonly isDestroyed: boolean
    live: boolean
    backgroundColor: RGBA
    focus(): void
    requestRender(): void
  }
}

declare module "solid-js" {
  export function createSignal<Value>(value: Value): [() => Value, (value: Value) => void]
  export function createEffect(run: () => void): void
  export function onCleanup(run: () => void): void
}
