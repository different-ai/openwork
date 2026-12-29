function stream(items) {
  return new Response(items.map(data => "data: " + JSON.stringify(data) + "\n\n").join(""),
    { headers: { "content-type": "text/event-stream" } })
}

function anthropic(model, text) {
  const message = { id: "msg_preview", type: "message", role: "assistant", model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }
  const events = [
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]
  return new Response(events.map(data => "event: " + data.type + "\ndata: " + JSON.stringify(data) + "\n\n").join(""),
    { headers: { "content-type": "text/event-stream" } })
}

function responses(model, text) {
  const response = { id: "resp_preview", object: "response", model, created_at: Math.floor(Date.now() / 1000),
    status: "in_progress", output: [], error: null, incomplete_details: null }
  const item = { type: "message", id: "msg_preview", role: "assistant", status: "in_progress", content: [] }
  const part = { type: "output_text", text, annotations: [], logprobs: [] }
  const complete = { ...item, status: "completed", content: [part] }
  const index = { output_index: 0, content_index: 0, item_id: item.id }
  const frames = [
    { type: "response.created", response },
    { type: "response.in_progress", response },
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.content_part.added", ...index, part: { ...part, text: "" } },
    { type: "response.output_text.delta", ...index, delta: text, logprobs: [] },
    { type: "response.output_text.done", ...index, text, logprobs: [] },
    { type: "response.content_part.done", ...index, part },
    { type: "response.output_item.done", output_index: 0, item: complete },
    { type: "response.completed", response: { ...response, status: "completed", output: [complete],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 } } } },
  ]
  return stream(frames.map((value, sequence_number) => ({ ...value, sequence_number })))
}

export function extraFrame(id, model) {
  if (id === "anthropic") return anthropic(model, "Received via Messages.")
  if (id === "openai") return responses(model, "Received via Responses.")
  if (id === "google") return stream([{
    candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Received via Generate Content." }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }, modelVersion: model,
  }])
  throw new Error("Unknown provider")
}
