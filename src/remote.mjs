import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {pipeline} from 'node:stream/promises'
import {Transform} from 'node:stream'
import {createInterface} from 'node:readline'
import {prepare} from './trace.mjs'

const exec=promisify(execFile)
const ssh=process.platform==='win32'?path.join(process.env.SystemRoot||'C:/Windows','System32','OpenSSH','ssh.exe'):'ssh'
const opt=['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',
  '-o','ClearAllForwardings=yes','-o','ConnectTimeout=12','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3']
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

// Fixed program sent over SSH, JSON on stdin, no listening socket or installed daemon.
export const server=String.raw`
import os,sys,sqlite3,json,subprocess,shutil,glob,tempfile,re,fcntl,time
from pathlib import Path
def send(**data):
    print("NSYS1:"+json.dumps(data,separators=(',',':'),ensure_ascii=True,allow_nan=False),flush=True)
def convert(x):
    if isinstance(x,bytes):return None
    if isinstance(x,int) and abs(x)>9007199254740991:return str(x)
    return x
def mark(p):
    s=p.stat()
    return (s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def version(p):
    try:
        s=subprocess.check_output([p,'--version'],timeout=8,stderr=subprocess.DEVNULL).decode()
        return tuple(map(int,re.search(r'\d+\.\d+\.\d+',s).group().split('.')))
    except Exception:return (0,)
def setup(data):
    p=Path(data['file'])
    if not p.is_absolute() or not p.is_file() or p.suffix.lower()!='.nsys-rep':raise ValueError('远端文件不可用')
    if not re.fullmatch('[a-f0-9]{64}',data['key']):raise ValueError('缓存标识无效')
    os.umask(0o077)
    root=Path.home()/'.cache'/'orca-nsys'/'v1'
    root.mkdir(parents=True,exist_ok=True,mode=0o700)
    before=mark(p)
    if before[1]!=data['size'] or (data.get('mark') and str(before[0])!=data['mark'].split('|')[1]):raise ValueError('报告已变化，请重新加载')
    db=root/(data['key']+'.sqlite')
    with open(root/(data['key']+'.lock'),'a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if not db.exists():
            bins=[shutil.which('nsys')]+glob.glob('/usr/local/cuda*/bin/nsys')+glob.glob('/opt/nvidia/nsight-systems*/bin/nsys')
            bins=set(os.path.realpath(b) for b in bins if b and os.access(b,os.X_OK))
            if not bins:raise ValueError('远端没有找到 nsys')
            if shutil.disk_usage(root).free < max(2**30, before[1]*6)+2**30:raise ValueError('远端导出缓存空间不足')
            exe=max(bins,key=version)
            send(state='远端 nsys 导出 SQLite · '+'.'.join(map(str,version(exe))))
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                out=Path(tmp)/'trace.sqlite'
                process=subprocess.Popen([exe,'export','-t','sqlite','-o',str(out),str(p)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL)
                try:
                    import select
                    start=time.monotonic()
                    while process.poll() is None:
                        if time.monotonic()-start>1200:raise ValueError('远端导出超时')
                        if select.select([sys.stdin],[],[],0.4)[0]:raise ValueError('远端导出取消')
                    if process.returncode or not out.is_file():raise ValueError('远端导出失败，请检查 nsys 版本或报告完整性')
                    if mark(p)!=before:raise ValueError('导出期间文件已变化，请重试')
                    out.replace(db)
                finally:
                    if process.poll() is None:process.terminate();process.wait()
    con=sqlite3.connect(str(db),timeout=60)
    con.row_factory=sqlite3.Row
    con.execute('PRAGMA trusted_schema=OFF')
    con.execute('PRAGMA cache_size=-32768')
    return con,p,before
try:
    con,p,before=setup(json.loads(sys.stdin.readline()))
    send(ready=True)
except Exception as error:
    send(error=str(error)[:220])
    sys.exit(1)
for line in sys.stdin:
    try:
        req=json.loads(line)
        if mark(p)!=before:raise ValueError('远端报告已改变，请重新加载')
        sql=req['sql']
        index=sql.lower().startswith('create index if not exists ')
        if not index and not re.match(r'^\s*(select\b|with\b|pragma table_info\()',sql,re.I):raise ValueError('未知查询')
        con.execute('pragma query_only='+('OFF' if index else 'ON'))
        rows=[]
        for row in con.execute(sql):
            rows.append({k:convert(row[k]) for k in row.keys()})
            if len(rows)>40000:raise ValueError('结果过大，请缩小范围')
        if index:con.commit()
        send(id=req['id'],rows=rows)
    except Exception as e:
        send(id=req.get('id'),error=str(e)[:200])
`

