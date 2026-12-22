import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { profiler } from '../src/analysis/profiler.mjs'

function sample(t,shift=0) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    create table StringIds(id integer primary key,value);
    insert into StringIds values (1,'gemm'),(2,'cudaLaunchKernel'),(3,'cudaEventSynchronize'),(4,'layer');
    create table k(start,end,deviceId,streamId,shortName,globalPid,correlationId,graphId,graphNodeId);
    insert into k values(10,20,0,1,1,16777216,19,1,2),(15,35,0,2,1,16777216,20,1,3);
    create table m(start,end,deviceId,copyKind,bytes,globalPid,correlationId);
    insert into m values(30,40,0,2,100,16777216,21);
    create table r(start,end,globalTid,nameId,correlationId);
    insert into r values(5,8,16777217,2,19),(9,13,33554435,2,19),(12,17,16777217,2,20),
      (25,27,16777217,2,21),(40,46,16777217,3,22);
    create table nv(start,end,globalTid,textId,text);
    insert into nv values(4,18,16777217,4,null),(4,28,16777217,null,'model');
    create table sy(start,end,deviceId,streamId,syncType,eventId);
    insert into sy values(42,46,0,2,1,13);
    create table CUPTI_ACTIVITY_KIND_CUDA_EVENT(globalPid,deviceId,contextId,eventId,eventSyncId,correlationId,streamId);
    insert into CUPTI_ACTIVITY_KIND_CUDA_EVENT values(16777216,0,1,13,5,19,1);
    create table GPU_METRICS(timestamp,typeId,metricId,value);
    create table TARGET_INFO_GPU_METRICS(typeId,metricId,metricName);
    insert into TARGET_INFO_GPU_METRICS values(2,8,'SMs Active'),(3,8,'Other');
    insert into GPU_METRICS values(10,2,8,55),(25,2,8,67);
    create table SCHED_EVENTS(start,globalTid,isSchedIn,cpu);
    insert into SCHED_EVENTS values(0,16777217,1,2),(15,16777217,0,2),(25,16777217,1,3),(60,16777217,0,3);
  `)
  const tracks=['Kernel','Memcpy','CUDA API','NVTX','Sync'].map((label,i)=>({label,t:['k','m','r','nv','sy'][i],dur:50,a:shift,b:shift+50}))
  if(shift)for(const v of tracks)db.exec('update '+v.t+' set start=start+'+shift+',end=end+'+shift)
  return {db,info:{a:shift,b:50+shift},...profiler(async sql=>db.prepare(sql).all(),tracks)}
}
test('merge concurrent streams with clipped boundaries and exact overlap',async t=>{
  const v=sample(t)
  const [r]=(await v.inspect({view:'activity',l:0,h:55})).rows
  assert.deepEqual([r.busy,r.work,r.overlap,r.copy,r.peak,r.gap,r.tiny],[30,30,5,10,2,15,2])
  const idle=await v.inspect({view:'activity',l:51,h:60})
  assert.equal(idle.rows[0].gap,9)
  const [clipped]=(await v.inspect({view:'activity',l:17,h:32})).rows
  assert.deepEqual([clipped.busy,clipped.work,clipped.tiny,clipped.overlap],[15,18,0,2])
})
test('launch pairing, overlapping API, memory, sync wait and Event link',async t=>{
  const v=sample(t)
  const rows=async view=>(await v.inspect({view,l:0,h:50})).rows
  const [k]=await rows('launch')
  assert.deepEqual([k.api,k.queue,k.exec,k.elapsed,k.peak,k.id],[4,1,15,19,2,1])
  assert.equal((await rows('memory'))[0].bytes,100)
  const wait=await v.inspect({view:'sync',l:0,h:50})
  assert.equal(wait.rows[0].total,6)
  assert.equal(wait.events[0].gap,2)
  assert.equal((await v.eventSource({globalPid:16777216,deviceId:0,contextId:1,eventId:13,eventSyncId:5,end:46}))[0].a,5)
})
test('project nested NVTX scopes using same-thread launches including memory',async t=>{
  const v=sample(t)
  const {rows}=await v.inspect({view:'projection',l:0,h:50})
  assert.deepEqual(rows.map(r=>[r.name,r.calls,r.span,r.total]),[['model',3,30,40],['layer',2,25,30]])
})
test('metrics are device scoped, CPU slices clipped and graph nodes kept separate',async t=>{
  const v=sample(t)
  const read=view=>v.inspect({l:5,h:40,view})
  assert.deepEqual((await read('hardware')).rows.map(r=>r.value),[55,67])
  assert.deepEqual((await read('cpu')).rows.map(r=>r.total),[15,10])
  assert.equal((await read('graph')).rows.length,2)
  assert.equal((await read('cpu')).samples.reduce((s,r)=>s+r.running,0),25)
  v.db.exec('drop table GPU_METRICS; drop table SCHED_EVENTS')
  const empty=profiler(async sql=>v.db.prepare(sql).all(),[])
  for(const view of ['hardware','cpu','graph']) assert.ok((await empty.inspect({view,l:0,h:50})).missing)
})
test('A/B alignment, normalization, percentiles and added kernels',async t=>{
  const a=sample(t),b=sample(t,100)
  b.db.exec("insert into StringIds values(5,'added');insert into k values(112,117,0,3,5,16777216,77,null,null)")
  const args={filter:'layer',l:5,h:25,da:1,db:2}
  const result=await a.duo(b,args)
  assert.equal(result.bl,105)
  const v=result.rows[0]
  assert.deepEqual([v.a.p50,v.a.p90,v.a.p99,v.delta],[10,20,20,-15])
  assert.equal((await a.duo(b,{...args,state:'added'})).rows[0].name,'added')
  await assert.rejects(a.duo(b,{...args,index:2}))
  await assert.rejects(a.inspect({view:'memory',l:'0',h:50}))
})

test('Duo clips crossing kernels, unions concurrent streams and keeps launch statistics separate',async t=>{
  const a=sample(t),b=sample(t)
  b.db.exec('delete from k where start=15; update k set start=0,end=45')
  const result=await a.duo(b,{l:12,h:26})
  assert.deepEqual(result.coverage.map(v=>({...v})),[{busy:14,crossing:2},{busy:14,crossing:1}])
  assert.equal(result.summary.a,20)
  assert.equal(result.summary.b,0)
  assert.equal(result.summary.volume+result.summary.rate,-20)
  assert.equal(result.events[1][0].a,0)
  const edge=await a.distribution(20,35)
  assert.deepEqual({...edge.coverage},{busy:15,crossing:1})
  assert.equal(edge.events.length,1)
  assert.equal((await a.distribution(35,40)).coverage.busy,0)
})
test('A single-stream gap can contain a transfer or another stream',async t=>{
  const a=sample(t)
  const check=(l,h)=>a.inspect({view:'sequenceGap',l,h,device:0})
  assert.equal((await check(20,30)).occupied,true)
  assert.equal((await check(35,40)).occupied,true)
  const empty=await check(5,10)
  assert.equal(empty.api.name,'cudaLaunchKernel')
  assert.deepEqual(empty.parts,[0,3,2])
})
