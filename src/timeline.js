const $ = (id) => document.getElementById(id),
  api = window.orca,
  msg = $('msg'),
  canvas = $('trace'),
  map = $('map'),
  tip = $('hover')
const lightColors = ['#3375d4', '#09887c', '#bd710f', '#7956c6', '#c3487f']
api.on('theme', () => requestAnimationFrame(render))
const colors = ['#86c9ff', '#5adcc2', '#ffbd74', '#b0a0ff', '#db95c5']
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
  const slice = tracks[i]?.slice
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
  $('symbol').hidden = true
  marker = null
  selected = null
  highlightKernel()
  links = []
  stack = []
  index = 0
  $('info').classList.remove('pending')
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
    select(event)
  }
  if (!event || t !== 'detail') switchTo(t)
  if (gap) {
    marker = gap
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
  const r = await api.plugin.request(key, input, { timeoutMs: 120000 })
  if (r.error) throw Error(r.error)
  return r
}
function error(e) {
  msg.textContent = e.message || String(e)
}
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
      const j = await rpc('begin', { file: src })
      if (bytes) {
        for (let i = 0; i < bytes.length; i += 65536) {
          if (seq !== token) return
          let s = ''
          for (let k = i; k < Math.min(i + 65536, bytes.length); k += 8192)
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
      $('resume').hidden = !src && !bytes
      $('load').disabled = $('native').disabled = false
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
    await start()
  } catch (e) {
    if (token === seq) error(e)
  }
}
api.plugin.on('reportReady', receiveShortcut)
api.document.onDidChange((d) => {
  shortcutToken = lastRequest = ''
  resetView()
  showPaths(false)
  pathBox.value = ''
  try {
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
      bytes = data
      $('source').textContent = 'CUDA 时间线 · ' + (data.length / 1048576).toFixed(2) + ' MiB'
      start()
    }
  } catch (e) {
    error(e)
    $('load').disabled = $('native').disabled = true
  }
})
function init(r) {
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
    btn.textContent = t.name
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
function setView(l, h) {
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
  $('scope').textContent = fmt(span)
  hideTip()
  clearTimeout(densityTimer)
  density = null
  if (focusKey) showSelectionStats()
  const request = ++epoch
  cancelAnimationFrame(paint)
  paint = requestAnimationFrame(render)
  clearTimeout(tabTimer)
  if (['stats', 'nvstats', 'gaps'].includes(tab)) {
    queryId++
    $('result').replaceChildren()
    $('note').textContent = '正在更新统计…'
    tabTimer = setTimeout(() => switchTo(tab), 350)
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
      drawKernelList()
      msg.textContent =
        tracks.length + ' 条轨道 · ' + tracks.reduce((n, t) => n + t.n, 0).toLocaleString() +
        ' 个事件 · 悬停 Kernel 查看名称与耗时'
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
  const light = document.documentElement.classList.contains('light')
  const m = context(map, 44)
  hist(m, tracks[0].hist, 0, 4, w, 35, light ? '#91b9ec' : '#5680a2')
  const left = (w * (L - A)) / (B - A),
    right = (w * (H - A)) / (B - A)
  m.fillStyle = light ? '#f1f5f9bd' : '#060c17ac'
  m.fillRect(0, 0, left, 54)
  m.fillRect(right, 0, w - right, 54)
  m.strokeStyle = light ? '#3571c6' : '#8ab9fd'
  m.strokeRect(left, 1, Math.max(2, right - left), 41)
  const lanes = []
  tracks.forEach((t, i) => {
    if (!t.slice?.rows?.length) {
      lanes.push({ i, t, rows: [] })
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
  g.fillStyle = light ? '#fff' : '#192332'
  g.fillRect(0, 0, w, height)
  g.fillStyle = light ? '#40536b' : '#9baec5'
  g.fillText(H - L < 1000000 ? '起点 + ns' : '相对时间', 8, 20)
  const count = Math.max(1, Math.floor(usable / 115))
  for (let j = 0; j < count; j++) {
    const x = pad + (usable * j) / count
    g.fillStyle = light ? '#e5eaf2' : '#324052'
    g.fillRect(x, 0, 1, height)
    g.fillStyle = light ? '#485972' : '#b8c9df'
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
  hits = []
  lanes.forEach(({ i, t, lane, rows, key, depth }, k) => {
    const y = 32 + k * rowH,
      c = (light ? lightColors : colors)[i]
    g.fillStyle = light ? '#f6f8fb' : '#111b28'
    g.fillRect(0, y, pad, rowH - 1)
    g.fillStyle = c
    g.fillText((key && !depth ? (hiddenLanes.has(key) ? '▸ ' : '▾ ') : '') + t.label, 7, y + 18)
    g.fillStyle = light ? '#526377' : '#97a8bc'
    g.fillText(lane || (!t.slice ? '读取中' : t.slice.rows ? '无事件' : '密度'), 7, y + 36)
    g.fillStyle = light ? '#dce3ed' : '#2a374a'
    g.fillRect(0, y, w, 1)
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
        g.strokeStyle = active ? (light ? '#142e4c' : '#fff') : '#e0a220'
        g.lineWidth = 2
        g.strokeRect(x + 1, y + 5, Math.max(1, width - 2), rowH - 10)
        g.lineWidth = 1
      }
      let readable = false
      if (width > 32) {
        g.fillStyle = light ? '#132843' : '#f4f8ff'
        const title = kernel ? kernelLabel(label, signature) : t.label === 'NVTX' ? label.split('/').pop() : label
        if (!kernel) drawLabel(g, title, x + 6, y + 28, width - 11)
        else {
          g.save()
          g.font = '600 13px Consolas, monospace'
          if (g.measureText(title).width <= width - 11) {
            readable = true
            const meta = [fmt(e.b - e.a), precision(signature || '')].filter(Boolean).join(' · ')
            g.font = '12px system-ui'
            const twoLines = width >= 92 && g.measureText(meta).width <= width - 11
            if (twoLines) g.fillText(meta, x + 6, y + 37)
            g.font = '600 13px Consolas, monospace'
            g.fillText(title, x + 6, y + (twoLines ? 22 : 28))
          }
          g.restore()
        }
      }
      g.globalAlpha = 1
      hits.push({ ...e, i, x, y, width, label, signature, readable })
    }
  })
  if (marker) {
    const x = pad + usable * clamp((marker.a - L) / (H - L), 0, 1),
      right = pad + usable * clamp((marker.b - L) / (H - L), 0, 1)
    g.fillStyle = '#ffbb4424'
    g.fillRect(x, 32, right - x, height - 32)
    g.fillStyle = '#ffbb44'
    g.fillRect(x, 32, 1, height - 32)
    g.fillRect(right, 32, 1, height - 32)
  }
  if (drag?.box) {
    g.fillStyle = '#95d5ff45'
    g.fillRect(drag.x, 0, drag.cur - drag.x, height)
  }
}

async function select(e) {
  marker = null
  selected = e
  links = []
  switchTo('detail')
  $('info').classList.add('pending')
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
    links = chain || []
    for (const v of links) {
      const btn = document.createElement('button'),
        nv = tracks[v.i].label === 'NVTX'
      btn.textContent =
        (nv ? '↳ ' : '↔ ') + (v.name || tracks[v.i].label) + (nv ? '' : ' · ' + fmt(v.b - v.a))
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
      label.textContent = key
      el.append(label, document.createTextNode(String(value)))
      grid.append(el)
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
$('fit').onclick = () => setView(A, B)
$('prev').onclick = () => locate(false, true)
$('fold').onclick = () => {
  folded = !folded
  $('fold').textContent = folded ? '展开 NVTX' : '折叠 NVTX'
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
  if (e.key === 'Enter') locate(false)
}
map.onclick = (e) => {
  const m = A + (e.offsetX / map.clientWidth) * (B - A),
    half = Math.min((B - A) / 20, (H - L) / 2)
  setView(m - half, m + half)
}
canvas.onwheel = (e) => {
  if (e.offsetX < pad) return
  e.preventDefault()
  zoom(Math.exp(clamp(e.deltaY * 0.005, -1, 1)), time(e.offsetX))
}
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
canvas.onpointerdown = (e) => {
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
  if (tracks[0] !== kernel || !kernel || kernel.slice?.rows || e.offsetX < pad ||
      e.offsetY < 32 || e.offsetY >= 32 + rowH) return
  const token = tipId
  const at = Math.round(time(e.offsetX))
  const radius = Math.ceil((H - L) / Math.max(1, canvas.clientWidth - pad))
  const { clientX, clientY, offsetX, offsetY } = e
  tipTimer = setTimeout(async () => {
    try {
      const { event, neighbors } = await rpc('kernelAt', { idJob: model.key, time: at, radius })
      if (!event || tipId !== token || kernel.slice?.rows) return
      const item = { ...event, label: event.name || 'Kernel', lane: 'GPU ' + event.gpu + ' / S' + event.stream }
      densityHit = { item, offsetX, offsetY, epoch }
      showTip(item, clientX, clientY, !(event.a <= at && event.b >= at), neighbors)
    } catch { /* The density plot stays usable without hover details. */ }
  }, 100)
}
canvas.onpointerleave = hideTip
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
      switchTo('stats')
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
  render()
}
$('unfocus').onclick = unfocus
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (focusKey && !drag && !boxMode) unfocus()
    toggleBox(false)
    drag = null
    render()
    return
  }
  if (e.target.tagName === 'INPUT' || !stack.length || !['ArrowUp', 'ArrowDown'].includes(e.key))
    return
  e.preventDefault()
  index = (index + (e.key === 'ArrowDown' ? 1 : -1) + stack.length) % stack.length
  select(stack[index])
})
window.addEventListener('resize', render)

function showTable(headers, lines) {
  const table = document.createElement('table'),
    tr = table.createTHead().insertRow()
  for (const name of headers) {
    const h = document.createElement('th')
    h.textContent = name
    tr.append(h)
  }
  const body = table.createTBody()
  if (tab === 'compare') table.className = 'difference'
  for (const [values, action] of lines) {
    const r = body.insertRow()
    if (action) {
      r.style.cursor = 'pointer'
      r.onclick = action
    }
    for (const val of values) {
      const cell = r.insertCell()
      cell.textContent = val
      cell.title = String(val)
    }
  }
  $('result').replaceChildren(table)
  $('result').scrollTop = 0
}
async function switchTo(key) {
  clearTimeout(tabTimer)
  const ticket = ++queryId
  tab = key
  for (const b of document.querySelectorAll('[data-tab]'))
    b.classList.toggle('on', b.dataset.tab === key)
  $('info').hidden = key !== 'detail'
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
    if (key === 'compare') {
      note.textContent =
        '全程 A → B · 共 ' + r.count + ' 组，按累计时长变化绝对值列前 100 组。未按请求数归一化。'
      showTable(
        ['Kernel / 分组', '次数 A → B', '累计 A → B', '变化 B−A', '变化率', '均值 A → B'],
        rows.map((v) => [
          [
            v.name + '\n' + v.dim,
            v.nA + '\n' + v.nB,
            fmt(v.A) + '\n' + fmt(v.B),
            (v.B > v.A ? '+' : '') + fmt(v.B - v.A),
            v.A ? ((v.B / v.A - 1) * 100).toFixed(2) + '%' : '新增',
            (v.nA ? fmt(v.A / v.nA) : '—') + '\n' + (v.nB ? fmt(v.B / v.nB) : '—'),
          ],
        ]),
      )
    } else if (key === 'gaps') {
      note.textContent =
        '区间 ' +
        fmt(h - l) +
        ' · 每张 GPU 合并所有流的 Kernel、Memcpy、Memset，列出前 100 段无记录时间（含边界）。不代表硬件一定空闲。点击定位。'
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
            switchTo('detail')
            setView(v.a - v.d * 0.2, v.b + v.d * 0.2)
            $('name').textContent = 'GPU ' + v.gpu + ' · ' + fmt(v.d) + ' 未记录到计算或复制事件'
            $('note').textContent =
              '黄色标记 · ' +
              fmt(v.a - A) +
              ' → ' +
              fmt(v.b - A) +
              (v.a === l || v.b === h ? ' · 触及选区边界，时长可能被截断' : '')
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
    const j = await rpc('begin', { file: input })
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
    $('compare').disabled = false
  }
}
