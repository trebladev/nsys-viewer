import {matchHost} from '../core/remote.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const hint = '请在 Orca 文件树单击 .nsys-rep，再按 Ctrl + Alt + N。'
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
    const remote = /^(?:按钮|button) (\/(?!\/)(?:[^\x00-\x1f]*\/)?) ?([^/\x00-\x1f]+\.nsys-rep)$/i.exec(row[2])
    if (remote && tabs.some(t=>t===remote[2] || t.startsWith(remote[2]+' '))) matches.push(remote[1]+remote[2])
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

export async function readActiveReport() {
  const { windows } = await inspectOrca(['list-windows'])
  if (windows.length !== 1) throw Error(hint)
  const { snapshot } = await inspectOrca(['get-app-state', '--window-id', String(windows[0].id),
    '--query', '.nsys-rep', '--no-screenshot'])
  return snapshot.treeText
}

export async function resolveRemoteFile(file, query) {
  const call=async args=>{
    const {stdout}=await run(cli,[...args,'--json'],{windowsHide:true,timeout:10000,maxBuffer:4194304})
    return JSON.parse(stdout).result
  }
  const request = query ?? call
  const [focused, list] = await Promise.all([
    request(['worktree','show','--worktree','active']),
    request(['host','list']),
  ])
  let work = focused.worktree
  // A paired Orca runtime has its own worktrees. The desktop CLI still
  // reports the last local workspace as active, even with a remote tab focused.
  if (work?.hostId === 'local') {
    const connected = list.hosts.filter(h => h.kind === 'ssh' && h.connected)
    const host = connected[0]
    if (connected.length !== 1 || !/^[a-z0-9][a-z0-9._-]*$/i.test(host.name) ||
        list.hosts.filter(h => h.kind === 'environment' && h.name === host.name).length !== 1)
      throw Error('无法唯一确定远程环境')
    const {worktrees} = await request(['worktree','list','--environment',host.name])
    const root = worktrees.find(w => w.hostId === 'local' && w.path?.startsWith('/') &&
      file.startsWith(w.path.replace(/\/+$/, '') + '/'))
    if (!root) throw Error('报告不在远程工作区内')
    work = {hostId: host.id, path: root.path}
  }
  return 'ssh://' + matchHost(work, list.hosts, file) + file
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
    current && input?.token === current.token ? { id: current.id, file: current.file, choose:current.choose } : {})
  orca.commands.register('openCopiedReport', () => preview())
  return preview
  async function preview(automaticPath) {
    if (busy) return '正在打开报告…'
    busy = true
    try {
      const candidate=automaticPath ?? activeReportPath(await read())
      let file,choose=false
      if(candidate.startsWith('/') && !candidate.startsWith('//')){
        try { file=validate(await resolveRemoteFile(candidate)) }
        catch { file=candidate;choose=true }
      } else file=validate(candidate)
      if (!fs.existsSync(tab)) fs.writeFileSync(tab, 'NSYS-TIMELINE:' + randomUUID(), { flag: 'wx' })
      const token = fs.readFileSync(tab, 'utf8')
      if (!/^NSYS-TIMELINE:[a-f0-9-]{36}$/.test(token)) throw Error('预览标签文件异常')
      current = { token, id: randomUUID(), file, choose }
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
