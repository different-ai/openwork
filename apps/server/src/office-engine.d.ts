import type { FontSource } from "@p10node/office-engine/core";

declare module "@p10node/office-engine/core" {
  export class BufferSource {
    constructor(data: Uint8Array);
  }
  export class FontBook {
    constructor(sources: readonly FontSource[], options: { fetch(src: string): Promise<Uint8Array> });
    readonly missing: Set<string>;
  }
}
