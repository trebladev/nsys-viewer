import {int,bounds} from './bounds.mjs'
import {explain} from './insights.mjs'

export function comparison(tracks,anchor,distribution){
  return async function duo(other,input) {
    const {filter,index=1,indexB=1,mode}=input
    const [x,y]=await Promise.all([anchor(filter,index),other.anchor(filter,indexB)])
    const full=input.full
    const first=Math.min(...tracks.map(t=>t.a)),last=Math.max(...tracks.map(t=>t.b))
    const offset=y-x
    if(!full)bounds(input.l,input.h)
    const l=full?first:Math.max(input.l,first,other.info.a-offset)
    const h=full?last:Math.min(input.h,last,other.info.b-offset)
    if(h<=l)throw Error('没有共同采集区间，无法归因，请调整对齐或对比全程')
    bounds(l,h)
    const bl=full?other.info.a:l+offset, bh=full?other.info.b:h+offset
    const [a,b]=await Promise.all([distribution(l,h,mode),other.distribution(bl,bh,mode)])
    if(!a.coverage||!b.coverage)throw Error('缺少 Kernel 轨道，无法进行耗时归因')
    const map=new Map()
    for(const [list,side] of [[a.rows,'a'],[b.rows,'b']]) for(const v of list) {
      const id=JSON.stringify([v.name,v.dim])
      const item=map.get(id)||{name:v.name,dim:v.dim}
      item[side]=v
      map.set(id,item)
    }
    const da=int(input.da??1),db=int(input.db??1)
    if(da<1||db<1) throw Error('归一化数量应为正整数')
    const rows=[...map.values()]
    const summary={a:0,b:0,volume:0,rate:0,added:0,removed:0,slower:0,faster:0}
    for(const row of rows) {
      Object.assign(row,explain(row.a,row.b,da,db))
      summary.volume+=row.volume
      summary.rate+=row.rate
      summary.a+=(row.a?.total||0)/da
      summary.b+=(row.b?.total||0)/db
      if(!row.a)summary.added++
      else if(!row.b)summary.removed++
      else if(row.delta>0)summary.slower++
      else if(row.delta<0)summary.faster++
    }
    rows.sort((u,v)=>Math.abs(v.delta)-Math.abs(u.delta))
    const filtered=rows.filter(v=>input.state==='added'?!v.a:input.state==='removed'?!v.b:input.state==='slower'?v.a&&v.delta>0:input.state==='faster'?v.b&&v.delta<0:true)
    return {summary,rows:filtered.slice(0,200),count:filtered.length,x,y,l,h,bl,bh,
      clipped:!full&&(l!==input.l||h!==input.h),coverage:[a.coverage,b.coverage],series:[a.bins,b.bins],events:[a.events,b.events]}
  }
}
