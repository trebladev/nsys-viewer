import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {pipeline} from 'node:stream/promises'
import {Transform} from 'node:stream'
import {prepare} from './trace.mjs'

const exec=promisify(execFile)
import {ssh,opt} from '../remote/ssh.mjs'
import {channel} from '../remote/session.mjs'
export {channel}
export {closeSSH,server} from '../remote/pool.mjs'
const digest=s=>createHash('sha256').update(s).digest('hex')
const validAlias=s=>/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(s)
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
export function aliases() {
  try {
    return [...new Set(fs.readFileSync(path.join(os.homedir(),'.ssh','config'),'utf8')
      .split(/\r?\n/).flatMap(s=>/^\s*Host\s+/i.test(s)?s.split('#')[0].trim().split(/\s+/).slice(1):[])
      .filter(validAlias))]
  } catch {return []}
}
export function parseSSH(uri,hosts=aliases()) {
  const m=/^ssh:\/\/([^/]+)(\/[^\x00-\x1f\x7f]+\.nsys-rep)$/i.exec(uri)
  if(!m || !validAlias(m[1]) || !hosts.includes(m[1]) || m[2].startsWith('//') || m[2].split('/').includes('..'))
    throw Error('请使用 ssh://主机别名/绝对路径/报告.nsys-rep，主机必须已在本机 SSH config 中配置。')
  return {host:m[1],file:m[2],uri}
}
export function matchHost(work,hosts,file) {
  const id=String(work?.hostId||'').replace(/^ssh:/,'')
  const list=hosts.filter(h=>h.kind==='ssh' && h.id.replace(/^ssh:/,'')===id)
  if(list.length!==1 || !work.path?.startsWith('/') || !file.startsWith(work.path.replace(/\/+$/,'')+'/'))
    throw Error('无法唯一确定报告所属 SSH 工作区')
  return list[0].name
}
const how='请检查 SSH 密钥、known_hosts 和网络连接'
const describe=e=>e.name==='AbortError'?'已取消传输':/permission denied/i.test(e.stderr||'')?'SSH 认证或文件访问失败':how
export async function remoteStat(target,signal,run=exec) {
  const p=quote(target.file)
  let stdout
  try {
    ;({stdout}=await run(ssh,[...opt,target.host,
      'if test -f '+p+' && test -r '+p+'; then LC_ALL=C stat -Lc "%s|%i|%y|%z|%d" -- '+p+'; else echo NO_REPORT; fi'],
      {signal,windowsHide:true,timeout:30000,maxBuffer:32768}))
  } catch(e){throw Error(describe(e))}
  const mark=stdout.trim().split(/\r?\n/).at(-1)
  const size=Number(mark.split('|')[0])
  if(!Number.isSafeInteger(size)||size<=0||mark.split('|').length!==5)
    throw Error('远端报告不存在、不可读或为空。需要 Linux GNU stat。')
  return {...target,size,mark,key:digest('ssh-v1\0'+target.uri+'\0'+mark)}
}

export async function remoteDigest(t,signal) {
  const {stdout}=await exec(ssh,[...opt,t.host,'sha256sum < '+quote(t.file)],
    {signal,windowsHide:true,timeout:30000,maxBuffer:32768})
  return stdout.trim().split(/\s+/)[0]
}

export async function download(root,t,signal,progress,connect=spawn,statRun=exec) {
  const dir=path.join(root,'ssh-downloads')
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,t.key+'.nsys-rep')
  if(fs.existsSync(file)&&fs.statSync(file).size===t.size){progress('命中 SSH 下载缓存');return file}
  const stat=fs.statfsSync(dir)
  if(stat.bavail*stat.bsize<t.size+128*1024**2)throw Error('本机缓存空间不足')
  const tmp=file+'.'+randomUUID()+'.part'
  const child=connect(ssh,[...opt,t.host,'cat -- '+quote(t.file)],{windowsHide:true,stdio:['ignore','pipe','ignore']})
  const done=new Promise(resolve=>{
    child.once('error',()=>resolve(false))
    child.once('close',code=>resolve(code===0))
  })
  let n=0
  try{
    await pipeline(child.stdout,new Transform({transform(chunk,enc,cb){
      n+=chunk.length
      if(n>t.size)return cb(Error('远端文件已变化或 SSH 输出异常'))
      progress('SSH 下载 '+Math.floor(100*n/t.size)+'% · '+(n/1048576).toFixed(1)+' / '+(t.size/1048576).toFixed(1)+' MiB')
      cb(null,chunk)
    }}),fs.createWriteStream(tmp,{flags:'wx',mode:0o600}),{signal})
    if(!(await done)||n!==t.size)throw Error('SSH 下载中断，请重新加载')
    if((await remoteStat(t,signal,statRun)).key!==t.key)throw Error('传输期间报告已改变，请重新加载')
    if(fs.existsSync(file)&&fs.statSync(file).size===t.size)return file
    fs.renameSync(tmp,file)
    return file
  } finally {
    if(child.exitCode==null)child.kill()
    fs.rmSync(tmp,{force:true})
  }
}

export async function cacheAdmin({host,action,limit}){
  if(!aliases().includes(host)||!['status','limit','clear'].includes(action))throw Error('请选择有效的 SSH 主机和缓存操作')
  const c=channel({host,cache:action,limit})
  try{return (await c.ready()).cache}finally{c.close()}
}
export async function remoteViewer(root,t,signal,progress,summary,connect) {
  const transport=channel(t,signal,progress,connect)
  try{
    const initial=await transport.ready()
    const dir=path.join(root,t.key)
    const meta=path.join(dir,'ssh.json')
    let saved
    if(initial.hit)try{saved=JSON.parse(fs.readFileSync(meta,'utf8'))}catch{}
    const [viewer,totals]=await Promise.all([
      prepare(null,null,progress,saved?.tracks,transport.query,{quantiles:true}),
      saved?.totals||summary(null,transport.query),
    ])
    if(!saved) {
      fs.mkdirSync(dir,{recursive:true})
      const tmp=meta+'.'+randomUUID()
      fs.writeFileSync(tmp,JSON.stringify({uri:t.uri,totals,tracks:viewer.tracks}),{mode:0o600})
      fs.renameSync(tmp,meta)
    }
    viewer.remote=true
    viewer.traffic=transport.traffic
    viewer.disconnect=transport.release
    viewer.dispose=transport.close
    return {viewer,totals,key:t.key,cached:!!saved,transfer:transport.traffic(),source:'SSH 远端解析'}
  }catch(e){transport.close();throw e}
}
