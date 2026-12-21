const $ = (id) => document.getElementById(id)
const file = $('file'),
  out = $('out'),
  status = $('status')
const api = window.orca
let job,
  version = 0
async function call(method, input) {
  const res = await api.plugin.request(method, input)
  if (res.error) throw Error(res.error)
  return res
}
function reset() {
  job = null
  version++
  out.replaceChildren()
  status.textContent = '准备就绪'
}
file.oninput = reset
file.onfocus = () => file.select()
file.onkeydown = (e) => {
  if (e.key === 'Enter') $('go').click()
}
file.onpaste = (e) => {
  const path = e.clipboardData?.getData('text/plain')?.trim()
  if (path) {
    e.preventDefault()
    file.value = path
    reset()
  } else if (e.clipboardData?.files.length)
    status.textContent = '请点击选择文件，或复制文件的完整路径。'
}
$('pick').onclick = async () => {
  $('pick').disabled = true
  try {
    const p = await api.plugin.request('pick', {}, { timeoutMs: 120000 })
    if (p.error) throw Error(p.error)
    if (p.file) {
      file.value = p.file
      reset()
    }
  } catch (e) {
    status.textContent = e.message
  } finally {
    $('pick').disabled = false
  }
}
if ($('save'))
  $('save').onclick = async () => {
    const path = file.value.trim().replace(/^"(.*)"$/, '$1')
    if (!/\.nsys-rep$/i.test(path)) {
      status.textContent = '请输入报告路径'
      return
    }
    try {
      const res = await api.files.saveAs({
        suggestedName: path
          .split(/[\\/]/)
          .pop()
          .replace(/\.nsys-rep$/i, '.nsys-view'),
        data: new TextEncoder().encode('NSYSVIEW\0' + JSON.stringify({ report: path })).buffer,
      })
      if (res.status === 'saved')
        status.textContent = '在 Orca 中打开已保存的 .nsys-view 文件即可查看时间线'
    } catch (e) {
      status.textContent = e.message
    }
  }
function add(parent, tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  parent.append(el)
  return el
}
const ms = (n) => (n / 1e6).toFixed(2) + ' ms'
function draw(r) {
  out.replaceChildren()
  if (r.empty) {
    status.textContent = '未发现 CUDA Kernel 记录，可在 NVIDIA 中查看其他轨道。'
    return
  }
  status.textContent = 'CUDA Kernel · ' + r.n.toLocaleString() + ' 次调用'
  const info = add(out, 'section', '')
  add(info, 'strong', ms(r.b - r.a) + ' 跨度')
  add(info, 'small', '累计耗时 ' + ms(r.total) + ' · 并行调用分别计时')
  const bars = add(info, 'div', '')
  bars.id = 'bars'
  const note = add(info, 'small', '按启动时间分段 · 悬停查看调用数与累计耗时')
  const peak = Math.max(...r.bins.map((b) => b.ns), 1)
  for (let i = 0; i < 96; i++) {
    const b = r.bins.find((b) => b.i === i) || { n: 0, ns: 0 }
    const bar = add(bars, 'i', '')
    bar.style.height = Math.max(1, (100 * b.ns) / peak) + '%'
    bar.onmouseenter = () =>
      (note.textContent = '+' + ms((i * (r.b - r.a)) / 96) + ' · ' + b.n + ' 次 · ' + ms(b.ns))
  }
  const list = add(out, 'section', '')
  add(list, 'strong', '按累计耗时排名')
  for (const row of r.top) {
    add(list, 'b', row.name).title = row.name
    const pct = (row.ns / Math.max(1, r.total)) * 100
    const meter = add(list, 'meter', '')
    meter.max = 100
    meter.value = pct
    add(
      list,
      'small',
      pct.toFixed(2) + '% · ' + ms(row.ns) + ' · ' + row.calls.toLocaleString() + ' 次',
    )
  }
}
async function open(native) {
  const gen = version
  $('go').disabled = $('ui').disabled = file.disabled = true
  try {
    if (!job) {
      if (!file.value.trim()) throw Error('请先输入报告路径')
      const j = await call('begin', { file: file.value })
      job = j
    }
    if (native) {
      await call('native', job)
      status.textContent = '已请求启动 Nsight Systems'
      return
    }
    await call('analyze', job)
    while (gen === version) {
      const p = await call('progress', job)
      if (gen !== version) return
      if (p.result) {
        draw(p.result)
        break
      }
      status.textContent = p.state + '…'
      await new Promise((ok) => setTimeout(ok, 1200))
    }
  } catch (e) {
    job = null
    status.textContent = e.message
  } finally {
    $('go').disabled = $('ui').disabled = file.disabled = false
  }
}
$('go').onclick = () => open(false)
$('ui').onclick = () => open(true)
