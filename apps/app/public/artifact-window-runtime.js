// Runs in the pop-out document so the sandbox receives messages from its
// actual parent, not the opener that owns the React tree.
window.__openworkArtifactPostMessage = (frame, message, origin) => {
  if (frame.ownerDocument !== document || !frame.isConnected) return;
  frame.contentWindow?.postMessage(message, origin);
};
