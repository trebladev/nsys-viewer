import { diagnostics } from '../analysis/diagnostics.mjs'
import { profiler } from '../analysis/profiler.mjs'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readRows } from './sqlite.mjs'
import { analysis } from '../analysis/analysis.mjs'
const run = promisify(execFile)
// UI label, exported table suffix and event name column.
const defs = [
  ['Kernel', 'KERNEL', 'shortName'],
  ['Memcpy', 'MEMCPY', 'copyKind'],
  ['Memset', 'MEMSET', 'value'],
  ['CUDA API', 'RUNTIME', 'nameId'],
  ['NVTX', 'NVTX_EVENTS', 'textId'],
]
const safe = (n) => {
  if (!Number.isSafeInteger(n)) throw Error('无效的时间范围')
  return n
}
export async function prepare(sql, db, progress, saved, remote, capabilities={}) {
  async function cli(q, signal) {
    signal?.throwIfAborted()
    const { stdout } = await run(sql, ['-batch', '-json', db, q], {
      windowsHide: true,
      signal,
      maxBuffer: 32000000,
      timeout: 300000,
    })
    return JSON.parse(stdout.trim() || '[]')
  }
  const query = remote || (q => /^create /i.test(q) ? cli(q) : readRows(db, q, cli))
  const tracks = saved ? [...saved] : []
  const schema=Promise.resolve(query("select name from sqlite_master where type='table'")).then(rows=>rows.map(r=>r.name))
  const kernel=tracks.find(t=>t.label==='Kernel')
  const contextColumn=t=>Promise.resolve(query('pragma table_info('+t.t+')')).then(cols=>cols.some(c=>c.name==='contextId'))
  const qualityCheck=parallel=>diagnostics(query,schema,parallel).catch(()=>({unavailable:true}))
  const [tables,quality,hasContext]=remote && saved
    ? await Promise.all([schema,qualityCheck(true),kernel && contextColumn(kernel)])
    : [await schema,await qualityCheck(false),undefined]
  if (!saved)
    for (const [label, key, name] of defs) {
      const t = key === 'NVTX_EVENTS' ? key : 'CUPTI_ACTIVITY_KIND_' + key
      if (!tables.includes(t)) continue
      progress('建立索引 · ' + label)
      const lane =
        label === 'Kernel'
          ? "'GPU '||deviceId||' / S'||streamId"
          : label.startsWith('Mem')
            ? "'GPU '||deviceId"
            : "'T'||(globalTid & 16777215)"
      await query('create index if not exists viewer_' + key + ' on ' + t + '(start,end)')
      if (key === 'RUNTIME' || key === 'KERNEL')
        await query('create index if not exists corr_' + key + ' on ' + t + '(correlationId)')
      if (key === 'NVTX_EVENTS')
        await query(
          'create index if not exists long_nv on NVTX_EVENTS(start,end) where end-start>1000000',
        )
      const [r] = await query(
        'select min(start) a,max(coalesce(end,start)) b,max(coalesce(end-start,0)) dur,count(*) n from ' +
          t,
      )
      if (!r.n) continue
      tracks.push({ ...r, label, t, lane, name })
    }
  const sync = 'CUPTI_ACTIVITY_KIND_SYNCHRONIZATION'
  if (tables.includes(sync) && !tracks.some(t=>t.label==='Sync')) {
    const [r] = await query('select min(start) a,max(end) b,max(end-start) dur,count(*) n from '+sync)
    if (r.n) tracks.push({...r,label:'Sync',t:sync,lane:"'GPU '||deviceId||' / S'||streamId",name:'syncType'})
  }
  if (!tracks.length) throw Error('没有可显示的 CUDA 或 NVTX 事件')
  const a = Math.min(...tracks.map((x) => x.a)),
    b = Math.max(a + 1, ...tracks.map((x) => x.b))
  // Compact density overview; exact event rows are requested only for the visible interval.
  progress('汇总时间线')
  for (const r of tracks) {
      if (saved && r.hist && a === Math.min(...saved.map(v=>v.a)) && b === Math.max(...saved.map(v=>v.b))) continue
      const data = await query(
        'select min(511,cast((start-(' +
          a +
          '))*512.0/' +
          (b - a) +
          ' as integer)) i,count(*) n from ' +
          r.t +
          ' group by 1',
      )
      r.hist = Array(512).fill(0)
      for (const v of data) r.hist[v.i] = v.n
    }
  function track(i) {
    const r = tracks[safe(i)]
    if (!r) throw Error('未知轨道')
    return r
  }
  const kernelTrack=tracks.find(t=>t.label==='Kernel')
  if(kernelTrack && (hasContext ?? await contextColumn(kernelTrack)))
    kernelTrack.lane="'GPU '||deviceId||' / C'||coalesce(contextId,'?')||' / S'||streamId"
  const ops = analysis(query, tracks)
  const extra = profiler(remote ? ((q,options)=>remote(q,undefined,options)) : (q,spec)=>readRows(db,q,cli,{lane:'reports',spec}), tracks,capabilities.quantiles)
  const cache = new Map()
  const limit = 64
  const indexes = new Map()
  let building
  // Prefix counts make arbitrary density bins exact with at most one partial
  // bucket scan per boundary. Keep the derived data outside the source database.
  function warm() {
    if(remote) return Promise.resolve()
    return building ??= (async () => {
      const count = 32768
      const step = Math.ceil((b - a + 1) / count)
      for (const [i, track] of tracks.entries()) {
        if (track.n <= 20000) continue
        const file = db + '.lod1-' + i
        let prefix
        try {
          const bytes = await fs.readFile(file)
          if (bytes.length === (count + 1) * 8) {
            const values = new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
            if (values[0] === 0 && values[count] === track.n &&
                values.every((n,k) => Number.isSafeInteger(n) && (!k || n >= values[k-1]))) prefix = values
          }
        } catch { /* Derived files can be regenerated. */ }
        if (!prefix) {
          prefix = await readRows(db, '', () => null, {
            lane: 'index', spec: { table: track.t, build: true, l: a, count, step },
          })
          if (!prefix) return
          if (prefix[count] !== track.n) throw Error('密度索引计数不一致')
          await fs.writeFile(file, new Uint8Array(prefix.buffer)).catch(() => {})
        }
        indexes.set(i, { start: a, step, prefix })
      }
    })()
  }
  async function range({ i, l, h, signal, prefetch = false }) {
    signal?.throwIfAborted()
    track(i)
    safe(l)
    safe(h)
    const key = [i, l, h].join(':')
    if (cache.has(key)) {
      const hit = cache.get(key)
      cache.delete(key)
      cache.set(key, hit)
      return hit
    }
    const data = await visible(i, l, h, signal, prefetch)
    signal?.throwIfAborted()
    if (!data.overview) cache.set(key, data)
    if (cache.size > limit) cache.delete(cache.keys().next().value)
    return data
  }
  async function visible(i, l, h, signal, prefetch) {
    const query = (sql, spec) => remote ? remote(sql,signal) : readRows(db, sql, cli, {
      signal, spec, lane: prefetch ? 'prefetch' : 'viewport',
    })
    const r = track(i)
    const width = h - l
    const index = l >= a && h <= b ? indexes.get(i) : undefined
    if (width <= 0 || !Number.isSafeInteger(width)) throw Error('无效区间')
    if (r.n > 20000 && width > (b - a) / 25) {
      if (width < (b - a) / 3 && building && !indexes.has(i)) {
        await building.catch(() => {})
        signal?.throwIfAborted()
      }
      if (width >= (b - a) / 3 || (!indexes.has(i) && building)) return { overview: true }
      // Refine the coarse overview at intermediate zooms, only for visible tiles.
      const count = width >= (b - a) / 8 ? 128 : 256
      const bins = await query(
        'select min(' + (count - 1) + ',cast((start-(' + l + '))*' + count +
        '.0/' + width + ' as integer)) i,count(*) n from ' + r.t +
        ' where start between ' + l + ' and ' + h + ' group by 1',
        { table: r.t, l, h, count, index: l >= a && h <= b ? indexes.get(i) : undefined })
      return { count, bins: bins.map(x => [x.i, x.n]) }
    }
    const nv = r.label === 'NVTX'
    const where =
      ' where start between ' +
      safe(l - (nv ? 1000000 : r.dur)) +
      ' and ' +
      h +
      ' and coalesce(end,start)>=' +
      l
    const fields =
      'rowid id,start a,coalesce(end,start) b,' +
      r.lane +
      ' lane,' +
      r.name +
      ' k' +
      (r.label === 'Kernel' ? ',demangledName symbol' : '') +
      (nv ? ',substr(text,1,96) title' : '')
    const binsSQL='select max(0,min(511,cast((start-(' +
          l +
          '))*512.0/' +
          Math.max(1, h - l) +
          ' as integer))) i,count(*) n from ' +
          r.t +
          where +
          ' group by 1'
    // Dense windows discard the probe rows. Return just the bins in the same SSH batch.
    const probe='select '+fields+' from '+r.t+where+' order by start limit 501'
    const shortRows=remote&&width<=(b-a)/25?remote(probe,signal,{bins:binsSQL}):query(probe)
    const longRows=()=>query('select '+fields+
      ' from NVTX_EVENTS indexed by long_nv where end-start>1000000 and start<'+
      (l-1000000)+' and end>='+l+' limit 500')
    const [rows,long]=await Promise.all([shortRows,nv&&remote?longRows():null])
    if(rows[0]?.density)return {bins:rows[0].density.map(x=>[x.i,x.n])}
    if(nv && rows.length<=500){
      rows.push(...(long||await longRows()))
      rows.sort((x,y)=>x.a-y.a||y.b-x.b)
    }
    if (rows.length > 500) {
      if (h - l > (b - a) / 25) return { overview: true }
      const bins = await query(binsSQL,
        { table: r.t, l, h, low: l - (nv ? 1000000 : r.dur), overlap: true, count: 512,
          index: width > (b - a) / 64 ? index : undefined },
      )
      return { bins: bins.map((x) => [x.i, x.n]) }
    }
    const keys = Array.from(new Set(rows.flatMap(v => [v.k, v.symbol]).filter(Number.isSafeInteger)))
    const names = {}
    if (r.label==='Sync') Object.assign(names, {1:'Event sync',2:'Stream wait',3:'Stream sync',4:'Context sync'})
    if (r.label==='Memcpy') Object.assign(names, {1:'H2D',2:'D2H',8:'D2D',10:'P2P'})
    if (keys.length && r.label!=='Sync' && !r.label.startsWith('Mem')) {
      for (const x of await query(
        'select id,substr(value,1,320) v from StringIds where id in (' + keys.join(',') + ')',
      ))
        names[x.id] = x.v
    }
    return { rows, names }
  }
  let generic
  async function kernelDensity({ symbol, short, l, h }) {
    const r = tracks.find(t => t.label === 'Kernel')
    safe(l)
    safe(h)
    if (!r || h <= l || !Number.isSafeInteger(h - l)) return { bins: [] }
    const match = symbol == null
      ? 'demangledName is null and shortName=' + safe(short)
      : 'demangledName=' + safe(symbol)
    const rows = await query(
      'select case when ' + match + ' then min(511,cast((start-(' + l + '))*512.0/' + (h-l) +
      ' as integer)) else -1 end bucket,count(*) n,sum(end-start) duration from ' +
      r.t + ' where start>=' + l + ' and start<' + h + ' group by bucket')
    const result = { bins: [], calls: 0, total: 0, all: 0 }
    for (const row of rows) {
      result.all += row.duration
      if (row.bucket < 0) continue
      result.bins.push([row.bucket, row.n])
      result.calls += row.n
      result.total += row.duration
    }
    return result
  }
  function kernelNames() {
    const r = tracks.find(t => t.label === 'Kernel')
    if (!r) return { rows: [] }
    // Do not assign one implementation's name to an aggregate of different symbols.
    return generic ??= query(
      "select s.value name,substr(d.value,1,320) signature from " + r.t +
      " k join StringIds s on k.shortName=s.id left join StringIds d on d.id=k.demangledName" +
      " where k.shortName in (select id from StringIds where lower(value)='kernel')" +
      " group by k.shortName,k.demangledName limit 65",
    ).then(rows => ({ rows }))
  }
  async function kernelAt({ time, radius, lane }) {
    const i = tracks.findIndex(t => t.label === 'Kernel')
    if (i < 0) return {}
    safe(time)
    safe(radius)
    const t = tracks[i].t
    const filter = !lane ? '' : 'k.deviceId='+safe(lane.gpu)+' and k.streamId='+safe(lane.stream)+
      (lane.ctx>=0?' and k.contextId='+safe(lane.ctx):'')+' and '
    const select = 'select k.rowid id,k.start a,k.end b,k.deviceId gpu,k.streamId stream,' +
      'k.shortName k,k.demangledName symbol,s.value name,substr(d.value,1,320) signature from ' + t +
      ' k left join StringIds s on s.id=k.shortName left join StringIds d on d.id=k.demangledName '
    const read = remote || (sql => readRows(db, sql, cli, { lane: 'viewport' }))
    const [before, after] = await Promise.all([
      read(select + 'where '+filter+'k.start<=' + time + ' order by k.start desc limit 6'),
      read(select + 'where '+filter+'k.start>' + time + ' order by k.start limit 6'),
    ])
    const candidates = [...before, ...after]
    const distance = e => Math.max(0, e.a - time, time - e.b)
    const event = candidates.slice().sort((x,y) => distance(x)-distance(y) ||
      Number(y.a === time)-Number(x.a === time) || Math.abs(x.a-time)-Math.abs(y.a-time))[0]
    if (!event || distance(event) > radius) return {}
    const neighbors = candidates.filter(v => v.stream === event.stream && v.gpu === event.gpu)
      .sort((x,y) => x.a-y.a)
    return { event: { ...event, i }, neighbors }
  }
  async function detail({ i, id }) {
    const r = track(i)
    const [row] = await query('select * from ' + r.t + ' where rowid=' + safe(id))
    if (!row) throw Error('未找到事件')
    const k = row.demangledName ?? row.nameId ?? row.textId
    const lookup=id=>Number.isSafeInteger(id)?query('select value from StringIds where id='+id):[]
    const [name,short,links]=await Promise.all([
      lookup(k),lookup(r.label==='Kernel'?row.shortName:null),ops.links(row,r.label)
    ])
    if(name.length)row.title=name[0].value
    if(short.length)row.shortLabel=short[0].value
    delete row.binaryData
    if (r.label==='Sync' && row.eventId!=null) {
      const api = tracks.findIndex(t=>t.label==='CUDA API')
      for (const source of await extra.eventSource(row)) links.push({...source,i:api,record:true})
    }
    return {row,links}
  }
  async function find({ text, after, back, nv, exact }) {
    const i = tracks.findIndex((t) => t.label === (nv ? 'NVTX' : 'Kernel'))
    if (i < 0) return {}
    const t = tracks[i].t
    const term = String(text).slice(0, 160).replaceAll("'", "''")
    const match = "instr(lower(value),lower('" + term + "'))>0"
    const test = exact && !nv
      ? "shortName in (select id from StringIds where value='" + String(exact).slice(0,200).replaceAll("'","''") + "')"
      : nv
      ? '(textId in (select id from StringIds where ' +
        match +
        ") or instr(lower(text),lower('" +
        term +
        "'))>0)"
      : '(shortName in (select id from StringIds where ' + match +
        ') or demangledName in (select id from StringIds where ' + match + '))'
    const [row] = await query(
      'select rowid id,start a,coalesce(end,start) b from ' +
        t +
        ' where start' +
        (back ? '<' : '>') +
        safe(after) +
        (term ? ' and ' + test : '') +
        ' order by start ' +
        (back ? 'desc' : 'asc') +
        ' limit 1',
    )
    return row ? { i, ...row } : {}
  }
  return {
    ...ops,
    ...extra,
    tracks,
    info: { a, b, quality, tracks: tracks.map(({ label, n, hist }) => ({ label, n, hist })) },
    range,
    warm,
    clearCache: () => cache.clear(),
    kernelDensity,
    kernelNames,
    kernelAt,
    detail,
    find,
  }
}
