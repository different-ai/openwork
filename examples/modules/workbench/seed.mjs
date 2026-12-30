import { sampleInvoice } from "./accounts/invoices.mjs"
import { recordingAPI } from "./review/inbox.mjs"

export async function seed(host, credential) {
  const once = (actor, action, data, request = "example-v1") => host.invoke(credential[actor], action, data, request)
  await once("owner", "projects.create@1", {
    key: "launch", title: "Field visit", members: ["helper", "editor", "reviewer", "timer"],
    cards: [
      { id: "site", title: "Confirm the loading entrance", state: "done" },
      { id: "packing", title: "Share the packing list", state: "todo" },
      { id: "times", title: "Check delivery times", state: "doing" },
    ],
  })
  await once("owner", "sessions.create@1", {
    key: "delivery", customer: "North Studio", participants: ["helper", "editor", "reviewer"],
  })
  await once("owner", "sessions.submit@1", { key: "delivery", text: "Please confirm the delivery window.", via: "send" })
  await once("timer", "invoices.import@1", sampleInvoice)
  await once("helper", "intake.publish@1", recordingAPI)
}

export const firstRecording = {
  event: "arrival", data: { asset: "demo-v1", title: "Project handoff", start: 2, end: 5 },
}
export const handbook = {
  title: "Dispatch handbook", revision: 1, readers: ["owner", "editor"],
  approved: [{ id: "sec-2", text: "Confirm the delivery window before arranging the pickup." }],
  private: "Unpublished notes stay outside search.",
}
