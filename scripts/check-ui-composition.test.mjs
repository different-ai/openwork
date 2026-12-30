import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inScope, linkNatives, ratchet, regressions, scanUI, snapshot } from "./check-ui-composition.mjs";
import { compareContracts } from "./check-ui-compatibility.mjs";
import { contracts, generate } from "./generate-ui-parts.mjs";

const file = "apps/app/src/Review.tsx";
const scan = text => scanUI(file, 'import {PublicPart as Part} from "@openwork/ui/modules";' + text);
const code = (value, title = "Send") => 'export function View() { return <button onClick={' + value + '}>' + title + '</button> }';
const host = body => 'export function View(){return <Part path="chat.reply" value={{}}>' + body + '</Part>}';
const catalog = new Set(["chat.reply"]);

test("the rule covers the live renderer, web clients and shared packages, including plain TS factories", () => {
  for (const path of [file, "ee/apps/den-web/app/(den)/page.tsx", "packages/ui/src/button.ts", "ee/packages/workbot-ui/src/page.jsx"]) assert(inScope(path));
  for (const path of ["apps/app/tests/page.tsx", "apps/app/src/View.test.tsx", "apps/app/src/fixtures/demo.tsx", "packages/ui/dist/old.js"]) assert(!inScope(path));
  const factory = scanUI("apps/app/src/view.ts", 'import {createElement as h} from "react"; export const View = () => h("button", {onClick: buy})');
  assert(factory.findings.some(f => f.identity === "View h"));
  assert(scan('function View(){return createPortal(<span/>, root)}').findings.some(f => f.identity.endsWith("createPortal")));
  assert(scan('const Row = memo(() => <span>Presentation</span>)').findings.some(f => f.identity === "Row component"));
  assert(scan('function View(){return <X.MenuItem onSelect={open}/>}').findings.some(f => f.identity.endsWith("X.MenuItem")));
});

test("one reviewed decision allows its native fallback, never an unbounded set of sibling decisions", () => {
  const clean = scan(host('<button onClick={send}>Send</button>'));
  assert.deepEqual(ratchet(clean, catalog, {}).failures, []);
  const pair = scan(host('<button onClick={buy}>Buy</button><button onClick={sell}>Sell</button>'));
  assert.equal(ratchet(pair, catalog, {}).failures.length, 2);
  const variant = scan(host('{mini ? <Button onClick={send}/> : <button onClick={send}>Send</button>}'));
  assert.equal(variant.findings.length, 0);
  const bound = scan('function View(){const tab = () => <button onClick={toggle}/>;return <Part path="chat.reply" value={{}}>{tab()}</Part>}');
  assert.equal(bound.findings.length, 0);
  const mixed = scan('function View(){const tab = () => <button onClick={toggle}/>;return <><Part path="chat.reply" value={{}}>{tab()}</Part>{tab()}</>}');
  assert(mixed.findings.length > 0);
});

test("an unknown, dynamic, missing or unimported host cannot certify a path", () => {
  assert.equal(ratchet(scan(host("x")), new Set(["different"]), {}).failures.length, 2);
  assert(scan(host("x").replace('"chat.reply"', '{input}')).errors.length > 0);
  assert(scan(host("x").replace('>x</Part>', '/>')).errors.length > 0);
  assert(scanUI(file, 'function View(){return <PublicPart path="chat.reply"><button/></PublicPart>}').findings.length);
});

test("unchanged sites keep their allowance, edited text, added controls and changed handlers do not", () => {
  const old = scan(code("send"));
  const previous = snapshot(old.findings);
  assert.equal(ratchet(old, new Set(), previous).failures.length, 0);
  for (const proposal of [code("approve"), code("send", "Publish"), code("send").replace("</button>", "</button><button/>")]) {
    assert(ratchet(scan(proposal), new Set(), previous).failures.length);
  }
  assert(regressions(snapshot(scan(code("buy")).findings), previous).length > 0);
  assert.equal(regressions({}, previous).length, 0);
  assert.equal(regressions(previous, previous).length, 0);
});

