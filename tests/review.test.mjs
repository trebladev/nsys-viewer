import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { profiler } from '../src/analysis/profiler.mjs'
import { analysis } from '../src/analysis/analysis.mjs'
import { diagnostics } from '../src/analysis/diagnostics.mjs'
import { explain } from '../src/analysis/insights.mjs'

function fixture(t) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    create table k(start,end,deviceId,contextId,streamId,shortName,demangledName);
    insert into k values (10,20,0,1,7,1,2),(30,40,0,2,7,1,3),(70,80,1,1,7,1,null);
    create table StringIds(id integer primary key,value);
    insert into StringIds values(1,'norm'),(2,'norm<128>'),(3,'norm<256>');
  `)
  const tracks=[{label:'Kernel',t:'k',a:10,b:80,dur:10}]
  const query=async sql=>db.prepare(sql).all()
  return {db,query,info:{a:10,b:80},...profiler(query,tracks),...analysis(query,tracks)}
}
test('partial GPU inactivity retains zero coverage and a full-length gap',async t=>{
  const v=fixture(t)
  const {rows}=await v.inspect({view:'activity',l:0,h:50})
  assert.deepEqual(rows.map(d=>[d.gpu,d.busy,d.gap]),[[0,20,10],[1,0,50]])
  assert.equal(rows[1].bins.length,rows[0].bins.length)
  assert.ok(rows[1].bins.every(([a,b])=>a===0&&b===0))
})
test('signature aggregation splits variants and falls back for NULL symbols',async t=>{
  const v=fixture(t)
  const opts={l:0,h:90,mode:'signature'}
  assert.equal((await v.stats({...opts,mode:'name'})).rows[0].calls,3)
  const expected=['norm','norm<128>','norm<256>']
  for(const result of [await v.stats(opts),await v.duo(v,opts),await v.compare(v,opts)])
    assert.deepEqual(result.rows.map(r=>r.name).sort(),expected)
})
test('diagnostics handle missing tables, repetition and truncated message lists',async t=>{
  const {db,query}=fixture(t)
  assert.equal(await diagnostics(query,[]),null)
  db.exec(`create table DIAGNOSTIC_EVENT(severity,text);
    insert into DIAGNOSTIC_EVENT values(1,'ok'),(2,'warning'),(2,'warning');
    with recursive i(n) as (select 1 union all select n+1 from i where n<52)
      insert into DIAGNOSTIC_EVENT select 3,n from i`)
  const r=await diagnostics(query,['DIAGNOSTIC_EVENT'])
  assert.deepEqual([r.errors,r.warnings,r.rows.length],[52,2,50])
})
test('density separates contexts and GPUs, includes overlapping starts, excludes right edge',async t=>{
  const v=fixture(t)
  const r=await v.inspect({view:'streams',l:15,h:70})
  assert.deepEqual(r.rows.map(x=>x.lane),['GPU 0 / C1 / S7','GPU 0 / C2 / S7'])
  assert.deepEqual(r.rows[0].bins,[[0,1]])
  assert.equal((await v.inspect({view:'streams',l:0,h:90})).total,3)
})
test('automatic findings include evidence and an event locator',async t=>{
  const v=fixture(t)
  const {rows}=await v.inspect({view:'overview',l:0,h:50})
  // Orca rejects nested undefined fields even when JSON.stringify would omit them.
  assert.deepEqual(rows,JSON.parse(JSON.stringify(rows)))
  assert.ok(rows.some(r=>r.event===null))
  assert.equal(rows[0].name,'耗时最高 · norm')
  assert.ok([1,2].includes(rows[0].event.id))
  assert.ok(rows.some(r=>r.view==='activity'))
  assert.ok(rows.some(r=>r.view==='gaps'&&r.name.includes('GPU 1')))
})
test('normalized changes reconcile by volume and per-call duration',async t=>{
  const a={n:5,total:100},b={n:20,total:500}
  assert.deepEqual(explain(a,b,1,2),{delta:150,volume:100,rate:50})
  assert.deepEqual(explain(null,b,1,2),{delta:250,volume:250,rate:0})
  assert.deepEqual(explain(a,null,1,2),{delta:-100,volume:-100,rate:0})
  const left=fixture(t),right=fixture(t)
  right.db.exec('update k set end=end-2')
  const r=await left.duo(right,{full:true,state:'faster'})
  assert.equal(r.summary.faster,1)
  assert.equal(r.rows[0].rate,-6)
  assert.equal(r.summary.b-r.summary.a,r.rows[0].delta)
})
