import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { buildZip, utf8Bytes } from "@openwork/workbook";
import { decode } from "fast-png";
import { z } from "zod";
import { renderSlides } from "../src/opencode-plugins/presentation-render-v2.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { serve } from "../src/serve-node.js";
import { setupSandboxTools, type HostNativeTool } from "../src/opencode-plugins/openwork-sandbox-v2.js";
import { reviewHostResult } from "../src/opencode-plugins/presentation-review-v2.js";
import type { ServerConfig } from "../src/types.js";

const result = { content: [{ type: "text", text: "wrote file" }], output: { exit: 0 } };
const on = async () => true;

function deck() {
  const parts = {
    "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="s1" Type="rel/slide" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": '<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="571500"/></a:xfrm><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="UnavailableFixtureFont"/></a:rPr><a:t>Review</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:spPr><a:xfrm><a:off x="-1905000" y="952500"/><a:ext cx="1905000" cy="571500"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Outside</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  };
  return buildZip(Object.entries(parts).map(([name, xml]) => ({ name, data: utf8Bytes(xml) })));
}

test("V2 host shell returns real findings for an unprinted deck before delivery, only when enabled", async t => {
  const directory = await mkdtemp(join(tmpdir(), "deck-review-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "A deck.PPTX");
  const bytes = await deck();
  let enabled = false;
  let shell!: HostNativeTool;
  const registration = { async dispose() {} };
  const stop = await setupSandboxTools({
    options: {}, location: { directory }, session: { async hook() { return registration; } },
    tool: { async reload() {}, async transform(edit) {
      edit({ list: () => [{ id: "shell", name: "shell", description: "Run", input: {}, async execute() {
        await writeFile(path, bytes);
        return result;
      } }], remove() {}, add(tool) { shell = tool; } });
      return registration;
    } },
  }, { status: async () => "off", officeVisualReviewEnabled: async () => enabled, async execute() { throw new Error("not a sandbox call"); } });
  t.after(stop);
  const run = (command = 'node create.js "A deck.PPTX"') => shell.execute({ command }, { sessionID: "s", signal: AbortSignal.timeout(5000) });
  assert.equal(await run(), result);
  enabled = true;
  assert.equal(await run("node unrelated.js"), result);
  const part = z.object({ text: z.string() });
  const reviewed = z.object({ output: z.unknown(), content: z.tuple([part, part, z.object({ type: z.literal("file"), uri: z.string() })]) }).parse(await run());
  assert.deepEqual(reviewed.output, result.output);
  assert.equal(reviewed.content[0].text, result.content[0].text);
  const text = reviewed.content[1].text;
  assert.match(text, /A deck.PPTX/);
  assert.match(text, /Slide 1 \(off-slide\)/);
  assert.match(text, /preserve.*Inspect every attached.*Correct.*recheck/);
  assert.match(text, /Offline slide previews: 1/);
  assert.match(text, /Visual review incomplete: Missing fonts: .*unavailablefixturefont/i);
  const image = reviewed.content[2];
  assert.match(image.uri, /^data:image\/png;base64,/);
  const { width, height, data } = decode(Buffer.from(image.uri.split(",")[1], "base64"));
  assert.deepEqual([width, height], [960, 540]);
  const row = data.slice((90 * width + 80) * 4, (90 * width + 180) * 4);
  assert.deepEqual([...row.slice(0, 4)], [255, 0, 0, 255]);
  assert.ok(row.some((v, i) => i % 4 === 1 && v > 190 && row[i + 1] > 190), "white text inside red shape");
  assert.deepEqual(await readFile(path), Buffer.from(bytes));
});

test("two distinct slides render in manifest order, unsupported media stays offline", async () => {
  const parts = {
    "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId id="257" r:id="b"/><p:sldId id="256" r:id="a"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="a" Type="rel/slide" Target="slides/slide1.xml"/><Relationship Id="b" Type="rel/slide" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide1.xml": '<p:sld><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld></p:sld>',
    "ppt/slides/slide2.xml": '<p:sld><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:pic><p:blipFill><a:blip r:link="x"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>',
    "ppt/slides/_rels/slide2.xml.rels": '<Relationships><Relationship Id="x" Type="rel/image" Target="https://example.invalid/missing.png" TargetMode="External"/></Relationships>',
  };
  const bytes = await buildZip(Object.entries(parts).map(([name, xml]) => ({ name, data: utf8Bytes(xml) })));
  const files: { type: "file"; mime: string; uri: string }[] = [];
  assert.match(await renderSlides(bytes, { files, remaining: 100_000, deadline: performance.now() + 5000 }), /Visual review incomplete/);
  assert.deepEqual(files.map(file => [...decode(Buffer.from(file.uri.split(",")[1], "base64")).data.slice(0, 3)]), [[0, 255, 0], [255, 0, 0]]);
});

test("long decks attach bounded contact sheets in slide order and report uncovered slides", async () => {
  const colors = ["FF0000", "00FF00", "0000FF", "FFFF00"];
  const slides = Array.from({ length: 13 }, (_, i) => ({
    id: i + 1,
    xml: `<p:sld><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${colors[i % colors.length]}"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld></p:sld>`,
  }));
  const parts = [
    { name: "ppt/presentation.xml", data: utf8Bytes(`<p:presentation><p:sldIdLst>${slides.map(({ id }) => `<p:sldId id="${255 + id}" r:id="s${id}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`) },
    { name: "ppt/_rels/presentation.xml.rels", data: utf8Bytes(`<Relationships>${slides.map(({ id }) => `<Relationship Id="s${id}" Type="rel/slide" Target="slides/slide${id}.xml"/>`).join("")}</Relationships>`) },
    ...slides.map(({ id, xml }) => ({ name: `ppt/slides/slide${id}.xml`, data: utf8Bytes(xml) })),
  ];
  const bytes = await buildZip(parts);
  const files: { type: "file"; mime: string; uri: string }[] = [];
  const budget = { files, remaining: 100_000, deadline: performance.now() + 5000 };
  const summary = await renderSlides(bytes, budget);
  assert.match(summary, /Offline slide previews: 13.*4 contact sheets?/);
  assert.doesNotMatch(summary, /Visual review incomplete/);
  assert.equal(files.length, 4);
  const { width, height, data } = decode(Buffer.from(files[0].uri.split(",")[1], "base64"));
  assert.deepEqual([width, height], [968, 548]);
  const pixels = [[0, 0], [488, 0], [0, 278], [488, 278]].map(([x, y]) => {
    const offset = (y * width + x) * 4;
    return Buffer.from(data.subarray(offset, offset + 3)).toString("hex").toUpperCase();
  });
  assert.deepEqual(pixels, colors);
  const limited = { files: Array(11).fill(files[0]) as typeof files, remaining: 100_000, deadline: performance.now() + 5000 };
  const partial = await renderSlides(bytes, limited);
  assert.equal(limited.files.length, 12);
  assert.match(partial, /Offline slide previews: 4, starting at image 12/);
  assert.match(partial, /Visual review incomplete for slides 5–13: image limit reached/);
});

test("a bad deck, exhausted byte budget, and expired deadline have distinct incomplete warnings", async () => {
  const images = { files: [], remaining: 100_000, deadline: performance.now() + 5000 };
  assert.match(await renderSlides(new Uint8Array(), images), /Visual review incomplete: the offline renderer could not open the deck/);
  const bytes = await deck();
  assert.match(await renderSlides(bytes, { ...images, remaining: 1 }), /Visual review incomplete for slide 1: image byte budget insufficient/);
  assert.match(await renderSlides(bytes, { ...images, deadline: 0 }), /Visual review incomplete: rendering time budget reached/);
  assert.deepEqual(images.files, []);
});

test("workspace containment, unchanged files, failed lookup, explicit nested paths and invalid decks", async t => {
  const parent = await mkdtemp(join(tmpdir(), "deck-paths-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const directory = join(parent, "workspace");
  await mkdir(join(directory, "deep"), { recursive: true });
  await writeFile(join(parent, "outside.pptx"), "external");
  await symlink(parent, join(directory, "escape"), "junction");
  const path = "deep/deck.pptx";
  await writeFile(join(directory, path), "invalid");
  for (const candidate of ["../outside.pptx", "escape/outside.pptx"]) {
    assert.equal(await reviewHostResult("write", { path: candidate }, result, directory, 0, on), result);
  }
  assert.equal(await reviewHostResult("edit", { path }, result, directory, Date.now() + 10_000, on), result);
  assert.equal(await reviewHostResult("write", { path }, result, directory, 0, async () => { throw new Error(); }), result);
  for (const { tool, input } of [{ tool: "shell", input: { command: `create '${path}'` } }, { tool: "write", input: { path } }, { tool: "edit", input: { filePath: path } }]) {
    const reviewed = z.object({ content: z.array(z.object({ text: z.string() })) }).parse(await reviewHostResult(tool, input, result, directory, 0, on));
    assert.match(reviewed.content[1].text, /automatic review failed/);
  }
});

test("shell review recognizes escaped spaces and standalone printed paths without scanning siblings", async t => {
  const directory = await mkdtemp(join(tmpdir(), "deck-shell-paths-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workdir = "nested folder";
  await mkdir(join(directory, workdir));
  await writeFile(join(directory, workdir, "Quarterly plan.PPTX"), "invalid");
  await writeFile(join(directory, workdir, "Unmentioned.pptx"), "invalid");
  for (const [command, text] of [
    ["create Quarterly\\ plan.PPTX", "wrote file"],
    ["create", "writing…\nQuarterly plan.PPTX\nfinished"],
    ["create", join(directory, workdir, "Quarterly plan.PPTX")],
  ]) {
    const original = { content: [{ type: "text", text }] };
    const reviewed = z.object({ content: z.array(z.object({ text: z.string() })) }).parse(
      await reviewHostResult("shell", { command, workdir }, original, directory, 0, on),
    );
    assert.match(reviewed.content[1].text, /Quarterly plan.PPTX.*automatic review failed/);
    assert.doesNotMatch(reviewed.content[1].text, /Unmentioned/);
  }
});

test("deck limit only warns when candidate paths remain unchecked", async t => {
  const directory = await mkdtemp(join(tmpdir(), "deck-limit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = ["one.pptx", "two.pptx", "three.pptx", "four.pptx"];
  await Promise.all(paths.map(path => writeFile(join(directory, path), "invalid")));
  const summary = async (count: number) => {
    const command = `create ${paths.slice(0, count).join(" ")}`;
    const reviewed = z.object({ content: z.array(z.object({ text: z.string() })) }).parse(
      await reviewHostResult("shell", { command }, result, directory, 0, on),
    );
    return reviewed.content[1].text;
  };
  assert.doesNotMatch(await summary(3), /Deck review limit reached/);
  assert.match(await summary(4), /Deck review limit reached; additional candidate paths were not checked/);
});

test("Den member flag uses the active token and organization; missing and signed-out are off", async t => {
  const directory = await mkdtemp(join(tmpdir(), "deck-policy-"));
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname !== "/v1/org") return Response.json({});
    const selected = request.headers.get("authorization") === "Bearer selected" && request.headers.get("x-openwork-org-id") === "org_fixture";
    return Response.json({ features: selected ? { officeVisualReview: true } : {} });
  } });
  t.after(async () => { await den.stop(); await rm(directory, { recursive: true, force: true }); });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(directory, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [directory], readOnly: false,
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const policy = managedDesktopPolicy(config);
  assert.equal(await policy.officeVisualReviewEnabled(), false);
  const session = { baseUrl: `http://127.0.0.1:${den.port}`, orgId: "org_fixture" };
  await policy.setSession({ ...session, token: "selected" });
  assert.equal(await policy.officeVisualReviewEnabled(), true);
  await policy.setSession({ ...session, token: "other" });
  assert.equal(await policy.officeVisualReviewEnabled(), false);
  await policy.current();
});
