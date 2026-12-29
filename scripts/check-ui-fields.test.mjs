import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { comparePortable, portableCatalog, renderSources } from "./portable-renderers.mjs";
import { scanUI } from "./check-ui-composition.mjs";
import { checkUIFields, scanUIFields } from "./check-ui-fields.mjs";
import { contracts, generate } from "./generate-ui-parts.mjs";

const file = "apps/app/src/Review.tsx";
const schema = contracts("review.ts", `export type Parts = {
  "review.save": { label: string; invoke: () => void; disabled?: boolean }
  "review.name": { label: string }
  "review.card": { title: string; placeholder: string; compact: boolean; Icon: Glyph }
  "review.extra": { count: number }
  /** @preserve */
  "review.display": {
    results: EditableField<"all" | "selected">
    expanded: EditableField<boolean>
  }
}`);
const paths = new Map(schema.map(row => [row.path, row]));
const values = {
  save: "{ label, invoke }",
  name: "{ label }",
  card: "{ title, placeholder, compact, Icon }",
  extra: "{ count: 1 }",
  display: '{ results: "all", expanded: false }',
};
const part = (body, id = "save", value = values[id]) =>
  '<Part path="review.' + id + '" value={' + value + '}>' + body + '</Part>';
const scan = (jsx, declarations = "") => {
  const source = 'import { PublicPart as Part } from "@openwork/ui/modules";\n' + declarations + "\nconst View = () => " + jsx;
  return scanUIFields(file, source, paths);
};

test("editable defaults need a render function, including for preserved parts", () => {
  for (const literal of ["<Button/>", "<Button>Save</Button>", "<>Save</>", "Save", "{null}", '{"Save"}', "{(<Button/>)}", "<A/><B/>"]) {
    const [row] = scan(part(literal));
    assert.equal(row.path, "review.save");
    assert.equal(row.file, file);
    assert.equal(row.line, 3);
    assert.match(row.message, /ignores editable invoke, label/);
  }
  assert.match(scan(part("{node}", "name"), "const node = <h2/>;")[0].message, /ignores editable label/);
  assert.match(scan(part(" {p => native(p)}"))[0].message, /ignores editable invoke, label/);
  assert.deepEqual(scan(part("\n  {/* Native */}\n  {p => native(p)}\n")), []);
  assert.match(scan(part("<Rows/>", "display"))[0].message, /expanded, results/);
  assert.deepEqual(scan(part("<Count/>", "extra")), []);
});

test("unused fields fail independently even when a native callback reads other fields", () => {
  for (const child of [
    "{() => <Button>Save</Button>}",
    "{({label, invoke}) => <Button onClick={save}>Save</Button>}",
    "{p => <Button disabled={p.disabled}>Save</Button>}",
  ]) assert.match(scan(part(child))[0].message, /ignores editable invoke, label/);
  assert.match(scan(part("{({label}) => <Button>{label}</Button>}"))[0].message, /ignores editable invoke\./);
  assert.match(scan(part("{p => <Button onClick={p.invoke}>{label}</Button>}"))[0].message, /ignores editable label\./);
  assert.match(scan(part("{({ expanded }) => <Rows expanded={expanded}/>}", "display"))[0].message, /ignores editable results\./);
  assert.deepEqual(scan(part("{({ expanded, results }) => <Rows {...{expanded, results}}/>}", "display")), []);
});

test("names alone are insufficient evidence of a runtime read", () => {
  for (const body of [
    '({label}) => <label title={row.label}>label</label>',
    '({label}) => <Label label="Static"/>',
    '({label}) => render({label: fallback})',
    '({label}) => entries.map(label => <span>{label}</span>)',
    '({label: name}) => { type Text = typeof name; return <div/> }',
    '({label}) => { void label; return <div/> }',
    'p => { const other = p; return <div>{other.title}</div> }',
    'p => { const { label } = p; return <div/> }',
    'p => { const text = p.label; return <div/> }',
    'p => ((p as Props)!).title',
    'p => p["lable"]',
  ]) {
    const [error] = scan(part("{" + body + "}", "name"));
    assert.match(error?.message ?? "", /ignores editable label/, body);
  }
});

