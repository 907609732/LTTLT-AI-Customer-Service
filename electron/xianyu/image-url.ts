export function xianyuProductImageUrl(value: string) {
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !/(^|\.)(alicdn\.com|tbcdn\.cn|goofish\.com|taobaocdn\.com)$/i.test(url.hostname)
    )
      return null
    if (url.href.length > 2000) return null
    return url.href
  } catch {
    return null
  }
}
