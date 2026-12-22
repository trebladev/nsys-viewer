import {reportTable} from './tables.js'

export function renderDiff(r,args,{$,fmt,titleRow,signalChart,colorFor,countText,percent}) {
  const {l,h,bl,bh,events,series}=r
  const unit=$('unit').value
  const linked=!args.full
  $('note').textContent=(linked?(args.filter?'按 NVTX 起点对齐，B 偏移 ':'仅按报告起点对齐，未匹配迭代，B 偏移 ')+fmt(r.y-r.x):'各自全程，横轴按比例显示')+
    ' · B − A · 次数影响按 A 均值，单次耗时影响按 B 次数 · '+r.count+' 组，显示前 200 · 分位数按单次调用 · 数量按当前窗口手填'+
    (r.clipped?' · 已裁剪至双方共同采集区间，请核对归一化数量':'')
  const s=r.summary
  const signed=n=>(n>0?'+':'')+fmt(n)
  const coverage=r.coverage.map((v,i)=>{
    if(!v)return '无 Kernel 轨道'
    const width=i?bh-bl:h-l
    return fmt(v.busy)+' ('+(100*v.busy/width).toFixed(2)+'% · 跨界 '+v.crossing+' 次)'
  })
  titleRow('窗口内 Kernel 覆盖 · 所有 GPU 与流取并集，按边界裁剪，未归一化　A '+coverage[0]+' → B '+coverage[1])
  titleRow('按启动时间计完整调用 · Kernel 累计'+(unit?'/'+unit:'')+'  '+fmt(s.a)+' → '+fmt(s.b)+'  ·  Δ '+fmt(s.b-s.a)+
    '  ·  增加 '+s.slower+'  减少 '+s.faster+'  新增 '+s.added+'  消失 '+s.removed)
  titleRow('累计差值分解'+(unit?'/'+unit:'')+'　次数变化（含新增及消失） '+signed(s.volume)+'　单次耗时变化 '+signed(s.rate)+
    (r.coverage.some(v=>v?.crossing)?'　跨界调用可能只计入覆盖，或计入超出窗口的完整耗时。':''))
  const peak=Math.max(1,...series.flat().map(v=>v.n))
  const detailed=events.some(x=>x.length)&&events.every((list,i)=>list.length||(!series[i].length&&!r.coverage[i]?.busy))
  for(const [i,left,right] of [[0,l,h],[1,bl,bh]]) {
    const bins=Array(256).fill(0)
    for(const v of series[i])bins[v.bin]=v.n
    const items=detailed?events[i].map(e=>({x:Math.max(0,(e.a-left)/(right-left)),end:Math.min(1,(e.b-left)/(right-left)),
      row:Math.abs(e.stream||0)%3,color:colorFor(e.name||'Kernel'),title:e.name+' · GPU '+e.gpu+' / S'+e.stream+' · '+fmt(e.b-e.a)})):[]
    signalChart((i?'B':'A')+(detailed?' · 窗口内 Kernel':' · 启动次数'),bins,fmt(right-left),i?'#8a77d9':'#0ba996',peak,items,linked)
  }
  const pair=(v,fn)=>[v.a?fn(v.a,args.da):'—',v.b?fn(v.b,args.db):'—'].join('\n')
  reportTable(['Kernel / 分组 · A 在上','次数'+(unit?'/'+unit:''),'累计'+(unit?'/'+unit:''),'差值','变化','次数影响','单次耗时影响','单次均值','P50','P90','P99'],r.rows,
    v=>[v.name+(v.dim?'\n'+v.dim:''),pair(v,(x,d)=>unit?(x.n/d).toFixed(3):countText(x.n)),
      pair(v,(x,d)=>fmt(x.total/d)),(v.delta>0?'+':'')+fmt(v.delta),
      !v.a?'新增':!v.b?'消失':percent(v.delta,v.a.total/args.da),fmt(v.volume),fmt(v.rate),pair(v,x=>fmt(x.total/x.n)),
      ...['p50','p90','p99'].map(k=>pair(v,x=>fmt(x[k])))])
}
