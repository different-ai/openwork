import { spec } from "@openwork/testkit";
import { expect } from "vitest";

const test = spec.world(async (seed) => {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const den = await seed.den({ org: { name: "Test workspace", admin: { name: "Test owner" } } });
  const saved = await seed.api(den.admin, "/v1/org", {
    method: "PATCH", body: JSON.stringify({ brandAccentColor: "mint" }),
  });
  if (!saved.response.ok) throw new Error(`Could not seed the accent preset: HTTP ${saved.response.status}`);
  const web = await seed.web({ den, signedInAs: den.admin, startPath: "/dashboard/brand-appearance", headless: true });
  return { web };
}, { needs: { placement: "local" }, resources: { surfaces: ["web"], services: ["den"] }, timeout: 300_000 });

const picker = '[data-testid="brand-identity-fields"] select';

test("an owner can see every supported accent and reopen a saved Mint preset", async ({ user, probe, step, evidence }) => {
  await step("after: the color picker offers Lime, Mint, and Yellow", async () => {
    await user.see({ role: "combobox", label: /Accent color/ }, { timeoutMs: 60_000 });
    const labels = (await probe.dom(`${picker} option`)).elements.map(option => option.text);
    const expected = ["Default (OpenWork)", "Lime", "Mint", "Yellow"];
    expect(labels).toEqual(expect.arrayContaining(expected));
    expect(labels).toHaveLength(23);
    evidence.recordAssertionEvidence("The default and all 22 presets are available", `${labels.length - 1} presets, including Lime, Mint, and Yellow`, labels.length === 23);
  });

  await step("the saved Mint preset is selected when the page reopens", async () => {
    await user.reload();
    await user.see({ role: "combobox", label: /Accent color/ }, { timeoutMs: 60_000 });
    const selected = (await probe.dom(`${picker} option:checked`)).elements[0]?.text;
    expect(selected).toBe("Mint");
    evidence.recordAssertionEvidence("The picker shows the saved preset", selected ?? "No preset selected", selected === "Mint");
    await user.screenshot();
  });
});
