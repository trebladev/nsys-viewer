import {rowH,pad,clamp,fmt,percent,countText,bandwidth,directionName,syncNames,kernelLabel,precision,symbolKey} from './format.js'
import {kernelPalette,lightColors} from './palette.js'
import {drawTimeline} from './canvas.js'
import {installIcons} from './toolbar.js'
import {bindNavigation} from './navigation.js'
import {createClient} from './client.js'
import {insightPanel} from '../panels/insight.js'
import {bindRemoteCache} from '../panels/remote-cache.js'
import {renderDiff as drawComparison} from '../panels/comparison.js'
import { explorerPanels } from '../panels/explore.js'
import { showQuality, showTable } from '../panels/tables.js'
const $ = (id) => document.getElementById(id),
  api = window.orca,
  msg = $('msg'),
  canvas = $('trace'),
  map = $('map'),
  tip = $('hover')
api.on('theme', () => requestAnimationFrame(render))
let streamsOpen=false, streamData=null, streamTimer, marks=[]
let src = '',
  bytes,
  job,
  seq = 0,
  model,
  L,
  H,
  A,
  B,
  tracks = [],
  hits = [],
  selected,
  drag,
  timer,
  epoch = 0,
  stack = [],
  index = 0
let boxMode = false,
  marker = null,
  backStack = [],
  compareRun = 0
const {colorFor,seedColors}=kernelPalette(()=>$('categories').checked)
let densityTimer, density, focusKey
let loadedEpoch = -1
function showSelectionStats(data, placeholder = '…') {
  $('selCalls').textContent = data ? data.calls.toLocaleString() : placeholder
  $('selTotal').textContent = data ? fmt(data.total) : placeholder
  $('selMean').textContent = data ? (data.calls ? fmt(data.total / data.calls) : '—') : placeholder
  const share = data?.all ? 100 * data.total / data.all : null
  $('selShare').textContent = !data ? placeholder : share == null ? '—'
    : share > 0 && share < 0.01 ? '<0.01%' : share.toFixed(2) + '%'
}
function updateDensity() {
  clearTimeout(densityTimer)
  density = null
  const track = tracks.find(t => t.label === 'Kernel')
  $('selectionStats').hidden = !focusKey
  if (!focusKey) return
  showSelectionStats()
  if (loadedEpoch !== epoch || !track?.slice) return
  if (track.slice.rows) {
    const stats = { calls: 0, total: 0, all: 0 }
    for (const event of track.slice.rows) {
      if (event.a < L || event.a >= H) continue
      stats.all += event.b - event.a
      if (symbolKey(event) !== focusKey) continue
      stats.calls++
      stats.total += event.b - event.a
    }
    showSelectionStats(stats)
    return
  }
  const target = selected, request = epoch, key = focusKey
  densityTimer = setTimeout(async () => {
    try {
      const result = await rpc('kernelDensity', {
        idJob: model.key, symbol: target.symbol, short: target.k, l: L, h: H,
      })
      if (request !== epoch || selected !== target || key !== focusKey) return
      density = Array(512).fill(0)
      showSelectionStats(result)
      for (const [i, n] of result.bins) density[i] = n
      render()
    } catch (err) {
      if (request === epoch && selected === target) {
        showSelectionStats(null, '—')
        error(err)
      }
    }
  }, 100)
}
function drawKernelList() {
  const i = tracks.findIndex(t => t.label === 'Kernel')
  const slice = muted.has(i) ? null : tracks[i]?.slice
  const list = $('kernelList')
  list.replaceChildren()
  $('kernels').hidden = !slice?.rows?.length
  if (!slice?.rows?.length) return highlightKernel()
  const groups = new Map()
  for (const e of slice.rows) {
    const key = symbolKey(e)
    const group = groups.get(key)
    if (!group) groups.set(key, { e, count: 1 })
    else {
      group.count++
      if (e.b - e.a > group.e.b - group.e.a) group.e = e
    }
  }
  for (const { e, count } of groups.values()) {
    const label = slice.names[e.k] || 'Kernel'
    const signature = slice.names[e.symbol]
    const btn = document.createElement('button')
    btn.style.setProperty('--key', colorFor(label))
    btn.textContent = kernelLabel(label, signature)
    btn.title = (signature || label) + ' · 点击定位可见范围内耗时最长的一次'
    btn.dataset.symbol = symbolKey(e)
    const value = document.createElement('span')
    value.textContent = count === 1 ? fmt(e.b - e.a) : count + ' 次'
    btn.append(value)
    btn.onclick = () => {
      remember()
      const event = { ...e, i, label }
      stack = [event]
      index = 0
      focus(event)
      select(event)
    }
    list.append(btn)
  }
  highlightKernel()
}
function highlightKernel() {
  focusKey = tracks[selected?.i]?.label === 'Kernel' ? symbolKey(selected) : null
  $('unfocus').hidden = !focusKey
  if (focusKey) $('unfocus').textContent = '×  ' + kernelLabel(selected.label || 'Kernel', selected.signature || '')
  $('kernelList').classList.toggle('focused', !!focusKey)
  for (const btn of $('kernelList').children)
    btn.classList.toggle('active', btn.dataset.symbol === focusKey)
  updateDensity()
}
let tipTimer, tipId = 0, densityHit
function appendLens(h, nearby) {
  const pos = nearby.findIndex(v => v.id === h.id)
  if (pos < 0) return
  const items = nearby.slice(Math.max(0, pos - 1), pos + 2)
  const start = items[0].a
  const span = Math.max(1, ...items.map(v => v.b - start))
  const lens = document.createElement('div')
  lens.className = 'lens'
  const caption = document.createElement('small')
  const lensWidth = Math.min(438, innerWidth * 0.78)
  const factor = lensWidth * (H - L) / (span * Math.max(1, canvas.clientWidth - pad))
  caption.textContent = '局部时间线  ·  ' + fmt(span) + (factor > 1 ? '  ·  约 ' + Math.round(factor).toLocaleString() + '×' : '')
  const strip = document.createElement('div')
  strip.className = 'strip'
  lens.append(caption, strip)
  for (const v of items) {
    const active = v.id === h.id
    const label = v.label || v.name || 'Kernel'
    const bar = document.createElement('i')
    bar.style.left = (v.a - start) / span * 100 + '%'
    bar.style.width = (v.b - v.a) / span * 100 + '%'
    bar.style.background = colorFor(label)
    bar.classList.toggle('current', active)
    strip.append(bar)
    const row = document.createElement('div')
    row.className = active ? 'neighbor current' : 'neighbor'
    row.style.setProperty('--key', colorFor(label))
    const name = document.createElement('span')
    name.textContent = kernelLabel(label, v.signature)
    const duration = document.createElement('span')
    duration.textContent = fmt(v.b - v.a)
    row.append(name, duration)
    lens.append(row)
  }
  tip.append(lens)
}
function hideTip() {
  clearTimeout(tipTimer)
  tipId++
  densityHit = null
  tip.hidden = true
}
function showTip(h, x, y, nearest = false, nearby) {
  const kernel = tracks[h.i].label === 'Kernel'
  const heading = document.createElement('b')
  heading.textContent = kernel ? kernelLabel(h.label, h.signature) : h.label
  heading.style.setProperty('--key', kernel ? colorFor(h.label) : lightColors[h.i])
  const line = document.createElement('small')
  line.textContent = [nearest ? '已吸附' : '', h.lane, precision(h.signature || ''), fmt(h.b - h.a),
    '起点 ' + fmt(h.a - A)].filter(Boolean).join('  ·  ')
  tip.replaceChildren(heading, line)
  if (h.readable && kernel && h.label !== heading.textContent && h.label !== 'kernel') {
    const raw = document.createElement('small')
    raw.textContent = h.label
    tip.append(raw)
  }
  if (nearby) appendLens(h, nearby)
  tip.hidden = false
  tip.style.left = '0px'
  const w = tip.offsetWidth, height = tip.offsetHeight
  tip.style.left = clamp(nearby ? x - w/2 : x + 12, 4, Math.max(4, innerWidth - w - 8)) + 'px'
  tip.style.top = clamp(y > height + 22 ? y - height - 20 : y + 22, 4, Math.max(4, innerHeight - height - 4)) + 'px'
}

