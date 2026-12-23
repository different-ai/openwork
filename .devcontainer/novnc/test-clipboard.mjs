// Run in a disposable Linux VM. Both Chromium instances use throwaway X displays
// unless --daytona-proof selects an explicitly disposable Daytona desktop (:99).
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/usr/local/lib/node_modules/playwright/index.mjs');
const daytona = process.argv.includes('--daytona-proof');
const children = [];
const browsers = [];
async function display() {
  const child = spawn('Xvfb',['-displayfd','1','-screen','0','1440x960x24','-nolisten','tcp','-ac']);
  children.push(child);
  const lines = createInterface({ input:child.stdout });
  const [number] = await once(lines, 'line', {signal:AbortSignal.timeout(5000)});
  lines.close();
  assert.match(number,/^\d+$/);
  return {...process.env,DISPLAY:`:${number}`};
}
async function start(command, args, env) {
  const child = spawn(command, args, { env, stdio:'ignore' });
  children.push(child);
  await delay(300);
  assert.equal(child.exitCode, null, `${command} did not start`);
}
async function launch(env) {
  const b = await chromium.launch({ executablePath:process.env.CHROME_BIN || '/usr/local/bin/chromium', headless:false,env,args:['--disable-dev-shm-usage','--no-first-run','--disable-gpu','--window-position=0,0','--window-size=1400,920'] });
  browsers.push(b);
  return b.newPage({permissions:['clipboard-write'],viewport:null});
}
try {
  const env = daytona ? {...process.env, DISPLAY:':99'} : await display();
  if (!daytona) {
    await start('openbox',[],env);
    await start('/usr/bin/python3',['/usr/local/lib/openwork-clipboard-owner.py'],env);
    await start('x11vnc',['-localhost','-display',env.DISPLAY,'-forever','-shared','-nopw','-rfbport','15993','-noxdamage'],env);
    await start('websockify',['--web=/usr/share/novnc','127.0.0.1:16083','127.0.0.1:15993'],env);
  }
  const guest = await launch(env);
  await guest.setContent('<textarea autofocus aria-label="Paste test" style="font:24px sans-serif;padding:36px;position:fixed;inset:0;width:100%;height:100%"></textarea>');
  const page = await launch(await display());
  const url = `http://127.0.0.1:${daytona ? 6080 : 16083}/vnc.html?autoconnect=1&resize=scale`;
  await page.goto(url);
  await page.waitForFunction(()=>document.title.includes(' - noVNC'),null,{timeout:10000});
  // x11vnc intentionally waits out display manager startup before claiming selections.
  await delay(11000);
  for(const mac of [false,true]) {
    if(mac) {
      await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}));
      await page.reload();
      await page.waitForFunction(()=>document.title.includes(' - noVNC'),null,{timeout:10000});
    }
    await page.locator('#noVNC_container canvas').click();
    const cdp = await page.context().newCDPSession(page);
    const samples=['direct paste 123','two lines\nplus punctuation: !?', 'Café · 你好 🧪', 'Daytona paste check\n\n1. First draft\n2. Team’s feedback\n3. Final version'];
    for(const sample of samples) {
      await guest.locator('textarea').evaluate(t=>{t.value='';});
      await page.evaluate(text=>navigator.clipboard.writeText(text),sample);
      if(mac) {
        // Linux Chromium needs an explicit native paste command for a Mac modifier.
        await page.keyboard.down('Meta');
        await cdp.send('Input.dispatchKeyEvent',{type:'rawKeyDown',code:'KeyV',key:'v',modifiers:4,commands:['Paste']});
        await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyV',key:'v',modifiers:4});
        await page.keyboard.up('Meta');
      } else await page.keyboard.press('Control+v');
      await guest.waitForFunction(()=>document.querySelector('textarea').value.length>0,null,{timeout:3500});
      await delay(250);
      assert.equal(await guest.locator('textarea').inputValue(),sample);
    }
    console.log(`${mac?'Simulated Mac Cmd':'Ctrl'}+V: pasted plain text, multiline and Unicode exactly once.`);
  }
  if (daytona) await page.screenshot({path:'paste-proof.png'});
} finally {
  for (const b of browsers.reverse()) await b.close();
  for (const c of children.reverse()) c.kill();
}
