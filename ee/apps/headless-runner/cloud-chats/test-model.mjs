import { once } from "node:events"
import { createServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"

const model = "local-test"
const readPrompt = /(?:^|\s)read\s+[`"']?(\/shared\/[\w/-]+(?:\.[\w-]+)*)(?=$|[\s`"']|[.,:;!?](?:\s|$))/i
const writePrompt = /^write (\/shared\/[\w/-]+(?:\.[\w-]+)*) with ([\s\S]+)$/
const shellPrompt = /^run( in background)? in \/shared: ([\s\S]+)$/
const maxBodyBytes = 1024 * 1024
const paritySample = ["First sample", " arrives", " before", " the", " final sample."]
const longParitySample = ["One", " two", " three", " four", " five", " six", " seven", " eight", " nine", " ten", " eleven", " twelve."]

function text(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.filter(part => part?.type === "text").map(part => part.text).join("")
}

export function testModelPrompt(content) {
  return text(content)
    .replace(/^You are a subagent spawned by another session\.\n/, "")
    .replace(/\s*Current time \(UTC\): \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "")
}

function completion({ messages, tools }, extend) {
  const latestUser = messages.findLastIndex(message => message?.role === "user")
  const last = messages.at(-1)
  const turn = messages.filter(message => message?.role === "user").length
  const toolCall = (name, input, pause) => ({
    pause,
    delta: { tool_calls: [{ index: 0, id: `call_${name}_${turn}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] },
    finish: "tool_calls",
  })
  if (last?.role === "tool" && latestUser >= 0 && messages.slice(latestUser + 1, -1).some(message =>
    message?.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.some(call =>
      call?.id === last.tool_call_id && ["read", "write", "shell", "cloud_connector_act", "run_script"].includes(call.function?.name)))) {
    return { delta: { content: text(last.content) }, finish: "stop" }
  }

  const prompt = testModelPrompt(messages[latestUser]?.content)
  const notice = [...text(last?.content).matchAll(/<background-result kind="subagent"[\s\S]*?<\/background-result>/g)].map(match => match[0])
  if (notice.length && last?.role !== "tool") return { delta: { content: [...new Set(notice)].join("\n") }, finish: "stop" }
  const slow = /^slow (\d{1,2}): ([\s\S]+)$/.exec(prompt)
  if (slow) return { chunks: ["Working: ", slow[2], " — done."], cadence: Math.min(20, Number(slow[1])) * 1000 / 3, finish: "stop" }
  const steering = /^steer marker: (.+)$/.exec(prompt)
  if (steering) return { delta: { content: `Saw steer: ${steering[1]}` }, finish: "stop" }
  if (prompt === "Queue proof failure") return { refusal: true }

  if (prompt === "Stream the parity sample") return { chunks: paritySample, finish: "stop" }
  if (prompt === "Stream the long parity sample") return { chunks: longParitySample, cadence: 800, finish: "stop" }
  const marker = /^echo exactly this marker:\s*(\S.*)$/is.exec(prompt.trim())
  if (marker) return { delta: { content: marker[1] }, finish: "stop" }
  const offered = name => Array.isArray(tools) && tools.some(tool => tool?.type === "function" && tool.function?.name === name)
  const custom = extend?.({ prompt, offered, toolCall, turn, messages, latestUser })
  if (custom) return custom
  if (["Run the fixture connector action", "Run the fixture connector action twice"].includes(prompt) && offered("cloud_connector_act")) {
    const write = toolCall("cloud_connector_act", { name: "mcp:emc_fixture:create_issue", schemaDigest: `sha256:${"0".repeat(64)}`,
      arguments: { title: "Local connector fixture" } })
    if (prompt.endsWith(" twice")) write.delta.tool_calls.push({ ...write.delta.tool_calls[0], index: 1 })
    return write
  }
  if (prompt === "Queue proof tool boundary" && offered("read")) return toolCall("read", { path: "/shared/notes.txt" }, 5000)
  const script = /^script:\s*([\s\S]+)$/i.exec(prompt)
  if (script && offered("run_script")) return toolCall("run_script", { code: script[1] })
  const delegation = /^delegate:\s*(.+)$/is.exec(prompt)
  if (delegation) {
    if (!offered("subagent")) return { delta: { content: "This task cannot delegate any further." }, finish: "stop" }
    if (last?.role === "tool") {
      const results = messages.slice(latestUser + 1).filter(message => message.role === "tool").map(message => text(message.content))
      return { delta: { content: results.join("\n") }, finish: "stop" }
    }
    const tasks = delegation[1].split(/\s+\|\s+/)
    return {
      delta: { tool_calls: tasks.map((task, index) => ({ index, id: `call_delegate_${turn}_${index}`, type: "function", function: {
        name: "subagent", arguments: JSON.stringify({ agent: "general", description: `Delegated task ${index + 1}`, prompt: task }),
      } })) },
      finish: "tool_calls",
    }
  }
  const write = writePrompt.exec(prompt)
  if (write && offered("write")) return toolCall("write", { path: write[1], content: write[2] })
  const shell = shellPrompt.exec(prompt)
  if (shell && offered("shell")) return toolCall("shell", { command: shell[2], cwd: "/shared", ...(shell[1] ? { background: true } : {}) })
  const read = readPrompt.exec(prompt)
  if (!read) return { delta: { content: `Echo: ${prompt}` }, finish: "stop" }
  if (!offered("read")) return { delta: { content: "The read tool is not available." }, finish: "stop" }
  return toolCall("read", { path: read[1] })
}

function error(response, status, message, headers = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers })
  response.end(JSON.stringify({ error: { message, type: "invalid_request_error" } }))
}

async function serve(request, response, { onRequest, extend }) {
  if (request.url !== "/v1/chat/completions") return error(response, 404, "Unknown model endpoint")
  if (request.method !== "POST") return error(response, 405, "Expected POST", { allow: "POST" })

  let body
  try {
    const chunks = []
    let size = 0
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > maxBodyBytes) return error(response, 413, "Model request is too large", { connection: "close" })
      chunks.push(chunk)
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    return error(response, 400, "Expected a JSON model request")
  }
  if (body?.model !== model) return error(response, 404, "Unknown test model")
  if (body.stream !== true || !Array.isArray(body.messages)) return error(response, 400, "Expected streaming chat messages")

  onRequest?.(body)
  const { delta, chunks, cadence, finish, pause, refusal } = await completion(body, extend)
  if (refusal) {
    await delay(2500)
    return error(response, 400, "Deterministic model refusal")
  }
  const frame = (part, reason) => `data: ${JSON.stringify({
    id: `chatcmpl-local-${body.messages.length}`,
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [{ index: 0, delta: part, finish_reason: reason }],
  })}\n\n`

  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" })
  response.write(frame({ role: "assistant" }, null))
  if (chunks) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    response.once("close", cancel)
    try {
      for (const [index, content] of chunks.entries()) {
        await delay(cadence ?? (index === 0 ? 350 : 650), undefined, { signal: controller.signal })
        if (response.destroyed) return
        response.write(frame({ content }, null))
      }
    } catch (error) {
      if (controller.signal.aborted) return
      throw error
    } finally {
      response.off("close", cancel)
    }
  } else {
    if (pause) await delay(pause)
    if (response.destroyed) return
    if (['Echo: From Desktop', 'Echo: From Web'].includes(delta.content)) await delay(1200)
    response.write(frame(delta, null))
  }
  response.write(frame({}, finish))
  response.end("data: [DONE]\n\n")
}

export async function startTestModel({ port = 0, onRequest, extend } = {}) {
  const server = createServer((request, response) => serve(request, response, { onRequest, extend }))
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())),
  }
}