function clearSelection() {
  $('chainView').hidden = true
  $('projectOne').hidden = true
  $('symbol').hidden = true
  marker = null
  selected = null
  updatePin()
  highlightKernel()
  links = []
  stack = []
  index = 0
  $('panels').classList.remove('withDetail')
  $('info').classList.add('empty')
  $('name').textContent = '选择事件查看详情'
  $('links').replaceChildren()
  $('stats').replaceChildren()
}
function remember() {
  resetWheel()
  backStack.push([
    L,
    H,
    tab,
    selected,
    marker,
    $('note').textContent,
    $('name').textContent,
    cursor,
  ])
  if (backStack.length > 24) backStack.shift()
  $('back').disabled = false
}
$('back').onclick = () => {
  resetWheel()
  if (!backStack.length) return
  const [l, h, t, event, gap, note, title, pos] = backStack.pop()
  clearSelection()
  cursor = pos
  setView(l, h)
  if (event) {
    stack = [event]
    if(t==='detail')switchTo('detail')
    select(event)
  }
  if (!event || t !== 'detail') switchTo(t)
  if (gap) {
    marker = gap
    $('info').classList.remove('empty')
    $('name').textContent = title
    if (t === 'detail') $('note').textContent = note
    render()
  }
  $('back').disabled = !backStack.length
}
function toggleBox(value) {
  boxMode = value
  $('box').classList.toggle('on', value)
  $('box').textContent = value ? '拖选区间…' : '框选'
}
$('box').onclick = () => toggleBox(!boxMode)
let tab = 'detail',
  links = [],
  cursor = null,
  folded = false,
  hiddenLanes = new Set(),
  laneKeys = [],
  queryId = 0,
  paint,
  otherKey,
  otherPath,
  tabTimer
