import { describe, expect, test } from "bun:test";
import { createFrameCache, frameKey } from "./frame-cache";
import { addressFor, translateKey } from "./screencast";

describe("@openwork/remote-desktop", () => {
  test("addressFor resolves URLs, bare hosts, localhost, and search queries safely", () => {
    expect(addressFor("https://openworklabs.com/docs")).toBe("https://openworklabs.com/docs");
    expect(addressFor("example.com/pricing")).toBe("https://example.com/pricing");
    expect(addressFor("localhost:3000/app")).toBe("http://localhost:3000/app");
    expect(addressFor("sales playbook")).toBe("https://www.google.com/search?q=sales%20playbook");
    expect(addressFor("javascript:alert(1)")).toBe("https://www.google.com/search?q=javascript%3Aalert(1)");
    expect(addressFor("   ")).toBeNull();
  });

  test("translateKey converts Mac command/option navigation shortcuts for Linux Chromium", () => {
    const cmdC = translateKey({ key: "c", code: "KeyC", keyCode: 67, altKey: false, ctrlKey: false, metaKey: true, shiftKey: false }, true);
    expect(cmdC.modifiers).toBe(2);
    expect(cmdC.text).toBe("");

    const cmdLeft = translateKey({ key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, altKey: false, ctrlKey: false, metaKey: true, shiftKey: false }, true);
    expect(cmdLeft.key).toBe("Home");
    expect(cmdLeft.modifiers).toBe(0);

    const optBack = translateKey({ key: "Backspace", code: "Backspace", keyCode: 8, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }, true);
    expect(optBack.modifiers).toBe(2);
  });

  test("createFrameCache retains valid JPEG frames and denies views when forgotten", () => {
    const store = new Map<string, string>();
    const cache = createFrameCache(() => ({
      get length() { return store.size; },
      key: (index) => [...store.keys()][index] ?? null,
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, value); },
      removeItem: (key) => { store.delete(key); },
    }));
    const key = frameKey("org_1", "mem_1", "agent:pga_1", "browser", "turn_1");
    const img = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    cache.keepFrame(key, img, 1_000);
    expect(cache.lastFrame(key, 2_000)).toBe(img);
    cache.forgetViewFrames(key);
    expect(cache.viewFramesDenied(key)).toBe(true);
    expect(cache.lastFrame(key, 2_000)).toBeNull();
    cache.allowViewFrames(key);
    cache.keepFrame(key, img, 3_000);
    expect(cache.lastFrame(key, 4_000)).toBe(img);
  });

  test("the live view's last frame stays available to show while a chat reconnects later the same day", () => {
    const cache = createFrameCache(() => undefined);
    const live = frameKey("org_1", "mem_1", "agent:pga_1", "browser");
    const img = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    cache.keepFrame(live, img, 0);
    expect(cache.lastFrame(live, 30 * 60_000)).toBe(img);
    expect(cache.lastFrame(live, 24 * 60 * 60_000)).toBeNull();
  });
});
