import { afterEach, expect, test } from "bun:test";
import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter";

const sessionID = "ses_search";
const consent = {
  id: "frm_consent",
  sessionID,
  title: "Web Search",
  metadata: { kind: "websearch.provider" },
  fields: [{
    key: "choice",
    description: "Allow OpenCode to search the web for up-to-date information?",
    required: true,
    type: "string",
    custom: false,
    options: [
      { value: "allow", label: "Allow search via Exa, Parallel" },
      { value: "choose", label: "Choose another provider" },
      { value: "disable", label: "Disable web search" },
    ],
  }],
};
const provider = {
  ...consent,
  id: "frm_provider",
  title: "Choose a web search provider",
  fields: [{ key: "provider", description: "Choose a provider for web search.", required: true, type: "string", custom: false, options: [{ value: "exa", label: "Exa" }] }],
};
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function engine(form: typeof consent | typeof provider) {
  const replies: unknown[] = [];
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.method === "POST") {
      replies.push(await request.json());
      return new Response(null, { status: 204 });
    }
    return Response.json({ data: new URL(request.url).pathname.endsWith("/form") ? [form] : form });
  }, { preconnect: originalFetch.preconnect });
  return { replies, client: createClientV2("https://fixture.invalid/opencode2", "/work", {}) };
}

test("the engine's web search request reaches the chat as a question", () => {
  const events = translateV2Event({ type: "form.created", properties: { form: consent } }, createV2EventTranslationState());
  expect(events).toEqual([{ type: "question.asked", properties: {
    id: "frm_consent",
    sessionID,
    questions: [{
      header: "Web search",
      question: "Allow OpenWork to search the web for up-to-date information?",
      options: [
        { label: "Allow web search", description: "Searches go through Exa, Parallel." },
        { label: "Choose a search service", description: "" },
        { label: "Turn off web search", description: "" },
      ],
      multiple: false,
      custom: false,
    }],
  } }]);
});

test("the chosen answer goes back to the engine as the value it offered", async () => {
  const first = engine(consent);
  await first.client.question.reply({ requestID: consent.id, sessionID, answers: [["Allow web search"]] });
  expect(first.replies).toEqual([{ answer: { choice: "allow" } }]);

  const second = engine(provider);
  await second.client.question.reply({ requestID: provider.id, sessionID, answers: [["Exa"]] });
  expect(second.replies).toEqual([{ answer: { provider: "exa" } }]);
});

test("forms the chat cannot answer stay out of it", () => {
  const form = { ...consent, metadata: { kind: "something.else" } };
  expect(translateV2Event({ type: "form.created", properties: { form } }, createV2EventTranslationState())).toBeNull();
});
