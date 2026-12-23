// Runs in a hidden, isolated Electron process. Never prints or saves the original clipboard.
const { app, BrowserWindow, clipboard, ClipboardItem } = require("electron");
const fixture = "OpenWork paste link verification fixture";
let original;
let window;
let failed = false;

async function run() {
  app.dock?.hide();
  original = await Promise.all((await clipboard.read()).map(async (item) =>
    new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async (type) => [type, await item.getType(type)])))),
  ));
  window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await window.loadURL("data:text/html," + encodeURIComponent('<!doctype html><div contenteditable="true" id="editor">Paste here</div><script>window.pastes=[];document.addEventListener("paste",e=>{e.preventDefault();window.pastes.push({text:e.clipboardData.getData("text/plain"),html:e.clipboardData.getData("text/html"),types:[...e.clipboardData.types]})});document.querySelector("#editor").focus()</script>'));
  await clipboard.write([new ClipboardItem({ "text/plain": fixture, "text/html": `<a href="https://example.com/guide">${fixture}</a>` })]);
  window.webContents.focus();
  const receive = async (count) => {
    return window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const end=Date.now()+3000;const check=()=>{if(window.pastes.length>=${count})resolve(window.pastes[${count - 1}]);else if(Date.now()>end)reject(new Error("Native paste event timed out"));else setTimeout(check,10)};check()})`);
  };
  window.webContents.paste();
  const rich = await receive(1);
  window.webContents.pasteAndMatchStyle();
  const plain = await receive(2);
  process.stdout.write(JSON.stringify({ platform: process.platform, electron: process.versions.electron, rich, plain }) + "\n");
}

app.whenReady().then(run).catch((error) => {
  process.stderr.write(error.message + "\n");
  failed = true;
}).finally(async () => {
  // Do not overwrite something the person copied while the probe was running.
  if (original && await clipboard.readText() === fixture) await clipboard.write(original);
  window?.destroy();
  app.exit(failed ? 1 : 0);
});
