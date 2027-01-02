import { expect, test } from "bun:test";
import { parseSpreadsheet, serializeSpreadsheet } from "../src/react-app/domains/session/artifacts/artifact-spreadsheet-model";

const parse = (name: string, data: string) => parseSpreadsheet({ name, content: { kind: "text", data } });

test("a quote inside a cell is text and does not swallow the cells and rows after it", async () => {
  const rows = [["Item", "Price"], ['24" monitor', "199"], ["Desk", "80"], ["Lamp", "15"]];
  expect(await parse("stock.csv", 'Item,Price\n24" monitor,199\nDesk,80\nLamp,15\n')).toEqual(rows);
  expect(await parse("stock.tsv", 'Item\tPrice\n24" monitor\t199\nDesk\t80\nLamp\t15\n')).toEqual(rows);
});

test("saving a CSV with a quote inside a cell keeps every row", async () => {
  const saved = await serializeSpreadsheet("stock.csv", await parse("stock.csv", 'Item,Price\n24" monitor,199\nDesk,80\n'));
  expect(saved).toEqual({ kind: "text", data: 'Item,Price\n"24"" monitor",199\nDesk,80\n' });
});

test("quoted cells still open after a byte order mark or a space", async () => {
  expect(await parse("clients.csv", '\ufeff"Name","City"\n"Acme, Inc.", "Austin, TX"\n"24"" monitor","two\nlines"\n')).toEqual([
    ["\ufeffName", "City"],
    ["Acme, Inc.", " Austin, TX"],
    ['24" monitor', "two\nlines"],
  ]);
});