let trafficB
const {rpc,showTraffic,resetTiming}=createClient(api,$,()=>({model,otherKey,trafficB}))
function error(e) {
  msg.textContent = e.message || String(e)
}
let sshJob
function cancelTransfer(){
  if(sshJob)rpc('cancelSSH',sshJob).catch(()=>{})
  sshJob=null
  $('stopSSH').hidden=true
}
$('stopSSH').onclick=cancelTransfer
async function fillHosts(){
  if($('sshHost').options.length>1)return
  const {hosts}=await rpc('sshAliases',{})
  for(const name of hosts)$('sshHost').add(new Option(name,name))
}
bindRemoteCache($,rpc,fillHosts)
$('sshOpen').onclick=async()=>{
  showPaths(true)
  await fillHosts()
  $('sshHost').focus()
}
$('sshHost').onchange=()=>{
  const host=$('sshHost').value
  const raw=pathBox.value.replace(/^ssh:\/\/[^/]+/,'')
  pathBox.value=host?'ssh://'+host+(raw.startsWith('/')?raw:'/'):raw
  pathBox.oninput()
  pathBox.focus()
}
$('sshMode').onchange=()=>{ if(src.startsWith('ssh://')) job=null }
async function start(native = false) {
  const token = seq
  if (!native) {
    showPaths(false)
    msg.textContent = '正在加载时间线…'
    $('resume').hidden = true
  }
  $('load').disabled = $('native').disabled = true
  try {
    if (!job) {
      const j = await rpc('begin', { file: src, mode:$('sshMode').value })
      if(seq===token && src.startsWith('ssh://')){
        sshJob=j
        $('stopSSH').hidden=false
      }
      if (bytes) {
        // Leave room for base64 and the JSON envelope within the 64 KiB message budget.
        const chunkSize = 5 * 8192
        for (let i = 0; i < bytes.length; i += chunkSize) {
          if (seq !== token) return
          let s = ''
          for (let k = i; k < Math.min(i + chunkSize, bytes.length); k += 8192)
            s += String.fromCharCode(...bytes.subarray(k, k + 8192))
          await rpc('chunk', { id: j.id, data: btoa(s) })
          msg.textContent = '准备文件 ' + Math.floor((i * 100) / bytes.length) + '%'
        }
      }
      if (seq !== token) return
      job = j
    }
    if (native) {
      await rpc('native', job)
      msg.textContent = '已请求打开 NVIDIA 窗口'
      return
    }
    await rpc('analyze', { ...job, timeline: true })
    while (seq === token) {
      const p = await rpc('progress', { ...job, wait: true })
      if (seq !== token) return
      if (p.result) {
        init(p.result)
        return
      }
      msg.textContent = p.state + '…  大报告可能需要几分钟'
    }
  } catch (e) {
    if (seq !== token) return
    job = null
    if (src) showPaths(true)
    error(e)
  } finally {
    if (token === seq) {
      sshJob=null
      $('stopSSH').hidden=true
      $('resume').hidden = !src && !bytes
      $('load').disabled = false
      $('native').disabled = model?.source==='SSH 远端解析'
    }
  }
}
const pathBox = $('file')
function showPaths(open) {
  $('paths').hidden = !open
  $('toggle').setAttribute('aria-expanded', String(open))
}
$('toggle').onclick = () => {
  showPaths($('paths').hidden)
  if (!$('paths').hidden) pathBox.focus()
}
function resetView() {
  $('quality').hidden=true
  clearTimeout(streamTimer)
  cancelTransfer()
  seq++
  epoch++
  clearTimeout(timer)
  clearTimeout(tabTimer)
  queryId++
  compareRun++
  model = null
  trafficB=null
  showTraffic('traffic',null)
  showTraffic('trafficB',null)
  job = null
  src = ''
  bytes = null
  selected = null
  highlightKernel()
  stack = []
  document.querySelector('main').hidden = true
  $('resume').hidden = true
  $('source').textContent = '时间线'
  $('load').disabled = $('native').disabled = false
  $('stats').replaceChildren()
  $('name').textContent = '选择事件查看详情'
}
pathBox.oninput = () => {
  resetView()
  src = pathBox.value.trim().replace(/^"(.*)"$/, '$1')
  const alias=/^ssh:\/\/([^/]+)/.exec(src)?.[1]||''
  $('sshHost').value=alias
  if(alias)fillHosts().then(()=>{if(src.startsWith('ssh://'+alias+'/'))$('sshHost').value=alias}).catch(()=>{})
  $('source').textContent = src.split(/[\\/]/).pop() || '时间线'
  $('native').disabled = !src
  msg.textContent = '按 Enter 加载时间线，或点击「打开报告」。'
}
pathBox.onfocus = () => pathBox.select()
pathBox.onkeydown = (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    if (!$('load').disabled) $('load').click()
  }
}
pathBox.onpaste = (e) => {
  const value = e.clipboardData?.getData('text/plain')?.trim()
  if (value) {
    e.preventDefault()
    pathBox.value = value
    pathBox.oninput()
  } else if (e.clipboardData?.files.length)
    msg.textContent = '复制的是文件，请点击选择文件，或在资源管理器中按 Ctrl+Shift+C 复制路径。'
}
$('pick').onclick = async () => {
  const token = seq
  $('pick').disabled = true
  try {
    const p = await rpc('pick', {})
    if (token !== seq) return
    if (p.file) {
      pathBox.value = p.file
      pathBox.oninput()
      await start()
    }
  } catch (e) {
    if (token === seq) error(e)
  } finally {
    $('pick').disabled = false
  }
}
$('load').onclick = () => {
  if (!src && !bytes) {
    msg.textContent = '请粘贴完整路径或选择文件'
    return
  }
  start()
}
$('native').onclick = () => start(true)
let prompted = false
let shortcutToken = ''
let lastRequest = ''
async function receiveShortcut() {
  if (!shortcutToken) return
  const token = seq
  try {
    const request = await rpc('activeReport', { token: shortcutToken })
    if (token !== seq || !request.file || lastRequest === request.id) return
    lastRequest = request.id
    $('sshMode').value='remote'
    pathBox.value = request.file
    pathBox.oninput()
    if(request.choose){
      await fillHosts()
      showPaths(true)
      msg.textContent='无法确认当前 SSH 主机，请选择报告所属主机后点加载。'
      return
    }
    await start()
  } catch (e) {
    if (token === seq) error(e)
  }
}
api.plugin.on('reportReady', receiveShortcut)
api.document.onDidChange(async (d) => {
  $('sshMode').value='remote'
  shortcutToken = lastRequest = ''
  resetView()
  showPaths(false)
  pathBox.value = ''
  try {
    if (d.content.kind === 'localReport') {
      pathBox.value = d.content.path
      pathBox.oninput()
      await start()
      return
    }
    if (d.content.kind === 'text') {
      $('native').disabled = true
      $('source').textContent = '本地报告'
      msg.textContent = '点击「打开报告」选择 .nsys-rep 文件，或通过「路径」加载。'
      if (d.content.text.startsWith('NSYS-TIMELINE:')) {
        shortcutToken = d.content.text.trim()
        msg.textContent = '打开 .nsys-rep 即可预览。也可点击「打开报告」选择本地文件。'
        receiveShortcut()
        return
      }
      if (!prompted && !d.content.text) {
        prompted = true
        $('pick').click()
      }
      return
    }
    const data = new Uint8Array(d.content.bytes)
    if (d.fileType?.endsWith('nsys-view') || (!d.fileType && data.length < 8192 && data[0] === 123)) {
      showPaths(true)
      $('native').disabled = true
      if (!data.length) {
        msg.textContent = '选择本机报告，或粘贴路径后按 Enter。'
        return
      }
      src = JSON.parse(
        new TextDecoder()
          .decode(data)
          .replace(/^NSYSVIEW\0/, '')
          .replace(/^\uFEFF/, ''),
      ).report
      if (typeof src !== 'string' || !src.toLowerCase().endsWith('.nsys-rep'))
        throw Error('无效的报告入口')
      pathBox.value = src
      pathBox.oninput()
      msg.textContent = '确认上方路径来自可信来源，点击加载时间线。原报告保持只读。'
    } else {
      if (data.length && globalThis.crypto?.subtle) {
        const token = seq
        msg.textContent = '正在核对当前报告路径…'
        try {
          const hash = await crypto.subtle.digest('SHA-256', data)
          const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
          const result = await rpc('documentSource', {digest, size:data.length})
          if (token !== seq) return
          if (result.sshError) {
            showPaths(true)
            error(Error(result.sshError))
            return
          }
          if (result.file) {
            pathBox.value = result.file
            pathBox.oninput()
            start()
            return
          }
        } catch { /* Unavailable path or SSH connection: use the bytes delivered by Orca. */ }
        if (token !== seq) return
      }
      bytes = data
      $('source').textContent = 'CUDA 时间线 · ' + (data.length / 1048576).toFixed(2) + ' MiB'
      start()
    }
  } catch (e) {
    error(e)
    $('load').disabled = $('native').disabled = true
  }
})
$('quality').onclick=()=>$('diagnostics').showModal()
function init(r) {
  explore.reset()
  pinned=null
  showQuality(r.quality)
  if(r.source) {
    $('source').textContent=r.source+' · '+src.slice(6)
    $('source').title=src
  } else $('source').title=''
  resetInsight()
  clearSelection()
  toggleBox(false)
  backStack = []
  $('back').disabled = true
  resetWheel()
  hiddenLanes.clear()
  model = r
  resetTiming()
  trafficB=null
  showTraffic('traffic',r.transfer)
  showTraffic('trafficB',null)
  $('sshModeB').value='remote'
  cursor = null
  links = []
  otherKey = null
  otherPath = null
  $('links').replaceChildren()
  switchTo('detail')
  A = r.a
  B = r.b
  tracks = r.tracks
  marks=[]
  clearBookmarks()
  $('measure').hidden=true
  const hasKernel=tracks.some(t=>t.label==='Kernel')
  $('streams').disabled=$('first').disabled=!hasKernel
  const kinds=Array.from($('kind').options)
  for(const option of kinds) option.disabled=!tracks.some(t=>t.label===option.value)
  $('kind').value=kinds.find(o=>!o.disabled)?.value||''
  $('search').value=''
  for(const id of ['kind','search','next','prev']) $(id).disabled=!$('kind').value
  $('emptyTrace').hidden=hasKernel
  $('emptyTrace').textContent='没有 CUDA Kernel 记录 · CUDA API '+(tracks.find(t=>t.label==='CUDA API')?.n||0)+' 次。请核对采集区间、CUDA 跟踪和目标进程，查看顶部采集诊断。'
  muted.clear()
  closeMenus()
  $('tracks').classList.remove('on')
  buildTrackMenu()
  document.querySelector('main').hidden = false
  $('top').replaceChildren()
  $('kernels').hidden = true
  seedColors(r.totals.top || [])
  $('ranking').hidden = !r.totals.top?.length
  for (const t of r.totals.top || []) {
    const btn = document.createElement('button')
    const row = $('top').insertRow()
    row.insertCell().append(btn)
    btn.dataset.name=t.name
    btn.textContent = kernelLabel(t.name)
    btn.title = t.name
    btn.style.setProperty('--key', colorFor(t.name))
    if (t.name.toLowerCase() === 'kernel') {
      rpc('kernelNames', { idJob: r.key }).then(({ rows }) => {
        if (model !== r || !rows.length) return
        rows=rows.filter(x=>x.name===t.name)
        if(!rows.length)return
        const labels = [...new Set(rows.map(x => kernelLabel(x.name, x.signature)))]
        btn.textContent = labels.length === 1 && rows.length < 65 ? labels[0] : t.name+' · 多种实现'
        btn.title = t.name+' · '+labels.join(' · ')
      }).catch(() => {})
    }
    const share = t.ns / Math.max(1, r.totals.total) * 100
    const fraction = row.insertCell()
    fraction.style.setProperty('--share', share.toFixed(2) + '%')
    fraction.textContent = share.toFixed(2) + '%'
    row.insertCell().textContent = fmt(t.ns)
    row.insertCell().textContent = t.calls.toLocaleString()
    row.insertCell().textContent = fmt(t.ns / t.calls)
    btn.onclick = () => {
      $('kind').value = 'Kernel'
      $('search').value = t.name
      locate(true, false, t.name.length < 200 ? t.name : undefined)
    }
    row.onclick = (event) => { if (event.target !== btn) btn.click() }
  }
  setView(A, B)
}
let pinned=null
function updatePin(){
  $('pin').hidden=!selected
  $('pin').textContent=pinned && selected?.i===pinned.i && selected?.id===pinned.id?'解除固定':'固定事件'
  $('pinned').hidden=!pinned
  if(pinned){
    $('pinned').textContent='↩ '+(pinned.label||tracks[pinned.i].label)+' · '+fmt(pinned.b-pinned.a)
    $('pinned').title='返回固定事件 · '+fmt(pinned.a-A)
  }
}
$('pin').onclick=()=>{
  if(!selected)return
  pinned=pinned?.i===selected.i && pinned.id===selected.id?null:{...selected}
  updatePin()
}
$('pinned').onclick=()=>{
  if(!pinned)return
  remember()
  focus(pinned)
  select({...pinned})
}
const bookmarks=[]
$('bookmarks').onchange=()=>{
  const value=$('bookmarks').value
  if(value==='clear') clearBookmarks()
  else if(value!==''){remember();setView(...bookmarks[+value])}
  $('bookmarks').value=''
}
function clearBookmarks(){
  bookmarks.length=0
  $('bookmarks').length=2
  $('bookmarks').hidden=true
}

