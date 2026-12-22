// Entries stay pinned across asynchronous work, including a two-report comparison.
export function viewerStore(restore,limit=3){
  const entries=new Map()
  let stopped=false
  function dispose(entry){
    return entry.value.then(v=>v.dispose?.(),()=>{})
  }
  function trim(){
    for(const [key,entry] of entries){
      if(entries.size<=limit)return
      if(entry.users)continue
      entries.delete(key)
      dispose(entry)
    }
  }
  function touch(key,entry){
    entries.delete(key)
    entries.set(key,entry)
  }
  function retain(key,viewer){
    if(stopped){viewer.dispose?.();return}
    const prior=entries.get(key)
    if(prior){
      touch(key,prior)
      prior.value.then(v=>{if(v!==viewer)viewer.dispose?.()},()=>retain(key,viewer))
      return
    }
    touch(key,{users:0,value:Promise.resolve(viewer)})
    trim()
  }
  async function use(key,work){
    if(stopped)throw Error('查看器已关闭')
    let entry=entries.get(key)
    if(!entry){
      entry={users:0,value:Promise.resolve().then(()=>restore(key))}
      entry.value.catch(()=>{if(entries.get(key)===entry)entries.delete(key)})
    }
    touch(key,entry)
    entry.users++
    try{return await work(await entry.value)}
    finally{entry.users--;trim()}
  }
  function close(){
    stopped=true
    const closing=Array.from(entries.values(),dispose)
    entries.clear()
    return Promise.all(closing)
  }
  return {retain,use,close,has:key=>entries.has(key),get:key=>entries.get(key)?.value}
}
