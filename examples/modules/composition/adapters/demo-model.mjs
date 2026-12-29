export async function demoModel({ operation, payload }) {
  return { operation, result: payload.text.split(/[.!?]\s/)[0].slice(0, 180), cents: 1 }
}
