import { afterEach, expect, test } from "bun:test";
import { compressImageFile } from "../src/react-app/domains/session/sync/image-compression";

const source = new File([new Uint8Array(1_600_000)], "scan.png", { type: "image/png" });
const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
const originalCanvas = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");

afterEach(() => {
  for (const [name, original] of [["createImageBitmap", originalBitmap], ["OffscreenCanvas", originalCanvas]] as const) {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test("an unsupported image decoder leaves the original attachment available", async () => {
  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: async () => {
    throw new DOMException("Unsupported image", "InvalidStateError");
  } });
  expect(await compressImageFile(source)).toBe(source);
});

test("an encoder failure closes the bitmap and keeps the original file", async () => {
  let closed = 0;
  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: async () => ({
    width: 5000, height: 1, close() { closed++; },
  }) });
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: class {
    getContext() { return { drawImage() {} }; }
    async convertToBlob() { throw new DOMException("Encoder unavailable", "EncodingError"); }
  } });
  expect(await compressImageFile(source)).toBe(source);
  expect(closed).toBe(1);
});

test("a thin image still uses a nonempty canvas and the smaller encoded result", async () => {
  let dimensions: number[] = [];
  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: async () => ({
    width: 1, height: 5000, close() {},
  }) });
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: class {
    constructor(w: number, h: number) { dimensions = [w, h]; }
    getContext() { return { drawImage() {} }; }
    async convertToBlob() { return new Blob(["encoded"], { type: "image/jpeg" }); }
  } });
  const result = await compressImageFile(source);
  expect(dimensions).toEqual([1, 2048]);
  expect(result.name).toBe("scan.jpg");
  expect(await result.text()).toBe("encoded");
});