$('streams').onclick=()=>{
  streamsOpen=!streamsOpen
  $('streams').classList.toggle('on',streamsOpen)
  $('streams').setAttribute('aria-pressed',String(streamsOpen))
  setView(L,H)
}
function refreshStreams(request) {
  const kernel=tracks.find(t=>t.label==='Kernel')
  if(!streamsOpen || !kernel || kernel.slice?.rows) return
  streamTimer=setTimeout(async()=>{
    try {
      const data=await rpc('inspect',{idJob:model.key,view:'streams',l:L,h:H})
      if(request!==epoch || !streamsOpen || !model)return
      streamData=data
      if(data.total>data.rows.length)msg.textContent+=' · 显示前 48 / '+data.total+' 条流，缩放以查看更多'
      render()
    } catch(e){if(request===epoch)error(e)}
  },140)
}
function setView(l, h) {
  clearTimeout(streamTimer)
  streamData=null
  const span = clamp(Math.round(h - l), Math.min(10, B - A), B - A)
  const direction = l < L ? -1 : 1
  L = clamp(Math.round(l), A, B - span)
  H = L + span
  if (
    (selected && tracks[selected.i]?.label !== 'Kernel' && (selected.a > H || selected.b < L)) ||
    (marker && (marker.a > H || marker.b < L))
  ) {
    clearSelection()
    if (tab === 'detail') $('note').textContent = ''
  }
  document.querySelector('main').classList.toggle('full', span === B-A && !selected)
  $('scope').textContent = fmt(span)
  $('spanText').textContent = fmt(L - A) + '  →  ' + fmt(H - A) + '   /   ' + fmt(B - A)
  hideTip()
  clearTimeout(densityTimer)
  density = null
  if (focusKey) showSelectionStats()
  const request = ++epoch
  cancelAnimationFrame(paint)
  paint = requestAnimationFrame(render)
  clearTimeout(tabTimer)
  if (['stats', 'nvstats', 'gaps','insight'].includes(tab) || (tab==='compare' && $('extent').value==='range')) {
    if(tab==='insight')resetInsight()
    $('charts').replaceChildren()
    queryId++
    $('result').replaceChildren()
    $('note').textContent = '正在更新统计…'
    tabTimer = setTimeout(() => switchTo(tab,true), 350)
  }
  clearTimeout(timer)
  const idJob = model.key
  for (const t of tracks) if (t.slice?.bins) t.slice = null
  msg.textContent = '正在读取可见区间…'
  timer = setTimeout(async () => {
    try {
      const { data } = await rpc('viewport', { idJob, l: L, h: H, direction })
      if (request !== epoch) return
      data.forEach((v, i) => (tracks[i].slice = v))
      loadedEpoch = request
      refreshStreams(request)
      drawKernelList()
      msg.textContent =
        tracks.length + ' 条轨道 · ' + tracks.reduce((n, t) => n + t.n, 0).toLocaleString() +
        ' 个事件'
      render()
    } catch (e) {
      if (request === epoch) {
        error(e)
        if (focusKey) showSelectionStats(null, '—')
        for (const t of tracks) t.slice = null
        render()
      }
    }
  }, span === B - A ? 0 : 38)
}
function render(){
  if(!model)return
  const frame=drawTimeline({canvas,map,$,lightMode,colorFor,explore,tab,L,H,A,B,
    tracks,muted,streamsOpen,streamData,folded,hiddenLanes,focusKey,density,
    selected,links,marker,marks,drag})
  hits=frame.hits
  laneKeys=frame.laneKeys
}

