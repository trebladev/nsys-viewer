(() => {
  const host = acquireVsCodeApi()
  const pending = new Map()
  let next = 0
  function request(key, input, {timeoutMs = 120000} = {}) {
    return new Promise((resolve, reject) => {
      const seq = ++next
      const timer = setTimeout(() => {
        pending.delete(seq)
        reject(Error('请求超时'))
      }, timeoutMs)
      pending.set(seq, result => {
        clearTimeout(timer)
        resolve(result)
      })
      host.postMessage({seq, key, input})
    })
  }
  window.addEventListener('message', ({data}) => {
    pending.get(data.seq)?.(data.result)
    pending.delete(data.seq)
  })
  window.orca = {
    plugin: {request, on() {}},
    on(event, render) {
      if (event !== 'theme') return
      const root = document.documentElement
      const theme = window.nsysTheme = {}
      function update() {
        const body = document.body
        root.classList.toggle('light', body.matches('.vscode-light,.vscode-high-contrast-light'))
        const style = getComputedStyle(body)
        const token = name => style.getPropertyValue('--' + name).trim()
        for (const key of ['bg','text','hint','line','surface','accent','bar','mono']) theme[key] = token(key)
        theme.font = style.fontFamily
        theme.mask = 'color-mix(in srgb, ' + theme.bg + ' 65%, transparent)'
        theme.selection = token('vscode-editor-selectionBackground')
        theme.marker = token('vscode-editorWarning-foreground')
        theme.lanes = ['blue','green','orange','purple','red','yellow'].map(c => token('vscode-charts-' + c))
        render()
      }
      const observer = new MutationObserver(update)
      observer.observe(document.body, {attributes:true, attributeFilter:['class','data-vscode-theme-id']})
      observer.observe(root, {attributes:true, attributeFilter:['style']})
      update()
    },
    document: {
      async onDidChange(open) {
        try {
          const doc = await request('document')
          if (doc.error) throw Error(doc.error)
          await open(doc)
        } catch (e) {
          document.getElementById('msg').textContent = e.message
        }
      },
    },
  }
})()
