import { Worker } from 'node:worker_threads'

// Separate the interactive queue from long-running statistics. The worker source
// is inline because Orca bundles plugin modules without exposing their file URLs.
function sqliteThread() {
  const { parentPort } = require('node:worker_threads')
  const { DatabaseSync } = require('node:sqlite')
  const handles = new Map()
  function connection(file) {
    let db = handles.get(file)
    if (db) handles.delete(file)
    else {
      if (handles.size >= 2) {
        const first = handles.keys().next().value
        handles.get(first).close()
        handles.delete(first)
      }
      db = new DatabaseSync(file, { readOnly: true })
      db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-8192')
    }
    handles.set(file, db)
    return db
  }
  function prefixIndex(db, table, start, step, count) {
    const stmt = db.prepare('select count(*) n from ' + table + ' where start>=? and start<?')
    const prefix = new Float64Array(count + 1)
    for (let i = 0; i < count; ++i) {
      const x = start + step * i
      prefix[i + 1] = prefix[i] + stmt.get(x, x + step).n
    }
    return prefix
  }
  // Stream the sorted start times. Only concurrent operations and per-device
  // output bins stay resident. The SQL window query remains the CLI fallback.
  function sweep(db, spec, stopped) {
    const {l,h,n,sql}=spec
    const devices=new Map()
    function make(gpu) {
      const edges=Array.from({length:n+1},(_,i)=>l+Math.floor(i*(h-l)/n))
      edges[n]=h
      const bins=edges.slice(1).map((end,bin)=>({gpu,bin,width:end-edges[bin],busy:0,
        work:0,overlap:0,copy:0,tiny:0,peak:0,gap:0}))
      return {edges,bins,pos:l,at:0,k:0,m:0,idle:0,active:[]}
    }
    function advance(s,to) {
      while(s.pos<to) {
        const next=Math.min(to,s.active.at(-1)?.b??h,s.edges[s.at+1])
        const d=next-s.pos, v=s.bins[s.at]
        if(s.active.length) {
          v.busy+=d
          v.peak=Math.max(v.peak,s.k)
          v.work+=d*s.k
          if(s.m) v.copy+=d
          if(s.m && s.k) v.overlap+=d
          s.idle=0
        } else {
          s.idle+=d
          v.gap=Math.max(v.gap,s.idle)
        }
        s.pos=next
        if(next===s.edges[s.at+1]) s.at++
        while(s.active.length && s.active.at(-1).b<=next) {
          const end=s.active.pop()
          s.k-=end.k
          s.m-=end.m
        }
      }
    }
    let count=0
    for(const row of db.prepare(sql).iterate()) {
      if(!(count++%4096)&&stopped())return []
      let s=devices.get(row.gpu)
      if(!s){ s=make(row.gpu);devices.set(row.gpu,s) }
      advance(s,row.a)
      s.bins[s.at].tiny+=row.tiny
      s.k+=row.k
      s.m+=row.m
      let i=s.active.length
      while(i&&s.active[i-1].b<row.b)i--
      s.active.splice(i,0,row)
    }
    const out=[]
    for(const s of devices.values()){advance(s,h);out.push(...s.bins)}
    return out
  }
  function density(db, spec, stopped) {
    const { table, l, h, low, overlap, count } = spec
    if (!/^[A-Z_0-9]+$/.test(table)) throw Error('无效轨道')
    if (spec.build) return prefixIndex(db, table, l, spec.step, count)
    const stmt = db.prepare('select count(*) n from ' + table + ' where start>=? and start<?')
    const { index } = spec
    const before = x => {
      const k = Math.floor((x - index.start) / index.step)
      const base = index.start + k * index.step
      return index.prefix[k] + (base === x ? 0 : stmt.get(base, x).n)
    }
    let prev = index ? before(l) : 0
    const rows = []
    // Match floor((start-l)*count/span), with the right endpoint in the last bin.
    for (let i = 0; i < count; i++) {
      if (i % 16 === 0 && stopped()) return []
      const x = l + Math.ceil(i * (h - l) / count)
      const y = i === count - 1 ? h + 1 : l + Math.ceil((i + 1) * (h - l) / count)
      let n
      if (index) {
        const next = before(y)
        n = next - prev
        prev = next
      } else n = stmt.get(x, y).n
      if (!i && overlap && low < l)
        n += db.prepare('select count(*) n from ' + table +
          ' where start>=? and start<? and coalesce(end,start)>=?').get(low, l, l).n
      if (n) rows.push({ i, n })
    }
    return rows
  }
  parentPort.on('message', ({ id, file, sql, spec, flag }) => {
    const stopped = () => flag && Atomics.load(flag, 0)
    try {
      if (stopped()) return parentPort.postMessage({ id })
      const db = connection(file)
      let rows
      if (spec) {
        // Avoid a new Windows file lock and change-counter check per bin.
        db.exec('BEGIN')
        try { rows = spec.sweep ? sweep(db, spec, stopped) : density(db, spec, stopped) }
        finally { db.exec('ROLLBACK') }
      }
      else {
        const statement = db.prepare(sql)
        statement.setReadBigInts(true)
        rows = statement.all()
        for (const row of rows) for (const k of Object.keys(row)) {
          if (typeof row[k] === 'bigint') {
            const n = Number(row[k])
            row[k] = Number.isSafeInteger(n) ? n : String(row[k])
          }
        }
      }
      parentPort.postMessage({ id, rows })
    } catch (e) { parentPort.postMessage({ id, error: e.message }) }
  })
}