async function select(e) {
  marker = null
  selected = e
  updatePin()
  document.querySelector('main').classList.remove('full')
  if (muted.delete(e.i)) {
    buildTrackMenu()
    $('tracks').classList.toggle('on', muted.size > 0)
    drawKernelList()
  }
  links = []
  if(tab==='stats'){
    $('info').hidden=false
    $('panels').classList.add('withDetail')
  } else switchTo('detail')
  $('info').classList.remove('empty')
  $('chainView').hidden=true
  $('projectOne').hidden=tracks[e.i].label!=='NVTX'
  highlightKernel()
  $('symbol').hidden = true
  $('name').textContent = '读取详情…'
  $('stats').replaceChildren()
  $('links').replaceChildren()
  render()
  try {
    const { row: r, links: chain } = await rpc('detail', { idJob: model.key, i: e.i, id: e.id })
    if (selected !== e) return
    const raw = r.title || r.text || e.label || tracks[e.i].label
    if (tracks[e.i].label === 'Kernel') {
      const label = r.shortLabel || e.label || raw
      Object.assign(e, { label, signature: raw, symbol: r.demangledName, k: r.shortName })
      highlightKernel()
      $('name').textContent = kernelLabel(label, raw) + ' · ' + fmt(e.b - e.a)
      $('signature').textContent = raw
      $('symbol').hidden = raw === label
      $('symbol').open = false
    } else $('name').textContent = raw
    e.label ||= raw
    links = chain || []
    for (const v of links) {
      const btn = document.createElement('button'),
        nv = tracks[v.i].label === 'NVTX'
      btn.textContent =
        (nv ? '↳ ' : '↔ ') + (nv ? v.name?.split('/').filter(Boolean).pop() || 'NVTX' : v.name || tracks[v.i].label) + (nv ? '' : ' · ' + fmt(v.b - v.a))
      btn.title = v.name
      btn.className = nv ? 'nv' : ''
      btn.onclick = () => {
        remember()
        focus(v)
        select(v)
      }
      $('links').append(btn)
    }
    render()
    const grid = $('stats')
    grid.replaceChildren()
    function field(key, value) {
      if (value == null) return
      const el = document.createElement('div'),
        label = document.createElement('small')
      label.title = key
      label.textContent = ({deviceId:'GPU',streamId:'Stream',correlationId:'Correlation ID',
        contextId:'Context',registersPerThread:'每线程寄存器', staticSharedMemory:'静态共享内存',
        dynamicSharedMemory:'动态共享内存',localMemoryPerThread:'每线程本地内存',
        localMemoryTotal:'本地内存总量',gridId:'Grid ID',launchType:'Launch type',graphId:'Graph ID',
        graphNodeId:'Graph node ID'})[key] || key
      el.append(label, document.createTextNode(String(value)))
      grid.append(el)
    }
    const apiLink=links.find(v=>tracks[v.i].label==='CUDA API'&&!v.record)
    const endpoints=[e,...links.filter(v=>tracks[v.i].label!=='NVTX')]
    if(endpoints.length>1){
      $('chainView').hidden=false
      $('chainView').onclick=()=>{
        remember()
        const start=Math.min(...endpoints.map(v=>v.a)),end=Math.max(...endpoints.map(v=>v.b))
        const extra=Math.max(1000,(end-start)*.08)
        for(const v of endpoints) muted.delete(v.i)
        hiddenLanes.clear()
        buildTrackMenu()
        $('tracks').classList.toggle('on',muted.size>0)
        $('plot').scrollTop=0
        setView(start-extra,end+extra)
      }
    }
    if(tracks[e.i].label==='Kernel' && apiLink){
      field('CPU API',fmt(apiLink.b-apiLink.a))
      field('排队时间',fmt(Math.max(0,e.a-apiLink.b)))
      field('端到端',fmt(Math.max(e.b,apiLink.b)-apiLink.a))
    }
    if(tracks[e.i].label==='Sync') {
      field('同步类型',syncNames[r.syncType])
      field('Event ID',r.eventId)
    }
    if(tracks[e.i].label==='Memcpy') {
      field('方向',directionName(r.copyKind))
      field('有效带宽',bandwidth(r.bytes,e.b-e.a))
    }
    field('持续时间', fmt(e.b - e.a))
    field('相对开始', fmt(e.a - A))
    field('相对结束', fmt(e.b - A))
    field('原始开始 / ns', e.a)
    field('原始结束 / ns', e.b)
    if (r.gridX != null) {
      field('Grid', [r.gridX, r.gridY, r.gridZ].join(' × '))
      field('Block', [r.blockX, r.blockY, r.blockZ].join(' × '))
    }
    for (const key of [
      'deviceId',
      'contextId',
      'streamId',
      'correlationId',
      'registersPerThread',
      'staticSharedMemory',
      'dynamicSharedMemory',
      'localMemoryPerThread',
      'localMemoryTotal',
      'gridId',
      'launchType',
      'graphId',
      'graphNodeId',
      'bytes',
      'copyKind',
      'srcKind',
      'dstKind',
      'globalTid',
      'returnValue',
      'category',
      'rangeId',
    ])
      field(key, r[key])
  } catch (e) {
    error(e)
  }
}
function focus(e) {
  const mid = (e.a + e.b) / 2,
    half = Math.max(5000, (e.b - e.a) * 3)
  setView(mid - half, mid + half)
}
async function locate(first, back = false, exact) {
  if ($('search').disabled) return
  try {
    const text = $('search').value
    const nv = $('kind').value === 'NVTX'
    if (!first && cursor?.text === text && cursor.nv === nv) exact = cursor.exact
    const find = (after) => rpc('find', { idJob: model.key, text, after, back, nv, exact })
    const last = cursor?.text === text && cursor.nv === nv ? cursor.a : null
    const edge = back ? B + 1 : A - 1
    let e = await find(first ? edge : (last ?? (back ? H + 1 : L - 1)))
    if (!e.id && !first) e = await find(edge)
    if (!e.id) {
      msg.textContent = '没有匹配的事件'
      return
    }
    remember()
    cursor = { text, nv, exact, a: e.a }
    stack = [e]
    index = 0
    focus(e)
    select(e)
  } catch (e) {
    error(e)
  }
}
const time = (x) => L + (H - L) * clamp((x - pad) / (canvas.clientWidth - pad), 0, 1)
function zoom(f, c = (L + H) / 2) {
  setView(c + (L - c) * f, c + (H - c) * f)
}
$('more').onclick = () => {remember();zoom(0.25)}
$('less').onclick = () => {remember();zoom(4)}
$('fit').onclick = () => { remember(); setView(A, B) }
$('prev').onclick = () => locate(false, true)
$('fold').onclick = () => {
  folded = !folded
  $('fold').textContent = folded ? '展开 NVTX' : '折叠 NVTX'
  buildTrackMenu()
  render()
}
$('next').onclick = () => locate(false)
$('first').onclick = () => {
  $('kind').value = 'Kernel'
  $('search').value = ''
  locate(true)
}
$('search').oninput = () => { cursor = null }
$('search').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.isComposing) locate(false,e.shiftKey)
}
const root = document.documentElement
const lightMode = () => root.dataset.mode ? root.dataset.mode === 'light' : root.classList.contains('light')
const muted = new Set()
let pointerFraction = .5, resizeStart
installIcons($)
$('mode').onclick = () => {
  root.dataset.mode = lightMode() ? 'dark' : 'light'
  render()
}
function closeMenus() {
  for (const id of ['help','trackMenu']) $(id).hidden = true
  for (const id of ['keys','tracks']) $(id).setAttribute('aria-expanded','false')
}
for (const [id, panel] of [['keys','help'],['tracks','trackMenu']]) {
  $(id).onclick = () => {
    const menu = $(panel), opening = menu.hidden
    closeMenus()
    if (!opening) return
    const r = $(id).getBoundingClientRect()
    menu.hidden = false
    $(id).setAttribute('aria-expanded','true')
    menu.style.left = clamp(r.left, 4, innerWidth - menu.offsetWidth - 6) + 'px'
    menu.style.top = Math.max(4, Math.min(r.bottom + 5, innerHeight - menu.offsetHeight - 4)) + 'px'
  }
}
document.addEventListener('pointerdown', e => {
  if (!e.target.closest('.popup,#keys,#tracks')) closeMenus()
})
const categoryInput=$('categories')
function buildTrackMenu() {
  const list = $('trackMenu')
  list.replaceChildren()
  tracks.forEach((t,i) => {
    const line = document.createElement('label')
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = !muted.has(i)
    cb.onchange = () => {
      if (!cb.checked && muted.size === tracks.length - 1) { cb.checked = true; return }
      if (cb.checked) muted.delete(i)
      else muted.add(i)
      $('tracks').classList.toggle('on', muted.size > 0)
      drawKernelList()
      render()
    }
    line.append(cb,t.label + '  ·  ' + t.n.toLocaleString())
    list.append(line)
  })
  const category=document.createElement('label')
  const cb=categoryInput
  cb.onchange=()=>{
    for(const btn of $('top').querySelectorAll('button'))btn.style.setProperty('--key',colorFor(btn.dataset.name))
    drawKernelList()
    render()
  }
  category.append(cb,'按名称配色 · 矩阵蓝 / 注意力紫 / 归一化绿 / 量化橙 / NCCL 粉')
  list.append(category)
  for (const id of ['first','fold']) {
    const shortcut = document.createElement('button')
    shortcut.textContent = $(id).textContent
    shortcut.onclick = () => { closeMenus(); $(id).click() }
    list.append(shortcut)
  }
}
function openDock(open) {
  $('dock').classList.toggle('closed', !open)
  $('collapse').setAttribute('aria-expanded',String(open))
}
$('collapse').onclick = () => openDock($('dock').classList.contains('closed'))
$('split').onpointerdown = e => {
  e.preventDefault()
  resizeStart = { y:e.clientY, height:$('dock').offsetHeight }
  $('split').setPointerCapture(e.pointerId)
}
$('split').onpointermove = e => {
  if (!resizeStart) return
  openDock(true)
  const height = clamp(resizeStart.height + resizeStart.y - e.clientY, 100, document.querySelector('main').clientHeight - 280)
  $('dock').style.height = height + 'px'
}
$('split').onlostpointercapture = () => { resizeStart = null }
const plotObserver = new ResizeObserver(() => { if (model && canvas.clientWidth) render() })
plotObserver.observe($('plot'))
const {timelineWheel,resetWheel,isDragging}=bindNavigation({
  map,$,remember,setView,zoom,range:()=>({A,B,L,H,model})
})
$('plot').onwheel = e => timelineWheel(e, $('plot'), canvas.clientWidth - pad, pad, false)
function under(e) {
  const x = e.offsetX, y = e.offsetY
  if (x < pad) return []
  const direct = []
  let nearest, best = 5
  for (const v of hits) {
    if (y < v.y + 4 || y >= v.y + rowH - 2) continue
    if (x >= v.x && x < v.x + v.width) direct.push(v)
    else if (v.width < 24 && tracks[v.i].label === 'Kernel') {
      const d = Math.max(v.x - x, x - v.x - v.width)
      if (d <= best) { nearest = v; best = d }
    }
  }
  if (direct.length) return direct.reverse()
  return nearest ? [nearest] : []
}
$('measure').onclick=()=>{marks=[];$('measure').hidden=true;render()}
canvas.onpointerdown = (e) => {
  if(e.altKey && e.offsetX>=pad){
    if(marks.length===2)marks=[]
    marks.push(Math.round(time(e.offsetX)))
    $('measure').hidden=false
    $('measure').textContent=(marks.length===1?'A '+fmt(marks[0]-A):'Δ '+fmt(Math.abs(marks[1]-marks[0])))+' ×'
    render()
    return
  }
  const preview = densityHit
  hideTip()
  if (e.offsetX < pad) {
    const k = laneKeys[Math.floor((e.offsetY - 32) / rowH)]
    if (k) {
      if (hiddenLanes.has(k)) hiddenLanes.delete(k)
      else hiddenLanes.add(k)
      render()
    }
    return
  }
  canvas.setPointerCapture(e.pointerId)
  drag = { preview, x: e.offsetX, cur: e.offsetX, box: boxMode || e.shiftKey, l: L, h: H }
}
canvas.onpointermove = (e) => {
  pointerFraction = clamp((e.offsetX-pad)/Math.max(1,canvas.clientWidth-pad),0,1)
  if (drag) {
    drag.cur = e.offsetX
    const delta = ((drag.x - drag.cur) * (drag.h - drag.l)) / (canvas.clientWidth - pad)
    if (drag.box) render()
    else if (Math.abs(drag.cur - drag.x) > 3) setView(drag.l + delta, drag.h + delta)
    return
  }
  const h = under(e)[0]
  hideTip()
  if (h) {
    if (tracks[h.i].label !== 'Kernel' || h.readable) return showTip(h, e.clientX, e.clientY)
    const snapped = e.offsetX < h.x || e.offsetX >= h.x + h.width
    const { clientX, clientY } = e
    showTip(h, clientX, clientY, snapped)
    tipTimer = setTimeout(() => {
      const nearby = hits.filter(v => v.i === h.i && v.y === h.y)
      showTip(h, clientX, clientY, snapped, nearby)
    }, 130)
    return
  }
  const kernel = tracks.find(t => t.label === 'Kernel')
  const rowIndex=Math.floor((e.offsetY-32)/rowH)
  const lane=streamData?.rows[rowIndex-1]
  if (muted.has(0) || tracks[0] !== kernel || !kernel || kernel.slice?.rows || e.offsetX < pad ||
      rowIndex<0 || (rowIndex>0&&!lane)) return
  const token = tipId
  const at = Math.round(time(e.offsetX))
  const radius = Math.ceil((H - L) / Math.max(1, canvas.clientWidth - pad))
  const { clientX, clientY, offsetX, offsetY } = e
  tipTimer = setTimeout(async () => {
    try {
      const { event, neighbors } = await rpc('kernelAt', { idJob: model.key, time: at, radius, lane:lane && {gpu:lane.gpu,ctx:lane.ctx,stream:lane.stream} })
      if (!event || tipId !== token || kernel.slice?.rows) return
      const item = { ...event, label: event.name || 'Kernel', lane: lane?.lane || 'GPU ' + event.gpu + ' / S' + event.stream }
      densityHit = { item, offsetX, offsetY, epoch }
      showTip(item, clientX, clientY, !(event.a <= at && event.b >= at), neighbors)
    } catch { /* The density plot stays usable without hover details. */ }
  }, 100)
}
canvas.onpointerleave = () => { pointerFraction = .5; hideTip() }
window.addEventListener('scroll', hideTip, true)
window.addEventListener('blur', hideTip)
canvas.onpointercancel = () => {
  drag = null
  render()
}
canvas.onpointerup = (e) => {
  if (!drag) return
  const d = drag
  drag = null
  if (Math.abs(e.offsetX - d.x) > 3) {
    if (d.box) {
      remember()
      toggleBox(false)
      setView(time(Math.min(e.offsetX, d.x)), time(Math.max(e.offsetX, d.x)))
      if(tab==='patterns')explore.patterns.scan({a:L,b:H})
      else switchTo('stats')
    }
    return
  }
  stack = under(e)
  const preview = d.preview
  if (!stack.length && preview?.epoch === epoch && Math.abs(preview.offsetX - e.offsetX) <= 3 &&
      Math.abs(preview.offsetY - e.offsetY) <= 3) stack = [preview.item]
  index = 0
  if (d.box) {
    toggleBox(false)
    render()
    return
  }
  if (stack.length) {
    if (tracks[stack[0].i].label === 'Kernel')
      cursor = { a: stack[0].a, text: $('search').value, nv: false }
    select(stack[0])
  } else if (focusKey) unfocus()
  else {remember();zoom(0.1, time(e.offsetX))}
}
canvas.ondblclick = (e) => {
  const v = under(e)[0]
  if (v) {
    remember()
    focus(v)
  }
}
function unfocus() {
  clearSelection()
  if (tab === 'detail') $('note').textContent = ''
  document.querySelector('main').classList.toggle('full', L === A && H === B)
  render()
}
$('unfocus').onclick = unfocus
window.addEventListener('keydown', (e) => {
  if ($('diagnostics').open) return
  if (e.key === 'Escape') {
    if (!$('trackMenu').hidden || !$('help').hidden) return closeMenus()
    if (e.target.matches('input,select')) return e.target.blur()
    if ((selected || marker) && !drag && !boxMode) unfocus()
    toggleBox(false)
    drag = null
    render()
    return
  }
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.target.matches('input,select,textarea')) return
  const key = e.key.toLowerCase()
  if(model && key==='b' && !e.repeat) {
    bookmarks.push([L,H])
    const option=new Option('#'+bookmarks.length+' · '+fmt(L-A)+' → '+fmt(H-A),String(bookmarks.length-1))
    $('bookmarks').add(option)
    $('bookmarks').hidden=false
    return
  }
  if (key === '?') { e.preventDefault(); return $('keys').click() }
  if (!model || drag || isDragging()) return
  if (key === '/' && !$('search').disabled) { e.preventDefault(); $('search').focus(); $('search').select(); return }
  if (['w','s','a','d','f','0'].includes(key)) {
    e.preventDefault()
    if (key === 'f' && !selected) return
    if (!e.repeat) remember()
    if (key === 'f') focus(selected)
    else if (key === '0') setView(A,B)
    else if (key === 'w' || key === 's') zoom(key === 'w' ? .6 : 1/.6, L+(H-L)*pointerFraction)
    else {
      const dx = (H-L)*(key === 'a' ? -.2 : .2)
      setView(L+dx,H+dx)
    }
    return
  }
  if (!stack.length || !['ArrowUp', 'ArrowDown'].includes(e.key))
    return
  e.preventDefault()
  index = (index + (e.key === 'ArrowDown' ? 1 : -1) + stack.length) % stack.length
  select(stack[index])
})
window.addEventListener('resize', render)

