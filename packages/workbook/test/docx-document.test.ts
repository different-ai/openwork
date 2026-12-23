import assert from "node:assert/strict";
import { test } from "node:test";
import { buildZip, extractDocxDocument, MAX_COMPRESSED_BYTES, OfficeSizeLimitError, utf8Bytes } from "../src/index.ts";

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

test("extracts style inheritance, theme colors, run formatting, lists, and hyperlinks", async () => {
  const docx = await archive({
    "word/theme/theme1.xml": `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <a:themeElements>
        <a:clrScheme name="Corporate">
          <a:dk1><a:srgbClr val="111827"/></a:dk1>
          <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
          <a:accent1><a:srgbClr val="1D4ED8"/></a:accent1>
          <a:hlink><a:srgbClr val="0369A1"/></a:hlink>
        </a:clrScheme>
        <a:fontScheme name="Corporate">
          <a:majorFont><a:latin typeface="Georgia"/></a:majorFont>
          <a:minorFont><a:latin typeface="Inter"/></a:minorFont>
        </a:fontScheme>
      </a:themeElements>
    </a:theme>`,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:docDefaults>
        <w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
        <w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
      </w:docDefaults>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
        <w:name w:val="Normal"/>
        <w:rPr><w:color w:val="1F2937"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Heading1">
        <w:name w:val="heading 1"/>
        <w:basedOn w:val="Normal"/>
        <w:pPr><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
        <w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/><w:b/><w:sz w:val="40"/><w:color w:themeColor="accent1"/></w:rPr>
      </w:style>
      <w:style w:type="character" w:styleId="Emphasis">
        <w:name w:val="Emphasis"/>
        <w:rPr><w:i/><w:color w:val="B91C1C"/></w:rPr>
      </w:style>
    </w:styles>`,
    "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="1">
        <w:lvl w:ilvl="0">
          <w:start w:val="1"/>
          <w:numFmt w:val="decimal"/>
          <w:lvlText w:val="%1."/>
          <w:pPr><w:ind w:left="540" w:hanging="270"/></w:pPr>
        </w:lvl>
        <w:lvl w:ilvl="1">
          <w:start w:val="1"/>
          <w:numFmt w:val="lowerLetter"/>
          <w:lvlText w:val="%2)"/>
          <w:pPr><w:ind w:left="1080" w:hanging="270"/></w:pPr>
        </w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="2">
        <w:lvl w:ilvl="0">
          <w:numFmt w:val="bullet"/>
          <w:lvlText w:val="&#xF0B7;"/>
          <w:rPr><w:rFonts w:ascii="Symbol"/></w:rPr>
          <w:pPr><w:ind w:left="540" w:hanging="270"/></w:pPr>
        </w:lvl>
      </w:abstractNum>
      <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
      <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
    </w:numbering>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
      <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
      <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://openwork.software/docs" TargetMode="External"/>
      <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
    </Relationships>`,
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr>
          <w:r><w:t>Quarterly Review</w:t></w:r>
        </w:p>
        <w:p>
          <w:r><w:t xml:space="preserve">Status: </w:t></w:r>
          <w:r><w:rPr><w:rStyle w:val="Emphasis"/><w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/></w:rPr><w:t>urgent</w:t></w:r>
          <w:r><w:t xml:space="preserve"> — see </w:t></w:r>
          <w:hyperlink r:id="rId4"><w:r><w:t>documentation</w:t></w:r></w:hyperlink>
          <w:hyperlink r:id="rId5"><w:r><w:t> unsafe</w:t></w:r></w:hyperlink>
        </w:p>
        <w:p>
          <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
          <w:r><w:t>First step</w:t></w:r>
        </w:p>
        <w:p>
          <w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="10"/></w:numPr></w:pPr>
          <w:r><w:t>Sub-step A</w:t></w:r>
        </w:p>
        <w:p>
          <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
          <w:r><w:t>Second step</w:t></w:r>
        </w:p>
        <w:p>
          <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="20"/></w:numPr></w:pPr>
          <w:r><w:t>Bullet item</w:t></w:r>
        </w:p>
        <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
      </w:body>
    </w:document>`,
  });

  const parsed = await extractDocxDocument(docx);
  assert.equal(parsed.title, "Quarterly Review");
  assert.equal(parsed.pages.length, 1);
  const page = parsed.pages[0];
  assert.equal(page.width, 816);
  assert.equal(page.height, 1056);

  const heading = page.blocks[0];
  assert.equal(heading.kind, "paragraph");
  if (heading.kind === "paragraph") {
    assert.equal(heading.headingLevel, 1);
    assert.equal(heading.align, "center");
    const run = heading.runs[0];
    assert.equal(run.kind, "text");
    if (run.kind === "text") {
      assert.equal(run.text, "Quarterly Review");
      assert.equal(run.fontFamily, "Georgia");
      assert.equal(run.bold, true);
      assert.equal(run.color, "#1d4ed8");
      assert.ok(Math.abs((run.fontSize ?? 0) - 26.67) < 0.1);
    }
  }

  const styledPara = page.blocks[1];
  assert.equal(styledPara.kind, "paragraph");
  if (styledPara.kind === "paragraph") {
    const emphRun = styledPara.runs[1];
    assert.equal(emphRun.kind, "text");
    if (emphRun.kind === "text") {
      assert.equal(emphRun.italic, true);
      assert.equal(emphRun.underline, true);
      assert.equal(emphRun.strike, true);
      assert.equal(emphRun.color, "#b91c1c");
      assert.equal(emphRun.highlight, "#fef08a");
    }
    const safeLink = styledPara.runs[3];
    assert.equal(safeLink.kind, "text");
    if (safeLink.kind === "text") {
      assert.equal(safeLink.href, "https://openwork.software/docs");
      assert.equal(safeLink.color, "#0369a1");
      assert.equal(safeLink.underline, true);
    }
    const unsafeLink = styledPara.runs[4];
    assert.equal(unsafeLink.kind, "text");
    if (unsafeLink.kind === "text") {
      assert.equal(unsafeLink.href, undefined);
    }
  }

  const list1 = page.blocks[2];
  const list1a = page.blocks[3];
  const list2 = page.blocks[4];
  const bullet = page.blocks[5];
  if (list1.kind === "paragraph" && list1a.kind === "paragraph" && list2.kind === "paragraph" && bullet.kind === "paragraph") {
    assert.equal(list1.listMarker?.text, "1.");
    assert.equal(list1a.listMarker?.text, "a)");
    assert.equal(list2.listMarker?.text, "2.");
    assert.equal(bullet.listMarker?.text, "•");
    assert.equal(bullet.listMarker?.ordered, false);
  }
});

test("extracts tables with merged cells, borders, shading, widths, and inline/anchored images", async () => {
  const docx = await archive({
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/>
    </Relationships>`,
    "word/media/chart.png": PNG_1X1,
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <w:body>
        <w:tbl>
          <w:tblPr>
            <w:tblW w:w="9000" w:type="dxa"/>
            <w:tblBorders>
              <w:top w:val="single" w:sz="8" w:color="334155"/>
              <w:bottom w:val="single" w:sz="8" w:color="334155"/>
              <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
              <w:insideV w:val="single" w:sz="4" w:color="CBD5E1"/>
            </w:tblBorders>
          </w:tblPr>
          <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
          <w:tr>
            <w:trPr><w:tblHeader/></w:trPr>
            <w:tc><w:tcPr><w:gridSpan w:val="3"/><w:shd w:val="clear" w:fill="0F172A"/></w:tcPr><w:p><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:t>Revenue Summary</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>North America</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>$420k</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
            <w:tc><w:p><w:r><w:t>Q2</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>$510k</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
        <w:p>
          <w:r>
            <w:drawing>
              <wp:inline>
                <wp:extent cx="1905000" cy="952500"/>
                <wp:docPr id="1" name="Chart" descr="Quarterly chart"/>
                <a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>
              </wp:inline>
            </w:drawing>
          </w:r>
        </w:p>
        <w:p>
          <w:r>
            <w:drawing>
              <wp:anchor>
                <wp:positionH><wp:align>center</wp:align></wp:positionH>
                <wp:extent cx="2857500" cy="1428750"/>
                <wp:wrapTopAndBottom/>
                <wp:docPr id="2" name="Diagram" descr="Anchored diagram"/>
                <a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>
              </wp:anchor>
            </w:drawing>
          </w:r>
        </w:p>
      </w:body>
    </w:document>`,
  });

  const parsed = await extractDocxDocument(docx);
  assert.equal(parsed.media["word/media/chart.png"]?.mimeType, "image/png");
  const table = parsed.pages[0].blocks[0];
  assert.equal(table.kind, "table");
  if (table.kind === "table") {
    assert.deepEqual(table.columnWidthsPx, [200, 200, 200]);
    assert.equal(table.rows.length, 3);
    assert.equal(table.rows[0].isHeader, true);
    assert.equal(table.rows[0].cells[0].colSpan, 3);
    assert.equal(table.rows[0].cells[0].background, "#0f172a");
    assert.equal(table.rows[0].cells[0].borders?.top?.color, "#334155");
    assert.equal(table.rows[1].cells[0].rowSpan, 2);
    assert.equal(table.rows[2].cells.length, 2);
  }

  const inlinePara = parsed.pages[0].blocks[1];
  assert.equal(inlinePara.kind, "paragraph");
  if (inlinePara.kind === "paragraph") {
    const imgRun = inlinePara.runs[0];
    assert.equal(imgRun.kind, "image");
    if (imgRun.kind === "image") {
      assert.equal(imgRun.image.display, "inline");
      assert.equal(imgRun.image.width, 200);
      assert.equal(imgRun.image.height, 100);
      assert.equal(imgRun.image.alt, "Quarterly chart");
    }
  }

  const anchoredPara = parsed.pages[0].blocks[2];
  assert.equal(anchoredPara.kind, "paragraph");
  if (anchoredPara.kind === "paragraph") {
    const imgRun = anchoredPara.runs[0];
    assert.equal(imgRun.kind, "image");
    if (imgRun.kind === "image") {
      assert.equal(imgRun.image.display, "block");
      assert.equal(imgRun.image.align, "center");
      assert.equal(imgRun.image.width, 300);
      assert.equal(imgRun.image.alt, "Anchored diagram");
    }
  }
});

test("extracts page breaks, landscape sections, headers, footers with PAGE/NUMPAGES, and footnotes", async () => {
  const docx = await archive({
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
      <Relationship Id="rIdFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
      <Relationship Id="rIdFn" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
    </Relationships>`,
    "word/header1.xml": `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:p><w:r><w:t>Confidential Memo</w:t></w:r></w:p>
    </w:hdr>`,
    "word/footer1.xml": `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:p>
        <w:r><w:t xml:space="preserve">Page </w:t></w:r>
        <w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>
        <w:r><w:t xml:space="preserve"> of </w:t></w:r>
        <w:fldSimple w:instr="NUMPAGES"><w:r><w:t>1</w:t></w:r></w:fldSimple>
      </w:p>
    </w:ftr>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
      <w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>Based on Q4 audited figures.</w:t></w:r></w:p></w:footnote>
    </w:footnotes>`,
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p>
          <w:r><w:t>First page content</w:t></w:r>
          <w:r><w:footnoteReference w:id="1"/></w:r>
        </w:p>
        <w:p><w:r><w:br w:type="page"/></w:r></w:p>
        <w:p>
          <w:pPr>
            <w:sectPr>
              <w:headerReference w:type="default" r:id="rIdHdr"/>
              <w:footerReference w:type="default" r:id="rIdFtr"/>
              <w:pgSz w:w="12240" w:h="15840"/>
              <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
            </w:sectPr>
          </w:pPr>
          <w:r><w:t>Second page portrait</w:t></w:r>
        </w:p>
        <w:p><w:r><w:t>Third page landscape</w:t></w:r></w:p>
        <w:sectPr>
          <w:headerReference w:type="default" r:id="rIdHdr"/>
          <w:footerReference w:type="default" r:id="rIdFtr"/>
          <w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>
          <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/>
        </w:sectPr>
      </w:body>
    </w:document>`,
  });

  const parsed = await extractDocxDocument(docx);
  assert.equal(parsed.pages.length, 3);
  assert.equal(parsed.pages[0].width, 816);
  assert.equal(parsed.pages[0].height, 1056);
  assert.equal(parsed.pages[2].width, 1056);
  assert.equal(parsed.pages[2].height, 816);
  assert.equal(parsed.pages[2].marginLeft, 72);

  assert.equal(parsed.pages[0].footnotes.length, 1);
  assert.equal(parsed.pages[0].footnotes[0].label, "1");
  const fnBlock = parsed.pages[0].footnotes[0].blocks[0];
  assert.equal(fnBlock.kind, "paragraph");
  if (fnBlock.kind === "paragraph") {
    assert.equal(fnBlock.runs.map((r) => (r.kind === "text" ? r.text : "")).join(""), "Based on Q4 audited figures.");
  }

  const footer2 = parsed.pages[1].footer?.[0];
  assert.equal(footer2?.kind, "paragraph");
  if (footer2?.kind === "paragraph") {
    assert.equal(footer2.runs.map((r) => (r.kind === "text" ? r.text : "")).join(""), "Page 2 of 3");
  }
  const footer3 = parsed.pages[2].footer?.[0];
  if (footer3?.kind === "paragraph") {
    assert.equal(footer3.runs.map((r) => (r.kind === "text" ? r.text : "")).join(""), "Page 3 of 3");
  }
});

test("rejects oversized, corrupted, or non-DOCX archives cleanly", async () => {
  await assert.rejects(extractDocxDocument(new Uint8Array(MAX_COMPRESSED_BYTES + 1)), OfficeSizeLimitError);
  await assert.rejects(extractDocxDocument(utf8Bytes("Not a Word file")));
  const nonDocxZip = await archive({ "ppt/slides/slide1.xml": "<p:sld/>" });
  await assert.rejects(extractDocxDocument(nonDocxZip));
});
