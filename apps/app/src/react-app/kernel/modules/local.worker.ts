import { runLocal } from "@openwork/codemode/local";

self.onmessage = async ({ data }) => {
  try {
    self.postMessage(await runLocal(data.code, data.input));
  } catch {
    self.postMessage(null);
  }
};
