import test from 'node:test'
import assert from 'node:assert/strict'
import {bindNavigation} from '../src/timeline/navigation.js'
import {kernelPalette} from '../src/timeline/palette.js'
import {createClient} from '../src/timeline/client.js'
import {diagnostics} from '../src/analysis/diagnostics.mjs'

test('overview pans with fresh bounds, releases capture state and groups wheel history',()=>{
  const map={clientWidth:100,setPointerCapture(){}}
  const state={model:{},A:0,B:1000,L:100,H:300}
  let history=0,anchor
  const nav=bindNavigation({map,range:()=>state,remember(){history++},
    zoom(f,x){anchor=x},setView(L,H){Object.assign(state,{L,H})}})
  map.onpointerdown({button:0,offsetX:20})
  assert.ok(nav.isDragging())
  map.onpointermove({offsetX:40})
  map.onpointerup({offsetX:40})
  assert.deepEqual([state.L,state.H,nav.isDragging()],[300,500,false])
  const wheel=()=>nav.timelineWheel({ctrlKey:true,deltaY:10,offsetX:50,preventDefault(){}},{},100,0,false)
  wheel()
  wheel()
  assert.equal(anchor,400)
  assert.equal(history,2)
  nav.resetWheel()
  wheel()
  assert.equal(history,3)
  map.ondblclick()
  assert.deepEqual([state.L,state.H],[0,1000])
})

test('kernel palette respects category switch and resets per report',()=>{
  let category=false
  const p=kernelPalette(()=>category)
  p.seedColors([{name:'gemm'}])
  const first=p.colorFor('gemm')
  category=true
  assert.notEqual(p.colorFor('gemm'),first)
  category=false
  p.seedColors([{name:'other'},{name:'gemm'}])
  assert.equal(p.colorFor('other'),first)
  assert.notEqual(p.colorFor('gemm'),first)
})

test('search RPC omits undefined fields and propagates worker errors',async()=>{
  const api={plugin:{request:async (key,payload)=>key==='find'?payload:{error:'failure'}}}
  const client=createClient(api,null,()=>({}))
  assert.deepEqual(await client.rpc('find',{term:'gemm',exact:undefined}),{term:'gemm'})
  await assert.rejects(client.rpc('bad'),/failure/)
})

test('batched diagnostics handles old schemas and exact severity counts',async()=>{
  const query=async sql=>{
    if(sql.startsWith('pragma'))return [{name:'severity'},{name:'text'}]
    return [{severity:2,total:6},{severity:3,total:2}]
  }
  const tables=['DIAGNOSTIC_EVENT']
  assert.deepEqual(await diagnostics(query,Promise.resolve(tables),true),await diagnostics(query,tables))
  const missing=async sql=>{if(sql.startsWith('pragma'))return [];throw Error('missing text')}
  assert.equal(await diagnostics(missing,tables,true),null)
  assert.equal(await diagnostics(missing,[],true),null)
})
