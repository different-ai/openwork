import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { join, resolve, basename } from 'node:path'
import { readFileSync, existsSync, copyFileSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const { prepareBlankSlateProfile } = await import(pathToFileURL(resolve('apps/desktop/electron/blank-slate-profile.mjs')))
const root = process.argv[2]
const win = process.platform === 'win32'
const binary = join(root,win?'OpenWork.exe':'MacOS/Electron')
const resources = join(root,win?'resources':'Resources')
const dist = join(resources,'app.asar.unpacked/server/dist')
const archive = join(dist,readdirSync(dist).find(x=>x.startsWith('opencode-plugin-deps-') && x.endsWith('.tgz')))
const tmp = resolve(process.env.T)
assert.ok(win && process.env.GITHUB_ACTIONS === 'true' && resolve(root) === join(tmp,'app'))
const {buildOpencodePluginDeps}=await import(pathToFileURL(resolve('apps/server/scripts/build-opencode-plugin-deps.mjs')))
assert.equal(basename(archive),'opencode-plugin-deps-1.18.33.tgz')
copyFileSync(archive,join(tmp,'before.tgz'))
copyFileSync('constants.json',join(tmp,'constants.json'))
const out = await buildOpencodePluginDeps(join(tmp,'apps/server'),{desktop:true,runCommand(command,args,cwd){
  if(args[0]==='install')execFileSync('tar',['-xzf',archive],{cwd})
  else execFileSync(command,args,{cwd})
}})
copyFileSync(out,join(tmp,'after.tgz'))
for (const file of [archive,out]) {
  const files=execFileSync('tar',['-tzf',file],{encoding:'utf8'}).split(/\r?\n/).filter(p=>p&&!p.endsWith('/'))
  console.log('Entries',files.length)
}

const sleep = ms=>wait(ms)
function getJson(path) {try{return JSON.parse(readFileSync(path,'utf8'))}catch{}}
async function connect(port) {
  const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
  const page = pages.find(p=>p.type==='page' && p.url.startsWith('file:')) || pages.find(p=>p.type==='page')
  if(!page) return
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await once(socket,'open')
  let id = 0
  function send(method,params={}) {
    const req = ++id
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>reject(Error('CDP timeout')),15000)
      function read(event){
        const msg=JSON.parse(event.data)
        if (msg.id!==req) return
        clearTimeout(timer)
        socket.removeEventListener('message',read)
        resolve(msg.result)
      }
      socket.addEventListener('message',read)
      socket.send(JSON.stringify({id:req,method,params}))
    })
  }
  return {socket,send,eval:async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}))?.result?.value}
}
async function run(profile, variant, boot) {
  const portServer=createServer().listen(0,'127.0.0.1')
  await once(portServer,'listening')
  const port=portServer.address().port
  portServer.close()
  const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(path|systemroot|windir|temp|tmp|tmpdir|pathext|comspec|lang|os|programfiles|programdata|public|systemdrive|commonprogramfiles)$/i.test(key))), ...profile.environment,
    OPENWORK_AUTOMATION_RUNNER:'off',OPENWORK_DESKTOP_DISABLE_WORKSPACE_RECOVERY:'1',OPENWORK_ELECTRON_DISABLE_PROTOCOL_REGISTRATION:'1',OPENWORK_ELECTRON_USE_MOCK_KEYCHAIN:'1',OPENWORK_ELECTRON_REMOTE_DEBUG_PORT:String(port),
    OPENWORK_CONFIG_DIR:join(profile.rootPath,'openwork/config'),OPENCODE_TEST_HOME:profile.homePath,
    OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',npm_config_registry:'http://127.0.0.1:1',npm_config_fetch_retries:'0',
    OPENWORK_ELECTRON_APP_IDENTIFIER:'com.openwork.test.launch'+port,OPENWORK_DISABLE_FREE_INFERENCE:'1',
    HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1',
  }
  delete env.OPENCODE_CONFIG_DIR
  const start=Date.now()
  const child=spawn(binary,['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=localhost;127.0.0.1'],{cwd:profile.homePath,env,stdio:'ignore'})
  const exit=once(child,'exit')
  let cdp
  const row={variant,boot}
  const log=join(profile.userDataPath,'logs/desktop-startup.log')
  try {
    const editor='document.querySelector(\'[data-lexical-editor="true"][contenteditable="true"]\')'
    while(Date.now()-start<90000){
      assert.equal(child.signalCode,null);assert.equal(child.exitCode,null,'app exited')
      const analytics = getJson(join(profile.userDataPath,'analytics.v1.json'))
      const ready=analytics?.events?.find(e=>e.event==='startup_ready'&&e.properties.launch_id===analytics.marker?.id)
      if(ready)row.ready=Date.parse(ready.timestamp)-start
      cdp??=await connect(port).catch(()=>null)
      if (cdp) {
        if(!row.editable && await cdp.eval('!!'+editor+'?.getClientRects().length && !document.querySelector(\'[aria-modal="true"]\')')){
          row.editable=Date.now()-start
        }
        if(row.editable && !row.input && await cdp.eval('(()=>{const e='+editor+';e.focus();return document.activeElement===e})()')){
          await cdp.send('Input.insertText',{text:'Launch probe'})
          if(await cdp.eval(editor+'?.innerText.includes("Launch probe")'))row.input=Date.now()-start
        }
        if (row.input && !row.send && await cdp.eval('!!document.querySelector(\'button[aria-label="Run task"]:enabled\')'))row.send=Date.now()-start
        if(row.input && row.ready && row.send) break
        if(row.ready && Date.now()-start>row.ready+3500) break
        if (row.input && !row.ready && Date.now()-start>25000) {
          break
        }
      }
      await sleep(80)
    }
    if(row.input) {
      await cdp.eval('(()=>{const e='+editor+';e?.focus(); document.execCommand("selectAll");document.execCommand("delete")})()')
    }
    return row
  } finally {
    if(existsSync(log)){
      const phases=readFileSync(log,'utf8').trim().split('\n').map(JSON.parse).filter(p=>p.pid===child.pid && p.event==='end')
      for (const {phase,durationMs,status} of phases) (row[phase]??=[]).push(status==='ok'?durationMs:'failed')
    }
    console.log(JSON.stringify(row))
    if(cdp) await cdp.eval('setTimeout(()=>window.close(),30);true').catch(()=>{})
    cdp?.socket.close()
    await Promise.race([exit,sleep(4500)])
    if(child.exitCode===null && child.signalCode===null) {
      if(win) execFileSync('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'})
      else child.kill('SIGTERM')
    }
    await exit
    await sleep(500)
  }
}
const rows=[]
for(let i=0;i<Number(process.argv[3]||1);i++){
 for(const variant of (i%2?['after','before']:['before','after'])){
   const profile=prepareBlankSlateProfile({argv:['--blank-slate'],env:{}})
   try{
      copyFileSync(join(process.env.T,variant+'.tgz'),archive)
      for(const boot of ['cold','warm']){
        const row=await run(profile,variant,boot)
        rows.push(row)
      }
   }finally{await rm(profile.rootPath,{recursive:true,force:true,maxRetries:5,retryDelay:200})}
 }
}
copyFileSync(join(tmp,'after.tgz'),archive)
for(const boot of ['cold','warm'])for(const variant of ['before','after']){
  const group=rows.filter(r=>r.variant===variant&&r.boot===boot)
  for(const metric of ['ready','input','send','runtime.start','server.start','engine.v1.serve','engine.v2.serve','plugin-deps.extract']){
    const values=group.map(r=>Array.isArray(r[metric])?r[metric].reduce((a,b)=>a+b,0):r[metric]).filter(Number.isFinite).sort((a,b)=>a-b)
    console.log(boot,variant,metric,'n',values.length,'median',values[Math.ceil(values.length*.5)-1],'p90',values[Math.ceil(values.length*.9)-1])
  }
}
for(const row of rows) {
  assert.ok(row.ready && row.input && Number.isFinite(row['runtime.start']?.[0]))
  assert.equal(row['plugin-deps.extract']?.length||0,row.boot==='cold'?2:0)
}
