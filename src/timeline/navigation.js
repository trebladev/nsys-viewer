import {clamp} from './format.js'

export function bindNavigation({map,$,remember,setView,zoom,range}){
  let overviewDrag,wheelUntil=0
  function mapTime(x){
    const {A,B}=range()
    return A + clamp(x / map.clientWidth, 0, 1) * (B - A)
  }
  function mapAction(x) {
    const {A,B,L,H}=range()
    const l = (L-A)/(B-A)*map.clientWidth, h = (H-A)/(B-A)*map.clientWidth
    if (h-l > 15 && Math.abs(x-l) <= 6) return 'start'
    if (h-l > 15 && Math.abs(x-h) <= 6) return 'end'
    return x >= l && x <= h && (L>A || H<B) ? 'pan' : 'range'
  }
  map.onpointerdown = e => {
    if (e.button !== 0) return
    const {L,H}=range()
    overviewDrag = { x:e.offsetX, l:L, h:H, mode:mapAction(e.offsetX), moved:false }
    map.setPointerCapture(e.pointerId)
  }
  map.onpointermove = e => {
    const d = overviewDrag
    if (!d) {
      const mode = mapAction(e.offsetX)
      map.style.cursor = mode === 'pan' ? 'grab' : mode === 'range' ? 'crosshair' : 'ew-resize'
      return
    }
    if (!d.moved && Math.abs(e.offsetX-d.x)<3) return
    if (!d.moved) remember()
    d.moved = true
    const from = mapTime(d.x), to = mapTime(e.offsetX)
    if (d.mode === 'pan') setView(d.l + to - from, d.h + to - from)
    else if (d.mode === 'start') setView(Math.min(to,d.h-10),d.h)
    else if (d.mode === 'end') setView(d.l,Math.max(to,d.l+10))
    else setView(Math.min(from,to),Math.max(from,to))
  }
  map.onpointerup = e => {
    const d = overviewDrag
    overviewDrag = null
    if (!d || d.moved) return
    remember()
    const {A,B,L,H}=range()
    const m = mapTime(e.offsetX), half = Math.min((B - A) / 20, (H - L) / 2)
    setView(m - half, m + half)
  }
  map.onpointercancel = () => { overviewDrag = null }
  map.ondblclick = () => {const {A,B}=range();setView(A,B)}

  function timelineWheel(e, container, width, left, sync) {
    const {A,B,L,H,model}=range()
    if (!model || width <= 0) return
    if (e.ctrlKey) {
      if (e.offsetX < left || !e.deltaY) return
      e.preventDefault()
      if (sync) $('extent').value = 'range'
      const anchor = L + (H - L) * clamp((e.offsetX - left) / width, 0, 1)
      const now=performance.now()
      if(now>=wheelUntil)remember()
      wheelUntil=now+300
      zoom(Math.exp(clamp(e.deltaY * 0.005, -1, 1)), anchor)
      return
    }
    // Preserve native vertical scrolling even at the first and last track.
    if (container.scrollHeight > container.clientHeight) return
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width : 1
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    if (!delta) return
    e.preventDefault()
    const span = H - L
    const shift = Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta) * unit * span / width))
    const next = clamp(L + shift, A, B - span)
    if (next === L) return
    if (sync) $('extent').value = 'range'
    setView(next, next + span)
  }
  return {timelineWheel,resetWheel(){wheelUntil=0},isDragging:()=>!!overviewDrag}
}
