import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { reportKey } from '../src/core/cache.mjs'
import { prepare } from '../src/core/trace.mjs'
import { backend, closeReaders, readRows } from '../src/core/sqlite.mjs'

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsys-test-'))
  t.after(async () => {
    await closeReaders()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  return dir
}

test('report identity invalidates equal-length edits and ignores damaged cache entries', async t => {
  const root = temp(t)
  const src = path.join(root, 'sample.nsys-rep')
  fs.writeFileSync(src, 'old')
  const [one, two] = await Promise.all([reportKey(root, src), reportKey(root, src)])
  assert.equal(one, two)
  const ref = path.join(root, fs.readdirSync(root).find(x => x.endsWith('.ref')))
  fs.writeFileSync(ref, '{')
  assert.equal(await reportKey(root, src), one)
  fs.writeFileSync(src, 'new')
  fs.utimesSync(src, new Date(), new Date(Date.now() + 10000))
  assert.notEqual(await reportKey(root, src), one)
})

async function fixture(t) {
  const db = path.join(temp(t), 'data.sqlite')
  const conn = new DatabaseSync(db)
  conn.exec(`CREATE TABLE TRACES(start INTEGER,end INTEGER);
    CREATE INDEX times ON TRACES(start,end);
    WITH RECURSIVE x(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM x WHERE i<30000)
    INSERT INTO TRACES SELECT i,i+2 FROM x;`)
  conn.close()
  const viewer = await prepare('no-cli', db, () => {}, [{
    label: 'Memcpy', t: 'TRACES', a: 0, b: 30002, dur: 2, n: 30001,
    lane: '1', name: '1', hist: Array(512).fill(0),
  }])
  return {viewer, db}
}

test('density levels count bin boundaries, overlap and sparse events', async t => {
  const { viewer } = await fixture(t)
  await viewer.warm()
  const view = h => viewer.range({ i: 0, l: 100, h })
  assert.deepEqual(await view(30000), {overview:true})
  for (const [h, level] of [[8000,128],[3000,256],[855,512]]) {
    const data = await view(h)
    assert.equal(data.count || 512, level)
    const counts = Array(level).fill(0)
    for (let i = level === 512 ? 98 : 100; i <= h; i++) {
      counts[Math.max(0, Math.min(level - 1, Math.floor((i - 100) * level / (h - 100))))]++
    }
    assert.deepEqual(data.bins, counts.map((n,i) => [i,n]).filter(([,n]) => n))
  }
  assert.equal((await view(101)).rows.length, 4)
  assert.equal(backend(), 'thread')
})

test('prefetch populates LRU, cancellation rejects stale work and eviction is bounded', async t => {
  const { viewer } = await fixture(t)
  const args = { i:0, l:20, h:30 }
  const hit = await viewer.range({...args,prefetch:true})
  assert.strictEqual(await viewer.range(args),hit)
  const controller = new AbortController()
  const result = viewer.range({...args,h:1020,signal:controller.signal})
  controller.abort()
  await assert.rejects(result)
  for(let i=0;i<65;i++) await viewer.range({...args,h:40+i})
  assert.notStrictEqual(await viewer.range(args),hit)
})

test('reader is read-only and retains precision for wide IDs', async t => {
  const { db } = await fixture(t)
  const run = sql => readRows(db, sql, () => assert.fail('unexpected CLI fallback'))
  assert.equal((await run('select 9223372036854775807 id'))[0].id,'9223372036854775807')
  await assert.rejects(run('delete from TRACES'))
})

test('distinguish generic kernel from kernel_mha and resolve its full CUDA symbol', async t => {
  const db = path.join(temp(t), 'symbols.sqlite')
  const conn = new DatabaseSync(db)
  conn.exec(`
    create table TRACES(start,end,shortName,demangledName,deviceId,streamId);
    create table StringIds(id integer primary key, value);
    insert into StringIds values (1,'kernel_mha'),(2,'kernel'),
      (3,'void internal::gemvx::kernel<__nv_bfloat16>'),(4,'void kernel_mha()');
    insert into TRACES values (10,12,1,4,0,7),(20,35,2,3,0,16);
  `)
  conn.close()
  const viewer = await prepare('no-cli', db, () => {}, [
    { label:'Kernel', t:'TRACES', a:10, b:35, n:2, name:'shortName', lane:'streamId', dur:15, hist:[] },
  ])
  const hit = await viewer.find({ text:'kernel', exact:'kernel', after:0 })
  assert.equal(hit.id, 2)
  assert.equal((await viewer.find({ text:'gemvx', after:0 })).id, 2)
  const {event} = await viewer.kernelAt({ time:22, radius:1 })
  assert.equal(event.stream, 16)
  const near = await viewer.kernelAt({time:13,radius:1})
  assert.equal(near.event.id, 1)
  assert.deepEqual(near.neighbors.map(v => v.stream), [7])
  assert.equal(near.event.symbol, 4)
  assert.deepEqual(await viewer.kernelAt({ time:16, radius:1 }), {})
  const {row} = await viewer.detail(hit)
  assert.equal(row.shortLabel, 'kernel')
  assert.match(row.title, /gemvx::kernel/)
  assert.equal(row.title, event.signature)
  assert.equal((await viewer.kernelNames()).rows[0].signature, row.title)
})

test('kernel highlight groups exact symbols across streams, respecting bounds and missing symbols', async t => {
  const db = path.join(temp(t), 'density.sqlite')
  const conn = new DatabaseSync(db)
  conn.exec(`
    create table TRACES(start,end,shortName,demangledName,deviceId,streamId);
    insert into TRACES values (10,12,1,4,0,7),(20,35,1,3,0,16),(30,34,1,4,1,8),
      (33,34,1,null,0,7),(36,37,2,null,0,7);
  `)
  conn.close()
  const viewer = await prepare('no-cli', db, () => {}, [
    { label:'Kernel', t:'TRACES', a:10, b:37, n:5, name:'shortName', lane:'streamId', dur:15, hist:[] },
  ])
  const bins = async args => (await viewer.kernelDensity({l:10,h:30,...args})).bins
  assert.deepEqual(await bins({symbol:4}), [[0,1]])
  assert.deepEqual(await bins({symbol:4,l:11}), [])
  assert.deepEqual(await viewer.kernelDensity({symbol:4,l:10,h:31}), {
    bins:[[0,1],[487,1]], calls:2, total:6, all:21,
  })
  assert.deepEqual(await viewer.kernelDensity({symbol:4,l:11,h:30}), {
    bins:[], calls:0, total:0, all:15,
  })
  assert.deepEqual(await viewer.kernelDensity({symbol:4,l:40,h:50}), {
    bins:[], calls:0, total:0, all:0,
  })
  assert.deepEqual(await bins({symbol:3}), [[256,1]])
  assert.deepEqual(await bins({short:1,l:30,h:36}), [[256,1]])
  await assert.rejects(bins({symbol:'bad'}))
})

test('streamed GPU sweep agrees with SQL across streams, multiple devices and bin boundaries', async t => {
  const { profiler } = await import('../src/analysis/profiler.mjs')
  const db = path.join(temp(t), 'sweep.sqlite')
  const conn = new DatabaseSync(db)
  conn.exec(`
    create table jobs(start,end,deviceId);
    create table copies(start,end,deviceId);
    insert into jobs values (0,21,0),(20,50,0),(31,100,0),(99,300,1),(31,32,0),(32,33,0);
    insert into copies values (0,32,0),(8,17,1),(50,60,0),(65,66,0),(128,250,1);
  `)
  const tracks = [{label:'Kernel',t:'jobs',dur:201},{label:'Memcpy',t:'copies',dur:122}]
  const sql = profiler(async q=>conn.prepare(q).all(),tracks)
  const worker = profiler((q,spec)=>readRows(db,q,()=>{throw Error('no worker')},{spec}),tracks)
  try {
    for (const [l,h] of [[0,355],[12,77],[31,32],[52,268]]) {
      const args = {view:'activity',l,h}
      const sort = result => result.rows.sort((a,b)=>a.gpu-b.gpu)
      assert.deepEqual(sort(await worker.inspect(args)),sort(await sql.inspect(args)))
    }
  } finally { conn.close() }
})
