import assert from "node:assert/strict";
import { test } from "node:test";
import { buildZip, extractPptxDeck, MAX_COMPRESSED_BYTES, OfficeSizeLimitError, utf8Bytes } from "../src/index.ts";

function archive(parts: Record<string, string | Uint8Array>) {
  return buildZip(
    Object.entries(parts).map(([name, value]) => ({
      name,
      data: typeof value === "string" ? utf8Bytes(value) : value,
    })),
  );
}

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

test("extracts slide dimensions, order, theme colors, placeholder inheritance, gradients, and notes", async () => {
  const deck = await archive({
    "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldIdLst>
        <p:sldId id="256" r:id="rId2"/>
        <p:sldId id="257" r:id="rId3"/>
      </p:sldIdLst>
      <p:sldSz cx="12192000" cy="6858000"/>
    </p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId2" Target="slides/slide2.xml"/>
      <Relationship Id="rId3" Target="slides/slide1.xml"/>
    </Relationships>`,
    "ppt/theme/theme1.xml": `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <a:themeElements>
        <a:clrScheme name="Test">
          <a:dk1><a:srgbClr val="112233"/></a:dk1>
          <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
          <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
        </a:clrScheme>
        <a:fontScheme name="Test">
          <a:majorFont><a:latin typeface="Inter"/></a:majorFont>
          <a:minorFont><a:latin typeface="IBM Plex Sans"/></a:minorFont>
        </a:fontScheme>
      </a:themeElements>
    </a:theme>`,
    "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree/></p:cSld>
      <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
      <p:txStyles>
        <p:titleStyle><a:lvl1pPr><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle>
      </p:txStyles>
    </p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
    </Relationships>`,
    "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="952500" y="476250"/><a:ext cx="9525000" cy="952500"/></a:xfrm></p:spPr>
        </p:sp>
      </p:spTree></p:cSld>
    </p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
    </Relationships>`,
    "ppt/slides/slide2.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld>
        <p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"/></a:gs><a:gs pos="100000"><a:srgbClr val="0F172A"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></p:bgPr></p:bg>
        <p:spTree>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:spPr/>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Inherited Title</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="3" name="Num"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="10477500" y="6096000"/><a:ext cx="952500" cy="381000"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld type="slidenum"><a:t>99</a:t></a:fld></a:p></p:txBody>
          </p:sp>
        </p:spTree>
      </p:cSld>
    </p:sld>`,
    "ppt/slides/_rels/slide2.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/>
    </Relationships>`,
    "ppt/notesSlides/notesSlide2.xml": `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Talk through Q4 numbers</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld>
    </p:notes>`,
    "ppt/slides/slide1.xml": `<p:sld show="0" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree/></p:cSld>
    </p:sld>`,
  });

  const parsed = await extractPptxDeck(deck);
  assert.equal(parsed.width, 1280);
  assert.equal(parsed.height, 720);
  assert.equal(parsed.slides.length, 2);

  const first = parsed.slides[0];
  assert.equal(first.title, "Inherited Title");
  assert.equal(first.background.kind, "gradient");
  if (first.background.kind === "gradient") {
    assert.equal(first.background.angle, 180);
    assert.equal(first.background.stops[0].color, "#2563eb");
    assert.equal(first.background.stops[1].color, "#0f172a");
  }
  assert.equal(first.elements.length, 2);
  const titleEl = first.elements[0];
  assert.equal(titleEl.kind, "shape");
  if (titleEl.kind === "shape") {
    assert.equal(titleEl.bounds.x, 100);
    assert.equal(titleEl.bounds.y, 50);
    assert.equal(titleEl.bounds.width, 1000);
    assert.equal(titleEl.text?.paragraphs[0].runs[0].bold, true);
    assert.equal(titleEl.text?.paragraphs[0].runs[0].color, "#112233");
    assert.equal(titleEl.text?.paragraphs[0].runs[0].fontFamily, "Inter");
  }
  // Slide number field resolves to actual presentation order (1, not 99)
  const numEl = first.elements[1];
  assert.equal(numEl.kind, "shape");
  if (numEl.kind === "shape") {
    assert.equal(numEl.text?.paragraphs[0].runs[0].text, "1");
  }
  assert.equal(first.notes, "Talk through Q4 numbers");

  const second = parsed.slides[1];
  assert.equal(second.hidden, true);
});

test("extracts images, grouped shapes, tables, charts, and mc:AlternateContent", async () => {
  const deck = await archive({
    "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
      <p:sldSz cx="9144000" cy="5143500"/>
    </p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Target="slides/slide1.xml"/>
    </Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
      <p:cSld><p:spTree>
        <p:pic>
          <p:nvPicPr><p:cNvPr id="2" name="Logo" descr="Company logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="rId1"/><a:srcRect l="10000" t="0" r="10000" b="0"/></p:blipFill>
          <p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/></a:xfrm></p:spPr>
        </p:pic>
        <p:grpSp>
          <p:grpSpPr><a:xfrm><a:off x="952500" y="1905000"/><a:ext cx="3810000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="952500"/></a:xfrm></p:grpSpPr>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="3" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="476250" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="roundRect"/><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Auto white</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:grpSp>
        <mc:AlternateContent>
          <mc:Fallback>
            <p:graphicFrame>
              <p:xfrm><a:off x="952500" y="2857500"/><a:ext cx="3810000" cy="1428750"/></p:xfrm>
              <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
                <a:tbl>
                  <a:tblPr firstRow="1"/>
                  <a:tblGrid><a:gridCol w="1905000"/><a:gridCol w="1905000"/></a:tblGrid>
                  <a:tr h="476250">
                    <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Merged header</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                    <a:tc hMerge="1"><a:txBody><a:p/></a:txBody><a:tcPr/></a:tc>
                  </a:tr>
                </a:tbl>
              </a:graphicData></a:graphic>
            </p:graphicFrame>
          </mc:Fallback>
        </mc:AlternateContent>
        <p:graphicFrame>
          <p:xfrm><a:off x="5715000" y="952500"/><a:ext cx="2857500" cy="2857500"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId2"/></a:graphicData></a:graphic>
        </p:graphicFrame>
      </p:spTree></p:cSld>
    </p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
    </Relationships>`,
    "ppt/media/logo.png": PNG_1X1,
    "ppt/charts/chart1.xml": `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <c:chart>
        <c:title><c:tx><c:rich><a:p><a:r><a:t>Approvals</a:t></a:r></a:p></c:rich></c:tx></c:title>
        <c:plotArea>
          <c:barChart>
            <c:barDir val="col"/>
            <c:ser>
              <c:tx><c:v>Count</c:v></c:tx>
              <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat>
              <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numCache></c:numRef></c:val>
            </c:ser>
          </c:barChart>
        </c:plotArea>
      </c:chart>
    </c:chartSpace>`,
  });

  const parsed = await extractPptxDeck(deck);
  assert.equal(parsed.width, 960);
  assert.equal(parsed.height, 540);
  assert.equal(parsed.media["ppt/media/logo.png"]?.mimeType, "image/png");

  const [img, grouped, tbl, chart] = parsed.slides[0].elements;
  assert.equal(img.kind, "image");
  if (img.kind === "image") {
    assert.equal(img.alt, "Company logo");
    assert.deepEqual(img.crop, { l: 0.1, t: 0, r: 0.1, b: 0 });
  }
  assert.equal(grouped.kind, "shape");
  if (grouped.kind === "shape") {
    // Group scaled X by 2x (chExt=200px -> ext=400px), so child x=50px -> 100 + 100 = 200px, width=100px -> 200px
    assert.equal(grouped.bounds.x, 200);
    assert.equal(grouped.bounds.width, 200);
    // Dark shape fill triggers contrast-safe white fallback text color
    assert.equal(grouped.text?.paragraphs[0].runs[0].color, "#ffffff");
  }
  assert.equal(tbl.kind, "table");
  if (tbl.kind === "table") {
    assert.equal(tbl.rows[0].cells.length, 1);
    assert.equal(tbl.rows[0].cells[0].colSpan, 2);
    assert.equal(tbl.rows[0].cells[0].text?.paragraphs[0].runs[0].text, "Merged header");
  }
  assert.equal(chart.kind, "chart");
  if (chart.kind === "chart") {
    assert.equal(chart.chart.chartType, "col");
    assert.equal(chart.chart.title, "Approvals");
    assert.deepEqual(chart.chart.categories, ["Q1", "Q2"]);
    assert.deepEqual(chart.chart.series[0].values, [10, 25]);
  }
});

test("falls back cleanly for geometry-less slides and enforces package limits", async () => {
  const minimal = await archive({
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:t>Acme Robotics</a:t></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:t>1</a:t></a:p></p:txBody></p:sp>
      <a:p><a:t>Test the demo</a:t></a:p>
    </p:sld>`,
  });
  const parsed = await extractPptxDeck(minimal);
  assert.equal(parsed.slides.length, 1);
  assert.equal(parsed.slides[0].elements.length, 0);
  assert.deepEqual(parsed.slides[0].fallback, {
    title: "Acme Robotics",
    blocks: [{ heading: false, paragraphs: ["Test the demo"] }],
  });

  await assert.rejects(extractPptxDeck(new Uint8Array(MAX_COMPRESSED_BYTES + 1)), OfficeSizeLimitError);
  await assert.rejects(extractPptxDeck(utf8Bytes("Not a PowerPoint file")));
  const nonPptxZip = await archive({ "word/document.xml": "<w:document/>" });
  await assert.rejects(extractPptxDeck(nonPptxZip));
});
