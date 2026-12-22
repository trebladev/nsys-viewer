// Match specific fused operations before general families. Unknown symbols
// retain their identity even when searching by operator.
const rules=[
  [/allreduce/,'AllReduce'],[/reducescatter/,'ReduceScatter'],[/allgather/,'AllGather'],
  [/alltoall/,'AllToAll'],[/nccl/,'NCCL'],
  [/moealign|moe.*(?:sort|route|topk)|topksoftmax|routertopk/,'Routing'],
  [/moe.*dispatch|dispatchmoe/,'Dispatch'],[/moe.*combine|moesum|unpermute/,'Combine'],
  [/moegemm|expertgemm|moe.*groupedgemm/,'Expert GEMM'],[/groupedgemm/,'Grouped GEMM'],
  [/rmsnorm/,'RMSNorm'],[/layernorm/,'LayerNorm'],
  [/rotary|ropekernel|applyrope|^rope$/,'RoPE'],
  [/gdnbuilduniformcuseqlens/,'GDN Setup'],[/gdnsm\d+decodekernel/,'GDN Decode'],
  [/mambaconv1d/,'Conv1D'],[/fusedDeltahoutputkernel/i,'Delta Output'],
  [/flash.*(?:fwd|forward|attn|attention)|fmhafwd|pagedattention|maskedmultiheadattention|scaleddotproductattention/,'Attention'],
  [/siluandmul|swiglu/,'SwiGLU'],[/gelu/,'GELU'],[/silu/,'SiLU'],
  [/gemm|matmul|xmma/,'GEMM'],[/softmax/,'Softmax']
]
export function classify(name){
  const normalized=name.toLowerCase().replace(/[^a-z0-9]/g,'')
  if(/flash.*(?:bwd|backward)/.test(normalized))return 'Attention backward'
  return rules.find(([re])=>re.test(normalized))?.[1]
}

export function streams({rows,names}){
  const lanes=new Map(), symbols=new Map()
  for(const r of rows){
    const lane='GPU '+r.gpu+' / C'+(r.ctx??'?')+' / S'+r.stream+' / globalPid '+(r.pid??'?')
    if(!lanes.has(lane))lanes.set(lane,[])
    const key=(names[r.sym]?r.sym:r.short)??r.sym??('row'+r.id)
    if(!symbols.has(key)){
      const short=names[r.short], name=names[key]||short||String(key)
      const op=classify(short||'')||classify(name)
      symbols.set(key,{key,name,op,token:op||key})
    }
    lanes.get(lane).push({...r,...symbols.get(key)})
  }
  return lanes
}

// Each run of p equal offset pairs proves two adjacent copies of length p.
// Keep the shortest period for each start and skip already covered copies.
function repeats(events,emit){
  const n=events.length, lengths=new Uint16Array(n), counts=new Uint32Array(n)
  const same=new Uint32Array(n)
  for(let i=n-1;i>=0;i--)
    same[i]=i+1<n&&events[i].key===events[i+1].key?same[i+1]+1:1
  for(let p=2;p<=Math.min(256,n/2);p++){
    let run=0
    for(let i=n-p-1;i>=0;i--){
      run=events[i].key===events[i+p].key?run+1:0
      if(run>=p&&same[i]<p&&!lengths[i]){
        lengths[i]=p
        counts[i]=1+Math.floor(run/p)
      }
    }
  }
  for(let i=0;i<n;){
    const p=lengths[i]
    if(!p){i++;continue}
    const count=counts[i]
    for(let j=0;j<count;j++)emit('重复序列',i+j*p,p)
    i+=p*count
  }
}

const norm=new Set(['RMSNorm','LayerNorm'])
const activation=new Set(['SwiGLU','GELU','SiLU'])
function structures(events,emit){
  const op=i=>events[i]?.op
  const comm=i=>['AllReduce','ReduceScatter'].includes(op(i))?i+1:i
  function feedForward(start){
    let j=start+Number(norm.has(op(start)))
    if(op(j)==='GEMM'&&activation.has(op(j+1))&&op(j+2)==='GEMM')
      return ['MLP',comm(j+3)]
    if(op(j)!=='Routing')return
    let expert=false
    for(j++;j<Math.min(start+24,events.length);j++){
      if(norm.has(op(j))||op(j)==='Attention')break
      if(['Expert GEMM','Grouped GEMM','GEMM'].includes(op(j)))expert=true
      if(expert&&op(j)==='Combine')return ['MoE',comm(j+1)]
    }
  }
  for(let i=0;i<events.length;){
    if(op(i)==='Conv1D'&&op(i+1)==='GDN Setup'&&op(i+2)==='GDN Decode'){
      emit('Gated DeltaNet · Decode',i,3)
      i+=3
      continue
    }
    if(op(i)==='Attention'&&op(i+1)==='GEMM'){
      emit('Attention → GEMM',i,2)
      i+=2
      continue
    }
    let j=i+Number(norm.has(op(i)))
    if(op(j)==='GEMM'){
      j++
      if(op(j)==='RoPE')j++
      if(op(j)==='Attention'&&op(j+1)==='GEMM'){
        const end=comm(j+2), ff=feedForward(end)
        emit('Self Attention',i,end-i)
        if(ff)emit('Transformer · '+ff[0],i,ff[1]-i,end-i)
        i=end
        continue
      }
    }
    const ff=feedForward(i)
    if(ff){emit(ff[0],i,ff[1]-i);i=ff[1]}
    else i++
  }
}

export function discover(events,selection){
  const groups=new Map()
  function emit(type,start,size,split){
    const block=events.slice(start,start+size)
    const key=JSON.stringify([type,block.map(e=>type==='重复序列'?e.key:e.token)])
    if(!groups.has(key))groups.set(key,{type,size,split,items:[],sample:block})
    const a=block[0].a,b=Math.max(...block.map(e=>e.b))
    const group=groups.get(key)
    group.items.push({start,a,b,span:b-a,number:group.items.length+1})
  }
  if(selection){
    const sample=events.filter(e=>e.a>=selection.a&&e.a<selection.b)
    if(!sample.length||sample.length>256)throw Error('请在当前流框选 1–256 个 Kernel，再查找相似序列')
    for(let i=0;i<=events.length-sample.length;){
      if(sample.every((e,j)=>events[i+j].token===e.token)){
        emit('选区 · 算子匹配',i,sample.length)
        i+=sample.length
      }else i++
    }
  }else{
    structures(events,emit)
    repeats(events,emit)
  }
  for(const g of groups.values()){
    const sorted=g.items.slice().sort((a,b)=>a.span-b.span)
    g.typical=sorted[Math.ceil(sorted.length*.5)-1]
    g.p95=sorted[Math.ceil(sorted.length*.95)-1].span
    g.worst=sorted.at(-1)
  }
  return [...groups.values()].sort((a,b)=>b.items.length*b.size-a.items.length*a.size)
}

// The span is the union of observed executions plus gaps, even for nested events.
export function sequenceCost(events){
  let edge=events[0].a,work=0,idle=0,longest=null
  for(const e of events){
    work+=e.b-e.a
    if(e.a>edge){
      const d=e.a-edge
      idle+=d
      if(!longest||d>longest.d)longest={a:edge,b:e.a,d,gpu:e.gpu}
    }
    edge=Math.max(edge,e.b)
  }
  const span=edge-events[0].a
  return {span,work,idle,busy:span-idle,longest}
}
