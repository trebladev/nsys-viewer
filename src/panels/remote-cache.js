export function bindRemoteCache($,rpc,fillHosts){
  const cacheDialog=$('cacheDialog')
  const cacheHost=$('cacheHost')
  let cacheVersion=0,cacheAction
  async function updateCache(action='status'){
    const version=++cacheVersion
    const host=cacheHost.value
    const info=$('cacheInfo')
    $('cacheConfirm').hidden=true
    $('cacheUsage').value=0
    info.textContent='正在检查 '+host+' …'
    const controls=[cacheHost,$('cacheApply'),$('cacheRefresh'),$('cacheClear')]
    controls.forEach(el=>el.disabled=true)
    try{
      if(!host)throw Error('未找到 SSH 主机，请先配置本机 OpenSSH。')
      const r=await rpc('remoteCache',{host,action,limit:Number($('cacheLimit').value)})
      if(version!==cacheVersion)return
      const mb=n=>(n/1048576).toFixed(1)+' MiB'
      $('cacheLimit').value=r.limit/2**30
      $('cacheUsage').value=100*r.used/r.limit
      info.textContent=mb(r.used)+' / '+$('cacheLimit').value+' GiB · '+r.count+' 份数据库 · 使用中 '+r.active+
        (action==='status'?'':' · 已释放 '+mb(r.freed))+(r.used>r.limit?' · 使用中缓存超限':'')
    }catch(e){if(version===cacheVersion)info.textContent=e.message}
    finally{if(version===cacheVersion)controls.forEach(el=>el.disabled=false)}
  }
  $('cacheOpen').onclick=async()=>{
    cacheDialog.showModal()
    try{
      await fillHosts()
      const hosts=Array.from($('sshHost').options).filter(o=>o.value)
      cacheHost.replaceChildren(...hosts.map(o=>new Option(o.text,o.value)))
      if($('sshHost').value)cacheHost.value=$('sshHost').value
      await updateCache()
    }catch(e){$('cacheInfo').textContent=e.message}
  }
  cacheHost.onchange=$('cacheRefresh').onclick=()=>updateCache()
  function confirmCache(action){
    const limit=$('cacheLimit')
    if(!cacheHost.value)return
    if(action==='limit'&&(!limit.value||!limit.reportValidity()))return
    cacheAction=action
    $('cacheQuestion').textContent=cacheHost.value+' · '+(action==='clear'?
      '清理所有闲置的插件数据库？保留原始报告和使用中的数据库。':
      '设为 '+limit.value+' GiB 并清理超出上限的闲置数据库？')
    $('cacheConfirm').hidden=false
  }
  $('cacheLimit').oninput=$('cacheNo').onclick=()=>{$('cacheConfirm').hidden=true}
  $('cacheApply').onclick=()=>confirmCache('limit')
  $('cacheClear').onclick=()=>confirmCache('clear')
  $('cacheYes').onclick=()=>updateCache(cacheAction)
}
