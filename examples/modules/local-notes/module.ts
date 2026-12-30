import { defineModule, select, ui } from "../../../packages/types/src/modules.ts"

const notes = defineModule({
  id: "local-notes",
  name: "Local notes",
  version: "0.5.0",
  reason: "Check notes privately, add a writing prompt, and change how your artifacts are displayed.",
  permissions: ["composer.style", "composer.read", "composer.insert", "library.add", "artifacts.style"],
  actions: [
    { id: "note", title: "Add note", kind: "insert", text: "Note: " },
    { id: "count", title: "Count characters", kind: "local", input: "draft", code: "return 'Characters: ' + input.text.length" },
    { id: "grid", title: "Show as grid", kind: "layout", layout: "grid" },
    { id: "list", title: "Show as list", kind: "layout", layout: "list" },
  ],
},
  ui.composer.modify({ tone: "accent" }),
  select("composer.button.send").modify({ showLabel: true }),
  select("composer.button.send").before("note"),
  select("artifacts.search").modify({ placeholder: "Find a saved note or artifact" }),
  ui.library.append({ title: "Notes workspace", composer: true, buttons: ["count"] }),
  ui.artifacts.modify({ layout: "list", sort: "title" }),
)

process.stdout.write(JSON.stringify(notes, null, 2) + "\n")
