import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { contentMenuTemplate } from "./context-menu.mjs";
import { setMenuLanguage } from "./menu-language.mjs";

it("uses the app language for native actions and restores system role labels when leaving Chinese", () => {
  const menu = () => contentMenuTemplate({}, { selectionText: "text", linkURL: "https://example.com" }, {});
  try {
    setMenuLanguage("zh");
    assert.deepEqual(menu().map(item => item.label), ["复制", "复制链接地址"]);
    assert.equal(menu()[0].role, "copy");
  } finally {
    setMenuLanguage("en");
  }
  assert.deepEqual(menu().map(item => item.label), [undefined, "Copy Link Address"]);
});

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
