import { explain } from './insights.mjs'

function integer(n) {
  if(!Number.isSafeInteger(n)) throw Error('无效的时间或事件编号')
  return n
}
const median=values=>{
  const sorted=values.slice().sort((a,b)=>a-b)
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2
}

// Match in the same process. Reused correlation IDs belong to the latest preceding call.
const runtime=(R,alias)=>`select rr.rowid from ${R.t} rr
  where rr.correlationId=${alias}.correlationId and (rr.globalTid & -16777216)=${alias}.globalPid
  and rr.start<=${alias}.start order by rr.start desc,rr.rowid desc limit 1`

export function explorers(query,tracks,cols) {
  const gpu=tracks.filter(t=>['Kernel','Memcpy','Memset'].includes(t.label))
  const K=gpu.find(t=>t.label==='Kernel'), R=tracks.find(t=>t.label==='CUDA API')
  // Check all tracked streams before interpreting a single-stream gap.
  async function sequenceGap(l,h,{device}){
    integer(device)
    for(const t of gpu){
      const rows=await query(`select 1 from ${t.t} where deviceId=${device} and start<${h}
        and end>${l} and end>start limit 1`)
      if(rows.length)return {occupied:true}
    }
    return gap(l,h,{device})
  }
  async function gap(l,h,{device}) {
    integer(device)
    const events=[]
    for(const t of gpu) {
      const c=await cols(t.t)
      const linked=R && c.has('globalPid') && c.has('correlationId')
      const rows=await query(`select rowid id,start a,end b,
        ${c.has('streamId')?'streamId':'null'} stream,
        ${linked?'('+runtime(R,'k')+')':'null'} api
        from ${t.t} k where deviceId=${device} and start=${h} and end>start limit 2`)
      for(const row of rows)events.push({...row,label:t.label})
    }
    const next=events[0]
    const result={next,ambiguous:events.length>1,related:[]}
    if(R) {
      result.related=await query(`select r.rowid id,r.start a,r.end b,s.value name
        from ${R.t} r left join StringIds s on s.id=r.nameId
        where r.start>=${l-R.dur} and r.start<${h} and r.end>${l}
        order by min(r.end,${h})-max(r.start,${l}) desc limit 12`)
    }
    if(!next?.api || result.ambiguous)return result
    const [api]=await query(`select r.rowid id,r.start a,r.end b,s.value name from ${R.t} r
      left join StringIds s on s.id=r.nameId where r.rowid=${integer(next.api)}`)
    if(!api)return result
    const before=Math.min(h-l,Math.max(0,api.a-l)), after=Math.min(h-l,Math.max(0,h-api.b))
    const parts=[before,h-l-before-after,after]
    const graph=/graphlaunch/i.test(api.name)
    return {...result,api,parts,graph,offset:h-api.b,
      lead:['提交前间隔较长，检查 CPU 线程和数据准备','关联 API 覆盖较多，检查调用耗时及采集开销',
        graph?'图提交后间隔较长，检查图内依赖和其他流':'提交后间隔较长，检查流依赖与队列'][parts.indexOf(Math.max(...parts))]}
  }

  let cached
  async function replays() {
    if(cached)return cached
    const missing='未找到可关联的 CUDA Graph Replay。需要 CUDA Runtime 和节点级 Kernel 记录。可使用迭代对比手动设置 A / B。'
    if(!K||!R)return {missing,rows:[]}
    const fields=await cols(K.t)
    if(!fields.has('correlationId')||!fields.has('globalPid'))return {missing,rows:[]}
    const graph=fields.has('graphId')?'k.graphId':'null'
    // Group by launch row, not graphId. One graph can be replayed many times.
    const rows=await query(`with calls as (
      select r.rowid launch,k.globalPid pid,r.start x,r.end y,k.deviceId gpu,${graph} graph,k.start a,k.end b
      from ${R.t} r join StringIds s on s.id=r.nameId
      join ${K.t} k on k.correlationId=r.correlationId and k.globalPid=(r.globalTid & -16777216)
      and r.rowid=(${runtime(R,'k')})
      where (s.value like 'cudaGraphLaunch%' or s.value like 'cuGraphLaunch%') and k.end>k.start
    ), ordered as (select *,max(b) over(partition by launch,gpu order by a,b
      rows between unbounded preceding and 1 preceding) prev from calls)
    select launch,pid,gpu,x,y,min(graph) graph,min(a) a,max(b) b,count(*) n,sum(b-a) work,
      sum(max(0,a-coalesce(prev,a))) gap,max(max(0,a-coalesce(prev,a))) longest
    from ordered group by launch,gpu order by x,launch,gpu limit 20001`)
    if(!rows.length)return {missing,rows}
    if(rows.length>20000)return {missing:'超过 20,000 次 Replay，请缩短采集范围或使用手动区间对比',rows:[]}
    const groups=new Map()
    rows.forEach((v,i)=>{
      v.number=i+1
      v.span=v.b-v.a
      const key=[v.pid,v.gpu,v.graph,v.n].join('/')
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(v)
    })
    for(const list of groups.values()){
      const mid=median(list.map(v=>v.span))
      const mad=median(list.map(v=>Math.abs(v.span-mid)))
      const typical=list.reduce((a,b)=>Math.abs(a.span-mid)<=Math.abs(b.span-mid)?a:b)
      let previous
      for(const v of list){
        if(previous){
          v.prevNumber=previous.number
          v.previous=v.a-previous.b
        }
        previous=v
        v.median=mid
        v.typical=typical.number
        v.slow=list.length>=3 && v.span-mid>Math.max(mid*.1,3*mad)
      }
    }
    return cached={rows}
  }

  async function sample(input,mode) {
    let where,meta
    if(input.number!=null) {
      const v=(await replays()).rows[integer(input.number)-1]
      if(!v)throw Error('找不到该 Replay')
      meta=v
      where=`k.deviceId=${integer(v.gpu)} and k.start>=${integer(v.a)} and k.start<${integer(v.b)}
        and k.end>k.start and (${runtime(R,'k')})=${integer(v.launch)}`
    } else {
      const a=integer(input.a), b=integer(input.b)
      if(a>=b||!Number.isSafeInteger(b-a))throw Error('区间无效')
      meta={a,b,span:b-a}
      where=`k.start>=${a} and k.start<${b}`
    }
    const symbol=mode==='signature' && (await cols(K.t)).has('demangledName')?
      'coalesce(k.demangledName,k.shortName)':'k.shortName'
    const rows=await query(`select ${symbol} key,s.value name,count(*) n,sum(k.end-k.start) total,
      k.rowid id,k.start a,k.end b,max(k.end-k.start) peak from ${K.t} k
      left join StringIds s on s.id=${symbol} where ${where} group by ${symbol} limit 12001`)
    if(rows.length>12000)throw Error('分组过多，请缩小选区')
    return {meta,rows}
  }
  async function iteration(l,h,{left,right,mode}) {
    if(!K)throw Error('没有 Kernel 记录')
    const a=await sample(left,mode),b=await sample(right,mode)
    const map=new Map()
    for(const [side,data] of [['a',a],['b',b]])for(const row of data.rows){
      if(!map.has(row.key))map.set(row.key,{name:row.name||String(row.key)})
      map.get(row.key)[side]=row
    }
    const rows=[...map.values()]
    for(const row of rows)Object.assign(row,explain(row.a,row.b,1,1))
    rows.sort((x,y)=>Math.abs(y.delta)-Math.abs(x.delta))
    const volume=rows.reduce((n,v)=>n+v.volume,0)
    const rate=rows.reduce((n,v)=>n+v.rate,0)
    return {volume,rate,a:a.meta,b:b.meta,count:rows.length,delta:rows.reduce((n,v)=>n+v.delta,0),rows:rows.slice(0,200)}
  }
  return {gap,sequenceGap,replays,iteration}
}
