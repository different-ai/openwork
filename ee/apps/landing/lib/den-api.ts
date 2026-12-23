export function denApiUrl() {
  return (process.env.DEN_API_URL?.trim() || "https://api.openworklabs.com").replace(/\/+$/, "");
}
