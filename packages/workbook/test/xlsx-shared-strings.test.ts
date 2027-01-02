import assert from "node:assert/strict";
import { test } from "node:test";
import { buildZip, openXlsxWorkbook, utf8Bytes } from "../src/index.ts";

test("an empty shared string does not shift the text of the cells after it", async () => {
  const cells = ["A1", "B1", "C1", "D1"].map((reference, index) => `<c r="${reference}" t="s"><v>${index}</v></c>`).join("");
  const workbook = await openXlsxWorkbook(await buildZip([
    { name: "xl/workbook.xml", data: utf8Bytes('<workbook><sheets><sheet name="Clients" sheetId="1"/></sheets></workbook>') },
    { name: "xl/sharedStrings.xml", data: utf8Bytes("<sst><si><t>Client</t></si><si/><si><t>Acme</t></si><si><t>Overdue</t></si></sst>") },
    { name: "xl/worksheets/sheet1.xml", data: utf8Bytes(`<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>`) },
  ]));
  const sheet = await workbook.readSheet(workbook.sheets[0]);
  assert.deepEqual(sheet.cells.map((cell) => [cell.reference, cell.displayedValue]), [["A1", "Client"], ["B1", ""], ["C1", "Acme"], ["D1", "Overdue"]]);
});
