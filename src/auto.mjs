import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { watcherSource } from './watcher.mjs'

async function build(dir) {
  const fx = path.join(process.env.SystemRoot || 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const source = path.join(dir, 'NsysPreview.cs')
  const exe = path.join(dir, 'NsysPreview.exe')
  fs.writeFileSync(source, '\ufeff' + watcherSource)
  const refs = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase']
  await promisify(execFile)(path.join(fx, 'csc.exe'), [
    '/nologo', '/target:exe', '/out:' + exe,
    ...refs.map(name => '/reference:' + path.join(fx, 'WPF', name + '.dll')), source,
  ], { windowsHide: true, timeout: 15000 })
  return exe
}

export function startAutoPreview(orca, root, preview) {
  const setting = path.join(root, 'auto-preview.json')
  let enabled = true
  if (fs.existsSync(setting)) {
    try { enabled = JSON.parse(fs.readFileSync(setting, 'utf8')) === true }
    catch { enabled = false }
  }
  let child, generation = 0
  function status(text, tooltip) {
    orca.host.call('statusBar.update', { id: 'auto-preview', text, tooltip })
      .catch(() => orca.log('无法刷新自动预览状态'))
  }
  function stop() {
    generation++
    child?.kill()
    child = null
  }
  function failed() {
    enabled = false
    status('NSYS · 手动', '自动预览不可用，点击重试。可使用 Ctrl + Alt + N')
    orca.log('自动预览辅助程序未启动或已停止')
  }
  async function start() {
    stop()
    if (!enabled) return status('NSYS · 关', '点击启用大报告自动预览')
    const id = generation
    let dir
    const clean = () => {
      if (dir) fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }, () => {})
    }
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-nsys-ui-'))
      const exe = await build(dir)
      if (id !== generation) return clean()
      child = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
      child.on('error', () => { if (generation === id) failed() })
      child.once('close', () => {
        clean()
        if (generation === id) failed()
      })
      createInterface({ input: child.stdout }).on('line', line => {
        if (generation !== id || !enabled) return
        if (line === 'ready') return status('NSYS · 自动', '检测到大报告时打开时间线，点击暂停')
        if (/^\/(?!\/).+\.nsys-rep$/i.test(line)) { void preview(line);return }
        if (/^[a-z]:[\\/].+\.nsys-rep$/i.test(line)) {
          try {
            if (fs.statSync(line).size > 64 * 1024 * 1024) void preview(line)
          } catch { orca.log('当前报告不可读') }
        }
      })
    } catch {
      clean()
      if (generation === id) failed()
    }
  }
  orca.commands.register('togglePreview', () => {
    enabled = !enabled
    fs.writeFileSync(setting, JSON.stringify(enabled))
    void start()
    return enabled ? '正在启动自动预览' : '自动预览已暂停'
  })
  void start()
  return stop
}
