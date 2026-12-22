import { reportTable } from './tables.js'
import { patternPanel } from './patterns.js'
import { layerPanel } from './layers.js'

const $=id=>document.getElementById(id)
function button(label,action,title=label){
  const b=document.createElement('button')
  b.textContent=label
  b.title=title
  b.onclick=action
  return b
}
function bar(){
  const el=document.createElement('div')
  el.className='exploreBar'
  $('result').append(el)
  return el
}
function table(headers,rows,format,actions){
  reportTable([...headers,'定位 / 操作'],rows,v=>[...format(v),''])
  const body=$('result').lastElementChild.tBodies[0]
  rows.forEach((v,i)=>body.rows[i].lastElementChild.append(...actions(v)))
}
export function explorerPanels({fmt,call,go,jump,zoom,range,title,paint}) {
  const patterns=patternPanel({fmt,call,openGap,jump,zoom,range,title,paint,bar,button,table,restart:()=>go('patterns')})
  const layers=layerPanel({fmt,call,jump,zoom,range,title,paint,bar,button,go})
  let slots={},gap,offset=0,mode='signature',list,selected=0
  const signed=n=>(n>0?'+':'')+fmt(n)
  const label=v=>v.number?'#'+v.number:fmt(v.a-range().base)+' – '+fmt(v.b-range().base)
  function reset(){layers.reset();patterns.reset();slots={};gap=null;offset=selected=0;list=null}
  function choose(side,v){
    slots[side]=v.number?{number:v.number}:{a:v.a,b:v.b}
    go('iteration')
  }
  function gapPanel(r){
    const {a,b,gpu,boundary}=gap
    const at=t=>fmt(t-range().base)
    $('note').textContent='GPU '+gpu+' · '+at(a)+' → '+at(b)+' · '+fmt(b-a)+
      (boundary?' · 触及选区边界，可能被截断':'')+' · 未记录活动不等于硬件空闲。'
    const tools=bar()
    tools.append(button('返回原选区',()=>{zoom(gap.original);go('gaps')}))
    if(r.next)tools.append(button('后续 '+r.next.label,()=>jump(r.next.label,r.next)))
    if(r.api)tools.append(button(r.api.name||'关联 API',()=>jump('CUDA API',r.api)))
    if(r.parts){
      title(r.lead+' · API 返回至活动开始 '+signed(r.offset)+(r.offset<0?'（执行与 API 重叠）':''))
      const strip=document.createElement('div')
      strip.className='gapStrip'
      const names=['提交前','API 内','提交后']
      r.parts.forEach((n,i)=>{
        const cell=document.createElement('span')
        cell.style.width=n/(b-a)*100+'%'
        cell.title=names[i]+' '+fmt(n)
        strip.append(cell)
      })
      $('result').append(strip)
      title(r.parts.map((n,i)=>names[i]+' '+fmt(n)+' ('+(n/(b-a)*100).toFixed(1)+'%)').join('　'))
      if(r.graph) title('Graph 提交后还可能有图内依赖。分段仅表示时间重叠，不能直接确定阻塞原因。')
    }else title(r.ambiguous?'多个 GPU 事件同时开始，无法唯一确定提交来源。':'未找到后续活动或关联 API，无法分解此段空隙。')
    if(r.related.length){
      title('与空隙重叠的 CPU 调用 · 所有线程，最多 12 条，仅作上下文参考')
      reportTable(['CUDA API','相对开始','相对结束','完整调用','重叠'],r.related,
        v=>[v.name,at(v.a),at(v.b),fmt(v.b-v.a),fmt(Math.min(b,v.b)-Math.max(a,v.a))],v=>jump('CUDA API',v))
    }
  }
  function replayPanel(rows){
    const slow=rows.filter(v=>v.slow)
    $('note').textContent='全报告 '+rows.length+' 次 · '+slow.length+' 次偏慢 · 同进程、GPU、Graph、调用数分组，至少 3 次才标记异常。跨度仅含首末 Kernel。'
    const tools=bar()
    const paginate=step=>{offset+=step;go('replays')}
    if(offset>0)tools.append(button('上一页',()=>paginate(-100)))
    if(offset+100<rows.length)tools.append(button('下一页',()=>paginate(100)))
    const worst=rows.reduce((a,b)=>a.span/a.median>=b.span/b.median?a:b)
    const compare=(a,b)=>{slots={left:{number:a},right:{number:b}};go('iteration')}
    tools.append(button('最大相对偏差 vs 典型',()=>compare(worst.typical,worst.number)))
    if(slow.length)tools.append(button('下一次偏慢',()=>{
      const v=slow.find(x=>x.number>selected)||slow[0]
      selected=v.number
      offset=Math.floor((v.number-1)/100)*100
      zoom({a:v.x,b:Math.max(v.y,v.b)})
      go('replays')
    }))
    title('点击编号查看提交到执行的时间线。首核间隔从 API 返回算起。内部空隙按本次 Kernel 区间并集计算。')
    const page=rows.slice(offset,offset+100)
    table(['Replay','GPU / 图','调用','API','首核间隔','跨度','较中位数','内部空隙','距上次结束'],page,
      v=>['#'+v.number+(v.slow?' · 偏慢':''),v.gpu+' / '+(v.graph??'—'),v.n,fmt(v.y-v.x),signed(v.a-v.y),fmt(v.span),
        ((v.span/v.median-1)*100).toFixed(1)+'%',fmt(v.gap),v.previous==null?'—':signed(v.previous)],
      v=>[button('定位',()=>{selected=v.number;zoom({a:v.x,b:Math.max(v.y,v.b)});go('replays')}),
        button('对典型',()=>compare(v.typical,v.number),'A 为 #'+v.typical+'，B 为 #'+v.number),
        ...(v.prevNumber?[button('对上次',()=>compare(v.prevNumber,v.number),'A 为 #'+v.prevNumber+'，B 为 #'+v.number)]:[])])
    const body=$('result').lastElementChild.tBodies[0]
    page.forEach((v,i)=>{
      const row=body.rows[i]
      row.classList.add("replay")
      if(v.slow)row.classList.add('outlier')
      if(v.number===selected)row.classList.add('currentReplay')
      row.cells[0].onclick=()=>row.querySelector('button').click()
      if(v.number===selected)row.scrollIntoView({block:'nearest'})
    })
  }
  function iterationTools(rows){
    const tools=bar()
    for(const [side,name] of [['left','A'],['right','B']]){
      const sel=document.createElement('select')
      sel.setAttribute('aria-label','迭代 '+name)
      const v=slots[side]
      sel.add(new Option(name+' · '+(v&&!v.number?label(v):'选择 Replay'),''))
      for(const r of rows.slice(0,500))sel.add(new Option(name+' · #'+r.number+'  '+fmt(r.span),r.number))
      if(v?.number>500)sel.add(new Option(name+' · #'+v.number,v.number))
      sel.value=v?.number||''
      sel.onchange=()=>{if(sel.value)choose(side,{number:+sel.value})}
      if(rows.length>500){
        const input=document.createElement('input')
        input.type='number'
        input.min=1
        input.max=rows.length
        input.value=v?.number||''
        input.placeholder=name+' #1–'+rows.length
        input.title=name+' · 输入 Replay 编号，按 Enter 确定'
        input.onkeydown=e=>{
          if(e.key==='Enter' && input.value && input.reportValidity())choose(side,{number:+input.value})
        }
        tools.append(input)
      }else tools.append(sel)
      tools.append(button('选区 → '+name,()=>choose(side,range()),'将当前可见时间段设为 '+name))
    }
    const grouping=document.createElement('select')
    grouping.add(new Option('完整签名','signature'))
    grouping.add(new Option('短名称','name'))
    grouping.value=mode
    grouping.onchange=()=>{mode=grouping.value;go('iteration')}
    tools.append(grouping,button('互换',()=>{slots={left:slots.right,right:slots.left};go('iteration')}))
  }
  function comparison(r){
    const {a,b}=r
    const graph=a.number&&b.number
    const mismatch=graph&&(a.gpu!==b.gpu||a.graph!==b.graph||a.pid!==b.pid||a.n!==b.n)
    $('note').textContent='B − A · '+(mismatch?'设备、进程、图或调用数不同，谨慎比较。':'')+
      (graph?'仅统计各自关联 Kernel。':'手动区间按开始时间纳入所有 GPU 的完整 Kernel。')+
      '累计可重叠。点击 A/B 定位该组最长调用。'
    const tools=$('result').querySelector('.exploreBar')
    tools.append(button('定位 A',()=>zoom(a),label(a)),button('定位 B',()=>zoom(b),label(b)))
    title('跨度 '+fmt(a.span)+' → '+fmt(b.span)+'　Δ '+signed(b.span-a.span)+'　Kernel 累计 Δ '+signed(r.delta))
    title('累计差值分解　次数变化（含新增及消失） '+signed(r.volume)+'　单次耗时变化 '+signed(r.rate))
    if(graph)title('Launch API Δ '+signed((b.y-b.x)-(a.y-a.x))+'　首核间隔 Δ '+signed((b.a-b.y)-(a.a-a.y))+
      '　内部空隙 Δ '+signed(b.gap-a.gap)+'　调用 '+a.n+' → '+b.n)
    if(r.count>200)title('累计变化绝对值前 200 / '+r.count+' 组')
    if(!r.count)title('这两个区间内均无开始执行的 Kernel，请重新选择。')
    table(['Kernel','次数 A → B','A 累计','差值','B 累计','次数影响','单次影响'],r.rows,
      v=>[v.name,(v.a?.n||0)+' → '+(v.b?.n||0),fmt(v.a?.total||0),signed(v.delta),fmt(v.b?.total||0),signed(v.volume),signed(v.rate)],
      v=>['a','b'].filter(k=>v[k]).map(k=>button(k.toUpperCase(),()=>jump('Kernel',{...v[k],name:v.name}))))
  }
  async function show(key,valid){
    if(key==='patterns')return patterns.show(valid)
    if(key==='layers')return layers.show(valid)
    if(key==='gap'){
      if(!gap)return go('gaps')
      const r=await call('gap',{l:gap.a,h:gap.b,device:gap.gpu})
      if(valid())gapPanel(r)
      return
    }
    if(!list){
      const result=await call('replays',{})
      if(!valid())return
      list=result
    }
    if(key==='replays'){
      if(list.rows.length)return replayPanel(list.rows)
      $('note').textContent=list.missing
      bar().append(button('手动对比选区',()=>go('iteration')))
      return
    }
    iterationTools(list.rows)
    if(!slots.left||!slots.right){
      $('note').textContent='选择两次 Replay，或缩放时间线后依次将可见区间设为 A 和 B。'
      return
    }
    const r=await call('iteration',{...slots,mode})
    if(valid())comparison(r)
  }
  function openGap(v,l,h){
    gap={...v,boundary:v.a===l||v.b===h,original:{a:l,b:h}}
    go('gap')
  }
  return {reset,show,patterns,layers,openGap}
}
