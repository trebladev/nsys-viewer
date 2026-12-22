import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {download,remoteViewer,parseSSH,remoteStat} from './remote.mjs'
import {reportKey} from './cache.mjs'
import {prepare} from './trace.mjs'
const run=promisify(execFile)

export function createJobs(root,tools,report,summary,store){
  const jobs = new Map()
  const inflight = new Map()
  async function load(j) {
    if (j.copyReport) {
      try {
        await j.copyReport(j.src, state => { j.state = state })
        j.controller.signal.throwIfAborted()
        j.localCopy = j.src
      } catch (error) {
        await fs.promises.unlink(j.src).catch(() => {})
        throw error
      }
    }
    if(!j.remote) return loadLocal(j)
    const progress=state=>{j.state=state}
    const signal=j.controller.signal
    progress('SSH 检查远端文件')
    const t=parseSSH(j.src)
    // Unknown or legacy modes must never authorize a file transfer.
    if(j.mode!=='download') {
      progress('SSH 连接远端解析器')
      const result=await remoteViewer(root,t,signal,progress,summary)
      if(signal.aborted){result.viewer.dispose();signal.throwIfAborted()}
      return result
    }
    Object.assign(t,await remoteStat(t,signal))
    let transferred=0
    const src=await download(root,t,signal,s=>{
      if(s.startsWith('SSH 下载 '))transferred=t.size
      progress(s)
    })
    signal.throwIfAborted()
    j.localCopy=src
    const local={src,upload:false,get state(){return j.state},set state(v){progress(v)}}
    const result=await loadLocal(local)
    signal.throwIfAborted()
    return {...result,source:'SSH 本地解析',transfer:{size:t.size,rx:transferred,tx:0,hit:!transferred}}
  }
  async function loadLocal(j) {
    const src = report(j.src)
    j.state = '检查本地缓存'
    const key = await reportKey(root, src, !j.upload)
    if (inflight.has(key)) return inflight.get(key)
    if (store.has(key)) {
      const viewer = await store.get(key)
      const { totals } = JSON.parse(fs.readFileSync(path.join(root, key, 'meta.json'), 'utf8'))
      return { viewer, totals, key, cached: true }
    }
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
  return {jobs,load}
}
