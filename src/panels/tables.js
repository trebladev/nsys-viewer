const $ = id => document.getElementById(id)

export function showQuality(q) {
  const button=$('quality')
  button.hidden=false
  button.classList.toggle('alert',!!(q?.errors||q?.warnings))
  button.textContent=!q||q.unavailable?'诊断不可用':q.errors||q.warnings?
    '⚠ '+q.errors+' 错误 · '+q.warnings+' 警告':'无采集告警'
  const messages=$('messages')
  messages.replaceChildren()
  messages.textContent=!q||q.unavailable?'未找到可读取的采集诊断。':
    q.rows.length?'采集问题可能影响统计完整性。按严重程度列出最多 50 组。':'报告中未记录错误或警告。'
  for(const row of q?.rows||[]){
    const p=document.createElement('p')
    p.textContent=(row.severity>=3?'错误':'警告')+' × '+row.n+' · '+row.message
    messages.append(p)
  }
}

export function reportTable(headers,rows,format,action) {
  const table=document.createElement('table'),head=table.createTHead().insertRow()
  for(const text of headers) {
    const th=document.createElement('th')
    th.textContent=text
    head.append(th)
  }
  const body=table.createTBody()
  for(const row of rows) {
    const tr=body.insertRow()
    if(row.delta) tr.className=row.delta>0?'slower':'faster'
    if(action) {
      tr.style.cursor='pointer'
      tr.dataset.jump='1'
      tr.onclick=()=>action(row)
    }
    for(const val of format(row)){
      const cell=tr.insertCell()
      cell.textContent=val??'—'
      cell.title=cell.textContent
    }
  }
  $('result').append(table)
}

export function showTable(headers, lines) {
  const table = document.createElement('table'),
    tr = table.createTHead().insertRow()
  for (const name of headers) {
    const h = document.createElement('th')
    h.textContent = name
    tr.append(h)
  }
  const body = table.createTBody()

  for (const [values, action] of lines) {
    const r = body.insertRow()
    if (action) {
      r.style.cursor = 'pointer'
      r.onclick = action
    }
    for (const val of values) {
      const cell = r.insertCell()
      cell.textContent = val
      cell.title = String(val)
    }
  }
  $('result').replaceChildren(table)
  $('result').scrollTop = 0
}
