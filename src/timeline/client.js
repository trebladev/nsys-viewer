export function createClient(api,$,state){
  let trafficTimer,lastQuery=''
  function showTraffic(id,info){
    const el=$(id)
    el.hidden=!info
    if(!info)return
    const bytes=n=>n>=1048576?(n/1048576).toFixed(2)+' MiB':(n/1024).toFixed(1)+' KiB'
    const remote=info.queries!=null
    el.title=$('traffic').title.split(' | ')[0]+(remote?' | '+info.queries+' 条 SQL / '+info.batches+' 批':'')
    el.textContent=(remote?(info.reused?'SSH 复用 · ':'')+'远端 SQLite ':'本地原文件 ')+(info.hit?'命中':'新建')+
      ' · ↓'+bytes(info.rx)+' ↑'+bytes(info.tx)+(id==='traffic'&&remote?lastQuery:'')
  }
  function refreshTraffic(){
    const {model,trafficB}=state()
    if(trafficTimer||(!model?.transfer&&!trafficB))return
    trafficTimer=setTimeout(async()=>{
      trafficTimer=null
      const {model,otherKey}=state()
      const keys=[model?.key,otherKey].filter(Boolean)
      try{
        const {reports}=await rpc('traffic',{keys})
        if(model!==state().model||otherKey!==state().otherKey)return
        for(const item of reports){
          if(item.key===model?.key)showTraffic('traffic',item)
          if(item.key===otherKey&&state().trafficB)showTraffic('trafficB',item)
        }
      }catch{} // Metrics must not interrupt analysis.
    },180)
  }
  async function rpc(key, input) {
    const began=performance.now()
    for (let attempt = 0; ; attempt++) {
      try {
        // Orca accepts JSON values only. Omit unset optional fields such as find.exact.
        const payload = Object.fromEntries(Object.entries(input ?? {}).filter(([,v])=>v!==undefined))
        const r = await api.plugin.request(key, payload, { timeoutMs: 120000 })
        if (r.error) throw Error(r.error)
        const {model}=state()
        if(input?.idJob && model?.key===input.idJob){
          lastQuery=' · '+(r.prefetched?'预取命中 ':key+' ')+Math.round(performance.now()-began)+' ms'
          refreshTraffic()
          if(key==='viewport' && model.transfer && !r.prefetched) setTimeout(refreshTraffic,450)
        }
        return r
      } catch (e) {
        // Orca rejects excess requests before dispatch. Never retry ambiguous timeouts.
        if (attempt >= (key === 'chunk' ? 70 : 6) || !/^(请求过多|too many requests)$/i.test(e.message || String(e))) throw e
        await new Promise(resolve => setTimeout(resolve, Math.min(1000, 150 * 2 ** attempt)))
      }
    }
  }
  return {rpc,refreshTraffic,showTraffic,resetTiming(){lastQuery=''}}
}
