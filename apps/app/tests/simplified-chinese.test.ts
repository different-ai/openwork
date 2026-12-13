import { expect, test } from "bun:test";
import { t } from "../src/i18n";
import en from "../src/i18n/locales/en";
import zh from "../src/i18n/locales/zh";

test("Simplified Chinese covers the English catalog and keeps interpolation parameters", () => {
  const params = (text: string) => text.match(/\{\w+\}/g)?.sort() ?? [];
  const translations: Record<string, string> = zh;
  for (const [key, source] of Object.entries(en)) {
    const translated = translations[key];
    expect(translated?.trim(), key).toBeTruthy();
    expect(params(translated ?? ""), key).toEqual(params(source));
  }
});

test.each([0, 1, 2])("Chinese count labels do not fall back to English for %i", (count) => {
  const params = { count, lng: "zh" } as const;
  expect(t("den.status_loaded_orgs", params)).toBe(`已连接 ${count} 个组织。`);
  expect(t("extensions.plugin_count", params)).toBe(`${count} 个插件`);
  expect(t("model_picker.model_count", params)).toBe(`${count} 个模型`);
  expect(t("status.providers_connected", params)).toBe(`已连接 ${count} 个提供商`);
});