test("protected entries require an exact site owner and a review record", () => {
  const old = scan(code("send"));
  const review = { file, owner: "View", reviewer: "Security", reason: "Only the host can confirm this action." };
  assert.equal(ratchet(old, new Set(), {}, [review]).failures.length, 0);
  assert(ratchet(old, new Set(), {}, [{ ...review, owner: "Other" }]).failures.length);
  assert.throws(() => ratchet(old, new Set(), {}, [{ ...review, reason: "" }]));
  assert.throws(() => ratchet(old, new Set(), {}, [review, review]));
  assert(ratchet(scan(host("x")), catalog, {}, [review]).failures.length);
});

test("the generator produces nested author types and rejects path collisions and unsupported host props", async t => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-public-sdk-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "parts"));
  const source = 'export type Parts = {\n/** @preserve */\n"settings.row": { label: string; disabled: boolean; invoke: () => void }\n"settings.row.usage": { count: number }\n}';
  await writeFile(join(dir, "parts", "row.ts"), source);
  const result = await generate(dir);
  assert.deepEqual(result.paths.get("settings.row"), { path: "settings.row", editable: ["action", "label"], data: ["disabled", "invoke", "label"], preserve: true });
  assert(result.sdk.includes('usage?: PartChange<Parts["settings.row.usage"], false>'));
  assert(result.entries.includes("settings"));
  for (const bad of ["settings.__proto__", "settings.row.action", "composer.microphone", "settings..row"]) {
    assert.throws(() => contracts(file, source.replace("settings.row", bad)));
  }
  assert.throws(() => contracts(file, source.replace("disabled:", "ref:")));
  assert.throws(() => contracts(file, source.replace("label:", "label?:")));
  await writeFile(join(dir, "parts", "other.ts"), source);
  await assert.rejects(generate(dir), /Duplicate/);
});

test("the public SDK rejects malformed paths, shape drift, policy typos and unsafe fields", () => {
  const source = field => 'export type Parts = {\n/** @preserve */\n"review.submit": { ' + field + ' }\n}';
  for (const invalid of [
    "label: boolean", "Icon: string", "invoke: (id: string) => void", "title: string; title: number",
    "compact: true", "constructor: string", "slots: unknown", "slots: { body: string }", "disabled: ",
  ]) assert.throws(() => contracts(file, source(invalid)), undefined, invalid);
  assert.throws(() => contracts(file, source("label: string").replace("preserve", "perserve")));
  assert.deepEqual(contracts(file, source("slots: { body: ReactNode }; compact: boolean"))[0].data, ["compact", "slots"]);
});

test("new control aliases, fragments, roles, helper siblings, and unsafe host shapes cannot pass silently", () => {
  for (const control of [
    'import { Button as Go } from "kit"; const Row = () => <Go/>',
    'export default () => <></>',
    'function View(){return <div role={"button"} />}',
    'function View(){const bar = () => <><button>A</button><button>B</button></>; return <Part path="chat.reply" value={{}}>{bar()}</Part>}',
  ]) assert(scan(control).findings.length);
  for (const value of [
    '<Part path="chat.reply"></Part>',
    '<Part path="chat.reply" value={{}}>{/* placeholder */}</Part>',
    '<Part path="chat.reply" {...props} value={{}}>A</Part>',
    '<Part path="chat.reply" value={{}} path="oops">B</Part>',
  ]) assert(scan("function View(){ return " + value + " }").errors.length);
  const label = key => scan('function View(){return <button>{t("'+ key +'")}</button>}');
  assert(ratchet(label("save"), new Set(), snapshot(label("cancel").findings)).failures.length);
});

