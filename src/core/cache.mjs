import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'

const hashing = new Map()
async function identity(file) {
  const s = await fs.stat(file, { bigint: true })
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.birthtimeNs].join(':')
}

export async function reportKey(root, source, remember = true) {
  const file = path.resolve(source)
  const mark = await identity(file)
  const key = file + '\0' + mark
  if (hashing.has(key)) return hashing.get(key)
  const pending = (async () => {
    const ref = path.join(root, createHash('sha256').update(file).digest('hex') + '.ref')
    if (remember) {
      try {
        const saved = JSON.parse(await fs.readFile(ref, 'utf8'))
        if (saved.mark === mark && /^[a-f0-9]{64}$/.test(saved.digest)) return saved.digest
      } catch { /* First use, expired cache, or an interrupted write. */ }
    }
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk)
    if (mark !== await identity(file)) throw Error('报告仍在写入，请稍后重试')
    const digest = hash.digest('hex')
    if (remember) {
      const tmp = ref + '.' + randomUUID()
      try {
        await fs.writeFile(tmp, JSON.stringify({ mark, digest }), { flag: 'wx' })
        await fs.rename(tmp, ref)
      } catch { await fs.unlink(tmp).catch(() => {}) }
    }
    return digest
  })()
  hashing.set(key, pending)
  try { return await pending } finally { hashing.delete(key) }
}
