import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inventory } from "./check-ui-composition.mjs";
import { generate } from "./generate-ui-parts.mjs";

const composer = "apps/app/src/react-app/domains/session/surface/composer";
const shell = "apps/app/src/react-app/shell";
const contract = name => ({ file: "packages/ui/src/react/modules/" + name + ".ts" });
const builtins = [
  {
    path: "composer.microphone", publicId: "composer.button.voice",
    modes: ["icon", "label", "action", "render"], origin: { ...contract("contract"), shape: "VoiceChange | ComponentType<MicrophoneProps>" },
    sites: [{ file: composer + "/native-dictation-control.tsx", owner: "MicrophoneControl" }],
  },
  {
    path: "sidebar.newSession", modes: ["icon", "label"], origin: { ...contract("contract"), shape: "NewSessionChange" },
    sites: [{ file: shell + "/sidebar-chrome.tsx", owner: "SidebarNewSession" }],
  },
  {
    path: "sidebar.top", modes: ["insert"], origin: { ...contract("exports"), shape: "TopItem | readonly (TopItem | false | null | undefined)[]" },
    sites: [{ file: shell + "/composition-surfaces.tsx", owner: "ReviewedItems" }],
  },
  {
    path: "content", modes: ["page"], origin: { ...contract("exports"), shape: "Record<string, Page | ComponentType<PageProps>>" },
    sites: [{ file: shell + "/composition-surfaces.tsx", owner: "useCompositionPage" }],
  },
];

export function describe({ paths, origins }, mounts, prefix = "") {
  const locations = new Map();
  for (const { path, ...site } of mounts) {
    const list = locations.get(path) ?? [];
    list.push(site);
    locations.set(path, list);
  }
  const rows = [...paths.values()].map(({ path, editable, preserve, data, options }) => ({
    path, preserve, data, options, modes: [...editable, "before", "after", ...(preserve ? [] : ["render", "wrap"])],
    origin: origins.get(path), sites: locations.get(path) ?? [],
  }));
  return [...builtins, ...rows].filter(row => !prefix || row.path === prefix || row.path.startsWith(prefix + ".") || row.publicId === prefix)
    .sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
}

export function example(row, mode) {
  const mic = row.path === "composer.microphone";
  if (!row.modes.includes(mode)) throw new Error(row.path + " supports " + row.modes.join(", "));
  const values = {
    icon: '"waveform"', label: '"Team label"', title: '"Team title"', placeholder: '"Start here"', compact: "true", visible: "false",
    action: mic ? "({ start }) => start({ maxSeconds: 8 })" : "({ invoke }) => invoke()",
    before: '[{ id: "note", render: () => <span>Team note</span> }]',
    after: '[{ id: "note", render: () => <span>Team note</span> }]',
    wrap: "({ children }) => <>{children}</>",
    render: mic ? "({ Button, Icon, start, label, disabled, buttonRef }) => <Button buttonRef={buttonRef} onClick={start} label={label} disabled={disabled}><Icon /></Button>"
      : "({ native }) => <>{native}</>",
  };
  const literal = row.options?.[mode]?.at(-1);
  let value = "{ " + mode + ": " + (literal === undefined ? values[mode] : JSON.stringify(literal)) + " }";
  if (mode === "insert") value = '[{ id: "docs", label: "Help", href: "/settings" }]';
  if (mode === "page") value = '{ "@start": () => <main>Welcome</main> }';
  for (const key of row.path.split(".").reverse()) value = "{ " + key + ": " + value + " }";
  return 'import type { ClientFeatures } from "@openwork/ui/modules"\n\nexport default {\n  customize: {\n    ui: ' +
    value + ',\n  },\n} satisfies ClientFeatures\n';
}

function location(site) {
  return site.file + (site.line ? ":" + site.line : "") + (site.owner ? " (" + site.owner + ")" : "");
}

async function run() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { json: { type: "boolean" }, example: { type: "string" } },
  });
  if (positionals.length > 1 || (values.json && values.example)) throw new Error("Use ui:path [path] [--json | --example mode].");
  const [prefix = ""] = positionals;
  const schema = await generate();
  const rows = describe(schema, [], prefix);
  if (!rows.length) throw new Error("No public UI path matches " + prefix);
  const exact = rows.find(row => row.path === prefix || row.publicId === prefix);
  if (values.example) {
    if (!exact) throw new Error("Choose one exact path.");
    process.stdout.write(example(exact, values.example));
    return;
  }
  if (!prefix && !values.json) {
    const roots = new Map();
    for (const row of rows) {
      const root = row.path.split(".")[0];
      roots.set(root, (roots.get(root) ?? 0) + 1);
    }
    for (const [key, amount] of roots) console.log(key, amount);
    return;
  }
  const { catalog } = await import("../packages/module-host/source/eject.mjs");
  const result = describe(schema, (await inventory()).parts, prefix).map(row => {
    const target = row.publicId ?? row.path;
    return { ...row, portable: Object.hasOwn(catalog, target) ? target : null };
  });
  if (values.json) return console.log(JSON.stringify(result, null, 2));
  for (const row of result) {
    console.log(row.path + (row.publicId ? " (" + row.publicId + ")" : "") + "    " + row.modes.join("  "));
    if (row.path === exact?.path || result.length === 1) {
      if (row.portable) console.log("  node packages/module-host/source/cli.mjs eject " + row.portable + " ./my-part");
      console.log("  " + location(row.origin));
      console.log("  " + row.origin.shape.replaceAll("\n", "\n  "));
      for (const site of row.sites) console.log("  " + location(site));
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await run(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
