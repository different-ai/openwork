export const previewPair = {
  reason: "preview_client_server",
  message: "This client and server pair is for local preview. Before installing, remove the server entry from openwork.json and replace client imports from it. " +
    "Use openwork:workspace for shared records, or declare a service in backend.json with an operator binding. " +
    "Update permissions and review data access, then run openwork extensions review <directory>.",
}

export function installationAdvice(modules: string[]) {
  if (modules.length) return { ...previewPair, modules }
  return {
    reason: "review_required", modules,
    message: "Local preview does not approve an installation. Run openwork extensions review <directory> on each extension source.",
  }
}
