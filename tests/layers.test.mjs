import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {reconstruct} from '../src/analysis/layers.mjs'
import {profiler} from '../src/analysis/profiler.mjs'

function sample(prefill=false){
  const norm='__myl_AddCasMulMeaAddSqrDiv',gemm='xmma_gemm'
  const linear=prefill?[gemm,gemm,gemm,'mambaConv1dCopy','mambaConv1dContext','mambaConv1dCopy',
    'gdnBuildChunk','gdnChunkGating','gdnChunkL2Norm','gdnChunkL2Norm','gdnChunkCumsum',
    'fusedKktSolve','fusedDeltaHOutput']:[...Array(5).fill(gemm),'mamba_conv1d_generation','gdnBuildUniform','gdnSm89Decode']
  const full=['Kernel2','__myl_SliCasMulMea','__myl_SliCasMulMea','__myl_SliAddSqr',
    ...(prefill?['computeSeqAndPadding','applyBiasRope','fmha_flash_attention']:['masked_multihead_attention']),gemm,'__myl_SigMul_',gemm]
  const rows=[]
  for(let i=0;i<32;i++){
    rows.push(i?norm:'__myl_MovGtrResAddSelSelGat',...(i%4===3?full:[...linear,'__myl_SliCasSigMul',gemm]),
      norm,gemm,'__myl_SigMulMul_',gemm)
  }
  rows.push('__myl_AddCasMulMea_')
  return rows.map((name,i)=>({name,a:i*10,b:i*10+12,stream:i%3}))
}
test('hybrid passes require all layers, ordered roles and the final output boundary',()=>{
  for(const pre of [false,true]){
    const rows=sample(pre)
    rows.splice(12,0,{name:'fill'})
    const r=reconstruct(rows)
    assert.equal(r.count,pre?600:464)
    assert.equal(r.excluded,1)
    assert.equal(r.layers.filter(l=>l.kind==='Full').length,8)
    assert.equal(r.layers[0].span,r.layers[0].busy)
    assert.equal(reconstruct(rows.slice(0,-1)),null)
    rows.splice(8,1)
    assert.equal(reconstruct(rows),null)
  }
})
test('overlapping replays stay separate, invalid passes do not receive layer IDs',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('create table StringIds(id integer primary key,value);create table k(start,end,globalPid,deviceId,contextId,streamId,shortName,graphNodeId,correlationId)')
  const insert=db.prepare('insert into k values(?,?,1,0,1,?,?,?,?)')
  sample().forEach(({a,b,stream,name},i)=>{
    db.prepare('insert into StringIds values(?,?)').run(i,name)
    for(const c of [1,2,3])if(c!==2||i!==6)insert.run(a+c,b+c,stream,i,i+1,c)
  })
  const p=profiler(async sql=>db.prepare(sql).all(),[{label:'Kernel',t:'k'}])
  const r=await p.inspect({view:'layers',l:1,h:5,run:1})
  assert.equal(r.total,3)
  assert.equal(r.runs.length,2)
  assert.equal(r.layers[0].a,3)
  assert.equal(r.layers[31].events.length,13)
})
