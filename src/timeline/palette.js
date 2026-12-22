export const lightColors = ['#3375d4', '#09887c', '#bd710f', '#7956c6', '#c3487f','#d05332']
export const colors = ['#86c9ff', '#5adcc2', '#ffbd74', '#b0a0ff', '#db95c5','#ff986e']

export function kernelPalette(byCategory){
  const palette = ['#3574cf', '#0c927f', '#b46a0b', '#9952c7', '#cc486c', '#1083a7', '#659021', '#ad5244']
  const kernelColors = new Map()
  function colorFor(name) {
    if(byCategory()) {
      if(/flash|attn|attention/i.test(name))return '#ad74dd'
      if(/norm/i.test(name))return '#14a08d'
      if(/gemm|mul_mat|matmul/i.test(name))return '#438eed'
      if(/quant/i.test(name))return '#d68229'
      if(/nccl/i.test(name))return '#db5b82'
    }
    if (!kernelColors.has(name)) {
      let seed = 0
      for (const ch of name) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0
      kernelColors.set(name, palette[seed % palette.length])
    }
    return kernelColors.get(name)
  }
  function seedColors(top){
    kernelColors.clear()
    for (const [i,t] of top.entries())kernelColors.set(t.name,palette[i % palette.length])
  }
  return {colorFor,seedColors}
}
