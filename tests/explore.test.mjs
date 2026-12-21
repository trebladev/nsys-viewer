import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {profiler} from '../src/analysis/profiler.mjs'

function sample(t,withAPI=true){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    create table StringIds(id integer primary key,value);
    insert into StringIds values(1,'cudaGraphLaunch_v10000'),(2,'cudaLaunchKernel'),(3,'foo'),(4,'foo<int>'),(5,'foo<float>');
    create table r(start,end,globalTid,correlationId,nameId);
    insert into r values (2,8,16777217,1,1),(32,36,16777217,2,1),(61,65,16777217,3,1),
      (9,11,33554433,1,1),(10,14,16777217,8,2);
    create table k(start,end,globalPid,correlationId,deviceId,streamId,graphId,shortName,demangledName);
    insert into k values(10,17,16777216,1,0,7,1,3,4),(15,20,16777216,1,0,8,1,3,5),
      (12,16,16777216,8,0,9,null,3,4),(40,45,16777216,2,0,7,1,3,4),(47,50,16777216,2,0,8,1,3,5),
      (70,85,16777216,3,0,7,1,3,4),(87,90,16777216,3,0,8,1,3,5);
  `)
  const tracks=[{label:'Kernel',t:'k',dur:15}]
  if(withAPI)tracks.push({label:'CUDA API',t:'r',dur:6})
  const p=profiler(async sql=>db.prepare(sql).all(),tracks)
  return {db,read:(view,input={})=>p.inspect({view,l:0,h:100,...input})}
}

test('replay identity, overlapping streams, robust slow flag and previous matching replay',async t=>{
  const {read}=sample(t)
  const {rows}=await read('replays')
  assert.deepEqual(rows.map(v=>[v.n,v.span,v.gap,v.work,v.slow]),[[2,10,0,12,false],[2,10,2,8,false],[2,20,2,18,true]])
  assert.equal(rows[2].prevNumber,2)
  assert.equal(rows[2].previous,20)
  assert.equal(rows[2].median,10)
  assert.equal(rows[2].typical,1)
})
test('ordinary launch table excludes graph work and preserves negative delay',async t=>{
  const {read}=sample(t)
  const {rows}=await read('launch')
  assert.deepEqual(rows.map(v=>[v.n,v.offsetNs,v.queue,v.early]),[[1,-2,0,1]])
})
test('gap segments clip to selection and retain overlap when API returns late',async t=>{
  const {read}=sample(t)
  const gap=(l,h)=>read('gap',{l,h,device:0})
  const v=await gap(0,10)
  assert.deepEqual(v.parts,[2,6,2])
  assert.equal(v.api.id,1)
  assert.deepEqual((await gap(4,10)).parts,[0,4,2])
  const early=await gap(8,12)
  assert.deepEqual(early.parts,[2,2,0])
  assert.equal(early.offset,-2)
  assert.equal((await gap(0,9)).parts,undefined)
})
test('multiple simultaneous successors or missing runtime do not imply a unique launch',async t=>{
  const {db,read}=sample(t)
  db.exec('insert into k select * from k where start=10')
  const v=await read('gap',{h:10,device:0})
  assert.equal(v.ambiguous,true)
  assert.equal(v.api,undefined)
  const bare=sample(t,false)
  assert.equal((await bare.read('gap',{h:10,device:0})).parts,undefined)
  assert.ok((await bare.read('replays')).missing)
})
test('iteration diff excludes concurrent unrelated kernels and retains longest call locators',async t=>{
  const {read}=sample(t)
  const args={left:{number:1},right:{number:3},mode:'signature'}
  const diff=await read('iteration',args)
  assert.equal(diff.delta,6)
  assert.deepEqual(diff.rows.map(v=>[v.name,v.delta]),[['foo<int>',8],['foo<float>',-2]])
  assert.deepEqual([diff.rows[0].a.id,diff.rows[0].b.id],[1,6])
  assert.equal((await read('iteration',{...args,mode:'name'})).count,1)
  await assert.rejects(read('iteration',{...args,left:{number:4}}),/Replay/)
})
test('manual comparison works without CUDA API and uses half-open windows',async t=>{
  const {read}=sample(t,false)
  const diff=await read('iteration',{left:{a:10,b:15},right:{a:40,b:50}})
  assert.equal(diff.delta,-3)
  assert.equal(diff.rows[0].a.n,2)
  await assert.rejects(read('iteration',{left:{a:1,b:1},right:{a:3,b:4}}),/区间/)
})
