import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const hint = '请在 Orca 文件树单击本地 .nsys-rep，再按 Ctrl + Alt + N。'
const bundled = path.join(path.dirname(process.execPath), 'resources', 'bin', 'orca.exe')
const cli = fs.existsSync(bundled) ? bundled : 'orca.exe'

// Orca 1.4.316 exposes the active header as a directory and basename separated
// by one space. File tree rows contain only the basename. Require a sibling tab.
export function activeReportPath(tree) {
  const siblings = []
  const matches = []
  for (const line of tree.split(/\r?\n/)) {
    const row = /^(\t*)\d+ (.+)$/.exec(line)
    if (!row) continue
    const depth = row[1].length
    siblings.length = depth + 1
    const tabs = siblings[depth] ??= []
    if (row[2].startsWith('sortable ')) tabs.push(row[2].slice(9))
    const header = /^(?:按钮|button) ([a-z]:[\\/](?:[^"<>|?*:\x00-\x1f]*[\\/])?) ?([^\\/"<>|?*:\x00-\x1f]+\.nsys-rep)$/i.exec(row[2])
    if (!header) continue
    const [, dir, name] = header
    if (tabs.some(t => t === name || t.startsWith(name + ' '))) matches.push(dir + name)
  }
  if (matches.length !== 1) throw Error(hint)
  return matches[0]
}

async function inspectOrca(args) {
  const { stdout } = await run(cli, ['computer', ...args, '--app', 'Orca', '--json'],
    { windowsHide: true, timeout: 8000 })
  return JSON.parse(stdout).result
}

async function readActiveReport() {
  const { windows } = await inspectOrca(['list-windows'])
  if (windows.length !== 1) throw Error(hint)
  const { snapshot } = await inspectOrca(['get-app-state', '--window-id', String(windows[0].id),
    '--query', '.nsys-rep', '--no-screenshot'])
  return snapshot.treeText
}

async function openEditor(file) {
  await run(cli, ['plugin', 'open', 'local.nsys-viewer', '--editor', file, '--json'],
    { windowsHide: true, timeout: 15000 })
}

// Keep the original command ID so existing user shortcut overrides still work.
export function registerShortcut(orca, root, validate, read = readActiveReport, open = openEditor) {
  const tab = path.join(root, 'Nsight Systems.nsys-timeline')
  let current
  let busy = false
  orca.panels.handle('activeReport', input =>
    current && input?.token === current.token ? { id: current.id, file: current.file } : {})
  orca.commands.register('openCopiedReport', () => preview())
  return preview
  async function preview(automaticPath) {
    if (busy) return '正在打开报告…'
    busy = true
    try {
      const file = validate(automaticPath ?? activeReportPath(await read()))
      if (!fs.existsSync(tab)) fs.writeFileSync(tab, 'NSYS-TIMELINE:' + randomUUID(), { flag: 'wx' })
      const token = fs.readFileSync(tab, 'utf8')
      if (!/^NSYS-TIMELINE:[a-f0-9-]{36}$/.test(token)) throw Error('预览标签文件异常')
      current = { token, id: randomUUID(), file }
      await open(tab)
      orca.panels.post('reportReady', {})
      return '已打开 ' + path.basename(file)
    } catch (e) {
      current = undefined
      if (e.message === hint) return hint
      if (e.path || e.code === 'ENOENT') return '找不到报告或 Orca CLI，请检查路径。'
      return '无法打开报告，请检查文件路径和 Orca CLI。'
    } finally {
      busy = false
    }
  }
}
