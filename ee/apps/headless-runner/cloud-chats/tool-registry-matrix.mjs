export const matrixOrigins = ["model", "code", "child"]
export const matrixAgents = ["build", "plan"]
export const matrixModes = ["auto", "ask"]

export const permissionMatrix = {
  read:                ["RARA", "RARA", "RARA"],
  glob:                ["RARA", "RARA", "RARA"],
  grep:                ["RARA", "RARA", "RARA"],
  write:               ["RAFF", "RAFF", "RAFF"],
  edit:                ["RAFF", "RAFF", "RAFF"],
  shell:               ["RAFF", "RAFF", "RAFF"],
  cautiousShell:       ["AAFF", "AAFF", "AAFF"],
  cloud_connector_search: ["RRRR", "RRRR", "RRRR"],
  cloud_connector_read:   ["RARA", "RARA", "RARA"],
  cloud_connector_act:    ["AAFF", "AAFF", "FFFF"],
  subagent:            ["RARA", "FFFF", "FFFF"],
  execute:             ["RAFF", "FFFF", "FFFF"],
}
