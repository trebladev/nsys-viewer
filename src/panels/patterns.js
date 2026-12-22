import {streams,discover,sequenceCost} from '../analysis/patterns.mjs'
import {reportTable} from './tables.js'

export function patternPanel({openGap,fmt,range,zoom,call,title,bar,button,table,jump,paint,restart}){
  const strip=document.getElementById('patternTrack')
  const note=document.getElementById('note')
  let lanes,scope,lane,events,groups,current,selected,search,page,tiles=[]
  function reset(){
    lanes=scope=current=search=null
    strip.hidden=true
    tiles=[]
  }
  function choose(group,item=group.worst){
    current=group
    selected=item
    page=Math.floor((item.number-1)/50)
    display()
  }
  function locate(v){
    choose(current,v)
    zoom(v)
  }
  function scan(selection){
    if(!lanes)return restart()
    if(selection&&(selection.a<scope.a||selection.b>scope.b)){
      note.textContent='样本超出原扫描范围，请返回扫描范围或重扫可见范围。'
      return
    }
    try{
      groups=discover(events,selection)
      search=selection
      current=null
      if(groups.length)choose(groups[0])
      else display()
    }catch(e){note.textContent=e.message}
  }
  function change(key){
    lane=key
    events=lanes.get(key)
    scan()
  }
  async function show(valid){
    if(lanes)return display()
    const region=range()
    const result=await call('patterns',{})
    if(!valid())return
    if(!result.rows?.length){
      note.textContent=result.missing||'当前范围没有开始执行的 Kernel。调整视图后再次点击模式识别。'
      const tools=bar()
      tools.append(button('重扫可见范围',restart))
      if(result.peak)tools.append(button('扫描最密集区间 · '+result.peak.hits+' 核',()=>{
        zoom(result.peak)
        restart()
      },'从 Kernel 最密集的时间段向两侧扩展，保留相邻实例'))
      return
    }
    scope=region
    lanes=new Map([...streams(result)].sort((a,b)=>b[1].length-a[1].length))
    change(lanes.keys().next().value)
  }
  function dropdown(label,options,value,action){
    const s=document.createElement('select')
    s.setAttribute('aria-label',label)
    for(const [k,v] of options)s.add(new Option(v,k))
    s.value=value
    s.title=s.selectedOptions[0]?.text||label
    s.onchange=()=>action(s.value)
    return s
  }
  async function explainGap(g,instance){
    const row=bar()
    row.textContent='最大单流间隔 '+fmt(g.d)+' · 正在核对同卡所有流…'
    try{
      const r=await call('sequenceGap',{l:g.a,h:g.b,device:g.gpu})
      if(!row.isConnected)return
      const pad=Math.max(1,Math.round(g.d*.2))
      const locate=()=>zoom({a:g.a-pad,b:g.b+pad})
      if(r.occupied){
        row.textContent='最大单流间隔 '+fmt(g.d)+'，同卡还有其他活动，不能全部计为 GPU 空隙。'
        row.append(button('定位单流间隔',locate))
        return
      }
      row.textContent='最大 GPU 记录空隙 '+fmt(g.d)+' · '+
        (r.parts?r.api.name+' 重叠 '+fmt(r.parts[1])+' · '+r.lead:'没有唯一关联的发射 API')
      row.append(button('查看空隙与发射链',()=>{locate();openGap(g,instance.a,instance.b)}))
    }catch(e){row.textContent='核对间隔失败 · '+e.message}
  }
  function display(){
    document.getElementById('result').replaceChildren()
    const offset=t=>fmt(t-scope.base)
    note.textContent='扫描范围 '+offset(scope.a)+' – '+offset(scope.b)+' · 按开始时间纳入 · 单流跨度含间隙 · 结构为规则推断'
    const tools=bar()
    tools.append(dropdown('执行流',[...lanes].map(([k,v])=>[k,k+' · '+v.length]),lane,change),
      button('重扫可见范围',()=>{reset();paint();restart()}),
      button('返回扫描范围',()=>zoom(scope)),
      button('查找相似序列',()=>scan(range()),'以当前可见范围为样本，在原扫描范围内按算子顺序匹配。未知算子要求签名相同。'))
    if(search)tools.append(button('退出相似查找',()=>scan()))
    strip.hidden=!current
    paint()
    if(!current){
      title('未发现相邻重复或已知结构。可缩放后查找相似序列。')
      reportTable(['算子','Kernel','开始','耗时'],events.slice(0,100),e=>[e.op||'未知',e.name,offset(e.a),fmt(e.b-e.a)],e=>jump('Kernel',e))
      return
    }
    const {items,typical,p95,worst,size,type,split}=current
    const label=e=>e.op||e.name.slice(0,45)
    const picker=bar()
    picker.append(dropdown('识别结果',groups.map((g,i)=>[i,(i+1)+' · '+g.type+' × '+g.items.length+' · '+g.size+' 核 · '+g.sample.slice(0,3).map(label).join(' → ')]),
      groups.indexOf(current),i=>choose(groups[i])),
      button('最慢 #'+worst.number,()=>locate(worst)),button('典型 #'+typical.number,()=>locate(typical)))
    title((search?'同算子顺序，未知按签名':type==='重复序列'?'连续签名相同':'结构候选 · '+type)+
      '　P50 '+fmt(typical.span)+'　P95 '+fmt(p95)+'　Max '+fmt(worst.span))
    const sample=events.slice(selected.start,selected.start+size)
    const cur=sequenceCost(sample),ref=sequenceCost(events.slice(typical.start,typical.start+size))
    const delta=cur.span-ref.span,wait=cur.idle-ref.idle,execution=cur.busy-ref.busy
    const signed=n=>(n>0?'+':'')+fmt(n)
    const lead=delta>0?(wait>execution?'间隔增加为主':'执行覆盖增加为主'):delta<0?'跨度缩短':'跨度持平'
    title('#'+selected.number+' 对典型 #'+typical.number+' · '+lead+'　跨度 '+signed(delta)+
      ' = 单流 Kernel 覆盖 '+signed(execution)+' + 间隔 '+signed(wait)+'　Kernel 累计 '+signed(cur.work-ref.work))
    if(cur.longest)void explainGap(cur.longest,selected)
    title(sample.map((e,i)=>(i===split?'【'+type.split(' · ')[1]+'】 ':'')+label(e)).join(' → '))
    const actions=bar()
    actions.append(button('定位 #'+selected.number,()=>locate(selected)))
    if(page)actions.append(button('上一页',()=>{page--;display()}))
    if((page+1)*50<items.length)actions.append(button('下一页',()=>{page++;display()}))
    const detail=document.createElement('details')
    const summary=document.createElement('summary')
    summary.textContent='展开逐核对比 · #'+selected.number+' 相对典型 #'+typical.number+'（点击行定位 Kernel）'
    detail.append(summary)
    reportTable(['算子','当前 Kernel','典型 Kernel','典型','当前','差值'],sample.map((e,i)=>({e,i})),({e,i})=>{
      const ref=events[typical.start+i]
      return [e.op||'未知',e.name,ref.name,fmt(ref.b-ref.a),fmt(e.b-e.a),signed(e.b-e.a-(ref.b-ref.a))]
    },({e})=>jump('Kernel',e))
    const result=document.getElementById('result')
    detail.append(result.lastElementChild)
    result.append(detail)
    table(['实例','开始','跨度','较典型','偏差'],items.slice(page*50,page*50+50),
      v=>[(selected===v?'▶ ':'')+'#'+v.number,offset(v.a),fmt(v.span),signed(v.span-typical.span),((v.span/typical.span-1)*100).toFixed(1)+'%'],
      v=>[button('定位',()=>locate(v)),button('逐核对比',()=>{choose(current,v);result.querySelector('details').open=true})])
  }
  function draw(context,pad,width,l,h,theme){
    if(strip.hidden||!current)return
    strip.style.width=width+'px'
    const g=context(strip,current.split?54:30)
    g.fillStyle=theme.hint||'#8195ac'
    g.fillText(current.type,7,20,pad-10)
    tiles=[]
    const x=t=>pad+Math.max(0,Math.min(1,(t-l)/(h-l)))*(width-pad)
    for(const v of current.items){
      if(v.b<=l||v.a>=h)continue
      const left=x(v.a),w=Math.max(1,x(v.b)-left-1)
      tiles.push({left,w,v})
      g.fillStyle=v===selected?'#ffbc56':v.number%2?'#62d8c0':'#75b5ec'
      g.fillRect(left,3,w,24)
      g.fillStyle='#102639'
      if(w>32)g.fillText('#'+v.number+(w>95?'  '+fmt(v.span):''),left+4,20,w-8)
      if(current.split){
        const mid=x(events[v.start+current.split].a)
        for(const [a,b,label,color] of [[left,mid,'Attention','#91c4ef'],[mid,x(v.b),current.type.split(' · ')[1],'#addec6']]){
          if(b<=a)continue
          g.fillStyle=color
          g.fillRect(a,28,Math.max(1,b-a-1),23)
          g.fillStyle='#102639'
          if(b-a>32)g.fillText(label,a+4,44,b-a-8)
        }
      }
    }
  }
  strip.onclick=e=>{
    const tile=tiles.find(t=>t.left<=e.offsetX&&t.left+t.w>=e.offsetX)
    if(tile)locate(tile.v)
  }
  return {reset,show,draw,scan}
}
