import assert from 'node:assert/strict'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { prepareBlankSlateProfile } from '../../apps/desktop/electron/blank-slate-profile.mjs'

const mode = process.argv[2]
const tmp = process.env.T
const changes = ['local-sandbox-runtime', 'managed-desktop-policy']
if (mode === 'prepare') {
  for (const name of changes) {
    const source = readFileSync(resolve('apps/server/src', name+'.ts'), 'utf8')
    writeFileSync(join(tmp, name+'.js'), stripTypeScriptTypes(source, { mode: 'transform' }))
  }
  process.exit(0)
}
assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1')
const profile = prepareBlankSlateProfile({argv:['--blank-slate'], temporaryDirectory:tmp})
const dist = join(realpathSync(join(tmp,"app/resources")), "app.asar/server/dist")
const url = name => pathToFileURL(join(dist, name+'.js')).href
const loaded = new Set()
if (mode === 'after') registerHooks({
  load(id, context, next) {
    const name = changes.find(n => url(n) === id)
    if (!name) return next(id,context)
    loaded.add(name)
    return {format:'module', shortCircuit:true, source:readFileSync(join(tmp,name+'.js'),'utf8')}
  }
})
const { managedDesktopPolicy } = await import(url('managed-desktop-policy'))
const { createSandboxToolsBridge } = await import(url('sandbox-tools-bridge'))
const { serve } = await import(url('serve-node'))
if (mode === 'after') assert.equal(loaded.size, changes.length)
const directory = profile.homePath
const config = {
  host:'127.0.0.1', port:0, token:'client', hostToken:'host', configPath:profile.environment.OPENWORK_SERVER_CONFIG,
  approval:{mode:'auto', timeoutMs:1000}, corsOrigins:[], workspaces:[{id:'ws',path:directory,name:'Example',workspaceType:'local',preset:'starter'}],
  authorizedRoots:[directory], readOnly:false, startedAt:Date.now(), tokenSource:'generated', hostTokenSource:'generated', logFormat:'json', logRequests:false,
}
let wait = 0
const calls = []
const den = await serve({hostname:'127.0.0.1',port:0,fetch:async request=>{
  const path = new URL(request.url).pathname
  calls.push(path)
  if (wait) await delay(wait)
  return Response.json(path === '/v1/org' ? {features:{}} : {agentPermissions:{rules:[]}})
}})
const policy = managedDesktopPolicy(config)
const bridge = await createSandboxToolsBridge(config)
async function status() {
  const response = await fetch(bridge.url, {
    method:'POST',headers:{authorization:'Bearer '+bridge.token,'content-type':'application/json'},
    body:JSON.stringify({operation:'status',directory}),
  })
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),{mode:'off'})
}
try {
  const rows = []
  for(let i=0;i<15;i++){
    const session = {baseUrl:'http://127.0.0.1:'+den.port,orgId:'fixture',token:'local-'+i}
    wait=0
    await policy.setSession(session)
    await Promise.all([policy.current(), policy.mediaUnderstandingEnabled(session)])
    await policy.assertHostExecution()
    calls.length=0
    wait = i%5 === 4 ? 5150 : 600
    const start=performance.now()
    await status()
    await status()
    const elapsed=Math.round(performance.now()-start)
    console.log(JSON.stringify({mode,i,delayPerReadMs:wait,elapsed,reads:calls.length}))
    assert.deepEqual(calls,mode==='before'?['/v1/me/desktop-config','/v1/org']:[])
    rows.push(elapsed)
  }
  rows.sort((a,b)=>a-b)
  console.log(JSON.stringify({mode,platform:process.platform,arch:process.arch,electron:process.versions.electron,n:rows.length,median:rows[7],p90:rows[13],over10:rows.filter(x=>x>=10000).length}))
} finally {
  await bridge.close()
  await policy.clearSession()
  await den.stop()
}
