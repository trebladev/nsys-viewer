import {int,bounds} from './bounds.mjs'
import {signatureKey} from './diagnostics.mjs'

export function distributions(query,K,range,remoteQuantiles){
  let recent
  async function distribution(l,h,mode) {
    const key=[l,h,mode].join(':')
    if (recent?.key===key) return recent.value
    const value=await computeDistribution(l,h,mode)
    recent={key,value}
    return value
  }
  async function computeDistribution(l,h,mode,canonical=false) {
    bounds(l,h)
    if (!K) return {rows:[],bins:[],events:[],coverage:null}
    const dim=mode==='grid'?"printf('%dx%dx%d / %dx%dx%d',gridX,gridY,gridZ,blockX,blockY,blockZ)":
      mode==='stream'?"printf('GPU %d / S%d',deviceId,streamId)":"''"
    const keyColumn = mode==='signature' ? await signatureKey(query,K.t) : 'shortName'
    // Only fall back to a name lookup per launch if distinct IDs actually collide.
    const symbol=canonical?'(select value from StringIds where id='+keyColumn+')':keyColumn
    const name=canonical?'k':'s.value'
    const join=canonical?'':'join StringIds s on s.id=k'
    // Independent raw distributions, bins, coverage and launch samples share one SSH batch.
    const overlaps=`start<${h} and end>${l} and end>start`+
      (K.dur>0?' and start>='+int(l-K.dur):'')
    const [rows,bins,[coverage],events]=await Promise.all([
      // For bounded reports the remote worker can sort durations one group at
      // a time. Larger reports retain the disk-backed SQLite window functions.
      remoteQuantiles && K.n<=2000000 ? query(`with grouped as (
        select ${symbol} k,${dim} dim,count(*) n,sum(end-start) total,group_concat(end-start) __durations
        from ${K.t} where ${range(l,h)} group by 1,2
      ) select ${name} name,dim,n,total,__durations from grouped ${join}
        order by total desc limit 12000`,{quantiles:true}) :
      query(`with jobs as (select ${symbol} k,${dim} dim,end-start d from ${K.t}
          where ${range(l,h)}), ranked as (
          select *,row_number() over w rn,count(*) over w n from jobs
          window w as (partition by k,dim order by d rows between unbounded preceding and unbounded following)
        ), grouped as (
          select k,dim,n,sum(d) total,max(case when rn=(n+1)/2 then d end) p50,
            max(case when rn=(9*n+9)/10 then d end) p90,max(case when rn=(99*n+99)/100 then d end) p99
          from ranked group by k,dim
        ) select ${name} name,dim,n,total,p50,p90,p99 from grouped ${join}
          order by total desc limit 12000`),
      query(`select cast((start-(${l}))*256.0/${h-l} as int) bin,count(*) n from ${K.t}
        where ${range(l,h)} group by 1`),
      // Clip before merging all streams. Nested events require a running maximum.
      query(`with clipped as (
          select max(start,${l}) a,min(end,${h}) b,start<${l} or end>${h} crossing
          from ${K.t} where ${overlaps}
        ), ordered as (
          select *,max(b) over(order by a,b rows between unbounded preceding and 1 preceding) prev from clipped
        ) select coalesce(sum(max(0,b-max(a,coalesce(prev,a)))),0) busy,
          coalesce(sum(crossing),0) crossing from ordered`),
      query(`select start a,end b,streamId stream,deviceId gpu,shortName k from ${K.t}
        where ${overlaps} order by start limit 301`),
    ])
    if(!canonical && new Set(rows.map(v=>JSON.stringify([v.name,v.dim]))).size!==rows.length)
      return computeDistribution(l,h,mode,true)
    if(rows.length===12000)throw Error('对比分组过多，请缩小区间或按名称分组')
    if (events.length && events.length<=300) {
      const ids=[...new Set(events.map(e=>int(e.k)))]
      const names=await query('select id,substr(value,1,180) name from StringIds where id in ('+ids.join(',')+')')
      const map=new Map(names.map(v=>[v.id,v.name]))
      for(const e of events) e.name=map.get(e.k)
    }
    return {rows,bins,coverage,events:events.length<=300?events:[]}
  }
  return distribution
}
