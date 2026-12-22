// Signals describe the recorded interval, never infer hardware saturation.
export async function overview(query, kernel, runtime, devices, l, h, fields) {
  const rows=[]
  const add=(name,value,action,view,event=null)=>rows.push({name,value,action,view,event})
  const pct=x=>(x*100).toFixed(1)+'%'
  const ms=x=>(x/1e6).toFixed(3)+' ms'
  if(kernel) {
    const graph=fields.has('graphId')?'sum(graphId<>0)':'0'
    const [top]=await query(`with groups as (
      select shortName,count(*) n,sum(end-start) cost,sum(end-start<5000) tiny,${graph} graphs,
        rowid id,start a,end b,max(end-start) peak from ${kernel.t}
      where start>=${l} and start<${h} group by shortName)
      select s.value name,g.*,sum(cost) over() total,sum(tiny) over() small,sum(n) over() calls,sum(graphs) over() nodes
      from groups g left join StringIds s on s.id=g.shortName order by cost desc limit 1`)
    if(top?.total) {
      add('耗时最高 · '+top.name,ms(top.cost)+' · '+pct(top.cost/top.total)+' · '+top.n+' 次',
        '定位最长调用，核对完整签名','kernel',{id:top.id,a:top.a,b:top.b})
      if(top.nodes && fields.has('graphNodeId'))
        add('CUDA Graph 记录',top.nodes+' / '+top.calls+' 次带 Graph ID','查看节点耗时','graph')
      if(top.n>=20 && top.peak>5*top.cost/top.n)
        add('最长调用超过均值 5 倍',top.name+' · '+ms(top.peak),'检查 P50 / P99 和不同签名','stats')
      if(top.small/top.calls>=.3) add('短 Kernel 较多',top.small+' / '+top.calls+' 次 < 5 µs',
        '检查发射间隔和融合机会','launch')
    }
  }
  const loads=devices.map(v=>v.busy/(h-l))
  if(loads.length>1 && Math.max(...loads)-Math.min(...loads)>=.2)
    add('多卡活动差异',pct(Math.min(...loads))+' – '+pct(Math.max(...loads)),'核对各卡任务分配','activity')
  for(const d of devices) {
    const gpu='GPU '+d.gpu
    if(d.busy<.8*(h-l)) add(gpu+' 未记录活动',pct(1-d.busy/(h-l))+' · 最长 '+ms(d.gap),'查看时间线空隙','gaps')
    if(d.copy>=.1*(h-l) && d.overlap<.5*d.copy)
      add(gpu+' 拷贝重叠少',ms(d.copy)+' · 重叠 '+pct(d.overlap/d.copy),'检查传输方向与小块拷贝','memory')
  }
  if(runtime) {
    const [s]=await query(`select sum(s.value like '%Synchronize%') n,
      sum(case when s.value like '%Synchronize%' then r.end-r.start else 0 end) cost,
      sum(case when s.value like '%Launch%' then r.end-r.start else 0 end) launch from ${runtime.t} r
      join StringIds s on s.id=r.nameId where r.start>=${l} and r.start<${h}`)
    if(kernel && s.launch>=.1*(h-l)) add('发射 API 累计',ms(s.launch),'核对 API 时长与排队时间','launch')
    if(s.cost>=.1*(h-l)) add('同步 API 累计',ms(s.cost)+' · '+s.n+' 次','检查等待和之前的 GPU 活动','sync')
  }
  return {rows}
}

// Attribute B−A to volume at A's rate and to rate at B's volume.
export function explain(a,b,da,db) {
  const delta=(b?.total||0)/db-(a?.total||0)/da
  const volume=a&&b ? (b.n/db-a.n/da)*(a.total/a.n) : delta
  return {delta,volume,rate:delta-volume}
}