test("aliases, destructuring, closures, shorthand, JSX glyphs and property access consume the resolved fields", () => {
  for (const body of [
    '({label: text, invoke: run}) => <Button onClick={() => run()}>{text}</Button>',
    '({label, invoke}) => native({label, invoke})',
    'function native({label, invoke}) { return <Button onClick={invoke}>{label}</Button> }',
    'p => { const copy = p; const {label: text, invoke} = copy; return native(text, invoke) }',
    'p => <Button onClick={p["invoke"]}>{p?.label}</Button>',
    'p => <Button onClick={(p as Props)!.invoke}>{p[`label`]}</Button>',
  ]) assert.deepEqual(scan(part("{" + body + "}")), [], body);
  assert.deepEqual(scan(part("{({title, placeholder, compact, Icon: Mark}) => <Input {...{title, placeholder, compact}} leading={<Mark/>}/>}", "card")), []);
  assert.match(scan(part("{({title, placeholder, compact, Icon}) => <Input {...{title, placeholder, compact}} leading={<Logo/>}/>}", "card"))[0].message, /ignores editable Icon\./);
});

test("a forwarded object or rest covers only the keys it still contains", () => {
  for (const body of [
    "p => render(p)",
    "p => <Native {...p}/>",
    "p => native({ ...p, className })",
    "({disabled, ...rest}) => <Native {...rest}/>",
    "({label, ...rest}) => <Native {...rest}>{label}</Native>",
    "p => { const {label, ...rest} = p; return native(label, rest) }",
    "(...args) => native(...args)",
  ]) assert.deepEqual(scan(part("{" + body + "}")), [], body);
  assert.match(scan(part("{({label, ...rest}) => <Native {...rest}/>}"))[0].message, /ignores editable label\./);
  assert.match(scan(part("{({invoke, ...rest}) => <Button onClick={invoke}>Save</Button>}"))[0].message, /ignores editable label\./);
});

test("named renderers and factories remain usable", () => {
  assert.deepEqual(scan(part("{native}"), "const native = p => <Native {...p}/>;"), []);
  assert.deepEqual(scan(part("{native}"), "function native({label, invoke}) { return render(label, invoke) }"), []);
  assert.deepEqual(scan(part("{native}"), 'import { native } from "./native";'), []);
  assert.deepEqual(scan(part("{makeNative(route)}")), []);
  assert.deepEqual(scan(part("{makeNative(route)}"), "const makeNative = route => p => <Native {...p} route={route}/>;"), []);
  assert.match(scan(part("{makeNative(route)}"), "function makeNative(route) { return ({label}) => <a href={route}>{label}</a> }")[0].message, /ignores editable invoke\./);
  assert.match(scan(part("{native}"), "const native = p => p.label;")[0].message, /ignores editable invoke\./);
});

test("public values reject typos and undeclared keys even through known literal spreads", () => {
  const body = "{p => native(p)}";
  const errors = scan(part(body, "name", "{ lable }"));
  assert.match(errors[0].message, /undeclared public data lable/);
  assert.match(errors[1].message, /native default for label/);
  assert.match(scan(part(body, "name", "{ ...details }"), "const details = { label, draft };")[0].message, /undeclared public data draft/);
  assert.match(scan(part("<Count/>", "extra", "{count, ['secret']: token}"))[0].message, /undeclared public data secret/);
  assert.deepEqual(scan(part(body, "save", "{...details, invoke}"), "const details = {label, disabled};"), []);
  assert.deepEqual(scan(part(body, "save", "{...fromHelper(), invoke}")), []);
  assert.deepEqual(scan(part(body, "save", "{label, invoke, ...(busy ? { disabled: true } : {})}")), []);
});

