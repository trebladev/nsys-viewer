import { signatureKey } from './diagnostics.mjs'
const num = (n) => {
  if (!Number.isSafeInteger(n)) throw Error('无效区间')
  return n
}
export function analysis(query, tracks) {
  const get = (name) => tracks.find((t) => t.label === name)
  const K = get('Kernel'),
    N = get('NVTX'),
    R = get('CUDA API')
  const group = (mode) =>
    ({
      grid: 'shortName,gridX,gridY,gridZ,blockX,blockY,blockZ',
      stream: 'shortName,deviceId,streamId',
      name: 'shortName',
    })[mode] || 'shortName'
  function bounds(l, h) {
    num(l)
    num(h)
    if (l >= h) throw Error('请选择时间段')
  }
  function dims(mode) {
    return mode === 'grid'
      ? "printf('%dx%dx%d / %dx%dx%d',gridX,gridY,gridZ,blockX,blockY,blockZ)"
      : mode === 'stream'
        ? "printf('GPU %d / S%d',deviceId,streamId)"
        : "''"
  }
  async function stats({ l, h, mode }) {
    bounds(l, h)
    if (!K) return { rows: [] }
    const symbol = mode==='signature' ? await signatureKey(query,K.t) : null
    const key = symbol ? 'shortName' : group(mode)
    const rows = await query(`with sample as (
   select ${symbol ? symbol+' as shortName' : key},end-start d,start,rowid eid from ${K.t}
   where start>=${l} and start<${h}
  ), ranked as (
   select *,row_number() over(partition by ${key} order by d) pos,count(*) over(partition by ${key}) n from sample
  ), agg as (
   select shortName,${dims(mode)} dim,count(*) calls,sum(d) total,max(case when pos=n then eid end) eid,max(case when pos=n then start end) a,max(d) longest,
   max(case when pos=(n+1)/2 then d end) p50,max(case when pos=(99*n+99)/100 then d end) p99
   from ranked group by ${key} order by total desc limit 100
  ) select agg.*,value name from agg left join StringIds on id=shortName order by total desc`)
    return { rows }
  }
  async function totals(mode) {
    if (!K) return []
    const symbol = mode==='signature' ? await signatureKey(query,K.t) : 'shortName'
    return query(
      `select s.value name,t.* from (select ${symbol} as shortName,${dims(mode)} dim,count(*) calls,sum(end-start) total from ${K.t} group by ${mode==='signature'?symbol:group(mode)}) t join StringIds s on s.id=t.shortName`,
    )
  }
  async function compare(other, { mode }) {
    const [x, y] = await Promise.all([totals(mode), other.totals(mode)])
    const m = new Map()
    for (const [data, letter] of [
      [x, 'A'],
      [y, 'B'],
    ])
      for (const r of data) {
        const key = JSON.stringify([r.name, r.dim])
        const item = m.get(key) || {
          name: r.name,
          dim: r.dim,
          A: 0,
          B: 0,
          nA: 0,
          nB: 0,
        }
        item[letter] += r.total
        item['n' + letter] += r.calls
        m.set(key, item)
      }
    return {
      count: m.size,
      rows: [...m.values()].sort((u, v) => Math.abs(v.B - v.A) - Math.abs(u.B - u.A)).slice(0, 100),
    }
  }
  // Merge overlapping activity across streams before measuring idle intervals.
  async function gaps({ l, h }) {
    bounds(l, h)
    const parts = tracks
      .filter((t) => ['Kernel', 'Memcpy', 'Memset'].includes(t.label))
      .map(
        (t) =>
          `select deviceId gpu,max(start,${l}) a,min(end,${h}) b from ${t.t} where start between ${l - t.dur} and ${h - 1} and end>${l}`,
      )
    if (!parts.length) return { rows: [] }
    const sql = `with events as (${parts.join(' union all ')}),
  devices as (${tracks
    .filter((t) => ['Kernel', 'Memcpy', 'Memset'].includes(t.label))
    .map((t) => 'select distinct deviceId gpu from ' + t.t)
    .join(' union ')}),
  span as (select * from events union all select gpu,${l},${l} from devices union all select gpu,${h},${h} from devices),
  merged as (select gpu,max(b) over(partition by gpu order by a,b rows between unbounded preceding and 1 preceding) prev,a from span),
  gaps as (select gpu,prev a,a b,a-prev d from merged where a>prev)
  select *,sum(d) over(partition by gpu) idle,count(*) over(partition by gpu) n from gaps order by d desc limit 100`
    const rows = await query(sql)
    return { rows }
  }
  async function nvstats({ l, h }) {
    bounds(l, h)
    if (!N) return { rows: [] }
    // SQLite's single max() selects the row holding the maximum for bare columns.
    const rows =
      await query(`with agg as (select textId,text,count(*) calls,sum(end-start) total,start a,rowid eid,max(end-start) longest from NVTX_EVENTS where start>=${l} and start<${h} and end>start group by textId,text order by total desc limit 100)
  select substr(coalesce(text,value,'NVTX'),1,280) name,agg.calls,agg.total,agg.a,agg.longest,agg.eid from agg left join StringIds on id=textId order by total desc`)
    return { rows }
  }
  // Match API launches within the same process, then find enclosing CPU ranges.
  async function links(row, label) {
    const links = []
    let api
    if (['Kernel','Sync','Memcpy','Memset'].includes(label) && R && Number.isSafeInteger(row.correlationId)) {
      ;[api] = await query(
        `select rowid id,start a,end b,globalTid,nameId from ${R.t} where correlationId=${num(row.correlationId)} and (globalTid & -16777216)=${num(row.globalPid)} order by abs(start-${num(row.start)}) limit 1`,
      )
      if (api)
        links.push({
          ...api,
          i: tracks.indexOf(R),
          name:
            (await query('select value from StringIds where id=' + num(api.nameId)))[0]?.value ||
            'CUDA API',
        })
    }
    if (label === 'CUDA API') {
      api = { globalTid: row.globalTid, a: row.start }
      if (K && Number.isSafeInteger(row.correlationId))
        for (const r of await query(
          `select k.rowid id,start a,end b,substr(s.value,1,100) name from ${K.t} k left join StringIds s on s.id=k.shortName where correlationId=${num(row.correlationId)} and globalPid=(${num(row.globalTid)} & -16777216) order by start limit 40`,
        ))
          links.push({ ...r, i: tracks.indexOf(K) })
    }
    if (api && N) {
      const x = num(api.a)
      const rows = await query(
        `select n.rowid id,n.start a,n.end b,substr(coalesce(n.text,s.value,'NVTX'),1,320) name from NVTX_EVENTS n left join StringIds s on n.textId=s.id where globalTid=${num(api.globalTid)} and n.end>${x} and ((n.start between ${x - 1000000} and ${x}) or (n.start<=${x} and n.end-n.start>1000000)) order by a,b desc limit 48`,
      )
      for (const r of rows) links.push({ ...r, i: tracks.indexOf(N) })
    }
    return links
  }
  return { stats, totals, compare, gaps, nvstats, links }
}
