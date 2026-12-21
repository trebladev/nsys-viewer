import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { prepare } from './trace.mjs'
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
export async function summary(db) {
  const { sql } = tools()
  async function query(q) {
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
export default function activate(orca) {
  const jobs = new Map()
  const root = path.join(os.homedir(), 'AppData', 'Local', 'OrcaNsys', 'v3')
  fs.mkdirSync(root, { recursive: true })
  const inflight = new Map()
  async function load(j) {
    const src = report(j.src)
    j.state = '检查本地缓存'
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(src)) hash.update(chunk)
    const key = hash.digest('hex')
    if (inflight.has(key)) return inflight.get(key)
    const task = (async () => {
      const dir = path.join(root, key)
      const db = path.join(dir, 'trace.sqlite'),
        meta = path.join(dir, 'meta.json')
      fs.mkdirSync(dir, { recursive: true })
      if (!fs.existsSync(db)) {
        j.state = '正在导出 SQLite'
        const tmp = path.join(dir, randomUUID() + '.sqlite')
        await run(tools().exporter, ['export', '-t', 'sqlite', '-o', tmp, src], {
          windowsHide: true,
          timeout: 900000,
          maxBuffer: 8388608,
        })
        fs.renameSync(tmp, db)
      }
      let saved
      if (fs.existsSync(meta)) saved = JSON.parse(fs.readFileSync(meta, 'utf8'))
      j.state = '统计 Kernel'
      const totals = saved?.totals || (await summary(db))
      const viewer = await prepare(
        tools().sql,
        db,
        (msg) => {
          j.state = msg
        },
        saved?.tracks,
      )
      if (!saved) {
        const tmp = meta + randomUUID()
        fs.writeFileSync(tmp, JSON.stringify({ totals, tracks: viewer.tracks }))
        fs.renameSync(tmp, meta)
      }
      return { viewer, totals, key, cached: !!saved }
    })()
    inflight.set(key, task)
    try {
      return await task
    } finally {
      inflight.delete(key)
    }
  }
  const restored = new Map()
  async function viewerFor(key) {
    if (!/^[a-f0-9]{64}$/.test(String(key))) throw Error('请重新加载报告')
    if (!restored.has(key)) {
      const dir = path.join(root, key)
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
      restored.set(
        key,
        prepare(tools().sql, path.join(dir, 'trace.sqlite'), () => {}, saved.tracks),
      )
    }
    return restored.get(key)
  }
  const handle = (key, fn) =>
    orca.panels.handle(key, async (input) => {
      try {
        return await fn(input)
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
  handle('begin', ({ file }) => {
    const src = file ? report(file) : null
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-nsys-'))
    const id = path.basename(dir)
    jobs.set(id, {
      dir,
      src: src || path.join(dir, 'report.nsys-rep'),
      upload: !src,
      state: 'ready',
    })
    setTimeout(() => {
      try {
        clean(id)
      } catch {}
    }, 3600000).unref()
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
    const child = spawn(tools().ui, [report(j.src)], { detached: true, stdio: 'ignore' })
    await new Promise((ok, fail) => {
      child.once('spawn', ok)
      child.once('error', fail)
    })
    child.unref()
    return { ok: true }
  })
  for (const key of ['range', 'detail', 'find', 'stats', 'gaps', 'nvstats', 'compare'])
    handle(key, async (input) => {
      const viewer = await viewerFor(input.idJob)
      if (key === 'compare') return viewer.compare(await viewerFor(input.other), input)
      return viewer[key](input)
    })
  handle('analyze', ({ id, timeline }) => {
    const j = jobs.get(id)
    if (j.state !== 'ready') return { state: j.state }
    load(j)
      .then(({ viewer, totals, key, cached }) => {
        restored.set(key, viewer)
        return timeline ? { ...viewer.info, totals, key, cached } : totals
      })
      .then((result) => {
        j.result = result
      })
      .catch((e) => {
        j.error = String(e.message).slice(-450)
      })
      .finally(() => {
        j.state = 'done'
      })
    return { state: j.state }
  })
  handle('progress', ({ id }) => {
    const j = jobs.get(id)
    if (!j) throw Error('会话已过期，请重新打开报告')
    return { state: j.state, result: j.result || null, error: j.error || null }
  })
}
