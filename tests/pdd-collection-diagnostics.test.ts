import { describe, expect, it } from 'vitest'
import { executePddPageScript, sanitizePddDiagnostic } from '../electron/pdd-collection-diagnostics'
import type { KnowledgeCollectionDiagnostic } from '../src/shared/contracts/knowledge-pipeline'

describe('拼多多页面脚本诊断', () => {
  const page = {
    getURL: () => 'https://mms.pinduoduo.com/goods/goods_list?token=private',
    // 与 Electron 一样等待页面表达式；使用独立页面上下文，不引入 Node 能力。
    executeJavaScript: async (script: string): Promise<unknown> => Function(`return (${script})`)(),
  }
  it('保留实际同步和异步错误，日志只记页面路径', async () => {
    for (const script of [
      "(()=>{throw Error('商品原生蓝色标题未唯一核对')})()",
      "Promise.reject(Error('商品原生蓝色标题未唯一核对'))",
    ]) {
      const logs: KnowledgeCollectionDiagnostic[] = []
      await expect(
        executePddPageScript(page, '读取详情入口', script, (e) => logs.push(e)),
      ).rejects.toThrow('读取详情入口失败：Error: 商品原生蓝色标题未唯一核对')
      expect(logs.map((e) => e.status)).toEqual(['started', 'failed'])
      expect(logs[1]?.path).toBe('/goods/goods_list')
      expect(JSON.stringify(logs)).not.toContain('private')
    }
  })
  it('成功返回值与 undefined 不变，语法错误也显示原始类别', async () => {
    expect(await executePddPageScript(page, '读取', '({id:"123"})')).toEqual({ id: '123' })
    expect(await executePddPageScript(page, '点击', 'void 0')).toBeUndefined()
    await expect(executePddPageScript(page, '读取', '(() => {')).rejects.toThrow(/读取失败/)
  })
  it('隐藏认证字段、密钥和网址查询串并约束长度', () => {
    const output = sanitizePddDiagnostic(
      'Cookie: sid=COOKIE\nAuthorization: Bearer KEY\nverifyAuthToken=TOKEN password=PASS api_key=SECRET sk-PRIVATE https://mms.pinduoduo.com/goods/goods_detail?token=QUERY ' +
        'x'.repeat(3000),
    )
    expect(output).not.toMatch(/COOKIE|Bearer KEY|=TOKEN|=PASS|=SECRET|sk-PRIVATE|QUERY/)
    expect(output.length).toBeLessThanOrEqual(1600)
  })
})