// The analysis dock follows the viewport. Expensive queries run off the paint path.
let page = 0, projectionId = null, eventOnly = false
function jumpTo(label,v,tight=false) {
  const i=tracks.findIndex(t=>t.label===label)
  if(i<0) return
  remember()
  const item={...v,i,label:v.name||label}
  if(tight){
    const margin=Math.max(1000,(v.b-v.a)*.25)
    setView(v.a-margin,v.b+margin)
  }else focus(item)
  stack=[item]
  index=0
  select(item)
}
function focusRange(v) {
  remember()
  setView(v.a,v.b)
}
const {titleRow,signalChart,renderInsight}=insightPanel({
  $,timelineWheel,remember,setView,jumpTo,switchTo,runInsight,colorFor,focusRange,
  state:()=>({L,H,A,model,page})
})
function renderDiff(r,args){drawComparison(r,args,{$,fmt,titleRow,signalChart,colorFor,countText,percent})}
function resetInsight() { page=0;projectionId=null;eventOnly=false }
function runInsight() {resetInsight();switchTo('insight')}
$('view').onchange=runInsight
$('refreshView').onclick=runInsight
$('projectionName').onkeydown=e=>{if(e.key==='Enter')runInsight()}
$('pagePrev').onclick=()=>{page=Math.max(0,page-1);switchTo('insight')}
$('pageNext').onclick=()=>{page++;switchTo('insight')}
$('projectOne').onclick=()=>{
  resetInsight()
  $('view').value='projection'
  projectionId=selected.id
  switchTo('insight')
}
$('eventView').onclick=()=>{eventOnly=!eventOnly;switchTo('insight')}
$('unit').onchange=()=>{
  $('divA').hidden=$('divB').hidden=!$('unit').value
  if(!$('unit').value)switchTo('compare')
}
$('anchor').oninput=()=>{ $('extent').value='range' }
$('applyDiff').onclick=$('extent').onchange=$('change').onchange=()=>switchTo('compare')
async function analyzePanel(key,ticket) {
  const view=$('view').value, note=$('note')
  if(key==='insight') {
    $('projectionTools').hidden=view!=='projection'||projectionId!=null
    $('eventView').hidden=view!=='hardware'||!selected
    $('eventView').textContent=eventOnly?'查看可见区间':'仅选中调用'
    const l=eventOnly&&selected?selected.a:L,h=eventOnly&&selected?selected.b:H
    $('analysisRange').textContent=projectionId!=null?'所选 NVTX':fmt(h-l)
    const r=await rpc('inspect',{view,idJob:model.key,l,h,filter:$('projectionName').value,id:projectionId,offset:page*2000})
    if(ticket===queryId)renderInsight(view,r,l,h)
  } else {
    const full=$('extent').value==='full'
    const args={idJob:model.key,other:otherKey,l:L,h:H,mode:$('group').value,full,
      filter:full?'':$('anchor').value.trim(),index:+$('iterA').value,indexB:+$('iterB').value,
      da:$('unit').value?+$('normA').value:1,db:$('unit').value?+$('normB').value:1,state:$('change').value}
    if(args.index<1||args.indexB<1)throw Error('迭代序号从 1 开始')
    const r=await rpc('duo',args)
    if(ticket===queryId) renderDiff(r,args)
  }
}

