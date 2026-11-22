import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useKnowledgeOnboarding } from '../src/modules/knowledge/onboarding'
type Client = ReturnType<NonNullable<Parameters<typeof useKnowledgeOnboarding>[0]['client']>>
const scopes: ReturnType<typeof effectScope>[] = []
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop())
})
function fixture() {
  const storeId = ref('shop-a'),
    workspaceId = ref('workspace-a')
  const pipeline = vi.fn(async (input: { action: string }) => {
    if (input.action === 'simulation-sources')
      return {
        sourceIds: ['sim-source'],
        platform: 'pdd-web',
        fixture: 'normal',
        label: '普通商品',
        files: 1,
      }
    if (input.action === 'preview-import')
      return {
        previewId: 'sim-preview',
        files: 1,
        parts: 3,
        duplicates: 0,
        encodings: ['源码GM-普通商品.json：utf-8'],
        warnings: [],
        rows: [
          {
            label: '源码GM-普通商品.json',
            target: '商品 SIM-CUP-001 · 陶瓷马克杯',
            locator: { row: 1, line: 1 },
            text: '{"question":"这个杯子可以放微波炉吗？"}',
            duplicate: false,
            kind: 'intent',
          },
        ],
      }
    return { jobId: 'job-a' }
  })
  const query = vi.fn(async () => ({ total: 0, items: [], revision: 1 }))
  const scope = effectScope()
  scopes.push(scope)
  const controller = scope.run(() =>
    useKnowledgeOnboarding({
      storeId,
      workspaceId,
      client: () => ({ pipeline, query }) as unknown as Client,
    }),
  )!
  return { storeId, workspaceId, pipeline, query, controller }
}
it('模拟店开始读取只请求本店固定样例并进入正常预览，不打开文件选择', async () => {
  const { controller: c, pipeline } = fixture()
  await c.loadSimulation()
  expect(pipeline).toHaveBeenNthCalledWith(1, {
    action: 'simulation-sources',
    storeId: 'shop-a',
  })
  expect(pipeline).toHaveBeenNthCalledWith(2, {
    action: 'preview-import',
    storeId: 'shop-a',
    sourceIds: ['sim-source'],
  })
  expect(pipeline.mock.calls.some(([input]) => input.action === 'choose-sources')).toBe(false)
  expect(c.preview.value?.previewId).toBe('sim-preview')
  expect(c.notice.value).toContain('普通商品')
  expect(c.notice.value).toContain('3 段资料')
  await c.startImport('import')
  expect(pipeline).toHaveBeenLastCalledWith({
    action: 'start',
    kind: 'import',
    storeId: 'shop-a',
    sourceIds: ['sim-source'],
    estimateId: 'sim-preview',
  })
})
it('模拟样例读取失败可重试，成功前不伪造预览或任务', async () => {
  const { controller: c, pipeline } = fixture()
  pipeline.mockRejectedValueOnce(Error('模拟样例服务未就绪'))
  await c.loadSimulation()
  expect(c.error.value).toBe('模拟样例服务未就绪')
  expect(c.preview.value).toBeUndefined()
  expect(c.jobId.value).toBe('')
  await c.loadSimulation()
  expect(c.error.value).toBe('')
  expect(c.preview.value?.previewId).toBe('sim-preview')
})
it('切店后丢弃迟到的模拟样例，不把旧店资料带入新店', async () => {
  const { controller: c, pipeline, storeId } = fixture()
  let finish!: (value: unknown) => void
  pipeline.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve as (value: unknown) => void
      }),
  )
  const pending = c.loadSimulation()
  storeId.value = 'shop-b'
  finish({
    sourceIds: ['old-source'],
    platform: 'xianyu',
    fixture: 'normal',
    label: '普通商品',
    files: 1,
  })
  await pending
  expect(c.preview.value).toBeUndefined()
  expect(c.error.value).toBe('')
  expect(c.jobId.value).toBe('')
})
