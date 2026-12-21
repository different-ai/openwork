import { z } from "zod";

export const QUESTION = "question";
export const ASK_WITHOUT_WAITING = "ask_without_waiting";

export const askArgs = z.object({
  questions: z.array(z.object({
    header: z.string().min(1).max(60).describe("A very short label, such as \"Save location\"."),
    question: z.string().min(1).max(1000),
    options: z.array(z.object({ label: z.string().min(1).max(120), description: z.string().max(300).optional() }).strict()).max(8).optional()
      .describe("Choices to pick from, each explained in your message first. Keep labels and descriptions short. The person can always type their own answer."),
    multiple: z.boolean().optional().describe("true lets the person pick more than one option."),
  }).strict()).min(1).max(4),
}).strict();

export const questionWritingGuidance = "Default to acting. Make a reasonable, reversible assumption, state it in your reply, and keep going without asking about it. Ask only if the answer changes what you do, you cannot find it in the conversation or with your tools, and either a wrong guess would be costly or irreversible or you need information or permission only the person can provide. If the person needs to act and you can check the result, give instructions in chat and verify the result yourself. Don't request a reply, even if another agent framed the step as a question. Never collect passwords, keys or other private values in a question; use the sign-in or private-value flow. Never ask to confirm a plan, pick something you can choose, or decide whether to continue. Use a question tool for real blockers; offer optional next steps in plain text at the end, not as questions. Keep one question card open at a time. Batch related decisions; for choices, give 2–4 options with the recommended one first. Explain before you ask: the person sees your chat messages and the question, not tool output or your thinking. In the same reply, before the question, say in a few plain lines what you found, what each choice means and which you recommend, and include any link, code or plan you refer to. Never ask about something you have not shown them, and never name an option, term or plan your reply has not explained. Keep the question and each option short; the explanation belongs in the reply, not in option descriptions.";

export const askDescription = `Collect a necessary answer, not an action. Never use this card to display instructions or wait for an observable result. Keep working on independent parts; use question if nothing useful can continue. This tool returns at once; the answer arrives as a chat message and starts a new turn if yours has ended.\n\n${questionWritingGuidance}`;

export const questionDescription = `Collect a necessary answer, not an action. Use only when nothing useful can continue until the person answers. When the Connection flow applies, follow it exactly; it takes precedence over the rules below.\n\n${questionWritingGuidance}\n\nA "Type your own answer" option is added by default; do not add it yourself. Set multiple: true to allow multiple selections. Add "(Recommended)" to the recommended label unless following the exact Connection options.`;

export function questionToolDefinition(input: { toolID: string }, output: { description: string }) {
  if (input.toolID !== QUESTION) return;
  output.description = questionDescription;
}

export const ASK_FORM = "ask_form";

const formOption = z.object({
  label: z.string().min(1).max(60),
  description: z.string().max(120).optional(),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/).optional().describe("A Lucide icon name, such as \"smartphone\", \"shield-check\" or \"server\"."),
  tone: z.enum(["default", "warning", "danger", "success"]).optional().describe("warning for cost, danger for risk, success for a safe choice. Leave out otherwise."),
}).strict();

const formField = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("choice"),
    question: z.string().min(1).max(300),
    options: z.array(formOption).min(2).max(8),
    multiple: z.boolean().optional(),
    display: z.enum(["list", "cards", "tiles"]).optional().describe("list for plain rows, cards for options with an icon and a short description, tiles for a small set of visual choices."),
  }).strict(),
  z.object({
    kind: z.literal("scale"),
    question: z.string().min(1).max(300),
    min: z.number().int().min(0).max(100), max: z.number().int().min(1).max(100),
    minLabel: z.string().max(40), maxLabel: z.string().max(40),
  }).strict(),
  z.object({ kind: z.literal("date"), question: z.string().min(1).max(300) }).strict(),
  z.object({ kind: z.literal("text"), question: z.string().min(1).max(300), placeholder: z.string().max(80).optional() }).strict(),
]);

export const askFormArgs = z.object({
  title: z.string().min(1).max(40).describe("What the form is about, such as \"Roadmap details\"."),
  fields: z.array(formField).min(1).max(6),
}).strict();

export type AskFormField = z.infer<typeof formField>;

export const askFormDescription = `Use a form only for related blockers that need several answers or structured input (choices, scale, date, or text) while independent work continues. It returns at once; answers arrive as one chat message. Use ask_without_waiting for a single simple blocker, or question if nothing useful can continue.\n\n${questionWritingGuidance}`;

export function formQuestions(form: z.infer<typeof askFormArgs>) {
  return form.fields.map((field) => ({
    header: form.title,
    question: field.kind === "scale" ? `${field.question} (${field.min} = ${field.minLabel}, ${field.max} = ${field.maxLabel})`
      : field.kind === "date" ? `${field.question} (YYYY-MM-DD)` : field.question,
    ...(field.kind === "choice" ? {
      options: field.options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })),
      ...(field.multiple ? { multiple: true } : {}),
    } : {}),
  }));
}