test("protecting one framework control leaves peer controls in scope", () => {
  const protectedRow = { file, owner: "View", control: "CommandItem", reviewer: "Models", reason: "Selection must pass through the composite." };
  const input = scan('function View() { return <><CommandItem onSelect={pick}/><button onClick={run}>Run</button></> }');
  const result = ratchet(input, new Set(), {}, [protectedRow]);
  assert(result.failures.some(row => row.identity === "View button"));
  assert(!result.failures.some(row => row.identity === "View CommandItem"));
  assert(ratchet(scan(code("send")), new Set(), {}, [protectedRow]).failures.some(row => /unused/.test(row.message)));
  assert.throws(() => ratchet(input, new Set(), {}, [{ ...protectedRow, control: "" }]));
});

test("author lookup reports the host, data and precisely supported operations", async () => {
  const { describe, example } = await import("./ui-path.mjs");
  const schema = await generate();
  const mounts = [{ path: "settings.providers.row.usage", file: "app/provider-row.tsx", line: 15, owner: "ProviderRow" }];
  const [row] = describe(schema, mounts, "settings.providers.row.usage");
  assert.ok(row.origin.file.endsWith("parts/providers.ts"));
  assert.match(row.origin.shape, /connectionId/);
  assert.deepEqual(row.sites, [{ file: "app/provider-row.tsx", line: 15, owner: "ProviderRow" }]);
  assert.match(example(row, "after"), /ui: \{ settings: \{ providers: \{ row: \{ usage: \{ after:/);
  const [connection] = describe(schema, [], "settings.providers.connect");
  for (const mode of ["wrap", "render", "visible", "action"]) assert.throws(() => example(connection, mode));
  assert.match(example(connection, "label"), /label: "Team label"/);
  assert.equal(describe(schema, [], "settings.provide").length, 0);
  const [mic] = describe(schema, [], "composer.button.voice");
  assert.equal(mic.path, "composer.microphone");
  assert.match(example(mic, "action"), /maxSeconds: 8/);
});

test("new editable choices have a finite, checked schema without a matching hardcoded resolver field", async t => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-public-choice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "parts"));
  const prop = field => 'export type Parts = {\n"library.list": {\n' + field + '\n}\n}';
  const choices = prop('density: EditableField<"tight" | "normal">\nshowCounts: EditableField<boolean>\nrecordCount: number');
  const filename = join(dir, "parts", "sample.ts");
  await writeFile(filename, choices);
  const { sdk, paths } = await generate(dir);
  assert.deepEqual(paths.get("library.list").options, { density: ["tight", "normal"], showCounts: [false, true] });
  assert(sdk.includes('Partial<Pick<Parts["library.list"], "density" | "showCounts">>'));
  for (const field of ["density?: boolean", "density: string", "density: number", "density: () => void",
    'density: "one" | "one"', 'density: "tight" | boolean', "icon: boolean", "disabled: boolean", "constructor: boolean"]) {
    assert.throws(() => contracts(filename, prop(field.replace(": ", ": EditableField<") + ">")), undefined, field);
  }
  assert.throws(() => contracts(filename, choices.replace("density:", "/** @invalid */\ndensity:")));
  await writeFile(filename, choices.replace(/\n}$/, '\n"library.list.density": {}\n}'));
  await assert.rejects(generate(dir), /overlaps/);
});

test("a protected consent host refuses public boundaries unless the exact child is approved", () => {
  const entry = { file, owner: "View", reviewer: "Access", reason: "The consent form owns confirmation." };
  const sensitive = scan(host("Read").replace("return <Part", "return <><button onClick={confirm}>Grant</button><Part").replace("</Part>", "</Part></>"));
  assert(ratchet(sensitive, catalog, {}, [entry]).failures.some(f => f.message.includes("protected host")));
  assert.deepEqual(ratchet(sensitive, catalog, {}, [{ ...entry, approvedParts: ["chat.reply"] }]).failures, []);
  assert(ratchet(sensitive, catalog, {}, [{ ...entry, approvedParts: ["chat.other"] }]).failures.some(f => f.message.includes("unused public path")));
});

test("a portable button belongs to its typed host, with no allowance for unmounted copies or siblings", async () => {
  const { scanUIFields } = await import("./check-ui-fields.mjs");
  const nativeFile = "packages/ui/src/react/modules/native-test.tsx";
  const template = `import type { PartProps } from "./part-contract";
    export function reply({label,invoke}: PartProps<"chat.reply">) {
      return <button type="button" onClick={invoke}>{label}</button>
    }`;
  const row = scanUI(nativeFile, template);
  const host = scan('import {reply as content} from "@openwork/ui/modules";' +
    'function View() {return <Part path="chat.reply" value={{label: "Reply", invoke}}>{content}</Part>}');
  const link = (parts, natives = row.natives) => linkNatives({ parts, natives, errors: [] });
  assert.equal(row.findings.length, 0);
  assert.equal(link(host.parts).parts[0].nativeFile, nativeFile);
  assert.equal(link([]).errors.length, 1);
  assert.equal(link(host.parts.map(row => ({ ...row, path: "chat.send" }))).errors.length, 1);
  assert.equal(link(host.parts, [...row.natives, ...row.natives]).errors.length, 1);
  assert.equal(link(scan('function View(){return <Part path="chat.reply" value={{}}>{reply}</Part>}').parts).errors.length, 1);
  const two = template.replace("return <button", "return <><button").replace("</button>", "</button><button>Other</button></>");
  assert.equal(scanUI(nativeFile, two).findings.length, 2);
  const paths = new Map([["chat.reply", { editable: ["label","action"], data: ["label","invoke"] }]]);
  assert.deepEqual(scanUIFields(nativeFile, template, paths), []);
  assert.match(scanUIFields(nativeFile, template.replace("{label}</button>", "Ignored</button>"), paths)[0].message, /ignores editable label/);
});

test("published decisions survive file moves, additions and compatible type aliases", () => {
  const before = new Map([["first.ts", `type ReactNode = string
    type State = "idle" | "loading"
    export type Parts = { "settings.list": { state: State; slots: { content: ReactNode } } }`]]);
  const after = new Map([["second.ts", `type ReactNode = string
    type Current = "idle"
    export type Parts = { "settings.list": { slots: { content: ReactNode; footer: ReactNode }; state: Current; total: number };
      "settings.list.empty": { title: string } }`]]);
  assert.deepEqual(compareContracts(before, after), []);
  assert.deepEqual(compareContracts(new Map(), after), []);
});

test("reject removed hosts, lost edits, weaker protections and incompatible inputs including nested slots", () => {
  const old = `type ReactNode = string
    type State = "ready" | "paused"
    type EditableField<T> = T
    export type Parts = {
      "settings.gone": { label: string }
      "settings.row": { label: string; state: State }
      /** @preserve */
      "settings.notice": { value: boolean }
      "app.frame": { slots: { sidebar: ReactNode; main: ReactNode } }
      "chat.history": { density: EditableField<"compact" | "full"> }
    }`;
  const current = `type ReactNode = string
    type State = "ready" | "paused" | "pending"
    type EditableField<T> = T
    export type Parts = {
      "settings.row": { state: State }
      "settings.notice": { value: boolean }
      "app.frame": { slots: { main: ReactNode } }
      "chat.history": { density: EditableField<"compact" | "expanded"> }
    }`;
  const issues = compareContracts(new Map([["old.ts", old]]), new Map([["new.ts", current]]));
  const text = issues.map(issue => issue.message).join("\n");
  assert.match(text, /settings.gone is a published UI path/);
  assert.match(text, /settings.row lost supported edits label/);
  assert.match(text, /settings.row no longer supplies compatible host props for label, state/);
  assert.match(text, /settings.notice changed its host protection/);
  assert.match(text, /app.frame no longer supplies compatible host props for slots/);
  assert.match(text, /chat.history removed a supported value for density/);
});
