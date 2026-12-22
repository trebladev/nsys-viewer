import {spawn} from 'node:child_process'
import {shared,offline} from './pool.mjs'

export function channel(t,signal,progress=()=>{},connect=spawn) {
  let disposed=false,active,seq=0
  const meter={rx:0,tx:0,size:t.size||0,hit:null,queries:0,batches:0,reused:false}
  function launch(){
    if(disposed)throw Error('SSH 会话已关闭')
    signal?.throwIfAborted()
    let ok,fail,closed=false,idle,queue=[]
    const ready=new Promise((resolve,reject)=>{ok=resolve;fail=reject})
    const pending=new Map()
    const wire=shared(t.host,connect).attach({receive,close},meter)
    const timer=setTimeout(()=>close(Error('远端准备超时')),t.cache?30000:1250000)
    const cancel=()=>close(Error('已取消'))
    signal?.addEventListener('abort',cancel,{once:true})
    function schedule(){
      clearTimeout(idle)
      if(!pending.size){
        idle=setTimeout(()=>close(),120000)
        idle.unref()
      }
    }
    function close(reason=offline()){
      if(closed)return
      closed=true
      clearTimeout(timer)
      clearTimeout(idle)
      signal?.removeEventListener('abort',cancel)
      if(active?.close===close)active=null
      fail(reason)
      for(const p of pending.values()){p.cleanup();p.reject(reason)}
      pending.clear()
      wire.detach()
    }
    function receive(r,length){
      meter.rx+=length
      if(r.state)return progress(r.state)
      if(r.error)return close(Error(r.error))
      if(r.ready){
        if(r.key && !/^[a-f0-9]{64}$/.test(r.key))return close(Error('远端缓存标识无效'))
        if(r.key){
          if(t.key && t.key!==r.key)return close(Error('报告已变化，请重新加载'))
          t.key=r.key
          meter.size=t.size=r.size
        }
        if(meter.hit===null)meter.hit=!!r.hit
        clearTimeout(timer)
        ok(r)
        schedule()
        return
      }
      for(const item of r.results){
        const p=pending.get(item.id)
        if(!p)continue
        p.cleanup()
        pending.delete(item.id)
        if(item.error)p.reject(Error(item.error))
        else p.resolve(item.rows)
      }
      schedule()
    }
    wire.send({open:t})
    function flush(){
      if(closed)return
      const all=queue
      queue=[]
      for(let i=0;i<all.length;i+=16){
        const batch=all.slice(i,i+16).filter(({id})=>{
          const p=pending.get(id)
          if(!p)return false
          p.sent=true
          return true
        })
        if(!batch.length)continue
        meter.queries+=batch.length
        meter.batches++
        wire.send({batch})
      }
      schedule()
    }
    async function ask(sql,abort,options){
      await ready
      abort?.throwIfAborted()
      if(closed)throw offline()
      clearTimeout(idle)
      return new Promise((resolve,reject)=>{
        const id=++seq
        const timeout=setTimeout(()=>close(Error('SSH 查询超时')),115000)
        function cleanup(){
          clearTimeout(timeout)
          abort?.removeEventListener('abort',onAbort)
        }
        function onAbort(){
          const p=pending.get(id)
          if(!p)return
          pending.delete(id)
          cleanup()
          if(p.sent)wire.send({cancel:id})
          reject(abort.reason)
          schedule()
        }
        pending.set(id,{resolve,reject,cleanup})
        abort?.addEventListener('abort',onAbort,{once:true})
        if(!queue.length)queueMicrotask(flush)
        queue.push({id,sql,bins:options?.bins,quantiles:options?.quantiles})
      })
    }
    return {ready,ask,close}
  }
  function ensure(){return active??=launch()}
  return {
    traffic:()=>({...meter}),
    ready:()=>ensure().ready,
    async query(sql,abort,options){
      for(let attempt=0;;attempt++){
        try{return await ensure().ask(sql,abort,options)}
        catch(e){
          if(!e.offline||attempt||signal?.aborted||abort?.aborted)throw e
          progress('SSH 重新连接')
        }
      }
    },
    release(){active?.close(Error('SSH 会话已关闭'))},
    close(){disposed=true;active?.close(Error('SSH 会话已关闭'))}
  }
}
