import {reportTable} from './tables.js'

export function layerPanel({call,go,fmt,range,jump,zoom,paint,bar,button,title}){
  const strip=document.getElementById('layerTrack')
  const note=document.getElementById('note')
  let run,index=0,data,tiles=[]
  function reset(){
    run=undefined
    index=0
    data=null
    strip.hidden=true
  }
  function select(i){
    index=i
    display()
    zoom(data.layers[i])
  }
  function fit(){
    zoom({a:data.layers[0].a,b:data.layers.at(-1).b})
  }
  function display(){
    const {layers,runs,total,phase,count,excluded}=data
    const row=runs[run],v=layers[index]
    document.getElementById('result').replaceChildren()
    const pre=runs.filter(r=>r.phase==='Prefill').length
    note.textContent='全报告 · 完整候选 '+runs.length+' / '+total+' 轮 · Prefill '+pre+' · Decode '+(runs.length-pre)+
      ' · 层号按执行顺序推断，投影与融合语义为估计。'
    const tools=bar()
    const picker=document.createElement('select')
    picker.setAttribute('aria-label','执行轮次')
    runs.forEach((r,i)=>picker.add(new Option('#'+(i+1)+' '+r.phase+(r.launch>=0?' · Graph':' · 非图')+' · '+fmt(r.a-range().base),i)))
    picker.value=run
    picker.onchange=()=>{run=+picker.value;go('layers')}
    const step=n=>button(n>0?'下一层':'上一层',()=>select((index+n+layers.length)%layers.length))
    tools.append(picker,button('整轮',fit),step(-1),step(1),button('定位 L'+index,()=>zoom(v)))
    title('32 层 · (3 GDN + 1 Full) × 8 · '+count+' 个层内 Kernel · 不含输出头'+
      (excluded?' · 排除 '+excluded+' 个初始化操作':'')+' · GPU '+row.gpu+' / C'+row.ctx)
    const grid=bar()
    grid.classList.add('layerGrid')
    for(const item of layers){
      const b=button('L'+item.index,()=>select(item.index),item.kind+' + MLP · '+fmt(item.span))
      b.dataset.kind=item.kind
      b.setAttribute('aria-pressed',String(item===v))
      grid.append(b)
    }
    const mid=v.events[v.split].a
    title('L'+index+' · '+v.kind+' '+fmt(mid-v.a)+' → MLP '+fmt(v.b-mid)+' · 跨度 '+fmt(v.span)+
      ' · Kernel 覆盖 '+fmt(v.busy)+' · 层内间隙 '+fmt(v.span-v.busy)+
      ' · '+v.events.length+' 核 · 点击行定位，流间可能并行')
    reportTable(['阶段','推断角色','Kernel','Stream','层内起点','耗时'],v.events,
      e=>[v.events.indexOf(e)<v.split?v.kind:'MLP',e.role,e.name,e.stream,fmt(e.a-v.a),fmt(e.b-e.a)],
      e=>jump('Kernel',e))
    strip.hidden=false
    paint()
  }
  async function show(valid){
    if(data&&data.run===run)return display()
    note.textContent='正在跨流验证各轮结构…'
    const result=await call('layers',run==null?{}:{run})
    if(!valid())return
    if(result.missing){
      note.textContent=result.missing
      bar().append(button('查看单流模式',()=>go('patterns')))
      return
    }
    data=result
    run=data.run
    display()
    fit()
  }
  function draw(context,pad,width,l,h,theme){
    if(strip.hidden||!data)return
    strip.style.width=width+'px'
    const g=context(strip,54)
    g.fillStyle=theme.hint||'#8195ac'
    g.fillText(data.phase+' · 32 层',8,19,pad-12)
    g.fillText('Attention / MLP',8,44,pad-12)
    const x=t=>pad+Math.max(0,Math.min(1,(t-l)/(h-l)))*(width-pad)
    tiles=[]
    for(const v of data.layers){
      if(v.a>=h||v.b<=l)continue
      const a=x(v.a),b=x(v.b),m=x(v.events[v.split].a)
      tiles.push({a,b,i:v.index})
      const color=v.kind==='GDN'?'#62d8c0':'#91b9ff'
      for(const [left,right,y,label,bg] of [[a,b,2,'L'+v.index,index===v.index?'#ffc266':color],
        [a,m,28,v.kind,color],[m,b,28,'MLP','#d3b2ee']]){
        if(right<=left)continue
        g.fillStyle=bg
        g.fillRect(left,y,Math.max(1,right-left-1),23)
        g.fillStyle='#112533'
        if(right-left>21)g.fillText(label,left+3,y+16,right-left-6)
      }
    }
  }
  strip.onclick=e=>{
    const tile=tiles.find(t=>t.a<=e.offsetX&&e.offsetX<t.b)
    if(tile)select(tile.i)
  }
  return {show,reset,draw}
}
