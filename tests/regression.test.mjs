import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawn} from 'node:child_process'
import {profiler} from '../src/analysis/profiler.mjs'
import {channel} from '../src/core/remote.mjs'

function trace(b,rows) {
  const db=new DatabaseSync(':memory:')
  db.exec("create table StringIds(id,value);insert into StringIds values(1,'gemm'),(2,'gemm');create table k(start,end,shortName,streamId,deviceId);insert into k values "+rows)
  return {...profiler(async q=>db.prepare(q).all(),[{t:'k',label:'Kernel',a:0,b,n:2,dur:10}]),info:{a:0,b}}
}
test('equal names under distinct IDs retain calls, duration and quantiles',async()=>{
  const a=trace(100,'(1,5,1,0,0),(10,20,2,0,0)')
  const b=trace(100,'(1,5,1,0,0),(10,20,1,0,0)')
  const r=await a.duo(b,{full:true})
  assert.deepEqual(r.rows[0].a,r.rows[0].b)
  assert.equal(r.summary.a,14)
  assert.equal(r.summary.rate,0)
})
test('unaligned samples cannot count as removals',async()=>{
  const a=trace(100,'(70,80,1,0,0),(10,20,1,0,0)')
  const b=trace(30,'(10,20,1,0,0)')
  await assert.rejects(a.duo(b,{l:65,h:90}),/共同/)
  const r=await a.duo(b,{l:5,h:90})
  assert.deepEqual([r.h,r.bh,r.clipped,r.summary.removed],[30,30,true,0])
})
for(const action of ['abort','close'])test(action+' after flush rejects without reconnect',async t=>{
  let launches=0
  const ctrl=new AbortController()
  const c=channel({host:'fixture'},null,()=>{},()=>{
    launches++
    const child=spawn(process.execPath,['-e',`
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {sid,batch,open}=JSON.parse(line)
        if(open)console.log('NSYS1:'+JSON.stringify({sid,ready:true}))
        if(batch)setTimeout(()=>console.log('NSYS1:'+JSON.stringify({sid,results:batch.map(({id})=>({id,rows:[7]}))})),150)
      })
    `],{windowsHide:true})
    return child
  })
  t.after(()=>c.close())
  await c.ready()
  const q=c.query('select 7',ctrl.signal)
  await new Promise(r=>setImmediate(r))
  assert.equal(c.traffic().queries,1)
  if(action==='abort')ctrl.abort()
  else c.close()
  await assert.rejects(q,/abort|关闭/i)
  if(action==='close')await assert.rejects(c.query('select 8'),/关闭/)
  assert.equal(launches,1)
})

import {viewerStore} from '../src/core/viewer-store.mjs'
test('concurrent restore shares one viewer, eviction waits for both readers',async()=>{
  let launched=0,disposed=0,release
  const gate=new Promise(resolve=>{release=resolve})
  const store=viewerStore(async()=>({id:++launched,dispose(){disposed++}}),1)
  const readers=[1,2].map(()=>store.use('a',async v=>{await gate;return v.id}))
  await store.use('b',v=>assert.equal(v.id,2))
  assert.ok(store.has('a'))
  assert.equal(disposed,1)
  release()
  assert.deepEqual(await Promise.all(readers),[1,1])
  await store.close()
  assert.equal(disposed,2)
})
test('failed restore can retry and a closed store cannot restart',async()=>{
  let attempts=0
  const store=viewerStore(async()=>{if(!attempts++)throw Error('offline');return {}})
  await assert.rejects(store.use('a',()=>{}),/offline/)
  await store.use('a',()=>{})
  await store.close()
  await assert.rejects(store.use('a',()=>{}),/关闭/)
  assert.equal(attempts,2)
})

import {registerViewport} from '../src/core/prefetch.mjs'
test('continued pan consumes the predicted window without issuing a duplicate query',async t=>{
  const calls=[]
  let resolve,viewport
  const predicted=new Promise(r=>{resolve=r})
  const store=viewerStore(()=>({
    info:{a:0,b:10000},remote:true,tracks:[{}],
    range({l,prefetch}){
      calls.push([l,prefetch])
      if(prefetch)resolve()
      return {rows:[]}
    }
  }))
  const stop=registerViewport((key,fn)=>{viewport=l=>fn({idJob:'a',l,h:l+100},{panel:{id:1}})},store)
  t.after(()=>{stop();store.close()})
  await viewport(10)
  await viewport(20)
  const timeout=setTimeout(()=>resolve(),1500)
  await predicted
  clearTimeout(timeout)
  assert.equal((await viewport(30)).prefetched,true)
  assert.deepEqual(calls,[[10,false],[20,false],[30,true]])
})
test('missing kernel track cannot produce an attribution',async()=>{
  const a=trace(100,'(1,5,1,0,0)')
  const b={...profiler(()=>assert.fail(),[{label:'Memcpy',a:0,b:100}]),info:a.info}
  await assert.rejects(a.duo(b,{full:true}),/缺少 Kernel/)
})
