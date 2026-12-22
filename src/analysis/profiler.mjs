import { explorers } from './explore.mjs'
import { layerScanner } from './layers.mjs'
import { overview, explain } from './insights.mjs'
import { streamBins } from './streams.mjs'
import { signatureKey } from './diagnostics.mjs'
// Range analyses use nanoseconds. Durations of launches are attributed by start;
// activity is clipped at both edges before unioning streams.
const int = n => {
  if (!Number.isSafeInteger(n)) throw Error('无效的整数参数')
  return n
}
const quote = s => "'" + String(s || '').slice(0,512).replaceAll("'","''") + "'"
function bounds(l,h) {
  if (int(h) <= int(l) || !Number.isSafeInteger(h-l)) throw Error('无效的时间范围')
}
export function profiler(query, tracks) {
  const get = label => tracks.find(t => t.label === label)
  const K = get('Kernel'), M = get('Memcpy'), R = get('CUDA API'), N = get('NVTX'), S = get('Sync')
  const gpu = tracks.filter(t => ['Kernel','Memcpy','Memset'].includes(t.label))
  const schema = new Map()
  function cols(table) {
    if (!schema.has(table)) schema.set(table,query('pragma table_info('+table+')').then(rows=>new Set(rows.map(r=>r.name))))
    return schema.get(table)
  }
  const range = (l,h,p='') => `${p}start>=${l} and ${p}start<${h}`
  const join = () => `join ${R.t} r on r.rowid=(select rr.rowid from ${R.t} rr
    where rr.correlationId=k.correlationId and (rr.globalTid & -16777216)=k.globalPid
    and rr.start<=k.start order by rr.start desc limit 1)`
  async function launch(l,h) {
    if (!K || !R) return {rows:[]}
    const rows = await query(`with jobs as (
      select k.rowid id,k.shortName,k.start a,k.end b,r.start apiStart,r.end apiEnd,
        max(0,k.start-r.end) wait,k.start-r.end offsetNs from ${K.t} k ${join()} join StringIds api on api.id=r.nameId
        where ${range(l,h,'k.')} and api.value not like 'cudaGraphLaunch%' and api.value not like 'cuGraphLaunch%'
      ) select s.value name,count(*) n,avg(apiEnd-apiStart) api,avg(wait) queue,avg(offsetNs) offsetNs,sum(offsetNs<0) early,
        avg(b-a) exec,avg(max(b,apiEnd)-apiStart) elapsed,jobs.id,a,b,max(wait) peak
        from jobs left join StringIds s on s.id=shortName group by shortName order by sum(wait) desc limit 100`)
    return {rows}
  }
  async function memory(l,h) {
    if (!M) return {rows:[],events:[]}
    const from = ` from ${M.t} where ${range(l,h)}`
    const rows = await query(`select deviceId gpu,copyKind kind,count(*) n,sum(bytes) bytes,
      sum(end-start) total,sum(bytes<4096) small,rowid id,start a,end b,max(end-start) peak`+
      from+' group by deviceId,copyKind order by total desc')
    const events = await query(`select rowid id,deviceId gpu,copyKind kind,bytes,start a,end b`+
      from+' order by end-start desc limit 40')
    return {rows,events}
  }
  async function sync(l,h) {
    const rows = R ? await query(`select s.value name,count(*) n,sum(r.end-r.start) total,
      r.rowid id,r.start a,r.end b,max(r.end-r.start) peak from ${R.t} r
      join StringIds s on s.id=r.nameId where ${range(l,h,'r.')} and
      (s.value like '%Synchronize%' or s.value like '%WaitEvent%') group by r.nameId order by total desc`) : []
    const events = S ? await query(`select rowid id,start a,end b,deviceId gpu,streamId stream,syncType kind,
      eventId event from ${S.t} where ${range(l,h)} order by end-start desc limit 80`) : []
    for (const e of events.slice(0,20)) {
      const busy = gpu.map(t=>`select max(end) z from ${t.t} where deviceId=${int(e.gpu)}
        and start<=${int(e.a)} and start>=${e.a-t.dur-10000000}`)
      if (busy.length) {
        const [v] = await query('select max(z) z from ('+busy.join(' union all ')+')')
        if (v?.z != null && e.a-v.z<=10000000) e.gap = Math.max(0,e.a-v.z)
      }
    }
    return {rows,events}
  }
  async function eventSource(row) {
    const t = 'CUPTI_ACTIVITY_KIND_CUDA_EVENT'
    const c = await cols(t)
    if (!R || !c.has('eventId') || row.eventId == null) return []
    const syncId = c.has('eventSyncId') && row.eventSyncId != null ? ' and e.eventSyncId='+int(row.eventSyncId) : ''
    return query(`select r.rowid id,r.start a,r.end b,e.streamId stream,'Event record · S'||e.streamId name
      from ${t} e join ${R.t} r on e.correlationId=r.correlationId and (r.globalTid & -16777216)=e.globalPid
      where e.globalPid=${int(row.globalPid)} and e.deviceId=${int(row.deviceId)}
      and e.contextId=${int(row.contextId)} and e.eventId=${int(row.eventId)} ${syncId}
      and r.start<=${int(row.end)} order by r.start desc limit 1`)
  }
  let gpuIds
  async function activity(l,h) {
    if (!gpu.length) return {rows:[]}
    const n = Math.min(128,h-l)
    const parts = gpu.map(t=>`select deviceId gpu,max(start,${l}) a,min(end,${h}) b,
      ${+(t===K)} k,${+(t===M)} m, ${+(t===K)}*(start>=${l} and end-start<5000) tiny
      from ${t.t} where start>=${l-t.dur} and start<${h} and end>${l} and end>start`)
    const stream = gpu.map(t=>`select deviceId gpu,start,max(start,${l}) a,min(end,${h}) b,
      ${+(t===K)} k,${+(t===M)} m, ${+(t===K)}*(start>=${l} and end-start<5000) tiny
      from ${t.t} where start>=${l-t.dur} and start<${h} and end>${l} and end>start`).join(' union all ')+' order by start'
    // Include bin boundaries in the sweep, so long events contribute to every bin.
    const rows = await query(`with recursive
      ops as (${parts.join(' union all ')}),
      ticks(i) as (select 0 union all select i+1 from ticks where i<${n}),
      edges(gpu,t,k,m,busy,tiny,bin) as (
        select gpu,a,k,m,1,tiny,null from ops union all
        select gpu,b,-k,-m,-1,0,null from ops union all
        select gpu,${l}+cast(i*${h-l}.0/${n} as integer),0,0,0,0,i from (select distinct gpu from ops) cross join ticks),
      sums as (select gpu,t,sum(k) k,sum(m) m,sum(busy) busy,sum(tiny) tiny,max(bin) bin from edges group by gpu,t),
      seg as (select gpu,t,lead(t) over w-t d,sum(k) over w k,sum(m) over w m,sum(busy) over w busy,
        tiny,max(bin) over w bin from sums window w as (partition by gpu order by t)),
      runs as (select *,sum(busy>0) over(partition by gpu order by t) grp from seg where d>0),
      spans as (select *,sum(case when busy=0 then d else 0 end) over(partition by gpu,grp) gap from runs)
      select gpu,bin,sum(d*(busy>0)) busy,sum(k*d) work,sum(d*(k>0 and m>0)) overlap,
      sum(d*(m>0)) copy,sum(tiny) tiny,max(gap) gap,max(k) peak,sum(d) width
      from spans group by gpu,bin order by gpu,bin`,{sweep:true,l,h,n,sql:stream})
    const devices = new Map()
    gpuIds ??= await query(gpu.map(t=>'select distinct deviceId gpu from '+t.t).join(' union ')+' order by gpu')
    for (const v of rows) {
      const x = devices.get(v.gpu) || {gpu:v.gpu,busy:0,work:0,overlap:0,copy:0,tiny:0,gap:0,peak:0,bins:[]}
      for (const key of ['busy','work','overlap','copy','tiny']) x[key]+=v[key]
      x.peak=Math.max(x.peak,v.peak)
      x.gap=Math.max(x.gap,v.gap)
      x.bins.push([v.busy/v.width,v.work/v.width])
      devices.set(v.gpu,x)
    }
    return {rows:gpuIds.map(({gpu})=>devices.get(gpu) || {gpu,busy:0,work:0,copy:0,overlap:0,tiny:0,peak:0,gap:h-l,bins:Array.from({length:n},()=>[0,0])})}
  }

  const nvName = "coalesce(n.text,s.value,'')"
  async function projection(l,h,{filter,id,offset=0}) {
    if (!R || !N || !gpu.length) return {rows:[]}
    const text = filter ? ' and instr(lower('+nvName+'),lower('+quote(filter)+'))>0' : ''
    const scope = id!=null ? 'n.rowid='+int(id) : range(l,h,'n.') + text
    const same = (await cols(N.t)).has('endGlobalTid') ? 'and (n.endGlobalTid is null or n.endGlobalTid=0 or n.endGlobalTid=n.globalTid)' : ''
    const parts = gpu.map(t=>{
      const from = t===K ? 'jobs j cross join '+t.t+' k' : t.t+' k cross join jobs j'
      return 'select j.id,k.start a,k.end b from '+from+
        ' where j.c=k.correlationId and j.pid=k.globalPid and k.start>=j.launch'
    })
    const rows = await query(`with ranges as materialized (
      select n.rowid id,n.start a,n.end b,n.globalTid tid,substr(${nvName},1,240) name
      from ${N.t} n left join StringIds s on s.id=n.textId
      where ${scope} and n.end>n.start ${same} and exists(select 1 from ${R.t} api where api.start>=n.start and api.start<n.end and +api.globalTid=n.globalTid and api.end<=n.end) order by n.start,n.rowid limit 2000 offset ${Math.max(0,int(offset))}),
      jobs as materialized (select n.id,r.correlationId c,(r.globalTid & -16777216) pid,r.start launch
      from ranges n cross join ${R.t} r where r.start>=n.a and r.start<n.b and r.end<=n.b and +r.globalTid=n.tid),
      ops as (${parts.join(' union all ')}),
      per as (select id,min(a) a,max(b) b,sum(b-a) total,count(*) calls from ops group by id)
      select n.name,n.id,n.a cpuA,n.b cpuB,p.a,p.b,p.total,p.calls from ranges n left join per p using(id)
      order by n.a,n.id`)
    const byName = new Map()
    for (const v of rows) {
      if (!v.calls) continue
      const x = byName.get(v.name) || {name:v.name,n:0,cpu:0,span:0,total:0,calls:0,peak:-1}
      x.n++; x.calls+=v.calls; x.cpu+=v.cpuB-v.cpuA; x.span+=v.b-v.a; x.total+=v.total
      if (v.b-v.a>x.peak) Object.assign(x,{a:v.a,b:v.b,peak:v.b-v.a,id:v.id})
      byName.set(v.name,x)
    }
    return {rows:[...byName.values()].sort((x,y)=>y.total-x.total).slice(0,100),
      events:rows.filter(v=>v.calls).slice(0,250), scanned:rows.length}
  }
  async function hardware(l,h) {
    const c=await cols('GPU_METRICS'), meta=await cols('TARGET_INFO_GPU_METRICS')
    if (!c.has('value') || !meta.has('metricName')) return {missing:'没有 GPU Metrics 采样。请在支持的采集设备上启用 --gpu-metrics-devices。'}
    const type=c.has('typeId')?'v.typeId':'0'
    const match=meta.has('typeId') && c.has('typeId')?'and m.typeId=v.typeId':''
    const rows=await query(`select ${type} device,m.metricName name,cast((v.timestamp-(${l}))*128.0/${h-l} as int) bin,
      avg(v.value) value,max(v.value) peak,count(*) n from GPU_METRICS v join TARGET_INFO_GPU_METRICS m
      on v.metricId=m.metricId ${match} where timestamp>=${l} and timestamp<${h}
      group by 1,2,3 order by 1,2,3 limit 32768`)
    return {rows}
  }
  async function cpu(l,h) {
    const c=await cols('SCHED_EVENTS')
    if (!c.has('isSchedIn')) return {missing:'未记录 CPU 上下文切换。请在采集时启用 CPU Context Switch。'}
    const core=c.has('cpu')?'cpu':c.has('cpuId')?'cpuId':"'-'"
    const cte=`with changes as (
      select globalTid tid,${core} core,start,isSchedIn,
        lead(start) over(partition by globalTid order by start,rowid) stop,
        lead(isSchedIn) over(partition by globalTid order by start,rowid) nextIn
        from SCHED_EVENTS where globalTid<>0),
      slices as (select tid,core,max(start,${l}) a,min(stop,${h}) b from changes
        where start<${h} and stop>${l} and isSchedIn<>0 and nextIn=0)`
    const rows=await query(cte+` select tid & 16777215 thread,(tid >> 24) & 16777215 pid,core,count(*) n,sum(b-a) total,
        a,b,max(b-a) peak from slices group by tid,core order by total desc limit 150`)
    const n=Math.min(h-l,64)
    const samples=await query(cte+`, bins(bin) as (select 0 union all select bin+1 from bins where bin<${n-1}),
      ticks as (select bin,${l}+cast(bin*${h-l}.0/${n} as integer) x,${l}+cast((bin+1)*${h-l}.0/${n} as integer) y from bins)
      select core,bin,y-x width,sum(min(b,y)-max(a,x)) running from slices join ticks on b>x and a<y
      group by core,bin order by core,bin limit 4096`)
    return {rows,samples}
  }
  async function graph(l,h) {
    if (!K || !(await cols(K.t)).has('graphId')) return {missing:'没有 CUDA Graph 标识。'}
    const rows=await query(`select k.graphId graph,k.graphNodeId node,k.deviceId gpu,s.value name,
      count(*) n,sum(k.end-k.start) total,k.rowid id,k.start a,k.end b,max(k.end-k.start) peak
      from ${K.t} k left join StringIds s on s.id=k.shortName where ${range(l,h,'k.')}
      and k.graphId is not null and k.graphId<>0 group by k.globalPid,k.deviceId,k.graphId,k.graphNodeId,k.shortName
      order by total desc limit 150`)
    return rows.length?{rows}:{missing:'区间内没有可识别的 Graph 节点。需有 Graph 工作负载并采集节点级 CUDA Graph 跟踪。'}
  }
  async function patterns(l,h) {
    if(!K)return {missing:'报告没有 Kernel 记录'}
    const fields=await cols(K.t)
    if(!fields.has('streamId')||!fields.has('deviceId'))return {missing:'缺少 GPU 或 Stream 编号，无法分流匹配'}
    const field=k=>fields.has(k)?k:'null'
    const source=`from ${K.t} where ${range(l,h)} and end>start`
    const [{n}]=await query(`select count(*) n ${source}`)
    if(n>50000){
      // Suggest the busiest of 512 equal bins. Subdivide on the next
      // request if an unusually dense bin still exceeds the scan limit.
      const width=Math.ceil((h-l)/512)
      const bins=await query(`select cast((start-(${l}))/${width} as integer) bin,count(*) hits
        ${source} group by 1 order by 1`)
      let left=0
      for(let i=1;i<bins.length;i++)if(bins[i].hits>bins[left].hits)left=i
      let right=left,hits=bins[left].hits
      // Keep nearby instances for comparisons without transferring a full trace.
      while(hits<12000&&(left>0||right+1<bins.length)){
        const before=bins[left-1],after=bins[right+1]
        const prev=!after||(before&&bins[left].bin-before.bin<=after.bin-bins[right].bin)
        const next=prev?before:after
        if(hits+next.hits>25000)break
        hits+=next.hits
        if(prev)left--
        else right++
      }
      const a=l+bins[left].bin*width,b=Math.min(h,l+(bins[right].bin+1)*width)
      return {missing:`区间有 ${n.toLocaleString()} 个 Kernel，超过 50,000 个，请缩小范围`,
        peak:b-a<h-l?{a,b,hits}:null}
    }
    // SSH responses are capped at 40,000 rows per query.
    const sql=`select rowid id,start a,end b,deviceId gpu,streamId stream,
      ${field('globalPid')} pid,${field('contextId')} ctx,
      coalesce(${field('demangledName')},shortName) sym,shortName short
      ${source} order by start,rowid limit 25000`
    const rows=await query(sql)
    if(n>25000)rows.push(...await query(sql+' offset 25000'))
    const ids=[...new Set(rows.flatMap(r=>[r.sym,r.short]).filter(Number.isSafeInteger))]
    const names={}
    for(let i=0;i<ids.length;i+=1000){
      const batch=ids.slice(i,i+1000)
      for(const {id,name} of await query(`select id,substr(value,1,1024) name from StringIds where id in (${batch})`))
        names[id]=name
    }
    return {rows,names}
  }
  const actions={
    layers:layerScanner(query,K,cols),
    patterns,
    ...explorers(query,tracks,cols),
    overview:async(l,h)=>overview(query,K,R,(await activity(l,h)).rows,l,h,K?await cols(K.t):new Set()),
    streams:(l,h)=>streamBins(query,K,l,h),
    activity,launch,memory,sync,projection,hardware,cpu,graph}
  async function inspect(input) {
    const {l,h,view}=input
    bounds(l,h)
    if (!Object.hasOwn(actions,view)) throw Error('未知分析类型')
    return actions[view](l,h,input)
  }
  async function anchor(filter,index) {
    const first = Math.min(...tracks.map(x=>x.a))
    if (!filter) return first
    if (!N) throw Error('缺少 NVTX 轨道')
    const [hit]=await query(`select n.start a from ${N.t} n left join StringIds s on n.textId=s.id
      where n.end>n.start and instr(${nvName},${quote(filter)})>0 order by n.start,n.rowid limit 1 offset ${Math.max(0,int(index)-1)}`)
    if (!hit) throw Error('报告中找不到指定的 NVTX 或迭代序号')
    return hit.a
  }
  let recent
  async function distribution(l,h,mode) {
    const key=[l,h,mode].join(':')
    if (recent?.key===key) return recent.value
    const value=await computeDistribution(l,h,mode)
    recent={key,value}
    return value
  }
  async function computeDistribution(l,h,mode) {
    bounds(l,h)
    if (!K) return {rows:[],bins:[]}
    const dim=mode==='grid'?"printf('%dx%dx%d / %dx%dx%d',gridX,gridY,gridZ,blockX,blockY,blockZ)":
      mode==='stream'?"printf('GPU %d / S%d',deviceId,streamId)":"''"
    const symbol = mode==='signature' ? await signatureKey(query,K.t) : 'shortName'
    const rows=await query(`with jobs as (select ${symbol} k,${dim} dim,end-start d from ${K.t}
        where ${range(l,h)}), ranked as (select *,row_number() over(partition by k,dim order by d) rn,
        count(*) over(partition by k,dim) n from jobs)
      select s.value name,dim,n,sum(d) total,max(case when rn=(n+1)/2 then d end) p50,
        max(case when rn=(9*n+9)/10 then d end) p90,max(case when rn=(99*n+99)/100 then d end) p99
      from ranked join StringIds s on s.id=k group by k,dim order by total desc limit 12000`)
    if (rows.length===12000) throw Error('对比分组过多，请缩小区间或按名称分组')
    const bins=await query(`select cast((start-(${l}))*256.0/${h-l} as int) bin,count(*) n from ${K.t}
      where ${range(l,h)} group by 1`)
    const events=await query(`select start a,end b,streamId stream,deviceId gpu,shortName k from ${K.t}
      where ${range(l,h)} order by start limit 301`)
    if (events.length && events.length<=300) {
      const ids=[...new Set(events.map(e=>int(e.k)))]
      const names=await query('select id,substr(value,1,180) name from StringIds where id in ('+ids.join(',')+')')
      const map=new Map(names.map(v=>[v.id,v.name]))
      for(const e of events) e.name=map.get(e.k)
    }
    return {rows,bins,events:events.length<=300?events:[]}
  }
  async function duo(other,input) {
    const {filter,index=1,indexB=1,mode}=input
    const [x,y]=await Promise.all([anchor(filter,index),other.anchor(filter,indexB)])
    const full=input.full
    const l=full?Math.min(...tracks.map(t=>t.a)):input.l
    const h=full?Math.max(...tracks.map(t=>t.b)):input.h
    bounds(l,h)
    const bl=full?other.info.a:l-x+y, bh=full?other.info.b:h-x+y
    const [a,b]=await Promise.all([distribution(l,h,mode),other.distribution(bl,bh,mode)])
    const map=new Map()
    for(const [list,side] of [[a.rows,'a'],[b.rows,'b']]) for(const v of list) {
      const id=JSON.stringify([v.name,v.dim])
      const item=map.get(id)||{name:v.name,dim:v.dim}
      item[side]=v
      map.set(id,item)
    }
    const da=int(input.da??1),db=int(input.db??1)
    if(da<1||db<1) throw Error('归一化数量应为正整数')
    const rows=[...map.values()]
    const summary={a:0,b:0,added:0,removed:0,slower:0,faster:0}
    for(const row of rows) {
      Object.assign(row,explain(row.a,row.b,da,db))
      summary.a+=(row.a?.total||0)/da
      summary.b+=(row.b?.total||0)/db
      if(!row.a)summary.added++
      else if(!row.b)summary.removed++
      else if(row.delta>0)summary.slower++
      else if(row.delta<0)summary.faster++
    }
    rows.sort((u,v)=>Math.abs(v.delta)-Math.abs(u.delta))
    const filtered=rows.filter(v=>input.state==='added'?!v.a:input.state==='removed'?!v.b:input.state==='slower'?v.a&&v.delta>0:input.state==='faster'?v.b&&v.delta<0:true)
    return {summary,rows:filtered.slice(0,200),count:filtered.length,x,y,l,h,bl,bh,
      clipped:bl<other.info.a || bh>other.info.b,series:[a.bins,b.bins],events:[a.events,b.events]}
  }
  return {inspect,anchor,distribution,duo,eventSource}
}
