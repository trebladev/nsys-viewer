// Retain the full counts even when a report repeats a warning many times.
export async function diagnostics(query, tables) {
  if (!tables.includes('DIAGNOSTIC_EVENT')) return null
  const fields = new Set((await query('pragma table_info(DIAGNOSTIC_EVENT)')).map(c=>c.name))
  if (!fields.has('severity') || !fields.has('text')) return null
  const rows = await query(`select severity,substr(text,1,1200) message,count(*) n,
    sum(count(*)) over(partition by severity) total from DIAGNOSTIC_EVENT
    where severity>=2 group by severity,text order by severity desc,n desc limit 50`)
  const counts = new Map(rows.map(r=>[r.severity,r.total]))
  // Count separately if the limit cuts off all lower-severity groups.
  if (rows.length===50) {
    for (const r of await query('select severity,count(*) n from DIAGNOSTIC_EVENT where severity>=2 group by severity'))
      counts.set(r.severity,r.n)
  }
  return {errors:[...counts].reduce((n,[s,c])=>n+(s>=3?c:0),0),warnings:counts.get(2)||0,rows}
}

export async function signatureKey(query, table) {
  const cols = await query('pragma table_info('+table+')')
  if (!cols.some(c=>c.name==='demangledName')) throw Error('该报告缺少完整 Kernel 签名，请改用名称分组')
  return 'coalesce(demangledName,shortName)'
}
