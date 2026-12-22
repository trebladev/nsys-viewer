// TensorRT-LLM / Myelin fingerprints. Only count fully bracketed forward passes.
// Names, not numeric StringIds, determine roles. Projection branches may race.
const head=/^__myl_MovGtrResAddSelSelGat/
const tail=/^__myl_AddCasMulMea_/
const norm=/^__myl_AddCasMulMeaAddSqrDiv/
const gemm=/gemm|^Kernel2$/i
const activation=/^__myl_SigMulMul_/
const side=/^(fill$|curand|setupTopKRuntime)/
const projection='投影组'
const linearDecode=[...Array(5).fill(projection),'Conv1D','序列元数据','GDN Decode','门控融合','输出投影']
const linearPrefill=[...Array(3).fill(projection),'状态复制','Conv1D','状态复制','Chunk 元数据','Gating','L2 Norm','L2 Norm','Cumsum','KKT / WY','Delta Output','门控融合','输出投影']
const full=['QKV 投影','Q / K 归一化','Q / K 归一化','融合变换']
const mlp=['残差 / Norm','Gate + Up','SwiGLU','Down']
const checks={
  '输入融合':head,'残差 / Norm':norm,'SwiGLU':activation,
  'Conv1D':/mamba_?conv1d.*(?:generation|context)/i,'序列元数据':/gdnBuildUniform/,
  'GDN Decode':/gdn.*decode/i,'门控融合':/^__myl_SliCasSigMul/,
  '状态复制':/mambaConv1dCopy/,'Chunk 元数据':/gdnBuildChunk/,'Gating':/gdnChunkGating/,
  'L2 Norm':/gdnChunkL2Norm/,'Cumsum':/gdnChunkCumsum/,'KKT / WY':/fusedKktSolve/,
  'Delta Output':/fusedDeltaHOutput/,'Q / K 归一化':/^__myl_SliCasMulMea/,
  '融合变换':/^__myl_SliAddSqr/,'序列偏移':/computeSeqAndPadding/,'RoPE / KV':/applyBiasRope/,
  'Full Attention':/masked_multihead_attention|fmha.*flash_attention/i,'输出门控':/^__myl_SigMul_/
}

export function reconstruct(rows){
  const end=rows.findIndex(r=>tail.test(r.name))
  if(end<0||!head.test(rows[0]?.name))return null
  const body=rows.slice(0,end).filter(r=>!side.test(r.name))
  const prefill=body.some(r=>/gdnBuildChunk/.test(r.name))
  const layers=[]
  let start=0
  for(let i=0;i<body.length;i++){
    if(!activation.test(body[i].name))continue
    const events=body.slice(start,i+2)
    const linear=events.some(e=>/gdn/i.test(e.name))
    const core=linear?(prefill?linearPrefill:linearDecode):
      [...full,...(prefill?['序列偏移','RoPE / KV']:[]),'Full Attention','注意力后投影','输出门控','输出投影']
    const roles=[start?'残差 / Norm':'输入融合',...core,...mlp]
    if(events.length!==roles.length||events.some((e,j)=>!(checks[roles[j]]||gemm).test(e.name)))return null
    const split=roles.length-mlp.length
    const a=events[0].a??0
    let b=a,busy=0
    for(const event of events){
      busy+=Math.max(0,(event.b??0)-Math.max(b,event.a??0))
      b=Math.max(b,event.b??0)
    }
    layers.push({index:layers.length,kind:linear?'GDN':'Full',a,b,span:b-a,busy,split,
      events:events.map((e,j)=>({...e,role:roles[j]}))})
    start=i+2
  }
  if(start!==body.length||layers.length!==32||layers.some((v,i)=>(i%4===3)!==(v.kind==='Full')))return null
  return {phase:prefill?'Prefill':'Decode',layers,count:body.length,excluded:end-body.length}
}

export function layerScanner(query,K,cols){
  let cache
  async function index(){
    if(!K)return {runs:[],missing:'没有 Kernel 轨道'}
    const fields=await cols(K.t)
    if(!['globalPid','contextId','deviceId','streamId','shortName'].every(k=>fields.has(k)))
      return {runs:[],missing:'缺少进程、上下文或流字段'}
    const graph=fields.has('graphNodeId')&&fields.has('correlationId')?
      'case when coalesce(graphNodeId,0)<>0 then correlationId else -1 end':'-1'
    const names=new Map((await query(`select id,substr(value,1,160) name from StringIds
      where id in (select distinct shortName from ${K.t}) limit 20000`)).map(v=>[v.id,v.name||'']))
    const heads=[...names].filter(([,s])=>head.test(s)).map(([id])=>id).filter(Number.isSafeInteger)
    if(!heads.length)return {runs:[],missing:'没有找到可验证的 Myelin 输入标记，请使用模式识别。'}
    const marker='shortName in ('+heads.join(',')+')'
    const [{n}]=await query(`select count(*) n from ${K.t}`)
    if(n>500000)return {runs:[],missing:'逐层扫描暂支持 50 万个 Kernel 以内的报告。'}
    // Stream order alone loses the parallel projections. Separate graph launches
    // and contexts, then bracket eager execution with the same fused input op.
    const sql=`with ordered as (select start a,end b,globalPid pid,deviceId gpu,contextId ctx,
      ${graph} launch,shortName sym,rowid id,sum(${marker}) over(
        partition by globalPid,deviceId,contextId,${graph} order by start,rowid rows unbounded preceding) step
      from ${K.t} where end>start)
      select pid,gpu,ctx,launch,step,min(a) a,max(b) b,group_concat(sym) ids
      from (select * from ordered where step>0 order by a,id limit -1)
      group by pid,gpu,ctx,launch,step order by a limit 5001`
    const raw=await query(sql)
    if(raw.length>5000)return {runs:[],missing:'报告超过 5000 次执行，无法完整扫描。'}
    const runs=[]
    for(const {ids,...r} of raw){
      const symbols=ids.split(',').map(Number)
      const parsed=reconstruct(symbols.map(id=>({name:names.get(id)||''})))
      if(parsed)runs.push({...r,phase:parsed.phase,count:parsed.count,excluded:parsed.excluded})
    }
    return {runs,total:raw.length,graph,names}
  }
  return async function layers(l,h,{run}){
    if(!cache)cache=index().catch(e=>{cache=null;throw e})
    const {runs,total,graph,names,missing}=await cache
    if(!runs.length)return {runs,total,missing:missing||'未验证到完整的 32 层序列'}
    if(run==null)run=Math.max(0,runs.findIndex(r=>r.launch>=0&&r.phase==='Decode'))
    if(!Number.isSafeInteger(run)||!runs[run])throw Error('无效的执行编号')
    const r=runs[run]
    if(![r.pid,r.gpu,r.ctx,r.launch,r.a,r.b].every(Number.isSafeInteger))throw Error('缺少有效的设备或时间信息')
    const rows=await query(`select rowid id,start a,end b,streamId stream,shortName sym from ${K.t}
      where globalPid=${r.pid} and deviceId=${r.gpu} and contextId=${r.ctx} and (${graph})=${r.launch}
      and start>=${r.a} and start<${r.b} and end>start order by start,rowid limit 2048`)
    const data=reconstruct(rows.map(e=>({...e,name:names.get(e.sym)||''})))
    if(!data)throw Error('当前执行的层边界不完整')
    return {runs,total,run,...data}
  }
}
