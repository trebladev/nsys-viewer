import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { analysis } from '../src/analysis/analysis.mjs'

function fixture(t, delta = 0) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
 CREATE TABLE StringIds(id INTEGER PRIMARY KEY,value TEXT);
 INSERT INTO StringIds VALUES (1,'toyKernel'),(2,'launch'),(3,'layer');
 CREATE TABLE kernels(start,end,shortName,gridX,gridY,gridZ,blockX,blockY,blockZ,deviceId,streamId,correlationId,globalPid);
 INSERT INTO kernels VALUES (10,20,1,1,1,1,32,1,1,0,7,11,16777216),
 (15,35,1,2,1,1,32,1,1,0,8,12,16777216),
 (50,80+${delta},1,1,1,1,32,1,1,0,7,13,16777216);
 CREATE TABLE copies(start,end,deviceId);
 INSERT INTO copies VALUES (32,40,0);
 CREATE TABLE runtime(start,end,globalTid,nameId,correlationId);
 INSERT INTO runtime VALUES(9,10,33554435,2,11),(6,8,16777219,2,11);
 CREATE TABLE NVTX_EVENTS(start,end,textId,text,globalTid);
 INSERT INTO NVTX_EVENTS VALUES(4,9,3,NULL,16777219),(45,65,3,NULL,16777219);
 `)
  return analysis(
    async (sql) => db.prepare(sql).all(),
    [
      { label: 'Kernel', t: 'kernels', dur: 30 + delta },
      { label: 'Memcpy', t: 'copies', dur: 8 },
      { label: 'CUDA API', t: 'runtime' },
      { label: 'NVTX', t: 'NVTX_EVENTS' },
    ],
  )
}
test('range includes starts in [l,h), counts full durations and separates launch shapes', async (t) => {
  const a = fixture(t)
  const { rows } = await a.stats({ l: 10, h: 51, mode: 'grid' })
  assert.equal(rows.length, 2)
  const { calls, total, p50, p99, eid } = rows[0]
  assert.deepEqual([calls, total, p50, p99, eid], [2, 40, 10, 30, 3])
  assert.equal((await a.stats({ l: 10, h: 50, mode: 'name' })).rows[0].calls, 2)
  await assert.rejects(a.stats({ l: 10, h: 10 }))
})
test('GPU gaps merge overlapping streams and copies including clipped boundaries', async (t) => {
  const { rows } = await fixture(t).gaps({ l: 0, h: 85 })
  assert.deepEqual(
    rows.map((x) => [x.a, x.b]).sort((a, b) => a[0] - b[0]),
    [
      [0, 10],
      [40, 50],
      [80, 85],
    ],
  )
  assert.equal(rows[0].idle, 25)
})
test('NVTX jump uses the longest event rather than the earliest', async (t) => {
  const { rows } = await fixture(t).nvstats({ l: 0, h: 100 })
  assert.deepEqual([rows[0].a, rows[0].eid, rows[0].longest], [45, 2, 20])
})
test('correlation respects process identity and CPU thread', async (t) => {
  const links = await fixture(t).links(
    { correlationId: 11, globalPid: 16777216, start: 10 },
    'Kernel',
  )
  assert.deepEqual(
    links.map((x) => [x.name, x.a]),
    [
      ['launch', 6],
      ['layer', 4],
    ],
  )
})
test('comparison keeps A and B direction and call counts', async (t) => {
  const { rows } = await fixture(t).compare(fixture(t, 7), { mode: 'name' })
  assert.deepEqual([rows[0].A, rows[0].B, rows[0].nA, rows[0].nB], [60, 67, 3, 3])
})
