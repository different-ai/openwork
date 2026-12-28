export function confirmTranscription(getWindow, dialog) {
  return async (clip, signal) => {
    const win = getWindow();
    if (signal.aborted || !win || win.isDestroyed() || !win.isFocused()) return false;
    const price = (clip.priceMicroUsd / 1_000_000).toFixed(6).replace(/(\.\d{2,}?)0+$/, "$1");
    const duration = (Math.ceil(clip.durationMs / 100) / 10).toFixed(1);
    const language = clip.language ? ` (${clip.language})` : "";
    const result = await dialog.showMessageBox(win, {
      type: "question", signal,
      message: `Send ${duration} seconds of audio${language} to ${clip.upstreamOrigin} for $${price} USD?`,
      detail: `${clip.modelId} via ${clip.gatewayOrigin}\nOrganization: ${clip.organizationId}\n\nThe provider may charge even if the transcript doesn’t arrive. You can review the words before sending your message.`,
      buttons: ["Discard", "Send audio"], defaultId: 0, cancelId: 0, noLink: true,
    });
    return result.response === 1 && !signal.aborted && getWindow() === win && !win.isDestroyed();
  };
}