const offline=()=>Object.assign(Error('SSH 连接中断，需支持 Python 3 和无交互 SSH'),{offline:true})
export function channel(t,signal,progress=()=>{},connect=spawn) {
  let active,seq=0
  const code=Buffer.from(server).toString('base64')
  const command='python3 -I -u -c "import base64;exec(base64.b64decode(\''+code+'\'))"'
  function launch() {
    signal?.throwIfAborted()
    const child=connect(ssh,[...opt,t.host,command],{windowsHide:true,stdio:['pipe','pipe','ignore']})
    let ok,fail,closed=false,idle
    const ready=new Promise((resolve,reject)=>{ok=resolve;fail=reject})
    const pending=new Map()
    function schedule(){
      clearTimeout(idle)
      if(!pending.size)idle=setTimeout(()=>close(),120000)
      idle?.unref()
    }
    const timer=setTimeout(()=>close(Error('远程准备超时')),1250000)
    const cancel=()=>close(Error('已取消'))
    function close(reason=offline()){
      if(closed)return
      closed=true
      clearTimeout(timer)
      clearTimeout(idle)
      signal?.removeEventListener('abort',cancel)
      if(active?.child===child)active=null
      fail(reason)
      for(const p of pending.values()){clearTimeout(p.timeout);p.reject(reason)}
      pending.clear()
      child.stdin.end()
      if(child.exitCode==null)child.kill()
    }
    child.once('error',()=>close())
    child.once('close',()=>close())
    child.stdin.on('error',()=>close())
    signal?.addEventListener('abort',cancel,{once:true})
    createInterface({input:child.stdout}).on('line',line=>{
      if(!line.startsWith('NSYS1:')||closed)return
      let r
      try{r=JSON.parse(line.slice(6))}catch{return close(Error('SSH 查询响应异常'))}
      if(r.state)return progress(r.state)
      if(r.ready){clearTimeout(timer);ok();schedule();return}
      const p=pending.get(r.id)
      if(!p)return close(Error(r.error||'远端初始化失败'))
      clearTimeout(p.timeout)
      pending.delete(r.id)
      schedule()
      if(r.error)p.reject(Error(r.error))
      else p.resolve(r.rows)
    })
    child.stdin.write(JSON.stringify({file:t.file,key:t.key,size:t.size,mark:t.mark})+'\n')
    async function ask(sql,abort){
      await ready
      abort?.throwIfAborted()
      if(closed)throw offline()
      clearTimeout(idle)
      return new Promise((resolve,reject)=>{
        const id=++seq
        const timeout=setTimeout(()=>close(Error('SSH 查询超时')),115000)
        pending.set(id,{resolve,reject,timeout})
        child.stdin.write(JSON.stringify({id,sql})+'\n')
      })
    }
    return {child,ready,ask,close}
  }
  let reconnecting
  async function ensure(){
    if(active)return active
    if(!reconnecting)reconnecting=(async()=>{
      if(seq && connect===spawn && (await remoteStat(t,signal)).key!==t.key)
        throw Error('远端报告已改变，请重新加载')
      return active??=launch()
    })().finally(()=>{reconnecting=null})
    return reconnecting
  }
  return {
    async query(sql,abort){
      for(let attempt=0;;attempt++){
        try{return await (await ensure()).ask(sql,abort)}
        catch(e){
          if(!e.offline||attempt||signal?.aborted||abort?.aborted)throw e
          progress('SSH 重新连接')
        }
      }
    },
    close(){active?.close()}
  }
}
export async function remoteViewer(root,t,signal,progress,summary,connect) {
  const transport=channel(t,signal,progress,connect)
  try{
    const dir=path.join(root,t.key)
    const meta=path.join(dir,'ssh.json')
    let saved
    try{saved=JSON.parse(fs.readFileSync(meta,'utf8'))}catch{}
    const viewer=await prepare(null,null,progress,saved?.tracks,transport.query)
    progress('远端统计 Kernel')
    const totals=saved?.totals||await summary(null,transport.query)
    if(!saved) {
      fs.mkdirSync(dir,{recursive:true})
      const tmp=meta+'.'+randomUUID()
      fs.writeFileSync(tmp,JSON.stringify({uri:t.uri,totals,tracks:viewer.tracks}),{mode:0o600})
      fs.renameSync(tmp,meta)
    }
    viewer.remote=true
    viewer.disconnect=transport.close
    return {viewer,totals,key:t.key,cached:!!saved,source:'SSH 远端解析'}
  }catch(e){transport.close();throw e}
}