const explore=explorerPanels({
  paint:()=>requestAnimationFrame(render),
  fmt,go:switchTo,zoom:v=>{remember();clearSelection();setView(v.a,v.b)},
  jump:(label,event)=>jumpTo(label,event,true),title:titleRow,range:()=>({a:L,b:H,base:A}),
  call:(view,args)=>rpc('inspect',{view,idJob:model.key,l:L,h:H,...args})
})
async function switchTo(key,refresh=false) {
  clearTimeout(tabTimer)
  const ticket = ++queryId
  tab = key
  if(key!=='patterns')$('patternTrack').hidden=true
  $('layerTrack').hidden=true
  $('result').classList.toggle('layers',key==='layers')
  $('result').classList.toggle('iteration',key==='iteration')
  if(key!=='insight')resetInsight()
  $('dock').classList.toggle('analysis',['insight','compare','replays','iteration','gap','patterns','layers'].includes(key))
  $('analysisBar').hidden=key!=='insight'
  $('comparison').hidden=key!=='compare'
  $('charts').replaceChildren()
  if(!refresh)openDock(true)
  $('panels').scrollTop = 0
  for (const b of document.querySelectorAll('[data-tab]'))
    b.classList.toggle('on', b.dataset.tab === (key==='gap'?'gaps':key))
  $('info').hidden = key !== 'detail' && !(selected && key==='stats')
  $('panels').classList.toggle('withDetail',!!selected && ['detail','stats'].includes(key))
  $('ranking').hidden = key !== 'detail' || !model?.totals.top?.length
  $('result').hidden = key === 'detail'
  $('comparebar').hidden = key !== 'compare'
  $('group').hidden = !['stats', 'compare'].includes(key)
  const note = $('note')
  note.textContent = ''
  $('result').replaceChildren()
  if (key === 'detail') return
  if (!model) return
  if (key === 'compare' && (!otherKey || otherPath !== $('baseline').value)) {
    note.textContent = '比较当前报告 A 和另一份完整报告 B。差值为 B 减 A。'
    return
  }
  const l = L,
    h = H,
    mode = $('group').value
  note.textContent = '正在统计…'
  try {
    if(key==='nvstats'&&!tracks.some(t=>t.label==='NVTX')){note.textContent='整份报告没有 NVTX 轨道。请检查 NVTX 标注和采集配置。';return}
    if(['gap','replays','iteration','patterns','layers'].includes(key))return await explore.show(key,()=>ticket===queryId)
    if(key==='compare'||key==='insight') return await analyzePanel(key,ticket)
    const r = await rpc(key, { idJob: model.key, l, h, mode, other: otherKey })
    if (ticket !== queryId) return
    const rows = r.rows
    const jump = (v) => {
      const i = tracks.findIndex((t) => t.label === (key === 'stats' ? 'Kernel' : 'NVTX'))
      const e = { i, id: v.eid, a: v.a, b: v.a + v.longest, label: v.name }
      remember()
      focus(e)
      select(e)
    }
    if (!rows.length) {
      note.textContent =
        key === 'gaps' ? '未检测到空隙，或区间内没有可用 GPU 事件。' : '当前区间内没有记录'
      return
    }
    if (key === 'gaps') {
      note.textContent =
        '区间 ' +
        fmt(h - l) +
        ' · 每张 GPU 合并所有流的 Kernel、Memcpy、Memset，列出前 100 段无记录时间（含边界）。不代表硬件一定空闲。点击查看提交与等待分解。'
      showTable(
        ['GPU', '相对开始', '相对结束', '空隙', '该卡总空隙', '占比', '段数'],
        rows.map((v) => [
          [
            'GPU ' + v.gpu,
            fmt(v.a - A),
            fmt(v.b - A),
            fmt(v.d),
            fmt(v.idle),
            ((100 * v.idle) / (h - l)).toFixed(2) + '%',
            v.n,
          ],
          () => {
            remember()
            clearSelection()
            marker = v
            setView(v.a - v.d * 0.2, v.b + v.d * 0.2)
            explore.openGap(v,l,h)
          },
        ]),
      )
    } else {
      note.textContent =
        '区间 ' +
        fmt(h - l) +
        ' · 按开始时间纳入完整调用，累计耗时前 100 组，重叠分别计算。' +
        (key === 'stats' ? '分位数取最近秩。点击定位该组最慢调用。' : '点击查看最长事件。')
      if (key === 'stats')
        showTable(
          ['Kernel', '分组', '次数', '累计', '均值', 'P50', 'P99'],
          rows.map((v) => [
            [v.name, v.dim, v.calls, fmt(v.total), fmt(v.total / v.calls), fmt(v.p50), fmt(v.p99)],
            () => jump(v),
          ]),
        )
      else
        showTable(
          ['NVTX', '次数', '累计', '均值', '最长'],
          rows.map((v) => [
            [v.name, v.calls, fmt(v.total), fmt(v.total / v.calls), fmt(v.longest)],
            () => jump(v),
          ]),
        )
    }
  } catch (e) {
    if (ticket === queryId) note.textContent = e.message
  }
}
document
  .querySelectorAll('[data-tab]')
  .forEach((el) => (el.onclick = () => switchTo(el.dataset.tab)))
