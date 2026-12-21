const $ = (id) => document.getElementById(id),
  api = window.orca,
  msg = $('msg'),
  canvas = $('trace'),
  map = $('map'),
  tip = $('hover')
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
function clearSelection() {
  marker = null
  selected = null
  links = []
  stack = []
  index = 0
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
const rowH = 34,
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
      const p = await rpc('progress', job)
      if (seq !== token) return
      if (p.result) {
        init(p.result)
        return
      }
      msg.textContent = p.state + '…  大报告可能需要几分钟'
      await new Promise((ok) => setTimeout(ok, 1200))
    }
  } catch (e) {
    job = null
    error(e)
  } finally {
    if (token === seq) {
      $('load').disabled = $('native').disabled = false
    }
  }
}
const pathBox = $('file')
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
  stack = []
  document.querySelector('main').hidden = true
  $('load').hidden = false
  $('load').disabled = $('native').disabled = false
  $('stats').replaceChildren()
  $('name').textContent = '选择事件查看详情'
}
pathBox.oninput = () => {
  resetView()
  src = pathBox.value.trim().replace(/^"(.*)"$/, '$1')
  msg.textContent = '按 Enter 加载时间线，或点击选择文件。'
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
  $('pick').disabled = true
  try {
    const p = await rpc('pick', {})
    if (p.file) {
      pathBox.value = p.file
      pathBox.oninput()
      await start()
    }
  } catch (e) {
    error(e)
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
api.document.onDidChange((d) => {
  resetView()
  pathBox.value = ''
  try {
    const data = new Uint8Array(d.content.bytes)
    if (d.fileType?.endsWith('nsys-view') || (data.length < 8192 && data[0] === 123)) {
      src = JSON.parse(
        new TextDecoder()
          .decode(data)
          .replace(/^NSYSVIEW\0/, '')
          .replace(/^\uFEFF/, ''),
      ).report
      if (typeof src !== 'string' || !src.toLowerCase().endsWith('.nsys-rep'))
        throw Error('无效的报告入口')
      pathBox.value = src
      msg.textContent = '确认上方路径来自可信来源，点击加载时间线。原报告保持只读。'
    } else {
      bytes = data
      pathBox.placeholder = (data.length / 1048576).toFixed(2) + ' MiB · 可粘贴其他报告路径'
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
  $('load').hidden = true
  $('top').replaceChildren()
  for (const t of r.totals.top || []) {
    const btn = document.createElement('button')
    btn.textContent = t.name + ' · ' + fmt(t.ns)
    btn.title = t.name
    btn.onclick = () => {
      $('kind').value = 'Kernel'
      $('search').value = t.name.slice(0, 150)
      locate(true)
    }
    $('top').append(btn)
  }
  setView(A, B)
}
function setView(l, h) {
  const span = clamp(Math.round(h - l), Math.min(10, B - A), B - A)
  L = clamp(Math.round(l), A, B - span)
  H = L + span
  if (
    (selected && (selected.a > H || selected.b < L)) ||
    (marker && (marker.a > H || marker.b < L))
  ) {
    clearSelection()
    if (tab === 'detail') $('note').textContent = ''
  }
  $('scope').textContent = fmt(span)
  tip.hidden = true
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
  msg.textContent = '正在读取可见区间…'
  timer = setTimeout(async () => {
    try {
      const data = await Promise.all(tracks.map((t, i) => rpc('range', { idJob, i, l: L, h: H })))
      if (request !== epoch) return
      data.forEach((v, i) => (tracks[i].slice = v))
      msg.textContent =
        (model.cached ? '缓存命中 · ' : '已缓存 · ') +
        tracks.map((t) => t.label + ' ' + t.n.toLocaleString()).join('   ·   ') +
        '    |    柱形表示事件密度'
      render()
    } catch (e) {
      if (request === epoch) {
        error(e)
        for (const t of tracks) t.slice = null
        render()
      }
    }
  }, 110)
}
function context(el, height) {
  const ratio = devicePixelRatio || 1,
    w = el.clientWidth
  el.width = w * ratio
  el.height = height * ratio
  el.style.height = height + 'px'
  const g = el.getContext('2d')
  g.scale(ratio, ratio)
  g.font = '12px system-ui'
  return g
}
function hist(g, values, x, y, w, h, color) {
  const peak = Math.max(...values, 1)
  g.fillStyle = color
  values.forEach((n, i) => {
    if (n) {
      const v = Math.max(2, h * Math.sqrt(n / peak))
      g.fillRect(x + (i * w) / 512, y + h - v, Math.max(1, w / 512), v)
    }
  })
}
function render() {
  if (!model) return
  const w = canvas.clientWidth,
    usable = Math.max(w - pad, 1)
  const m = context(map, 54)
  hist(m, tracks[0].hist, 0, 4, w, 45, '#5680a2')
  const left = (w * (L - A)) / (B - A),
    right = (w * (H - A)) / (B - A)
  m.fillStyle = '#060c17ac'
  m.fillRect(0, 0, left, 54)
  m.fillRect(right, 0, w - right, 54)
  m.strokeStyle = '#a7de70'
  m.strokeRect(left, 1, Math.max(2, right - left), 51)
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
  g.fillStyle = '#192332'
  g.fillRect(0, 0, w, height)
  g.fillStyle = '#9baec5'
  g.fillText(H - L < 1000000 ? '起点 + ns' : '相对时间', 8, 20)
  const count = Math.max(1, Math.floor(usable / 115))
  for (let j = 0; j < count; j++) {
    const x = pad + (usable * j) / count
    g.fillStyle = '#324052'
    g.fillRect(x, 0, 1, height)
    g.fillStyle = '#b8c9df'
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
      c = colors[i]
    g.fillStyle = '#111b28'
    g.fillRect(0, y, pad, rowH - 1)
    g.fillStyle = c
    g.fillText((key && !depth ? (hiddenLanes.has(key) ? '▸ ' : '▾ ') : '') + t.label, 7, y + 13)
    g.fillStyle = '#97a8bc'
    g.fillText(lane || (!t.slice ? '读取中' : t.slice.rows ? '无事件' : '密度'), 7, y + 28)
    g.fillStyle = '#2a374a'
    g.fillRect(0, y, w, 1)
    if (!t.slice?.rows) {
      const vals = Array(512).fill(0)
      if (t.slice?.bins) for (const [j, n] of t.slice.bins) vals[j] = n
      else
        for (let j = 0; j < 512; j++)
          vals[j] = t.hist[Math.floor(((L - A + (j * (H - L)) / 512) * 512) / (B - A))]
      hist(g, vals, pad, y + 4, usable, rowH - 8, c)
    }
    if (key && hiddenLanes.has(key)) return
    for (const e of rows) {
      if (e.b < L || e.a > H) continue
      const x = pad + Math.max(0, (e.a - L) / (H - L)) * usable,
        end = pad + Math.min(1, (e.b - L) / (H - L)) * usable
      const width = Math.max(1.3, end - x - 0.6)
      const label = e.title || t.slice.names[e.k] || t.label
      const related = links.some((v) => v.i === i && v.id === e.id)
      const hue = [...label].reduce((z, ch) => (z * 31 + ch.charCodeAt(0)) % 360, 0)
      const shade = t.label === 'Kernel' ? 'hsl(' + hue + ' 72% 71%)' : c
      const active = selected?.id === e.id && selected.i === i
      g.fillStyle = active ? '#d1fc77' : related ? '#ffe097' : shade
      g.globalAlpha = active ? 1 : 0.68 + Math.abs((e.k || 0) % 4) * 0.09
      g.fillRect(x, y + 3, width, rowH - 6)
      g.globalAlpha = 1
      if (active || related) {
        g.strokeStyle = '#fff'
        g.strokeRect(x, y + 3, width, rowH - 6)
      }
      if (width > 27) {
        g.save()
        g.beginPath()
        g.rect(x, y + 3, width, rowH - 6)
        g.clip()
        g.fillStyle = '#0a1420'
        g.fillText(t.label === 'NVTX' ? label.split('/').pop() : label, x + 4, y + 21)
        g.restore()
      }
      hits.push({ ...e, i, x, y, width, label })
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
  $('name').textContent = '读取详情…'
  $('stats').replaceChildren()
  $('links').replaceChildren()
  render()
  try {
    const { row: r, links: chain } = await rpc('detail', { idJob: model.key, i: e.i, id: e.id })
    if (selected !== e) return
    $('name').textContent = r.title || r.text || e.label || tracks[e.i].label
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
async function locate(first, back = false) {
  try {
    const text = $('search').value
    const nv = $('kind').value === 'NVTX'
    const find = (after) => rpc('find', { idJob: model.key, text, after, back, nv })
    const last = cursor?.text === text && cursor.nv === nv ? cursor.a : null
    const edge = back ? B + 1 : A - 1
    let e = await find(first ? edge : (last ?? (back ? H + 1 : L - 1)))
    if (!e.id && !first) e = await find(edge)
    if (!e.id) {
      msg.textContent = '没有匹配的事件'
      return
    }
    cursor = { text, nv, a: e.a }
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
const under = (e) =>
  hits
    .filter(
      (v) =>
        e.offsetX >= v.x &&
        e.offsetX < v.x + v.width &&
        e.offsetY >= v.y + 4 &&
        e.offsetY < v.y + rowH - 2,
    )
    .reverse()
canvas.onpointerdown = (e) => {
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
  drag = { x: e.offsetX, cur: e.offsetX, box: boxMode || e.shiftKey, l: L, h: H }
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
  tip.hidden = !h
  if (h) {
    tip.textContent = h.label + ' · ' + fmt(h.b - h.a)
    tip.style.left = Math.max(0, Math.min(innerWidth - 360, e.clientX + 12)) + 'px'
    tip.style.top = Math.max(0, e.clientY - 58) + 'px'
  }
}
canvas.onpointerleave = () => (tip.hidden = true)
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
  } else zoom(0.1, time(e.offsetX))
}
canvas.ondblclick = (e) => {
  const v = under(e)[0]
  if (v) {
    remember()
    focus(v)
  }
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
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
      const p = await rpc('progress', j)
      if (run !== compareRun) return
      if (p.result) {
        otherKey = p.result.key
        otherPath = input
        $('baseline').value = input
        await switchTo('compare')
        break
      }
      $('note').textContent = '报告 B · ' + p.state
      await new Promise((ok) => setTimeout(ok, 900))
    }
  } catch (e) {
    $('note').textContent = e.message
  } finally {
    $('compare').disabled = false
  }
}
