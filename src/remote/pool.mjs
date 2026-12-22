import {readFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {deflateSync,inflateSync} from 'node:zlib'
import {ssh,opt} from './ssh.mjs'

export const server=readFileSync(new URL('./worker.py',import.meta.url),'utf8')
export const offline=()=>Object.assign(Error('SSH 连接中断，需支持 Python 3 和无交互 SSH'),{offline:true})
// One SSH process per host, with a distinct SQLite connection and cancellation
// scope per report. The Python program exits on stdin EOF; no daemon or ports.
const pools=new Map()
const bootstrap=deflateSync(Buffer.from(server)).toString('base64')
const command='python3 -I -u -c "import base64,zlib;exec(zlib.decompress(base64.b64decode(\''+bootstrap+'\')))"'
export function shared(host,connect){
  const poolKey=connect===spawn?host:null
  if(poolKey && pools.has(poolKey))return pools.get(poolKey)
  const child=connect(ssh,[...opt,host,command],{windowsHide:true,stdio:['pipe','pipe','ignore']})
  let next=0,idle,dead=false
  const streams=new Map()
  function shutdown(error=offline()){
    if(dead)return
    dead=true
    clearTimeout(idle)
    if(poolKey)pools.delete(poolKey)
    for(const s of streams.values())s.close(error)
    child.stdin.end()
    if(child.exitCode==null)child.kill()
  }
  child.once('error',()=>shutdown())
  child.once('close',()=>shutdown())
  child.stdin.on('error',()=>shutdown())
  createInterface({input:child.stdout}).on('line',line=>{
    if(dead||!line.startsWith('NSYS1:'))return
    try{
      const content=line[6]==='Z'?inflateSync(Buffer.from(line.slice(7),'base64'),{maxOutputLength:128*1024**2}).toString():line.slice(6)
      const r=JSON.parse(content)
      streams.get(r.sid)?.receive(r,Buffer.byteLength(line)+1)
    }catch{shutdown(Error('SSH 查询响应异常'))}
  })
  const pool={shutdown,attach(stream,meter){
    clearTimeout(idle)
    if(!next)meter.tx+=Buffer.byteLength(command)
    else meter.reused=true
    const sid=++next
    streams.set(sid,stream)
    function send(body){
      if(dead||!streams.has(sid))return
      const raw=JSON.stringify({sid,...body})
      const data=(raw.length>600?'Z'+deflateSync(raw,{level:2}).toString('base64'):raw)+'\n'
      meter.tx+=Buffer.byteLength(data)
      child.stdin.write(data)
    }
    return {send,detach(){
      send({close:true})
      streams.delete(sid)
      if(!dead&&!streams.size){
        if(!poolKey)return shutdown()
        idle=setTimeout(()=>shutdown(),30000)
        idle.unref()
      }
    }}
  }}
  if(poolKey)pools.set(poolKey,pool)
  return pool
}
export function closeSSH(){
  for(const pool of pools.values())pool.shutdown()
}
