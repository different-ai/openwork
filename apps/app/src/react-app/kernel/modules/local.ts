export async function runLocalAction(code: string, action: string, text: string) {
  if (text.length > 16_384) throw new Error("Shorten the input to 16,384 characters or fewer.");
  const worker = new Worker(new URL("./local.worker.ts", import.meta.url), { type: "module" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error("The local module could not finish this action."));
      timer = setTimeout(fail, 5_000);
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => typeof data === "string" && data.length <= 32_768 ? resolve(data) : fail();
      worker.postMessage({ code, input: { action, text } });
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