const lanes = new Map()
let next = 0
let unsupported = false
export const backend = () => unsupported ? 'cli' : lanes.size ? 'thread' : 'idle'
export function closeReaders() {
  const stopping = [...lanes.values()].map(worker => worker.terminate())
  lanes.clear()
  return Promise.all(stopping)
}
function reader(lane) {
  if (lanes.has(lane)) return lanes.get(lane)
  const worker = new Worker('(' + sqliteThread.toString() + ')()', { eval: true })
  const pending = new Map()
  let idle
  function shutdown() {
    clearTimeout(idle)
    if (lanes.get(lane) === worker) lanes.delete(lane)
    for (const finish of pending.values()) finish({ unavailable: true })
  }
  worker.on('error', () => { unsupported = true; shutdown() })
  worker.on('exit', shutdown)
  worker.on('message', msg => pending.get(msg.id)?.(msg))
  worker.unref()
  worker.request = (data, signal) => new Promise((resolve, reject) => {
    clearTimeout(idle)
    const id = ++next
    const flag = signal && new Int32Array(new SharedArrayBuffer(4))
    const abort = () => {
      Atomics.store(flag, 0, 1)
      finish({ error: '请求已过期' })
    }
    function finish(msg) {
      pending.delete(id)
      if (!pending.size) {
        worker.unref()
        if (lanes.get(lane) === worker) {
          idle = setTimeout(() => {
            if (lanes.get(lane) === worker) lanes.delete(lane)
            worker.terminate()
          }, lane === 'index' ? 1500 : 120000)
          idle.unref()
        }
      }
      signal?.removeEventListener('abort', abort)
      clearTimeout(timeout)
      if (msg.error) reject(Error(msg.error))
      else resolve(msg)
    }
    const timeout = setTimeout(() => { finish({ error: '查询超时' }); worker.terminate() }, 120000)
    signal?.addEventListener('abort', abort, { once: true })
    worker.ref()
    pending.set(id, finish)
    try { worker.postMessage({ ...data, id, flag }) }
    catch (e) { finish({ error: e.message }) }
  })
  lanes.set(lane, worker)
  return worker
}

export async function readRows(file, sql, fallback, options = {}) {
  const { signal, lane = 'analysis', spec } = options
  signal?.throwIfAborted()
  if (!unsupported) {
    let worker
    try { worker = reader(lane) } catch { unsupported = true }
    if (worker) {
      const msg = await worker.request({ file, sql, spec }, signal)
      if (!msg.unavailable) return msg.rows
    }
  }
  signal?.throwIfAborted()
  return fallback(sql, signal)
}
