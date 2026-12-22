import {rowH,pad,clamp,fmt,kernelLabel,precision,symbolKey} from './format.js'
import {lightColors,colors} from './palette.js'

function drawLabel(g, text, x, y, width) {
  if (width < 28) return
  if (g.measureText(text).width > width) {
    let lo = 0, hi = text.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (g.measureText(text.slice(0, mid) + '…').width <= width) lo = mid
      else hi = mid - 1
    }
    if (lo < 2) return
    text = text.slice(0, lo) + '…'
  }
  g.fillText(text, x, y)
}
export function context(el, height) {
  const ratio = devicePixelRatio || 1,
    w = el.clientWidth
  el.width = w * ratio
  el.height = height * ratio
  el.style.height = height + 'px'
  const g = el.getContext('2d')
  g.scale(ratio, ratio)
  g.font = '13px system-ui'
  return g
}
function hist(g, values, x, y, w, h, color) {
  const peak = Math.max(...values, 1)
  g.fillStyle = color
  values.forEach((n, i) => {
    if (n) {
      const v = Math.max(2, h * Math.sqrt(n / peak))
      g.fillRect(x + (i * w) / values.length, y + h - v, Math.max(1, w / values.length), v)
    }
  })
}
// Return hit targets for the same frame as the painted pixels.
export function drawTimeline({canvas,map,$,lightMode,colorFor,explore,tab,L,H,A,B,
  tracks,muted,streamsOpen,streamData,folded,hiddenLanes,focusKey,density,
  selected,links,marker,marks,drag}) {
  const w = canvas.clientWidth,
    usable = Math.max(w - pad, 1)
  const light = lightMode()
  const theme = window.nsysTheme || {}
  if(tab==='patterns')explore.patterns.draw(context,pad,w,L,H,theme)
  if(tab==='layers')explore.layers.draw(context,pad,w,L,H,theme)
  const m = context(map, 40)
  const mw = map.clientWidth
  const left = mw*(L-A)/(B-A), right = mw*(H-A)/(B-A)
  const ocean = m.createLinearGradient(0,0,0,40)
  ocean.addColorStop(0, theme.accent || (light ? '#099887' : '#47d7bf'))
  ocean.addColorStop(1, theme.bar || (light ? '#82dace' : '#166f72'))
  hist(m, tracks[0].hist, 0, 4, mw, 32, ocean)
  m.fillStyle = theme.mask || (light ? '#edf3f7aa' : '#0a11199e')
  m.fillRect(0, 0, left, 40)
  m.fillRect(right, 0, mw-right, 40)
  m.strokeStyle = theme.accent || (light ? '#00796f' : '#67dac8')
  m.strokeRect(left+.5, 1, Math.max(2,right-left-1), 38)
  m.fillStyle = m.strokeStyle
  for (const x of [left,right]) m.fillRect(clamp(x-2,0,mw-4),11,4,18)
  const lanes = []
  tracks.forEach((t, i) => {
    if (muted.has(i)) return
    if (!t.slice?.rows?.length) {
      lanes.push({ i, t, rows: [] })
      if(t.label==='Kernel' && streamsOpen && !t.slice?.rows)
        for(const row of streamData?.rows||[]) lanes.push({i,t,lane:row.lane,rows:[],histogram:row.bins})
      return
    }
    const groups = new Map()
    for (const e of t.slice.rows) {
      if (!groups.has(e.lane)) groups.set(e.lane, [])
      groups.get(e.lane).push(e)
    }
    for (const [lane, rows] of groups) {
      const key = i + '|' + lane
      if (t.label === 'NVTX' && folded) {
        const roots = []
        for (const e of rows) if (!roots.length || roots.at(-1).b <= e.a) roots.push(e)
        lanes.push({ i, t, lane, rows: roots, key })
        continue
      }
      if (t.label !== 'NVTX' || hiddenLanes.has(key)) {
        lanes.push({ i, t, lane, rows, key })
        continue
      }
      const levels = []
      for (const e of rows) {
        let depth = levels.findIndex((list) => list.at(-1).b <= e.a)
        if (depth < 0) depth = levels.length
        ;(levels[depth] ??= []).push(e)
      }
      levels.forEach((part, d) =>
        lanes.push({ i, t, key, lane: d ? '  ↳ ' + d : lane, rows: part, depth: d }),
      )
    }
  })
  const laneKeys = lanes.map((v) => v.key)
  const height = 32 + lanes.length * rowH,
    g = context(canvas, height)
  g.fillStyle = theme.bg || (light ? '#ffffff' : '#101722')
  g.fillRect(0, 0, w, height)
  g.font = '12px ' + (theme.mono || 'Consolas, monospace')
  g.fillStyle = theme.hint || (light ? '#40536b' : '#9baec5')
  g.fillText(H - L < 1000000 ? '起点 + ns' : '相对时间', 8, 20)
  const count = Math.max(1, Math.floor(usable / 115))
  for (let j = 0; j < count; j++) {
    const x = pad + (usable * j) / count
    g.fillStyle = theme.line || (light ? '#e5eaf2' : '#324052')
    g.fillRect(x, 0, 1, height)
    g.fillStyle = theme.text || (light ? '#485972' : '#b8c9df')
    g.fillText(
      H - L < 1000000
        ? j
          ? '+' + Math.round(((H - L) * j) / count)
          : String(L - A)
        : fmt(L - A + ((H - L) * j) / count),
      x + 4,
      20,
    )
  }
  const ruler = context($('ruler'),32)
  ruler.drawImage(canvas,0,0,canvas.width,Math.round(32*(devicePixelRatio || 1)),0,0,w,32)
  g.font = '12px ' + (theme.font || 'system-ui')
  const hits = []
  lanes.forEach(({ i, t, lane, rows, key, depth, histogram }, k) => {
    const y = 32 + k * rowH,
      c = theme.lanes?.[i] || (light ? lightColors : colors)[i]
    g.fillStyle = theme.surface || (light ? '#f6f8fb' : '#161f2e')
    g.fillRect(0, y, pad, rowH - 1)
    g.fillStyle = c
    g.fillRect(0,y+6,3,rowH-12)
    g.font = '600 12px ' + (theme.font || 'system-ui')
    g.fillText((key && !depth ? (hiddenLanes.has(key) ? '▸ ' : '▾ ') : '') + t.label, 7, y + 18)
    g.font = '12px ' + (theme.font || 'system-ui')
    g.fillStyle = theme.hint || (light ? '#526377' : '#97a8bc')
    g.fillText(lane || (!t.slice ? '读取中' : t.slice.rows ? '无事件' :
      L === A && H === B ? t.n.toLocaleString() + ' 次' : '密度'), 8, y + 36, pad-13)
    g.fillStyle = theme.line || (light ? '#dce3ed' : '#2a374a')
    g.fillRect(0, y, w, 1)
    if(histogram){
      const values=Array(256).fill(0)
      for(const [bin,n] of histogram) values[bin]=n
      hist(g,values,pad,y+5,usable,rowH-10,c)
      return
    }
    if (!t.slice?.rows) {
      const vals = Array(t.slice?.count || 512).fill(0)
      if (t.slice?.bins) for (const [j, n] of t.slice.bins) vals[j] = n
      else
        for (let j = 0; j < 512; j++)
          vals[j] = t.hist[Math.floor(((L - A + (j * (H - L)) / 512) * 512) / (B - A))]
      const focused = focusKey && t.label === 'Kernel'
      g.globalAlpha = focused ? 0.2 : 1
      hist(g, vals, pad, y + 4, usable, rowH - 8, c)
      g.globalAlpha = 1
      if (focused && density) hist(g, density, pad, y + 4, usable, rowH - 8, colorFor(selected.label))
    }
    if (key && hiddenLanes.has(key)) return
    for (const e of rows) {
      if (e.b < L || e.a > H) continue
      const x = pad + Math.max(0, (e.a - L) / (H - L)) * usable,
        end = pad + Math.min(1, (e.b - L) / (H - L)) * usable
      const width = Math.max(1.3, end - x - 0.6)
      const label = e.title || t.slice.names[e.k] || t.label
      const related = links.some((v) => v.i === i && v.id === e.id)
      const kernel = t.label === 'Kernel'
      const signature = kernel && t.slice.names[e.symbol]
      const shade = kernel ? colorFor(label) : c
      const active = selected?.id === e.id && selected.i === i
      const match = kernel && focusKey && symbolKey(e) === focusKey
      const opacity = kernel && focusKey && !match ? 0.21 : 1
      g.fillStyle = shade
      g.globalAlpha = match ? (light ? 0.33 : 0.48) :
        opacity * (kernel ? (light ? 0.19 : 0.34) : (light ? 0.14 : 0.25))
      g.fillRect(x, y + 4, width, rowH - 8)
      g.globalAlpha = opacity
      g.fillRect(x, y + 4, width, kernel ? 4 : 2)
      if (width < 6) g.fillRect(x, y + 4, width, rowH - 8)
      if (match && !active && width >= 6) {
        g.strokeStyle = shade
        g.strokeRect(x + 0.5, y + 4.5, width - 1, rowH - 9)
      }
      if (active || related) {
        g.strokeStyle = active ? (theme.text || (light ? '#142e4c' : '#fff')) : theme.marker || ('#e0a220')
        g.lineWidth = 2
        g.strokeRect(x + 1, y + 5, Math.max(1, width - 2), rowH - 10)
        g.lineWidth = 1
      }
      let readable = false
      if (width > 32) {
        g.fillStyle = theme.text || (light ? '#132843' : '#f4f8ff')
        const title = kernel ? kernelLabel(label, signature) : t.label === 'NVTX' ? label.split('/').pop() : label
        if (!kernel) drawLabel(g, title, x + 6, y + 28, width - 11)
        else {
          g.save()
          g.font = '600 13px ' + (theme.mono || 'Consolas, monospace')
          if (g.measureText(title).width <= width - 11) {
            readable = true
            const meta = [fmt(e.b - e.a), precision(signature || '')].filter(Boolean).join(' · ')
            g.font = '12px ' + (theme.font || 'system-ui')
            const twoLines = width >= 92 && g.measureText(meta).width <= width - 11
            if (twoLines) g.fillText(meta, x + 6, y + 37)
            g.font = '600 13px ' + (theme.mono || 'Consolas, monospace')
            g.fillText(title, x + 6, y + (twoLines ? 22 : 28))
          }
          g.restore()
        }
      }
      g.globalAlpha = 1
      hits.push({ ...e, i, x, y, width, label, signature, readable })
    }
  })
  if (selected && links.length) {
    const point=v=>{
      const hit=hits.find(x=>x.i===v.i&&x.id===v.id)
      if(hit || v.a>H || v.b<L) return hit
      const index=lanes.findIndex(lane=>lane.i===v.i && !lane.t.slice?.rows)
      if(index<0)return null
      return {x:pad+usable*clamp(((v.a+v.b)/2-L)/(H-L),0,1),width:0,y:32+index*rowH}
    }
    const current=point(selected)
    const onApi=tracks[selected.i]?.label==='CUDA API'
    for(const link of links) {
      const target=point(link)
      if(!current||!target||tracks[link.i].label==='NVTX')continue
      const [source,dest]=onApi?[current,target]:[target,current]
      const x=source.x+source.width/2, y=source.y+rowH/2
      const X=dest.x+dest.width/2, Y=dest.y+rowH/2
      const dir=Y<y?-1:1
      g.save()
      g.strokeStyle=theme.accent || (light?'#02645e':'#6af6da')
      g.lineWidth=1.7
      g.setLineDash(link.record?[3,3]:[])
      g.beginPath()
      g.moveTo(x,y)
      g.bezierCurveTo(x,(y+Y)/2,X,(y+Y)/2,X,Y)
      g.stroke()
      g.beginPath()
      g.moveTo(X-4,Y-dir*6);g.lineTo(X,Y);g.lineTo(X+4,Y-dir*6)
      g.stroke()
      g.restore()
    }
  }
  if (marker) {
    const x = pad + usable * clamp((marker.a - L) / (H - L), 0, 1),
      right = pad + usable * clamp((marker.b - L) / (H - L), 0, 1)
    g.fillStyle = '#ffbb4424'
    g.fillRect(x, 32, right - x, height - 32)
    g.fillStyle = theme.marker || ('#ffbb44')
    g.fillRect(x, 32, 1, height - 32)
    g.fillRect(right, 32, 1, height - 32)
  }
  for(const [i,at] of marks.entries()) {
    if(at<L||at>H)continue
    const x=pad+usable*(at-L)/(H-L)
    g.fillStyle=theme.marker||'#faaf39'
    g.fillRect(x,32,2,height-32)
    g.fillText(i?'B':'A',Math.min(w-14,x+4),46)
  }
  if (drag?.box) {
    g.fillStyle = theme.selection || ('#95d5ff45')
    g.fillRect(drag.x, 0, drag.cur - drag.x, height)
  }
  return {hits,laneKeys}
}
