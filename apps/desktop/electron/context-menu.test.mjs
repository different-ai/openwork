import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { contentMenuTemplate } from "./context-menu.mjs";

describe("contentMenuTemplate clipboard writes", () => {
  it("handles async Promise rejections from clipboard.writeText without throwing", async () => {
    const written = [];
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
      const clipboard = {
        writeText: async (value) => {
          written.push(value);
          throw new Error("clipboard busy");
        },
      };
      const items = contentMenuTemplate(
        { copyImageAt: () => {} },
        {
          isEditable: false,
          selectionText: "",
          mediaType: "image",
          hasImageContents: false,
          srcURL: "https://example.com/image.png",
          linkURL: "https://example.com/page",
        },
        clipboard,
      );
      const copyImageAddress = items.find((item) => item.label === "Copy Image Address");
      const copyLinkAddress = items.find((item) => item.label === "Copy Link Address");
      assert.ok(copyImageAddress);
      assert.ok(copyLinkAddress);

      copyImageAddress.click();
      copyLinkAddress.click();
      await new Promise((resolve) => setImmediate(resolve));

      assert.deepEqual(written, [
        "https://example.com/image.png",
        "https://example.com/page",
      ]);
      assert.equal(warnings.length, 2);
    } finally {
      console.warn = originalWarn;
    }
  });
});

await import("./native-language.test.mjs");
