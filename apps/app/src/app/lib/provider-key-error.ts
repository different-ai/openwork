// The native API error shape has metadata but no provider code field.
// Keep only fixed key rejection codes when the response body is absent.
export function providerKeyErrorCode(value: unknown) {
  if (typeof value !== "string" || value.length > 64) return null;
  switch (value.trim().toLowerCase()) {
    case "invalid_api_key": return "invalid_api_key";
    case "expired_api_key":
    case "api_key_expired": return "api_key_expired";
    default: return null;
  }
}
