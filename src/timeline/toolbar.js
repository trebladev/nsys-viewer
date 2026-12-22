export function installIcons($){
  const icons = {
    mode:'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M12 2v20 M15 5v14 M18 8v8',
    keys:'M9 8a3 3 0 1 1 5 2l-2 2v2 M12 17v.1 M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20',
    pick:'M2 19V5h7l2 3h10v3M2 19h17l3-8H5Z',
    back:'M10 5 3 12l7 7M3 12h12q5 0 5 6',
    fit:'M8 4H4v16h4M16 4h4v16h-4M8 12h8',
    less:'M5 12h14',more:'M5 12h14M12 5v14',
    prev:'M6 15l6-6 6 6',next:'M6 9l6 6 6-6',
    collapse:'M6 9l6 6 6-6',
    tracks:'M3 5h5m5 0h8M3 12h12m4 0h2M3 19h2m5 0h11M8 3h4v4H8zM15 10h4v4h-4zM5 17h4v4H5z'
  }
  for (const [id, d] of Object.entries(icons)) {
    const button = $(id)
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
    const path = document.createElementNS(svg.namespaceURI,'path')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    for (const [name,value] of Object.entries({d,fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round'}))
      path.setAttribute(name,value)
    svg.append(path)
    if (!['pick','fit','tracks'].includes(id)) {
      button.setAttribute('aria-label',button.title)
      button.replaceChildren()
    }
    button.prepend(svg)
  }
}
