import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {profiler} from '../src/analysis/profiler.mjs'
import {classify,streams,discover,sequenceCost} from '../src/analysis/patterns.mjs'

function events(names){
  return names.map((key,i)=>{
    const op=classify(key)
    return {key,op,token:op||key,a:i*10,b:i*10+6}
  })
}
const attention=['fused_add_rms_norm','xmma_gemm','rotary_embedding','flash_fwd_kernel','gemm','ncclDevKernel_AllReduce']
const mlp=['rms_norm','gemm','silu_and_mul','gemm']
test('separate repeated signatures from inferred modules and retain the split',()=>{
  const layer=attention.concat(mlp)
  const rows=events([...layer,...layer,...layer])
  rows.at(-1).b+=4
  const groups=discover(rows)
  assert.deepEqual(groups.map(g=>g.type).sort(),['MLP','Self Attention','Transformer · MLP','重复序列'])
  const g=groups.find(g=>g.split)
  assert.equal(g.split,6)
  assert.equal(g.items.length,3)
  assert.equal(g.typical.span,96)
  assert.equal(g.worst.number,3)
  assert.equal(g.p95,100)
})
test('MoE requires routing, expert work and combination, not grouped GEMM alone',()=>{
  const moe=['topk_softmax','moe_align_block_size','grouped_gemm','silu','moe_gemm','moe_sum']
  const g=discover(events([...attention,...moe]))
  assert.ok(g.some(v=>v.type==='Transformer · MoE'))
  assert.equal(discover(events(moe.slice(1)))[0].type,'MoE')
  assert.equal(discover(events(moe.slice(2))).length,0)
  assert.equal(discover(events(moe.slice(0,-1))).length,0)
  assert.equal(classify('flash_bwd_kernel'),'Attention backward')
})
test('unknown kernels match only by identity, known variants by family on request',()=>{
  const rows=events(['custom_a','gemm1','custom_b','gemm2','custom_a','gemm3'])
  assert.deepEqual(discover(rows),[])
  assert.deepEqual(discover(rows,{a:0,b:20})[0].items.map(v=>v.start),[0,4])
  assert.throws(()=>discover(rows,{a:90,b:100}),/256/)
  const repeated=discover(events(['a','b','a','b','a','b','z','a','b','a','b']))
  assert.deepEqual(repeated[0].items.map(v=>v.start),[0,2,4,7,9])
  assert.equal(discover(events([...'aaaabaaaab']))[0].size,5)
})
test('SQLite scan isolates processes, devices, contexts and streams and honors half-open bounds',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`create table StringIds(id integer primary key,value);
    insert into StringIds values(1,'foo'),(2,'foo<int>'),(3,'bar');
    create table k(start,end,globalPid,deviceId,contextId,streamId,shortName,demangledName);
    insert into k values(0,2,1,0,1,1,1,2),(0,2,2,0,1,1,1,2),(0,2,1,1,1,1,1,2),
    (0,2,1,0,2,1,1,2),(0,2,1,0,1,2,1,2),(2,4,1,0,1,1,3,null),
    (4,6,1,0,1,1,1,2),(6,8,1,0,1,1,3,null),(8,10,1,0,1,1,3,null)`)
  const p=profiler(async sql=>db.prepare(sql).all(),[{label:'Kernel',t:'k'}])
  const lanes=streams(await p.inspect({view:'patterns',l:0,h:8}))
  assert.equal(lanes.size,5)
  const first=[...lanes.values()][0]
  assert.equal(first.length,4)
  assert.equal(first[0].name,'foo<int>')
  assert.equal(discover(first)[0].items.length,2)
})
test('large periodic stream reports primitive copies only',()=>{
  const rows=events(Array.from({length:50000},(_,i)=>'custom'+(i%4)))
  const groups=discover(rows)
  assert.equal(groups.length,1)
  assert.equal(groups[0].items.length,12500)
})

test('Qwen decode kernels and attention projection remain separate candidates',()=>{
  const seq=events(['mamba_conv1d_generation_kernel','gdnBuildUniformCuSeqlensKernel',
    'gdnSm89DecodeKernel','masked_multihead_attention_kernel','sm80_xmma_gemm'])
  assert.deepEqual(discover(seq).map(g=>g.type),['Gated DeltaNet · Decode','Attention → GEMM'])
})

test('large report suggests a smaller interval and respects SSH row limit',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`create table StringIds(id integer primary key,value);
    insert into StringIds values(1,'gemm');
    create table k(start,end,deviceId,streamId,shortName);
    with recursive x(i) as (values(0) union all select i+1 from x where i<51000)
    insert into k select i,i+1,0,7,1 from x`)
  const p=profiler(async sql=>{
    const result=db.prepare(sql).all()
    assert.ok(result.length<=40000)
    return result
  },[{label:'Kernel',t:'k'}])
  const scan=(l,h)=>p.inspect({view:'patterns',l,h})
  const {peak}=await scan(0,51001)
  assert.equal((await scan(peak.a,peak.b)).rows.length,peak.hits)
  const all=await scan(0,50000)
  assert.equal(all.rows.length,50000)
  assert.equal(all.rows[25000].a,25000)
})

test('sequence attribution separates nested work, coverage and largest interval',()=>{
  const r=sequenceCost([{a:1,b:10},{a:2,b:3},{a:20,b:22,gpu:2},{a:23,b:24,gpu:2}])
  assert.deepEqual(r,{span:23,work:13,busy:12,idle:11,longest:{a:10,b:20,d:10,gpu:2}})
})
