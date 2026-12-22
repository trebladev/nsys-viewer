export const int = n => {
  if (!Number.isSafeInteger(n)) throw Error('无效的整数参数')
  return n
}
export const quote = s => "'" + String(s || '').slice(0,512).replaceAll("'","''") + "'"
export function bounds(l,h) {
  if (int(h) <= int(l) || !Number.isSafeInteger(h-l)) throw Error('无效的时间范围')
}
