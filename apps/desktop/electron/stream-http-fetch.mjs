export const DESKTOP_STREAM_FETCH_CHANNEL = "openwork:desktop:fetch-stream";
export const DESKTOP_STREAM_LIMIT = 8;

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function watchStreamOwner(owner) {
  const streams = new Set();
  const disconnected = () => {
    for (const stop of streams) stop();
  };
  const navigating = (details, _url, isInPlace, isMainFrame) => {
    if (!(details.isMainFrame ?? isMainFrame) || (details.isSameDocument ?? isInPlace)) return;
    for (const stop of streams) stop("Desktop stream ended on navigation.");
  };
  owner.once("destroyed", disconnected);
  owner.once("render-process-gone", disconnected);
  owner.on("did-start-navigation", navigating);
  return { streams, unwatch() {
    owner.removeListener("destroyed", disconnected);
    owner.removeListener("render-process-gone", disconnected);
    owner.removeListener("did-start-navigation", navigating);
  } };
}

export function createDesktopStreamFetch(fetchImpl) {
  const active = new Map();

  return async (owner, port, rawUrl, init) => {
    const abort = new AbortController();
    let ownerStreams;
    let finished = false;
    let reading = false;
    let reader;

    const finish = (cancelUpstream = true) => {
      if (finished) return;
      finished = true;
      if (ownerStreams) {
        ownerStreams.streams.delete(stop);
        if (ownerStreams.streams.size === 0) {
          ownerStreams.unwatch();
          active.delete(owner);
        }
        port.removeListener("close", disconnected);
        port.removeListener("message", pull);
      }
      if (cancelUpstream) {
        abort.abort();
        if (reader) void reader.cancel().catch(() => undefined);
      }
      reader?.releaseLock();
      port.close();
    };

    const fail = (message) => {
      if (finished) return;
      try {
        port.postMessage({ type: "error", message });
      } catch {
      } finally {
        finish();
      }
    };
    const disconnected = () => finish();
    const stop = (message) => message ? fail(message) : finish();
    const pull = async ({ data }) => {
      if (data !== "pull" || finished || reading || !reader) return;
      reading = true;
      try {
        const chunk = await reader.read();
        if (finished) return;
        if (chunk.done) {
          port.postMessage({ type: "end" });
          finish(false);
        } else {
          port.postMessage({ type: "chunk", bytes: chunk.value.slice() });
        }
      } catch {
        fail("Desktop stream was interrupted.");
      } finally {
        reading = false;
      }
    };

    try {
      const url = new URL(typeof rawUrl === "string" ? rawUrl.trim() : "");
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
        fail("Desktop streaming requires an HTTP(S) URL without credentials.");
        return;
      }
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const acceptsEvents = headers.get("accept")?.split(",").some((mediaType) =>
        mediaType.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream");
      const acceptsFrames = headers.get("accept") === "application/vnd.openwork.frames" &&
        /\/v1\/org\/extensions\/[a-z][a-z0-9-]{0,63}\/[1-9][0-9]{0,9}\/[a-f0-9]{64}\/frames$/.test(url.pathname);
      if (typeof method !== "string" || method.toUpperCase() !== "GET" || (!acceptsEvents && !acceptsFrames) || init?.body != null) {
        fail("Desktop streaming requires a GET for events or an extension frame stream.");
        return;
      }
      const existing = active.get(owner);
      if (existing?.streams.size >= DESKTOP_STREAM_LIMIT) {
        fail("Too many streams are open in this Desktop window.");
        return;
      }
      ownerStreams = existing ?? watchStreamOwner(owner);
      if (!existing) active.set(owner, ownerStreams);
      ownerStreams.streams.add(stop);
      port.on("close", disconnected);
      port.on("message", pull);
      port.start();
      const response = await fetchImpl(url.href, {
        method: "GET", headers, credentials: "omit", cache: "no-store", redirect: "error", signal: abort.signal,
      });
      if (finished) {
        void response.body?.cancel().catch(() => undefined);
        return;
      }
      reader = response.body?.getReader();
      if (response.redirected || redirectStatuses.has(response.status)) {
        fail("Desktop stream redirects are not allowed.");
        return;
      }
      port.postMessage({
        type: "headers",
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
        hasBody: reader !== undefined,
      });
      if (!reader) finish(false);
    } catch {
      fail("Desktop stream could not connect.");
    }
  };
}
