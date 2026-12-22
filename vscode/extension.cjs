const vscode = require('vscode')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const type = 'nsys.timeline'
let backend

exports.activate = async context => {
  const handlers = new Map()
  backend = await import('./src/main.mjs')
  const { parseSSH } = await import('./src/core/remote.mjs')
  const root = context.globalStorageUri.fsPath
  fs.mkdirSync(root, {recursive: true})
  backend.registerViewer({
    panels: {handle: (name, fn) => handlers.set(name, fn)},
    log: console.warn,
  }, root, file => file.startsWith('ssh://') ? parseSSH(file).uri : backend.report(file))

  const assets = vscode.Uri.joinPath(context.extensionUri, 'src')
  const template = fs.readFileSync(context.asAbsolutePath('src/editor.html'), 'utf8')
    .replace('</style>', () => fs.readFileSync(context.asAbsolutePath('src/theme.css'), 'utf8') + '</style>')
  const provider = {
    openCustomDocument(uri) {
      if (uri.scheme === 'vscode-remote' && vscode.env.remoteName === 'ssh-remote' &&
          /^ssh-remote\+.+$/i.test(uri.authority) && /\.nsys-rep$/i.test(uri.path)) {
        return {uri, remote:true, dispose() {}}
      }
      if (uri.scheme !== 'file') throw Error('仅支持本地文件和 Remote - SSH 中的 .nsys-rep 报告。')
      return {uri, dispose() {}}
    },
    resolveCustomEditor({uri, remote}, panel) {
      const {webview} = panel
      const id = randomUUID()
      const nonce = randomUUID()
      const source = remote ? uri.toString(true) : uri?.fsPath
      const resource = name => webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString()
      webview.options = {enableScripts: true, localResourceRoots: [assets]}
      const listener = webview.onDidReceiveMessage(async ({seq, key, input}) => {
        if (!Number.isSafeInteger(seq)) return
        let result
        try {
          if (key === 'document') {
            if (!uri) result = {content:{kind:'text', text:'welcome'}}
            else if (/\.nsys-view$/i.test(uri.path)) {
              if (fs.statSync(uri.fsPath).size > 65536) throw Error('报告入口文件过大')
              result = {fileType:'nsys-view', content:{kind:'bytes', bytes:Array.from(fs.readFileSync(uri.fsPath))}}
            } else result = {content:{kind:'localReport', path:source}}
          } else {
            if (!handlers.has(key) || ['chunk','documentSource'].includes(key) ||
                (key === 'begin' && !input?.file)) throw Error('无效的请求')
            const request = {panel:{id}}
            // Only the URI VS Code opened can be copied, never a URI from the webview.
            if (remote && key === 'begin' && input.file === source) {
              if(input.mode==='download'){
                request.copyReport = (target, progress) => copyReport(uri, target, progress)
                request.onClose = callback => panel.onDidDispose(callback)
              }else{
                let alias=uri.authority.slice('ssh-remote+'.length)
                if(/^7b[0-9a-f]+7d$/i.test(alias)){
                  try{alias=JSON.parse(Buffer.from(alias,'hex').toString('utf8')).host}catch{alias=''}
                }
                if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(alias||''))throw Error('请在 SSH 入口选择已配置的主机别名')
                input={...input,file:'ssh://'+alias+uri.path}
              }
            }
            result = await handlers.get(key)(input, request)
          }
        } catch (e) {
          result = {error:e.message}
        }
        await webview.postMessage({seq, result})
      })
      panel.onDidDispose(() => listener.dispose())
      webview.html = template
        .replace('<style>', `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'"><style>`)
        .replace('<script type="module" src="./timeline/timeline.js"></script>',
          `<script nonce="${nonce}" src="${resource('bridge.js')}"></script>
           <script nonce="${nonce}" type="module" src="${resource('timeline/timeline.js')}"></script>`)
    },
  }
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(type, provider, {webviewOptions:{retainContextWhenHidden:true}}),
    vscode.commands.registerCommand('nsys.open', () => {
      const panel = vscode.window.createWebviewPanel(type, 'Nsight Systems', vscode.ViewColumn.Active,
        {retainContextWhenHidden:true})
      provider.resolveCustomEditor({}, panel)
    }),
  )
}
exports.deactivate = () => backend?.deactivate()

async function copyReport(uri, target, progress) {
  const files = vscode.workspace.fs
  progress('Remote SSH · 检查报告')
  const before = await files.stat(uri)
  if (!(before.type & vscode.FileType.File) || !before.size) throw Error('远端报告为空或不是文件')
  progress(`Remote SSH · 正在复制到本机（${(before.size / 1048576).toFixed(1)} MiB）`)
  await files.copy(uri, vscode.Uri.file(target), {overwrite:false})
  const after = await files.stat(uri)
  const local = await fs.promises.stat(target)
  if (before.size !== local.size || before.size !== after.size || before.mtime !== after.mtime)
    throw Error('远端报告已变化或传输不完整，请重新加载')
}
