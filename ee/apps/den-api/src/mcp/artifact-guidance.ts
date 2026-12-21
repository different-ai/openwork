type SkillReader = "get_skill" | "cloud_skill_get"

export function artifactBuildGuidance(skillReader: SkillReader): string {
  return `To build or change an artifact (a dashboard, tracker, lookup, form, calculator, or other interactive view), read the build-an-app skill with ${skillReader} and follow it. It uses the direct prepare_app, create_app, read_app, and update_app tools, whose presence means artifact building is on; never substitute save_artifact_view, config-object writes, or a local HTML file. Create a Workflow only for a reusable procedure, and an Automation only when the user asks for a schedule.`
}

export function artifactBuildSummary(skillReader: SkillReader): string {
  return `For artifacts, read build-an-app with ${skillReader} and use prepare_app/create_app/read_app/update_app. Open artifacts via their discovered capability.`
}

export const ARTIFACT_OPEN_GUIDANCE = "To open an artifact, execute its kind mcp_app match from search_capabilities. Use the discovered capability for the original artifact."
