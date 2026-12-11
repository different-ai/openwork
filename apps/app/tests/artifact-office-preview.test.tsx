/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { buildZip, MAX_COMPRESSED_BYTES, utf8Bytes } from "@openwork/workbook";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ArtifactOfficePreview } = await import("../src/react-app/domains/session/artifacts/artifact-office-preview");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  queryClient.clear();
  onlineManager.setOnline(true);
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

async function render(bytes: ArrayBuffer, format: "pptx" | "docx") {
  await act(async () => {
    root.render(<QueryClientProvider client={queryClient}><ArtifactOfficePreview bytes={bytes} format={format} /></QueryClientProvider>);
  });
  await act(async () => {
    for (let i = 0; i < 100 && host.querySelector('[aria-label="Loading text outline"]'); i++) {
      await Bun.sleep(5);
    }
  });
}

async function part(name: string, xml: string): Promise<ArrayBuffer> {
  const zip = await buildZip([{ name, data: utf8Bytes(xml) }]);
  return new Uint8Array(zip).buffer;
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

test("renders PowerPoint slides visually with shapes, tables, images, and speaker notes without text-only banner", async () => {
  const deck = new Uint8Array(await buildZip([
    {
      name: "ppt/presentation.xml",
      data: utf8Bytes(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/>
      </p:presentation>`),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: utf8Bytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Target="slides/slide1.xml"/>
      </Relationships>`),
    },
    {
      name: "ppt/slides/slide1.xml",
      data: utf8Bytes(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld>
          <p:bg><p:bgPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></p:bgPr></p:bg>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
              <p:spPr><a:xfrm><a:off x="762000" y="762000"/><a:ext cx="9000000" cy="900000"/></a:xfrm></p:spPr>
              <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="4000" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Merchant Approval Summary</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="3" name="Stat"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
              <p:spPr><a:xfrm><a:off x="762000" y="2400000"/><a:ext cx="3200000" cy="1800000"/></a:xfrm><a:prstGeom prst="roundRect"/><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill></p:spPr>
              <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr sz="4400" b="1"><a:solidFill><a:srgbClr val="34D399"/></a:solidFill></a:rPr><a:t>56.83%</a:t></a:r></a:p><a:p><a:r><a:rPr sz="1500"><a:solidFill><a:srgbClr val="94A3B8"/></a:solidFill></a:rPr><a:t>Ticket approval rate</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:pic>
              <p:nvPicPr><p:cNvPr id="4" name="Chart" descr="Trend chart"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
              <p:blipFill><a:blip r:embed="rId1"/></p:blipFill>
              <p:spPr><a:xfrm><a:off x="4500000" y="2400000"/><a:ext cx="3000000" cy="1800000"/></a:xfrm></p:spPr>
            </p:pic>
            <p:graphicFrame>
              <p:xfrm><a:off x="762000" y="4600000"/><a:ext cx="6000000" cy="1200000"/></p:xfrm>
              <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
                <a:tbl>
                  <a:tblGrid><a:gridCol w="3000000"/><a:gridCol w="3000000"/></a:tblGrid>
                  <a:tr h="600000">
                    <a:tc><a:txBody><a:p><a:r><a:t>Merchant</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                    <a:tc><a:txBody><a:p><a:r><a:t>$1,000,000</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                  </a:tr>
                </a:tbl>
              </a:graphicData></a:graphic>
            </p:graphicFrame>
          </p:spTree>
        </p:cSld>
      </p:sld>`),
    },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      data: utf8Bytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/chart.png"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`),
    },
    { name: "ppt/media/chart.png", data: PNG_1X1 },
    {
      name: "ppt/notesSlides/notesSlide1.xml",
      data: utf8Bytes(`<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Executive talking points</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`),
    },
  ])).buffer;

  await render(deck, "pptx");
  expect(host.querySelector('[data-pptx-slide="1"]')).not.toBeNull();
  expect(host.textContent).toContain("Slide 1");
  expect(host.textContent).toContain("Merchant Approval Summary");
  expect(host.textContent).toContain("56.83%");
  expect(host.textContent).toContain("Ticket approval rate");
  expect(host.querySelector("table")?.textContent).toContain("$1,000,000");
  expect(host.querySelector('img[alt="Trend chart"]')).not.toBeNull();
  expect(host.querySelector("details")?.textContent).toContain("Executive talking points");
  expect(host.textContent).not.toContain("Layout, images, and colors are not shown.");
  expect(host.querySelector("ul")).toBeNull();
});

test("renders geometry-less minimal slides cleanly without flattening everything into bullets", async () => {
  await render(await part("ppt/slides/slide1.xml", `<p:sld><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:t>Acme Robotics</a:t></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:t>1</a:t></a:p></p:txBody></p:sp><a:p><a:t>Test the demo</a:t></a:p></p:sld>`), "pptx");
  expect(host.querySelector("ol > li")?.textContent).toContain("Slide 1");
  expect(host.querySelector("h4")?.textContent).toBe("Acme Robotics");
  expect(host.textContent).toContain("Test the demo");
  expect(host.querySelector("ul")).toBeNull();
  expect(host.textContent).not.toContain("Layout, images, and colors are not shown.");
});

test("renders Word headings and paragraphs, then replaces stale text on failure", async () => {
  await render(await part("word/document.xml", `<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Lab notes</w:t></w:r></w:p><w:p><w:r><w:t>Tests are complete.</w:t></w:r></w:p></w:body></w:document>`), "docx");
  expect(host.querySelector("h4 + p")?.textContent).toBe("Tests are complete.");
  expect(host.textContent).toContain("Layout, images, and colors are not shown.");
  await render(new ArrayBuffer(0), "docx");
  expect(host.textContent).toContain("This file couldn’t be read.");
  expect(host.textContent).not.toContain("Lab notes");
  await render(new ArrayBuffer(MAX_COMPRESSED_BYTES + 1), "pptx");
  expect(host.textContent).toContain("This file is too large to preview.");
});

test("different buffers and formats do not reuse another preview", async () => {
  const document = (text: string) => `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
  const first = await part("word/document.xml", document("First file"));
  const second = await part("word/document.xml", document("Other file"));
  await render(first, "docx");
  expect(host.textContent).toContain("First file");
  await render(second, "docx");
  expect(host.textContent).toContain("Other file");
  expect(host.textContent).not.toContain("First file");

  const mixed = new Uint8Array(await buildZip([
    { name: "word/document.xml", data: utf8Bytes(document("Word body")) },
    { name: "ppt/slides/slide1.xml", data: utf8Bytes("<p:sld><a:p><a:t>Slide body</a:t></a:p></p:sld>") },
  ])).buffer;
  await render(mixed, "docx");
  expect(host.textContent).toContain("Word body");
  await render(mixed, "pptx");
  expect(host.textContent).toContain("Slide body");
  expect(host.textContent).not.toContain("Word body");
});

test("local PPTX preview runs while the query client is offline", async () => {
  onlineManager.setOnline(false);
  await render(await part("ppt/slides/slide1.xml", "<p:sld><a:p><a:t>Offline outline</a:t></a:p></p:sld>"), "pptx");
  expect(host.textContent).toContain("Offline outline");
  expect(host.querySelector('[aria-label="Loading text outline"]')).toBeNull();
});
