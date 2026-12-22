import { explorerPanels } from '../panels/explore.js'
import { showQuality, reportTable, showTable } from '../panels/tables.js'
const $ = (id) => document.getElementById(id),
  api = window.orca,
  msg = $('msg'),
  canvas = $('trace'),
  map = $('map'),
  tip = $('hover')
const lightColors = ['#3375d4', '#09887c', '#bd710f', '#7956c6', '#c3487f','#d05332']
api.on('theme', () => requestAnimationFrame(render))
const colors = ['#86c9ff', '#5adcc2', '#ffbd74', '#b0a0ff', '#db95c5','#ff986e']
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
const palette = ['#3574cf', '#0c927f', '#b46a0b', '#9952c7', '#cc486c', '#1083a7', '#659021', '#ad5244']
const kernelColors = new Map()
function colorFor(name) {
  if(categoryInput.checked) {
    if(/flash|attn|attention/i.test(name))return '#ad74dd'
    if(/norm/i.test(name))return '#14a08d'
    if(/gemm|mul_mat|matmul/i.test(name))return '#438eed'
    if(/quant/i.test(name))return '#d68229'
    if(/nccl/i.test(name))return '#db5b82'
  }
  if (!kernelColors.has(name)) {
    let seed = 0
    for (const ch of name) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0
    kernelColors.set(name, palette[seed % palette.length])
  }
  return kernelColors.get(name)
}
function kernelLabel(name, signature) {
  if (name.toLowerCase() === 'kernel') {
    const match = signature?.match(/(?:[\w$]+::)+kernel\b/i)
    if (match) return match[0].split('::').slice(-2).join('::')
  }
  return name.replace(/^__myl_/, '').replace(/_0x[0-9a-f]{12,}.*$/i, '')
}
function precision(signature) {
  if (/bfloat16|\bbf16\b/i.test(signature)) return 'BF16'
  if (/__half|\bhalf\b|\bfp16\b/i.test(signature)) return 'FP16'
  return ''
}
let densityTimer, density, focusKey
function symbolKey(e) {
  if (e.symbol != null) return 'symbol:' + e.symbol
  return e.k != null ? 'short:' + e.k : null
}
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
const rowH = 46,
  pad = 126,
  clamp = (v, l, h) => Math.min(h, Math.max(l, v))
