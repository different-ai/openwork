import assert from "node:assert/strict";
import { test } from "node:test";
import { buildZip, MAX_COMPRESSED_BYTES, OfficeSizeLimitError, reviewPresentation, utf8Bytes } from "../src/index.ts";

const layout = '<Relationship Id="layout" Type="rel/slideLayout" Target="../slideLayouts/layout.xml"/>';
const image = '<Relationship Id="photo" Type="rel/image" Target="../media/photo.svg"/>';
const picture = '<p:pic><p:blipFill><a:blip r:embed="photo"/></p:blipFill></p:pic>';

function box(x: number, text?: string, wrap = "square") {
  return `<p:sp><p:spPr><a:xfrm><a:off x="${x * 9525}" y="952500"/><a:ext cx="1905000" cy="571500"/></a:xfrm>
    <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:spPr>
    ${text ? `<p:txBody><a:bodyPr wrap="${wrap}"/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></p:txBody>` : ""}</p:sp>`;
}

function deck(slides: Array<{ body: string; rels?: string }>) {
  const parts: Record<string, string> = {
    "ppt/presentation.xml": `<p:presentation><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i}"/>`).join("")}</p:sldIdLst><p:sldSz cx="9525000" cy="5715000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${slides.map((_, i) => `<Relationship Id="s${i}" Type="rel/slide" Target="slides/slide${slides.length - i}.xml"/>`).join("")}</Relationships>`,
    "ppt/slideLayouts/layout.xml": "<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>",
    "ppt/media/photo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
    "ppt/slides/slide99.xml": `<p:sld><p:cSld><p:spTree>${box(-500, "Orphan")}</p:spTree></p:cSld></p:sld>`,
  };
  slides.forEach(({ body, rels = layout }, i) => {
    const file = `slide${slides.length - i}.xml`;
    parts[`ppt/slides/${file}`] = `<p:sld><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
    parts[`ppt/slides/_rels/${file}.rels`] = `<Relationships>${rels}</Relationships>`;
  });
  return buildZip(Object.entries(parts).map(([name, xml]) => ({ name, data: utf8Bytes(xml) })));
}

test("valid slides ignore overlapping decoration, touching boxes, orphan parts and linked images", async () => {
  const bytes = await deck([
    { body: box(0) + box(0, "One") + box(200, "Two") + picture, rels: layout + image },
    { body: '<p:pic><p:blipFill><a:blip r:link="external"/></p:blipFill></p:pic>' },
  ]);
  assert.deepEqual(await reviewPresentation(bytes), { slideCount: 2, issues: [] });
});

test("reviews every manifest slide in order, without modifying the input", async () => {
  const bytes = await deck([
    { body: box(0, "One") + box(60, "Two") },
    { body: box(200, "Wrapped words ".repeat(20)) },
    { body: box(810, "Outside") },
    { body: picture, rels: layout + image.replace("photo.svg", "missing.svg") },
    { body: picture, rels: layout.replace("layout.xml", "missing.xml") },
    { body: box(-15, "Long unwrapped line of text", "none"), rels: "" },
  ]);
  const original = bytes.slice();
  const result = await reviewPresentation(bytes);
  assert.equal(result.slideCount, 6);
  assert.deepEqual(result.issues.map(({ slide, kind }) => [slide, kind]), [
    [1, "overlap"], [2, "overflow"], [3, "off-slide"], [4, "missing-image"],
    [5, "broken-layout"], [5, "missing-image"], [6, "broken-layout"], [6, "off-slide"], [6, "overflow"],
  ]);
  assert.deepEqual(await reviewPresentation(bytes), result);
  assert.deepEqual(bytes, original);
});

test("rejects an empty manifest even when orphan slide parts exist", async () => {
  await assert.rejects(reviewPresentation(await deck([])), /contains no slides/);
});

test("reports an incomplete overlap review and still checks the next slide", async () => {
  const tinyBox = box(0, "A").replace('cy="571500"', 'cy="9525"')
    .replace('sz="1800"', 'sz="100"').replace('<a:bodyPr ', '<a:bodyPr tIns="0" bIns="0" ');
  const column = Array.from({ length: 320 }, (_, i) => tinyBox.replace('y="952500"', `y="${i * 9525}"`)).join("");
  const bytes = await deck([{ body: column }, { body: box(0, "A") + box(0, "B") }]);
  const result = await reviewPresentation(bytes);
  assert.deepEqual(result.issues.map(({ slide, kind }) => [slide, kind]), [[1, "review-limit"], [2, "overlap"]]);
});

test("rejects oversized packages before parsing", async () => {
  await assert.rejects(reviewPresentation(new Uint8Array(MAX_COMPRESSED_BYTES + 1)), OfficeSizeLimitError);
});
