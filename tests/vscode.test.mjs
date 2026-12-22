import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

test('VS Code bridge correlates concurrent queries and opens reports by path', async () => {
  const sent = []
  let receive
  const window = {addEventListener(name, fn) {
    assert.equal(name, 'message')
    receive = fn
  }}
  vm.runInNewContext(fs.readFileSync(new URL('../vscode/bridge.js', import.meta.url), 'utf8'), {
    window, setTimeout, clearTimeout,
    acquireVsCodeApi: () => ({postMessage: msg => sent.push(msg)}),
  })
  const reply = (i, result) => receive({data:{seq:sent[i].seq, result}})
  const doc = {content:{kind:'localReport', path:'C:/测试 trace.nsys-rep'}}
  const opened = window.orca.document.onDidChange(value => assert.equal(value, doc))
  const query = window.orca.plugin.request('stats', {idJob:'x'})
  assert.deepEqual(sent.map(m => m.key), ['document', 'stats'])
  reply(1, 42)
  reply(0, doc)
  assert.equal(await query, 42)
  await opened
})

import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import os from 'node:os'
import path from 'node:path'

test('Remote SSH custom editor binds the exact document and rejects incomplete or changed copies', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-test-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const uri = {
    scheme:'vscode-remote', authority:'ssh-remote+7b22686f7374223a22677075227d',
    path:'/home/user/训练 #1.nsys-rep',
    toString() { return this.scheme + '://' + this.authority + this.path },
  }
  let provider, receive, response, target, mtime = 1, size = 4
  const close = []
  const vscode = {
    env:{remoteName:'ssh-remote'}, FileType:{File:1},
    Uri:{file:p => p, joinPath:path.join},
    commands:{registerCommand() {}},
    window:{registerCustomEditorProvider(_, p) { provider = p }},
    workspace:{fs:{
      async stat(file) {
        assert.equal(file, uri)
        return {type:1, size:4, mtime}
      },
      async copy(file, dest, options) {
        assert.equal(file, uri)
        assert.equal(options.overwrite, false)
        target = dest
        fs.writeFileSync(dest, Buffer.alloc(size))
        if (size === 4) mtime++
      },
    }},
  }
  const filename = fileURLToPath(new URL('../vscode/extension.cjs', import.meta.url))
  const require = createRequire(filename)
  const extension = {}
  // Load from the source tree with the same relative paths as the staged VSIX.
  const staged = path.join(root, 'extension.cjs')
  fs.copyFileSync(filename, staged)
  fs.cpSync(new URL('../src/', import.meta.url), path.join(root,'src'), {recursive:true})
  fs.copyFileSync(new URL('../vscode/theme.css', import.meta.url), path.join(root,'src/theme.css'))
  const run = vm.compileFunction(fs.readFileSync(staged,'utf8'), ['exports','require'], {
    filename:staged, importModuleDynamically:vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  })
  run(extension, key => key === 'vscode' ? vscode : require(key))
  await extension.activate({globalStorageUri:{fsPath:root}, extensionUri:root,
    asAbsolutePath:p => path.join(root,p), subscriptions:[]})
  t.after(() => extension.deactivate())
  assert.throws(() => provider.openCustomDocument({...uri, authority:'wsl+ubuntu'}))
  assert.throws(() => provider.openCustomDocument({...uri, path:'/file.txt'}))
  const document = provider.openCustomDocument(uri)
  provider.resolveCustomEditor(document, {
    onDidDispose(fn) { close.push(fn) },
    webview:{
      asWebviewUri:p => p,
      onDidReceiveMessage(fn) { receive = fn; return {dispose(){}} },
      postMessage(msg) { response = msg.result },
    },
  })
  async function rpc(key, input) {
    await receive({seq:1, key, input})
    return response
  }
  const file = (await rpc('document')).content.path
  assert.equal(file, uri.toString())
  assert.ok((await rpc('begin', {file:file+'x'})).error)
  // An unconfigured alias can fail at begin. Neither case may invoke workspace.fs.copy.
  await rpc('begin',{file})
  assert.equal(target,undefined)
  for (size of [4, 2]) {
    const job = await rpc('begin', {file,mode:'download'})
    assert.ok(job.id)
    await rpc('analyze', job)
    const result = await rpc('progress', {...job, wait:true})
    assert.match(result.error, /远端报告已变化或传输不完整/)
    assert.equal(fs.existsSync(target), false)
  }
  close.forEach(fn => fn())
})
