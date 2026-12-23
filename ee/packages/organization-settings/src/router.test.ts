import assert from "node:assert/strict"
import test from "node:test"
import { isValidElement } from "react"
import { installDashboardHost, type DashboardHost } from "../../../apps/den-web/app/(den)/_lib/dashboard-host"
import { loadPluginImportDraft, savePluginImportDraft } from "../../../apps/den-web/app/(den)/dashboard/_components/plugin-import-draft"
import { preparePage } from "./router"
import { destination } from "./routes"

test("history can reopen an expired import before the new visit attaches", () => {
  const url = new URL("https://den.example.test/dashboard/plugins/new?import=1")
  const route = destination(url)
  assert.ok(route)
  const host: DashboardHost = {
    organizationId: "org", scopeKey: "member", location: () => url,
    request: async () => assert.fail(), navigate: () => assert.fail(),
  }
  const detach = installDashboardHost(host)
  try {
    savePluginImportDraft({
      version: 1, authType: "none", credentialMode: "shared",
      githubUrl: "https://github.com/example/plugin",
      preview: {
        repositoryFullName: "example/plugin", rootPath: "", sourceRevisionRef: "main",
        requiresSkillSelection: false, servers: [], skills: [], warnings: [],
      },
      selectedServerKeys: [], selectedSkillKeys: [],
    })
    assert.ok(loadPluginImportDraft())
  } finally {
    detach()
  }
  const next = { ...host }
  const screen = preparePage(route, next).read()
  assert.ok(screen && "content" in screen)
  assert.ok(isValidElement<{ role: string }>(screen.content))
  assert.equal(screen.content.props.role, "alert")
  assert.equal(loadPluginImportDraft(next), null)
})
