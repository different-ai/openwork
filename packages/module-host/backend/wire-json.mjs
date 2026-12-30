// JSON.parse keeps only the last value for duplicate keys. Count member separators
// outside strings and compare with the number of surviving object properties.
export function parseJSON(text) {
  let members = 0, quoted = false
  const result = JSON.parse(text, (_key, value) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) members += Object.keys(value).length
    return value
  })
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++
    else if (text[i] === '"') quoted = !quoted
    else if (!quoted && text[i] === ":") members--
  }
  if (members !== 0) throw new TypeError()
  return result
}
