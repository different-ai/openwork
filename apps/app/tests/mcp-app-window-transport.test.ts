import { describe, expect, test } from "bun:test";
import { McpAppWindowTransport, type ArtifactHostWindow } from "../src/components/chat/mcp-app-frame";

const origin = "https://sandbox.example";
const message = { jsonrpc: "2.0", method: "ui/notifications/initialized" } as const;

function setup(expectedOrigin = origin) {
  const listeners = new Set<(event: MessageEvent) => void>();
  const sent: unknown[] = [];
  const host = {
    addEventListener: (type: string, listener: (event: MessageEvent) => void) => { if (type === "message") listeners.add(listener); },
    removeEventListener: (type: string, listener: (event: MessageEvent) => void) => { if (type === "message") listeners.delete(listener); },
    __openworkArtifactPostMessage: (...args: unknown[]) => sent.push(args),
  } as unknown as ArtifactHostWindow;
  const frame = { contentWindow: {} } as HTMLIFrameElement;
  return {
    frame, sent,
    transport: new McpAppWindowTransport(host, frame, expectedOrigin),
    deliver: (overrides?: Partial<MessageEvent>) => {
      const event = { isTrusted: true, source: frame.contentWindow, origin, data: message, ...overrides } as MessageEvent;
      for (const receive of listeners) receive(event);
    },
  };
}

describe("artifact window sandbox transport", () => {
  test("listens in the artifact window only to genuine messages from its own sandbox and stops on close", async () => {
    const { transport, deliver } = setup();
    const received: unknown[] = [];
    const errors: Error[] = [];
    transport.onmessage = (value) => received.push(value);
    transport.onerror = (error) => errors.push(error);
    await transport.start();
    deliver({ isTrusted: false });
    deliver({ source: {} as Window });
    deliver({ origin: "https://other.example" });
    deliver({ data: { method: "ui/notifications/sandbox-resource-loaded" } });
    expect(received).toEqual([]);
    deliver({ data: { jsonrpc: "2.0" } });
    expect(errors).toHaveLength(1);
    deliver();
    expect(received).toEqual([message]);
    await transport.close();
    deliver();
    expect(received).toHaveLength(1);
  });

  test("sends from the child host with an exact origin, except for an opaque sandbox", async () => {
    for (const target of [origin, "null"]) {
      const { transport, sent, frame } = setup(target);
      await transport.send(message);
      expect(sent).toEqual([[frame, message, target === "null" ? "*" : origin]]);
    }
  });
});
