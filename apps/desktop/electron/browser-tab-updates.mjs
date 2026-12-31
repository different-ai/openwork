export function createBrowserTabUpdates(publish) {
  const metadata = new WeakMap();
  let timer;

  function read(contents, fresh = false) {
    const cached = metadata.get(contents);
    if (cached && !fresh) return cached;
    const current = {
      url: contents.getURL(),
      title: contents.getTitle(),
      isLoading: contents.isLoading(),
      canGoBack: contents.canGoBack(),
      canGoForward: contents.canGoForward(),
    };
    metadata.set(contents, current);
    return current;
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    publish();
  }

  function schedule(contents) {
    metadata.delete(contents);
    timer ??= setTimeout(flush, 16);
  }

  return { read, flush, schedule };
}
