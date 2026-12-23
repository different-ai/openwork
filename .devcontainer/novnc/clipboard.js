// Loaded by the noVNC viewer in Linux worlds, not the OpenWork app.
import UI from './app/ui.js';

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const focused = () => UI.connected && UI.rfb && !UI.rfb.viewOnly && document.hasFocus() &&
  document.activeElement?.matches('#noVNC_container canvas');
let shortcut;

// noVNC normally cancels the browser's native paste shortcut. Let the browser
// deliver one explicit paste, but don't forward that keystroke to Linux too.
window.addEventListener('keydown', event => {
  if (!event.isTrusted || !focused() || event.altKey || event.ctrlKey === event.metaKey) return;
  if (!(mac ? event.metaKey : event.ctrlKey) || event.code !== 'KeyV') return;
  event.stopImmediatePropagation();
  shortcut = { shift: event.shiftKey, until: performance.now() + 1000 };
}, true);

window.addEventListener('paste', event => {
  if (!event.isTrusted || !focused()) return;
  const text = event.clipboardData?.getData('text/plain');
  if (!text) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const rfb = UI.rfb;
  const shift = shortcut?.shift && performance.now() < shortcut.until;
  shortcut = undefined;
  // noVNC maps the Mac's left and right Command keys to Alt and Super.
  if (mac) {
    rfb.sendKey(0xffe9, 'MetaLeft', false);
    rfb.sendKey(0xffeb, 'MetaRight', false);
  }
  rfb.sendKey(0xffe3, 'ControlLeft', false);
  rfb.sendKey(0xffe4, 'ControlRight', false);
  // The Ubuntu noVNC build uses a byte string with x11vnc. Encode plain text as UTF-8.
  const bytes = new TextEncoder().encode(text);
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 8192) encoded += String.fromCharCode(...bytes.subarray(i, i + 8192));
  rfb.clipboardPasteFrom(encoded);
  // Give x11vnc time to take ownership of the X clipboard before pasting.
  setTimeout(() => {
    if (!focused() || rfb !== UI.rfb) return;
    rfb.sendKey(0xffe3, 'ControlLeft', true);
    if (shift) rfb.sendKey(0xffe1, 'ShiftLeft', true);
    rfb.sendKey(0x76, 'KeyV');
    if (shift) rfb.sendKey(0xffe1, 'ShiftLeft', false);
    rfb.sendKey(0xffe3, 'ControlLeft', false);
  }, 120);
}, true);
