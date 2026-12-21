import fs from 'node:fs'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import {createVSIX} from '@vscode/vsce'
import yazl from 'yazl'

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const {id, version} = json('orca-plugin.json')
const out = path.resolve('dist')
fs.mkdirSync(out, {recursive:true})
const base = path.join(out, id + '-' + version)
const stage = fs.mkdtempSync(path.join(out, '.build-'))
const shared = [
  'analysis.mjs', 'auto.mjs', 'cache.mjs', 'main.mjs', 'profiler.mjs',
  'remote.mjs', 'shortcut.mjs', 'sqlite.mjs', 'trace.mjs', 'watcher.mjs',
  'editor.html', 'timeline.js', 'trace.png',
].map(name => 'src/' + name)

try {
  fs.mkdirSync(path.join(stage, 'src'))
  for (const file of shared) fs.copyFileSync(file, path.join(stage, file))
  fs.copyFileSync('vscode/extension.cjs', path.join(stage, 'extension.cjs'))
  fs.copyFileSync('vscode/bridge.js', path.join(stage, 'src/bridge.js'))
  fs.copyFileSync('vscode/theme.css', path.join(stage, 'src/theme.css'))
  fs.copyFileSync('vscode/README.md', path.join(stage, 'README.md'))
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({...json('vscode/package.json'), version}, null, 2))
  const cwd = process.cwd()
  try {
    process.chdir(stage)
    await createVSIX({packagePath:base+'.vsix', target:'win32-x64', dependencies:false, skipLicense:true})
  } finally {
    process.chdir(cwd)
  }

  const zip = new yazl.ZipFile()
  for (const file of ['orca-plugin.json', 'README.md', ...shared, 'src/view.html', 'src/view.js'])
    zip.addFile(file, file)
  const done = pipeline(zip.outputStream, fs.createWriteStream(base+'-orca.zip'))
  zip.end()
  await done
  console.log(base+'.vsix', base+'-orca.zip')
} finally {
  fs.rmSync(stage, {recursive:true, force:true})
}
