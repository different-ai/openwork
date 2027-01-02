// Lossless decoding of the three built-in static assets. Only numeric
// classifier tensors and the two audio buffers use this format.
export function unpack(text: string) {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~"
  const digits = new Uint8Array(128)
  for (let n = 0; n < alphabet.length; n++) digits[alphabet.charCodeAt(n)] = n
  const bytes = new Uint8Array(Math.floor((text.length * 4) / 5))
  let written = 0
  for (let i = 0; i < text.length; i += 5) {
    let value = 0
    for (let j = i; j < i + 5; j++) value = value * 85 + (j < text.length ? digits[text.charCodeAt(j)] : 84)
    for (let k = 24; k >= 0 && written < bytes.length; k -= 8) bytes[written++] = value >>> k
  }
  return bytes
}