test("the rule checks nested decisions separately and excludes other imports and shadowed bindings", () => {
  const body = '<Parts.PublicPart path="review.name" value={{label}}><span/></Parts.PublicPart>';
  const ns = 'import * as Parts from "@/react-app/kernel/modules/public-part";';
  const nested = scan(part("{p => native(p, " + body + ")}"), ns);
  assert.deepEqual(nested.map(row => row.path), ["review.name"]);
  assert.deepEqual(scan(body, 'import * as Parts from "./unrelated";'), []);
  const both = '<><Other path="review.name" value={{label}}>Text</Other>' + part("{p => p.label}", "name") + "</>";
  assert.deepEqual(scan(both, 'import { PublicPart as Other } from "./unrelated";'), []);
  assert.deepEqual(scan("(Part) => " + part("<Static/>")), []);
  assert.deepEqual(scan('<Part path="not.registered" value={{}}>Text</Part>'), []);
});

test("the actual provider row accepts host projections, slots and a named native renderer", async () => {
  const file = "apps/app/src/react-app/domains/settings/pages/provider-rows.tsx";
  const source = await readFile(new URL("../" + file, import.meta.url), "utf8");
  const { parts } = scanUI(file, source);
  assert.ok(parts.some(site => site.path === "settings.providers.row"));
  const { paths } = await generate();
  assert.ok(paths.has("settings.providers.row"));
  assert.deepEqual(await checkUIFields(parts, paths), []);
});

function exported(sites) {
  const catalog = portableCatalog();
  for (const [body, path = "name"] of sites) {
    const content = 'import { PublicPart as Part } from "@openwork/ui/modules";\n' +
      'const confidential = "private"; const View = () => ' + part(body, path);
    scanUIFields(file, content, paths, catalog.observe);
  }
  return catalog.entries();
}

test("an inline source copy contains only the typed native callback and no host defaults", () => {
  const sample = ["{({label}) => <span>{label}</span>}"];
  const entries = exported([sample, sample, ["{({Icon, title}) => <Icon aria-label={title}/>}", "card"]]);
  assert.deepEqual(entries.map(([path]) => path), ["review.card", "review.name"]);
  assert.match(entries[1][1], /<span>\{label\}<\/span>/);
  assert.doesNotMatch(renderSources(entries), /confidential|private|from "@openwork/);
  assert.match(renderSources(exported([["{({label}) => { /* private */ return label }}"]])), /return label/);
  assert.doesNotMatch(renderSources(exported([["{({label}) => { /* private */ return label }}"]])), /private/);
  assert.deepEqual(exported([sample, ["{({label}) => <div>{label}</div>}"]]), []);
  assert.deepEqual(exported([sample, ["{({label}) => <div>{confidential}</div>}"]]), []);
});

test("portable copies exclude host closures, protected renderers, private APIs and structural spreads", () => {
  const rejected = [
    ["{({results}) => <span>{results}</span>}", "display"],
    ["{({label}) => <Private>{label}</Private>}"],
    ["{({label}) => <div><span>{label}</span>{confidential}</div>}"],
    ["{({label}) => <button onClick={() => confidential}>{label}</button>}"],
    ["{() => ({confidential})}"],
    ["{() => <span>{globalThis.location.href}</span>}"],
    ["{() => <span>{this.secret}</span>}"],
    ["{() => import('./data')}"],
    ["{props => <span {...props}/>}"],
    ["{({label}) => <span ref={label}/>}"],
    ["{({label}) => <div dangerouslySetInnerHTML={{ __html: label }}/>}"],
    ["{existingRenderer}"],
  ];
  for (const entry of rejected) assert.deepEqual(exported([entry]), [], entry[0]);
});

test("editable source may change without stranding a previously ejected child", () => {
  const previous = renderSources([["review.name", "props => props.label"]]);
  const current = [["review.name", "({label}) => <span>{label}</span>"], ["review.card", "() => null"]];
  assert.deepEqual(comparePortable(previous, current), []);
  assert.match(comparePortable(previous, current.slice(1))[0].message, /review.name lost editable source/);
  assert.match(comparePortable("export const renderers = getParts()", current)[0].message, /Cannot read/);
  assert.match(comparePortable("export const renderers = { ...others }", current)[0].message, /Cannot read/);
});
