import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { editingMenuTemplate } from "./context-menu.mjs";
import { nativeRole, nativeText, setNativeLanguage } from "./native-language.mjs";

const SOURCES = ["app-menu", "browser-panel", "computer-terminal-host", "context-menu", "linux-desktop-integration", "main", "phone-passkey-sheet", "remote-debug-port"];

describe("native language", () => {
  afterEach(() => setNativeLanguage("en"));

  it("keeps Electron's own role labels in English", () => {
    assert.deepEqual(nativeRole("copy"), { role: "copy" });
    assert.equal(nativeText("Open {host}?", { host: "example.com" }), "Open example.com?");
  });

  it("labels menus and dialogs in Latin American Spanish", () => {
    setNativeLanguage("es-419");
    assert.deepEqual(nativeRole("quit", { name: "OpenWork" }), { role: "quit", label: "Salir de OpenWork" });
    assert.equal(nativeText("Open {host}?", { host: "example.com" }), "¿Abrir example.com?");
    const labels = editingMenuTemplate({}, { isEditable: true }).flatMap((item) => item.label ?? []);
    assert.deepEqual(labels, ["Deshacer", "Rehacer", "Cortar", "Copiar", "Pegar", "Seleccionar todo"]);
  });

  it("falls back to English for a language without native text", () => {
    setNativeLanguage("fr");
    assert.equal(nativeText("Close Tab"), "Close Tab");
    setNativeLanguage(undefined);
    assert.equal(nativeText("Close Tab"), "Close Tab");
  });

  it("translates every native text the shell uses, keeping its placeholders", () => {
    const used = SOURCES.flatMap((name) => {
      const source = readFileSync(new URL(`./${name}.mjs`, import.meta.url), "utf8");
      return [...source.matchAll(/nativeText\(("(?:[^"\\]|\\.)*")/g)].map((match) => JSON.parse(match[1]));
    });
    assert.ok(used.length > 80);
    const placeholders = (text) => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort();
    const spanish = readFileSync(new URL("./native-language.mjs", import.meta.url), "utf8");
    setNativeLanguage("es-419");
    for (const text of new Set(used)) {
      assert.ok(spanish.includes(`${JSON.stringify(text)}: `), `Missing Spanish text: ${text}`);
      assert.deepEqual([...new Set(placeholders(nativeText(text)))], [...new Set(placeholders(text))], text);
    }
  });
});
