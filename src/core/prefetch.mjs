export function registerViewport(handle,store){
  const requests = new Map()
  const recentWindows = new Map()
  const guesses = new Map()
  handle('viewport', (input, context) => store.use(input.idJob,viewer=>viewport(viewer,input,context)))
  async function viewport(viewer,{idJob,l,h,direction},{panel}) {
    const id = panel.id
    const guess=guesses.get(id)
    guesses.delete(id)
    let match=guess && guess.key===idJob && guess.l===l && guess.h===h
    if(!match)requests.get(id)?.abort()
    const controller = match ? guess.controller : new AbortController()
    requests.set(id, controller)
    const { signal } = controller
    const { a, b } = viewer.info
    const fetch = (left, right, prefetch = false) => Promise.all(viewer.tracks.map((_, i) =>
      viewer.range({i, l: left, h: right, signal, prefetch})))
    let data
    try {
      match=!!match && guess.viewer===viewer
      data=match && await guess.promise
      if(!data)match=false
      signal.throwIfAborted()
      if(!data)data=await fetch(l,h)
      signal.throwIfAborted()
    }
    catch (e) {
      if (requests.get(id) === controller) requests.delete(id)
      throw e
    }
    const span = h - l
    // Only predict a continued pan. Zoom, search jumps and dense windows
    // aren't worth the bandwidth of a speculative remote request.
    if(viewer.remote){
      const prev=recentWindows.get(id)
      recentWindows.delete(id)
      recentWindows.set(id,{key:idJob,l,span})
      if(recentWindows.size>32)recentWindows.delete(recentWindows.keys().next().value)
      const dx=l-prev?.l
      if(prev?.key===idJob && span===prev.span && dx && Math.abs(dx)<=span &&
          l+dx>=a && h+dx<=b && span<=(b-a)/25 &&
          data.every(t=>t.rows) && data.reduce((n,t)=>n+t.rows.length,0)<=180){
        const timer=setTimeout(()=>{
          if(signal.aborted)return
          if(!store.has(idJob))return
          const promise=store.use(idJob,current=>current===viewer?fetch(l+dx,h+dx,true):null).catch(()=>null)
          const pending={controller,viewer,key:idJob,l:l+dx,h:h+dx,promise}
          guesses.set(id,pending)
          const expiry=setTimeout(()=>{if(guesses.get(id)===pending)guesses.delete(id)},5000)
          expiry.unref()
          if(guesses.size>16)guesses.delete(guesses.keys().next().value)
          promise.finally(()=>{
            if(guesses.get(id)===pending && requests.get(id)===controller)requests.delete(id)
          })
        },100)
        timer.unref()
        signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
      }else if(requests.get(id)===controller)requests.delete(id)
      return {data,prefetched:!!match}
    }
    if (span > (b - a) / 25) {
      if (requests.get(id) === controller) requests.delete(id)
      return { data }
    }
    const timer = setTimeout(async () => {
      try {
        for (const step of direction < 0 ? [-1, 1] : [1, -1]) {
          if (signal.aborted) return
          const left = l + step * span
          if (left >= a && left + span <= b) await fetch(left, left + span, true)
        }
      } catch { /* speculative reads never block the UI */ }
      finally { if (requests.get(id) === controller) requests.delete(id) }
    }, 280)
    signal.addEventListener('abort', () => clearTimeout(timer), {once:true})
    return { data }
  }
  return ()=>{
    for(const controller of requests.values())controller.abort()
    requests.clear()
    guesses.clear()
  }
}
