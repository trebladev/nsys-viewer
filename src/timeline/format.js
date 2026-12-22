export const rowH = 46, pad = 126
export const clamp = (v, l, h) => Math.min(h, Math.max(l, v))
export function fmt(n) {
  n = Math.round(n)
  return Math.abs(n) >= 1e9
    ? (n / 1e9).toFixed(6) + ' s'
    : Math.abs(n) >= 1e6
      ? (n / 1e6).toFixed(4) + ' ms'
      : Math.abs(n) >= 1000
        ? (n / 1000).toFixed(3) + ' µs'
        : Math.round(n) + ' ns'
}
export const syncNames = ['未知','Event sync','Stream wait','Stream sync','Context sync']
export const directionName = k => ({1:'H2D',2:'D2H',8:'D2D',10:'P2P'})[k] || 'Kind '+k
export const percent = (n,d) => d ? (100*n/d).toFixed(2)+'%' : '—'
export const countText = n => n.toLocaleString()
export const byteText = n => n>=1e9?(n/1e9).toFixed(3)+' GB':n>=1e6?(n/1e6).toFixed(2)+' MB':n>=1e3?(n/1e3).toFixed(2)+' KB':n+' B'
export const bandwidth = (bytes,ns) => ns>0?(bytes/ns).toFixed(3)+' GB/s':'—'
export function kernelLabel(name, signature) {
  if (name.toLowerCase() === 'kernel') {
    const match = signature?.match(/(?:[\w$]+::)+kernel\b/i)
    if (match) return match[0].split('::').slice(-2).join('::')
  }
  return name.replace(/^__myl_/, '').replace(/_0x[0-9a-f]{12,}.*$/i, '')
}
export function precision(signature) {
  if (/bfloat16|\bbf16\b/i.test(signature)) return 'BF16'
  if (/__half|\bhalf\b|\bfp16\b/i.test(signature)) return 'FP16'
  return ''
}
export function symbolKey(e) {
  if (e.symbol != null) return 'symbol:' + e.symbol
  return e.k != null ? 'short:' + e.k : null
}
