// Only send a bounded set of sparse histograms across the editor bridge.
export async function streamBins(query, kernel, l, h) {
  if(!kernel) return {rows:[]}
  const cols=await query('pragma table_info('+kernel.t+')')
  const ctx=cols.some(c=>c.name==='contextId')?'coalesce(contextId,-1)':'-1'
  const bins=await query(`with visible as (
    select deviceId gpu,${ctx} ctx,streamId stream,
      cast((max(start,${l})-(${l}))*256.0/${h-l} as integer) bin
    from ${kernel.t} where start>=${l-kernel.dur} and start<${h} and end>${l}
  ), grouped as (select gpu,ctx,stream,bin,count(*) n from visible group by gpu,ctx,stream,bin),
  numbered as (select *,dense_rank() over(order by gpu,ctx,stream) lane from grouped)
  select *,max(lane) over() total from numbered where bin between 0 and 255 order by lane,bin limit 12289`)
  const rows=[]
  for(const v of bins){
    if(v.lane>48) break
    if(!rows[v.lane-1]) rows.push({gpu:v.gpu,ctx:v.ctx,stream:v.stream,lane:'GPU '+v.gpu+(v.ctx>=0?' / C'+v.ctx:'')+' / S'+v.stream,bins:[]})
    rows[v.lane-1].bins.push([v.bin,v.n])
  }
  return {rows,total:bins[0]?.total||0}
}
