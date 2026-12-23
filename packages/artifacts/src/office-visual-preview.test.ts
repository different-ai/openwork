import { expect, test } from "bun:test";
import { buildZip, utf8Bytes, writeXlsxWorkbook } from "@openwork/workbook";
import { DocumentClient } from "@p10node/office-engine";
import { officeSource, reviewOptions, sheetZoomStep } from "./office-visual-preview-engine";

test("spreadsheet zoom steps by ten percentage points within the supported range", () => {
  expect(sheetZoomStep(100, 1)).toBe(110);
  expect(sheetZoomStep(100, -1)).toBe(90);
  expect(sheetZoomStep(50, -1)).toBe(50);
  expect(sheetZoomStep(200, 1)).toBe(200);
});

async function archive(parts: Record<string, string>) {
  const data = await buildZip(Object.entries(parts).map(([name, xml]) => ({ name, data: utf8Bytes(xml) })));
  return data.slice().buffer;
}

async function open(bytes: ArrayBuffer, name: string) {
  const source = officeSource(bytes, name);
  if (!source) throw new Error("Expected Office source");
  expect(source.src).toBeInstanceOf(Blob);
  const client = await DocumentClient.open(source.src, { name, worker: false });
  expect(client.kind).toBe(source.kind);
  expect(bytes.byteLength).toBe(source.src.size);
  return client;
}

test("read-only review does not enable file operations or global selection", () => {
  expect(reviewOptions).toMatchObject({
    editable: false, allowEdit: false, allowOpen: false, allowDownload: false, allowSave: false,
    fileMenu: false, comments: false, captureSelectAll: false, thumbnails: true, zoom: "fit",
  });
});

test("rejects HTML disguised as Office, malformed archives, mismatched parts and unsupported formats", async () => {
  const bytes = await archive({ "word/document.xml": "<w:document/>" });
  expect(officeSource(utf8Bytes("<html>Not a document</html>").buffer, "note.docx")).toBeNull();
  expect(officeSource(bytes.slice(0, 10), "note.docx")).toBeNull();
  expect(officeSource(bytes, "note.xlsx")).toBeNull();
  expect(officeSource(bytes, "note.html")).toBeNull();
});

test("opens an in-memory workbook without consuming the fallback buffer", async () => {
  const { bytes } = await writeXlsxWorkbook([{ name: "Totals", rows: [["Amount"], [32]] }]);
  const client = await open(bytes.slice().buffer, "summary.XLSX");
  try {
    expect(client.info.xlsx?.sheets[0].name).toBe("Totals");
  } finally {
    client.destroy();
  }
});

test("opens a Word package in the real engine", async () => {
  const bytes = await archive({
    "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Review</w:t></w:r></w:p></w:body></w:document>',
  });
  const client = await open(bytes, "brief.docx");
  client.destroy();
});

for (const ext of ["pptx", "potx"]) {
  test(`opens a two-slide ${ext} package with both slides available`, async () => {
    const slide = '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>';
    const bytes = await archive({
      "ppt/presentation.xml": '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
      "ppt/slides/slide1.xml": slide,
      "ppt/slides/slide2.xml": slide,
    });
    const client = await open(bytes, `deck.${ext}`);
    try {
      expect(client.info.pptx?.count).toBe(2);
      expect(await client.call("pptx.slide", 1)).toBeDefined();
    } finally {
      client.destroy();
    }
  });
}
