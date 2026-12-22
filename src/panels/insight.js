import {context} from '../timeline/canvas.js'
import {clamp,fmt,percent,countText,byteText,bandwidth,directionName,syncNames} from '../timeline/format.js'
import {reportTable} from './tables.js'

export function insightPanel({$,timelineWheel,remember,setView,jumpTo,switchTo,runInsight,colorFor,focusRange,state}){
  function titleRow(text) {
    const el=document.createElement('div')
    el.className='reportTitle'
    el.textContent=text
    $('result').append(el)
  }
  function signalChart(label,values,summary,color,scale=0,items=[],sync=false) {
    const row=document.createElement('div')
    row.className='signal'
    const name=document.createElement('span'),c=document.createElement('canvas'),tail=document.createElement('span')
    name.textContent=name.title=label
    tail.textContent=tail.title=summary
    row.append(name,c,tail)
    $('charts').append(row)
    const peak=scale||Math.max(1,...values.filter(Number.isFinite))
    const paintChart=()=>{
      const w=c.clientWidth, ctx=context(c,34)
      ctx.fillStyle=color
      if(!items.length) {
        values.forEach((v,i)=>{
          if(v==null)return
          const height=Math.max(1,Math.min(32,32*v/peak))
          ctx.fillRect(i*w/values.length,33-height,Math.max(1,w/values.length),height)
        })
      } else {
        for(const item of items){
          ctx.fillStyle=item.color||color
          ctx.fillRect(item.x*w,2+item.row*10,Math.max(1,(item.end-item.x)*w-.5),9)
        }
      }
    }
    paintChart()
    c.onpointermove=e=>{
      const f=e.offsetX/Math.max(1,c.clientWidth)
      const hit=items.find(v=>v.row===Math.floor((e.offsetY-2)/10)&&v.x<=f&&v.end>=f)
      c.title=hit?.title || (items.length?'':label+' · '+(values[Math.floor(f*values.length)]?.toFixed(3)??'无采样'))
    }
    if(sync) {
      c.onwheel = e => timelineWheel(e, $('panels'), c.clientWidth, 0, true)
      let start
      c.onpointerdown=e=>{start=e.offsetX;c.setPointerCapture(e.pointerId)}
      c.onpointerup=e=>{
        if(start==null||Math.abs(start-e.offsetX)<3)return
        const {L,H}=state()
        const t=x=>L+(H-L)*clamp(x/c.clientWidth,0,1)
        $('extent').value='range'
        remember()
        setView(t(Math.min(start,e.offsetX)),t(Math.max(start,e.offsetX)))
        start=null
      }
    }
  }
  function renderInsight(view,r,l,h) {
    const {model,A,page}=state()
    const rows=r.rows||[],note=$('note')
    if(r.missing){ note.textContent=r.missing; return }
    if(!rows.length&&!r.events?.length&&view!=='projection') {
      note.textContent='当前区间没有匹配的记录'
      return
    }
    if(view==='overview'){
      note.textContent=(model.quality?.errors||model.quality?.warnings?'⚠ 有采集告警 · ':'')+
        '点击一行深入查看。活动按选区裁剪，调用按起点统计，累计时长可重叠。未记录活动不代表硬件空闲。'
      reportTable(['观察项','选区统计','下一步'],rows,v=>[v.name,v.value,v.action],v=>{
        if(v.view==='kernel')return jumpTo('Kernel',v.event)
        if(['gaps','stats'].includes(v.view))return switchTo(v.view)
        $('view').value=v.view
        runInsight()
      })
      return
    }
    if(view==='launch'){
      note.textContent='排除 Graph Launch，请在 Graph Replay 查看。间隔为执行开始减 API 返回，负值表示重叠。排队只累计正值。点击定位最长排队。'
      reportTable(['Kernel','关联次数','平均 API','平均间隔','提前开始次数','平均排队','平均执行','平均端到端','最长排队'],rows,
        v=>[v.name,countText(v.n),fmt(v.api),fmt(v.offsetNs),v.early,fmt(v.queue),fmt(v.exec),fmt(v.elapsed),fmt(v.peak)],v=>jumpTo('Kernel',v))
    } else if(view==='memory'){
      note.textContent='按传输开始计入完整调用 · 有效带宽按总字节 / 累计耗时计算。点击定位具体传输。'
      reportTable(['方向','GPU','次数','传输量','累计耗时','有效带宽','小于 4 KiB','最慢'],rows,
        v=>[directionName(v.kind),v.gpu,countText(v.n),byteText(v.bytes),fmt(v.total),bandwidth(v.bytes,v.total),countText(v.small),fmt(v.peak)],v=>jumpTo('Memcpy',v))
      titleRow('耗时最长的传输 · 最多 40 次')
      reportTable(['方向','GPU','相对开始','传输量','耗时','有效带宽'],r.events,
        v=>[directionName(v.kind),v.gpu,fmt(v.a-A),byteText(v.bytes),fmt(v.b-v.a),bandwidth(v.bytes,v.b-v.a)],v=>jumpTo('Memcpy',v))
    } else if(view==='sync'){
      note.textContent='CPU 侧 API 耗时包括调用开销。Stream wait 表示流依赖，不计作 CPU 阻塞。点击同步事件查看关联 API 和 Event 来源。'
      if(rows.length)reportTable(['同步 API','次数','CPU 累计','平均','最长'],rows,
        v=>[v.name,countText(v.n),fmt(v.total),fmt(v.total/v.n),fmt(v.peak)],v=>jumpTo('CUDA API',v))
      titleRow('同步记录 · 前 80 次按时长排序，前 20 次回看 10 ms 内的 GPU 记录空隙')
      reportTable(['类型','GPU / Stream','Event ID','相对开始','耗时','之前的空隙'],r.events,
        v=>[syncNames[v.kind]||v.kind,v.gpu+' / '+v.stream,v.event,fmt(v.a-A),fmt(v.b-v.a),v.gap==null?'—':fmt(v.gap)],v=>jumpTo('Sync',v))
    } else if(view==='activity'){
      note.textContent='记录覆盖率合并 Kernel、Memcpy 和 Memset。重叠率以拷贝覆盖时间为分母。曲线按时间分桶，不能代表 SM 利用率。'
      for(const v of rows){
        signalChart('GPU '+v.gpu+' · 覆盖率 %',v.bins.map(p=>p[0]*100),percent(v.busy,h-l),'#0cb59e',100)
        signalChart('并发 Kernel',v.bins.map(p=>p[1]),'峰值 '+v.peak,'#6786df',Math.max(1,v.peak))
      }
      reportTable(['GPU','活动时间','空隙占比','最长空隙','算拷重叠','重叠率','平均并发','峰值','< 5 µs'],rows,
        v=>[v.gpu,fmt(v.busy),percent(h-l-v.busy,h-l),fmt(v.gap),fmt(v.overlap),percent(v.overlap,v.copy),(v.work/(h-l)).toFixed(3),v.peak,countText(v.tiny)])
    } else if(view==='projection'){
      $('pagePrev').disabled=!page
      $('pageNext').disabled=r.scanned<2000
      note.textContent='第 '+(page+1)+' 页 · 本页 '+r.scanned+' 个含 Runtime API 的同线程范围。按首末 GPU 活动投影，嵌套分别计入。点击定位最长投影。'
      if(!rows.length){note.textContent+=' 本页没有关联 GPU 活动。';return}
      const lo=Math.min(...r.events.map(v=>Math.min(v.cpuA,v.a))),hi=Math.max(...r.events.map(v=>Math.max(v.cpuB,v.b)))
      for(const [label,a,b] of [['CPU · NVTX','cpuA','cpuB'],['GPU · 投影','a','b']]){
        const segments=r.events.map((v,i)=>({x:(v[a]-lo)/(hi-lo),end:(v[b]-lo)/(hi-lo),row:i%3,
          color:colorFor(v.name),title:v.name+' · '+fmt(v[b]-v[a])}))
        signalChart(label,[],fmt(hi-lo),'#19ab96',1,segments)
      }
      reportTable(['模块 · 本页前 100','范围数','GPU 操作','CPU 累计','投影跨度累计','GPU 累计','最长跨度'],rows,
        v=>[v.name,v.n,v.calls,fmt(v.cpu),fmt(v.span),fmt(v.total),fmt(v.peak)],v=>{remember();setView(v.a,v.b);switchTo('detail')})
      titleRow('单次投影 · 前 250 个范围')
      reportTable(['NVTX','CPU 开始','GPU 开始','GPU 结束','跨度','累计执行'],r.events,
        v=>[v.name,fmt(v.cpuA-A),fmt(v.a-A),fmt(v.b-A),fmt(v.b-v.a),fmt(v.total)],v=>{remember();setView(v.a,v.b);switchTo('detail')})
    } else if(view==='hardware'){
      note.textContent='按硬件采样时间分桶 · 单位沿用原始指标。右侧为采样均值，缺样时段留空。'
      const series=new Map()
      for(const v of rows){
        const label=v.device+' · '+v.name
        const x=series.get(label)||{bins:Array(128).fill(null),sum:0,n:0}
        x.bins[v.bin]=v.value; x.sum+=v.value*v.n; x.n+=v.n
        series.set(label,x)
      }
      for(const [label,v] of series)signalChart(label,v.bins,(v.sum/v.n).toFixed(3),'#119f95')
    } else if(view==='cpu'){
      note.textContent='按线程匹配调入与调出，裁剪到当前窗口。点击定位最长调度片段。上方按核显示记录的运行时间占比。'
      const cores=new Map()
      for(const s of r.samples||[]){
        const bins=cores.get(s.core)||Array(64).fill(0)
        bins[s.bin]=100*s.running/s.width
        cores.set(s.core,bins)
      }
      for(const [core,bins] of cores)signalChart('CPU '+core,bins,'调度占比 %','#0eaa9f',100)
      reportTable(['线程','进程','CPU','运行片段','运行时长','窗口占比','最大片段'],rows,
        v=>[v.thread,v.pid,v.core,v.n,fmt(v.total),percent(v.total,h-l),fmt(v.peak)],focusRange)
    } else if(view==='graph'){
      note.textContent='按进程、设备、Graph 与节点分组 · 点击定位最慢的节点调用'
      reportTable(['Kernel','GPU','Graph ID','节点 ID','次数','累计','平均','最长'],rows,
        v=>[v.name,v.gpu,v.graph,v.node,v.n,fmt(v.total),fmt(v.total/v.n),fmt(v.peak)],v=>jumpTo('Kernel',v))
    }
  }
  return {titleRow,signalChart,renderInsight}
}
