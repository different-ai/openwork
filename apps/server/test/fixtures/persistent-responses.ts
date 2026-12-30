type Item = Record<string, unknown>;
const astra = "gpt-6.3-astra";

export function events(step: number, output: Item[]) {
  const response = { id: "resp_" + step, object: "response", model: astra, created_at: Math.floor(Date.now() / 1000) };
  let sequence = 0;
  const frame = (type: string, fields: Item) =>
    "event: " + type + "\ndata: " + JSON.stringify({ type, sequence_number: sequence++, ...fields }) + "\n\n";
  let stream = frame("response.created", { response: { ...response, status: "in_progress", output: [] } });
  for (const [output_index, item] of output.entries()) {
    const ref = { output_index, item_id: item.id };
    const partial = item.type === "function_call" ? { arguments: "" } : item.type === "message" ? { content: [] } : {};
    stream += frame("response.output_item.added", { output_index, item: { ...item, ...partial, status: "in_progress" } });
    if (item.type === "function_call") {
      stream += frame("response.function_call_arguments.delta", { ...ref, delta: item.arguments });
      stream += frame("response.function_call_arguments.done", { ...ref, arguments: item.arguments });
    } else if (item.type === "message") {
      stream += frame("response.output_text.delta", { ...ref, content_index: 0, delta: "All done." });
    }
    stream += frame("response.output_item.done", { output_index, item });
  }
  return stream + frame("response.completed", { response: { ...response, status: "completed", output,
    usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 } } });
}