$('group').onchange = () => switchTo(tab)
$('resume').onclick = () => {
  clearSelection()
  job = null
  start()
}
$('browse').onclick = async () => {
  try {
    const p = await rpc('pick', {})
    if (p.file) {
      $('baseline').value = p.file
      $('baseline').oninput()
    }
  } catch (e) {
    error(e)
  }
}
$('sshModeB').onchange=$('baseline').oninput = () => {
  otherKey=otherPath=trafficB=null
  showTraffic('trafficB',null)
  compareRun++
  switchTo('compare')
}
$('compare').onclick = async () => {
  const input = $('baseline')
    .value.trim()
    .replace(/^"(.*)"$/, '$1')
  if (!input) {
    $('note').textContent = '请先选择报告 B'
    return
  }
  const run = ++compareRun
  $('compare').disabled = true
  try {
    const j = await rpc('begin', { file: input, mode:$('sshModeB').value })
    if(input.startsWith('ssh://')){
      sshJob=j
      $('stopSSH').hidden=false
    }
    await rpc('analyze', { ...j, timeline: true })
    while (tab === 'compare') {
      const p = await rpc('progress', { ...j, wait: true })
      if (run !== compareRun) return
      if (p.result) {
        trafficB=p.result.transfer
        showTraffic('trafficB',trafficB)
        otherKey = p.result.key
        otherPath = input
        $('baseline').value = input
        await switchTo('compare')
        break
      }
      $('note').textContent = '报告 B · ' + p.state
    }
  } catch (e) {
    $('note').textContent = e.message
  } finally {
    if (run===compareRun){sshJob=null;$('stopSSH').hidden=true}
    $('compare').disabled = false
  }
}
