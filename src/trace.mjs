import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { analysis } from './analysis.mjs'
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
export async function prepare(sql, db, progress, saved) {
  async function query(q) {
    const { stdout } = await run(sql, ['-batch', '-json', db, q], {
      windowsHide: true,
      maxBuffer: 32000000,
      timeout: 300000,
    })
    return JSON.parse(stdout.trim() || '[]')
  }
  const tables = saved
    ? []
    : (await query("select name from sqlite_master where type='table'")).map((r) => r.name)
  const tracks = saved || []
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
  if (!tracks.length) throw Error('没有可显示的 CUDA 或 NVTX 事件')
  const a = Math.min(...tracks.map((x) => x.a)),
    b = Math.max(a + 1, ...tracks.map((x) => x.b))
  // Compact density overview; exact event rows are requested only for the visible interval.
  progress('汇总时间线')
  if (!saved)
    for (const r of tracks) {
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
  const ops = analysis(query, tracks)
  async function range({ i, l, h }) {
    const r = track(i)
    safe(l)
    safe(h)
    if (h - l > (b - a) / 25 && r.n > 20000) return { overview: true }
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
      (nv ? ',substr(text,1,96) title' : '')
    const rows = await query(
      'select ' + fields + ' from ' + r.t + where + ' order by start limit 501',
    )
    if (nv && rows.length <= 500) {
      rows.push(
        ...(await query(
          'select ' +
            fields +
            ' from NVTX_EVENTS indexed by long_nv where end-start>1000000 and start<' +
            (l - 1000000) +
            ' and end>=' +
            l +
            ' limit 500',
        )),
      )
      rows.sort((x, y) => x.a - y.a || y.b - x.b)
    }
    if (rows.length > 500) {
      if (h - l > (b - a) / 25) return { overview: true }
      const bins = await query(
        'select max(0,min(511,cast((start-(' +
          l +
          '))*512.0/' +
          Math.max(1, h - l) +
          ' as integer))) i,count(*) n from ' +
          r.t +
          where +
          ' group by 1',
      )
      return { bins: bins.map((x) => [x.i, x.n]) }
    }
    const keys = Array.from(new Set(rows.map((v) => v.k).filter(Number.isSafeInteger)))
    const names = {}
    if (keys.length && !r.label.startsWith('Mem')) {
      for (const x of await query(
        'select id,substr(value,1,160) v from StringIds where id in (' + keys.join(',') + ')',
      ))
        names[x.id] = x.v
    }
    return { rows, names }
  }
  async function detail({ i, id }) {
    const r = track(i)
    const [row] = await query('select * from ' + r.t + ' where rowid=' + safe(id))
    if (!row) throw Error('未找到事件')
    const k = row.demangledName ?? row.nameId ?? row.textId
    if (Number.isSafeInteger(k))
      row.title = (await query('select value from StringIds where id=' + k))[0]?.value
    delete row.binaryData
    return { row, links: await ops.links(row, r.label) }
  }
  async function find({ text, after, back, nv }) {
    const i = tracks.findIndex((t) => t.label === (nv ? 'NVTX' : 'Kernel'))
    if (i < 0) return {}
    const t = tracks[i].t
    const term = String(text).slice(0, 160).replaceAll("'", "''")
    const match = "instr(lower(value),lower('" + term + "'))>0"
    const test = nv
      ? '(textId in (select id from StringIds where ' +
        match +
        ") or instr(lower(text),lower('" +
        term +
        "'))>0)"
      : 'shortName in (select id from StringIds where ' + match + ')'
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
    tracks,
    info: { a, b, tracks: tracks.map(({ label, n, hist }) => ({ label, n, hist })) },
    range,
    detail,
    find,
  }
}
