import { Script } from 'node:vm'
import { z } from 'zod'
import type { KnowledgeCollectionDiagnostic } from '../src/shared/contracts/knowledge-pipeline'

/** 错误可来自不可信页面；去除认证值和 URL 查询串，再限制保存长度。 */
export function sanitizePddDiagnostic(input: string): string {
  return input
    .replace(/(?:cookie|set-cookie|authorization)\s*[:=][^\r\n]*/gi, '[认证信息已隐藏]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(
      /((?:[\w-]*(?:token|password|secret|api[_-]?key)[\w-]*)["']?\s*[:=]\s*)[^\s,;\r\n}]+/gi,
      '$1[已隐藏]',
    )
    .replace(/\bsk-[\w-]+/g, '[密钥已隐藏]')
    .replace(/https?:\/\/[^\s)"']+/gi, (value) => {
      try {
        const url = new URL(value)
        return `${url.origin}${url.pathname}`
      } catch {
        return '[网址已隐藏]'
      }
    })
    .replace(/\p{Cc}/gu, (character) => (/[\r\n\t]/.test(character) ? character : ''))
    .slice(0, 1600)
}

const envelope = z.discriminatedUnion('ok', [
  z.object({
    marker: z.literal('pdd-page-diagnostic-v1'),
    ok: z.literal(true),
    value: z.unknown(),
  }),
  z.object({
    marker: z.literal('pdd-page-diagnostic-v1'),
    ok: z.literal(false),
    name: z.string(),
    message: z.string(),
  }),
])

/** 在页面内部接住同步/异步异常，避免 Electron 将实际错误替换成 Script failed。 */
export async function executePddPageScript(
  page: { getURL(): string; executeJavaScript(script: string): Promise<unknown> },
  step: string,
  script: string,
  log?: (entry: KnowledgeCollectionDiagnostic) => void,
): Promise<unknown> {
  let path = ''
  try {
    path = new URL(page.getURL()).pathname.slice(0, 300)
  } catch {
    /* 尚未导航的窗口没有平台路径。 */
  }
  const record = (status: KnowledgeCollectionDiagnostic['status'], message: string) =>
    log?.({ at: Date.now(), step, status, path, message: sanitizePddDiagnostic(message) })
  record('started', '开始执行')
  try {
    const wrapped = `(async()=>{try{return {marker:'pdd-page-diagnostic-v1',ok:true,value:await (${script})}}catch(cause){return {marker:'pdd-page-diagnostic-v1',ok:false,name:typeof cause?.name==='string'?cause.name:'Error',message:typeof cause?.message==='string'?cause.message:'页面抛出未知异常'}}})()`
    // 只编译不在主进程执行；语法错误也须得到真实原因。
    new Script(wrapped)
    const result = envelope.parse(await page.executeJavaScript(wrapped))
    if (!result.ok) throw Error(`${result.name}: ${sanitizePddDiagnostic(result.message)}`)
    record('succeeded', '执行完成')
    return result.value
  } catch (cause) {
    const message = sanitizePddDiagnostic(
      cause instanceof Error ? cause.message : '页面脚本执行失败',
    )
    record('failed', message)
    throw Error(`${step}失败：${message}`, { cause })
  }
}
