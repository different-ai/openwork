export function cloudConnectorEligible(connection: { kind: string; url: string }) {
  const url = URL.parse(connection.url)
  return connection.kind === "external_mcp" && url?.protocol === "https:" &&
    (!url.port || url.port === "8443") && !url.username && !url.password
}
