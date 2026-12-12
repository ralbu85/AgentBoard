// The only addresses the app opens or hands to the OS: plain HTTP(S), no credentials.
function webUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20]/.test(value)) throw Error('HTTP(S) 주소가 필요합니다.')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('HTTP(S) 주소가 필요합니다.')
  return url.href
}
module.exports={webUrl}