function fmt(n) {
  n = Math.round(n)
  return Math.abs(n) >= 1e9
    ? (n / 1e9).toFixed(6) + ' s'
    : Math.abs(n) >= 1e6
      ? (n / 1e6).toFixed(4) + ' ms'
      : Math.abs(n) >= 1000
        ? (n / 1000).toFixed(3) + ' µs'
        : Math.round(n) + ' ns'
}
async function rpc(key, input) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await api.plugin.request(key, input, { timeoutMs: 120000 })
      if (r.error) throw Error(r.error)
      return r
    } catch (e) {
      // Orca rejects excess requests before dispatch. Never retry ambiguous timeouts.
      if (attempt >= (key === 'chunk' ? 70 : 6) || !/^(请求过多|too many requests)$/i.test(e.message || String(e))) throw e
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, 150 * 2 ** attempt)))
    }
  }
}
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
      if (data.length > 3 * 1024 ** 2 && globalThis.crypto?.subtle) {
        const token = seq
        msg.textContent = '正在核对当前报告路径…'
        try {
          const hash = await crypto.subtle.digest('SHA-256', data)
          const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
          const result = await rpc('documentSource', {digest, size:data.length})
          if (token !== seq) return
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
  hiddenLanes.clear()
  model = r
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
  $('streams').disabled=!tracks.some(t=>t.label==='Kernel')
  muted.clear()
  closeMenus()
  $('tracks').classList.remove('on')
  buildTrackMenu()
  document.querySelector('main').hidden = false
  $('top').replaceChildren()
  $('kernels').hidden = true
  kernelColors.clear()
  for (const [i, t] of (r.totals.top || []).entries()) kernelColors.set(t.name, palette[i % palette.length])
  $('ranking').hidden = !r.totals.top?.length
  for (const t of r.totals.top || []) {
    const btn = document.createElement('button')
    const row = $('top').insertRow()
    row.insertCell().append(btn)
    btn.dataset.name=t.name
    btn.textContent = kernelLabel(t.name)
    btn.style.setProperty('--key', colorFor(t.name))
    if (t.name.toLowerCase() === 'kernel') {
      rpc('kernelNames', { idJob: r.key }).then(({ rows }) => {
        if (model !== r || !rows.length) return
        const labels = [...new Set(rows.map(x => kernelLabel(x.name, x.signature)))]
        btn.textContent = labels.length === 1 && rows.length < 65 ? labels[0] : 'kernel · 多种实现'
        btn.title = labels.join(' · ')
      }).catch(() => {})
    }
    const share = t.ns / Math.max(1, r.totals.total) * 100
    const fraction = row.insertCell()
    fraction.style.setProperty('--share', share.toFixed(2) + '%')
    fraction.textContent = share.toFixed(2) + '%'
    row.insertCell().textContent = fmt(t.ns)
    row.insertCell().textContent = t.calls.toLocaleString()
    row.insertCell().textContent = fmt(t.ns / t.calls)
    btn.title = t.name
    btn.onclick = () => {
      $('kind').value = 'Kernel'
      $('search').value = btn.textContent.slice(0, 150)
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
function context(el, height) {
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
function render() {
  if (!model) return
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
  laneKeys = lanes.map((v) => v.key)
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
  hits = []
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
$('more').onclick = () => zoom(0.25)
$('less').onclick = () => zoom(4)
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
let pointerFraction = .5, overviewDrag, resizeStart
const icons = {
  mode:'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M12 2v20 M15 5v14 M18 8v8',
  keys:'M9 8a3 3 0 1 1 5 2l-2 2v2 M12 17v.1 M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20',
  pick:'M2 19V5h7l2 3h10v3M2 19h17l3-8H5Z',
  back:'M10 5 3 12l7 7M3 12h12q5 0 5 6',
  fit:'M8 4H4v16h4M16 4h4v16h-4M8 12h8',
  less:'M5 12h14',more:'M5 12h14M12 5v14',
  prev:'M6 15l6-6 6 6',next:'M6 9l6 6 6-6',
  collapse:'M6 9l6 6 6-6',
  tracks:'M3 5h5m5 0h8M3 12h12m4 0h2M3 19h2m5 0h11M8 3h4v4H8zM15 10h4v4h-4zM5 17h4v4H5z'
}
for (const [id, d] of Object.entries(icons)) {
  const button = $(id)
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  const path = document.createElementNS(svg.namespaceURI,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  for (const [name,value] of Object.entries({d,fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round'}))
    path.setAttribute(name,value)
  svg.append(path)
  if (!['pick','fit','tracks'].includes(id)) {
    button.setAttribute('aria-label',button.title)
    button.replaceChildren()
  }
  button.prepend(svg)
}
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
const mapTime = x => A + clamp(x / map.clientWidth, 0, 1) * (B - A)
function mapAction(x) {
  const l = (L-A)/(B-A)*map.clientWidth, h = (H-A)/(B-A)*map.clientWidth
  if (h-l > 15 && Math.abs(x-l) <= 6) return 'start'
  if (h-l > 15 && Math.abs(x-h) <= 6) return 'end'
  return x >= l && x <= h && (L>A || H<B) ? 'pan' : 'range'
}
map.onpointerdown = e => {
  if (e.button !== 0) return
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
  const m = mapTime(e.offsetX), half = Math.min((B - A) / 20, (H - L) / 2)
  setView(m - half, m + half)
}
map.onpointercancel = () => { overviewDrag = null }
map.ondblclick = () => setView(A,B)

function timelineWheel(e, container, width, left, sync) {
  if (!model || width <= 0) return
  if (e.ctrlKey) {
    if (e.offsetX < left || !e.deltaY) return
    e.preventDefault()
    if (sync) $('extent').value = 'range'
    const anchor = L + (H - L) * clamp((e.offsetX - left) / width, 0, 1)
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
  else zoom(0.1, time(e.offsetX))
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
  if (!model || drag || overviewDrag) return
  if (key === '/') { e.preventDefault(); $('search').focus(); $('search').select(); return }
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
const syncNames = ['未知','Event sync','Stream wait','Stream sync','Context sync']
const directionName = k => ({1:'H2D',2:'D2H',8:'D2D',10:'P2P'})[k] || 'Kind '+k
const percent = (n,d) => d ? (100*n/d).toFixed(2)+'%' : '—'
const countText = n => n.toLocaleString()
const byteText = n => n>=1e9?(n/1e9).toFixed(3)+' GB':n>=1e6?(n/1e6).toFixed(2)+' MB':n>=1e3?(n/1e3).toFixed(2)+' KB':n+' B'
const bandwidth = (bytes,ns) => ns>0?(bytes/ns).toFixed(3)+' GB/s':'—'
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
      const t=x=>L+(H-L)*clamp(x/c.clientWidth,0,1)
      $('extent').value='range'
      remember()
      setView(t(Math.min(start,e.offsetX)),t(Math.max(start,e.offsetX)))
      start=null
    }
  }
}
function renderInsight(view,r,l,h) {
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

function renderDiff(r,args) {
  const {l,h,bl,bh,events,series}=r
  const unit=$('unit').value
  const linked=!args.full
  $('note').textContent=(linked?'按 A 的窗口对齐，B 偏移 '+fmt(r.y-r.x):'各自全程，横轴按比例显示')+
    ' · B − A · 次数影响按 A 均值，单次耗时影响按 B 次数 · '+r.count+' 组，显示前 200 · 分位数按单次调用 · 数量按当前窗口手填'+
    (r.clipped?' · 注意 B 部分超出报告范围':'')
  const s=r.summary
  titleRow('Kernel 累计'+(unit?'/'+unit:'')+'  '+fmt(s.a)+' → '+fmt(s.b)+'  ·  Δ '+fmt(s.b-s.a)+
    '  ·  增加 '+s.slower+'  减少 '+s.faster+'  新增 '+s.added+'  消失 '+s.removed)
  const peak=Math.max(1,...series.flat().map(v=>v.n))
  const detailed=events.some(x=>x.length)&&events.every((list,i)=>list.length||!series[i].length)
  for(const [i,left,right] of [[0,l,h],[1,bl,bh]]) {
    const bins=Array(256).fill(0)
    for(const v of series[i])bins[v.bin]=v.n
    const items=detailed?events[i].map(e=>({x:(e.a-left)/(right-left),end:Math.min(1,(e.b-left)/(right-left)),
      row:Math.abs(e.stream||0)%3,color:colorFor(e.name||'Kernel'),title:e.name+' · GPU '+e.gpu+' / S'+e.stream+' · '+fmt(e.b-e.a)})):[]
    signalChart((i?'B':'A')+(detailed?' · Kernel':' · 启动次数'),bins,fmt(right-left),i?'#8a77d9':'#0ba996',peak,items,linked)
  }
  const pair=(v,fn)=>[v.a?fn(v.a,args.da):'—',v.b?fn(v.b,args.db):'—'].join('\n')
  reportTable(['Kernel / 分组 · A 在上','次数'+(unit?'/'+unit:''),'累计'+(unit?'/'+unit:''),'差值','变化','次数影响','单次耗时影响','单次均值','P50','P90','P99'],r.rows,
    v=>[v.name+(v.dim?'\n'+v.dim:''),pair(v,(x,d)=>unit?(x.n/d).toFixed(3):countText(x.n)),
      pair(v,(x,d)=>fmt(x.total/d)),(v.delta>0?'+':'')+fmt(v.delta),
      !v.a?'新增':!v.b?'消失':percent(v.delta,v.a.total/args.da),fmt(v.volume),fmt(v.rate),pair(v,x=>fmt(x.total/x.n)),
      ...['p50','p90','p99'].map(k=>pair(v,x=>fmt(x[k])))])
}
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
      switchTo('compare')
    }
  } catch (e) {
    error(e)
  }
}
$('baseline').oninput = () => {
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
    const j = await rpc('begin', { file: input, mode:$('sshMode').value })
    if(input.startsWith('ssh://')){
      sshJob=j
      $('stopSSH').hidden=false
    }
    await rpc('analyze', { ...j, timeline: true })
    while (tab === 'compare') {
      const p = await rpc('progress', { ...j, wait: true })
      if (run !== compareRun) return
      if (p.result) {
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
