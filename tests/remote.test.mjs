import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {parseSSH,matchHost,remoteViewer,download,remoteStat} from '../src/core/remote.mjs'
import {summary} from '../src/main.mjs'
import {activeReportPath,resolveRemoteFile} from '../src/orca/shortcut.mjs'
const run=promisify(execFile)
test('paired runtime requires one connected host and a matching remote root', async () => {
  const hosts = [{kind:'ssh',name:host,id:'abc',connected:true},{kind:'environment',name:host}]
  const query = async args => {
    if (args[0] === 'host') return {hosts}
    if (args[1] === 'show') return {worktree:{hostId:'local'}}
    assert.deepEqual(args,['worktree','list','--environment',host])
    return {worktrees:[{hostId:'local',path:'/home/a'}]}
  }
  const file = parseSSH(uri,[host]).file
  assert.equal(await resolveRemoteFile(file,query),uri)
  await assert.rejects(resolveRemoteFile('/home/ab/c.nsys-rep',query))
  hosts.push({kind:'ssh',name:'other',connected:true})
  await assert.rejects(resolveRemoteFile(file,query))
})
const host='gpu-1'
const uri="ssh://gpu-1/home/a/profile's run.nsys-rep"
test('SSH headers require a matching tab, configured alias and active workspace',()=>{
  const t=parseSSH(uri,[host])
  const tree="0 window Orca\n\t1 sortable profile's run.nsys-rep Close tab\n\t2 button /home/a/ profile's run.nsys-rep"
  assert.equal(activeReportPath(tree),t.file)
  const hosts=[{id:'id1',name:host,kind:'ssh'},{id:'id2',name:'gpu-2',kind:'ssh'}]
  const work={hostId:'ssh:id1',path:'/home/a'}
  assert.equal(matchHost(work,hosts,t.file),host)
  assert.throws(()=>matchHost(work,hosts,'/home/abc/f.nsys-rep'))
  assert.throws(()=>matchHost({...work,hostId:'local'},hosts,t.file))
  assert.throws(()=>parseSSH(uri,[]))
  for(const s of ['ssh://-oProxyCommand/t.nsys-rep','ssh://gpu-1/a/../b.nsys-rep','ssh://gpu-1/a\nb.nsys-rep','ssh://gpu-1/x.txt'])
    assert.throws(()=>parseSSH(s,[host]))
})
test('transfer fingerprints change when the remote file changes',async()=>{
  const t=parseSSH(uri,[host])
  const stat=mark=>remoteStat(t,null,async (cmd,args)=>{
    assert.ok(args.includes('StrictHostKeyChecking=yes'))
    assert.ok(args.at(-1).includes("profile'\\''s run"))
    return {stdout:mark}
  })
  assert.notEqual((await stat('12|1|now|a|2')).key,(await stat('12|1|now|b|2')).key)
  await assert.rejects(stat('NO_REPORT'))
})
const integration=process.env.NSYS_WSL_TEST==='1'
test('WSL integration: Linux SSH command transport, remote SQLite, reconnect and cache invalidation',{skip:!integration},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nsys-remote-test-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  const home=(await run('wsl.exe',['-d','Ubuntu','--exec','wslpath','-a',root])).stdout.trim()
  const linux=(args)=>['-d','Ubuntu','--exec','env','HOME='+home,'sh','-c',args.at(-1)]
  const stat=(cmd,args,opts)=>run('wsl.exe',linux(args),opts)
  const connect=(cmd,args,opts)=>spawn('wsl.exe',linux(args),opts)
  const source=path.join(root,"hello's report.nsys-rep")
  fs.writeFileSync(source,Buffer.from([0,128,255,10]))
  const target=parseSSH('ssh://'+host+'/'+home.slice(1)+"/hello's report.nsys-rep",[host])
  const info=await remoteStat(target,undefined,stat)
  const local=await download(root,info,undefined,()=>{},connect,stat)
  assert.deepEqual(fs.readFileSync(local),fs.readFileSync(source))
  assert.equal(await download(root,info,undefined,()=>{},()=>assert.fail('should reuse cache'),stat),local)
  const dir=path.join(root,'.cache','orca-nsys','v1')
  fs.mkdirSync(dir,{recursive:true})
  const db=new DatabaseSync(path.join(dir,info.key+'.sqlite'))
  db.exec("create table StringIds(id integer primary key,value);insert into StringIds values(1,'gemm');create table CUPTI_ACTIVITY_KIND_KERNEL(start,end,deviceId,streamId,shortName,demangledName,correlationId,globalPid);insert into CUPTI_ACTIVITY_KIND_KERNEL values(10,40,0,7,1,1,8,123);")
  db.close()
  const result=await remoteViewer(root,info,undefined,()=>{},summary,connect)
  t.after(()=>result.viewer.disconnect())
  assert.equal(result.totals.top[0].name,'gemm')
  assert.equal((await result.viewer.range({i:0,l:11,h:31})).rows[0].b,40)
  result.viewer.disconnect()
  assert.equal((await result.viewer.detail({i:0,id:1})).row.title,'gemm')
  assert.equal((await result.viewer.inspect({view:'activity',l:10,h:40})).rows[0].busy,30)
  fs.appendFileSync(source,'changed')
  await assert.rejects(result.viewer.detail({i:0,id:1}),/改变/)
  assert.notEqual((await remoteStat(target,undefined,stat)).key,info.key)
  result.viewer.disconnect()
})
