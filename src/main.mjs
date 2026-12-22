import {viewerStore} from './core/viewer-store.mjs'
import {createJobs} from './core/jobs.mjs'
import {registerViewport} from './core/prefetch.mjs'
import fs from 'node:fs'
import {cacheAdmin,closeSSH,aliases,parseSSH,remoteStat,remoteDigest,remoteViewer} from './core/remote.mjs'
import { reportKey } from './core/cache.mjs'
import { closeReaders } from './core/sqlite.mjs'
import { startAutoPreview } from './orca/auto.mjs'
import { registerShortcut, activeReportPath, readActiveReport, resolveRemoteFile } from './orca/shortcut.mjs'
import { prepare } from './core/trace.mjs'
import path from 'node:path'
import os from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
function tools() {
  const dir = path.join(
    process.env.ProgramFiles || process.env.PROGRAMFILES || 'C:/Program Files',
    'NVIDIA Corporation',
  )
  for (const name of fs
    .readdirSync(dir)
    .filter((n) => /^Nsight Systems [\d.]+$/.test(n))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
    const root = path.join(dir, name)
    const cli = path.join(root, 'target-windows-x64')
    const t = {
      exporter: path.join(cli, 'nsys.exe'),
      sql: path.join(cli, 'sqlite3.exe'),
      ui: path.join(root, 'host-windows-x64', 'nsys-ui.exe'),
    }
    if (Object.values(t).every((f) => fs.existsSync(f))) return t
  }
  throw Error('未找到完整的 Windows Nsight Systems 安装')
}
export function report(p) {
  const file = String(p || '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
  if (!/^[a-z]:[\\/]/i.test(file) || !file.toLowerCase().endsWith('.nsys-rep'))
    throw Error('请输入本机 .nsys-rep 文件的绝对路径')
  if (!fs.statSync(file).isFile()) throw Error('文件不存在')
  return file
}
export async function summary(db, remote) {
  async function query(q) {
    if(remote)return remote(q)
    const {sql}=tools()
    const { stdout } = await run(sql, ['-batch', '-readonly', '-json', db, q], {
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 4194304,
    })
    return JSON.parse(stdout.trim() || '[]')
  }
  const k = 'CUPTI_ACTIVITY_KIND_KERNEL'
  if (!(await query("select 1 from sqlite_master where type='table' and name='" + k + "'")).length)
    return { empty: true }
  const [s] = await query(
    'select min(start) a,max(end) b,count(*) n,sum(end-start) total from ' + k,
  )
  if (!s.n) return { empty: true }
  const top = await query(
    'with t as (select shortName,count(*) calls,sum(end-start) ns from ' +
      k +
      ' group by shortName order by ns desc limit 15) select substr(coalesce(value,shortName),1,200) name,calls,ns from t left join StringIds on id=shortName order by ns desc',
  )
  const bins = await query(
    'select min(95,cast((start-(' +
      Number(s.a) +
      '))*96.0/' +
      Math.max(1, s.b - s.a) +
      ' as integer)) i,sum(end-start) ns,count(*) n from ' +
      k +
      ' group by 1 order by 1',
  )
  return { ...s, top, bins }
}
let stopPreview,stopTransfers
export async function deactivate() {
  stopPreview?.()
  stopTransfers?.()
  closeSSH()
  await closeReaders()
}
export default function activate(orca) {
  const root = path.join(os.homedir(), 'AppData', 'Local', 'OrcaNsys', 'v3')
  fs.mkdirSync(root, { recursive: true })
  const validate = file => file?.startsWith('ssh://') ? parseSSH(file).uri : report(file)
  const preview = registerShortcut(orca, root, validate)
  stopPreview = startAutoPreview(orca, root, preview)
  registerViewer(orca, root, validate)
}

export function registerViewer(host, root, validate) {
  const restored=viewerStore(async key=>{
    if (!/^[a-f0-9]{64}$/.test(String(key))) throw Error('请重新加载报告')
    const dir=path.join(root,key)
    const meta=path.join(dir,'ssh.json')
    if(fs.existsSync(meta)){
      const {uri}=JSON.parse(fs.readFileSync(meta,'utf8'))
      const target={...parseSSH(uri),key}
      return (await remoteViewer(root,target,lifetime.signal,()=>{},summary)).viewer
    }
    const saved=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'))
    return prepare(tools().sql,path.join(dir,'trace.sqlite'),()=>{},saved.tracks)
  })
  const {jobs,load}=createJobs(root,tools,report,summary,restored)
  const lifetime=new AbortController()
  stopTransfers=()=>{
    stopViewport()
    lifetime.abort()
    for(const j of jobs.values())j.controller.abort()
    restored.close()
  }
  const handle = (key, fn) =>
    host.panels.handle(key, async (input, context) => {
      try {
        return await fn(input, context)
      } catch (e) {
        return { error: String(e.message).slice(-450) }
      }
    })
  function clean(id) {
    const j = jobs.get(id)
    if (!j) return
    jobs.delete(id)
    fs.rmSync(j.dir, { force: true, recursive: true, maxRetries: 3 })
  }
  handle('pick', async () => {
    const picker = path.join(
      process.env.SystemRoot || 'C:/Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const script = [
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d=New-Object System.Windows.Forms.OpenFileDialog',
      '$d.Filter="Nsight Systems (*.nsys-rep)|*.nsys-rep"',
      '$d.RestoreDirectory=$true',
      'if($d.ShowDialog() -eq "OK"){[Console]::WriteLine($d.FileName)}',
      '$d.Dispose()',
    ].join(';')
    const { stdout } = await run(picker, ['-NoProfile', '-STA', '-Command', script], {
      windowsHide: true,
      timeout: 115000,
    })
    return { file: stdout.trim() }
  })
  // Only bind the foreground path to this document if their contents agree.
  handle('documentSource', async ({digest, size}) => {
    if (!/^[a-f0-9]{64}$/.test(digest) || !(size > 0 && size <= 64 * 1024 ** 2)) return {}
    const header = activeReportPath(await readActiveReport())
    if(!header)return {}
    if(header.startsWith('/')){
      try{
        const file=validate(await resolveRemoteFile(header))
        const signal=AbortSignal.timeout(30000)
        const target=await remoteStat(parseSSH(file),signal)
        if(target.size!==size || await remoteDigest(target,signal)!==digest)
          throw Error('SSH 报告已变化，无法匹配当前标签')
        return {file}
      }catch(e){return {sshError:e.message+' · 请使用 SSH 入口指定远端报告'}}
    }
    const file=validate(header)
    if (fs.statSync(file).size!==size || await reportKey(root,file)!==digest) return {}
    return {file}
  })
  handle('remoteCache',cacheAdmin)
  handle('sshAliases',()=>({hosts:aliases()}))
  handle('cancelSSH',({id})=>{
    const j=jobs.get(id)
    if(j?.remote && j.state!=='done') j.controller.abort()
    return {ok:true}
  })
  handle('begin', ({ file, mode }, context) => {
    const copyReport = mode==='download' && context?.copyReport
    const src = file && !copyReport ? validate(file) : null
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-nsys-'))
    const id = path.basename(dir)
    jobs.set(id, {
      dir,
      copyReport,
      src: src || path.join(dir, 'report.nsys-rep'),
      upload: !src, remote:src?.startsWith('ssh://'),mode,controller:new AbortController(),
      state: 'ready',
    })
    const expire = () => {
      try {
        clean(id)
      } catch {}
    }
    const timer = setTimeout(expire, 3600000)
    timer.unref()
    if (copyReport) context.onClose(() => {
      const job = jobs.get(id)
      if (!job) return
      clearTimeout(timer)
      job.controller.abort()
      Promise.resolve(job.done).then(expire, expire)
    })
    return { id }
  })
  handle('chunk', ({ id, data }) => {
    const j = jobs.get(id)
    if (!j?.upload || j.state !== 'ready' || typeof data !== 'string' || data.length > 131072)
      throw Error('传输失败')
    fs.appendFileSync(j.src, Buffer.from(data, 'base64'))
    return { ok: true }
  })
  handle('native', async ({ id }) => {
    const j = jobs.get(id)
    if (j?.copyReport && !j.localCopy) throw Error('请先加载远端报告')
    if(j.remote && !j.localCopy)throw Error('请先选择 SSH 本地解析再用 NVIDIA 打开')
    const child = spawn(tools().ui, [report(j.localCopy||j.src)], { detached: true, stdio: 'ignore' })
    await new Promise((ok, fail) => {
      child.once('spawn', ok)
      child.once('error', fail)
    })
    child.unref()
    return { ok: true }
  })
  const stopViewport=registerViewport(handle,restored)
  for (const key of ['range', 'inspect', 'duo', 'kernelDensity', 'kernelNames', 'kernelAt', 'detail', 'find', 'stats', 'gaps', 'nvstats', 'compare'])
    handle(key,input=>restored.use(input.idJob,viewer=>{
      if(key==='compare'||key==='duo')return restored.use(input.other,other=>viewer[key](other,input))
      return viewer[key](input)
    }))
  handle('traffic',async ({keys})=>{
    const reports=[]
    for(const key of keys.slice(0,2)){
      const viewer=await restored.get(key)
      if(viewer?.traffic)reports.push({key,...viewer.traffic()})
    }
    return {reports}
  })
  handle('analyze', ({ id, timeline }) => {
    const j = jobs.get(id)
    if (j.state !== 'ready') return { state: j.state }
    j.done = load(j)
      .then(({ viewer, totals, key, cached, source, transfer }) => {
        restored.retain(key, viewer)
        viewer.warm().catch(() => host.log('密度索引不可用，使用概览'))
        return timeline ? { ...viewer.info, totals, key, cached, transfer:transfer||null, source:source||null } : totals
      })
      .then((result) => {
        j.result = result
      })
      .catch((e) => {
        j.error = j.controller.signal.aborted ? '已取消 SSH 任务' : String(e.message).slice(-450)+(j.remote&&j.mode!=='download'?' · 未下载原报告':'')
      })
      .finally(() => {
        j.state = 'done'
      })
    return { state: j.state }
  })
  handle('progress', async ({ id, wait }) => {
    const j = jobs.get(id)
    if (!j) throw Error('会话已过期，请重新打开报告')
    // Resolve on completion. Long exports still refresh their progress label.
    if (wait && j.done && j.state !== 'done') {
      let timer
      await Promise.race([j.done, new Promise(ok => { timer = setTimeout(ok, 2000) })])
      clearTimeout(timer)
    }
    return { state: j.state, result: j.result || null, error: j.error || null }
  })
}
