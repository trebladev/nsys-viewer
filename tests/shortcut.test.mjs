import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activeReportPath, registerShortcut } from '../src/orca/shortcut.mjs'

function snapshot(file, role = '按钮') {
  const name = path.win32.basename(file)
  const dir = file.slice(0, -name.length)
  return [
    '0 window Orca',
    '\t1 sortable other.nsys-rep 关闭选项卡',
    '\t2 sortable ' + name + ' 关闭选项卡',
    '\t3 ' + role + ' ' + dir + ' ' + name,
    '\t4 文本 ' + name + ' 过大',
    '\t5 按钮 other.nsys-rep',
  ].join('\n')
}

test('use the current editor header, ignoring other tabs and file tree rows', () => {
  const file = 'C:\\数据 1\\trace l2.NSYS-REP'
  assert.equal(activeReportPath(snapshot(file)), file)
  assert.equal(activeReportPath(snapshot('D:/demo.nsys-rep', 'Button')), 'D:/demo.nsys-rep')
})

test('reject an inactive tab, inconsistent names, split panes and nonlocal files', () => {
  const one = snapshot('D:/a.nsys-rep')
  for (const tree of [one.replace('3 按钮', '3 文本'), one.replace('sortable a.', 'sortable b.'),
    one + '\n' + snapshot('C:/b.nsys-rep'), snapshot('//server/a.nsys-rep'),
    snapshot('D:/a.txt'), '1 按钮 a.nsys-rep', '']) {
    assert.throws(() => activeReportPath(tree))
  }
})

test('shortcut reuses one tab, reads on demand and never writes report paths into it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsys-test-'))
  let command, receive, tree, reads = 0
  const tabs = []
  const orca = {
    commands: { register: (id, fn) => { command = fn } },
    panels: { handle: (id, fn) => { receive = fn }, post: () => {} },
  }
  const preview = registerShortcut(orca, dir, x => x, () => { reads++; return tree }, tab => tabs.push(tab))
  t.after(() => {
    if (tabs.length) fs.unlinkSync(tabs[0])
    fs.rmdirSync(dir)
  })
  assert.equal(reads, 0)
  tree = 'unrelated text'
  await command()
  assert.equal(tabs.length, 0)
  for (const file of ['C:/a.nsys-rep', 'D:/b.nsys-rep']) {
    tree = snapshot(file)
    await command()
    const token = fs.readFileSync(tabs.at(-1), 'utf8')
    assert.match(token, /^NSYS-TIMELINE:[a-f0-9-]{36}$/)
    assert.equal(receive({ token }).file, file)
    assert.deepEqual(receive({ token: 'other' }), {})
  }
  const previousReads = reads
  await preview('D:/自动报告.nsys-rep')
  assert.equal(reads, previousReads)
  const token = fs.readFileSync(tabs[0], 'utf8')
  assert.equal(receive({ token }).file, 'D:/自动报告.nsys-rep')
  assert.equal(tabs[2], tabs[0])
  assert.equal(tabs.length, 3)
  assert.equal(tabs[0], tabs[1])
})
